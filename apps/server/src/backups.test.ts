import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDatabase } from '@stage/database';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { restoreBackup, verifyBackup } from './backups.js';
import { readConfig } from './config.js';

const settings = process.env.STAGE_TEST_DATABASE_URL;
const pgBin = process.env.STAGE_TEST_PG_BIN;
const pgDump = process.platform === 'win32' ? 'pg_dump.exe' : 'pg_dump';
const toolsPresent = settings && spawnSync(pgBin ? join(pgBin, pgDump) : pgDump, ['--version'], { windowsHide: true }).status === 0;
const pkg = new URL('../../../packages/database/package.json', import.meta.url);
const require = createRequire(pkg);

describe.skipIf(!toolsPresent)('T15 – verschlüsselte Sicherung und Restore mit PostgreSQL', () => {
  it('sichert den Datenbankstand mit Dateien, erkennt beschädigte Backups und stellt isoliert wieder her', async () => {
    const adminUrl = new URL(settings!);
    adminUrl.search = '';
    const administrative = createDatabase(adminUrl.toString());
    const suffix = randomBytes(5).toString('hex');
    const source = new URL(adminUrl);
    source.pathname = `stage_backup_source_${suffix}`;
    const target = new URL(adminUrl);
    target.pathname = `stage_backup_target_${suffix}`;
    const area = await mkdtemp(join(tmpdir(), 'stage-backup-test-'));
    try {
      await administrative.$executeRawUnsafe(`CREATE DATABASE "stage_backup_source_${suffix}"`);
      await administrative.$executeRawUnsafe(`CREATE DATABASE "stage_backup_target_${suffix}"`);
    } finally { await administrative.$disconnect(); }
    execFileSync(process.execPath, [resolve(require.resolve('prisma/package.json'), '../build/index.js'), 'migrate', 'deploy'], {
      cwd: new URL('.', pkg), env: { ...process.env, DATABASE_URL: source.toString() }, windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const token = randomBytes(32).toString('hex');
    const origin = 'https://inventory.example.test';
    const config = readConfig({
      PUBLIC_BASE_URL: origin, SETUP_TOKEN: token, BACKUP_KEY: randomBytes(32).toString('hex'),
      BACKUP_DIR: join(area, 'backups'), DATA_DIR: join(area, 'data'), PG_BIN: pgBin,
      ENCRYPTION_KEY: randomBytes(32).toString('hex'), SESSION_SECRET: randomBytes(32).toString('hex'),
    });
    const db = createDatabase(source.toString());
    const app = buildApp(db, config, false, false, source.toString());
    try {
      const username = 'test-backup';
      const password = 'Testpasswort für Sicherung';
      const setup = await app.inject({ method: 'POST', url: '/api/v1/setup', headers: { origin },
        payload: { username, password, token, displayName: 'Testverwaltung', workspaceName: 'Sicherungstest' } });
      expect(setup.statusCode).toBe(201);
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { username, password } });
      const cookie = login.cookies.map((item) => `${item.name}=${item.value}`).join('; ');
      const headers = { origin, cookie };
      const workspace = await db.workspace.findFirstOrThrow({ where: { kind: 'SHARED' } });
      const item = await app.inject({ method: 'POST', url: `/api/v1/workspaces/${workspace.id}/assets`,
        headers, payload: { name: 'Sicherungsobjekt', type: 'DEVICE' } });
      expect(item.statusCode).toBe(201);
      const attachment = Buffer.from('%PDF-1.4\n% Stage Testdatei\n%%EOF\n');
      const body = Buffer.concat([Buffer.from('--stage\r\nContent-Disposition: form-data; name="file"; filename="Test.pdf"\r\nContent-Type: application/pdf\r\n\r\n'),
        attachment, Buffer.from('\r\n--stage--\r\n')]);
      const file = await app.inject({ method: 'POST', url: `/api/v1/workspaces/${workspace.id}/assets/${item.json().id}/files?kind=MANUAL`,
        headers: { ...headers, 'content-type': 'multipart/form-data; boundary=stage' }, payload: body });
      expect(file.statusCode).toBe(201);
      expect((await app.inject({ method: 'POST', url: '/api/v1/admin/backups', headers: { origin } })).statusCode).toBe(401);
      const created = await app.inject({ method: 'POST', url: '/api/v1/admin/backups', headers });
      expect(created.statusCode, created.body).toBe(201);
      const { id } = created.json() as { id: string };
      const verified = await app.inject({ method: 'POST', url: `/api/v1/admin/backups/${id}/verify`, headers });
      expect(verified.json()).toMatchObject({ id, files: 2 });
      const restored = await restoreBackup(config, id, source.toString(), target.toString(), join(area, 'restored'));
      expect(restored.files).toBe(1);
      const restoredDb = createDatabase(target.toString());
      try {
        expect(await restoredDb.asset.count({ where: { name: 'Sicherungsobjekt' } })).toBe(1);
        expect(await restoredDb.session.count({ where: { revokedAt: null } })).toBe(0);
        expect((await restoredDb.installation.findFirst())?.syncEpoch).not.toBe((await db.installation.findFirst())?.syncEpoch);
        const row = await restoredDb.assetFile.findFirstOrThrow();
        expect(await readFile(join(area, 'restored', 'assets', row.storageKey))).toEqual(attachment);
        const archive = join(config.backup!.directory, id, `${row.storageKey}.gcm`);
        const damaged = await readFile(archive);
        damaged[12] = (damaged[12] ?? 0) ^ 1;
        await writeFile(archive, damaged);
        await expect(verifyBackup(config.backup!, id)).rejects.toThrow();
      } finally { await restoredDb.$disconnect(); }
      const existing = join(area, 'existing');
      await mkdir(existing);
      await expect(restoreBackup(config, id, source.toString(), source.toString(), existing)).rejects.toThrow('separat');
    } finally { await app.close(); }
  }, 90_000);
});
