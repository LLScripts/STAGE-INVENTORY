import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { buildApp } from '../../apps/server/dist/app.js';
import { readConfig } from '../../apps/server/dist/config.js';
import { createDatabase } from '../../packages/database/dist/index.js';

const testUrl = process.env.STAGE_TEST_DATABASE_URL;
if (!testUrl) throw new Error('STAGE_TEST_DATABASE_URL muss auf eine isolierte Testdatenbank zeigen.');
const databaseUrl = new URL(testUrl);
databaseUrl.searchParams.set('schema', `stage_e2e_${randomBytes(8).toString('hex')}`);
const origin = new URL(process.env.STAGE_E2E_ORIGIN);
const databasePackage = new URL('../../packages/database/package.json', import.meta.url);
const require = createRequire(databasePackage);
const prismaPackage = require.resolve('prisma/package.json');
execFileSync(process.execPath, [resolve(prismaPackage, '../build/index.js'), 'migrate', 'deploy'], {
  cwd: new URL('.', databasePackage), env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
  stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
});

const app = buildApp(createDatabase(databaseUrl.toString()), readConfig({
  PUBLIC_BASE_URL: origin.origin,
  SETUP_TOKEN: process.env.STAGE_E2E_SETUP_TOKEN,
  SESSION_SECRET: randomBytes(32).toString('hex'),
  ENCRYPTION_KEY: randomBytes(32).toString('hex'),
}), false, true);
await app.listen({ host: origin.hostname, port: Number(origin.port) });
process.once('SIGTERM', () => void app.close());
process.once('SIGINT', () => void app.close());
