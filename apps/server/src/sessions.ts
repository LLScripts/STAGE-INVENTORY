import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from './config.js';
import { cookieNames } from './access.js';
import { newToken, tokenDigest } from './credentials.js';
import { audit, unauthorized } from './http.js';
import type { Db, Tx } from './http.js';

const accessMs = 10 * 60_000;
const ordinarySessionMs = 12 * 60 * 60_000;
const rememberedSessionMs = 30 * 24 * 60 * 60_000;
const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/' } as const;

export async function lockUser(db: Tx, userId: string) {
  await db.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  return db.user.findUnique({ where: { id: userId } });
}

function generatePair(config: AppConfig) {
  const access = newToken();
  const refresh = newToken();
  return {
    access, refresh,
    accessHash: tokenDigest(access, config.sessionSecret),
    refreshHash: tokenDigest(refresh, config.sessionSecret),
  };
}

export async function createSession(db: Tx, config: AppConfig, request: FastifyRequest, userId: string, remember: boolean) {
  const tokens = generatePair(config);
  const now = Date.now();
  const session = await db.session.create({
    data: {
      userId, remember, device: (request.headers['user-agent'] ?? 'Unbekanntes Gerät').slice(0, 200),
      accessHash: tokens.accessHash, accessExpiresAt: new Date(now + accessMs),
      expiresAt: new Date(now + (remember ? rememberedSessionMs : ordinarySessionMs)),
      refreshTokens: { create: { hash: tokens.refreshHash } },
    },
  });
  return { ...tokens, session };
}

export function setSessionCookies(reply: FastifyReply, config: AppConfig, current: Awaited<ReturnType<typeof createSession>>) {
  const options = { ...cookieOptions, secure: config.secureCookies };
  const names = cookieNames(config);
  reply.setCookie(names.access, current.access, {
    ...options,
    ...(current.session.remember && { expires: current.session.accessExpiresAt }),
  });
  reply.setCookie(names.refresh, current.refresh, {
    ...options,
    ...(current.session.remember && { expires: current.session.expiresAt }),
  });
}

export function clearSessionCookies(reply: FastifyReply, config: AppConfig) {
  const options = { ...cookieOptions, secure: config.secureCookies };
  const names = cookieNames(config);
  reply.clearCookie(names.access, options);
  reply.clearCookie(names.refresh, options);
}

export async function refreshSession(db: Db, config: AppConfig, request: FastifyRequest) {
  const refresh = request.cookies[cookieNames(config).refresh];
  if (!refresh) throw unauthorized();
  const hash = tokenDigest(refresh, config.sessionSecret);
  const result = await db.$transaction(async (tx) => {
    const initial = await tx.refreshToken.findUnique({ where: { hash }, include: { session: true } });
    if (!initial) return null;
    const user = await lockUser(tx, initial.session.userId);
    if (!user || user.disabledAt) return null;
    const record = await tx.refreshToken.findUnique({ where: { hash }, include: { session: true } });
    const now = new Date();
    if (!record || record.session.revokedAt || record.session.expiresAt <= now) return null;
    if (record.usedAt) {
      await tx.session.update({ where: { id: record.sessionId }, data: { revokedAt: now } });
      await audit(tx, request, 'auth.refresh_replay', { actorId: user.id, entityId: record.sessionId });
      return null;
    }
    const tokens = generatePair(config);
    await tx.refreshToken.update({ where: { hash }, data: { usedAt: now } });
    const session = await tx.session.update({
      where: { id: record.sessionId }, data: {
        accessHash: tokens.accessHash, accessExpiresAt: new Date(Math.min(now.getTime() + accessMs, record.session.expiresAt.getTime())),
        refreshTokens: { create: { hash: tokens.refreshHash } },
      },
    });
    return { ...tokens, session };
  });
  if (!result) throw unauthorized();
  return result;
}

export async function logout(db: Db, config: AppConfig, request: FastifyRequest) {
  const names = cookieNames(config);
  const refresh = request.cookies[names.refresh];
  const access = request.cookies[names.access];
  const record = refresh ? await db.refreshToken.findUnique({
    where: { hash: tokenDigest(refresh, config.sessionSecret) }, include: { session: true },
  }) : null;
  const session = record?.session ?? (access ? await db.session.findUnique({
    where: { accessHash: tokenDigest(access, config.sessionSecret) },
  }) : null);
  if (!session) return;
  await db.$transaction(async (tx) => {
    await lockUser(tx, session.userId);
    const changed = await tx.session.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (changed.count) await audit(tx, request, 'auth.logout', { actorId: session.userId, entityId: session.id });
  });
}
