import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@stage/database';
import { buildApp } from './app.js';
import { readConfig } from './config.js';
import { startReminderWorker } from './reminders.js';
import { makePushWorker } from './push.js';

try {
  loadEnvFile(process.env.STAGE_ENV_FILE || fileURLToPath(new URL('../../../.env', import.meta.url)));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL fehlt.');
const db = createDatabase(databaseUrl);
const config = readConfig();
const app = buildApp(db, config, true, !process.argv.includes('--dev'), databaseUrl);
let stopWorker: (() => Promise<void>) | undefined;
app.addHook('preClose', async () => { await stopWorker?.(); });
const stop = () => {
  void app.close().catch((error: unknown) => {
    app.log.error(error);
    process.exitCode = 1;
  });
};

process.once('SIGINT', stop);
process.once('SIGTERM', stop);

try {
  await app.listen({ host: process.env.LISTEN_HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 3000) });
  if (process.env.STAGE_WORKER_EXTERNAL !== 'true') {
    const push = await makePushWorker(db, config).catch((error: unknown) => {
      app.log.error({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'FCM-Konfiguration konnte nicht geladen werden');
      return undefined;
    });
    stopWorker = startReminderWorker(db, (error) => {
      app.log.error({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Erinnerungsworker fehlgeschlagen');
    }, push);
  }
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
  await app.close();
}
