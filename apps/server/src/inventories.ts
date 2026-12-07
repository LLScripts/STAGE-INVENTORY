import { Type } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import PDFDocument from 'pdfkit';
import { Prisma } from '@stage/database';
import type { Inventory, InventoryItem } from '@stage/database';
import { conditions } from '@stage/shared';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { csvCell } from './exchange.js';
import { audit, conflict, invalid, missing, name, requireVersion, uuid, workspaceParams } from './http.js';
import type { Api, Db, Tx } from './http.js';
import { assetParams, conditionValues, inventoryMutation, quantityValue, repeatable } from './inventory-model.js';

const itemParams = Type.Object({ workspaceId: uuid, id: uuid, itemId: uuid });
const nullableLocation = Type.Optional(Type.Union([uuid, Type.Null()]));
const values = {
  actualQty: quantityValue,
  condition: Type.Optional(Type.Union([conditionValues, Type.Null()])),
  locationId: nullableLocation,
};
const scanInput = Type.Object({
  code: Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' }),
  quantity: quantityValue, condition: Type.Optional(conditionValues), locationId: nullableLocation,
});

function inventoryView(inventory: Inventory) {
  const { id, name, scope, startedAt, closedAt, version } = inventory;
  return { id, name, scope, startedAt: startedAt.toISOString(), closedAt: closedAt?.toISOString() ?? null, version: String(version) };
}

function itemView(item: InventoryItem) {
  const { id, assetId, inventoryNumber, name, expectedQty, actualQty, expectedLocationId, expectedLocationName, actualLocationId,
    wrongLocation, condition, lastScannedAt, version } = item;
  const result: 'WRONG_LOCATION' | 'MISSING' | 'EXTRA' | 'OK' = wrongLocation ? 'WRONG_LOCATION' : actualQty.lessThan(expectedQty) ? 'MISSING'
    : actualQty.greaterThan(expectedQty) ? 'EXTRA' : 'OK';
  return { id, assetId, inventoryNumber, name, expectedQty: expectedQty.toString(), actualQty: actualQty.toString(),
    expectedLocationId, expectedLocationName, actualLocationId, result, condition,
    lastScannedAt: lastScannedAt?.toISOString() ?? null, version: String(version) };
}

async function lookup(db: Tx, workspaceId: string, id: string, writable = false) {
  const inventory = await db.inventory.findUnique({ where: { workspaceId_id: { workspaceId, id } } });
  if (!inventory) throw missing();
  if (writable && inventory.closedAt) throw conflict('Die Inventur wurde bereits abgeschlossen.');
  return inventory;
}

async function validateLocation(db: Tx, workspaceId: string, locationId?: string | null) {
  if (locationId && !await db.location.findUnique({ where: { workspaceId_id: { workspaceId, id: locationId }, archivedAt: null } })) {
    throw invalid('Der Lagerplatz ist in diesem Bereich nicht verfügbar.');
  }
}

