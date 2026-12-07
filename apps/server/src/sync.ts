import { Type } from '@sinclair/typebox';
import { requireSession, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { invalid, uuid, version, workspaceParams } from './http.js';
import type { Api, Db } from './http.js';
import { assetView } from './inventory-model.js';

const actions = ['asset.create', 'asset.update', 'asset.move', 'asset.stock', 'inventory.scan', 'packing.scan', 'repair.open'] as const;
const actionSchema = Type.Unsafe<typeof actions[number]>({ type: 'string', enum: actions });

export function registerSync(app: Api, dispatch: Pick<Api, 'inject'>, db: Db, config: AppConfig) {
  const base = '/workspaces/:workspaceId/sync';
  app.get(`${base}/pull`, { schema: { params: workspaceParams, querystring: Type.Object({
    cursor: Type.Optional(Type.String({ pattern: '^(0|[1-9][0-9]{0,17})$' })),
    epoch: Type.Optional(uuid),
  }) } }, async (request) => {
    const { workspaceId } = request.params;
    const identity = await requireSession(db, config, request);
    return db.$transaction(async (tx) => {
      await requireWorkspace(tx, identity, workspaceId, 'inventory.read');
      const installation = await tx.installation.findUniqueOrThrow({ where: { id: 1 }, select: { syncEpoch: true } });
      const epoch = installation.syncEpoch;
      const cursor = BigInt(request.query.cursor ?? 0);
      const maximum = await tx.syncChange.findFirst({ where: { workspaceId }, orderBy: { sequence: 'desc' } });
      const reset = request.query.epoch !== epoch || cursor > (maximum?.sequence ?? 0n);
      const start = reset ? 0n : cursor;
      const records = await tx.syncChange.findMany({
        where: { workspaceId, sequence: { gt: start } }, orderBy: { sequence: 'asc' }, take: 201,
      });
      const page = records.slice(0, 200);
      const current = await tx.asset.findMany({
        where: { workspaceId, id: { in: page.map((row) => row.entityId) } },
        include: { barcodes: { select: { value: true } } },
      });
      const assets = new Map(current.map((asset) => [asset.id, asset]));
      return {
        epoch, reset, cursor: String(page.at(-1)?.sequence ?? start), more: records.length > 200,
        changes: page.map((change) => {
          const asset = assets.get(change.entityId);
          const deleted = !asset || Boolean(asset.deletedAt);
          return {
            entityId: change.entityId, version: String(asset?.version ?? change.version),
            kind: deleted ? 'delete' : 'upsert',
            asset: !deleted && asset ? { ...assetView(asset), scanCodes: asset.barcodes.map(({ value }) => value) } : null,
          };
        }),
      };
    }, { isolationLevel: 'RepeatableRead' });
  });

  app.post(`${base}/push`, {
    schema: { params: workspaceParams, body: Type.Object({
      clientId: uuid,
      operations: Type.Array(Type.Object({
        operationId: uuid, entityId: uuid, action: actionSchema, baseVersion: Type.Optional(version),
        payload: Type.Record(Type.String(), Type.Unknown()), dependencies: Type.Array(uuid, { maxItems: 25, uniqueItems: true }),
        localTimestamp: Type.String({ format: 'date-time' }),
      }), { minItems: 1, maxItems: 40 }),
    }) },
  }, async (request) => {
    const { workspaceId } = request.params;
    const identity = await requireSession(db, config, request);
    await requireWorkspace(db, identity, workspaceId, 'inventory.read');
    const operations = request.body.operations;
    if (new Set(operations.map((operation) => operation.operationId)).size !== operations.length) {
      throw invalid('Eine Synchronisierungsanfrage darf jede Vorgangs-ID nur einmal enthalten.');
    }
    const root = `/api/v1/workspaces/${workspaceId}`;
    const known = new Set((await db.mutationReceipt.findMany({
      where: { workspaceId, actorId: identity.user.id, key: { in: [...new Set(operations.flatMap((op) => op.dependencies))] } },
      select: { key: true },
    })).map(({ key }) => key));
    const results = [];
    for (const op of operations) {
      const { operationId, entityId, action, baseVersion, payload } = op;
      if (op.dependencies.some((key) => !known.has(key))) {
        results.push({ operationId, state: 'pending', message: 'Ein vorheriger Vorgang ist noch offen.' });
        continue;
      }
      const paths = {
        'asset.create': `${root}/assets`,
        'asset.update': `${root}/assets/${entityId}`,
        'asset.move': `${root}/assets/${entityId}/move`,
        'asset.stock': `${root}/assets/${entityId}/stock`,
        'inventory.scan': `${root}/inventories/${entityId}/scan`,
        'packing.scan': `${root}/packing-lists/${entityId}/scan`,
        'repair.open': `${root}/repairs`,
      };
      const target = action === 'asset.create' ? { ...payload, id: entityId }
        : action === 'repair.open' ? { ...payload, assetId: entityId } : payload;
      const response = await dispatch.inject({
        method: action === 'asset.update' ? 'PATCH' : 'POST',
        url: paths[action], payload: target,
        headers: {
          origin: config.origin, cookie: request.headers.cookie ?? '', 'idempotency-key': operationId,
          ...(baseVersion && { 'if-match': `"${baseVersion}"` }),
        },
      });
      if (response.statusCode >= 200 && response.statusCode < 300) {
        known.add(operationId);
        results.push({ operationId, state: 'applied', result: response.json() });
      } else {
        const error = response.json() as { code?: string; message?: string };
        const state = response.statusCode === 409 ? 'conflict' : response.statusCode === 429 || response.statusCode >= 500 ? 'pending' : 'rejected';
        results.push({ operationId, state, code: error.code, message: error.message });
      }
    }
    return { results };
  });
}
