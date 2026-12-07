import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Type } from '@sinclair/typebox';
import { createDatabase, Prisma } from '@stage/database';
import { requireRecentAuth, requireSession } from './access.js';
import type { AppConfig, BackupConfig } from './config.js';
import { ApiError, audit, conflict, forbidden, missing } from './http.js';
import type { Api, Db } from './http.js';

const backupId = /^\d{8}T\d{6}Z-[a-f0-9-]{36}$/;
const blobKey = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const manifestName = 'manifest.json';

type Entry = { name: string; size: number; sha256: string };
type Manifest = {
  format: 1; version: '0.1.0'; id: string; createdAt: string; schema: string;
  site: { origin: string; maxUploadBytes: number }; files: Entry[];
};

function isWithin(parent: string, child: string) {
  const childPath = relative(parent, child);
  return !childPath || (!childPath.startsWith(`..${sep}`) && childPath !== '..' && !isAbsolute(childPath));
}

function postgres(url: string) {
  const source = new URL(url);
  if (!['postgres:', 'postgresql:'].includes(source.protocol) || !source.hostname || source.pathname.length < 2) {
    throw new Error('Datenbankverbindung ist ungültig.');
  }
  const schema = source.searchParams.get('schema') ?? 'public';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Datenbankschema ist ungültig.');
  const database = decodeURIComponent(source.pathname.slice(1));
  if (!/^[a-zA-Z0-9_-]{1,63}$/.test(database)) throw new Error('Datenbankname ist für die Sicherung ungültig.');
  // Only pass validated connection settings. Do not copy Prisma URL options or command-line secrets.
  const sslmode = source.searchParams.get('sslmode') ?? 'prefer';
  if (!['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(sslmode)) throw new Error('Ungültiger PostgreSQL-TLS-Modus.');
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
    HOME: process.env.HOME, APPDATA: process.env.APPDATA, LANG: process.env.LANG,
    PGHOST: source.hostname.replace(/^\[|\]$/g, ''), PGPORT: source.port || '5432',
    PGUSER: decodeURIComponent(source.username), PGPASSWORD: decodeURIComponent(source.password),
    PGDATABASE: database, PGSSLMODE: sslmode, PGCONNECT_TIMEOUT: '10',
  };
  return { env, schema };
}

function command(config: BackupConfig, tool: 'pg_dump' | 'pg_restore', env: NodeJS.ProcessEnv, args: string[]) {
  const filename = process.platform === 'win32' ? `${tool}.exe` : tool;
  const child = spawn(config.pgBin ? join(config.pgBin, filename) : filename, [...args, '--no-password'], {
    env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal: AbortSignal.timeout(45 * 60_000),
  });
  child.stderr.resume(); // PostgreSQL diagnostics can contain paths and connection details.
  const exited = new Promise<void>((complete, fail) => {
    child.once('error', () => fail(new Error(`${tool} konnte nicht gestartet werden.`)));
    child.once('close', (code) => code === 0 ? complete() : fail(new Error(`${tool} ist fehlgeschlagen (Exitcode ${code}).`)));
  });
  return { child, exited };
}

function measure() {
  const hash = createHash('sha256');
  let size = 0;
  const stream = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    hash.update(chunk);
    size += chunk.length;
    callback(null, chunk);
  } });
  return { stream, result: (name: string): Entry => ({ name, size, sha256: hash.digest('hex') }) };
}

const aad = (id: string, name: string) => Buffer.from(`stage-backup-v1/${id}/${name}`);
const encryptedPath = (root: string, name: string) => join(root, `${name}.gcm`);

async function encrypt(input: Readable, root: string, id: string, name: string, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(id, name));
  const { stream, result } = measure();
  const path = encryptedPath(root, name);
  await writeFile(path, iv, { flag: 'wx', mode: 0o600 });
  await pipeline(input, stream, cipher, createWriteStream(path, { flags: 'a', mode: 0o600 }));
  const handle = await open(path, 'a');
  try {
    await handle.writeFile(cipher.getAuthTag());
    await handle.sync();
  } finally { await handle.close(); }
  return result(name);
}