async function snapshot(db: Tx, workspaceId: string, id: string, scope: string[]) {
  const selected = scope.length ? Prisma.sql`
    AND tree.location_id IN (
      SELECT location_tree.id FROM location_tree
    )
  ` : Prisma.empty;
  const start = scope.length ? Prisma.sql`WHERE "workspaceId" = ${workspaceId}::uuid AND id IN (
    ${Prisma.join(scope.map((id) => Prisma.sql`${id}::uuid`))}
  )` : Prisma.sql`WHERE FALSE`;
  await db.$executeRaw`
    WITH RECURSIVE tree(id, location_id) AS (
      SELECT asset.id, asset."locationId"
      FROM assets asset WHERE asset."workspaceId" = ${workspaceId}::uuid
      AND NOT EXISTS (SELECT 1 FROM asset_placements p WHERE p."workspaceId" = ${workspaceId}::uuid AND p."assetId" = asset.id)
      UNION ALL
      SELECT p."assetId", tree.location_id FROM asset_placements p
      JOIN tree ON p."parentId" = tree.id WHERE p."workspaceId" = ${workspaceId}::uuid
    ), location_tree(id) AS (
      SELECT id FROM locations ${start}
      UNION
      SELECT place.id FROM locations place JOIN location_tree parent ON place."parentId" = parent.id
      WHERE place."workspaceId" = ${workspaceId}::uuid AND place."archivedAt" IS NULL
    )
    INSERT INTO inventory_items
      (id, "workspaceId", "inventoryId", "assetId", "inventoryNumber", name, "isQuantity", "expectedQty", "expectedLocationId", "expectedLocationName")
    SELECT gen_random_uuid(), ${workspaceId}::uuid, ${id}::uuid, asset.id, asset."inventoryNumber", asset.name,
      asset.type IN ('QUANTITY', 'CONSUMABLE'), asset.quantity, tree.location_id, location.name
    FROM tree JOIN assets asset ON asset.id = tree.id AND asset."workspaceId" = ${workspaceId}::uuid
    LEFT JOIN locations location ON location.id = tree.location_id AND location."workspaceId" = ${workspaceId}::uuid
    WHERE asset."archivedAt" IS NULL AND asset."deletedAt" IS NULL ${selected}
  `;
}

const labels = {
  WRONG_LOCATION: 'Falsch platziert', MISSING: 'Fehlt', EXTRA: 'Mehrbestand', OK: 'Vollständig',
  UNKNOWN: 'Unbekannt', OUTSIDE_SCOPE: 'Außerhalb des Inventurbereichs',
};

