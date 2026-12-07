import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Type } from '@sinclair/typebox';
import { fileTypeFromBuffer } from 'file-type';
import type { AssetFile } from '@stage/database';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { audit, conflict, invalid, missing, uuid } from './http.js';
import type { Api, Db } from './http.js';
import { assetParams, findAsset, inventoryMutation, repeatable } from './inventory-model.js';

const kinds = ['PHOTO', 'INVOICE', 'MANUAL'] as const;
type Kind = typeof kinds[number];
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const fileParams = Type.Object({ workspaceId: uuid, id: uuid, fileId: uuid });

export const fileView = ({ id, name, mime, size, kind, createdAt }: AssetFile) => ({ id, name, mime, size, kind, createdAt });

export function registerAssetFiles(app: Api, db: Db, config: AppConfig) {
  const base = '/workspaces/:workspaceId/assets/:id/files';
  const directory = join(config.dataDir, 'assets');

  app.get(base, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
    await findAsset(db, workspaceId, id);
    const files = await db.assetFile.findMany({ where: { assetId: id, workspaceId, deletedAt: null }, orderBy: { createdAt: 'asc' } });
    return files.map(fileView);
  });

  app.post(base, {
    schema: { params: assetParams, querystring: Type.Object({ kind: Type.Union(kinds.map((kind) => Type.Literal(kind))) }) },
  }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const kind = request.query.kind as Kind;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.write');
    const current = await findAsset(db, workspaceId, id);
    if (current.archivedAt) throw conflict('Der Gegenstand ist archiviert.');
    if (!request.isMultipart()) throw invalid('Eine Datei als multipart/form-data ist erforderlich.');
    const part = await request.file({ limits: { fileSize: config.maxUploadBytes, files: 1, fields: 0, parts: 1 } });
    if (!part) throw invalid('Die Datei fehlt.');
    const content = await part.toBuffer();
    const format = await fileTypeFromBuffer(content).catch(() => undefined);
    const mime = format?.mime;
    if (!mime || mime !== part.mimetype || !(kind === 'PHOTO' ? photoTypes.has(mime) : mime === 'application/pdf')) {
      throw invalid(kind === 'PHOTO' ? 'Zulässig sind JPEG-, PNG- und WebP-Bilder.' : 'Zulässig sind PDF-Dokumente.');
    }
    const filename = part.filename.split(/[\\/]/).at(-1)?.replace(/\p{Cc}/gu, '').trim().slice(0, 200) || 'Datei';
    const sha256 = createHash('sha256').update(content).digest('hex');
    const expectedHash = request.headers['x-content-sha256'];
    if (expectedHash !== undefined && expectedHash !== sha256) throw invalid('Die Datei stimmt nicht mit ihrer Prüfsumme überein.');
    const storageKey = randomUUID();
    const path = join(directory, storageKey);
    await mkdir(directory, { recursive: true });
    await writeFile(path, content, { flag: 'wx', mode: 0o600 });
    let record: { id: string; storageKey: string; name: string; mime: string; size: number; kind: Kind; createdAt: string };
    try {
      record = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
        repeatable(tx, request, workspaceId, actorId, { action: 'file.add', id, sha256, filename, kind }, false, async () => {
        const asset = await findAsset(tx, workspaceId, id);
        if (asset.archivedAt) throw conflict('Der Gegenstand ist archiviert.');
        const actual = await tx.assetFile.create({ data: {
          workspaceId, assetId: id, storageKey, name: filename, mime, size: content.length, kind,
          sha256,
        } });
        await audit(tx, request, 'asset.file_added', { actorId, workspaceId, entityId: id, newJson: { fileId: actual.id, kind } });
        return { ...fileView(actual), storageKey: actual.storageKey, createdAt: actual.createdAt.toISOString() };
      }));
    } catch (issue) {
      // If the database cannot confirm a commit, keep the blob rather than risk a broken reference.
      const existing = await db.assetFile.findUnique({ where: { storageKey } }).catch(() => undefined);
      if (existing === null) await unlink(path).catch(() => undefined);
      throw issue;
    }
    if (record.storageKey !== storageKey) await unlink(path).catch(() => undefined);
    return reply.code(201).send({
      id: record.id, name: record.name, kind: record.kind, mime: record.mime, size: record.size, createdAt: record.createdAt,
    });
  });

  app.get(`${base}/:fileId`, { schema: { params: fileParams } }, async (request, reply) => {
    const { workspaceId, id, fileId } = request.params;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
    await findAsset(db, workspaceId, id);
    const file = await db.assetFile.findFirst({ where: { id: fileId, assetId: id, workspaceId, deletedAt: null } });
    if (!file) throw missing();
    const safeName = encodeURIComponent(file.name).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16)}`);
    return reply.type(file.mime)
      .header('Content-Disposition', `attachment; filename*=UTF-8''${safeName}`)
      .header('Content-Length', file.size)
      .send(createReadStream(join(directory, file.storageKey)));
  });

  app.delete(`${base}/:fileId`, { schema: { params: fileParams } }, async (request, reply) => {
    const { workspaceId, id, fileId } = request.params;
    await inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const asset = await findAsset(tx, workspaceId, id);
      if (asset.archivedAt) throw conflict('Der Gegenstand ist archiviert.');
      const changed = await tx.assetFile.updateMany({
        where: { id: fileId, assetId: id, workspaceId, deletedAt: null }, data: { deletedAt: new Date() },
      });
      if (!changed.count) throw missing();
      await audit(tx, request, 'asset.file_removed', { actorId, workspaceId, entityId: id, oldJson: { fileId } });
    });
    return reply.code(204).send();
  });
}
