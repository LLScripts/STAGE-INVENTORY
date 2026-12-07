import { Readable } from 'node:stream';
import { Type } from '@sinclair/typebox';
import { parse } from 'csv-parse/sync';
import writeExcelFile from 'write-excel-file/node';
import { Prisma } from '@stage/database';
import type { Asset } from '@stage/database';
import { assetTypes, availability, conditions } from '@stage/shared';
import type { AssetInput } from '@stage/shared';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { tokenDigest, tokenEquals } from './credentials.js';
import { ApiError, audit, conflict, invalid, workspaceParams } from './http.js';
import type { Api, Db, Tx } from './http.js';
import { addAsset, assetView, fingerprint, inventoryMutation, repeatable, validateInventory } from './inventory-model.js';

const csvInput = {
  csv: Type.String({ minLength: 1, maxLength: 900000 }),
  delimiter: Type.Union([Type.Literal(';'), Type.Literal(','), Type.Literal('\t')]),
};
const formatSchema = Type.Object({
  format: Type.Union([Type.Literal('csv'), Type.Literal('xlsx')]),
  q: Type.Optional(Type.String({ maxLength: 100 })), includeArchive: Type.Optional(Type.Boolean()),
});
const headings = ['Inventarnummer', 'Bezeichnung', 'Typ', 'Kategorie', 'Hersteller', 'Modell', 'Seriennummer',
  'Beschreibung', 'Zustand', 'Verfügbarkeit', 'Kaufdatum', 'Kaufpreis', 'Währung', 'Menge', 'Einheit', 'Tags', 'Notizen'];

type Headers = ReadonlyMap<string, number>;
const normalized = (name: string) => name.trim().normalize('NFKC').toLocaleLowerCase('de-DE');

function readCell(row: string[], columns: Headers, heading: string) {
  const index = columns.get(normalized(heading));
  return index !== undefined ? row[index]?.trim() ?? '' : '';
}

function enumCode<T extends string, V>(values: Record<T, V>, input: string, label: (value: V) => string) {
  return (Object.keys(values) as T[]).find((key) => normalized(key) === normalized(input) || normalized(label(values[key])) === normalized(input));
}

function parseInput(row: string[], columns: Headers, categories: Map<string, string>) {
  const name = readCell(row, columns, 'Bezeichnung');
  const get = (column: string, max: number) => {
    const value = readCell(row, columns, column);
    if (value.length > max) throw invalid(`${column} darf höchstens ${max} Zeichen umfassen.`);
    return value;
  };
  if (!name || name.length > 100) throw invalid('Die Bezeichnung ist erforderlich und darf höchstens 100 Zeichen umfassen.');
  const type = enumCode(assetTypes, get('Typ', 60), (value) => value.label);
  if (!type) throw invalid('Der Typ entspricht keinem Inventartyp.');
  const category = get('Kategorie', 400);
  const categoryId = category ? categories.get(normalized(category)) : undefined;
  if (category && !categoryId) throw invalid('Die Kategorie ist im Bereich nicht eindeutig vorhanden.');
  const conditionName = get('Zustand', 40);
  const condition = conditionName ? enumCode(conditions, conditionName, (value) => value) : undefined;
  if (conditionName && !condition) throw invalid('Der Zustand ist unbekannt.');
  const statusName = get('Verfügbarkeit', 40);
  const status = statusName ? enumCode(availability, statusName, (value) => value) : undefined;
  if (statusName && (!status || status === 'ARCHIVED')) throw invalid('Der Verfügbarkeitsstatus ist für den Import ungültig.');
  const quantity = get('Menge', 19).replace(',', '.');
  if (quantity && !/^\d{1,15}(\.\d{1,3})?$/.test(quantity)) throw invalid('Die Menge ist ungültig.');
  const purchasePrice = get('Kaufpreis', 15).replace(',', '.');
  if (purchasePrice && !/^\d{1,12}(\.\d{1,2})?$/.test(purchasePrice)) throw invalid('Der Kaufpreis ist ungültig.');
  const tags = get('Tags', 1640).split(',').map((value) => value.trim()).filter(Boolean);
  if (tags.length > 40 || tags.some((tag) => tag.length > 40)) throw invalid('Zu viele oder zu lange Tags.');
  return {
    name, type, ...(categoryId && { categoryId }), ...(condition && { condition }), ...(status && status !== 'ARCHIVED' && { status }),
    ...(quantity && { quantity }), ...(purchasePrice && { purchasePrice }), tags,
    manufacturer: get('Hersteller', 150) || null, model: get('Modell', 150) || null, serialNumber: get('Seriennummer', 150) || null,
    description: get('Beschreibung', 10000) || null, notes: get('Notizen', 10000) || null,
    unit: get('Einheit', 32) || null, purchaseDate: get('Kaufdatum', 10) || null, currency: get('Währung', 3).toUpperCase() || null,
  } satisfies AssetInput;
}

