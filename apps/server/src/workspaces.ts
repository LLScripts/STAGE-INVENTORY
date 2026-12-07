import { Type } from '@sinclair/typebox';
import {
  createWorkspace, identify, permissions, requireRecentAuth, requireSession, requireWorkspace, workspaceView,
} from './access.js';
import type { AppConfig } from './config.js';
import { hashPassword, newToken, tokenDigest } from './credentials.js';
import { audit, conflict, forbidden, invalid, missing, name, passphrase, requireVersion, tokenInput, username, uuid, workspaceParams } from './http.js';
import type { Api, Db, Tx } from './http.js';

const idParams = Type.Object({ workspaceId: uuid, id: uuid });
const roleFields = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 64, pattern: '\\S' }),
  permissions: Type.Array(Type.Union(permissions.map((permission) => Type.Literal(permission))), { maxItems: permissions.length, uniqueItems: true }),
});
const keyScopes = Type.Array(Type.Union([
  Type.Literal('inventory.read'), Type.Literal('inventory.write'), Type.Literal('inventory.manage'), Type.Literal('print.use'),
]), { minItems: 1, maxItems: 4, uniqueItems: true });

function roleView(role: { id: string; name: string; systemCode: string | null; permissions: string[]; version: bigint }) {
  return { id: role.id, name: role.name, systemCode: role.systemCode, permissions: role.permissions, version: String(role.version) };
}

async function lockWorkspace(db: Tx, workspaceId: string) {
  await db.$queryRaw`SELECT id FROM workspaces WHERE id = ${workspaceId}::uuid FOR UPDATE`;
}

