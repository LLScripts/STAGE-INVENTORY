import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AppConfig {
  origin: string;
  secureCookies: boolean;
  setupToken: string | undefined;
  sessionSecret: Buffer;
  encryptionKey: Buffer;
  dataDir: string;
  maxUploadBytes: number;
  docs: boolean;
  fcmPath: string | undefined;
  proxyAddresses?: string[];
  backup?: BackupConfig;
  release?: ReleaseConfig;
}

export interface BackupConfig {
  directory: string;
  key: Buffer;
  pgBin?: string;
}
export interface ReleaseConfig { directory: string; publicKey: string }

function readKey(name: string, value: string | undefined) {
  if (!value || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error(`${name} muss aus 32 zufälligen Bytes als Hex bestehen.`);
  }
  return Buffer.from(value, 'hex');
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const url = new URL(env.PUBLIC_BASE_URL ?? 'http://localhost:5173');
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]'
    || (isIP(url.hostname) === 4 && url.hostname.startsWith('127.'));
  const secureCookies = url.protocol === 'https:';
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('PUBLIC_BASE_URL muss eine Origin ohne Pfad oder Anmeldedaten sein.');
  }
  if (!secureCookies && (url.protocol !== 'http:' || !loopback || env.NODE_ENV === 'production')) {
    throw new Error('PUBLIC_BASE_URL erfordert HTTPS außerhalb der lokalen Entwicklung.');
  }
  if (env.SETUP_TOKEN && !/^[a-f0-9]{64}$/i.test(env.SETUP_TOKEN)) {
    throw new Error('SETUP_TOKEN muss aus 32 zufälligen Bytes als Hex bestehen.');
  }
  const maxUploadBytes = Number(env.MAX_UPLOAD_BYTES ?? 10 * 1024 * 1024);
  if (!Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1024 || maxUploadBytes > 100 * 1024 * 1024) {
    throw new Error('MAX_UPLOAD_BYTES muss zwischen 1024 und 104857600 liegen.');
  }
  const proxyAddresses = (env.TRUST_PROXY_ADDRESSES ?? '').split(',').map((address) => address.trim()).filter(Boolean);
  if (proxyAddresses.some((address) => !isIP(address))) throw new Error('TRUST_PROXY_ADDRESSES erfordert einzelne IP-Adressen.');
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  return {
    origin: url.origin,
    secureCookies,
    setupToken: env.SETUP_TOKEN || undefined,
    sessionSecret: readKey('SESSION_SECRET', env.SESSION_SECRET),
    encryptionKey: readKey('ENCRYPTION_KEY', env.ENCRYPTION_KEY),
    dataDir: resolve(root, env.DATA_DIR ?? '.local/data'),
    maxUploadBytes,
    docs: env.OPENAPI_UI === 'true',
    fcmPath: env.FCM_CONFIG_PATH || undefined,
    ...(proxyAddresses.length && { proxyAddresses }),
    ...(env.BACKUP_KEY && { backup: {
      directory: resolve(root, env.BACKUP_DIR || '.local/backups'), key: readKey('BACKUP_KEY', env.BACKUP_KEY),
      ...(env.PG_BIN && { pgBin: resolve(env.PG_BIN) }),
    } }),
    ...(env.RELEASE_DIR && env.RELEASE_PUBLIC_KEY && { release: {
      directory: resolve(root, env.RELEASE_DIR), publicKey: resolve(root, env.RELEASE_PUBLIC_KEY),
    } }),
  };
}