async function parseImport(db: Tx, workspaceId: string, source: { csv: string; delimiter: string }) {
  type Record = { record: string[]; info: { lines: number } };
  let records: Record[];
  try {
    // The parser wraps array records in { record, info } when info is enabled.
    const parsed: unknown = parse(source.csv, {
      delimiter: source.delimiter, bom: true, skip_empty_lines: true, relax_column_count: true, trim: true,
      info: true, max_record_size: 22000,
    });
    records = parsed as Record[];
  } catch (issue) {
    const location = issue instanceof Error && 'lines' in issue && typeof issue.lines === 'number' ? ` in Zeile ${issue.lines}` : '';
    throw invalid(`Ungültiger CSV-Aufbau${location}. Prüfe Trennzeichen und Anführungszeichen.`);
  }
  const header = records.shift()?.record.map(normalized);
  if (!header || !header.includes('bezeichnung') || !header.includes('typ') || new Set(header).size !== header.length) {
    throw invalid('Die Kopfzeile muss eindeutige Spalten „Bezeichnung“ und „Typ“ enthalten.');
  }
  if (records.length === 0 || records.length > 1000) throw invalid('Importiere pro Vorgang 1 bis 1.000 Zeilen.');
  const columns = new Map(header.map((label, index) => [label, index]));
  const directory = await db.category.findMany({ where: { workspaceId, archivedAt: null }, select: { id: true, name: true, parentId: true } });
  const paths = new Map<string, string>();
  for (const entry of directory) {
    const names = [entry.name];
    let parent = entry.parentId;
    while (parent && names.length <= directory.length) {
      const current = directory.find(({ id }) => id === parent);
      if (!current) break;
      names.unshift(current.name);
      parent = current.parentId;
    }
    paths.set(normalized(names.join(' / ')), entry.id);
    if (directory.filter(({ name }) => normalized(name) === normalized(entry.name)).length === 1) paths.set(normalized(entry.name), entry.id);
  }
  const rows = [];
  for (const { record, info } of records) {
    try {
      if (record.length !== header.length) throw invalid('Anzahl der Spalten stimmt nicht mit der Kopfzeile überein.');
      const input = parseInput(record, columns, paths);
      const validated = await validateInventory(db, workspaceId, input);
      rows.push({ line: info.lines, name: input.name, type: input.type, error: null, validated });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      rows.push({ line: info.lines, name: readCell(record, columns, 'Bezeichnung'), type: null, error: error.message, validated: null });
    }
  }
  return rows;
}

export function escapeSearch(text: string) {
  return text.replace(/[\\%_]/g, '\\$&');
}

export function searchAssets(q: string): Prisma.AssetWhereInput {
  const search = escapeSearch(q);
  const insensitive = { contains: search, mode: 'insensitive' as const };
  return { OR: [
    { name: insensitive }, { inventoryNumber: insensitive }, { manufacturer: insensitive }, { model: insensitive },
    { serialNumber: insensitive }, { tags: { has: q } },
  ] };
}

