import { Type } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import { Prisma } from '@stage/database';
import type { Asset } from '@stage/database';
import type { RackFace } from '@stage/shared';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { audit, conflict, invalid, missing, requireVersion, uuid } from './http.js';
import type { Api, Db, Tx } from './http.js';
import { assetParams, findAsset, inventoryMutation, isStockType, quantityValue } from './inventory-model.js';

interface PlacementInput { assetId: string; quantity: string; face: RackFace | null; startU: number | null; heightU: number | null }
const assetPicker = Type.Object({ assetId: uuid, quantity: quantityValue });
const face = Type.Union([Type.Literal('FRONT'), Type.Literal('REAR'), Type.Literal('BOTH')]);
const height = Type.Integer({ minimum: 1, maximum: 100 });

function requireContainer(asset: Asset, type: 'RACK' | 'CASE', write = false) {
  if (asset.type !== type) throw missing();
  if (write && asset.archivedAt) throw conflict('Der Container ist archiviert.');
}

export async function effectivePlacement(db: Tx, workspaceId: string, assetId: string) {
  const ancestry = await db.$queryRaw<{
    id: string; name: string; inventoryNumber: string; locationId: string | null; depth: number;
  }[]>`
    WITH RECURSIVE ancestors(id, depth, visited) AS (
      SELECT ${assetId}::uuid, 0, ARRAY[${assetId}::uuid]
      UNION ALL
      SELECT p."parentId", ancestors.depth + 1, ancestors.visited || p."parentId"
      FROM asset_placements p JOIN ancestors ON p."assetId" = ancestors.id
      WHERE p."workspaceId" = ${workspaceId}::uuid AND NOT (p."parentId" = ANY(ancestors.visited))
    )
    SELECT asset.id, asset.name, asset."inventoryNumber", asset."locationId", ancestors.depth
    FROM ancestors JOIN assets asset ON asset.id = ancestors.id AND asset."workspaceId" = ${workspaceId}::uuid
    ORDER BY ancestors.depth
  `;
  const parent = ancestry.find(({ depth }) => depth === 1);
  return {
    parent: parent ? { id: parent.id, name: parent.name, inventoryNumber: parent.inventoryNumber } : null,
    locationId: ancestry.at(-1)?.locationId ?? null,
  };
}

async function currentContents(db: Tx, container: Asset) {
  const { workspaceId, id } = container;
  const placements = await db.assetPlacement.findMany({
    where: { workspaceId, parentId: id },
    orderBy: [{ startU: 'desc' }, { asset: { name: 'asc' } }],
    include: { asset: { select: { name: true, inventoryNumber: true, type: true, powerW: true, weight: true } } },
  });
  const units = container.type === 'RACK' ? await db.rackProfile.findUnique({ where: { assetId: id } }) : null;
  const total = (key: 'weight' | 'powerW') => {
    let subtotal = new Prisma.Decimal(0);
    let unknown = 0;
    for (const { asset, quantity } of placements) {
      const reading = asset[key];
      if (reading === null) unknown += 1;
      else subtotal = subtotal.plus(reading.times(quantity));
    }
    return { subtotal: subtotal.toString(), unknown };
  };
  return {
    unitCount: units?.units ?? null, version: String(container.version), revisionAt: container.updatedAt.toISOString(),
    items: placements.map(({ asset, quantity, assetId, face, startU, heightU }) => ({
      assetId, inventoryNumber: asset.inventoryNumber, name: asset.name, type: asset.type,
      quantity: quantity.toString(), face, startU, heightU,
    })),
    weight: total('weight'), power: total('powerW'),
  };
}

