import { randomBytes } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import {
  createTotp, decryptSecret, encryptSecret, hashPassword, newToken, tokenDigest, tokenEquals, verifyPassword, verifyTotp,
} from './credentials.js';
import { createWorkspace, requireSession } from './access.js';
import type { AppConfig } from './config.js';
import { audit, conflict, name, passphrase, passwordInput, tokenInput, unauthorized, username } from './http.js';
import type { Api, Db, Tx } from './http.js';
import { clearSessionCookies, createSession, lockUser, logout, refreshSession, setSessionCookies } from './sessions.js';

const rate = { rateLimit: { max: 8, timeWindow: '1 minute' } };
const otpInput = Type.String({ minLength: 6, maxLength: 32, pattern: '^[a-zA-Z0-9-]+$' });

async function factor(db: Tx, config: AppConfig, userId: string, token: string | undefined) {
  const credential = await db.totpCredential.findUnique({ where: { userId } });
  if (!credential?.encryptedSecret) return true;
  if (!token) return false;
  const now = new Date();
  const step = verifyTotp(decryptSecret(credential.encryptedSecret, config.encryptionKey, userId), token, now);
  if (step !== null && step > credential.lastStep) {
    await db.totpCredential.update({ where: { userId }, data: { lastStep: step } });
    return true;
  }
  const normalized = token.replaceAll('-', '').toLowerCase();
  if (!/^[a-f0-9]{20}$/.test(normalized)) return false;
  const used = await db.recoveryCode.updateMany({
    where: { userId, hash: tokenDigest(`${userId}:${normalized}`, config.sessionSecret), usedAt: null },
    data: { usedAt: now },
  });
  return used.count === 1;
}

