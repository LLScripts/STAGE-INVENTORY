import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { Type } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import { Prisma } from '@stage/database';
import type { Asset, Category, CustomField } from '@stage/database';
import { assetDetails, assetTypes, availability, conditions, customTypes } from '@stage/shared';
import type { AssetInput, AssetStatus, AssetType, DetailKey } from '@stage/shared';
import { identify, requireWorkspace } from './access.js';
import type { Permission } from './access.js';
import type { AppConfig } from './config.js';
import { conflict, invalid, missing, name, uuid } from './http.js';
import type { Db, Tx } from './http.js';

export const assetParams = Type.Object({ workspaceId: uuid, id: uuid });
export const isoDate = Type.String({ format: 'date' });
export const decimal = Type.String({ pattern: '^[0-9]{1,9}(\\.[0-9]{1,3})?$' });
export const quantityValue = Type.String({ pattern: '^[0-9]{1,15}(\\.[0-9]{1,3})?$' });
const price = Type.String({ pattern: '^[0-9]{1,12}(\\.[0-9]{1,2})?$' });
const text = (maxLength: number) => Type.String({ maxLength });
const nullable = <T extends import('@sinclair/typebox').TSchema>(schema: T) => Type.Optional(Type.Union([schema, Type.Null()]));
const choice = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: values });
const keys = <T extends object>(record: T) => Object.keys(record) as (keyof T & string)[];
export const types = choice(keys(assetTypes));
export const statuses = choice(keys(availability));
export const conditionValues = choice(keys(conditions));
export const fieldTypes = choice(keys(customTypes));
export const assetFields = {
  id: Type.Optional(uuid), name, type: types, categoryId: nullable(uuid), manufacturer: nullable(text(150)), model: nullable(text(150)),
  description: nullable(text(10000)), serialNumber: nullable(text(150)), condition: Type.Optional(conditionValues),
  status: Type.Optional(choice(keys(availability).filter((value) => value !== 'ARCHIVED'))),
  ownerId: nullable(uuid), responsibleId: nullable(uuid),
  tags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 40, pattern: '\\S' }), { maxItems: 40 })),
  purchaseDate: nullable(isoDate), purchasePrice: nullable(price),
  currency: nullable(Type.String({ pattern: '^[A-Z]{3}$' })), productUrl: nullable(text(2000)),
  weight: nullable(decimal), powerW: nullable(decimal), notes: nullable(text(10000)),
  unit: nullable(text(32)), quantity: Type.Optional(quantityValue),
  labelCopies: Type.Optional(Type.Integer({ minimum: 1, maximum: 2 })),
  details: Type.Optional(Type.Unsafe<NonNullable<AssetInput['details']>>({
    type: 'object', additionalProperties: false, properties: Object.fromEntries(keys(assetDetails).map((key) => [key, text(4000)])),
  })),
  customValues: Type.Optional(Type.Record(
    Type.String({ pattern: '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$' }),
    Type.Union([text(4000), Type.Number(), Type.Boolean(), Type.Null()]), { maxProperties: 150, additionalProperties: false },
  )),
};
export const assetInput = Type.Object(assetFields, { additionalProperties: false });
export const assetPatch = Type.Partial(Type.Omit(assetInput, ['quantity', 'id']), { minProperties: 1 });

export function isStockType(type: AssetType) {
  return type === 'QUANTITY' || type === 'CONSUMABLE';
}

export const categoryView = ({ id, parentId, name, prefix, version }: Category) => ({ id, parentId, name, prefix, version: String(version) });
export const fieldView = ({ id, name, type, categoryId, options, active, version }: CustomField) =>
  ({ id, name, type, categoryId, options, active, version: String(version) });

const dateOnly = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

export function assetView(asset: Asset) {
  const {
    id, inventoryNumber, type, name, manufacturer, model, serialNumber, categoryId, description, ownerId,
    responsibleId, condition, status, tags, purchaseDate, purchasePrice, currency, productUrl, weight, powerW,
    notes, details, customValues, version, createdAt, updatedAt, archivedAt, deletedAt, quantity, unit, locationId, lastCableTest, lastInventoryAt, labelCopies,
  } = asset;
  return {
    id, inventoryNumber, type, name, manufacturer, model, serialNumber, categoryId, description, ownerId,
    responsibleId, condition, status: archivedAt ? 'ARCHIVED' as const : status, tags, purchaseDate: dateOnly(purchaseDate),
    purchasePrice: purchasePrice?.toFixed(2) ?? null, currency, productUrl, weight: weight?.toString() ?? null,
    powerW: powerW?.toString() ?? null, notes, details, customValues, quantity: quantity.toString(), unit,
    locationId, lastCableTest: lastCableTest?.toISOString() ?? null, lastInventoryAt: lastInventoryAt?.toISOString() ?? null,
    labelCopies,
    version: String(version), createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString(),
    archivedAt: archivedAt?.toISOString() ?? null, deletedAt: deletedAt?.toISOString() ?? null,
  };
}