export function csvCell(value: string) {
  const safe = /^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/u.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function rowOf(asset: Asset & { category: { name: string } | null }) {
  const view = assetView(asset);
  return [view.inventoryNumber, view.name, assetTypes[view.type].label, asset.category?.name ?? '', view.manufacturer ?? '',
    view.model ?? '', view.serialNumber ?? '', view.description ?? '', conditions[view.condition], availability[view.status],
    view.purchaseDate ?? '', view.purchasePrice ?? '', view.currency ?? '', view.quantity, view.unit ?? '', view.tags.join(', '), view.notes ?? ''];
}

async function* exportRows(db: Db, where: Prisma.AssetWhereInput) {
  let after: string | undefined;
  yield headings;
  while (true) {
    const records: (Asset & { category: { name: string } | null })[] = await db.asset.findMany({
      where: { ...where, ...(after && { id: { gt: after } }) }, orderBy: { id: 'asc' }, take: 500,
      include: { category: { select: { name: true } } },
    });
    for (const asset of records) yield rowOf(asset);
    if (records.length < 500) break;
    after = records.at(-1)?.id;
  }
}

export function registerExchange(app: Api, db: Db, config: AppConfig) {
  const root = '/workspaces/:workspaceId';
  app.post(`${root}/import/preview`, { schema: { params: workspaceParams, body: Type.Object(csvInput) } }, async (request) => {
    const { workspaceId } = request.params;
    const actor = await identify(db, config, request);
    await requireWorkspace(db, actor, workspaceId, 'inventory.write');
    const rows = await parseImport(db, workspaceId, request.body);
    const expiry = Date.now() + 15 * 60000;
    const signature = tokenDigest(`csv:${workspaceId}:${actor.user.id}:${expiry}:${fingerprint(request.body)}`, config.sessionSecret);
    return {
      rows: rows.map(({ line, name, type, error }) => ({ line, name, type, error })),
      token: rows.some(({ error }) => error) ? null : `${expiry}.${signature}`,
    };
  });

  app.post(`${root}/import/commit`, { schema: { params: workspaceParams, body: Type.Object({
    ...csvInput, token: Type.String({ pattern: '^[0-9]{13}\\.[a-f0-9]{64}$' }),
  }) } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const { token, ...input } = request.body;
    const result = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'csv.import', input }, true, async () => {
        const [expiry, signature] = token.split('.');
        const expected = tokenDigest(`csv:${workspaceId}:${actorId}:${expiry}:${fingerprint(input)}`, config.sessionSecret);
        if (!signature || Number(expiry) < Date.now() || !tokenEquals(signature, expected, config.sessionSecret)) {
          throw invalid('Die Importvorschau ist abgelaufen oder die Datei wurde geändert.');
        }
        const parsed = await parseImport(tx, workspaceId, input);
        if (parsed.some(({ error }) => error)) throw conflict('Die CSV-Datei enthält inzwischen ungültige Zeilen. Erstelle eine neue Vorschau.');
        parsed.sort((a, b) => (a.validated?.prefix ?? '').localeCompare(b.validated?.prefix ?? '', 'en'));
        const items = [];
        for (const row of parsed) {
          if (!row.validated) throw invalid('Eine Importzeile ist ungültig.');
          const asset = await addAsset(tx, workspaceId, actorId, row.validated);
          items.push({ line: row.line, id: asset.id, inventoryNumber: asset.inventoryNumber });
        }
        await audit(tx, request, 'asset.csv_imported', { actorId, workspaceId, newJson: { count: items.length } });
        return { count: items.length, items };
      }));
    return reply.code(201).send(result);
  });

  app.post(`${root}/export`, { schema: { params: workspaceParams, body: formatSchema } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const identity = await identify(db, config, request);
    await requireWorkspace(db, identity, workspaceId, 'inventory.read');
    await audit(db, request, 'asset.exported', { actorId: identity.user.id, workspaceId, newJson: { format: request.body.format } });
    const q = request.body.q?.trim();
    const filter: Prisma.AssetWhereInput = {
      workspaceId, deletedAt: null, ...(!request.body.includeArchive && { archivedAt: null }), ...(q && searchAssets(q)),
    };
    const source = exportRows(db, filter);
    reply.header('Content-Disposition', `attachment; filename="stage-inventar.${request.body.format}"`);
    if (request.body.format === 'csv') {
      async function* csv() {
        yield '\uFEFF';
        for await (const row of source) yield row.map(csvCell).join(';') + '\r\n';
      }
      return reply.type('text/csv; charset=utf-8').send(Readable.from(csv()));
    }
    const rows = [];
    for await (const row of source) rows.push(row.map((value) => ({ type: String, value })));
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(await writeExcelFile(rows, { sheet: 'Inventar' }).toBuffer());
  });

  app.get('/search', { schema: { querystring: Type.Object({ q: Type.String({ minLength: 2, maxLength: 100, pattern: '\\S' }) }) } }, async (request) => {
    const identity = await identify(db, config, request);
    if (identity.kind === 'key' && !identity.scope.includes('inventory.read')) return { assets: [], locations: [], bookings: [] };
    const memberships = await db.workspaceMember.findMany({
      where: { userId: identity.user.id, workspace: { archivedAt: null }, role: { permissions: { has: 'inventory.read' } },
        ...(identity.kind === 'key' && { workspaceId: identity.workspaceId }) },
      select: { workspaceId: true },
    });
    const workspaceId = { in: memberships.map((item) => item.workspaceId) };
    const q = request.query.q.trim();
    const insensitive = { contains: escapeSearch(q), mode: 'insensitive' as const };
    const [assets, locations, bookings] = await Promise.all([
      db.asset.findMany({ where: { workspaceId, archivedAt: null, deletedAt: null, ...searchAssets(q) },
        orderBy: { name: 'asc' }, take: 20, select: { id: true, name: true, inventoryNumber: true, workspaceId: true } }),
      db.location.findMany({ where: { workspaceId, archivedAt: null, OR: [{ name: insensitive }, { code: insensitive }] },
        orderBy: { name: 'asc' }, take: 10, select: { id: true, code: true, name: true, workspaceId: true } }),
      db.booking.findMany({ where: { workspaceId, name: insensitive, status: { not: 'CANCELLED' } },
        orderBy: { startAt: 'desc' }, take: 10, select: { id: true, name: true, workspaceId: true, type: true } }),
    ]);
    return { assets, locations, bookings };
  });
}
