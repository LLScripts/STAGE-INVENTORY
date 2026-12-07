import { createHash, createPrivateKey, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [, , folder, version, rawCode, option] = process.argv;
const versionCode = Number(rawCode);
const debug = option === '--debug';
if (!folder || !/^\d+\.\d+\.\d+$/.test(version) || !Number.isSafeInteger(versionCode) || versionCode < 1 || (option && !debug)) {
  throw new Error('Aufruf: node deploy/release-manifest.mjs <Ordner> <Version> <positiver VersionCode> [--debug]');
}
if (debug && process.env.STAGE_MANIFEST_PRIVATE_KEY_FILE) throw new Error('Testpakete erhalten kein signiertes Freigabemanifest.');
const files = ['StageInventory-Setup.exe', debug ? 'StageInventory-Android-debug.apk' : 'StageInventory-Android.apk', 'StagePrintAgent-Setup.exe',
  'StageInventory-Server.zip', 'docker-compose.yml', 'CHANGELOG.md'];

async function describe(name) {
  const path = join(folder, name);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { name, sha256: hash.digest('hex'), size: (await stat(path)).size };
}
const artifacts = await Promise.all(files.map(describe));
await writeFile(join(folder, 'SHA256SUMS.txt'), `${artifacts.map(({ sha256, name }) => `${sha256}  ${name}`).join('\n')}\n`);
if (process.env.STAGE_MANIFEST_PRIVATE_KEY_FILE) {
  artifacts.push(await describe('SHA256SUMS.txt'));
  const key = createPrivateKey(await readFile(process.env.STAGE_MANIFEST_PRIVATE_KEY_FILE));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Der Release-Manifest-Schlüssel muss ein Ed25519-Schlüssel sein.');
  const data = Buffer.from(JSON.stringify({ version, versionCode, publishedAt: new Date().toISOString(), artifacts }));
  await writeFile(join(folder, 'release.json'), JSON.stringify({ payload: data.toString('base64'), signature: sign(null, data, key).toString('base64') }));
}
