import { Type } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import { Prisma } from '@stage/database';
import type { Asset, Booking, BookingItem } from '@stage/database';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { ApiError, audit, conflict, invalid, missing, requireVersion, uuid, workspaceParams } from './http.js';
import type { Api, Db, Tx } from './http.js';
import { assetParams, conditionValues, inventoryMutation, isStockType, quantityValue, repeatable } from './inventory-model.js';

const dateTime = Type.String({ format: 'date-time' });
const shortText = (limit: number) => Type.Optional(Type.String({ maxLength: limit }));
const note = shortText(1000);
const period = { startAt: dateTime, endAt: dateTime };
const bookingInfo = Type.Object({
  ...period, name: Type.String({ minLength: 1, maxLength: 150, pattern: '\\S' }),
  borrowerId: Type.Optional(uuid), externalContact: shortText(200), venue: shortText(200), notes: note,
});
const line = Type.Object({ assetId: uuid, quantity: quantityValue });
const bookingInput = Type.Object({ ...bookingInfo.properties, items: Type.Array(line, { maxItems: 200 }) });
const returnInput = Type.Object({ assetId: uuid, quantity: quantityValue, conditionAfter: Type.Optional(conditionValues), note });

type BookingKind = 'LOAN' | 'EVENT';
type Interval = { startAt: Date; endAt: Date };
type Allocated = { quantity: Prisma.Decimal; returned: Prisma.Decimal; booking: { startAt: Date; endAt: Date; type: BookingKind } };
const latest = Date.parse('9999-12-31T23:59:59.999Z');

function asPeriod(input: { startAt: string; endAt: string }): Interval {
  const startAt = new Date(input.startAt);
  const endAt = new Date(input.endAt);
  if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime()) || startAt >= endAt) {
    throw invalid('Das Ende muss nach dem Beginn liegen.');
  }
  return { startAt, endAt };
}

function positive(value: string) {
  const quantity = new Prisma.Decimal(value);
  if (quantity.lessThanOrEqualTo(0)) throw invalid('Die Menge muss größer als null sein.');
  return quantity;
}

function peak(items: Allocated[], interval: Interval, now: Date) {
  const changes = new Map<number, Prisma.Decimal>();
  for (const { booking, quantity, returned } of items) {
    const start = Math.max(interval.startAt.getTime(), booking.startAt.getTime());
    const effectiveEnd = booking.type === 'LOAN' && booking.endAt <= now ? latest : booking.endAt.getTime();
    const end = Math.min(interval.endAt.getTime(), effectiveEnd);
    if (start >= end) continue;
    const reserved = booking.type === 'LOAN' ? quantity.minus(returned) : quantity;
    changes.set(start, (changes.get(start) ?? new Prisma.Decimal(0)).plus(reserved));
    changes.set(end, (changes.get(end) ?? new Prisma.Decimal(0)).minus(reserved));
  }
  let maximum = new Prisma.Decimal(0);
  let current = new Prisma.Decimal(0);
  for (const [, delta] of [...changes].sort(([first], [second]) => first - second)) {
    current = current.plus(delta);
    if (current.greaterThan(maximum)) maximum = current;
  }
  return maximum;
}

async function allocated(db: Tx, workspaceId: string, assetId: string, interval: Interval, now: Date, omit?: string) {
  return db.bookingItem.findMany({
    where: {
      workspaceId, assetId, ...(omit && { bookingId: { not: omit } }),
      booking: { status: 'ACTIVE', startAt: { lt: interval.endAt }, OR: [
        { endAt: { gt: interval.startAt } }, { type: 'LOAN', endAt: { lte: now } },
      ] },
    },
    select: { quantity: true, returned: true, booking: { select: { type: true, startAt: true, endAt: true } } },
  });
}

export async function assertStockCapacity(db: Tx, workspaceId: string, assetId: string, balance: Prisma.Decimal) {
  const now = new Date();
  const interval = { startAt: now, endAt: new Date(latest) };
  const existing = await allocated(db, workspaceId, assetId, interval, now);
  if (peak(existing, interval, now).greaterThan(balance)) throw conflict('Der Bestand ist bereits für Ausleihen oder Veranstaltungen reserviert.');
}

