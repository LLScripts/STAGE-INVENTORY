import { Type } from '@sinclair/typebox';
import PDFDocument from 'pdfkit';
import { LabelError, renderLabel, validateLayout } from '@stage/barcode';
import type { Asset, LabelTemplate } from '@stage/database';
import { assetTypes, labelFields } from '@stage/shared';
import type { LabelField, LabelLayout, LabelNodeKind } from '@stage/shared';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { decryptSecret, encryptSecret, newToken, tokenDigest } from './credentials.js';
import { effectivePlacement } from './containers.js';
import { ApiError, audit, invalid, missing, name, requireVersion, tokenInput, uuid, workspaceParams } from './http.js';
import type { Api, Db, Tx } from './http.js';
import { assetParams, categoryFor, findAsset, inventoryMutation } from './inventory-model.js';

const labelKind = ['TEXT', 'LINE', 'BARCODE', 'QR', 'LOGO'] as const;
const publicFieldOptions = ['name', 'manufacturer', 'model', 'description', 'type'] as const;
const mm = Type.Number({ minimum: 0, maximum: 1000 });
const labelNode = Type.Object({
  kind: Type.Unsafe<LabelNodeKind>({ type: 'string', enum: labelKind }),
  x: mm, y: mm, width: mm, height: mm,
  text: Type.Optional(Type.String({ maxLength: 500 })), size: Type.Optional(Type.Number({ minimum: 4, maximum: 72 })),
  field: Type.Optional(Type.Unsafe<LabelField>({ type: 'string', enum: Object.keys(labelFields) })),
  color: Type.Optional(Type.Union([Type.Literal('BLACK'), Type.Literal('RED')])),
  logo: Type.Optional(Type.String({ maxLength: 350000 })),
});
export const layoutSchema = Type.Object({
  width: mm, height: mm, elements: Type.Array(labelNode, { minItems: 1, maxItems: 40 }),
});
const templateInput = Type.Object({ name, layout: layoutSchema, categoryId: Type.Optional(Type.Union([uuid, Type.Null()])) });
export const targets = Type.Object({
  assetId: uuid, templateId: Type.Optional(uuid), layout: Type.Optional(layoutSchema),
});
const defaultLayout: LabelLayout = { width: 62, height: 29, elements: [
  { kind: 'TEXT', field: 'name', size: 10, x: 3, y: 4, width: 46, height: 4.5 },
  { kind: 'BARCODE', x: 3, y: 11, width: 43, height: 9 },
  { kind: 'TEXT', field: 'inventoryNumber', size: 8, x: 3, y: 21, width: 43, height: 4 },
  { kind: 'QR', x: 47, y: 11, width: 12, height: 12 },
] };

function templateView(template: LabelTemplate) {
  const { id, name, layout, categoryId, version } = template;
  return { id, name, layout, categoryId, version: String(version) };
}

async function labelValues(db: Tx, config: AppConfig, asset: Asset) {
  const [place, activeLink, contents, profile, owner] = await Promise.all([
    effectivePlacement(db, asset.workspaceId, asset.id),
    db.publicLink.findUnique({ where: { assetId: asset.id, revokedAt: null } }),
    db.assetPlacement.findMany({
      where: { workspaceId: asset.workspaceId, parentId: asset.id }, orderBy: { startU: 'desc' },
      include: { asset: { select: { name: true } } }, take: 4,
    }),
    db.rackProfile.findUnique({ where: { assetId: asset.id } }),
    asset.ownerId ? db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: asset.workspaceId, userId: asset.ownerId } }, select: { user: { select: { displayName: true } } },
    }) : null,
  ]);
  const location = place.locationId ? await db.location.findUnique({ where: { workspaceId_id: { workspaceId: asset.workspaceId, id: place.locationId } } }) : null;
  let shortList = contents.slice(0, 3).map((child) =>
    `${child.startU ? `HE ${child.startU} ` : ''}${child.asset.name}${child.quantity.equals(1) ? '' : ` ×${child.quantity}`}`).join(', ');
  if (contents.length > 3) {
    const total = await db.assetPlacement.count({ where: { workspaceId: asset.workspaceId, parentId: asset.id } });
    shortList += ` · +${total - 3}`;
  }
  const qr = activeLink ? `${config.origin}/p/${decryptSecret(activeLink.encryptedToken, config.encryptionKey, asset.id)}`
    : `${config.origin}/?workspace=${asset.workspaceId}&asset=${asset.id}`;
  return {
    code: asset.inventoryNumber, qr,
    fields: {
      inventoryNumber: asset.inventoryNumber, name: asset.name, manufacturer: asset.manufacturer ?? '', model: asset.model ?? '',
      type: assetTypes[asset.type].label, location: location?.name ?? '', owner: owner?.user.displayName ?? '', contents: shortList,
      revision: `${asset.updatedAt.toISOString().slice(0, 10)} · ${asset.version}`, units: profile ? `${profile.units} HE` : '',
    },
  };
}

