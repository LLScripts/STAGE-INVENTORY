import { Type } from '@sinclair/typebox';
import { dashboardWidgets, inventoryColumns } from '@stage/shared';
import { requireRecentAuth, requireSession, workspaceView } from './access.js';
import type { AppConfig } from './config.js';
import { hashPassword } from './credentials.js';
import { audit, forbidden, missing, name, passphrase, requireVersion, uuid } from './http.js';
import type { Api, Db } from './http.js';
import { lockUser } from './sessions.js';

const preferences = Type.Object({
  theme: Type.Optional(Type.Union([Type.Literal('system'), Type.Literal('dark'), Type.Literal('light')])),
  density: Type.Optional(Type.Union([Type.Literal('normal'), Type.Literal('compact')])),
  columns: Type.Optional(Type.Array(Type.Union(inventoryColumns.map((key) => Type.Literal(key))),
    { maxItems: inventoryColumns.length, uniqueItems: true })),
  dashboard: Type.Optional(Type.Array(Type.Union(dashboardWidgets.map((key) => Type.Literal(key))),
    { minItems: 1, maxItems: dashboardWidgets.length, uniqueItems: true })),
  printAfterSave: Type.Optional(Type.Union([Type.Literal('ask'), Type.Literal('off'), Type.Literal('auto')])),
  defaultPrinterId: Type.Optional(Type.Union([uuid, Type.Null()])),
});

export function registerAccounts(app: Api, db: Db, config: AppConfig) {
  app.get('/me', async (request) => {
    const { user, session } = await requireSession(db, config, request);
    const [memberships, totp] = await Promise.all([
      db.workspaceMember.findMany({
        where: { userId: user.id, workspace: { archivedAt: null } },
        include: { workspace: true, role: true },
        orderBy: [{ workspace: { kind: 'desc' } }, { workspace: { name: 'asc' } }],
      }),
      db.totpCredential.findUnique({ where: { userId: user.id } }),
    ]);
    return {
      id: user.id, username: user.username, displayName: user.displayName,
      isSystemAdmin: user.isSystemAdmin, version: String(user.version),
      totpEnabled: Boolean(totp?.encryptedSecret),
      reauthenticatedAt: session.reauthenticatedAt,
      workspaces: memberships.map(({ workspace, role }) => workspaceView(workspace, role.permissions)),
    };
  });

  app.patch('/me', { schema: { body: Type.Object({ displayName: name }) } }, async (request) => {
    const { user } = await requireSession(db, config, request);
    const expected = requireVersion(request);
    return db.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: user.id, version: expected }, data: {
          displayName: request.body.displayName.trim(), version: { increment: 1 },
        },
      });
      await audit(tx, request, 'account.updated', {
        actorId: user.id, entityId: user.id, oldJson: { displayName: user.displayName }, newJson: { displayName: updated.displayName },
      });
      return { displayName: updated.displayName, version: String(updated.version) };
    });
  });

  app.get('/me/preferences', async (request) => {
    const { user } = await requireSession(db, config, request);
    return (await db.userPreference.findUnique({ where: { userId: user.id } }))?.values ?? {};
  });

  app.patch('/me/preferences', { schema: { body: preferences } }, async (request) => {
    const { user } = await requireSession(db, config, request);
    return db.$transaction(async (tx) => {
      const current = await lockUser(tx, user.id);
      if (!current || current.disabledAt) throw forbidden();
      const last = await tx.userPreference.findUnique({ where: { userId: user.id } });
      const values = { ...(last?.values as Record<string, unknown> | undefined), ...request.body };
      return (await tx.userPreference.upsert({
        where: { userId: user.id },
        create: { userId: user.id, values: { ...values } as typeof request.body },
        update: { values: { ...values } as typeof request.body, version: { increment: 1 } },
      })).values;
    });
  });

  app.get('/me/sessions', async (request) => {
    const { user, session } = await requireSession(db, config, request);
    const records = await db.session.findMany({
      where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, device: true, createdAt: true, updatedAt: true, expiresAt: true },
      orderBy: { updatedAt: 'desc' }, take: 100,
    });
    return records.map((record) => ({ ...record, current: record.id === session.id }));
  });

  app.delete('/me/sessions/:id', { schema: { params: Type.Object({ id: uuid }) } }, async (request, reply) => {
    const { user } = await requireSession(db, config, request);
    await db.$transaction(async (tx) => {
      await lockUser(tx, user.id);
      const result = await tx.session.updateMany({
        where: { id: request.params.id, userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (!result.count) throw missing();
      await audit(tx, request, 'auth.session_revoked', { actorId: user.id, entityId: request.params.id });
    });
    return reply.code(204).send();
  });

  app.get('/users', {
    schema: { querystring: Type.Object({ after: Type.Optional(uuid) }) },
  }, async (request) => {
    const { user } = await requireSession(db, config, request);
    if (!user.isSystemAdmin) throw forbidden();
    const records = await db.user.findMany({
      where: request.query.after ? { id: { gt: request.query.after } } : {},
      orderBy: { id: 'asc' }, take: 51,
      select: { id: true, username: true, displayName: true, disabledAt: true, isSystemAdmin: true, version: true },
    });
    const items = records.slice(0, 50).map((record) => ({ ...record, version: String(record.version) }));
    return { items, next: records.length > 50 ? items.at(-1)?.id : null };
  });

  app.patch('/users/:id', {
    schema: { params: Type.Object({ id: uuid }), body: Type.Object({ disabled: Type.Boolean() }) },
  }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    if (!actor.user.isSystemAdmin) throw forbidden();
    requireRecentAuth(actor);
    const expected = requireVersion(request);
    const id = request.params.id;
    await db.$transaction(async (tx) => {
      const target = await lockUser(tx, id);
      if (!target) throw missing();
      if (target.isSystemAdmin) throw forbidden();
      const disabledAt = request.body.disabled ? new Date() : null;
      await tx.user.update({ where: { id, version: expected }, data: { disabledAt, version: { increment: 1 } } });
      if (disabledAt) {
        await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: disabledAt } });
        await tx.apiKey.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: disabledAt } });
        await tx.authChallenge.deleteMany({ where: { userId: id } });
      }
      await audit(tx, request, 'account.status_changed', {
        actorId: actor.user.id, entityId: id, oldJson: { disabled: Boolean(target.disabledAt) }, newJson: { disabled: Boolean(disabledAt) },
      });
    });
    return reply.code(204).send();
  });

  app.post('/users/:id/reset-password', {
    config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
    schema: { params: Type.Object({ id: uuid }), body: Type.Object({ newPassword: passphrase }) },
  }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    if (!actor.user.isSystemAdmin) throw forbidden();
    requireRecentAuth(actor);
    const passwordHash = await hashPassword(request.body.newPassword);
    const id = request.params.id;
    await db.$transaction(async (tx) => {
      const target = await lockUser(tx, id);
      if (!target) throw missing();
      if (target.isSystemAdmin) throw forbidden();
      const now = new Date();
      await tx.user.update({ where: { id }, data: { passwordHash, version: { increment: 1 } } });
      await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } });
      await tx.apiKey.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } });
      await tx.authChallenge.deleteMany({ where: { userId: id } });
      await audit(tx, request, 'account.password_reset', { actorId: actor.user.id, entityId: id });
    });
    return reply.code(204).send();
  });
}
