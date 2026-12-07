import { createHash, createPublicKey, verify } from 'node:crypto';
import { open, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Type } from '@sinclair/typebox';
import { requireSession } from './access.js';
import type { AppConfig, ReleaseConfig } from './config.js';
import { ApiError, missing } from './http.js';
import type { Api, Db } from './http.js';

const names = ['StageInventory-Setup.exe', 'StageInventory-Android.apk', 'StagePrintAgent-Setup.exe',
  'StageInventory-Server.zip', 'docker-compose.yml', 'SHA256SUMS.txt', 'CHANGELOG.md'] as const;
type Name = typeof names[number];
interface Artifact { name: Name; sha256: string; size: number }
interface Manifest { version: string; versionCode: number; publishedAt: string; artifacts: Artifact[] }

async function manifest(config: ReleaseConfig) {
  const file = join(config.directory, 'release.json');
  if ((await stat(file)).size > 64 * 1024) throw new Error('Das Release-Manifest ist ungültig.');
  const envelope = JSON.parse(await readFile(file, 'utf8')) as { payload: string; signature: string };
  const content = Buffer.from(envelope.payload, 'base64');
  const key = createPublicKey(await readFile(config.publicKey, 'utf8'));
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, content, key, Buffer.from(envelope.signature, 'base64'))) {
    throw new Error('Die Releasesignatur ist ungültig.');
  }
  const result = JSON.parse(content.toString('utf8')) as Manifest;
  if (!/^\d+\.\d+\.\d+$/.test(result.version) || !Number.isSafeInteger(result.versionCode) || result.versionCode < 1
    || !Number.isFinite(Date.parse(result.publishedAt)) || !Array.isArray(result.artifacts)
    || result.artifacts.length !== names.length || new Set(result.artifacts.map((item) => item.name)).size !== names.length
    || result.artifacts.some((item) => !names.includes(item.name) || !/^[a-f0-9]{64}$/.test(item.sha256)
      || !Number.isSafeInteger(item.size) || item.size < 1)) throw new Error('Das Release-Manifest ist ungültig.');
  return result;
}

export function registerReleases(app: Api, db: Db, config: AppConfig) {
  app.get('/releases/latest', async (request) => {
    await requireSession(db, config, request);
    if (!config.release) return { release: null };
    const release = await manifest(config.release).catch((issue: NodeJS.ErrnoException) => {
      if (issue.code === 'ENOENT') return null;
      throw issue;
    });
    return { release };
  });
  app.get('/releases/files/:name', {
    schema: { params: Type.Object({ name: Type.Union(names.map((name) => Type.Literal(name))) }) },
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    await requireSession(db, config, request);
    if (!config.release) throw missing();
    const release = await manifest(config.release);
    const selected = release.artifacts.find((item) => item.name === request.params.name);
    if (!selected) throw missing();
    const handle = await open(join(config.release.directory, selected.name), 'r');
    try {
      const file = await handle.stat();
      if (!file.isFile() || file.size !== selected.size) throw missing();
      const hash = createHash('sha256');
      for await (const chunk of handle.createReadStream({ start: 0, autoClose: false })) hash.update(chunk);
      if (hash.digest('hex') !== selected.sha256) throw new ApiError(503, 'RELEASE_INVALID', 'Die Prüfsumme der Releasedatei ist ungültig.');
      return reply.type('application/octet-stream').header('Content-Disposition', `attachment; filename="${selected.name}"`)
        .header('Content-Length', selected.size).send(handle.createReadStream({ start: 0 }));
    } catch (issue) { await handle.close(); throw issue; }
  });
}