export async function categoryFor(db: Tx, workspaceId: string, value: string | null | undefined, previous?: string | null) {
  if (!value) return null;
  const category = await db.category.findUnique({ where: { workspaceId_id: { workspaceId, id: value } } });
  if (!category || (category.archivedAt && value !== previous)) throw invalid('Die Kategorie ist in diesem Bereich nicht verfügbar.');
  return category;
}

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isWebUrl(value: string) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function normalizeDetails(input: AssetInput['details'], type: AssetType) {
  const result: AssetInput['details'] = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    const details = assetDetails[key as DetailKey];
    if (!details) throw invalid('Ein technisches Feld ist unbekannt.');
    const clean = value.trim();
    if (!clean) continue;
    if ('only' in details && details.only !== type) throw invalid(`${details.label} gehört zum Typ Kabel.`);
    const valid = details.input === 'date' ? isDate(clean)
      : details.input === 'decimal' ? /^[0-9]{1,9}(\.[0-9]{1,3})?$/.test(clean)
        : key === 'ipAddress' ? isIP(clean) !== 0
          : key === 'macAddress' ? /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(clean)
            : true;
    if (!valid) throw invalid(`${details.label} hat ein ungültiges Format.`);
    result[key as DetailKey] = clean;
  }
  return result;
}

async function normalizeCustomValues(db: Tx, workspaceId: string, categoryId: string | null, input: AssetInput['customValues']) {
  const present = Object.entries(input ?? {}).filter((entry) => entry[1] !== null);
  if (!present.length) return {};
  const fields = await db.customField.findMany({
    where: { workspaceId, id: { in: present.map(([id]) => id) }, active: true, OR: [{ categoryId }, { categoryId: null }] },
  });
  const result: Record<string, string | number | boolean> = {};
  for (const [id, value] of present) {
    if (value === null) continue;
    const field = fields.find((candidate) => candidate.id === id);
    if (!field) throw invalid('Ein eigenes Datenfeld ist in dieser Kategorie nicht verfügbar.');
    const valid = field.type === 'BOOLEAN' ? typeof value === 'boolean'
      : field.type === 'NUMBER' ? typeof value === 'number' && Number.isFinite(value)
        : typeof value === 'string' && (field.type === 'TEXT' || (field.type === 'DATE' && isDate(value))
          || (field.type === 'URL' && isWebUrl(value)) || (field.type === 'CHOICE' && field.options.includes(value)));
    if (!valid) throw invalid(`Das Datenfeld „${field.name}“ hat einen ungültigen Wert.`);
    result[id] = value;
  }
  return result;
}

export async function validateInventory(db: Tx, workspaceId: string, input: AssetInput, prior?: Asset) {
  const category = await categoryFor(db, workspaceId, input.categoryId, prior?.categoryId);
  for (const key of ['ownerId', 'responsibleId'] as const) {
    const id = input[key];
    if (id && id !== prior?.[key] && !await db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: id }, user: { disabledAt: null } },
    })) throw invalid('Die Person ist in diesem Bereich nicht verfügbar.');
  }
  if (input.productUrl && !isWebUrl(input.productUrl)) throw invalid('Der Produktlink muss eine HTTP- oder HTTPS-Adresse sein.');
  if (input.purchaseDate && !isDate(input.purchaseDate)) throw invalid('Das Kaufdatum ist ungültig.');
  if (input.currency && !Intl.supportedValuesOf('currency').includes(input.currency)) throw invalid('Die Währung ist ungültig.');
  const purchasePrice = input.purchasePrice ?? null;
  const currency = purchasePrice === null ? null : input.currency ?? 'EUR';
  if (input.labelCopies === 2 && input.type !== 'CABLE') throw invalid('Zwei identische Standardetiketten sind für Kabel vorgesehen.');
  const unit = input.unit?.trim() || null;
  if (prior && input.unit !== undefined && unit !== prior.unit
    && await db.stockTransaction.count({ where: { workspaceId, assetId: prior.id } })) {
    throw conflict('Die Einheit kann bei vorhandenem Bestandsjournal nicht geändert werden.');
  }
  if (!isStockType(input.type) && input.quantity !== undefined && !new Prisma.Decimal(input.quantity).equals(1)) {
    throw invalid('Ein Einzelgegenstand hat die Menge 1.');
  }
  const details = normalizeDetails(input.details, input.type);
  const customValues = input.customValues === undefined && prior && prior.categoryId === (category?.id ?? null)
    ? prior.customValues as Prisma.InputJsonValue
    : await normalizeCustomValues(db, workspaceId, category?.id ?? null,
      input.customValues ?? prior?.customValues as AssetInput['customValues']);
  const data = {
    ...input, name: input.name.trim(), categoryId: category?.id ?? null,
    tags: [...new Set((input.tags ?? []).map((tag) => tag.trim()))],
    purchaseDate: input.purchaseDate ? new Date(`${input.purchaseDate}T00:00:00.000Z`) : null,
    purchasePrice, currency, details, customValues, ...(input.unit !== undefined && { unit }),
  };
  return { data, prefix: category?.prefix ?? assetTypes[input.type].prefix };
}

