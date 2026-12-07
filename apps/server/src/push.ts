import { readFile } from 'node:fs/promises';
import { Type } from '@sinclair/typebox';
import { cert, initializeApp } from 'firebase-admin/app';
import type { ServiceAccount } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { requireSession } from './access.js';
import type { AppConfig } from './config.js';
import { decryptSecret, encryptSecret, tokenDigest } from './credentials.js';
import { ApiError, audit, uuid } from './http.js';
import type { Api, Db } from './http.js';

export function registerPush(app: Api, db: Db, config: AppConfig) {
  app.post('/push/tokens', {
    schema: { body: Type.Object({ token: Type.String({ minLength: 20, maxLength: 4096, pattern: '^[A-Za-z0-9_:.-]+$' }) }) },
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    if (!config.fcmPath) throw new ApiError(503, 'PUSH_DISABLED', 'Push ist für diesen Server nicht eingerichtet.');
    const { user, session } = await requireSession(db, config, request);
    const value = request.body.token;
    const tokenHash = tokenDigest(value, config.sessionSecret);
    const encryptedToken = encryptSecret(value, config.encryptionKey, user.id);
    const record = await db.$transaction(async (tx) => {
      const row = await tx.pushToken.upsert({
        where: { tokenHash }, create: { userId: user.id, sessionId: session.id, tokenHash, encryptedToken },
        update: { userId: user.id, sessionId: session.id, encryptedToken, revokedAt: null },
        select: { id: true },
      });
      await tx.pushToken.updateMany({ where: { sessionId: session.id, id: { not: row.id }, revokedAt: null }, data: { revokedAt: new Date() } });
      await audit(tx, request, 'push.registered', { actorId: user.id, entityId: row.id });
      return row;
    });
    return reply.code(201).send(record);
  });
  app.delete('/push/tokens/:id', { schema: { params: Type.Object({ id: uuid }) } }, async (request, reply) => {
    const actor = await requireSession(db, config, request);
    await db.pushToken.updateMany({
      where: { id: request.params.id, userId: actor.user.id, revokedAt: null }, data: { revokedAt: new Date() },
    });
    return reply.code(204).send();
  });
}

export async function makePushWorker(db: Db, config: AppConfig) {
  if (!config.fcmPath) return undefined;
  const keys = JSON.parse(await readFile(config.fcmPath, 'utf8')) as ServiceAccount;
  const messaging = getMessaging(initializeApp({ credential: cert(keys) }, 'stage-reminders'));
  return async () => {
    const now = new Date();
    const since = new Date(+now - 86400_000);
    await db.$executeRaw`
      INSERT INTO push_deliveries ("notificationId", "tokenId")
      SELECT notice.id, token.id FROM notifications notice
      JOIN push_tokens token ON token."userId" = notice."userId"
      JOIN sessions session ON session.id = token."sessionId"
      JOIN workspace_members member ON member."workspaceId" = notice."workspaceId" AND member."userId" = notice."userId"
      JOIN roles role ON role.id = member."roleId" AND role."workspaceId" = member."workspaceId"
      WHERE notice."readAt" IS NULL AND notice."createdAt" >= ${since} AND token."revokedAt" IS NULL
      AND session."revokedAt" IS NULL AND session."expiresAt" > ${now} AND 'inventory.read' = ANY(role.permissions)
      ON CONFLICT ("notificationId", "tokenId") DO NOTHING
    `;
    const deliveries = await db.pushDelivery.findMany({
      where: {
        sentAt: null, nextAttemptAt: { lte: now }, attempts: { lt: 8 },
        token: { revokedAt: null, user: { disabledAt: null }, session: { revokedAt: null, expiresAt: { gt: now } } },
        notification: { createdAt: { gte: since }, readAt: null, workspace: { archivedAt: null } },
      },
      orderBy: { nextAttemptAt: 'asc' }, take: 100, include: { token: true, notification: true },
    });
    for (const delivery of deliveries) {
      const where = { notificationId_tokenId: { notificationId: delivery.notificationId, tokenId: delivery.tokenId } };
      const token = delivery.token;
      if (token.userId !== delivery.notification.userId) continue;
      const member = await db.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: delivery.notification.workspaceId, userId: token.userId } }, include: { role: true },
      });
      if (!member?.role.permissions.includes('inventory.read')) continue;
      const claimed = await db.pushDelivery.updateMany({
        where: { ...where.notificationId_tokenId, attempts: delivery.attempts, sentAt: null, nextAttemptAt: { lte: now } },
        data: { attempts: { increment: 1 }, nextAttemptAt: new Date(+now + Math.min(3600_000, 90000 * 2 ** delivery.attempts)) },
      });
      if (!claimed.count) continue;
      try {
        await messaging.send({
          token: decryptSecret(token.encryptedToken, config.encryptionKey, token.userId),
          notification: { title: 'STAGE INVENTORY', body: 'Eine neue Erinnerung ist verfügbar.' },
          data: { notificationId: delivery.notificationId },
          android: { ttl: 86400_000, notification: { tag: delivery.notificationId } },
        });
        await db.pushDelivery.update({ where, data: { sentAt: new Date() } });
      } catch (issue) {
        const code = (issue as { code?: string }).code;
        if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
          await db.pushToken.update({ where: { id: token.id, tokenHash: token.tokenHash, userId: token.userId }, data: { revokedAt: new Date() } });
        }
      }
    }
  };
}