async function alternatives(db: Tx, asset: Asset, quantity: Prisma.Decimal, interval: Interval, now: Date) {
  const options = await db.asset.findMany({
    where: {
      workspaceId: asset.workspaceId, id: { not: asset.id }, type: asset.type, status: 'AVAILABLE',
      archivedAt: null, deletedAt: null, quantity: { gte: quantity },
    },
    take: 30, orderBy: { name: 'asc' },
  });
  const result: { id: string; name: string; inventoryNumber: string }[] = [];
  for (const option of options) {
    const items = await allocated(db, asset.workspaceId, option.id, interval, now);
    if (option.quantity.minus(peak(items, interval, now)).greaterThanOrEqualTo(quantity)) {
      result.push({ id: option.id, name: option.name, inventoryNumber: option.inventoryNumber });
      if (result.length === 5) break;
    }
  }
  return result;
}

async function validateAllocation(
  db: Tx, workspaceId: string, interval: Interval, input: { assetId: string; quantity: string }[], omit?: string,
) {
  const ids = input.map(({ assetId }) => assetId);
  if (new Set(ids).size !== ids.length) throw invalid('Jeder Gegenstand darf nur einmal in der Buchung stehen.');
  const found = await db.asset.findMany({ where: { workspaceId, id: { in: ids }, deletedAt: null, archivedAt: null } });
  if (found.length !== ids.length) throw invalid('Mindestens ein Gegenstand ist in diesem Bereich nicht verfügbar.');
  const now = new Date();
  const records = [];
  for (const row of input) {
    const asset = found.find(({ id }) => id === row.assetId);
    if (!asset) throw missing();
    const quantity = positive(row.quantity);
    if (!isStockType(asset.type) && !quantity.equals(1)) throw invalid('Einzelgegenstände können nur mit Menge 1 gebucht werden.');
    const previous = await allocated(db, workspaceId, asset.id, interval, now, omit);
    if (asset.status !== 'AVAILABLE' || asset.quantity.minus(peak(previous, interval, now)).lessThan(quantity)) {
      throw new ApiError(409, 'RESERVATION_CONFLICT', `„${asset.name}“ ist in diesem Zeitraum nicht in der angefragten Menge verfügbar.`,
        { assetId: asset.id, alternatives: await alternatives(db, asset, quantity, interval, now) });
    }
    records.push({ assetId: asset.id, quantity, conditionBefore: asset.condition });
  }
  return records;
}

async function bookingFields(db: Tx, type: BookingKind, workspaceId: string, input: {
  startAt: string; endAt: string; name: string; borrowerId?: string; externalContact?: string; venue?: string; notes?: string;
}) {
  const interval = asPeriod(input);
  const contact = input.externalContact?.trim() || null;
  const borrowerId = input.borrowerId ?? null;
  if (type === 'LOAN') {
    if (Boolean(contact) === Boolean(borrowerId)) throw invalid('Wähle genau einen internen oder externen Empfänger.');
    if (borrowerId && !await db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: borrowerId }, user: { disabledAt: null } },
    })) throw invalid('Der Empfänger ist in diesem Bereich nicht verfügbar.');
  }
  return {
    ...interval, name: input.name.trim(), borrowerId: type === 'LOAN' ? borrowerId : null,
    externalContact: type === 'LOAN' ? contact : null, venue: type === 'EVENT' ? input.venue?.trim() || null : null,
    notes: input.notes?.trim() || null,
  };
}

function bookingView(item: Booking) {
  const { id, type, status, name, borrowerId, externalContact, venue, notes, startAt, endAt, version } = item;
  return { id, type, status, name, borrowerId, externalContact, venue, notes, startAt: startAt.toISOString(), endAt: endAt.toISOString(),
    version: String(version), overdue: type === 'LOAN' && status === 'ACTIVE' && endAt < new Date() };
}

function lineView(item: BookingItem) {
  const { id, assetId, quantity, packed, returned, conditionBefore } = item;
  return { id, assetId, quantity: quantity.toString(), packed: packed.toString(), returned: returned.toString(), conditionBefore };
}