export async function nextIdentifier(db: Tx, prefix: string) {
  const [counter] = await db.$queryRaw<{ nextNumber: bigint }[]>`
    INSERT INTO number_counters (prefix, "nextNumber") VALUES (${prefix}, 2)
    ON CONFLICT (prefix) DO UPDATE SET "nextNumber" = number_counters."nextNumber" + 1
    RETURNING "nextNumber"
  `;
  if (!counter) throw new Error('Zähler lieferte keinen Wert.');
  return `${prefix}-${String(counter.nextNumber - 1n).padStart(6, '0')}`;
}

export async function addAsset(db: Tx, workspaceId: string, actorId: string, validated: Awaited<ReturnType<typeof validateInventory>>) {
  const { data, prefix } = validated;
  const inventoryNumber = await nextIdentifier(db, prefix);
  const quantity = data.quantity ?? (isStockType(data.type) ? '0' : '1');
  const asset = await db.asset.create({ data: { ...data, workspaceId, inventoryNumber, quantity } });
  if (isStockType(asset.type) && !asset.quantity.isZero()) {
    await db.stockTransaction.create({ data: {
      workspaceId, actorId, assetId: asset.id, delta: asset.quantity, balance: asset.quantity, reason: 'Anfangsbestand',
    } });
  }
  return asset;
}

export async function findAsset(db: Tx, workspaceId: string, id: string, withDeleted = false) {
  const asset = await db.asset.findUnique({
    where: { workspaceId_id: { workspaceId, id }, ...(!withDeleted && { deletedAt: null }) },
  });
  if (!asset) throw missing();
  return asset;
}

export async function inventoryMutation<T>(
  db: Db, config: AppConfig, request: FastifyRequest, workspaceId: string, permission: Permission,
  write: (tx: Tx, actorId: string) => Promise<T>,
) {
  const actor = await identify(db, config, request);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM workspaces WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    await requireWorkspace(tx, actor, workspaceId, permission);
    return write(tx, actor.user.id);
  }, { timeout: 20000, maxWait: 10000 });
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const fingerprint = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');

export async function repeatable<T extends Prisma.InputJsonValue>(
  tx: Tx, request: FastifyRequest, workspaceId: string, actorId: string, input: unknown, required: boolean,
  apply: () => Promise<T>,
): Promise<T> {
  const id = request.headers['idempotency-key'];
  if (id === undefined && !required) return apply();
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
    throw invalid('Ein Idempotency-Key als UUID ist erforderlich.');
  }
  const key = { workspaceId, actorId, key: id.toLowerCase() };
  const signature = fingerprint(input);
  const previous = await tx.mutationReceipt.findUnique({ where: { workspaceId_actorId_key: key } });
  if (previous) {
    if (previous.fingerprint !== signature) throw conflict('Dieser Idempotency-Key wurde bereits für eine andere Aktion verwendet.');
    return previous.result as T;
  }
  const result = await apply();
  await tx.mutationReceipt.create({ data: { ...key, fingerprint: signature, result } });
  return result;
}

export function asInput(asset: Asset): AssetInput {
  const view = assetView(asset);
  return {
    name: view.name, type: view.type, categoryId: view.categoryId, manufacturer: view.manufacturer, model: view.model,
    serialNumber: view.serialNumber, description: view.description, ownerId: view.ownerId, responsibleId: view.responsibleId,
    condition: view.condition, status: asset.status as Exclude<AssetStatus, 'ARCHIVED'>, tags: view.tags,
    purchaseDate: view.purchaseDate, purchasePrice: view.purchasePrice, currency: view.currency, productUrl: view.productUrl,
    weight: view.weight, powerW: view.powerW, notes: view.notes, unit: view.unit, labelCopies: view.labelCopies, details: view.details as AssetInput['details'] & object,
    customValues: view.customValues as AssetInput['customValues'] & object,
  };
}
