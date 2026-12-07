import { randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@stage/database';
import { createBackup, listBackups } from './backups.js';
import { readConfig } from './config.js';
import { makePushWorker } from './push.js';
import { startReminderWorker } from './reminders.js';

try {
  loadEnvFile(process.env.STAGE_ENV_FILE || fileURLToPath(new URL('../../../.env', import.meta.url)));
} catch (issue) {
  if ((issue as NodeJS.ErrnoException).code !== 'ENOENT') throw issue;
}

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL fehlt.');
const config = readConfig();
const db = createDatabase(url);
const error = (task: string) => (issue: unknown) => console.error(JSON.stringify({
  time: new Date().toISOString(), task, errorType: issue instanceof Error ? issue.name : 'Unknown',
}));
const push = await makePushWorker(db, config).catch(error('FCM-Konfiguration'));
const stopWorker = startReminderWorker(db, error('Erinnerungen'), push || undefined);
const hour = Number(process.env.BACKUP_HOUR ?? 3);
if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('BACKUP_HOUR muss zwischen 0 und 23 liegen.');
const today = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
let backupJob: Promise<void> | undefined;

async function dailyBackup() {
  const backup = config.backup;
  const database = url;
  const now = new Date();
  if (!backup || !database || now.getHours() < hour) return;
  const date = today(now);
  const available = await listBackups(backup);
  if (available.some((id) => {
    const created = new Date(`${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(9, 11)}:${id.slice(11, 13)}:${id.slice(13, 15)}Z`);
    return today(created) === date;
  })) return;
  const requestId = randomUUID();
  await db.auditLog.create({ data: { action: 'backup.scheduled', requestId } });
  const created = await createBackup(db, config, database);
  await db.auditLog.create({ data: { action: 'backup.created', requestId, newJson: { id: created.id, files: created.files.length } } });
}

function tick() {
  if (!backupJob) backupJob = dailyBackup().catch(error('Datensicherung')).finally(() => { backupJob = undefined; });
}
const timer = setInterval(tick, 60_000);
tick();
async function stop() {
  clearInterval(timer);
  await Promise.all([stopWorker(), backupJob]);
  await db.$disconnect();
}
for (const event of ['SIGINT', 'SIGTERM'] as const) {
  process.once(event, () => { void stop().catch(error('Beenden')); });
}
