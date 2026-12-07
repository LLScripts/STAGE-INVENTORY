import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@stage/database';
import { describe, expect, it } from 'vitest';
import { createWorkspace } from './access.js';

const settings = process.env.STAGE_TEST_DATABASE_URL;
const packageFile = new URL('../../../packages/database/package.json', import.meta.url);
const require = createRequire(packageFile);
const prismaRoot = fileURLToPath(new URL('./prisma/', packageFile));
const nextMigration = '20261208070000_offline_barcodes';

describe.skipIf(!settings)('T15 – Migration mit vorhandenen Inventardaten', () => {
  it('übernimmt einen vorhandenen Gegenstand und Barcode in die neue Synchronisationsepoche', async () => {
    const url = new URL(settings!);
    url.searchParams.set('schema', `stage_upgrade_${randomBytes(8).toString('hex')}`);
    const directory = await mkdtemp(join(tmpdir(), 'stage-migration-test-'));
    const migrations = join(directory, 'migrations');
    await mkdir(migrations);
    await copyFile(join(prismaRoot, 'schema.prisma'), join(directory, 'schema.prisma'));
    const entries = await readdir(join(prismaRoot, 'migrations'), { withFileTypes: true });
    for (const entry of entries.filter((entry) => !entry.isDirectory() || entry.name < nextMigration)) {
      await cp(join(prismaRoot, 'migrations', entry.name), join(migrations, entry.name), { recursive: entry.isDirectory() });
    }
    const config = join(directory, 'prisma.config.mjs');
    await writeFile(config, "export default { schema: './schema.prisma', migrations: { path: './migrations' }, datasource: { url: process.env.DATABASE_URL } };");
    const migrate = () => execFileSync(process.execPath, [resolve(require.resolve('prisma/package.json'), '../build/index.js'),
      'migrate', 'deploy', '--config', config], {
      cwd: directory, env: { ...process.env, DATABASE_URL: url.toString() }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    migrate();
    const db = createDatabase(url.toString());
    try {
      const before = await db.installation.create({ data: { id: 1 } });
      const user = await db.user.create({ data: { username: 'test-migration', displayName: 'Migrationstest', passwordHash: 'unbenutzter-fixture-hash' } });
      const workspace = await createWorkspace(db, user.id, 'Migrationstest', 'SHARED');
      const item = await db.asset.create({ data: { workspaceId: workspace.id, name: 'Vorhandenes Prüfobjekt', type: 'DEVICE', inventoryNumber: 'DEV-000001' } });
      const code = await db.assetBarcode.create({ data: { workspaceId: workspace.id, assetId: item.id, value: 'PRUEF-A', kind: 'CUSTOM', symbology: 'CODE_128' } });
      for (const entry of entries.filter((entry) => entry.isDirectory() && entry.name >= nextMigration)) {
        await cp(join(prismaRoot, 'migrations', entry.name), join(migrations, entry.name), { recursive: true });
      }
      migrate();
      expect((await db.asset.findUniqueOrThrow({ where: { id: item.id } })).inventoryNumber).toBe(item.inventoryNumber);
      expect((await db.assetBarcode.findUniqueOrThrow({ where: { id: code.id } })).value).toBe('PRUEF-A');
      expect((await db.installation.findUniqueOrThrow({ where: { id: 1 } })).syncEpoch).not.toBe(before.syncEpoch);
      const count = await db.syncChange.count({ where: { entityId: item.id } });
      await db.assetBarcode.update({ where: { id: code.id }, data: { value: 'PRUEF-B' } });
      expect(await db.syncChange.count({ where: { entityId: item.id } })).toBe(count + 1);
    } finally { await db.$disconnect(); }
  }, 45_000);
});