export function registerWorkspaces(app: Api, db: Db, config: AppConfig) {
  app.get('/workspaces', async (request) => {
    const identity = await identify(db, config, request);
    const memberships = await db.workspaceMember.findMany({
      where: {
        userId: identity.user.id, workspace: { archivedAt: null },
        ...(identity.kind === 'key' && { workspaceId: identity.workspaceId }),
      },
      include: { workspace: true, role: true },
      orderBy: { workspace: { name: 'asc' } },
    });
    return memberships.map(({ workspace, role }) => workspaceView(workspace,
      role.permissions.filter((permission) => identity.kind !== 'key' || identity.scope.includes(permission))));
  });

  app.post('/workspaces', {
    schema: { body: Type.Object({ name, kind: Type.Union([Type.Literal('PRIVATE'), Type.Literal('SHARED')]) }) },
  }, async (request, reply) => {
    const { user } = await requireSession(db, config, request);
    const workspace = await db.$transaction(async (tx) => {
      const record = await createWorkspace(tx, user.id, request.body.name.trim(), request.body.kind);
      await audit(tx, request, 'workspace.created', { actorId: user.id, workspaceId: record.id, entityId: record.id });
      return record;
    });
    return reply.code(201).send(workspaceView(workspace, [...permissions]));
  });

  app.patch('/workspaces/:workspaceId', {
    schema: { params: workspaceParams, body: Type.Object({ name }) },
  }, async (request) => {
    const actor = await requireSession(db, config, request);
    const { workspaceId } = request.params;
    const expected = requireVersion(request);
    return db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const { role, workspace } = await requireWorkspace(tx, actor, workspaceId, 'workspace.manage');
      const record = await tx.workspace.update({
        where: { id: workspaceId, version: expected }, data: { name: request.body.name.trim(), version: { increment: 1 } },
      });
      await audit(tx, request, 'workspace.updated', {
        actorId: actor.user.id, workspaceId, entityId: workspaceId,
        oldJson: { name: workspace.name }, newJson: { name: record.name },
      });
      return workspaceView(record, role.permissions);
    });
  });

  app.delete('/workspaces/:workspaceId', { schema: { params: workspaceParams } }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    const { workspaceId } = request.params;
    const expected = requireVersion(request);
    await db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const { workspace } = await requireWorkspace(tx, actor, workspaceId, 'workspace.manage');
      if (workspace.ownerId !== actor.user.id) throw forbidden();
      await tx.workspace.update({
        where: { id: workspaceId, version: expected }, data: { archivedAt: new Date(), version: { increment: 1 } },
      });
      await audit(tx, request, 'workspace.archived', { actorId: actor.user.id, workspaceId, entityId: workspaceId });
    });
    return reply.code(204).send();
  });

  app.get('/workspaces/:workspaceId/roles', { schema: { params: workspaceParams } }, async (request) => {
    const identity = await requireSession(db, config, request);
    const { workspaceId } = request.params;
    await requireWorkspace(db, identity, workspaceId, 'workspace.manage');
    const roles = await db.role.findMany({ where: { workspaceId }, orderBy: { name: 'asc' } });
    return roles.map(roleView);
  });

  app.post('/workspaces/:workspaceId/roles', {
    schema: { params: workspaceParams, body: roleFields },
  }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    const { workspaceId } = request.params;
    const role = await db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const membership = await requireWorkspace(tx, actor, workspaceId, 'workspace.manage');
      if (membership.workspace.ownerId !== actor.user.id) throw forbidden();
      const created = await tx.role.create({
        data: { workspaceId, name: request.body.name.trim(), permissions: request.body.permissions },
      });
      await audit(tx, request, 'role.created', { actorId: actor.user.id, workspaceId, entityId: created.id, newJson: roleView(created) });
      return created;
    });
    return reply.code(201).send(roleView(role));
  });

  app.patch('/workspaces/:workspaceId/roles/:id', {
    schema: { params: idParams, body: roleFields },
  }, async (request) => {
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    const { workspaceId, id } = request.params;
    const expected = requireVersion(request);
    return db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const { workspace } = await requireWorkspace(tx, actor, workspaceId, 'workspace.manage');
      if (workspace.ownerId !== actor.user.id) throw forbidden();
      const old = await tx.role.findUnique({ where: { workspaceId_id: { workspaceId, id } } });
      if (!old || old.systemCode) throw missing();
      const role = await tx.role.update({
        where: { id, version: expected },
        data: { name: request.body.name.trim(), permissions: request.body.permissions, version: { increment: 1 } },
      });
      await audit(tx, request, 'role.changed', { actorId: actor.user.id, workspaceId, entityId: id, oldJson: roleView(old), newJson: roleView(role) });
      return roleView(role);
    });
  });

  app.delete('/workspaces/:workspaceId/roles/:id', { schema: { params: idParams } }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    const { workspaceId, id } = request.params;
    const expected = requireVersion(request);
    await db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const { workspace } = await requireWorkspace(tx, actor, workspaceId, 'workspace.manage');
      if (workspace.ownerId !== actor.user.id) throw forbidden();
      const old = await tx.role.findUnique({ where: { workspaceId_id: { workspaceId, id } } });
      if (!old || old.systemCode) throw missing();
      await tx.role.delete({ where: { id, version: expected } });
      await audit(tx, request, 'role.deleted', { actorId: actor.user.id, workspaceId, entityId: id, oldJson: roleView(old) });
    });
    return reply.code(204).send();
  });

  app.get('/workspaces/:workspaceId/members', { schema: { params: workspaceParams } }, async (request) => {
    const actor = await requireSession(db, config, request);
    const { workspaceId } = request.params;
    const { workspace } = await requireWorkspace(db, actor, workspaceId, 'workspace.manage');
    const members = await db.workspaceMember.findMany({
      where: { workspaceId }, orderBy: { user: { displayName: 'asc' } },
      include: { user: { select: { username: true, displayName: true } }, role: true },
    });
    return members.map((member) => ({
      id: member.userId, ...member.user, role: roleView(member.role),
      owner: workspace.ownerId === member.userId, version: String(member.version),
    }));
  });

  app.patch('/workspaces/:workspaceId/members/:id', {
    schema: { params: idParams, body: Type.Object({ roleId: uuid }) },
  }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    const { workspaceId, id: userId } = request.params;
    const expected = requireVersion(request);
    await db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const { workspace, role: actorRole } = await requireWorkspace(tx, actor, workspaceId, 'workspace.manage');
      if (workspace.ownerId === userId || actor.user.id === userId) throw forbidden();
      const key = { workspaceId_userId: { workspaceId, userId } };
      const prior = await tx.workspaceMember.findUnique({ where: key, include: { role: true } });
      const role = await tx.role.findUnique({ where: { workspaceId_id: { workspaceId, id: request.body.roleId } } });
      if (!prior || !role) throw missing();
      if ([...prior.role.permissions, ...role.permissions].some((grant) => !actorRole.permissions.includes(grant))) throw forbidden();
      await tx.workspaceMember.update({
        where: { ...key, version: expected }, data: { roleId: role.id, version: { increment: 1 } },
      });
      await audit(tx, request, 'member.role_changed', {
        actorId: actor.user.id, workspaceId, entityId: userId, oldJson: { roleId: prior.roleId }, newJson: { roleId: role.id },
      });
    });
    return reply.code(204).send();
  });

  app.delete('/workspaces/:workspaceId/members/:id', { schema: { params: idParams } }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    const { workspaceId, id: userId } = request.params;
    const expected = requireVersion(request);
    await db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const { workspace, role: actorRole } = await requireWorkspace(tx, actor, workspaceId, 'workspace.manage');
      if (workspace.ownerId === userId || actor.user.id === userId) throw forbidden();
      const key = { workspaceId_userId: { workspaceId, userId } };
      const prior = await tx.workspaceMember.findUnique({ where: key, include: { role: true } });
      if (!prior) throw missing();
      if (prior.role.permissions.some((grant) => !actorRole.permissions.includes(grant))) throw forbidden();
      await tx.workspaceMember.delete({ where: { ...key, version: expected } });
      await tx.apiKey.updateMany({ where: { workspaceId, userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await audit(tx, request, 'member.revoked', { actorId: actor.user.id, workspaceId, entityId: userId });
    });
    return reply.code(204).send();
  });

  app.get('/workspaces/:workspaceId/invitations', { schema: { params: workspaceParams } }, async (request) => {
    const actor = await requireSession(db, config, request);
    const { workspaceId } = request.params;
    await requireWorkspace(db, actor, workspaceId, 'workspace.manage');
    return db.invitation.findMany({
      where: { workspaceId }, take: 100, orderBy: { createdAt: 'desc' },
      select: { id: true, username: true, roleId: true, expiresAt: true, usedAt: true, revokedAt: true },
    });
  });

  app.post('/workspaces/:workspaceId/invitations', {
    schema: { params: workspaceParams, body: Type.Object({ username, roleId: uuid }) },
  }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    const { workspaceId } = request.params;
    const token = newToken();
    const invited = request.body.username.toLowerCase();
    const record = await db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const { workspace, role: actorRole } = await requireWorkspace(tx, actor, workspaceId, 'workspace.manage');
      if (workspace.kind !== 'SHARED') throw forbidden();
      const role = await tx.role.findUnique({ where: { workspaceId_id: { workspaceId, id: request.body.roleId } } });
      if (!role) throw missing();
      if (role.permissions.some((grant) => !actorRole.permissions.includes(grant))) throw forbidden();
      const membership = await tx.workspaceMember.findFirst({ where: { workspaceId, user: { username: invited } } });
      if (membership) throw conflict('Das Konto ist bereits Mitglied.');
      const now = new Date();
      await tx.invitation.updateMany({ where: { workspaceId, username: invited, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      const invitation = await tx.invitation.create({
        data: { workspaceId, username: invited, roleId: role.id, tokenHash: tokenDigest(token, config.sessionSecret), expiresAt: new Date(now.getTime() + 72 * 3600_000) },
        select: { id: true, expiresAt: true },
      });
      await audit(tx, request, 'invitation.created', { actorId: actor.user.id, workspaceId, entityId: invitation.id });
      return invitation;
    });
    return reply.code(201).send({ ...record, token });
  });

  app.delete('/workspaces/:workspaceId/invitations/:id', { schema: { params: idParams } }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    const { workspaceId, id } = request.params;
    await db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      await requireWorkspace(tx, actor, workspaceId, 'workspace.manage');
      const result = await tx.invitation.updateMany({
        where: { id, workspaceId, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() },
      });
      if (!result.count) throw missing();
      await audit(tx, request, 'invitation.revoked', { actorId: actor.user.id, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });

  app.post('/invitations/accept', {
    config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
    schema: { body: Type.Object({ token: tokenInput, displayName: Type.Optional(name), password: Type.Optional(passphrase) }) },
  }, async (request, reply) => {
    const { token, displayName, password } = request.body;
    const hash = tokenDigest(token, config.sessionSecret);
    const initial = await db.invitation.findUnique({ where: { tokenHash: hash } });
    if (!initial || initial.revokedAt || initial.usedAt || initial.expiresAt <= new Date()) throw missing();
    const existing = await db.user.findUnique({ where: { username: initial.username } });
    const actor = existing ? await requireSession(db, config, request) : null;
    if (existing && actor?.user.id !== existing.id) throw forbidden();
    if (!existing && (!displayName || !password)) throw invalid('Anzeigename und Passwort sind für ein neues Konto erforderlich.');
    const passwordHash = !existing && password ? await hashPassword(password) : null;
    await db.$transaction(async (tx) => {
      await lockWorkspace(tx, initial.workspaceId);
      const invitation = await tx.invitation.findUnique({ where: { tokenHash: hash }, include: { workspace: true } });
      if (!invitation || invitation.revokedAt || invitation.usedAt || invitation.expiresAt <= new Date()
        || invitation.workspace.archivedAt) throw missing();
      const user = existing ?? await tx.user.create({
        data: { username: invitation.username, displayName: displayName!.trim(), passwordHash: passwordHash! },
      });
      if (!existing) await createWorkspace(tx, user.id, 'Privates Inventar', 'PRIVATE');
      await tx.workspaceMember.create({ data: { workspaceId: invitation.workspaceId, userId: user.id, roleId: invitation.roleId } });
      await tx.invitation.update({ where: { id: invitation.id }, data: { usedAt: new Date() } });
      await audit(tx, request, 'invitation.accepted', { actorId: user.id, workspaceId: invitation.workspaceId, entityId: invitation.id });
    });
    return reply.code(204).send();
  });

  app.get('/workspaces/:workspaceId/api-keys', { schema: { params: workspaceParams } }, async (request) => {
    const actor = await requireSession(db, config, request);
    const { workspaceId } = request.params;
    await requireWorkspace(db, actor, workspaceId, 'inventory.read');
    return db.apiKey.findMany({
      where: { workspaceId, userId: actor.user.id }, take: 100, orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, scope: true, expiresAt: true, revokedAt: true, createdAt: true },
    });
  });

  app.post('/workspaces/:workspaceId/api-keys', {
    schema: { params: workspaceParams, body: Type.Object({ name, scope: keyScopes, days: Type.Integer({ minimum: 1, maximum: 90 }) }) },
  }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    const { workspaceId } = request.params;
    const token = `stage_${newToken()}`;
    const record = await db.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const { role } = await requireWorkspace(tx, actor, workspaceId, 'inventory.read');
      if (request.body.scope.some((grant) => !role.permissions.includes(grant))) throw forbidden();
      const key = await tx.apiKey.create({
        data: {
          workspaceId, userId: actor.user.id, hash: tokenDigest(token, config.sessionSecret), name: request.body.name.trim(),
          scope: request.body.scope, expiresAt: new Date(Date.now() + request.body.days * 86400_000),
        },
        select: { id: true, name: true, scope: true, expiresAt: true },
      });
      await audit(tx, request, 'api_key.created', { actorId: actor.user.id, workspaceId, entityId: key.id, newJson: { scope: key.scope } });
      return key;
    });
    return reply.code(201).send({ ...record, token });
  });

  app.delete('/workspaces/:workspaceId/api-keys/:id', { schema: { params: idParams } }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    const { workspaceId, id } = request.params;
    await db.$transaction(async (tx) => {
      await requireWorkspace(tx, actor, workspaceId, 'inventory.read');
      const changed = await tx.apiKey.updateMany({
        where: { workspaceId, id, userId: actor.user.id, revokedAt: null }, data: { revokedAt: new Date() },
      });
      if (!changed.count) throw missing();
      await audit(tx, request, 'api_key.revoked', { actorId: actor.user.id, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });

  app.get('/workspaces/:workspaceId/audit', {
    schema: { params: workspaceParams, querystring: Type.Object({
      before: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,17}$' })),
    }) },
  }, async (request) => {
    const actor = await requireSession(db, config, request);
    const { workspaceId } = request.params;
    await requireWorkspace(db, actor, workspaceId, 'workspace.manage');
    const entries = await db.auditLog.findMany({
      where: { workspaceId, ...(request.query.before && { id: { lt: BigInt(request.query.before) } }) },
      take: 51, orderBy: { id: 'desc' },
    });
    const items = entries.slice(0, 50).map((item) => ({ ...item, id: String(item.id) }));
    return { items, next: entries.length > 50 ? items.at(-1)?.id : null };
  });
}
