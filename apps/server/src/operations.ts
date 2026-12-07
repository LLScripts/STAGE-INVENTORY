import { Type } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import { Prisma } from '@stage/database';
import type { Asset, Location } from '@stage/database';
import { identify, requireWorkspace } from './access.js';
import { assertStockCapacity } from './bookings.js';
import type { AppConfig } from './config.js';
import { effectivePlacement } from './containers.js';
import { audit, conflict, invalid, missing, name, requireVersion, uuid, workspaceParams } from './http.js';
import type { Api, Db, Tx } from './http.js';
import { assetParams, assetView, findAsset, inventoryMutation, isStockType, nextIdentifier, quantityValue, repeatable } from './inventory-model.js';

const optionalRef = Type.Optional(Type.Union([uuid, Type.Null()]));
const note = Type.Optional(Type.String({ maxLength: 1000 }));
const locationBody = Type.Object({ name, notes: note, parentId: optionalRef });
const changeStock = Type.Object({
  delta: Type.String({ pattern: '^-?[0-9]{1,15}(\\.[0-9]{1,3})?$' }),
  reason: Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' }),
});
const testInput = Type.Object({
  result: Type.Union([Type.Literal('PASSED'), Type.Literal('FAILED'), Type.Literal('INCONCLUSIVE')]),
  testedAt: Type.String({ format: 'date-time' }), note,
});
const locationView = ({ id, parentId, name, code, notes, version }: Location) => ({ id, parentId, name, code, notes, version: String(version) });

async function getLocation(db: Tx, workspaceId: string, id: string | null | undefined) {
  if (!id) return null;
  const item = await db.location.findUnique({ where: { workspaceId_id: { workspaceId, id }, archivedAt: null } });
  if (!item) throw missing();
  return item;
}

function writable(asset: Asset) {
  if (asset.archivedAt) throw conflict('Der Gegenstand befindet sich im Archiv.');
  return asset;
}

