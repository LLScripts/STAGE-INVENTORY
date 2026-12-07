import { Type } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import type { MaintenanceTask, Repair } from '@stage/database';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { audit, conflict, invalid, missing, name, requireVersion, uuid, workspaceParams } from './http.js';
import type { Api, Db, Tx } from './http.js';
import { assetParams, conditionValues, findAsset, inventoryMutation, isoDate, repeatable } from './inventory-model.js';

const note = Type.Optional(Type.String({ maxLength: 1000 }));
const description = Type.String({ minLength: 1, maxLength: 1000, pattern: '\\S' });
const interval = Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 36500 }), Type.Null()]));
const taskFields = { title: name, nextDue: isoDate, intervalDays: interval, note };
const taskInput = Type.Object(taskFields);
const costFields = {
  cost: Type.Optional(Type.String({ pattern: '^[0-9]{1,12}(\\.[0-9]{1,2})?$' })),
  currency: Type.Optional(Type.String({ pattern: '^[A-Z]{3}$' })),
};
const filter = Type.Object({ assetId: Type.Optional(uuid), after: Type.Optional(uuid) });

const toDay = (value: string) => new Date(`${value}T00:00:00.000Z`);
const dateOnly = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

function expense({ cost, currency }: { cost?: string; currency?: string }) {
  if (currency && !Intl.supportedValuesOf('currency').includes(currency)) throw invalid('Die Währung ist ungültig.');
  return { cost: cost ?? null, currency: cost ? currency ?? 'EUR' : null };
}

function taskView(task: MaintenanceTask) {
  const { id, assetId, title, nextDue, intervalDays, lastCompletedAt, note, archivedAt, version } = task;
  return { id, assetId, title, nextDue: dateOnly(nextDue), intervalDays, lastCompletedAt: lastCompletedAt?.toISOString() ?? null,
    note, archivedAt: archivedAt?.toISOString() ?? null, version: String(version) };
}

function repairView(repair: Repair) {
  const { id, assetId, description, resolution, cost, currency, createdAt, resolvedAt, version } = repair;
  return { id, assetId, description, resolution, cost: cost?.toFixed(2) ?? null, currency,
    createdAt: createdAt.toISOString(), resolvedAt: resolvedAt?.toISOString() ?? null, version: String(version) };
}

async function taskFor(db: Tx, workspaceId: string, id: string) {
  const task = await db.maintenanceTask.findUnique({ where: { workspaceId_id: { workspaceId, id }, archivedAt: null } });
  if (!task) throw missing();
  return task;
}

async function repairFor(db: Tx, workspaceId: string, id: string) {
  const repair = await db.repair.findFirst({ where: { workspaceId, id } });
  if (!repair) throw missing();
  return repair;
}