async function decrypt(root: string, id: string, name: string, key: Buffer, output: Writable) {
  const path = encryptedPath(root, name);
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    if (size <= 28) throw new Error('Unvollständige Sicherungsdatei.');
    const iv = Buffer.alloc(12);
    const tag = Buffer.alloc(16);
    await file.read(iv, 0, iv.length, 0);
    await file.read(tag, 0, tag.length, size - tag.length);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad(id, name));
    decipher.setAuthTag(tag);
    const { stream, result } = measure();
    await pipeline(file.createReadStream({ start: iv.length, end: size - tag.length - 1, autoClose: false }), decipher, stream, output);
    return result(name);
  } finally { await file.close(); }
}

export async function inspectBackup(config: BackupConfig, id: string): Promise<Manifest> {
  if (!backupId.test(id)) throw missing();
  const root = join(config.directory, id);
  const file = await stat(encryptedPath(root, manifestName)).catch((issue: NodeJS.ErrnoException) => {
    if (issue.code === 'ENOENT') throw missing();
    throw issue;
  });
  if (file.size > 64 * 1024 * 1024) throw new Error('Das Sicherungsverzeichnis ist ungültig.');
  const chunks: Buffer[] = [];
  await decrypt(root, id, manifestName, config.key, new Writable({
    write(chunk: Buffer, _encoding, callback) { chunks.push(chunk); callback(); },
  }));
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Manifest;
  if (result.format !== 1 || result.version !== '0.1.0' || result.id !== id
    || !/^[a-z_][a-z0-9_]{0,62}$/.test(result.schema) || !Array.isArray(result.files)
    || result.files[0]?.name !== 'database.dump'
    || result.files.slice(1).some((entry) => !blobKey.test(entry.name))
    || result.files.some((entry) => !digest.test(entry.sha256) || !Number.isSafeInteger(entry.size) || entry.size <= 0)
    || new Set(result.files.map((entry) => entry.name)).size !== result.files.length) throw new Error('Das Sicherungsverzeichnis ist ungültig.');
  return result;
}

export async function listBackups(config: BackupConfig) {
  const entries = await readdir(config.directory, { withFileTypes: true })
    .catch((issue: NodeJS.ErrnoException) => { if (issue.code === 'ENOENT') return []; throw issue; });
  return entries.filter((entry) => entry.isDirectory() && backupId.test(entry.name)).map((entry) => entry.name).sort().reverse();
}

