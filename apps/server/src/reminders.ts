import { Type } from '@sinclair/typebox';
import { requireSession, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { uuid } from './http.js';
import type { Api, Db } from './http.js';
import { expirePrintJobs } from './printing.js';

export async function runReminders(db: Db, now = new Date()) {
  const loanWindow = new Date(now.getTime() + 24 * 3600_000);
  const maintenanceWindow = new Date(now.getTime() + 7 * 86400_000);
  return db.$executeRaw`
    WITH reminders("workspaceId", "entityId", type, "dueKey", message, recipient) AS (
      SELECT loan."workspaceId", loan.id,
        CASE WHEN loan."endAt" <= ${now} THEN 'LOAN_OVERDUE' ELSE 'LOAN_DUE' END,
        to_char(loan."endAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS'),
        CASE WHEN loan."endAt" <= ${now} THEN 'Rückgabe überfällig · ' ELSE 'Rückgabe innerhalb von 24 Stunden · ' END || loan.name,
        loan."borrowerId"
      FROM bookings loan
      WHERE loan.type = 'LOAN' AND loan.status = 'ACTIVE' AND loan."endAt" <= ${loanWindow}
      UNION ALL
      SELECT task."workspaceId", task.id,
        CASE WHEN task."nextDue" < (${now}::timestamptz AT TIME ZONE 'UTC')::date THEN 'MAINTENANCE_OVERDUE' ELSE 'MAINTENANCE_DUE' END,
        to_char(task."nextDue", 'YYYY-MM-DD'),
        CASE WHEN task."nextDue" < (${now}::timestamptz AT TIME ZONE 'UTC')::date THEN 'Wartung überfällig · ' ELSE 'Wartung fällig · ' END || task.title,
        asset."responsibleId"
      FROM maintenance_tasks task JOIN assets asset ON asset.id = task."assetId" AND asset."workspaceId" = task."workspaceId"
      WHERE task."archivedAt" IS NULL AND asset."archivedAt" IS NULL AND asset."deletedAt" IS NULL
      AND task."nextDue" <= (${maintenanceWindow}::timestamptz AT TIME ZONE 'UTC')::date
    )
    INSERT INTO notifications (id, "workspaceId", "userId", "entityId", type, "dueKey", message)
    SELECT gen_random_uuid(), event."workspaceId", member."userId", event."entityId", event.type, event."dueKey", event.message
    FROM reminders event
    JOIN workspaces area ON area.id = event."workspaceId" AND area."archivedAt" IS NULL
    JOIN workspace_members member ON member."workspaceId" = event."workspaceId"
    JOIN users account ON account.id = member."userId" AND account."disabledAt" IS NULL
    JOIN roles role ON role.id = member."roleId" AND role."workspaceId" = member."workspaceId"
    WHERE 'inventory.read' = ANY(role.permissions)
      AND (area."ownerId" = member."userId" OR event.recipient = member."userId" OR 'inventory.manage' = ANY(role.permissions))
    ON CONFLICT ("workspaceId", "userId", "entityId", type, "dueKey") DO NOTHING
  `;
}

export function startReminderWorker(db: Db, onError: (error: unknown) => void, push?: () => Promise<void>) {
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void>;
  async function next() {
    try {
      await runReminders(db);
      await expirePrintJobs(db);
      await push?.();
    } catch (error) {
      onError(error);
    } finally {
      if (!stopping) {
        timer = setTimeout(() => { current = next(); }, 60000);
        timer.unref();
      }
    }
  }
  current = next();
  return async () => {
    stopping = true;
    clearTimeout(timer);
    await current;
  };
}

export function registerNotifications(app: Api, db: Db, config: AppConfig) {
  app.get('/notifications', async (request) => {
    const identity = await requireSession(db, config, request);
    const memberships = await db.workspaceMember.findMany({
      where: { userId: identity.user.id, workspace: { archivedAt: null }, role: { permissions: { has: 'inventory.read' } } },
      select: { workspaceId: true },
    });
    const where = { userId: identity.user.id, workspaceId: { in: memberships.map(({ workspaceId }) => workspaceId) } };
    const [items, unread] = await Promise.all([
      db.notification.findMany({
        where, take: 50, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, workspaceId: true, entityId: true, type: true, message: true, readAt: true, createdAt: true },
      }),
      db.notification.count({ where: { ...where, readAt: null } }),
    ]);
    return { items, unread };
  });

  app.post('/notifications/:id/read', { schema: { params: Type.Object({ id: uuid }) } }, async (request, reply) => {
    const identity = await requireSession(db, config, request);
    const notification = await db.notification.findUnique({
      where: { id: request.params.id, userId: identity.user.id }, select: { id: true, workspaceId: true },
    });
    if (notification) {
      await requireWorkspace(db, identity, notification.workspaceId, 'inventory.read');
      await db.notification.updateMany({ where: { id: notification.id, readAt: null }, data: { readAt: new Date() } });
    }
    return reply.code(204).send();
  });
}