export async function makeLabel(db: Tx, config: AppConfig, workspaceId: string, input: { assetId: string; templateId?: string; layout?: LabelLayout }) {
  const asset = await findAsset(db, workspaceId, input.assetId);
  const template = input.templateId ? await db.labelTemplate.findUnique({
    where: { workspaceId_id: { workspaceId, id: input.templateId }, archivedAt: null },
  }) : asset.categoryId ? await db.labelTemplate.findFirst({ where: { workspaceId, categoryId: asset.categoryId, archivedAt: null } }) : null;
  if (input.templateId && !template) throw missing();
  const layout = input.layout ?? template?.layout as LabelLayout | undefined ?? defaultLayout;
  try {
    const values = await labelValues(db, config, asset);
    const png = await renderLabel(layout, values);
    return { png, layout, asset, templateVersion: template ? String(template.version) : null };
  } catch (issue) {
    if (issue instanceof LabelError) throw invalid(issue.message);
    throw issue;
  }
}

function checkedLayout(layout: LabelLayout) {
  try {
    validateLayout(layout);
  } catch (issue) {
    if (issue instanceof LabelError) throw invalid(issue.message);
    throw issue;
  }
}

export function registerLabels(app: Api, db: Db, config: AppConfig) {
  const base = '/workspaces/:workspaceId/labels';
  app.get(`${base}/templates`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
    const templates = await db.labelTemplate.findMany({ where: { workspaceId, archivedAt: null }, orderBy: { name: 'asc' } });
    return { standard: defaultLayout, items: templates.map(templateView) };
  });
  app.post(`${base}/templates`, { schema: { params: workspaceParams, body: templateInput } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const input = request.body;
    checkedLayout(input.layout);
    const saved = await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      await categoryFor(tx, workspaceId, input.categoryId);
      const template = await tx.labelTemplate.create({
        data: { workspaceId, name: input.name.trim(), layout: input.layout, categoryId: input.categoryId ?? null },
      });
      await tx.labelRevision.create({ data: { templateId: template.id, version: template.version, layout: input.layout, name: template.name } });
      await audit(tx, request, 'label_template.created', { actorId, workspaceId, entityId: template.id });
      return templateView(template);
    });
    return reply.code(201).send(saved);
  });
  app.patch(`${base}/templates/:id`, { schema: { params: assetParams, body: templateInput } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    const input = request.body;
    checkedLayout(input.layout);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      await categoryFor(tx, workspaceId, input.categoryId);
      const template = await tx.labelTemplate.update({
        where: { id, workspaceId, version, archivedAt: null },
        data: { name: input.name.trim(), layout: input.layout, categoryId: input.categoryId ?? null, version: { increment: 1 } },
      });
      await tx.labelRevision.create({ data: { templateId: id, version: template.version, layout: input.layout, name: template.name } });
      await audit(tx, request, 'label_template.updated', { actorId, workspaceId, entityId: id, newJson: { version: String(template.version) } });
      return templateView(template);
    });
  });
  app.delete(`${base}/templates/:id`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      await tx.labelTemplate.update({ where: { id, workspaceId, version }, data: { archivedAt: new Date(), version: { increment: 1 } } });
      await audit(tx, request, 'label_template.archived', { actorId, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });
  app.post(`${base}/render`, { schema: { params: workspaceParams, body: Type.Object({
    ...targets.properties, format: Type.Union([Type.Literal('png'), Type.Literal('pdf')]),
  }) } }, async (request, reply) => {
    const { workspaceId } = request.params;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
    const { png, layout, asset } = await makeLabel(db, config, workspaceId, request.body);
    const format = request.body.format;
    reply.header('Content-Disposition', `inline; filename="${asset.inventoryNumber}.${format}"`);
    if (format === 'png') return reply.type('image/png').send(png);
    const width = layout.width * 72 / 25.4;
    const height = layout.height * 72 / 25.4;
    const pdf = new PDFDocument({ size: [width, height], margin: 0, info: { Title: asset.inventoryNumber } });
    pdf.image(png, 0, 0, { width, height });
    pdf.end();
    return reply.type('application/pdf').send(pdf);
  });

  const share = '/workspaces/:workspaceId/assets/:id/public-link';
  app.get(share, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.write');
    await findAsset(db, workspaceId, id);
    const link = await db.publicLink.findUnique({ where: { assetId: id, workspaceId, revokedAt: null } });
    return link ? { url: `${config.origin}/p/${decryptSecret(link.encryptedToken, config.encryptionKey, id)}`, fields: link.allowedFields } : { url: null, fields: [] };
  });
  app.put(share, { schema: { params: assetParams, body: Type.Object({
    fields: Type.Array(Type.Union(publicFieldOptions.map((value) => Type.Literal(value))), { minItems: 1, maxItems: 5, uniqueItems: true }),
  }) } }, (request) => {
    const { workspaceId, id } = request.params;
    return inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const asset = await findAsset(tx, workspaceId, id);
      if (asset.archivedAt) throw new ApiError(409, 'CONFLICT', 'Ein archivierter Gegenstand kann nicht öffentlich freigegeben werden.');
      const current = await tx.publicLink.findUnique({ where: { assetId: id, revokedAt: null } });
      const token = current ? decryptSecret(current.encryptedToken, config.encryptionKey, id) : newToken();
      const data = {
        tokenHash: tokenDigest(token, config.sessionSecret), encryptedToken: encryptSecret(token, config.encryptionKey, id),
        allowedFields: request.body.fields, revokedAt: null,
      };
      await tx.publicLink.upsert({ where: { assetId: id }, create: { assetId: id, workspaceId, ...data }, update: data });
      await audit(tx, request, 'public_link.enabled', { actorId, workspaceId, entityId: id, newJson: { fields: data.allowedFields } });
      return { url: `${config.origin}/p/${token}`, fields: data.allowedFields };
    });
  });
  app.delete(share, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      await findAsset(tx, workspaceId, id);
      await tx.publicLink.updateMany({ where: { assetId: id, workspaceId, revokedAt: null }, data: { revokedAt: new Date() } });
      await audit(tx, request, 'public_link.revoked', { actorId, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });

  app.get('/public/:token', {
    config: { rateLimit: { max: 35, timeWindow: '1 minute' } },
    schema: { params: Type.Object({ token: tokenInput }) },
  }, async (request, reply) => {
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    const entry = await db.publicLink.findUnique({
      where: { tokenHash: tokenDigest(request.params.token, config.sessionSecret), revokedAt: null,
        workspace: { archivedAt: null }, asset: { deletedAt: null, archivedAt: null } },
      include: { asset: { select: { name: true, description: true, manufacturer: true, model: true, type: true } } },
    });
    if (!entry) throw missing();
    const publicValues = { ...entry.asset, type: assetTypes[entry.asset.type].label };
    return { fields: Object.fromEntries(publicFieldOptions.filter((field) => entry.allowedFields.includes(field))
      .map((field) => [field, publicValues[field]])) };
  });
}
