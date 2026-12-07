import { Type } from '@sinclair/typebox';
import { fileTypeFromBuffer } from 'file-type';
import type { FastifyRequest } from 'fastify';
import { requireSession, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { audit, invalid, requireVersion, workspaceParams } from './http.js';
import type { Api, Db } from './http.js';
import { assetParams, findAsset, inventoryMutation } from './inventory-model.js';

export function registerDashboard(app: Api, db: Db, config: AppConfig) {
  const root = '/workspaces/:workspaceId';
  async function identity(request: FastifyRequest, workspaceId: string) {
    const actor = await requireSession(db, config, request);
    await requireWorkspace(db, actor, workspaceId, 'inventory.read');
    return actor;
  }
  const visible = { archivedAt: null, deletedAt: null } as const;
  const assetSelect = { id: true, name: true, inventoryNumber: true, type: true } as const;

  app.get(`${root}/dashboard`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    const { user } = await identity(request, workspaceId);
    const now = new Date();
    const horizon = new Date(+now + 30 * 86400_000);
    const [
      inventory, prices, loans, late, defects, maintenance, categories, directory, favorites, recent, activity,
    ] = await Promise.all([
      db.asset.count({ where: { workspaceId, ...visible } }),
      db.asset.groupBy({ by: ['currency'], where: { workspaceId, ...visible, purchasePrice: { not: null } }, _sum: { purchasePrice: true }, _count: true }),
      db.booking.count({ where: { workspaceId, type: 'LOAN', status: 'ACTIVE' } }),
      db.booking.count({ where: { workspaceId, type: 'LOAN', status: 'ACTIVE', endAt: { lt: now } } }),
      db.repair.count({ where: { workspaceId, resolvedAt: null, asset: visible } }),
      db.maintenanceTask.count({ where: { workspaceId, archivedAt: null, nextDue: { lte: horizon }, asset: visible } }),
      db.asset.groupBy({ by: ['categoryId'], where: { workspaceId, ...visible }, _count: true }),
      db.category.findMany({ where: { workspaceId }, select: { id: true, name: true } }),
      db.favorite.findMany({ where: { workspaceId, userId: user.id, asset: visible }, orderBy: { createdAt: 'desc' },
        take: 30, select: { asset: { select: assetSelect } } }),
      db.recentAsset.findMany({ where: { workspaceId, userId: user.id, asset: visible }, orderBy: { seenAt: 'desc' },
        take: 10, select: { asset: { select: assetSelect } } }),
      db.auditLog.findMany({ where: { workspaceId, OR: [
        { action: { startsWith: 'asset.' } }, { action: { startsWith: 'booking.' } }, { action: { startsWith: 'inventory.' } },
        { action: { startsWith: 'repair.' } }, { action: { startsWith: 'maintenance.' } },
      ] }, take: 10, orderBy: { id: 'desc' }, select: { id: true, action: true, createdAt: true } }),
    ]);
    const labels = new Map(directory.map((item) => [item.id, item.name]));
    return {
      inventory, loans, late, defects, maintenance,
      priceCounts: prices.reduce((count, row) => count + row._count, 0),
      values: prices.filter(({ currency }) => currency).map((price) => ({ currency: price.currency, value: price._sum.purchasePrice?.toFixed(2) ?? '0.00' })),
      categories: categories.map((category) => ({
        id: category.categoryId, name: category.categoryId ? labels.get(category.categoryId) ?? 'Ehemalige Kategorie' : 'Ohne Kategorie',
        count: category._count,
      })).sort((first, second) => second.count - first.count),
      favorites: favorites.map(({ asset }) => asset), recent: recent.map(({ asset }) => asset),
      activity: activity.map((entry) => ({ ...entry, id: String(entry.id) })),
    };
  });

  app.get(`${root}/assets/:id/favorite`, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    const { user } = await identity(request, workspaceId);
    await findAsset(db, workspaceId, id);
    return { favorite: Boolean(await db.favorite.findUnique({ where: { workspaceId_userId_assetId: { workspaceId, userId: user.id, assetId: id } } })) };
  });

  app.put(`${root}/assets/:id/favorite`, { schema: { params: assetParams, body: Type.Object({ favorite: Type.Boolean() }) } }, async (request) => {
    const { workspaceId, id } = request.params;
    const { user } = await identity(request, workspaceId);
    const { favorite } = request.body;
    await findAsset(db, workspaceId, id);
    const data = { workspaceId, userId: user.id, assetId: id };
    if (favorite) await db.favorite.upsert({ where: { workspaceId_userId_assetId: data }, create: data, update: {} });
    else await db.favorite.deleteMany({ where: data });
    return { favorite };
  });

  app.post(`${root}/assets/:id/recent`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const { user } = await identity(request, workspaceId);
    await findAsset(db, workspaceId, id);
    const data = { workspaceId, userId: user.id, assetId: id };
    const seenAt = new Date();
    await db.recentAsset.upsert({ where: { workspaceId_userId_assetId: data }, create: { ...data, seenAt }, update: { seenAt } });
    return reply.code(204).send();
  });

  app.get(`${root}/branding`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await identity(request, workspaceId);
    const workspace = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId },
      select: { brandName: true, brandLogo: true, version: true } });
    return { ...workspace, version: String(workspace.version) };
  });

  app.put(`${root}/branding`, { schema: { params: workspaceParams, body: Type.Object({
    name: Type.Union([Type.String({ maxLength: 100, pattern: '\\S' }), Type.Null()]),
    logo: Type.Union([Type.String({ maxLength: 350000 }), Type.Null()]),
  }) } }, (request) => {
    const { workspaceId } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'workspace.manage', async (tx, actorId) => {
      const { name, logo } = request.body;
      if (logo) {
        const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(logo);
        if (!match?.[2]) throw invalid('Das Logo muss ein PNG- oder JPEG-Bild sein.');
        const bytes = Buffer.from(match[2], 'base64');
        const format = await fileTypeFromBuffer(bytes).catch(() => undefined);
        if (bytes.length > 250 * 1024 || format?.mime !== match[1]) throw invalid('Das Logo muss ein gültiges PNG oder JPEG bis 250 KB sein.');
      }
      const updated = await tx.workspace.update({ where: { id: workspaceId, version },
        data: { brandName: name?.trim() ?? null, brandLogo: logo, version: { increment: 1 } },
        select: { brandName: true, brandLogo: true, version: true } });
      await audit(tx, request, 'branding.updated', { actorId, workspaceId, entityId: workspaceId });
      return { ...updated, version: String(updated.version) };
    });
  });
}