export function registerInventories(app: Api, db: Db, config: AppConfig) {
  const base = '/workspaces/:workspaceId/inventories';

  async function allowRead(request: FastifyRequest, workspaceId: string) {
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
  }

  app.get(base, { schema: { params: workspaceParams, querystring: Type.Object({ after: Type.Optional(uuid) }) } }, async (request) => {
    const { workspaceId } = request.params;
    await allowRead(request, workspaceId);
    const rows = await db.inventory.findMany({
      where: { workspaceId, ...(request.query.after && { id: { gt: request.query.after } }) },
      take: 51, orderBy: { id: 'asc' },
    });
    const items = rows.slice(0, 50).map(inventoryView);
    return { items, next: rows.length > 50 ? items.at(-1)?.id : null };
  });

  app.post(base, {
    schema: { params: workspaceParams, body: Type.Object({
      name, locationIds: Type.Array(uuid, { maxItems: 200, uniqueItems: true }),
    }) },
  }, async (request, reply) => {
    const { workspaceId } = request.params;
    const { name, locationIds } = request.body;
    const inventory = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'inventory.started', body: request.body }, true, async () => {
        const places = await tx.location.findMany({
          where: { workspaceId, id: { in: locationIds }, archivedAt: null }, select: { id: true, name: true },
        });
        if (places.length !== locationIds.length) throw invalid('Mindestens ein Inventurbereich ist nicht verfügbar.');
        const created = await tx.inventory.create({ data: { workspaceId, name: name.trim(), scope: places, actorId } });
        await snapshot(tx, workspaceId, created.id, locationIds);
        await audit(tx, request, 'inventory.started', { actorId, workspaceId, entityId: created.id, newJson: { locationIds } });
        return inventoryView(created);
      }));
    return reply.code(201).send(inventory);
  });

  app.get(`${base}/:id`, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    const inventory = await lookup(db, workspaceId, id);
    const [expected, discrepancies] = await Promise.all([
      db.inventoryItem.count({ where: { workspaceId, inventoryId: id } }),
      db.inventoryScan.findMany({
        where: { workspaceId, inventoryId: id, outcome: { in: ['UNKNOWN', 'OUTSIDE_SCOPE', 'DUPLICATE'] } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100,
        select: { id: true, code: true, outcome: true, createdAt: true },
      }),
    ]);
    return { ...inventoryView(inventory), expected, discrepancies };
  });

  app.get(`${base}/:id/items`, {
    schema: { params: assetParams, querystring: Type.Object({ after: Type.Optional(uuid) }) },
  }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    await lookup(db, workspaceId, id);
    const rows = await db.inventoryItem.findMany({
      where: { workspaceId, inventoryId: id, ...(request.query.after && { id: { gt: request.query.after } }) },
      take: 101, orderBy: { id: 'asc' },
    });
    const items = rows.slice(0, 100).map(itemView);
    return { items, next: rows.length > 100 ? items.at(-1)?.id : null };
  });

  app.patch(`${base}/:id/items/:itemId`, { schema: { params: itemParams, body: Type.Object(values) } }, (request) => {
    const { workspaceId, id, itemId } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      await lookup(tx, workspaceId, id, true);
      const item = await tx.inventoryItem.findUnique({ where: { id: itemId, workspaceId, inventoryId: id } });
      if (!item) throw missing();
      const actualQty = new Prisma.Decimal(request.body.actualQty);
      if (!item.isQuantity && actualQty.greaterThan(1)) throw invalid('Für Einzelgegenstände ist höchstens Menge 1 möglich.');
      await validateLocation(tx, workspaceId, request.body.locationId);
      const updated = await tx.inventoryItem.update({
        where: { id: itemId, version }, data: {
          actualQty, ...(request.body.condition !== undefined && { condition: request.body.condition }),
          ...(request.body.locationId !== undefined && {
            actualLocationId: request.body.locationId, wrongLocation: request.body.locationId !== item.expectedLocationId,
          }),
          lastScannedAt: actualQty.isZero() ? null : new Date(), version: { increment: 1 },
        },
      });
      await tx.inventory.update({ where: { id }, data: { version: { increment: 1 } } });
      const result = itemView(updated);
      await audit(tx, request, 'inventory.item_corrected', { actorId, workspaceId, entityId: id, oldJson: itemView(item), newJson: result });
      return result;
    });
  });

  app.post(`${base}/:id/scan`, { schema: { params: assetParams, body: scanInput } }, (request) => {
    const { workspaceId, id } = request.params;
    const { code, condition, locationId } = request.body;
    const quantity = new Prisma.Decimal(request.body.quantity);
    if (quantity.lessThanOrEqualTo(0)) throw invalid('Die Scanmenge muss größer als null sein.');
    const clean = code.trim().toUpperCase();
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'inventory.scan', id, body: request.body }, true, async () => {
        await lookup(tx, workspaceId, id, true);
        await validateLocation(tx, workspaceId, locationId);
        const item = await tx.inventoryItem.findUnique({ where: { inventoryId_inventoryNumber: { inventoryId: id, inventoryNumber: clean }, workspaceId } });
        let result = item ? 'COUNTED' : await tx.asset.count({ where: { workspaceId, inventoryNumber: clean, deletedAt: null } }) ? 'OUTSIDE_SCOPE' : 'UNKNOWN';
        let current: ReturnType<typeof itemView> | null = null;
        if (item) {
          if (!item.isQuantity && !quantity.equals(1)) throw invalid('Bei Einzelgegenständen ist die Scanmenge 1.');
          if (!item.isQuantity && item.actualQty.greaterThanOrEqualTo(1)) {
            result = 'DUPLICATE';
            current = itemView(item);
          } else {
            const actualQty = item.actualQty.plus(quantity);
            if (actualQty.greaterThan('999999999999999.999')) throw invalid('Die Menge überschreitet die darstellbare Genauigkeit.');
            const updated = await tx.inventoryItem.update({
              where: { id: item.id, version: item.version }, data: {
                actualQty, ...(condition !== undefined && { condition }), lastScannedAt: new Date(),
                ...(locationId !== undefined && {
                  actualLocationId: locationId, wrongLocation: item.wrongLocation || locationId !== item.expectedLocationId,
                }),
                version: { increment: 1 },
              },
            });
            current = itemView(updated);
          }
        }
        const operationId = String(request.headers['idempotency-key']).toLowerCase();
        await tx.inventoryScan.create({ data: { workspaceId, inventoryId: id, actorId, operationId, outcome: result, quantity, code: clean } });
        const inventory = await tx.inventory.update({ where: { id }, data: { version: { increment: 1 } } });
        return { result, item: current, inventory: inventoryView(inventory) };
      }));
  });

  app.post(`${base}/:id/close`, { schema: { params: assetParams, body: Type.Object({ confirm: Type.Literal(true) }) } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      await lookup(tx, workspaceId, id, true);
      const now = new Date();
      const updated = await tx.inventory.update({ where: { id, version }, data: { closedAt: now, version: { increment: 1 } } });
      await tx.$executeRaw`
        UPDATE assets asset SET "lastInventoryAt" = ${now}, "updatedAt" = ${now}, version = asset.version + 1
        FROM inventory_items snapshot
        WHERE snapshot."workspaceId" = ${workspaceId}::uuid AND snapshot."inventoryId" = ${id}::uuid
        AND snapshot."assetId" = asset.id AND snapshot."actualQty" > 0
        AND asset."workspaceId" = ${workspaceId}::uuid AND asset."deletedAt" IS NULL
      `;
      await audit(tx, request, 'inventory.closed', { actorId, workspaceId, entityId: id });
      return inventoryView(updated);
    });
  });

  app.get(`${base}/:id/report`, { schema: { params: assetParams, querystring: Type.Object({
    format: Type.Union([Type.Literal('csv'), Type.Literal('pdf')]),
  }) } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    const inventory = await lookup(db, workspaceId, id);
    const rows = await db.inventoryItem.findMany({ where: { workspaceId, inventoryId: id }, orderBy: { inventoryNumber: 'asc' } });
    const unknown = await db.inventoryScan.findMany({
      where: { workspaceId, inventoryId: id, outcome: { in: ['UNKNOWN', 'OUTSIDE_SCOPE'] } },
      orderBy: { createdAt: 'asc' }, select: { code: true, quantity: true, outcome: true },
    });
    const headings = ['Inventarnummer', 'Bezeichnung', 'Soll', 'Ist', 'Ergebnis', 'Soll-Standort', 'Zustand'];
    const entries = [
      ...rows.map(itemView).map((row) => [row.inventoryNumber, row.name, row.expectedQty, row.actualQty,
        labels[row.result as 'WRONG_LOCATION' | 'MISSING' | 'EXTRA' | 'OK'], row.expectedLocationName ?? '', row.condition ? conditions[row.condition] : '']),
      ...unknown.map((row) => [row.code, '', '0', row.quantity.toString(), labels[row.outcome as keyof typeof labels] ?? row.outcome, '', '']),
    ];
    const format = request.query.format;
    reply.header('Content-Disposition', `attachment; filename="inventur-${id}.${format}"`);
    if (format === 'csv') {
      return reply.type('text/csv; charset=utf-8').send('\uFEFF' + [headings, ...entries].map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n');
    }
    const document = new PDFDocument({ size: 'A4', margin: 38, info: { Title: `Inventur – ${inventory.name}`, Author: 'STAGE INVENTORY' } });
    document.fontSize(20).text(inventory.name);
    document.moveDown(.4).fontSize(10).text(`Inventurbericht · ${inventory.closedAt ? 'Abgeschlossen' : 'Zwischenstand'}`);
    document.text(`Beginn ${inventory.startedAt.toISOString()}`);
    if (inventory.closedAt) document.text(`Abschluss ${inventory.closedAt.toISOString()}`);
    document.moveDown();
    for (const [code, title, expected, actual, result, location, condition] of entries) {
      document.fontSize(11).text(`${code}  ${title}`);
      document.fontSize(9).text(`Soll ${expected}   Ist ${actual}   ${result}${location ? `   Ort ${location}` : ''}${condition ? `   Zustand ${condition}` : ''}`);
      document.moveDown(.5);
    }
    document.end();
    return reply.type('application/pdf').send(document);
  });
}
