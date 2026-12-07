import { createHash } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import { brotherRaster, LabelError, rasterPage } from '@stage/barcode';
import type { PrintJob } from '@stage/database';
import { brotherMedia } from '@stage/shared';
import type { BrotherMedia } from '@stage/shared';
import { identify, requireRecentAuth, requireSession, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { newToken, tokenDigest } from './credentials.js';
import { audit, conflict, invalid, missing, name, requireVersion, tokenInput, unauthorized, uuid, workspaceParams } from './http.js';
import type { Api, Db } from './http.js';
import { assetParams, inventoryMutation, repeatable } from './inventory-model.js';
import { makeLabel } from './labels.js';

const mediaSchema = Type.Unsafe<BrotherMedia>({ type: 'string', enum: Object.keys(brotherMedia) });
const profileInput = Type.Object({ name, media: mediaSchema, twoColor: Type.Boolean() });
const queueName = Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' });
const printerInput = Type.Object({ name, queueName, agentId: uuid, profileId: uuid, confirmMedia: Type.Literal(true) });
const jobInput = Type.Object({
  printerId: uuid, templateId: Type.Optional(uuid),
  assetIds: Type.Array(uuid, { minItems: 1, maxItems: 30, uniqueItems: true }),
  copies: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
});

export async function expirePrintJobs(db: Db, now = new Date()) {
  await db.printJob.updateMany({ where: { status: 'CLAIMED', leaseUntil: { lte: now } },
    data: { status: 'UNKNOWN', resultMessage: 'Keine Rückmeldung vor Ablauf der Druck-Lease.' } });
}

function printView(job: Pick<PrintJob, 'id' | 'printerId' | 'status' | 'queueName' | 'snapshot' | 'resultMessage' | 'createdAt' | 'updatedAt' | 'priorJobId'>) {
  const { id, printerId, status, queueName, snapshot, resultMessage, createdAt, updatedAt, priorJobId } = job;
  return { id, printerId, status, queueName, snapshot, resultMessage, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString(), priorJobId };
}
const viewFields = { id: true, printerId: true, status: true, queueName: true, snapshot: true, resultMessage: true, createdAt: true, updatedAt: true, priorJobId: true } as const;

export function registerPrinting(app: Api, db: Db, config: AppConfig) {
  const root = '/workspaces/:workspaceId';
  const jobs = `${root}/print/jobs`;
  const digest = (token: string) => tokenDigest(token, config.sessionSecret);

  async function agentSession(request: FastifyRequest) {
    const value = /^StageAgent ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
    if (!value) throw unauthorized();
    const agent = await db.printAgent.findUnique({
      where: { tokenHash: digest(value), revokedAt: null, workspace: { archivedAt: null } },
    });
    if (!agent) throw unauthorized();
    return agent;
  }

  app.get(`${root}/labels/profiles`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'print.use');
    return (await db.labelProfile.findMany({ where: { workspaceId }, orderBy: { name: 'asc' } }))
      .map((profile) => ({ ...profile, version: String(profile.version) }));
  });
  app.post(`${root}/labels/profiles`, { schema: { params: workspaceParams, body: profileInput } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const input = request.body;
    if (input.twoColor && !brotherMedia[input.media].color) throw invalid('Schwarz-Rot-Druck ist für DK-22251 vorgesehen.');
    const saved = await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const row = await tx.labelProfile.create({ data: { workspaceId, ...input, name: input.name.trim() } });
      await audit(tx, request, 'label_profile.created', { actorId, workspaceId, entityId: row.id });
      return { ...row, version: String(row.version) };
    });
    return reply.code(201).send(saved);
  });
  app.patch(`${root}/labels/profiles/:id`, { schema: { params: assetParams, body: profileInput } }, (request) => {
    const { workspaceId, id } = request.params;
    const input = request.body;
    const version = requireVersion(request);
    if (input.twoColor && !brotherMedia[input.media].color) throw invalid('Schwarz-Rot-Druck ist für DK-22251 vorgesehen.');
    return inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const existing = await tx.labelProfile.findUnique({ where: { workspaceId_id: { workspaceId, id } } });
      if (!existing) throw missing();
      if ((existing.media !== input.media || existing.twoColor !== input.twoColor)
        && await tx.printer.count({ where: { workspaceId, profileId: id } })) {
        throw conflict('Lege für einen Rollenwechsel ein neues Profil an und bestätige es am Drucker.');
      }
      const updated = await tx.labelProfile.update({ where: { id, workspaceId, version }, data: { ...input, name: input.name.trim(), version: { increment: 1 } } });
      await audit(tx, request, 'label_profile.updated', { actorId, workspaceId, entityId: id });
      return { ...updated, version: String(updated.version) };
    });
  });
  app.delete(`${root}/labels/profiles/:id`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      await tx.labelProfile.delete({ where: { id, workspaceId, version } });
      await audit(tx, request, 'label_profile.deleted', { actorId, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });

  app.get(`${root}/agents`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await requireWorkspace(db, await requireSession(db, config, request), workspaceId, 'workspace.manage');
    return db.printAgent.findMany({
      where: { workspaceId, revokedAt: null }, orderBy: { name: 'asc' },
      select: { id: true, name: true, lastSeen: true, discovered: true, pairingExpiresAt: true },
    });
  });
  app.post(`${root}/agents`, { schema: { params: workspaceParams, body: Type.Object({ name }) } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    const pairing = newToken();
    const agent = await inventoryMutation(db, config, request, workspaceId, 'workspace.manage', async (tx, actorId) => {
      const saved = await tx.printAgent.create({ data: {
        workspaceId, name: request.body.name.trim(), pairingHash: digest(pairing), pairingExpiresAt: new Date(Date.now() + 10 * 60000),
      }, select: { id: true, name: true, pairingExpiresAt: true } });
      await audit(tx, request, 'agent.paired', { actorId, workspaceId, entityId: saved.id });
      return saved;
    });
    return reply.code(201).send({ ...agent, pairing });
  });
  app.delete(`${root}/agents/:id`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const actor = await requireSession(db, config, request);
    requireRecentAuth(actor);
    await inventoryMutation(db, config, request, workspaceId, 'workspace.manage', async (tx, actorId) => {
      const now = new Date();
      const revoked = await tx.printAgent.updateMany({
        where: { id, workspaceId, revokedAt: null }, data: { revokedAt: now, pairingHash: null, tokenHash: null },
      });
      if (!revoked.count) throw missing();
      await tx.printJob.updateMany({ where: { workspaceId, printer: { agentId: id }, status: 'QUEUED' },
        data: { status: 'CANCELLED', resultMessage: 'Print Agent widerrufen.' } });
      await audit(tx, request, 'agent.revoked', { actorId, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });

  app.get(`${root}/printers`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'print.use');
    const printers = await db.printer.findMany({ where: { workspaceId, disabledAt: null, agent: { revokedAt: null } },
      include: { agent: { select: { name: true, lastSeen: true } }, profile: true }, orderBy: { name: 'asc' } });
    return printers.map((printer) => ({ ...printer, version: String(printer.version), profile: { ...printer.profile, version: String(printer.profile.version) } }));
  });

  async function validatePrinter(tx: import('./http.js').Tx, workspaceId: string, input: { profileId: string; agentId: string; queueName: string }) {
    const profile = await tx.labelProfile.findUnique({ where: { workspaceId_id: { workspaceId, id: input.profileId } } });
    const agent = await tx.printAgent.findUnique({ where: { workspaceId_id: { workspaceId, id: input.agentId }, revokedAt: null } });
    if (!profile || !agent || !Array.isArray(agent.discovered) || !agent.discovered.includes(input.queueName)) {
      throw invalid('Wähle eine Druckerwarteschlange, die der gekoppelte Print Agent gemeldet hat.');
    }
  }

  app.post(`${root}/printers`, { schema: { params: workspaceParams, body: printerInput } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const { confirmMedia, ...input } = request.body;
    if (!confirmMedia) throw invalid('Der Rollenwechsel muss bestätigt werden.');
    const saved = await inventoryMutation(db, config, request, workspaceId, 'workspace.manage', async (tx, actorId) => {
      await validatePrinter(tx, workspaceId, input);
      const printer = await tx.printer.create({ data: { workspaceId, ...input, name: input.name.trim(), mediaConfirmedAt: new Date() } });
      await audit(tx, request, 'printer.created', { actorId, workspaceId, entityId: printer.id });
      return { ...printer, version: String(printer.version) };
    });
    return reply.code(201).send(saved);
  });

  app.patch(`${root}/printers/:id`, { schema: { params: assetParams, body: printerInput } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    const { confirmMedia, ...input } = request.body;
    if (!confirmMedia) throw invalid('Der Rollenwechsel muss bestätigt werden.');
    return inventoryMutation(db, config, request, workspaceId, 'workspace.manage', async (tx, actorId) => {
      await validatePrinter(tx, workspaceId, input);
      await tx.$queryRaw`SELECT id FROM printers WHERE id = ${id}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
      if (await tx.printJob.count({ where: { workspaceId, printerId: id, status: 'CLAIMED' } })) {
        throw conflict('Für den Drucker läuft bereits ein Auftrag.');
      }
      const printer = await tx.printer.update({ where: { id, workspaceId, version }, data: {
        ...input, name: input.name.trim(), mediaConfirmedAt: new Date(), version: { increment: 1 },
      } });
      await tx.printJob.updateMany({ where: { workspaceId, printerId: id, status: 'QUEUED' },
        data: { status: 'CANCELLED', resultMessage: 'Drucker- oder Rollenprofil geändert.' } });
      await audit(tx, request, 'printer.updated', { actorId, workspaceId, entityId: id });
      return { ...printer, version: String(printer.version) };
    });
  });

  app.get(jobs, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'print.use');
    return (await db.printJob.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 100, select: viewFields })).map(printView);
  });

  app.post(jobs, { schema: { params: workspaceParams, body: jobInput } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const input = request.body;
    const job = await inventoryMutation(db, config, request, workspaceId, 'print.use', (tx, actorId) =>
      repeatable(tx, request, workspaceId, actorId, { action: 'print.created', body: input }, true, async () => {
        const printer = await tx.printer.findUnique({
          where: { workspaceId_id: { workspaceId, id: input.printerId }, disabledAt: null, agent: { revokedAt: null, tokenHash: { not: null } } },
          include: { profile: true },
        });
        if (!printer) throw missing();
        const media = printer.profile.media as BrotherMedia;
        if (!(media in brotherMedia)) throw invalid('Dieses Rollenprofil ist unbekannt.');
        const pages = [];
        const snapshot = [];
        let bytes = 0;
        try {
          for (const assetId of input.assetIds) {
            const output = await makeLabel(tx, config, workspaceId, { assetId, ...(input.templateId && { templateId: input.templateId }) });
            if (output.asset.archivedAt) throw conflict('Archivierte Gegenstände können nicht neu gedruckt werden.');
            const page = await rasterPage(output.png, output.layout, media);
            const copies = input.copies ?? output.asset.labelCopies;
            bytes += copies * page.height * (printer.profile.twoColor ? 186 : 93);
            if (bytes > 20_000_000) throw invalid('Der Druckauftrag ist zu groß. Teile den Stapel in kleinere Aufträge.');
            pages.push(...Array.from({ length: copies }, () => page));
            snapshot.push({ id: assetId, name: output.asset.name, inventoryNumber: output.asset.inventoryNumber, copies, templateVersion: output.templateVersion });
          }
          const payload = brotherRaster(pages, media, printer.profile.twoColor);
          const created = await tx.printJob.create({
            data: {
              workspaceId, printerId: printer.id, requestedBy: actorId, payloadHash: createHash('sha256').update(payload).digest('hex'),
              payload: Uint8Array.from(payload), queueName: printer.queueName, printerVersion: printer.version,
              snapshot: { media, twoColor: printer.profile.twoColor, assets: snapshot },
            }, select: viewFields,
          });
          await audit(tx, request, 'print.queued', { actorId, workspaceId, entityId: created.id });
          return printView(created);
        } catch (issue) {
          if (issue instanceof LabelError) throw invalid(issue.message);
          throw issue;
        }
      }));
    return reply.code(201).send(job);
  });

  for (const action of ['cancel', 'confirm', 'retry'] as const) {
    app.post(`${jobs}/:id/${action}`, { schema: { params: assetParams } }, (request) => {
      const { workspaceId, id } = request.params;
      return inventoryMutation(db, config, request, workspaceId, 'print.use', (tx, actorId) =>
        repeatable(tx, request, workspaceId, actorId, { action: `print.${action}`, id }, action === 'retry', async () => {
          const record = await tx.printJob.findUnique({ where: { id, workspaceId }, include: { printer: { include: { agent: true } } } });
          if (!record) throw missing();
          if (action === 'retry') {
            if (!['UNKNOWN', 'FAILED', 'SUBMITTED', 'CONFIRMED'].includes(record.status)) throw conflict('Dieser Auftrag kann noch nicht erneut gedruckt werden.');
            if (record.printer.version !== record.printerVersion || record.printer.agent.revokedAt || record.printer.disabledAt) {
              throw conflict('Drucker oder Rolle wurden geändert. Erstelle einen neuen Druckauftrag.');
            }
            const saved = await tx.printJob.create({
              data: {
                workspaceId, printerId: record.printerId, queueName: record.queueName, printerVersion: record.printerVersion,
                requestedBy: actorId, payload: record.payload, payloadHash: record.payloadHash,
                snapshot: record.snapshot as object, priorJobId: record.id,
              }, select: viewFields,
            });
            await audit(tx, request, 'print.requeued', { actorId, workspaceId, entityId: saved.id, newJson: { priorJobId: id } });
            return printView(saved);
          }
          const allowed = action === 'cancel' ? ['QUEUED'] : ['SUBMITTED', 'UNKNOWN'];
          if (!allowed.includes(record.status)) throw conflict('Der Druckauftrag hat bereits einen anderen Status.');
          const changed = await tx.printJob.update({
            where: { id, status: record.status }, data: { status: action === 'cancel' ? 'CANCELLED' : 'CONFIRMED' }, select: viewFields,
          });
          await audit(tx, request, `print.${action}`, { actorId, workspaceId, entityId: id });
          return printView(changed);
        }));
    });
  }

  app.post('/agents/register', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { body: Type.Object({ pairing: tokenInput }) },
  }, async (request) => {
    const authorization = /^StagePair ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
    if (!authorization || authorization !== request.body.pairing) throw unauthorized();
    const pairingHash = digest(authorization);
    const token = newToken();
    return db.$transaction(async (tx) => {
      const record = await tx.printAgent.findUnique({
        where: { pairingHash, pairingExpiresAt: { gt: new Date() }, revokedAt: null, workspace: { archivedAt: null } },
      });
      if (!record) throw unauthorized();
      const updated = await tx.printAgent.updateMany({
        where: { id: record.id, pairingHash, revokedAt: null }, data: {
          tokenHash: digest(token), pairingHash: null, pairingExpiresAt: null, lastSeen: new Date(),
        },
      });
      if (!updated.count) throw unauthorized();
      await audit(tx, request, 'agent.registered', { workspaceId: record.workspaceId, entityId: record.id });
      return { id: record.id, token };
    });
  });

  app.post('/agents/heartbeat', { schema: { body: Type.Object({ printers: Type.Array(queueName, { maxItems: 200, uniqueItems: true }) }) } }, async (request) => {
    const agent = await agentSession(request);
    await db.printAgent.update({ where: { id: agent.id, revokedAt: null }, data: { lastSeen: new Date(), discovered: request.body.printers } });
    return { status: 'ok' };
  });

  app.post('/agents/claim', async (request, reply) => {
    const agent = await agentSession(request);
    const claim = newToken();
    const queues = Array.isArray(agent.discovered) ? agent.discovered.filter((value): value is string => typeof value === 'string') : [];
    if (!queues.length) return reply.code(204).send();
    const result = await db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT job.id FROM print_jobs job JOIN printers printer ON printer.id = job."printerId"
        JOIN print_agents agent ON agent.id = printer."agentId"
        WHERE job."workspaceId" = ${agent.workspaceId}::uuid AND printer."agentId" = ${agent.id}::uuid
          AND agent."revokedAt" IS NULL AND printer."disabledAt" IS NULL
          AND printer.version = job."printerVersion" AND job."queueName" = ANY(${queues}::text[]) AND job.status = 'QUEUED'
        ORDER BY job."createdAt", job.id FOR UPDATE OF job, printer SKIP LOCKED LIMIT 1
      `;
      if (!rows[0]) return null;
      const item = await tx.printJob.update({
        where: { id: rows[0].id }, data: { status: 'CLAIMED', leaseUntil: new Date(Date.now() + 180000), claimHash: digest(claim) },
      });
      await audit(tx, request, 'print.claimed', { workspaceId: agent.workspaceId, entityId: item.id });
      return { id: item.id, queueName: item.queueName, claim, payload: Buffer.from(item.payload).toString('base64'), sha256: item.payloadHash };
    });
    return result ?? reply.code(204).send();
  });

  app.post('/agents/jobs/:id/result', {
    schema: { params: Type.Object({ id: uuid }), body: Type.Object({
      claim: tokenInput, status: Type.Union([Type.Literal('SUBMITTED'), Type.Literal('FAILED'), Type.Literal('UNKNOWN')]),
      message: Type.Optional(Type.String({ maxLength: 200 })),
    }) },
  }, async (request, reply) => {
    const agent = await agentSession(request);
    const { id } = request.params;
    const { status, claim, message } = request.body;
    await db.$transaction(async (tx) => {
      const record = await tx.printJob.findUnique({ where: {
        id, workspaceId: agent.workspaceId, printer: { agentId: agent.id }, claimHash: digest(claim),
      }, select: { status: true } });
      if (!record) throw missing();
      if (record.status === status) return;
      if (!['CLAIMED', 'UNKNOWN'].includes(record.status)) throw conflict('Der Auftrag wurde bereits abgeschlossen.');
      await tx.printJob.update({ where: { id, status: record.status }, data: { status, resultMessage: message?.trim() || null } });
      await audit(tx, request, 'print.result', { workspaceId: agent.workspaceId, entityId: id, newJson: { status } });
    });
    return reply.code(204).send();
  });
}