export function registerOperations(app: Api, db: Db, config: AppConfig) {
  const root = '/workspaces/:workspaceId';
  const base = `${root}/assets/:id`;
  async function allowRead(request: FastifyRequest, workspaceId: string) {
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
  }

  app.get(`${root}/locations`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await allowRead(request, workspaceId);
    return (await db.location.findMany({ where: { workspaceId, archivedAt: null }, orderBy: { name: 'asc' } })).map(locationView);
  });

  app.post(`${root}/locations`, { schema: { params: workspaceParams, body: locationBody } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const created = await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const parent = await getLocation(tx, workspaceId, request.body.parentId);
      const location = locationView(await tx.location.create({ data: {
        workspaceId, parentId: parent?.id ?? null, name: request.body.name.trim(), code: await nextIdentifier(tx, 'LOC'),
        notes: request.body.notes?.trim() || null,
      } }));
      await audit(tx, request, 'location.created', { actorId, workspaceId, entityId: location.id, newJson: location });
      return location;
    });
    return reply.code(201).send(created);
  });

  app.patch(`${root}/locations/:id`, { schema: { params: assetParams, body: locationBody } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const prior = await getLocation(tx, workspaceId, id);
      if (!prior) throw missing();
      const parent = await getLocation(tx, workspaceId, request.body.parentId);
      const visited = new Set([id]);
      let ancestor = parent;
      while (ancestor) {
        if (visited.has(ancestor.id)) throw conflict('Ein Lagerplatz kann sich nicht selbst enthalten.');
        visited.add(ancestor.id);
        ancestor = await getLocation(tx, workspaceId, ancestor.parentId);
      }
      const updated = locationView(await tx.location.update({
        where: { id, version }, data: {
          name: request.body.name.trim(), parentId: parent?.id ?? null,
          notes: request.body.notes?.trim() || null, version: { increment: 1 },
        },
      }));
      await audit(tx, request, 'location.updated', { actorId, workspaceId, entityId: id, oldJson: locationView(prior), newJson: updated });
      return updated;
    });
  });

  app.delete(`${root}/locations/:id`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      await getLocation(tx, workspaceId, id);
      if (await tx.location.count({ where: { workspaceId, parentId: id, archivedAt: null } })
        || await tx.asset.count({ where: { workspaceId, locationId: id, deletedAt: null } })) {
        throw conflict('Der Standort enthält Gegenstände oder weitere Lagerplätze.');
      }
      await tx.location.update({ where: { id, version }, data: { archivedAt: new Date(), version: { increment: 1 } } });
      await audit(tx, request, 'location.archived', { actorId, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });

  app.get(`${base}/movements`, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    await findAsset(db, workspaceId, id);
    return db.assetMovement.findMany({
      where: { workspaceId, assetId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100,
      select: { id: true, note: true, createdAt: true, from: { select: { name: true } }, to: { select: { name: true } } },
    });
  });

  app.post(`${base}/move`, {
    schema: { params: assetParams, body: Type.Object({ locationId: Type.Union([uuid, Type.Null()]), note }) },
  }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'move', id, body: request.body }, true, async () => {
        const asset = writable(await findAsset(tx, workspaceId, id));
        if (asset.version !== version) throw conflict('Der Gegenstand wurde inzwischen geändert.');
        if ((await effectivePlacement(tx, workspaceId, id)).parent) throw conflict('Der Standort wird vom übergeordneten Container übernommen.');
        const destination = await getLocation(tx, workspaceId, request.body.locationId);
        const toId = destination?.id ?? null;
        if (asset.locationId === toId) throw conflict('Der Gegenstand befindet sich bereits am gewählten Standort.');
        const updated = await tx.asset.update({
          where: { id, version }, data: { locationId: toId, version: { increment: 1 } },
        });
        await tx.assetMovement.create({ data: {
          workspaceId, assetId: id, actorId, fromId: asset.locationId, toId, note: request.body.note?.trim() || null,
        } });
        await audit(tx, request, 'asset.moved', { actorId, workspaceId, entityId: id, oldJson: { locationId: asset.locationId }, newJson: { locationId: toId } });
        return assetView(updated);
      }));
  });

  app.get(`${base}/stock`, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    const asset = await findAsset(db, workspaceId, id);
    if (!isStockType(asset.type)) throw missing();
    const entries = await db.stockTransaction.findMany({
      where: { workspaceId, assetId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100,
      select: { id: true, delta: true, balance: true, reason: true, createdAt: true },
    });
    return entries.map((entry) => ({ ...entry, delta: entry.delta.toString(), balance: entry.balance.toString() }));
  });

  app.post(`${base}/stock`, { schema: { params: assetParams, body: changeStock } }, (request) => {
    const { workspaceId, id } = request.params;
    const delta = new Prisma.Decimal(request.body.delta);
    if (delta.isZero()) throw invalid('Die Bestandsänderung darf nicht null sein.');
    const reason = request.body.reason.trim();
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'stock', id, delta: delta.toString(), reason }, true, async () => {
        const previous = writable(await findAsset(tx, workspaceId, id));
        if (!isStockType(previous.type)) throw invalid('Nur Mengen- und Verbrauchsartikel haben ein Bestandsjournal.');
        const balance = previous.quantity.plus(delta);
        if (balance.isNegative()) throw conflict('Der vorhandene Bestand reicht für die Entnahme nicht aus.');
        if (balance.greaterThan('999999999999999.999')) throw invalid('Die Menge überschreitet die darstellbare Genauigkeit.');
        if (delta.isNegative()) await assertStockCapacity(tx, workspaceId, id, balance);
        const asset = await tx.asset.update({
          where: { id, version: previous.version }, data: { quantity: balance, version: { increment: 1 } },
        });
        const operationId = String(request.headers['idempotency-key']).toLowerCase();
        await tx.stockTransaction.create({ data: { workspaceId, assetId: id, actorId, operationId, delta, balance, reason } });
        await audit(tx, request, 'asset.stock_changed', {
          actorId, workspaceId, entityId: id, oldJson: { quantity: previous.quantity.toString() }, newJson: { quantity: balance.toString(), reason },
        });
        return assetView(asset);
      }));
  });

  const setPath = `${root}/sets/:id/members`;
  app.get(setPath, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    const set = await findAsset(db, workspaceId, id);
    if (set.type !== 'SET') throw missing();
    const members = await db.setMember.findMany({
      where: { workspaceId, setId: id }, orderBy: { asset: { name: 'asc' } },
      include: { asset: { select: { id: true, name: true, inventoryNumber: true, archivedAt: true, deletedAt: true } } },
    });
    return members.map(({ quantity, asset }) => ({ ...asset, quantity: quantity.toString() }));
  });

  app.put(setPath, { schema: { params: assetParams, body: Type.Object({
    members: Type.Array(Type.Object({ assetId: uuid, quantity: quantityValue }), { maxItems: 200 }),
  }) } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const set = writable(await findAsset(tx, workspaceId, id));
      if (set.type !== 'SET') throw missing();
      if (set.version !== version) throw conflict('Das Set wurde inzwischen geändert.');
      const members = request.body.members.map((member) => ({ ...member, quantity: new Prisma.Decimal(member.quantity) }));
      const ids = members.map(({ assetId }) => assetId);
      if (new Set(ids).size !== ids.length) throw invalid('Jeder Gegenstand darf nur einmal im Set aufgeführt sein.');
      if (ids.includes(id)) throw conflict('Ein Set kann sich nicht selbst enthalten.');
      const chosen = await tx.asset.findMany({ where: { workspaceId, id: { in: ids }, deletedAt: null, archivedAt: null } });
      if (chosen.length !== ids.length) throw invalid('Ein Gegenstand ist in diesem Bereich nicht verfügbar.');
      for (const { assetId, quantity } of members) {
        const asset = chosen.find((item) => item.id === assetId);
        if (!asset || !quantity.isPositive() || (!isStockType(asset.type) && !quantity.equals(1))) {
          throw invalid('Für Einzelgegenstände ist die Menge 1 erforderlich. Mengenartikel müssen eine positive Menge haben.');
        }
        if (asset.type !== 'SET') continue;
        const cycle = await tx.$queryRaw<{ found: boolean }[]>`
          WITH RECURSIVE children(id) AS (
            SELECT ${assetId}::uuid
            UNION
            SELECT links."assetId" FROM set_members links
            JOIN children ON links."setId" = children.id
            WHERE links."workspaceId" = ${workspaceId}::uuid
          ) SELECT EXISTS (SELECT 1 FROM children WHERE id = ${id}::uuid) AS found
        `;
        if (cycle[0]?.found) throw conflict('Verschachtelte Sets dürfen keinen Zyklus bilden.');
      }
      await tx.setMember.deleteMany({ where: { workspaceId, setId: id } });
      if (members.length) await tx.setMember.createMany({ data: members.map((member) => ({ ...member, workspaceId, setId: id })) });
      const updated = await tx.asset.update({ where: { id, version }, data: { version: { increment: 1 } } });
      await audit(tx, request, 'set.members_changed', { actorId, workspaceId, entityId: id, newJson: {
        members: members.map(({ assetId, quantity }) => ({ assetId, quantity: quantity.toString() })),
      } });
      return assetView(updated);
    });
  });

  app.get(`${base}/cable-tests`, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    const asset = await findAsset(db, workspaceId, id);
    if (asset.type !== 'CABLE') throw missing();
    return db.cableTest.findMany({
      where: { workspaceId, assetId: id }, orderBy: [{ testedAt: 'desc' }, { id: 'desc' }], take: 100,
      select: { id: true, testedAt: true, result: true, note: true },
    });
  });

  app.post(`${base}/cable-tests`, { schema: { params: assetParams, body: testInput } }, (request) => {
    const { workspaceId, id } = request.params;
    const testedAt = new Date(request.body.testedAt);
    if (testedAt.getTime() > Date.now() + 300_000) throw invalid('Die Prüfuhrzeit liegt in der Zukunft.');
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'cable-test', id, body: request.body }, true, async () => {
        const cable = writable(await findAsset(tx, workspaceId, id));
        if (cable.type !== 'CABLE') throw invalid('Diese Prüfung gehört zu einem Kabel.');
        const test = await tx.cableTest.create({ data: {
          workspaceId, assetId: id, actorId, testedAt, result: request.body.result, note: request.body.note?.trim() || null,
        } });
        const updated = await tx.asset.update({
          where: { id, version: cable.version }, data: {
            version: { increment: 1 }, lastCableTest: cable.lastCableTest && cable.lastCableTest > testedAt ? cable.lastCableTest : testedAt,
          },
        });
        await audit(tx, request, 'asset.cable_tested', { actorId, workspaceId, entityId: id, newJson: {
          testId: test.id, result: test.result, testedAt: testedAt.toISOString(),
        } });
        return assetView(updated);
      }));
  });
}