async function replacePlacements(tx: Tx, container: Asset, entries: PlacementInput[], unitCount: number | null) {
  const { workspaceId, id: parentId } = container;
  const ids = entries.map((entry) => entry.assetId);
  if (new Set(ids).size !== ids.length) throw invalid('Jeder Gegenstand darf nur einmal im Container eingeordnet werden.');
  const prior = await currentContents(tx, container);
  const assets = await tx.asset.findMany({
    where: { workspaceId, id: { in: ids }, deletedAt: null, archivedAt: null },
    include: { placement: true },
  });
  if (assets.length !== entries.length) throw invalid('Mindestens ein Gegenstand ist in diesem Bereich nicht verfügbar.');

  const ancestorIds = new Set((await tx.$queryRaw<{ id: string }[]>`
    WITH RECURSIVE ancestors(id) AS (
      SELECT ${parentId}::uuid
      UNION
      SELECT p."parentId" FROM asset_placements p JOIN ancestors ON p."assetId" = ancestors.id
      WHERE p."workspaceId" = ${workspaceId}::uuid
    )
    SELECT id FROM ancestors
  `).map(({ id }) => id));
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));
  const placements = entries.map((entry) => {
    const asset = assetById.get(entry.assetId);
    if (!asset) throw missing();
    if (ancestorIds.has(asset.id)) throw conflict('Container dürfen keinen Zyklus bilden.');
    if (asset.placement && asset.placement.parentId !== parentId) {
      throw conflict(`„${asset.name}“ befindet sich bereits in einem anderen Container.`);
    }
    const quantity = new Prisma.Decimal(entry.quantity);
    if (!quantity.isPositive() || (!isStockType(asset.type) && !quantity.equals(1))
      || (unitCount !== null && isStockType(asset.type))) {
      throw invalid('Die Menge passt nicht zum Gegenstand oder zum Containertyp.');
    }
    if (isStockType(asset.type) && quantity.greaterThan(asset.quantity)) {
      throw conflict(`Der Bestand für „${asset.name}“ reicht für diese Menge nicht aus.`);
    }
    return { ...entry, workspaceId, parentId, quantity };
  });
  if (unitCount !== null) {
    const occupied = { FRONT: new Set<number>(), REAR: new Set<number>() };
    for (const slot of placements) {
      if (!slot.face || !slot.startU || !slot.heightU || slot.startU + slot.heightU - 1 > unitCount) {
        throw invalid('Die Position liegt außerhalb des HE-Bereichs.');
      }
      const sides = slot.face === 'BOTH' ? (['FRONT', 'REAR'] as const) : [slot.face];
      for (const side of sides) {
        for (let unit = slot.startU; unit < slot.startU + slot.heightU; unit++) {
          if (occupied[side].has(unit)) throw conflict(`HE ${unit} ist auf der ${side === 'FRONT' ? 'Vorderseite' : 'Rückseite'} bereits belegt.`);
          occupied[side].add(unit);
        }
      }
    }
  }
  const previously = new Set(prior.items.map((entry) => entry.assetId));
  const desired = new Set(ids);
  const released = prior.items.filter((entry) => !desired.has(entry.assetId)).map((entry) => entry.assetId);
  const inserted = ids.filter((id) => !previously.has(id));
  if (released.length) {
    const { locationId } = await effectivePlacement(tx, workspaceId, parentId);
    await tx.asset.updateMany({ where: { workspaceId, id: { in: released } }, data: { locationId, version: { increment: 1 } } });
  }
  if (inserted.length) {
    await tx.asset.updateMany({ where: { workspaceId, id: { in: inserted } }, data: { locationId: null, version: { increment: 1 } } });
  }
  await tx.assetPlacement.deleteMany({ where: { workspaceId, parentId } });
  if (placements.length) await tx.assetPlacement.createMany({ data: placements });
  if (unitCount !== null) {
    await tx.rackProfile.upsert({
      where: { assetId: parentId }, create: { assetId: parentId, workspaceId, units: unitCount }, update: { units: unitCount },
    });
  }
  const updated = await tx.asset.update({ where: { id: parentId, version: container.version }, data: { version: { increment: 1 } } });
  return { prior, updated: await currentContents(tx, updated) };
}

