import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { InjectOptions } from 'fastify';
import { createDatabase } from '@stage/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { readConfig } from './config.js';
import { runReminders } from './reminders.js';
import { expirePrintJobs } from './printing.js';

const settings = process.env.STAGE_TEST_DATABASE_URL;
const databasePackage = new URL('../../../packages/database/package.json', import.meta.url);
const require = createRequire(databasePackage);

describe.skipIf(!settings)('T02–T09 – Inventar und Arbeitsabläufe mit PostgreSQL', () => {
  const origin = 'https://inventory.example.test';
  const token = randomBytes(32).toString('hex');
  const config = readConfig({
    PUBLIC_BASE_URL: origin, SETUP_TOKEN: token, MAX_UPLOAD_BYTES: '2048',
    ENCRYPTION_KEY: randomBytes(32).toString('hex'), SESSION_SECRET: randomBytes(32).toString('hex'),
  });
  const url = new URL(settings ?? 'postgresql://unused@127.0.0.1:1/unused');
  url.searchParams.set('schema', `stage_test_${randomBytes(8).toString('hex')}`);
  const db = createDatabase(url.toString());
  let app: ReturnType<typeof buildApp>;
  let cookie = '';
  let base = '';
  let privateBase = '';
  let root = '';
  let privateRoot = '';

  const send = (method: InjectOptions['method'], path: string, extra: {
    body?: InjectOptions['payload']; version?: string; headers?: Record<string, string>; anonymous?: boolean;
  } = {}) => app.inject({
    method: method ?? 'GET', url: `/api/v1${path}`,
    headers: {
      origin, ...(!extra.anonymous && { cookie }), ...extra.headers,
      ...(extra.version && { 'if-match': `"${extra.version}"` }),
    },
    ...(extra.body !== undefined && { payload: extra.body }),
  });

  beforeAll(async () => {
    const prismaPackage = require.resolve('prisma/package.json');
    execFileSync(process.execPath, [resolve(prismaPackage, '../build/index.js'), 'migrate', 'deploy'], {
      cwd: new URL('.', databasePackage), env: { ...process.env, DATABASE_URL: url.toString() },
      stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    config.dataDir = await mkdtemp(join(tmpdir(), 'stage-inventory-test-'));
    app = buildApp(db, config);
    const credentials = { username: 'test-inventar', password: 'Inventar-Testpasswort-913' };
    const setup = await send('POST', '/setup', { body: { ...credentials, token, displayName: 'Testverwaltung', workspaceName: 'Testtechnik' } });
    expect(setup.statusCode).toBe(201);
    cookie = (await send('POST', '/auth/login', { body: credentials })).cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
    const { workspaces } = (await send('GET', '/me')).json();
    root = `/workspaces/${workspaces.find((item: { kind: string }) => item.kind === 'SHARED').id}`;
    privateRoot = `/workspaces/${workspaces.find((item: { kind: string }) => item.kind === 'PRIVATE').id}`;
    base = `${root}/assets`;
    privateBase = `${privateRoot}/assets`;
  }, 30_000);
  afterAll(async () => { await app?.close(); });

  it('erfasst minimal, vergibt Nummern atomar und validiert Kategorien, Felder, Versionen und Vorlagen', async () => {
    const catalog = (await send('GET', `${root}/catalog`)).json();
    expect(catalog.categories).toHaveLength(13);
    const category = catalog.categories.find((row: { prefix: string }) => row.prefix === 'AUD');
    const custom = await send('POST', `${root}/custom-fields`, { body: { name: 'Anschlussformat', type: 'CHOICE', categoryId: category.id, options: ['XLR', 'TRS'] } });
    expect(custom.statusCode).toBe(201);
    const field = custom.json();
    const wrongCategory = (await send('GET', `${privateRoot}/categories`)).json()[0];
    const minimal = await send('POST', base, { body: { name: 'Testmikrofon', type: 'DEVICE' } });
    expect(minimal.statusCode).toBe(201);
    expect(minimal.json().inventoryNumber).toMatch(/^DEV-/);
    expect((await send('POST', base, { body: { name: 'Ungültige Adresse', type: 'DEVICE', productUrl: 'javascript:void(0)' } })).statusCode).toBe(400);
    expect((await send('POST', base, { body: { name: 'Testmikrofon', type: 'DEVICE', categoryId: wrongCategory.id } })).statusCode).toBe(400);
    expect((await send('POST', base, { body: {
      name: 'Antennenleitung', type: 'CABLE', categoryId: category.id, details: { cableLength: '4.500', ipAddress: '192.0.2.1' },
      customValues: { [field.id]: 'BNC' },
    } })).statusCode).toBe(400);
    const input = {
      name: 'Testkabel', type: 'CABLE', categoryId: category.id, details: { cableLength: '4.500' },
      customValues: { [field.id]: 'XLR' }, purchasePrice: '21.50', currency: 'EUR',
    };
    const template = await send('POST', `${root}/templates`, { body: { name: 'Kabelvorlage', payload: input } });
    expect(template.statusCode).toBe(201);
    const created = await send('POST', base, { body: template.json().payload });
    expect(created.statusCode).toBe(201);
    const item = created.json();
    expect(item.inventoryNumber).toMatch(/^AUD-/);
    expect(item.details.cableLength).toBe('4.500');
    expect(item.customValues[field.id]).toBe('XLR');
    expect(item.purchasePrice).toBe('21.50');
    expect((await send('GET', `${privateBase}/${item.id}`)).statusCode).toBe(404);

    const child = await send('POST', `${root}/categories`, { body: { name: 'Unterkategorie', prefix: 'TEST', parentId: category.id } });
    expect(child.statusCode).toBe(201);
    const loop = await send('PATCH', `${root}/categories/${category.id}`, {
      version: category.version, body: { name: 'Audio', prefix: 'AUD', parentId: child.json().id },
    });
    expect(loop.statusCode).toBe(409);
    const changedPrefix = await send('PATCH', `${root}/categories/${category.id}`, {
      version: category.version, body: { name: 'Audio', prefix: 'SND' },
    });
    expect(changedPrefix.statusCode).toBe(200);
    const updated = await send('PATCH', `${base}/${item.id}`, { body: { name: 'Kabel geprüft' }, version: item.version });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().inventoryNumber).toBe(item.inventoryNumber);
    expect(updated.json().customValues[field.id]).toBe('XLR');
    expect((await send('PATCH', `${base}/${item.id}`, { body: { name: 'Veraltete Version' }, version: item.version })).statusCode).toBe(409);
    const copy = await send('POST', `${base}/${item.id}/duplicate`, { body: {} });
    expect(copy.statusCode).toBe(201);
    expect(copy.json().inventoryNumber).toMatch(/^SND-/);
    expect(copy.json().id).not.toBe(item.id);
    const parallel = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      send('POST', index % 2 ? base : privateBase, { body: { name: `Testgerät ${index}`, type: 'DEVICE' } })));
    expect(parallel.every(({ statusCode }) => statusCode === 201)).toBe(true);
    expect(new Set(parallel.map((response) => response.json().inventoryNumber)).size).toBe(parallel.length);
  }, 30_000);

  it('speichert 100 geprüfte Zeilen atomar und idempotent', async () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({ name: `Testobjekt ${index + 1}`, type: 'DEVICE' }));
    const preview = await send('POST', `${base}/bulk/preview`, { body: { rows } });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().rows).toHaveLength(100);
    const body = { rows, preview: preview.json().preview };
    const headers = { 'idempotency-key': randomUUID() };
    expect((await send('POST', `${base}/bulk`, { body: { ...body, rows: rows.slice(0, 99) }, headers })).statusCode).toBe(400);
    const committed = await send('POST', `${base}/bulk`, { body, headers });
    expect(committed.statusCode).toBe(201);
    expect(committed.json().items).toHaveLength(100);
    expect((await send('POST', `${base}/bulk`, { body, headers })).json()).toEqual(committed.json());
    const list = await send('GET', `${base}?q=Testobjekt&limit=5`);
    expect(list.json().items).toHaveLength(5);
    expect(list.json().next).toBeTruthy();
    const next = await send('GET', `${base}?q=Testobjekt&limit=5&after=${list.json().next}`);
    expect(next.json().items[0].id).not.toBe(list.json().items[0].id);
  }, 30_000);

  it('prüft private Dateizugriffe, MIME, Dateiablage und Papierkorb', async () => {
    const created = await send('POST', base, { body: { type: 'CASE', name: 'Testcase' } });
    const asset = created.json();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfXcAAAAASUVORK5CYII=', 'base64');
    const boundary = 'stage_test_boundary';
    const headers = { 'content-type': `multipart/form-data; boundary=${boundary}` };
    const payload = (bytes: Buffer, mime: string) => Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Testbild.png"\r\nContent-Type: ${mime}\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const files = `${base}/${asset.id}/files`;
    expect((await send('POST', `${files}?kind=PHOTO`, { body: payload(png, 'text/html'), headers })).statusCode).toBe(400);
    const file = await send('POST', `${files}?kind=PHOTO`, { body: payload(png, 'image/png'), headers });
    expect(file.statusCode).toBe(201);
    const downloadPath = `${files}/${file.json().id}`;
    expect((await send('GET', downloadPath)).rawPayload).toEqual(png);
    expect((await send('GET', downloadPath, { anonymous: true })).statusCode).toBe(401);
    expect((await send('GET', downloadPath.replace(base, privateBase))).statusCode).toBe(404);
    expect((await send('POST', `${files}?kind=PHOTO`, { body: payload(Buffer.alloc(2050), 'image/png'), headers })).statusCode).toBe(413);
    const trashed = await send('POST', `${base}/${asset.id}/trash`, { version: asset.version });
    expect(trashed.statusCode).toBe(200);
    expect((await send('GET', downloadPath)).statusCode).toBe(404);
    const restored = await send('POST', `${base}/${asset.id}/restore`, { version: trashed.json().version });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().inventoryNumber).toBe(asset.inventoryNumber);
    expect((await send('DELETE', downloadPath)).statusCode).toBe(204);
    expect((await send('GET', downloadPath)).statusCode).toBe(404);
  });

  it('bucht parallele Entnahmen transaktional und verhindert doppelten oder negativen Bestand', async () => {
    const item = await send('POST', base, { body: { type: 'CONSUMABLE', name: 'Testmaterial', quantity: '3.500', unit: 'm' } });
    expect(item.statusCode).toBe(201);
    const path = `${base}/${item.json().id}/stock`;
    const withdrawal = { delta: '-2', reason: 'Entnahme Test' };
    const keys = [randomUUID(), randomUUID()];
    const attempt = await Promise.all(keys.map((key) => send('POST', path, {
      body: withdrawal, headers: { 'idempotency-key': key },
    })));
    expect(attempt.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    const successful = attempt.findIndex(({ statusCode }) => statusCode === 200);
    const replay = await send('POST', path, { body: withdrawal, headers: { 'idempotency-key': keys[successful]! } });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().quantity).toBe('1.5');
    const returned = await send('POST', path, { body: { delta: '2', reason: 'Rückgabe Test' }, headers: { 'idempotency-key': randomUUID() } });
    expect(returned.json().quantity).toBe('3.5');
    expect((await send('GET', path)).json().map((entry: { delta: string }) => entry.delta)).toEqual(['2', '-2', '3.5']);
  });

  it('protokolliert Umlagerungen, verhindert Standort- und Setzyklen und erfasst Kabelprüfungen', async () => {
    const storage = await send('POST', `${root}/locations`, { body: { name: 'Testlager' } });
    expect(storage.statusCode).toBe(201);
    expect(storage.json().code).toMatch(/^LOC-/);
    const bin = await send('POST', `${root}/locations`, { body: { name: 'Fach A', parentId: storage.json().id } });
    expect(bin.statusCode).toBe(201);
    expect((await send('PATCH', `${root}/locations/${storage.json().id}`, {
      body: { name: 'Testlager', parentId: bin.json().id }, version: storage.json().version,
    })).statusCode).toBe(409);

    const cable = (await send('POST', base, { body: { name: 'Kabel Prüfmuster', type: 'CABLE' } })).json();
    const path = `${base}/${cable.id}`;
    const moved = await send('POST', `${path}/move`, {
      version: cable.version, headers: { 'idempotency-key': randomUUID() }, body: { locationId: bin.json().id, note: 'Eingelagert' },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().locationId).toBe(bin.json().id);
    const movements = (await send('GET', `${path}/movements`)).json();
    expect(movements).toHaveLength(1);
    expect(movements[0].to.name).toBe('Fach A');
    const tested = await send('POST', `${path}/cable-tests`, {
      body: { testedAt: '2025-01-03T10:00:00.000Z', result: 'PASSED' }, headers: { 'idempotency-key': randomUUID() },
    });
    expect(tested.statusCode).toBe(200);
    expect(tested.json().lastCableTest).toBe('2025-01-03T10:00:00.000Z');
    expect((await send('GET', `${path}/cable-tests`)).json()[0].result).toBe('PASSED');

    const first = (await send('POST', base, { body: { name: 'Set A', type: 'SET' } })).json();
    const second = (await send('POST', base, { body: { name: 'Set B', type: 'SET' } })).json();
    const firstPath = `${root}/sets/${first.id}/members`;
    expect((await send('PUT', firstPath, {
      version: first.version, body: { members: [{ assetId: second.id, quantity: '1' }, { assetId: cable.id, quantity: '1' }] },
    })).statusCode).toBe(200);
    expect((await send('GET', firstPath)).json()).toHaveLength(2);
    expect((await send('PUT', `${root}/sets/${second.id}/members`, {
      version: second.version, body: { members: [{ assetId: first.id, quantity: '1' }] },
    })).statusCode).toBe(409);
  });

  it('prüft Rackseiten, HE-Kollision, Summen, verschachtelte Cases und Scanabweichungen', async () => {
    const make = async (name: string, type: string, data: Record<string, string> = {}) => {
      const response = await send('POST', base, { body: { name, type, ...data } });
      expect(response.statusCode).toBe(201);
      return response.json();
    };
    const rack = await make('Prüfrack', 'RACK');
    const front = await make('Vordergerät', 'DEVICE', { weight: '1.5', powerW: '22' });
    const rear = await make('Rückgerät', 'DEVICE', { weight: '2.5' });
    const rackPath = `${root}/racks/${rack.id}/slots`;
    const slots = [{ assetId: front.id, face: 'FRONT', startU: 3, heightU: 2 }, { assetId: rear.id, face: 'REAR', startU: 3, heightU: 1 }];
    const accepted = await send('PUT', rackPath, { version: rack.version, body: { unitCount: 6, slots } });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().weight).toEqual({ subtotal: '4', unknown: 0 });
    expect(accepted.json().power).toEqual({ subtotal: '22', unknown: 1 });
    const version = accepted.json().version;
    expect((await send('PUT', rackPath, { version, body: { unitCount: 6, slots: [{ ...slots[0], face: 'BOTH' }, slots[1]] } })).statusCode).toBe(409);
    expect((await send('PUT', rackPath, { version, body: { unitCount: 3, slots } })).statusCode).toBe(400);
    expect((await send('GET', rackPath)).json().items).toHaveLength(2);

    const outside = await make('Transportcase', 'CASE');
    const inside = await make('Zubehörcase', 'CASE');
    const stock = await make('Schrauben', 'QUANTITY', { quantity: '20' });
    const location = (await send('POST', `${root}/locations`, { body: { name: 'Caseshelf' } })).json();
    const located = await send('POST', `${base}/${outside.id}/move`, {
      version: outside.version, headers: { 'idempotency-key': randomUUID() }, body: { locationId: location.id },
    });
    expect(located.statusCode).toBe(200);
    const put = (id: string, version: string, items: object[]) => send('PUT', `${root}/containers/${id}/contents`, { version, body: { items } });
    const nested = await put(outside.id, located.json().version, [{ assetId: inside.id, quantity: '1' }]);
    expect(nested.statusCode).toBe(200);
    const insideCurrent = (await send('GET', `${base}/${inside.id}`)).json();
    expect((await put(inside.id, insideCurrent.version, [{ assetId: outside.id, quantity: '1' }])).statusCode).toBe(409);
    expect((await put(inside.id, insideCurrent.version, [{ assetId: front.id, quantity: '1' }])).statusCode).toBe(409);
    expect((await put(inside.id, insideCurrent.version, [{ assetId: stock.id, quantity: '6' }])).statusCode).toBe(200);
    const placement = (await send('GET', `${base}/${stock.id}/placement`)).json();
    expect(placement.parent.id).toBe(inside.id);
    expect(placement.locationId).toBe(location.id);
    const check = (scans: { code: string; quantity: string }[]) => send('POST', `${root}/containers/${outside.id}/check`, { body: { scans } });
    const partial = await check([{ code: stock.inventoryNumber, quantity: '3' }, { code: 'UNBEKANNT', quantity: '1' }]);
    expect(partial.statusCode).toBe(200);
    expect(partial.json().rows.map(({ result }: { result: string }) => result)).toEqual(['MISSING', 'MISSING', 'UNEXPECTED']);
    expect((await check([{ code: inside.inventoryNumber, quantity: '1' }, { code: stock.inventoryNumber, quantity: '6' }])).json().complete).toBe(true);
  });

  it('sperrt Reservierungskonflikte, gibt Kapazität bei Teilrückgaben frei und prüft die Packliste', async () => {
    const make = async (name: string) => (await send('POST', base, { body: { name, type: 'QUANTITY', quantity: '5' } })).json();
    const asset = await make('Reserviertest');
    const alternative = await make('Reserviertest Alternative');
    const now = Date.now();
    const iso = (delta: number) => new Date(now + delta).toISOString();
    const span = { startAt: iso(-3600_000), endAt: iso(3600_000) };
    const retryKey = () => ({ 'idempotency-key': randomUUID() });
    const loan = await send('POST', `${root}/loans`, { headers: retryKey(), body: {
      ...span, name: 'Testausleihe', externalContact: 'Testkontakt A', items: [{ assetId: asset.id, quantity: '4' }],
    } });
    expect(loan.statusCode).toBe(201);
    const eventCreate = () => send('POST', `${root}/events`, { headers: retryKey(), body: {
      ...span, name: 'Testveranstaltung', venue: 'Testort', items: [{ assetId: asset.id, quantity: '2' }],
    } });
    const overlap = await eventCreate();
    expect(overlap.statusCode).toBe(409);
    expect(overlap.json().details.alternatives.some(({ id }: { id: string }) => id === alternative.id)).toBe(true);
    const loanPath = `${root}/loans/${loan.json().id}/returns`;
    const partial = await send('POST', loanPath, { headers: retryKey(), body: { assetId: asset.id, quantity: '2', conditionAfter: 'GOOD' } });
    expect(partial.statusCode).toBe(200);
    expect(partial.json().items[0].returned).toBe('2');
    expect(partial.json().status).toBe('ACTIVE');
    const event = await eventCreate();
    expect(event.statusCode).toBe(201);
    const packPath = `${root}/packing-lists/${event.json().id}/scan`;
    const pack = (action: string, quantity: string, headers = retryKey()) => send('POST', packPath, {
      headers, body: { code: asset.inventoryNumber, action, quantity },
    });
    const idempotent = retryKey();
    const packed = await pack('PACK', '2', idempotent);
    expect(packed.statusCode).toBe(200);
    expect((await pack('PACK', '2', idempotent)).json()).toEqual(packed.json());
    expect((await pack('PACK', '1')).statusCode).toBe(409);
    const completedPath = `${root}/events/${event.json().id}/complete`;
    expect((await send('POST', completedPath, { version: packed.json().version })).statusCode).toBe(409);
    const unpacked = await pack('RETURN', '2');
    expect(unpacked.statusCode).toBe(200);
    expect((await send('POST', completedPath, { version: unpacked.json().version })).json().status).toBe('COMPLETED');
    expect((await send('POST', loanPath, { headers: retryKey(), body: { assetId: asset.id, quantity: '3' } })).statusCode).toBe(409);
    expect((await send('POST', loanPath, { headers: retryKey(), body: { assetId: asset.id, quantity: '2' } })).json().status).toBe('COMPLETED');
    const calendar = await send('GET', `${root}/calendar?${new URLSearchParams(span)}`);
    expect(calendar.statusCode).toBe(200);
    expect(calendar.json().some((entry: { id: string }) => entry.id === event.json().id)).toBe(true);
  });

  it('friert Sollwerte für mehrere Bereiche ein und exportiert Scanabweichungen als CSV und PDF', async () => {
    const make = async (label: string) => (await send('POST', `${root}/locations`, { body: { name: label } })).json();
    const first = await make('Inventurbereich Nord');
    const second = await make('Inventurbereich Süd');
    const created = await send('POST', base, { body: { type: 'DEVICE', name: '=Testformel' } });
    expect(created.statusCode).toBe(201);
    const asset = created.json();
    const assetPath = `${base}/${asset.id}`;
    const key = () => ({ 'idempotency-key': randomUUID() });
    expect((await send('POST', `${assetPath}/move`, {
      headers: key(), version: asset.version, body: { locationId: first.id },
    })).statusCode).toBe(200);
    const count = await send('POST', `${root}/inventories`, {
      headers: key(), body: { name: 'Testinventur', locationIds: [first.id, second.id] },
    });
    expect(count.statusCode).toBe(201);
    const path = `${root}/inventories/${count.json().id}`;
    const before = (await send('GET', `${path}/items`)).json().items;
    expect(before).toHaveLength(1);
    expect(before[0].result).toBe('MISSING');
    const movement = await send('GET', assetPath);
    expect((await send('POST', `${assetPath}/move`, {
      headers: key(), version: movement.json().version, body: { locationId: second.id },
    })).statusCode).toBe(200);
    const scan = (code: string, headers = key()) => send('POST', `${path}/scan`, {
      headers, body: { code, quantity: '1', locationId: second.id, condition: 'USED' },
    });
    const operation = key();
    const scanned = await scan(asset.inventoryNumber, operation);
    expect(scanned.statusCode).toBe(200);
    expect(scanned.json().item.result).toBe('WRONG_LOCATION');
    expect((await scan(asset.inventoryNumber, operation)).json()).toEqual(scanned.json());
    expect((await scan(asset.inventoryNumber)).json().result).toBe('DUPLICATE');
    expect((await scan('UNBEKANNT-TEST')).json().result).toBe('UNKNOWN');
    const current = (await send('GET', path)).json();
    expect(current.discrepancies).toHaveLength(2);
    expect((await send('POST', `${path}/close`, { body: { confirm: false }, version: current.version })).statusCode).toBe(400);
    expect((await send('POST', `${path}/close`, { body: { confirm: true }, version: current.version })).statusCode).toBe(200);
    expect((await scan(asset.inventoryNumber)).statusCode).toBe(409);
    expect((await send('GET', assetPath)).json().lastInventoryAt).toBeTruthy();
    const csv = await send('GET', `${path}/report?format=csv`);
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('"\'=Testformel"');
    expect(csv.body).toContain('Falsch platziert');
    expect(csv.body).toContain('UNBEKANNT-TEST');
    const pdf = await send('GET', `${path}/report?format=pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('plant Wartungsintervalle, führt Reparaturhistorie und erzeugt Erinnerungen idempotent', async () => {
    const key = () => ({ 'idempotency-key': randomUUID() });
    const device = (await send('POST', base, { body: { type: 'DEVICE', name: 'Wartungs-Testgerät' } })).json();
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const task = await send('POST', `${root}/maintenance`, { headers: key(), body: {
      assetId: device.id, title: 'Funktionsprüfung', nextDue: day, intervalDays: 30,
    } });
    expect(task.statusCode).toBe(201);
    const loan = await send('POST', `${root}/loans`, { headers: key(), body: {
      name: 'Erinnerungs-Testausleihe', externalContact: 'Fiktiver Kontakt',
      startAt: new Date(+now - 3600_000).toISOString(), endAt: new Date(+now + 3600_000).toISOString(),
      items: [{ assetId: device.id, quantity: '1' }],
    } });
    expect(loan.statusCode).toBe(201);
    expect(await runReminders(db, now)).toBeGreaterThanOrEqual(2);
    expect(await runReminders(db, now)).toBe(0);
    const notifications = (await send('GET', '/notifications')).json();
    expect(notifications.items.some((entry: { type: string }) => entry.type === 'MAINTENANCE_DUE')).toBe(true);
    const loanReminder = notifications.items.find((entry: { type: string }) => entry.type === 'LOAN_DUE');
    expect(loanReminder?.message).toContain('Erinnerungs-Testausleihe');
    expect(loanReminder?.message).not.toContain('Fiktiver Kontakt');
    expect((await send('POST', `/notifications/${loanReminder.id}/read`)).statusCode).toBe(204);
    expect((await send('GET', '/notifications')).json().unread).toBe(notifications.unread - 1);

    const taskPath = `${root}/maintenance/${task.json().id}`;
    const result = await send('POST', `${taskPath}/records`, { headers: key(), version: task.json().version, body: {
      completedAt: now.toISOString(), successful: true, cost: '12.30', currency: 'EUR',
    } });
    expect(result.statusCode).toBe(200);
    expect(result.json().nextDue).toBe(new Date(+now + 30 * 86400_000).toISOString().slice(0, 10));
    expect((await send('GET', taskPath)).json().records[0].cost).toBe('12.30');

    const repairs = `${root}/repairs`;
    const defect = await send('POST', repairs, { headers: key(), body: { assetId: device.id, description: 'Testfehler am Gehäuse' } });
    expect(defect.statusCode).toBe(201);
    expect((await send('GET', `${base}/${device.id}`)).json().status).toBe('IN_REPAIR');
    const resolution = await send('POST', `${repairs}/${defect.json().id}/resolve`, {
      version: defect.json().version, body: { resolution: 'Gehäuse ersetzt', available: true, condition: 'GOOD' },
    });
    expect(resolution.statusCode).toBe(200);
    expect((await send('GET', `${base}/${device.id}`)).json().condition).toBe('GOOD');
  });

  it('löst interne Codes und mehrere Hersteller-Treffer bereichsbezogen auf', async () => {
    const make = async (label: string, path: string) => (await send('POST', path, { body: { name: label, type: 'DEVICE' } })).json();
    const first = await make('Code-Test A', base);
    const second = await make('Code-Test B', base);
    const isolated = await make('Code-Test privat', privateBase);
    const add = (path: string, id: string, value: string, kind: string) => send('POST', `${path}/${id}/barcodes`, {
      body: { value, kind, symbology: kind === 'PRODUCT' ? 'EAN_13' : 'QR_CODE' },
    });
    const product = '4006381333931';
    expect((await add(base, first.id, product, 'PRODUCT')).statusCode).toBe(201);
    expect((await add(base, second.id, product, 'PRODUCT')).statusCode).toBe(201);
    expect((await add(privateBase, isolated.id, product, 'PRODUCT')).statusCode).toBe(201);
    expect((await add(base, first.id, second.inventoryNumber, 'CUSTOM')).statusCode).toBe(409);
    expect((await add(base, first.id, 'stage-qr:test', 'CUSTOM')).statusCode).toBe(201);
    expect((await add(base, second.id, 'stage-qr:test', 'PRODUCT')).statusCode).toBe(409);
    const resolve = (code: string) => send('POST', `${root}/scan/resolve`, { body: { code } });
    expect((await resolve(product)).json().items.map(({ id }: { id: string }) => id)).toEqual([first.id, second.id]);
    expect((await resolve(first.inventoryNumber)).json().items[0].id).toBe(first.id);
    expect((await resolve(isolated.inventoryNumber)).json().items).toHaveLength(0);
    expect((await resolve('stage-qr:test')).json().items[0].id).toBe(first.id);
  });

  it('rendert Etiketten, widerruft öffentliche QR-Freigaben und vergibt Druck-Leases genau einmal', async () => {
    const asset = (await send('POST', base, { body: { name: 'Label-Prüfgerät', type: 'DEVICE', serialNumber: 'PRIVAT-TEST' } })).json();
    const layout = { width: 62, height: 29, elements: [
      { kind: 'TEXT', field: 'name', x: 3, y: 4, width: 56, height: 5, size: 9 },
      { kind: 'BARCODE', x: 3, y: 12, width: 56, height: 11 },
    ] };
    const label = await send('POST', `${root}/labels/templates`, { body: { name: 'Testetikett', layout } });
    expect(label.statusCode).toBe(201);
    for (const format of ['png', 'pdf']) {
      const render = await send('POST', `${root}/labels/render`, { body: { assetId: asset.id, templateId: label.json().id, format } });
      expect(render.statusCode).toBe(200);
      expect(render.rawPayload.subarray(1, 4).toString()).toBe(format === 'png' ? 'PNG' : 'PDF');
    }
    const share = `${base}/${asset.id}/public-link`;
    const enabled = await send('PUT', share, { body: { fields: ['name'] } });
    expect(enabled.statusCode).toBe(200);
    const token = new URL(enabled.json().url).pathname.split('/').at(-1);
    const publicPath = `/public/${token}`;
    const publicResponse = await send('GET', publicPath, { anonymous: true });
    expect(publicResponse.json()).toEqual({ fields: { name: 'Label-Prüfgerät' } });
    expect(publicResponse.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect((await send('DELETE', share)).statusCode).toBe(204);
    expect((await send('GET', publicPath, { anonymous: true })).statusCode).toBe(404);

    // Agent protocol fixture only. No driver or physical printer is used.
    const agent = await send('POST', `${root}/agents`, { body: { name: 'Test-Protokollclient' } });
    expect(agent.statusCode).toBe(201);
    const pairing = agent.json().pairing;
    const call = (path: string, authorization: string, payload: object) => app.inject({
      method: 'POST', url: `/api/v1/agents/${path}`, headers: { authorization }, payload,
    });
    const registered = await call('register', `StagePair ${pairing}`, { pairing });
    expect(registered.statusCode).toBe(200);
    expect((await call('register', `StagePair ${pairing}`, { pairing })).statusCode).toBe(401);
    const credential = `StageAgent ${registered.json().token}`;
    const queueName = 'Protokolltest QL-800';
    expect((await call('heartbeat', credential, { printers: [queueName] })).statusCode).toBe(200);
    const profile = await send('POST', `${root}/labels/profiles`, { body: { name: 'Testrolle', media: 'DK11209', twoColor: false } });
    expect(profile.statusCode).toBe(201);
    const printer = await send('POST', `${root}/printers`, { body: {
      name: 'Protokolltest', agentId: agent.json().id, profileId: profile.json().id, queueName, confirmMedia: true,
    } });
    expect(printer.statusCode).toBe(201);
    const jobs = `${root}/print/jobs`;
    const headers = { 'idempotency-key': randomUUID() };
    const request = { printerId: printer.json().id, templateId: label.json().id, assetIds: [asset.id], copies: 2 };
    const queued = await send('POST', jobs, { body: request, headers });
    expect(queued.statusCode).toBe(201);
    expect((await send('POST', jobs, { body: request, headers })).json().id).toBe(queued.json().id);
    const claimed = await Promise.all([call('claim', credential, {}), call('claim', credential, {})]);
    expect(claimed.map(({ statusCode }) => statusCode).sort()).toEqual([200, 204]);
    const work = claimed.find(({ statusCode }) => statusCode === 200)!.json();
    expect(work.queueName).toBe(queueName);
    expect(Buffer.from(work.payload, 'base64').at(-1)).toBe(26);
    await expirePrintJobs(db, new Date(Date.now() + 200_000));
    expect((await send('GET', jobs)).json()[0].status).toBe('UNKNOWN');
    expect((await call(`jobs/${work.id}/result`, credential, { claim: work.claim, status: 'SUBMITTED' })).statusCode).toBe(204);
    expect((await send('POST', `${jobs}/${work.id}/confirm`)).json().status).toBe('CONFIRMED');
    const retry = await send('POST', `${jobs}/${work.id}/retry`, { headers: { 'idempotency-key': randomUUID() } });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().priorJobId).toBe(work.id);
    expect((await send('POST', `${jobs}/${retry.json().id}/cancel`)).json().status).toBe('CANCELLED');
  }, 30_000);

  it('synchronisiert eine vorläufige UUID, verhindert Replay und liefert Konflikte sowie Tombstones', async () => {
    const rootSync = `${root}/sync`;
    const initial = await send('GET', `${rootSync}/pull`);
    expect(initial.statusCode).toBe(200);
    const epoch = initial.json().epoch;
    const cursor = initial.json().cursor;
    const id = randomUUID();
    const create = {
      operationId: randomUUID(), entityId: id, action: 'asset.create', payload: { name: 'Offline-Prüfobjekt', type: 'DEVICE' },
      dependencies: [], localTimestamp: '2002-01-01T10:00:00.000Z',
    };
    const push = (operations: object[]) => send('POST', `${rootSync}/push`, { body: { clientId: randomUUID(), operations } });
    const first = await push([create]);
    expect(first.statusCode).toBe(200);
    const applied = first.json().results[0];
    expect(applied.state).toBe('applied');
    expect(applied.result.id).toBe(id);
    expect(applied.result.inventoryNumber).toMatch(/^DEV-/);
    expect((await push([create])).json().results[0]).toEqual(applied);
    const update = {
      operationId: randomUUID(), entityId: id, action: 'asset.update', payload: { name: 'Offline aktualisiert' },
      dependencies: [create.operationId], baseVersion: applied.result.version, localTimestamp: '2002-01-01T10:00:01.000Z',
    };
    expect((await push([update])).json().results[0].state).toBe('applied');
    expect((await push([{ ...update, operationId: randomUUID() }])).json().results[0].state).toBe('conflict');
    const read = await send('GET', `${rootSync}/pull?epoch=${epoch}&cursor=${cursor}`);
    expect(read.json().changes.some(({ entityId }: { entityId: string }) => entityId === id)).toBe(true);
    const barcode = await send('POST', `${base}/${id}/barcodes`, { body: { value: 'OFFLINE-TEST', kind: 'CUSTOM', symbology: 'CODE_128' } });
    expect(barcode.statusCode).toBe(201);
    const scanUpdate = await send('GET', `${rootSync}/pull?epoch=${epoch}&cursor=${read.json().cursor}`);
    expect(scanUpdate.json().changes.find(({ entityId }: { entityId: string }) => entityId === id).asset.scanCodes).toContain('OFFLINE-TEST');
    const latest = (await send('GET', `${base}/${id}`)).json();
    expect((await send('POST', `${base}/${id}/trash`, { version: latest.version })).statusCode).toBe(200);
    const deleted = await send('GET', `${rootSync}/pull?epoch=${epoch}&cursor=${read.json().cursor}`);
    expect(deleted.json().changes.find(({ entityId }: { entityId: string }) => entityId === id).kind).toBe('delete');
    expect((await send('GET', `${rootSync}/pull?epoch=${randomUUID()}&cursor=1`)).json().reset).toBe(true);
  });

  it('autorisiert WebSockets nur für die zugelassene Herkunft und schließt widerrufene Sitzungen', async () => {
    const live = `/api/v1${root}/live`;
    const connection = new Socket();
    Object.defineProperty(connection, 'remoteAddress', { value: '192.0.2.19' });
    await expect(app.injectWS(live, { socket: connection, headers: { origin: 'https://fremd.example.test', cookie } })).rejects.toThrow('403');
    await expect(app.injectWS(live, { socket: connection, headers: { origin } })).rejects.toThrow('401');
    const auth = await send('POST', '/auth/login', { body: { username: 'test-inventar', password: 'Inventar-Testpasswort-913' }, anonymous: true });
    const session = auth.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
    const socket = await app.injectWS(live, { socket: connection, headers: { origin, cookie: session } });
    try {
      const [message] = await once(socket, 'message');
      expect(String(message)).toBe('{"type":"refresh"}');
      const closed = once(socket, 'close');
      expect((await send('POST', '/auth/logout', { headers: { cookie: session } })).statusCode).toBe(204);
      expect((await closed)[0]).toBe(4401);
    } finally { socket.terminate(); }
  }, 12_000);

  it.skipIf(process.env.STAGE_PERF !== '1')('misst paginiertes Inventar und globale Suche mit 10.000 Gegenständen', async () => {
    const scope = await send('POST', '/workspaces', { body: { name: 'Synthetische Leistungsprobe', kind: 'SHARED' } });
    expect(scope.statusCode).toBe(201);
    const id = scope.json().id as string;
    await db.$executeRaw`
      INSERT INTO assets (id, "workspaceId", "inventoryNumber", type, name, "updatedAt")
      SELECT gen_random_uuid(), ${id}::uuid, 'PERF-' || LPAD(series::text, 5, '0'), 'DEVICE',
        CASE WHEN series = 9007 THEN 'Spezialmessgerät' ELSE 'Synthetisches Gerät ' || series END, NOW()
      FROM generate_series(1, 10000) AS series
    `;
    expect(await db.asset.count({ where: { workspaceId: id } })).toBe(10000);
    await db.$executeRaw`ANALYZE assets`;
    const list = `/api/v1/workspaces/${id}/assets?limit=50`;
    const search = '/api/v1/search?q=Spezialmessger';
    const request = (url: string) => app.inject({ url, headers: { cookie, origin }, remoteAddress: '192.0.2.18' });
    const first = (await request(list)).json();
    expect(first.items).toHaveLength(50);
    const second = (await request(`${list}&after=${first.next}`)).json();
    expect(second.items).toHaveLength(50);
    expect(new Set([...first.items, ...second.items].map(({ id }: { id: string }) => id)).size).toBe(100);
    expect((await request(search)).json().assets).toHaveLength(1);
    const samples = { page: [] as number[], search: [] as number[] };
    for (let i = 0; i < 30; i++) {
      for (const [label, uri] of [['page', list], ['search', search]] as const) {
        const start = performance.now();
        const response = await request(uri);
        samples[label].push(performance.now() - start);
        expect(response.statusCode).toBe(200);
      }
    }
    for (const [label, durations] of Object.entries(samples)) {
      durations.sort((a, b) => a - b);
      console.log(`STAGE PERF ${label} median=${(durations[14] ?? 0).toFixed(2)} ms p95=${(durations[28] ?? 0).toFixed(2)} ms n=${durations.length}`);
    }
  }, 60_000);

  it('liefert signierte Release-Metadaten an angemeldete Konten und prüft Datendownloads', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'stage-release-test-'));
    const keys = generateKeyPairSync('ed25519');
    const publicKey = join(directory, 'release-public.pem');
    await writeFile(publicKey, keys.publicKey.export({ type: 'spki', format: 'pem' }));
    config.release = { directory, publicKey };
    const names = ['StageInventory-Setup.exe', 'StageInventory-Android.apk', 'StagePrintAgent-Setup.exe',
      'StageInventory-Server.zip', 'docker-compose.yml', 'SHA256SUMS.txt', 'CHANGELOG.md'];
    const artifacts = await Promise.all(names.map(async (name) => {
      const value = Buffer.from(`Testdatei ${name}`);
      await writeFile(join(directory, name), value);
      return { name, size: value.length, sha256: createHash('sha256').update(value).digest('hex') };
    }));
    const manifest = Buffer.from(JSON.stringify({ version: '0.1.1', versionCode: 2, publishedAt: new Date().toISOString(), artifacts }));
    await writeFile(join(directory, 'release.json'), JSON.stringify({ payload: manifest.toString('base64'),
      signature: sign(null, manifest, keys.privateKey).toString('base64'),
    }));
    expect((await send('GET', '/releases/latest', { anonymous: true })).statusCode).toBe(401);
    expect((await send('GET', '/releases/latest')).json().release.versionCode).toBe(2);
    const route = '/releases/files/CHANGELOG.md';
    const served = await send('GET', route);
    expect(served.body).toBe('Testdatei CHANGELOG.md');
    await writeFile(join(directory, 'CHANGELOG.md'), served.body.replace('T', 'X'));
    expect((await send('GET', route)).statusCode).toBe(503);
  });

  it('prüft CSV-Zeilen, exportiert Excel und schützt atomare Massenänderungen', async () => {
    const invalidCsv = { csv: 'Bezeichnung;Typ\nKorrekt;Gerät\nFalsch;unbekannt', delimiter: ';' };
    const previewPath = `${root}/import/preview`;
    const invalid = await send('POST', previewPath, { body: invalidCsv });
    expect(invalid.statusCode).toBe(200);
    expect(invalid.json().token).toBeNull();
    expect(invalid.json().rows[1].error).toBeTruthy();
    const input = { csv: '\uFEFFBezeichnung;Typ;Beschreibung\r\n"Änderungsgerät A";Gerät;"Text mit Umlaut und ;"\r\n"=Testformel CSV";Kabel;"Zweite Zeile"', delimiter: ';' };
    const preview = await send('POST', previewPath, { body: input });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().token).toBeTruthy();
    const commit = await send('POST', `${root}/import/commit`, { headers: { 'idempotency-key': randomUUID() }, body: {
      ...input, token: preview.json().token,
    } });
    expect(commit.statusCode).toBe(201);
    expect(commit.json().count).toBe(2);
    const assets = await Promise.all(commit.json().items.map(async ({ id }: { id: string }) => (await send('GET', `${base}/${id}`)).json()));
    const items = assets.map(({ id, version }) => ({ id, version }));
    const [first, second] = items;
    if (!first || !second) throw new Error('Zwei importierte Gegenstände erwartet.');
    const edit = (versions = items) => send('PATCH', `${base}/bulk/edit`, { headers: { 'idempotency-key': randomUUID() }, body: {
      items: versions, changes: { condition: 'GOOD' },
    } });
    expect((await edit([{ ...first, version: '50' }, second])).statusCode).toBe(409);
    expect((await send('GET', `${base}/${second.id}`)).json().condition).toBe('UNKNOWN');
    expect((await edit()).json()).toEqual({ count: 2 });
    const csv = await send('POST', `${root}/export`, { body: { format: 'csv', q: 'Testformel CSV' } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('"\'=Testformel CSV"');
    expect(csv.body).not.toContain('Änderungsgerät A');
    const excel = await send('POST', `${root}/export`, { body: { format: 'xlsx', q: 'Änderungsgerät A' } });
    expect(excel.statusCode).toBe(200);
    expect(excel.rawPayload.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 3, 4]));
    const search = await send('GET', '/search?q=' + encodeURIComponent('Änderungsgerät'));
    expect(search.statusCode).toBe(200);
    expect(search.json().assets).toHaveLength(1);
  });
});