async function lookup(db: Tx, workspaceId: string, id: string, type: BookingKind) {
  const booking = await db.booking.findUnique({ where: { workspaceId_id: { workspaceId, id }, type } });
  if (!booking) throw missing();
  return booking;
}

async function detail(db: Tx, booking: Booking) {
  const items = await db.bookingItem.findMany({
    where: { workspaceId: booking.workspaceId, bookingId: booking.id }, orderBy: { asset: { name: 'asc' } },
    include: {
      asset: { select: { name: true, inventoryNumber: true, unit: true } },
      returns: { orderBy: { returnedAt: 'desc' } },
    },
  });
  return { ...bookingView(booking), items: items.map((item) => ({
    ...lineView(item), ...item.asset, returns: item.returns.map((entry) => ({
      id: entry.id, quantity: entry.quantity.toString(), conditionAfter: entry.conditionAfter,
      note: entry.note, returnedAt: entry.returnedAt.toISOString(),
    })),
  })) };
}

export function registerBookings(app: Api, db: Db, config: AppConfig) {
  const root = '/workspaces/:workspaceId';
  async function allowRead(request: FastifyRequest, workspaceId: string) {
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
  }

  for (const [type, segment] of [['LOAN', 'loans'], ['EVENT', 'events']] as const) {
    const base = `${root}/${segment}`;
    app.get(base, { schema: { params: workspaceParams, querystring: Type.Object({ after: Type.Optional(uuid) }) } }, async (request) => {
      const { workspaceId } = request.params;
      await allowRead(request, workspaceId);
      const rows = await db.booking.findMany({
        where: { workspaceId, type, ...(request.query.after && { id: { gt: request.query.after } }) },
        orderBy: { id: 'asc' }, take: 51,
      });
      const items = rows.slice(0, 50).map(bookingView);
      return { items, next: rows.length > 50 ? items.at(-1)?.id : null };
    });

    app.get(`${base}/:id`, { schema: { params: assetParams } }, async (request) => {
      const { workspaceId, id } = request.params;
      await allowRead(request, workspaceId);
      return detail(db, await lookup(db, workspaceId, id, type));
    });

    app.post(base, { schema: { params: workspaceParams, body: bookingInput } }, async (request, reply) => {
      const { workspaceId } = request.params;
      const booking = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
        repeatable(tx, request, workspaceId, actorId, { action: 'booking.created', type, body: request.body }, true, async () => {
          const fields = await bookingFields(tx, type, workspaceId, request.body);
          if (type === 'LOAN' && (!request.body.items.length || fields.endAt <= new Date())) {
            throw invalid('Eine Ausleihe benötigt Gegenstände und einen zukünftigen Rückgabetermin.');
          }
          const lines = await validateAllocation(tx, workspaceId, fields, request.body.items);
          const created = await tx.booking.create({ data: { workspaceId, type, ...fields } });
          if (lines.length) await tx.bookingItem.createMany({ data: lines.map((item) => ({ ...item, workspaceId, bookingId: created.id })) });
          await audit(tx, request, 'booking.created', { actorId, workspaceId, entityId: created.id, newJson: { type, assetIds: lines.map(({ assetId }) => assetId) } });
          return detail(tx, created);
        }));
      return reply.code(201).send(booking);
    });

    app.patch(`${base}/:id`, { schema: { params: assetParams, body: bookingInfo } }, (request) => {
      const { workspaceId, id } = request.params;
      const version = requireVersion(request);
      return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
        const previous = await lookup(tx, workspaceId, id, type);
        if (previous.status !== 'ACTIVE') throw conflict('Die Buchung ist abgeschlossen.');
        const fields = await bookingFields(tx, type, workspaceId, request.body);
        const items = await tx.bookingItem.findMany({ where: { workspaceId, bookingId: id } });
        const datesChanged = +fields.startAt !== +previous.startAt || +fields.endAt !== +previous.endAt;
        if (datesChanged) {
          if (type === 'LOAN' && (fields.endAt <= new Date() || +fields.startAt !== +previous.startAt && previous.startAt <= new Date())) {
            throw conflict('Eine laufende Ausleihe behält ihren Beginn und benötigt einen zukünftigen Rückgabetermin.');
          }
          await validateAllocation(tx, workspaceId, fields, items.flatMap((item) => {
            const quantity = type === 'LOAN' ? item.quantity.minus(item.returned) : item.quantity;
            return quantity.isPositive() && !quantity.isZero() ? [{ assetId: item.assetId, quantity: quantity.toString() }] : [];
          }), id);
        }
        const updated = await tx.booking.update({ where: { id, version }, data: { ...fields, version: { increment: 1 } } });
        await audit(tx, request, 'booking.updated', { actorId, workspaceId, entityId: id, newJson: { type } });
        return detail(tx, updated);
      });
    });

    app.delete(`${base}/:id`, { schema: { params: assetParams } }, async (request, reply) => {
      const { workspaceId, id } = request.params;
      const version = requireVersion(request);
      await inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
        const booking = await lookup(tx, workspaceId, id, type);
        if (booking.status !== 'ACTIVE') throw conflict('Die Buchung ist abgeschlossen.');
        if (type === 'LOAN' && booking.startAt <= new Date()) throw conflict('Erfasse für eine laufende Ausleihe die Rückgabe.');
        if (type === 'EVENT' && (await tx.bookingItem.findMany({ where: { workspaceId, bookingId: id } }))
          .some((item) => item.packed.greaterThan(item.returned))) {
          throw conflict('Packe die ausgegebenen Gegenstände zurück, bevor du die Veranstaltung stornierst.');
        }
        await tx.booking.update({ where: { id, version }, data: { status: 'CANCELLED', version: { increment: 1 } } });
        await audit(tx, request, 'booking.cancelled', { actorId, workspaceId, entityId: id, newJson: { type } });
      });
      return reply.code(204).send();
    });
  }

  app.post(`${root}/loans/:id/returns`, { schema: { params: assetParams, body: returnInput } }, (request) => {
    const { workspaceId, id } = request.params;
    const quantity = positive(request.body.quantity);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'loan.return', id, body: request.body }, true, async () => {
        const booking = await lookup(tx, workspaceId, id, 'LOAN');
        if (booking.status !== 'ACTIVE' || booking.startAt > new Date()) throw conflict('Diese Ausleihe kann noch nicht zurückgebucht werden.');
        const row = await tx.bookingItem.findUnique({
          where: { bookingId_assetId: { bookingId: id, assetId: request.body.assetId }, workspaceId },
        });
        if (!row) throw missing();
        const returned = row.returned.plus(quantity);
        if (returned.greaterThan(row.quantity)) throw conflict('Die Rückgabemenge ist größer als die offene Ausleihe.');
        const condition = request.body.conditionAfter ?? null;
        await tx.loanReturn.create({ data: {
          workspaceId, itemId: row.id, actorId, quantity, conditionAfter: condition, note: request.body.note?.trim() || null,
        } });
        await tx.bookingItem.update({ where: { id: row.id }, data: { returned } });
        if (condition) await tx.asset.updateMany({
          where: { workspaceId, id: row.assetId, type: { notIn: ['QUANTITY', 'CONSUMABLE'] } },
          data: { condition, version: { increment: 1 } },
        });
        const items = await tx.bookingItem.findMany({ where: { workspaceId, bookingId: id } });
        const complete = items.every((item) => item.quantity.equals(item.returned));
        const updated = await tx.booking.update({
          where: { id }, data: { version: { increment: 1 }, ...(complete && { status: 'COMPLETED' }) },
        });
        await audit(tx, request, 'loan.returned', { actorId, workspaceId, entityId: id, newJson: { assetId: row.assetId, quantity: quantity.toString() } });
        return detail(tx, updated);
      }));
  });

  app.put(`${root}/events/:id/reservations`, {
    schema: { params: assetParams, body: Type.Object({ items: Type.Array(line, { maxItems: 200 }) }) },
  }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const booking = await lookup(tx, workspaceId, id, 'EVENT');
      if (booking.status !== 'ACTIVE') throw conflict('Die Veranstaltung ist abgeschlossen.');
      const current = await tx.bookingItem.findMany({ where: { workspaceId, bookingId: id } });
      const lines = await validateAllocation(tx, workspaceId, booking, request.body.items, id);
      for (const row of current) {
        const next = lines.find(({ assetId }) => assetId === row.assetId);
        if (!row.packed.isZero() && (!next || next.quantity.lessThan(row.packed))) {
          throw conflict('Bereits gepackte Gegenstände müssen in der Packliste enthalten bleiben.');
        }
        if (!next) await tx.bookingItem.delete({ where: { id: row.id } });
      }
      for (const entry of lines) {
        const previous = current.find(({ assetId }) => assetId === entry.assetId);
        if (previous) await tx.bookingItem.update({ where: { id: previous.id }, data: { quantity: entry.quantity } });
        else await tx.bookingItem.create({ data: { workspaceId, bookingId: id, ...entry } });
      }
      const updated = await tx.booking.update({ where: { id, version }, data: { version: { increment: 1 } } });
      await audit(tx, request, 'event.reservations_changed', { actorId, workspaceId, entityId: id, newJson: { assetIds: lines.map(({ assetId }) => assetId) } });
      return detail(tx, updated);
    });
  });

  app.post(`${root}/packing-lists/:id/scan`, {
    schema: { params: assetParams, body: Type.Object({
      code: Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' }),
      quantity: quantityValue, action: Type.Union([Type.Literal('PACK'), Type.Literal('RETURN')]),
    }) },
  }, (request) => {
    const { workspaceId, id } = request.params;
    const { code, action } = request.body;
    const quantity = positive(request.body.quantity);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'packing.scan', id, body: request.body }, true, async () => {
        const event = await lookup(tx, workspaceId, id, 'EVENT');
        if (event.status !== 'ACTIVE') throw conflict('Die Packliste ist abgeschlossen.');
        const row = await tx.bookingItem.findFirst({
          where: { workspaceId, bookingId: id, asset: { inventoryNumber: code.trim().toUpperCase() } },
        });
        if (!row) throw missing();
        const packed = action === 'PACK' ? row.packed.plus(quantity) : row.packed;
        const returned = action === 'RETURN' ? row.returned.plus(quantity) : row.returned;
        if (packed.greaterThan(row.quantity) || returned.greaterThan(packed)) throw conflict('Die Menge passt nicht zum aktuellen Packstatus.');
        await tx.bookingItem.update({ where: { id: row.id }, data: { packed, returned } });
        const updated = await tx.booking.update({ where: { id }, data: { version: { increment: 1 } } });
        await audit(tx, request, 'packing.scanned', { actorId, workspaceId, entityId: id,
          newJson: { assetId: row.assetId, action, quantity: quantity.toString() } });
        return detail(tx, updated);
      }));
  });

  app.post(`${root}/events/:id/complete`, { schema: { params: assetParams } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const event = await lookup(tx, workspaceId, id, 'EVENT');
      if (event.status !== 'ACTIVE') throw conflict('Die Veranstaltung ist bereits abgeschlossen.');
      const entries = await tx.bookingItem.findMany({ where: { workspaceId, bookingId: id } });
      if (entries.some((entry) => !entry.packed.equals(entry.returned))) throw conflict('Die Packliste enthält noch ausgegebene Gegenstände.');
      const updated = await tx.booking.update({ where: { id, version }, data: { status: 'COMPLETED', version: { increment: 1 } } });
      await audit(tx, request, 'event.completed', { actorId, workspaceId, entityId: id });
      return detail(tx, updated);
    });
  });

  app.get(`${root}/calendar`, { schema: { params: workspaceParams, querystring: Type.Object(period) } }, async (request) => {
    const { workspaceId } = request.params;
    await allowRead(request, workspaceId);
    const interval = asPeriod(request.query);
    if (+interval.endAt - +interval.startAt > 100 * 86400_000) throw invalid('Der Kalenderabschnitt darf höchstens 100 Tage umfassen.');
    const rows = await db.booking.findMany({
      where: { workspaceId, status: { not: 'CANCELLED' }, startAt: { lt: interval.endAt }, endAt: { gt: interval.startAt } },
      orderBy: { startAt: 'asc' },
    });
    return rows.map(bookingView);
  });
}
