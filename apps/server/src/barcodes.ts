import { Type } from '@sinclair/typebox';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { audit, conflict, invalid, missing, uuid, workspaceParams } from './http.js';
import type { Api, Db, Tx } from './http.js';
import { assetParams, assetView, findAsset, inventoryMutation } from './inventory-model.js';

export const codeInput = Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' });
const symbols = ['CODE_128', 'QR_CODE', 'DATA_MATRIX', 'EAN_8', 'EAN_13', 'UPC_A', 'UPC_E', 'UNKNOWN'] as const;
const barcodeParams = Type.Object({ workspaceId: uuid, id: uuid, barcodeId: uuid });

export async function resolveAssetCodes(db: Tx, workspaceId: string, value: string) {
  const clean = value.trim();
  return db.asset.findMany({
    where: { workspaceId, deletedAt: null, archivedAt: null, OR: [
      { inventoryNumber: clean.toUpperCase() }, { barcodes: { some: { workspaceId, value: clean } } },
    ] },
    orderBy: { name: 'asc' }, take: 101,
  });
}

export function registerBarcodes(app: Api, db: Db, config: AppConfig) {
  const base = '/workspaces/:workspaceId/assets/:id/barcodes';
  app.get(base, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
    const asset = await findAsset(db, workspaceId, id);
    const codes = await db.assetBarcode.findMany({
      where: { workspaceId, assetId: id }, orderBy: { createdAt: 'asc' },
      select: { id: true, value: true, kind: true, symbology: true },
    });
    return { inventoryNumber: asset.inventoryNumber, codes };
  });

  app.post(base, { schema: { params: assetParams, body: Type.Object({
    value: codeInput, kind: Type.Union([Type.Literal('PRODUCT'), Type.Literal('CUSTOM')]),
    symbology: Type.Union(symbols.map((symbol) => Type.Literal(symbol))),
  }) } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const value = request.body.value.trim();
    const { kind, symbology } = request.body;
    if (/\p{Cc}/u.test(value)) throw invalid('Der Code enthält Steuerzeichen.');
    if (/^[A-Z][A-Z0-9]{1,7}-\d{6,}$/i.test(value)) throw conflict('Dieses Format ist für Inventarnummern und Lagerplatzcodes reserviert.');
    const saved = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const asset = await findAsset(tx, workspaceId, id);
      if (asset.archivedAt) throw conflict('Der Gegenstand befindet sich im Archiv.');
      const duplicates = await tx.assetBarcode.findMany({ where: { workspaceId, value } });
      if (duplicates.some((entry) => entry.assetId === id || entry.kind === 'CUSTOM' || kind === 'CUSTOM')) {
        throw conflict('Der Code ist bereits zugeordnet. Mehrfache Zuordnung ist ausschließlich für Produktcodes möglich.');
      }
      const code = await tx.assetBarcode.create({
        data: { workspaceId, assetId: id, value, kind, symbology },
        select: { id: true, kind: true, value: true, symbology: true },
      });
      await audit(tx, request, 'asset.barcode_added', { actorId, workspaceId, entityId: id, newJson: { barcodeId: code.id, kind } });
      return code;
    });
    return reply.code(201).send(saved);
  });

  app.delete(`${base}/:barcodeId`, { schema: { params: barcodeParams } }, async (request, reply) => {
    const { workspaceId, id, barcodeId } = request.params;
    await inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const asset = await findAsset(tx, workspaceId, id);
      if (asset.archivedAt) throw conflict('Der Gegenstand befindet sich im Archiv.');
      const result = await tx.assetBarcode.deleteMany({ where: { id: barcodeId, workspaceId, assetId: id } });
      if (!result.count) throw missing();
      await audit(tx, request, 'asset.barcode_removed', { actorId, workspaceId, entityId: id, oldJson: { barcodeId } });
    });
    return reply.code(204).send();
  });

  app.post('/workspaces/:workspaceId/scan/resolve', {
    schema: { params: workspaceParams, body: Type.Object({ code: codeInput }) },
  }, async (request) => {
    const { workspaceId } = request.params;
    const { code } = request.body;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
    const [assets, location] = await Promise.all([
      resolveAssetCodes(db, workspaceId, code),
      db.location.findUnique({
        where: { code: code.trim().toUpperCase(), workspaceId, archivedAt: null },
        select: { id: true, name: true, code: true },
      }),
    ]);
    return { code, items: assets.slice(0, 100).map(assetView), location, more: assets.length > 100 };
  });
}