export function registerAuth(app: Api, db: Db, config: AppConfig) {
  app.get('/setup', async () => ({
    configured: Boolean(await db.installation.findUnique({ where: { id: 1 } })),
    available: Boolean(config.setupToken),
  }));

  app.post('/setup', {
    config: rate,
    schema: { body: Type.Object({ token: tokenInput, username, password: passphrase, displayName: name, workspaceName: name }) },
  }, async (request, reply) => {
    const input = request.body;
    if (!config.setupToken || !tokenEquals(input.token, config.setupToken, config.sessionSecret)) throw unauthorized();
    if (await db.installation.findUnique({ where: { id: 1 } })) throw conflict('Die Einrichtung ist bereits abgeschlossen.');
    const passwordHash = await hashPassword(input.password);
    await db.$transaction(async (tx) => {
      await tx.installation.create({ data: { id: 1 } });
      const user = await tx.user.create({
        data: { username: input.username.toLowerCase(), passwordHash, displayName: input.displayName.trim(), isSystemAdmin: true },
      });
      await createWorkspace(tx, user.id, 'Privates Inventar', 'PRIVATE');
      await createWorkspace(tx, user.id, input.workspaceName.trim(), 'SHARED');
      await audit(tx, request, 'setup.completed', { actorId: user.id });
    });
    return reply.code(201).send({ configured: true });
  });

  app.post('/auth/login', {
    config: rate,
    schema: { body: Type.Object({ username, password: passwordInput, remember: Type.Optional(Type.Boolean()) }) },
  }, async (request, reply) => {
    const initial = await db.user.findUnique({ where: { username: request.body.username.toLowerCase() } });
    const valid = await verifyPassword(request.body.password, initial?.passwordHash);
    if (!initial || !valid || initial.disabledAt) {
      await audit(db, request, 'auth.denied');
      throw unauthorized();
    }
    const remember = request.body.remember ?? false;
    const result = await db.$transaction(async (tx) => {
      const current = await lockUser(tx, initial.id);
      if (!current || current.disabledAt || current.passwordHash !== initial.passwordHash) throw unauthorized();
      const totp = await tx.totpCredential.findUnique({ where: { userId: current.id } });
      if (totp?.encryptedSecret) {
        const challenge = newToken();
        await tx.authChallenge.create({
          data: { hash: tokenDigest(challenge, config.sessionSecret), userId: current.id, expiresAt: new Date(Date.now() + 180_000), remember },
        });
        return { challenge };
      }
      const session = await createSession(tx, config, request, current.id, remember);
      await audit(tx, request, 'auth.login', { actorId: current.id, entityId: session.session.id });
      return { session };
    });
    if ('challenge' in result) return { requiresTotp: true, challenge: result.challenge };
    setSessionCookies(reply, config, result.session);
    return { requiresTotp: false };
  });

  app.post('/auth/totp/verify', {
    config: rate, schema: { body: Type.Object({ challenge: tokenInput, code: otpInput }) },
  }, async (request, reply) => {
    const hash = tokenDigest(request.body.challenge, config.sessionSecret);
    const result = await db.$transaction(async (tx) => {
      const initial = await tx.authChallenge.findUnique({ where: { hash } });
      if (!initial) return null;
      const user = await lockUser(tx, initial.userId);
      const challenge = await tx.authChallenge.findUnique({ where: { hash } });
      if (!user || user.disabledAt || !challenge || challenge.usedAt || challenge.expiresAt <= new Date()) return null;
      const enabled = await tx.totpCredential.findUnique({ where: { userId: user.id } });
      if (!enabled?.encryptedSecret || !await factor(tx, config, user.id, request.body.code)) return null;
      await tx.authChallenge.update({ where: { hash }, data: { usedAt: new Date() } });
      const session = await createSession(tx, config, request, user.id, challenge.remember);
      await audit(tx, request, 'auth.login_totp', { actorId: user.id, entityId: session.session.id });
      return session;
    });
    if (!result) {
      await audit(db, request, 'auth.totp_denied');
      throw unauthorized();
    }
    setSessionCookies(reply, config, result);
    return { requiresTotp: false };
  });

  app.post('/auth/refresh', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
    setSessionCookies(reply, config, await refreshSession(db, config, request));
    return reply.code(204).send();
  });

  app.post('/auth/logout', async (request, reply) => {
    await logout(db, config, request);
    clearSessionCookies(reply, config);
    return reply.code(204).send();
  });

  app.post('/auth/reauthenticate', {
    config: rate, schema: { body: Type.Object({ password: passwordInput, code: Type.Optional(otpInput) }) },
  }, async (request, reply) => {
    const { user, session } = await requireSession(db, config, request);
    if (!await verifyPassword(request.body.password, user.passwordHash)) throw unauthorized();
    await db.$transaction(async (tx) => {
      const current = await lockUser(tx, user.id);
      if (!current || current.disabledAt || current.passwordHash !== user.passwordHash
        || !await factor(tx, config, user.id, request.body.code)) throw unauthorized();
      await tx.session.update({ where: { id: session.id, revokedAt: null }, data: { reauthenticatedAt: new Date() } });
      await audit(tx, request, 'auth.reauthenticated', { actorId: user.id, entityId: session.id });
    });
    return reply.code(204).send();
  });

  app.post('/auth/totp/setup', {
    config: rate, schema: { body: Type.Object({ password: passwordInput }) },
  }, async (request) => {
    const { user } = await requireSession(db, config, request);
    if (!await verifyPassword(request.body.password, user.passwordHash)) throw unauthorized();
    const totp = createTotp(user.username);
    const secret = totp.secret.base32;
    await db.$transaction(async (tx) => {
      const current = await lockUser(tx, user.id);
      if (!current || current.disabledAt || current.passwordHash !== user.passwordHash) throw unauthorized();
      const existing = await tx.totpCredential.findUnique({ where: { userId: user.id } });
      if (existing?.encryptedSecret) throw conflict('Zwei-Faktor-Anmeldung ist bereits aktiv.');
      const pending = {
        pendingSecret: encryptSecret(secret, config.encryptionKey, user.id),
        pendingExpiresAt: new Date(Date.now() + 300_000),
      };
      await tx.totpCredential.upsert({ where: { userId: user.id }, create: { userId: user.id, ...pending }, update: pending });
    });
    return { uri: totp.toString(), secret };
  });

  app.post('/auth/totp/confirm', {
    config: rate, schema: { body: Type.Object({ code: Type.String({ pattern: '^[0-9]{6}$' }) }) },
  }, async (request) => {
    const { user, session } = await requireSession(db, config, request);
    return db.$transaction(async (tx) => {
      const locked = await lockUser(tx, user.id);
      const enrollment = await tx.totpCredential.findUnique({ where: { userId: user.id } });
      const now = new Date();
      if (!locked || locked.disabledAt || !enrollment?.pendingSecret || !enrollment.pendingExpiresAt
        || enrollment.pendingExpiresAt <= now || enrollment.encryptedSecret) throw unauthorized();
      const step = verifyTotp(decryptSecret(enrollment.pendingSecret, config.encryptionKey, user.id), request.body.code, now);
      if (step === null) throw unauthorized();
      await tx.totpCredential.update({
        where: { userId: user.id }, data: {
          encryptedSecret: enrollment.pendingSecret, pendingSecret: null, pendingExpiresAt: null, lastStep: step,
        },
      });
      const codes = Array.from({ length: 10 }, () => randomBytes(10).toString('hex'));
      await tx.recoveryCode.createMany({
        data: codes.map((code) => ({ userId: user.id, hash: tokenDigest(`${user.id}:${code}`, config.sessionSecret) })),
      });
      await tx.session.updateMany({ where: { userId: user.id, id: { not: session.id }, revokedAt: null }, data: { revokedAt: now } });
      await audit(tx, request, 'auth.totp_enabled', { actorId: user.id });
      return { recoveryCodes: codes };
    });
  });

  app.post('/auth/totp/disable', {
    config: rate, schema: { body: Type.Object({ password: passwordInput, code: otpInput }) },
  }, async (request, reply) => {
    const { user } = await requireSession(db, config, request);
    if (!await verifyPassword(request.body.password, user.passwordHash)) throw unauthorized();
    await db.$transaction(async (tx) => {
      const current = await lockUser(tx, user.id);
      if (!current || current.disabledAt || current.passwordHash !== user.passwordHash
        || !await factor(tx, config, user.id, request.body.code)) throw unauthorized();
      await tx.totpCredential.deleteMany({ where: { userId: user.id } });
      await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.authChallenge.deleteMany({ where: { userId: user.id } });
      await audit(tx, request, 'auth.totp_disabled', { actorId: user.id });
    });
    return reply.code(204).send();
  });

  app.post('/auth/password', {
    config: rate,
    schema: { body: Type.Object({ password: passwordInput, newPassword: passphrase, code: Type.Optional(otpInput) }) },
  }, async (request, reply) => {
    const { user } = await requireSession(db, config, request);
    if (!await verifyPassword(request.body.password, user.passwordHash)) throw unauthorized();
    const passwordHash = await hashPassword(request.body.newPassword);
    await db.$transaction(async (tx) => {
      const current = await lockUser(tx, user.id);
      if (!current || current.disabledAt || current.passwordHash !== user.passwordHash
        || !await factor(tx, config, user.id, request.body.code)) throw unauthorized();
      await tx.user.update({ where: { id: user.id }, data: { passwordHash, version: { increment: 1 } } });
      await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.authChallenge.deleteMany({ where: { userId: user.id } });
      await audit(tx, request, 'auth.password_changed', { actorId: user.id });
    });
    clearSessionCookies(reply, config);
    return reply.code(204).send();
  });
}
