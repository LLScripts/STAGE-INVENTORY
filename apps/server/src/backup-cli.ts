import { randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@stage/database';
import { createBackup, restoreBackup, verifyBackup } from './backups.js';
import { readConfig } from './config.js';

try {
  loadEnvFile(process.env.STAGE_ENV_FILE || fileURLToPath(new URL('../../../.env', import.meta.url)));
} catch (issue) {
  if ((issue as NodeJS.ErrnoException).code !== 'ENOENT') throw issue;
}

async function run() {
  const config = readConfig();
  const url = process.env.DATABASE_URL;
  if (!config.backup || !url) throw new Error('DATABASE_URL und BACKUP_KEY werden benötigt.');
  const [, , action, id, confirmation] = process.argv;
  if (action === 'create') {
    const db = createDatabase(url);
    try {
      const requestId = randomUUID();
      await db.auditLog.create({ data: { action: 'backup.requested', requestId } });
      const result = await createBackup(db, config, url);
      await db.auditLog.create({ data: { action: 'backup.created', requestId, newJson: { id: result.id, files: result.files.length } } });
      console.log(result.id);
    } finally { await db.$disconnect(); }
    return;
  }
  if (action === 'verify' && id) {
    const result = await verifyBackup(config.backup, id);
    console.log(`Sicherung geprüft. ${result.files.length} Dateien.`);
    return;
  }
  const targetUrl = process.env.STAGE_RESTORE_DATABASE_URL;
  const targetDir = process.env.STAGE_RESTORE_DATA_DIR;
  if (action === 'restore' && id && confirmation === '--confirm' && targetUrl && targetDir) {
    const result = await restoreBackup(config, id, url, targetUrl, targetDir);
    console.log(`Wiederherstellung geprüft. ${result.files} Inventardateien in ${result.target}.`);
    return;
  }
  throw new Error('Verwende create, verify <ID> oder restore <ID> --confirm mit separater Zieldatenbank und neuem Datenpfad.');
}

try { await run(); }
catch (issue) {
  console.error(issue instanceof Error ? issue.message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[Datenbankverbindung]') : 'Sicherungsvorgang fehlgeschlagen.');
  process.exitCode = 1;
}