export function registerMaintenance(app: Api, db: Db, config: AppConfig) {
  const root = '/workspaces/:workspaceId';
  async function allowRead(request: FastifyRequest, workspaceId: string) {
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
  }

  app.get(`${root}/maintenance`, { schema: { params: workspaceParams, querystring: filter } }, async (request) => {
    const { workspaceId } = request.params;
    const { after, assetId } = request.query;
    await allowRead(request, workspaceId);
    const rows = await db.maintenanceTask.findMany({
      where: { workspaceId, archivedAt: null, ...(assetId && { assetId }), ...(after && { id: { gt: after } }) },
      take: 51, orderBy: { id: 'asc' }, include: { asset: { select: { name: true, inventoryNumber: true } } },
    });
    const items = rows.slice(0, 50).map((task) => ({ ...taskView(task), asset: task.asset }));
    return { items, next: rows.length > 50 ? items.at(-1)?.id : null };
  });

  app.get(`${root}/maintenance/:id`, { schema: { params: assetParams } }, async (request) => {
    const { workspaceId, id } = request.params;
    await allowRead(request, workspaceId);
    const task = await taskFor(db, workspaceId, id);
    const records = await db.maintenanceRecord.findMany({
      where: { workspaceId, taskId: id }, orderBy: { completedAt: 'desc' }, take: 100,
      select: { id: true, completedAt: true, successful: true, note: true, cost: true, currency: true },
    });
    return { ...taskView(task), records: records.map((record) => ({ ...record, cost: record.cost?.toFixed(2) ?? null })) };
  });

  app.post(`${root}/maintenance`, {
    schema: { params: workspaceParams, body: Type.Object({ assetId: uuid, ...taskFields }) },
  }, async (request, reply) => {
    const { workspaceId } = request.params;
    const input = request.body;
    const task = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'maintenance.created', body: input }, true, async () => {
        const asset = await findAsset(tx, workspaceId, input.assetId);
        if (asset.archivedAt) throw conflict('Der Gegenstand befindet sich im Archiv.');
        const created = await tx.maintenanceTask.create({ data: {
          workspaceId, assetId: asset.id, title: input.title.trim(), nextDue: toDay(input.nextDue), intervalDays: input.intervalDays ?? null,
          note: input.note?.trim() || null,
        } });
        await audit(tx, request, 'maintenance.created', { actorId, workspaceId, entityId: asset.id, newJson: { taskId: created.id } });
        return taskView(created);
      }));
    return reply.code(201).send(task);
  });

  app.patch(`${root}/maintenance/:id`, { schema: { params: assetParams, body: taskInput } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    const input = request.body;
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const current = await taskFor(tx, workspaceId, id);
      const updated = await tx.maintenanceTask.update({ where: { id, version }, data: {
        title: input.title.trim(), nextDue: toDay(input.nextDue), intervalDays: input.intervalDays ?? null,
        note: input.note?.trim() || null, version: { increment: 1 },
      } });
      await audit(tx, request, 'maintenance.updated', { actorId, workspaceId, entityId: current.assetId, newJson: { taskId: id } });
      return taskView(updated);
    });
  });

  app.delete(`${root}/maintenance/:id`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const current = await taskFor(tx, workspaceId, id);
      await tx.maintenanceTask.update({ where: { id, version }, data: { archivedAt: new Date(), version: { increment: 1 } } });
      await audit(tx, request, 'maintenance.archived', { actorId, workspaceId, entityId: current.assetId, newJson: { taskId: id } });
    });
    return reply.code(204).send();
  });

  app.post(`${root}/maintenance/:id/records`, { schema: { params: assetParams, body: Type.Object({
    completedAt: Type.String({ format: 'date-time' }), successful: Type.Boolean(), note, ...costFields,
  }) } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    const input = request.body;
    const completedAt = new Date(input.completedAt);
    if (+completedAt > Date.now() + 300_000) throw invalid('Der Wartungszeitpunkt liegt in der Zukunft.');
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'maintenance.recorded', id, body: input }, true, async () => {
        const task = await taskFor(tx, workspaceId, id);
        if (!task.nextDue) throw conflict('Der Wartungsauftrag ist abgeschlossen.');
        if (task.lastCompletedAt && completedAt < task.lastCompletedAt) throw invalid('Das Ergebnis liegt vor dem letzten Wartungstermin.');
        const record = await tx.maintenanceRecord.create({ data: {
          workspaceId, taskId: id, actorId, completedAt, successful: input.successful, note: input.note?.trim() || null, ...expense(input),
        } });
        const nextDue = input.successful
          ? task.intervalDays === null ? null : toDay(new Date(+completedAt + task.intervalDays * 86400_000).toISOString().slice(0, 10))
          : task.nextDue;
        const updated = await tx.maintenanceTask.update({ where: { id, version }, data: {
          nextDue, ...(input.successful && { lastCompletedAt: completedAt }), version: { increment: 1 },
        } });
        await audit(tx, request, 'maintenance.recorded', {
          actorId, workspaceId, entityId: task.assetId, newJson: { taskId: id, recordId: record.id, successful: input.successful },
        });
        return taskView(updated);
      }));
  });

  app.get(`${root}/repairs`, { schema: { params: workspaceParams, querystring: filter } }, async (request) => {
    const { workspaceId } = request.params;
    const { assetId, after } = request.query;
    await allowRead(request, workspaceId);
    const rows = await db.repair.findMany({
      where: { workspaceId, ...(assetId && { assetId }), ...(after && { id: { gt: after } }) },
      take: 51, orderBy: { id: 'asc' }, include: { asset: { select: { name: true, inventoryNumber: true } } },
    });
    const items = rows.slice(0, 50).map((repair) => ({ ...repairView(repair), asset: repair.asset }));
    return { items, next: rows.length > 50 ? items.at(-1)?.id : null };
  });

  app.post(`${root}/repairs`, { schema: { params: workspaceParams, body: Type.Object({ assetId: uuid, description }) } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const { assetId, description } = request.body;
    const repair = await inventoryMutation(db, config, request, workspaceId, 'inventory.write', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'repair.opened', body: request.body }, true, async () => {
        const asset = await findAsset(tx, workspaceId, assetId);
        if (asset.archivedAt) throw conflict('Der Gegenstand befindet sich im Archiv.');
        const reported = await tx.repair.create({ data: { workspaceId, assetId, actorId, description: description.trim() } });
        await tx.asset.update({ where: { id: assetId }, data: { condition: 'BROKEN', status: 'IN_REPAIR', version: { increment: 1 } } });
        await audit(tx, request, 'repair.opened', { actorId, workspaceId, entityId: assetId, newJson: { repairId: reported.id } });
        return repairView(reported);
      }));
    return reply.code(201).send(repair);
  });

  app.patch(`${root}/repairs/:id`, { schema: { params: assetParams, body: Type.Object({ description }) } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const current = await repairFor(tx, workspaceId, id);
      if (current.resolvedAt) throw conflict('Ein abgeschlossener Reparatureintrag bleibt Teil der Historie.');
      const updated = await tx.repair.update({ where: { id, version }, data: { description: request.body.description.trim(), version: { increment: 1 } } });
      await audit(tx, request, 'repair.updated', { actorId, workspaceId, entityId: current.assetId, newJson: { repairId: id } });
      return repairView(updated);
    });
  });

  app.post(`${root}/repairs/:id/resolve`, { schema: { params: assetParams, body: Type.Object({
    resolution: description, condition: Type.Optional(conditionValues), available: Type.Optional(Type.Boolean()), ...costFields,
  }) } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.write', async (tx, actorId) => {
      const current = await repairFor(tx, workspaceId, id);
      if (current.resolvedAt) throw conflict('Dieser Defekt wurde bereits abgeschlossen.');
      const input = request.body;
      const updated = await tx.repair.update({ where: { id, version }, data: {
        resolution: input.resolution.trim(), resolvedAt: new Date(), version: { increment: 1 }, ...expense(input),
      } });
      if (input.available || input.condition) {
        const remaining = await tx.repair.count({ where: { workspaceId, assetId: current.assetId, resolvedAt: null } });
        if (remaining) throw conflict('Es gibt noch offene Defekte zu diesem Gegenstand.');
        if (input.available && (!input.condition || ['BROKEN', 'UNKNOWN'].includes(input.condition))) {
          throw invalid('Wähle für eine Freigabe den geprüften Zustand nach der Reparatur.');
        }
        await tx.asset.update({ where: { id: current.assetId }, data: {
          ...(input.condition && { condition: input.condition }), ...(input.available && { status: 'AVAILABLE' }),
          version: { increment: 1 },
        } });
      }
      await audit(tx, request, 'repair.resolved', { actorId, workspaceId, entityId: current.assetId, newJson: { repairId: id } });
      return repairView(updated);
    });
  });
}
