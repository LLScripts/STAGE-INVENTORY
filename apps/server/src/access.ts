import type { FastifyRequest } from 'fastify';
import type { Session, User } from '@stage/database';
import { initialCategories } from '@stage/shared';
import type { AppConfig } from './config.js';
import { tokenDigest } from './credentials.js';
import { forbidden, missing, unauthorized } from './http.js';
import type { Db, Tx } from './http.js';

export const permissions = ['inventory.read', 'inventory.write', 'inventory.manage', 'workspace.manage', 'print.use'] as const;
export type Permission = typeof permissions[number];

const defaultRoles = [
  { systemCode: 'ADMIN', name: 'Admin', permissions: [...permissions] },
  { systemCode: 'MANAGER', name: 'Manager', permissions: ['inventory.read', 'inventory.write', 'inventory.manage', 'print.use'] },
  { systemCode: 'STAFF', name: 'Mitarbeiter', permissions: ['inventory.read', 'inventory.write', 'print.use'] },
  { systemCode: 'VIEWER', name: 'Betrachter', permissions: ['inventory.read'] },
];

export async function createWorkspace(db: Tx, userId: string, name: string, kind: 'PRIVATE' | 'SHARED') {
  const workspace = await db.workspace.create({
    data: {
      ownerId: userId, name, kind, roles: { create: defaultRoles },
      categories: { create: initialCategories.map(([label, prefix]) => ({ name: label, prefix })) },
    },
    include: { roles: true },
  });
  const admin = workspace.roles.find((role) => role.systemCode === 'ADMIN');
  if (!admin) throw new Error('Adminrolle fehlt.');
  await db.workspaceMember.create({ data: { workspaceId: workspace.id, userId, roleId: admin.id } });
  return workspace;
}

export interface SessionIdentity { kind: 'session'; user: User; session: Session }
interface KeyIdentity { kind: 'key'; user: User; scope: string[]; workspaceId: string }
export type Identity = SessionIdentity | KeyIdentity;

export function cookieNames(config: AppConfig) {
  const prefix = config.secureCookies ? '__Host-' : '';
  return { access: `${prefix}stage_access`, refresh: `${prefix}stage_refresh` };
}

export async function identify(db: Db, config: AppConfig, request: FastifyRequest): Promise<Identity> {
  const now = new Date();
  const authorization = request.headers.authorization;
  if (authorization) {
    const value = /^Bearer (stage_[A-Za-z0-9_-]{43})$/.exec(authorization)?.[1];
    if (!value) throw unauthorized();
    const key = await db.apiKey.findUnique({
      where: { hash: tokenDigest(value, config.sessionSecret), revokedAt: null, expiresAt: { gt: now } },
      include: { user: true },
    });
    if (!key || key.user.disabledAt) throw unauthorized();
    return { kind: 'key', user: key.user, scope: key.scope, workspaceId: key.workspaceId };
  }
  const value = request.cookies[cookieNames(config).access];
  if (!value) throw unauthorized();
  const session = await db.session.findUnique({
    where: {
      accessHash: tokenDigest(value, config.sessionSecret),
      revokedAt: null, expiresAt: { gt: now }, accessExpiresAt: { gt: now },
    },
    include: { user: true },
  });
  if (!session || session.user.disabledAt) throw unauthorized();
  const { user, ...record } = session;
  return { kind: 'session', user, session: record };
}

export async function requireSession(db: Db, config: AppConfig, request: FastifyRequest) {
  const identity = await identify(db, config, request);
  if (identity.kind !== 'session') throw forbidden();
  return identity;
}

export function requireRecentAuth(identity: SessionIdentity) {
  if (Date.now() - identity.session.reauthenticatedAt.getTime() > 5 * 60_000) {
    throw forbidden();
  }
}

export async function requireWorkspace(db: Tx, identity: Identity, workspaceId: string, permission: Permission) {
  if (identity.kind === 'key' && (identity.workspaceId !== workspaceId || !identity.scope.includes(permission))) {
    throw forbidden();
  }
  const membership = await db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: identity.user.id } },
    include: { role: true, workspace: true, user: { select: { disabledAt: true } } },
  });
  if (!membership || membership.workspace.archivedAt || membership.user.disabledAt) throw missing();
  if (!membership.role.permissions.includes(permission)) throw forbidden();
  return membership;
}

export function workspaceView(workspace: { id: string; name: string; kind: string; version: bigint }, grants: string[]) {
  return { id: workspace.id, name: workspace.name, kind: workspace.kind, version: String(workspace.version), permissions: grants };
}
