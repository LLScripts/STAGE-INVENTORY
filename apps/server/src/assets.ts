import { Type } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import type { Prisma } from '@stage/database';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { searchAssets } from './exchange.js';
import { tokenDigest, tokenEquals } from './credentials.js';
import { ApiError, audit, conflict, invalid, name, requireVersion, uuid, workspaceParams } from './http.js';
import type { Api, Db } from './http.js';
import { addAsset, asInput, assetFields, assetInput, assetParams, assetPatch, assetView, findAsset, fingerprint, inventoryMutation, repeatable, statuses, types, validateInventory } from './inventory-model.js';

const bulkRows = Type.Array(assetInput, { minItems: 1, maxItems: 150 });
const bulkSchema = Type.Object({
  rows: bulkRows,
  preview: Type.String({ pattern: '^[0-9]{13}\\.[a-f0-9]{64}$' }),
});

export function registerAssets(app: Api, db: Db, config: AppConfig) {
  const base = '/workspaces/:workspaceId/assets';
  async function allowRead(request: FastifyRequest, workspaceId: string) {
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
  }

  app.get(base, { schema: { params: workspaceParams, querystring: Type.Object({
    after: Type.Optional(uuid), limit: Type.Optional(Type.String({ pattern: '^(?:[1-9][0-9]?|100)$' })),
    categoryId: Type.Optional(uuid), type: Type.Optional(types), status: Type.Optional(statuses),
    locationId: Type.Optional(uuid),
    q: Type.Optional(Type.String({ maxLength: 100 })),
    view: Type.Optional(Type.Union([Type.Literal('active'), Type.Literal('archive'), Type.Literal('trash')])),
  }) } }, async (request) => {
    const { workspaceId } = request.params;
    const { after, q, type, status, view, categoryId, locationId } = request.query;
    const actor = await identify(db, config, request);
    await requireWorkspace(db, actor, workspaceId, view === 'trash' ? 'inventory.manage' : 'inventory.read');
    const pageSize = Number(request.query.limit ?? 50);
    const search = q?.trim();
    const where: Prisma.AssetWhereInput = {
      workspaceId,
      deletedAt: view === 'trash' ? { not: null } : null,
      ...(view !== 'trash' && { archivedAt: view === 'archive' || status === 'ARCHIVED' ? { not: null } : null }),
      ...(after && { id: { gt: after } }), ...(categoryId && { categoryId }), ...(type && { type }),
      ...(locationId && { locationId }),
      ...(status && status !== 'ARCHIVED' && { status }),
      ...(search && searchAssets(search)),
    };
    const rows = await db.asset.findMany({ where, orderBy: { id: 'asc' }, take: pageSize + 1 });
    const items = rows.slice(0, pageSize).map(assetView);
    return { items, next: rows.length > pageSize ? items.at(-1)?.id : null };
  });

  app.get(`${base}/:id`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    const asset = assetView(await findAsset(db, workspaceId, id));
    return reply.header('ETag', `"${asset.version}"`).send(asset);
  });

  app.post(base, { schema: { params: workspaceParams, body: assetInput } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const asset = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'create', body: request.body }, false, async () => {
        const created = assetView(await addAsset(tx, workspaceId, actorId, await validateInventory(tx, workspaceId, request.body)));
        await audit(tx, request, 'asset.created', { actorId, workspaceId, entityId: created.id, newJson: created });
        return created;
      }));
    return reply.code(201).header('ETag', `"${asset.version}"`).send(asset);
  });

  app.patch(`${base}/:id`, { schema: { params: assetParams, body: assetPatch } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    const asset = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'update', id, version: String(version), body: request.body }, false, async () => {
      const prior = await findAsset(tx, workspaceId, id);
      if (prior.archivedAt) throw conflict('Der Gegenstand muss vor der Bearbeitung aus dem Archiv geholt werden.');
      if (request.body.type && request.body.type !== prior.type) throw conflict('Der Typ eines erfassten Gegenstands bleibt fest.');
      const current = asInput(prior);
      if (prior.categoryId === (request.body.categoryId ?? prior.categoryId) && request.body.categoryId !== null) delete current.customValues;
      const { data } = await validateInventory(tx, workspaceId, { ...current, ...request.body }, prior);
      const updated = assetView(await tx.asset.update({ where: { id, version }, data: { ...data, version: { increment: 1 } } }));
      await audit(tx, request, 'asset.updated', { actorId, workspaceId, entityId: id, oldJson: assetView(prior), newJson: updated });
      return updated;
    }));
    return reply.header('ETag', `"${asset.version}"`).send(asset);
  });

  for (const action of ['archive', 'restore', 'trash'] as const) {
    app.post(`${base}/:id/${action}`, { schema: { params: assetParams } }, async (request) => {
      const { workspaceId, id } = request.params;
      const version = requireVersion(request);
      return inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
        const previous = await findAsset(tx, workspaceId, id, action === 'restore');
        if (action !== 'restore' && await tx.assetPlacement.count({
          where: { workspaceId, OR: [{ assetId: id }, { parentId: id }] },
        })) throw conflict('Entferne zuerst die Containerzuordnung und den Inhalt.');
        if (action !== 'restore' && await tx.bookingItem.count({
          where: { workspaceId, assetId: id, booking: { status: 'ACTIVE' } },
        })) throw conflict('Der Gegenstand gehört zu einer aktiven Buchung.');
        if (action === 'restore' ? !previous.archivedAt && !previous.deletedAt
          : action === 'archive' && previous.archivedAt) throw conflict('Der Gegenstand hat diesen Status bereits.');
        const changes = action === 'restore' ? { archivedAt: previous.deletedAt ? previous.archivedAt : null, deletedAt: null }
          : action === 'trash' ? { deletedAt: new Date() } : { archivedAt: new Date() };
        const asset = assetView(await tx.asset.update({ where: { id, version }, data: { ...changes, version: { increment: 1 } } }));
        await audit(tx, request, `asset.${action}`, { actorId, workspaceId, entityId: id, oldJson: assetView(previous), newJson: asset });
        return asset;
      });
    });
  }

  app.post(`${base}/:id/duplicate`, {
    schema: { params: assetParams, body: Type.Object({ name: Type.Optional(name) }) },
  }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const asset = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'duplicate', id, body: request.body }, false, async () => {
        const source = await findAsset(tx, workspaceId, id);
        const input = {
          ...asInput(source), name: request.body.name ?? `${source.name.slice(0, 92)} (Kopie)`,
          serialNumber: null, status: 'AVAILABLE' as const,
        };
        const validated = await validateInventory(tx, workspaceId, input);
        const copy = assetView(await addAsset(tx, workspaceId, actorId, validated));
        await audit(tx, request, 'asset.duplicated', { actorId, workspaceId, entityId: copy.id, newJson: { ...copy, sourceId: source.id } });
        return copy;
      }));
    return reply.code(201).send(asset);
  });

  app.post(`${base}/bulk/preview`, {
    schema: { params: workspaceParams, body: Type.Object({ rows: bulkRows }) },
  }, async (request) => {
    const { workspaceId } = request.params;
    const actor = await identify(db, config, request);
    await requireWorkspace(db, actor, workspaceId, 'inventory.write');
    const rows = [];
    for (const [index, input] of request.body.rows.entries()) {
      try {
        const { prefix } = await validateInventory(db, workspaceId, input);
        rows.push({ row: index + 1, name: input.name.trim(), prefix, error: null });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        rows.push({ row: index + 1, name: input.name.trim(), prefix: null, error: error.message });
      }
    }
    const expiry = Date.now() + 15 * 60_000;
    const stamp = `${workspaceId}:${actor.user.id}:${expiry}:${fingerprint(request.body.rows)}`;
    const preview = rows.some((row) => row.error !== null) ? null : `${expiry}.${tokenDigest(stamp, config.sessionSecret)}`;
    return { rows, preview };
  });

  app.post(`${base}/bulk`, { schema: { params: workspaceParams, body: bulkSchema } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const { rows, preview } = request.body;
    const result = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'bulk.create', rows }, true, async () => {
        const [expiry, signature] = preview.split('.');
        const stamp = `${workspaceId}:${actorId}:${expiry}:${fingerprint(rows)}`;
        if (!signature || Number(expiry) < Date.now()
          || !tokenEquals(signature, tokenDigest(stamp, config.sessionSecret), config.sessionSecret)) {
          throw invalid('Die Vorschau ist abgelaufen oder die Zeilen wurden geändert.');
        }
        const desired = [];
        for (const [index, row] of rows.entries()) desired.push({ index, validated: await validateInventory(tx, workspaceId, row) });
        desired.sort((a, b) => a.validated.prefix.localeCompare(b.validated.prefix, 'en'));
        const created: { id: string; inventoryNumber: string }[] = [];
        for (const { index, validated } of desired) {
          const asset = await addAsset(tx, workspaceId, actorId, validated);
          created[index] = { id: asset.id, inventoryNumber: asset.inventoryNumber };
        }
        await audit(tx, request, 'asset.bulk_created', { actorId, workspaceId, newJson: { assets: created } });
        return { items: created };
      }));
    return reply.code(201).send(result);
  });

  app.patch(`${base}/bulk/edit`, { schema: { params: workspaceParams, body: Type.Object({
    items: Type.Array(Type.Object({ id: uuid, version: Type.String({ pattern: '^[1-9][0-9]{0,17}$' }) }), { minItems: 1, maxItems: 150 }),
    changes: Type.Object({
      categoryId: assetFields.categoryId, manufacturer: assetFields.manufacturer, condition: assetFields.condition, status: assetFields.status,
    }, { minProperties: 1 }),
  }) } }, (request) => {
    const { workspaceId } = request.params;
    const { items, changes } = request.body;
    if (new Set(items.map(({ id }) => id)).size !== items.length) throw invalid('Jeder Gegenstand darf nur einmal ausgewählt sein.');
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'bulk.edit', items, changes }, true, async () => {
        for (const { id, version } of items) {
          const previous = await findAsset(tx, workspaceId, id);
          if (previous.archivedAt || String(previous.version) !== version) throw conflict(`„${previous.name}“ wurde geändert oder archiviert.`);
          const input = asInput(previous);
          if (changes.categoryId === undefined) delete input.customValues;
          const { data } = await validateInventory(tx, workspaceId, { ...input, ...changes }, previous);
          const updated = await tx.asset.update({ where: { id, version: previous.version }, data: { ...data, version: { increment: 1 } } });
          await audit(tx, request, 'asset.updated', { actorId, workspaceId, entityId: id, oldJson: assetView(previous), newJson: assetView(updated) });
        }
        return { count: items.length };
      }));
  });

  app.get(`${base}/:id/history`, {
    schema: { params: assetParams, querystring: Type.Object({
      before: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,17}$' })),
    }) },
  }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    await findAsset(db, workspaceId, id);
    const records = await db.auditLog.findMany({
      where: { workspaceId, entityId: id, ...(request.query.before && { id: { lt: BigInt(request.query.before) } }) },
      take: 51, orderBy: { id: 'desc' },
    });
    const items = records.slice(0, 50).map(({ id, action, actorId, oldJson, newJson, createdAt }) => ({
      id: String(id), action, actorId, oldJson, newJson, createdAt,
    }));
    return { items, next: records.length > 50 ? items.at(-1)?.id : null };
  });
}