export async function createBackup(db: Db, config: AppConfig, databaseUrl: string) {
  const backup = config.backup;
  if (!backup) throw new ApiError(503, 'BACKUP_DISABLED', 'Das Sicherungsziel ist noch nicht eingerichtet.');
  if (isWithin(config.dataDir, backup.directory) || isWithin(backup.directory, config.dataDir)) {
    throw new Error('Sicherungsziel und Datenpfad müssen getrennt sein.');
  }
  const createdAt = new Date();
  const id = `${createdAt.toISOString().slice(0, 19).replaceAll(/[-:]/g, '')}Z-${randomUUID()}`;
  const temporary = join(backup.directory, `.${id}.partial`);
  const { env, schema } = postgres(databaseUrl);
  await mkdir(backup.directory, { recursive: true, mode: 0o700 });
  await mkdir(temporary, { mode: 0o700 });
  try {
    const manifest = await db.$transaction(async (tx): Promise<Manifest> => {
      const locks = await tx.$queryRaw<{ acquired: boolean }[]>`SELECT pg_try_advisory_xact_lock(2300186001) AS acquired`;
      if (!locks[0]?.acquired) throw conflict('Eine Sicherung wird bereits erstellt.');
      const rows = await tx.$queryRaw<{ snapshot: string }[]>`SELECT pg_export_snapshot() AS snapshot`;
      const snapshot = rows[0]?.snapshot;
      if (!snapshot) throw new Error('Der PostgreSQL-Snapshot fehlt.');
      const { child, exited } = command(backup, 'pg_dump', env,
        ['--format=custom', '--no-owner', '--no-acl', '--snapshot', snapshot]);
      const files: Entry[] = [];
      try {
        const [dump] = await Promise.all([encrypt(child.stdout, temporary, id, 'database.dump', backup.key), exited]);
        files.push(dump);
      } catch (issue) { child.kill(); throw issue; }
      const blobs = await tx.assetFile.findMany({ select: { storageKey: true, sha256: true, size: true }, orderBy: { storageKey: 'asc' } });
      for (const blob of blobs) {
        if (!blobKey.test(blob.storageKey)) throw new Error('Ungültiger Dateischlüssel im PostgreSQL-Snapshot.');
        const entry = await encrypt(createReadStream(join(config.dataDir, 'assets', blob.storageKey)), temporary, id, blob.storageKey, backup.key);
        if (entry.sha256 !== blob.sha256 || entry.size !== blob.size) throw new Error('Eine Inventardatei ist beschädigt.');
        files.push(entry);
      }
      const result: Manifest = { format: 1, version: '0.1.0', id, createdAt: createdAt.toISOString(), schema,
        site: { origin: config.origin, maxUploadBytes: config.maxUploadBytes }, files };
      await encrypt(Readable.from([Buffer.from(JSON.stringify(result))]), temporary, id, manifestName, backup.key);
      return result;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 45 * 60_000 });
    await rename(temporary, join(backup.directory, id));
    return manifest;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

export async function verifyBackup(config: BackupConfig, id: string, target?: string) {
  const manifest = await inspectBackup(config, id);
  for (const entry of manifest.files) {
    const file = entry.name === 'database.dump' ? join(target ?? '.', entry.name) : join(target ?? '.', 'assets', entry.name);
    const output = target ? createWriteStream(file, { flags: 'wx', mode: 0o600 }) : new Writable({ write(_chunk, _encoding, callback) { callback(); } });
    const actual = await decrypt(join(config.directory, id), id, entry.name, config.key, output);
    if (actual.sha256 !== entry.sha256 || actual.size !== entry.size) throw new Error('Die Prüfsumme einer Sicherungsdatei ist ungültig.');
  }
  return manifest;
}

export async function restoreBackup(config: AppConfig, id: string, sourceUrl: string, targetUrl: string, targetDir: string) {
  const backup = config.backup;
  if (!backup) throw new Error('BACKUP_KEY fehlt.');
  const source = postgres(sourceUrl);
  const target = postgres(targetUrl);
  if (source.env.PGHOST === target.env.PGHOST && source.env.PGPORT === target.env.PGPORT
    && source.env.PGDATABASE === target.env.PGDATABASE) throw new Error('Die Zieldatenbank muss separat sein.');
  const targetPath = resolve(targetDir);
  if (isWithin(config.dataDir, targetPath) || isWithin(targetPath, config.dataDir)
    || isWithin(backup.directory, targetPath) || isWithin(targetPath, backup.directory)) throw new Error('Der Wiederherstellungspfad muss separat sein.');
  const description = await inspectBackup(backup, id);
  if (target.schema !== description.schema) throw new Error('Das Zielschema stimmt mit der Sicherung nicht überein.');
  const database = createDatabase(targetUrl);
  try {
    const objects = await database.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    `;
    if (objects[0]?.count !== 0n) throw new Error('Die Zieldatenbank muss leer sein.');
    await mkdir(targetPath, { mode: 0o700 });
    await mkdir(join(targetPath, 'assets'), { mode: 0o700 });
    const dump = join(targetPath, 'database.dump');
    let restored = false;
    try {
      const manifest = await verifyBackup(backup, id, targetPath);
      const { child, exited } = command(backup, 'pg_restore', target.env, ['--dbname', target.env.PGDATABASE,
        '--single-transaction', '--exit-on-error', '--no-owner', '--no-acl', dump]);
      child.stdout.resume();
      await exited;
      restored = true;
      await database.installation.count();
      const migrations = await database.$queryRaw<{ total: bigint; incomplete: bigint }[]>`
        SELECT COUNT(*) AS total,
          COUNT(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS incomplete
        FROM "_prisma_migrations"
      `;
      if (!migrations[0]?.total || migrations[0].incomplete !== 0n) throw new Error('Der wiederhergestellte Migrationsstand ist unvollständig.');
      const files = await database.assetFile.findMany({ select: { storageKey: true, sha256: true, size: true } });
      const entries = new Map(manifest.files.map((entry) => [entry.name, entry]));
      if (files.length + 1 !== entries.size || files.some((file) => {
        const restoredFile = entries.get(file.storageKey);
        return restoredFile?.sha256 !== file.sha256 || restoredFile?.size !== file.size;
      })) throw new Error('Dateireferenzen der wiederhergestellten Datenbank sind inkonsistent.');
      await database.$transaction([
        database.installation.updateMany({ data: { syncEpoch: randomUUID() } }),
        database.session.updateMany({ where: { revokedAt: null }, data: { revokedAt: new Date() } }),
        database.pushToken.updateMany({ where: { revokedAt: null }, data: { revokedAt: new Date() } }),
        database.auditLog.create({ data: { action: 'backup.restored', requestId: randomUUID(), newJson: { id } } }),
      ]);
      return { id, files: files.length, target: basename(targetPath) };
    } finally {
      await rm(dump, { force: true });
      if (!restored) await rm(targetPath, { force: true, recursive: true });
    }
  } finally { await database.$disconnect(); }
}

export function registerBackups(app: Api, db: Db, config: AppConfig, databaseUrl?: string) {
  app.get('/admin/status', async (request) => {
    if (!(await requireSession(db, config, request)).user.isSystemAdmin) throw forbidden();
    const [queued, agents, activity] = await Promise.all([
      db.printJob.count({ where: { status: 'QUEUED' } }),
      db.printAgent.count({ where: { revokedAt: null, lastSeen: { gte: new Date(Date.now() - 90_000) } } }),
      db.auditLog.findMany({ where: { action: { startsWith: 'backup.' } }, orderBy: { createdAt: 'desc' }, take: 10,
        select: { action: true, requestId: true, createdAt: true } }),
    ]);
    return { version: '0.1.0', uptime: Math.floor(process.uptime()), database: 'ok', queued, agents, activity };
  });
  app.get('/admin/backups', async (request) => {
    if (!(await requireSession(db, config, request)).user.isSystemAdmin) throw forbidden();
    return { enabled: Boolean(config.backup && databaseUrl), items: config.backup ? await listBackups(config.backup) : [] };
  });
  app.post('/admin/backups', async (request, reply) => {
    const actor = await requireSession(db, config, request);
    if (!actor.user.isSystemAdmin) throw forbidden();
    requireRecentAuth(actor);
    if (!databaseUrl) throw new ApiError(503, 'BACKUP_DISABLED', 'Die Sicherungsfunktion ist nicht eingerichtet.');
    await audit(db, request, 'backup.requested', { actorId: actor.user.id });
    const result = await createBackup(db, config, databaseUrl);
    await audit(db, request, 'backup.created', { actorId: actor.user.id, newJson: { id: result.id, files: result.files.length } });
    return reply.code(201).send({ id: result.id, createdAt: result.createdAt, files: result.files.length });
  });
  app.post('/admin/backups/:id/verify', { schema: { params: Type.Object({ id: Type.String({ pattern: backupId.source }) }) } }, async (request) => {
    const actor = await requireSession(db, config, request);
    if (!actor.user.isSystemAdmin) throw forbidden();
    requireRecentAuth(actor);
    if (!config.backup) throw missing();
    const result = await verifyBackup(config.backup, request.params.id);
    await audit(db, request, 'backup.verified', { actorId: actor.user.id, newJson: { id: result.id } });
    return { id: result.id, files: result.files.length };
  });
}