export function registerContainers(app: Api, db: Db, config: AppConfig) {
  const root = '/workspaces/:workspaceId';
  async function allowRead(request: FastifyRequest, workspaceId: string) {
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
  }

  app.get(`${root}/assets/:id/placement`, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    await findAsset(db, workspaceId, id);
    return effectivePlacement(db, workspaceId, id);
  });

  for (const [type, endpoint] of [['RACK', 'racks/:id/slots'], ['CASE', 'containers/:id/contents']] as const) {
    app.get(`${root}/${endpoint}`, { schema: { params: assetParams } }, async (request) => {
      const { workspaceId, id } = request.params;
      await allowRead(request, workspaceId);
      const container = await findAsset(db, workspaceId, id);
      requireContainer(container, type);
      return currentContents(db, container);
    });
  }

  app.put(`${root}/racks/:id/slots`, {
    schema: { params: assetParams, body: Type.Object({ unitCount: height, slots: Type.Array(Type.Object({
      assetId: uuid, face, startU: height, heightU: height,
    }), { maxItems: 200 }) }) },
  }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const rack = await findAsset(tx, workspaceId, id);
      requireContainer(rack, 'RACK', true);
      if (rack.version !== version) throw conflict('Das Rack wurde inzwischen geändert.');
      const { prior, updated } = await replacePlacements(tx, rack,
        request.body.slots.map((slot) => ({ ...slot, quantity: '1' })), request.body.unitCount);
      await audit(tx, request, 'rack.slots_changed', { actorId, workspaceId, entityId: id, oldJson: prior, newJson: updated });
      return updated;
    });
  });

  app.put(`${root}/containers/:id/contents`, {
    schema: { params: assetParams, body: Type.Object({ items: Type.Array(assetPicker, { maxItems: 1000 }) }) },
  }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const container = await findAsset(tx, workspaceId, id);
      requireContainer(container, 'CASE', true);
      if (container.version !== version) throw conflict('Das Case wurde inzwischen geändert.');
      const { prior, updated } = await replacePlacements(tx, container,
        request.body.items.map((item) => ({ ...item, face: null, startU: null, heightU: null })), null);
      await audit(tx, request, 'case.contents_changed', { actorId, workspaceId, entityId: id, oldJson: prior, newJson: updated });
      return updated;
    });
  });

  app.post(`${root}/containers/:id/check`, {
    schema: { params: assetParams, body: Type.Object({
      scans: Type.Array(Type.Object({ code: Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' }), quantity: quantityValue }), { maxItems: 2000 }),
    }) },
  }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    const container = await findAsset(db, workspaceId, id);
    requireContainer(container, 'CASE');
    const expected = await db.$queryRaw<{ code: string; name: string; quantity: Prisma.Decimal }[]>`
      WITH RECURSIVE contents(id, quantity, visited) AS (
        SELECT p."assetId", p.quantity, ARRAY[${id}::uuid, p."assetId"]
        FROM asset_placements p WHERE p."workspaceId" = ${workspaceId}::uuid AND p."parentId" = ${id}::uuid
        UNION ALL
        SELECT p."assetId", p.quantity, contents.visited || p."assetId"
        FROM asset_placements p JOIN contents ON p."parentId" = contents.id
        WHERE p."workspaceId" = ${workspaceId}::uuid AND NOT (p."assetId" = ANY(contents.visited))
      )
      SELECT asset."inventoryNumber" AS code, asset.name, contents.quantity
      FROM contents JOIN assets asset ON asset.id = contents.id AND asset."workspaceId" = ${workspaceId}::uuid
      ORDER BY asset.name, asset.id
    `;
    const scanned = new Map<string, Prisma.Decimal>();
    for (const row of request.body.scans) {
      const code = row.code.trim().toUpperCase();
      const quantity = new Prisma.Decimal(row.quantity);
      if (!quantity.isPositive()) throw invalid('Die Scanmenge muss größer als null sein.');
      scanned.set(code, (scanned.get(code) ?? new Prisma.Decimal(0)).plus(quantity));
    }
    const rows = expected.map(({ code, name, quantity }) => {
      const actual = scanned.get(code) ?? new Prisma.Decimal(0);
      scanned.delete(code);
      return { code, name, expected: quantity.toString(), actual: actual.toString(), result: actual.equals(quantity) ? 'OK' : actual.lessThan(quantity) ? 'MISSING' : 'EXTRA' };
    });
    const unexpected = [...scanned].map(([code, actual]) => ({ code, name: null, expected: '0', actual: actual.toString(), result: 'UNEXPECTED' }));
    return { complete: rows.every(({ result }) => result === 'OK') && !unexpected.length, rows: [...rows, ...unexpected] };
  });
}
