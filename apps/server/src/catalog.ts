import { Type } from '@sinclair/typebox';
import { identify, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { audit, conflict, invalid, missing, name, requireVersion, uuid, workspaceParams } from './http.js';
import type { Api, Db } from './http.js';
import { assetInput, assetParams, categoryFor, categoryView, fieldTypes, fieldView, inventoryMutation, validateInventory } from './inventory-model.js';

const optionalRef = Type.Optional(Type.Union([uuid, Type.Null()]));
const categoryBody = Type.Object({
  name, prefix: Type.String({ pattern: '^[A-Z][A-Z0-9]{1,7}$' }), parentId: optionalRef,
});
const fieldBody = Type.Object({
  name, type: fieldTypes, categoryId: optionalRef,
  options: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120, pattern: '\\S' }), { maxItems: 50 })),
});
const templateBody = Type.Object({ name, payload: assetInput });

export function registerCatalog(app: Api, db: Db, config: AppConfig) {
  const base = '/workspaces/:workspaceId';
  async function read(request: import('fastify').FastifyRequest, workspaceId: string) {
    await requireWorkspace(db, await identify(db, config, request), workspaceId, 'inventory.read');
  }
  app.get(`${base}/catalog`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await read(request, workspaceId);
    const [categories, fields, templates, members] = await Promise.all([
      db.category.findMany({ where: { workspaceId, archivedAt: null }, orderBy: { name: 'asc' } }),
      db.customField.findMany({ where: { workspaceId, active: true }, orderBy: { name: 'asc' } }),
      db.assetTemplate.findMany({ where: { workspaceId }, orderBy: { name: 'asc' } }),
      db.workspaceMember.findMany({
        where: { workspaceId, user: { disabledAt: null } }, orderBy: { user: { displayName: 'asc' } },
        select: { user: { select: { id: true, displayName: true } } },
      }),
    ]);
    return {
      categories: categories.map(categoryView), fields: fields.map(fieldView),
      templates: templates.map(({ id, name, payload, version }) => ({ id, name, payload, version: String(version) })),
      people: members.map(({ user }) => user),
    };
  });

  app.get(`${base}/categories`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await read(request, workspaceId);
    return (await db.category.findMany({ where: { workspaceId, archivedAt: null }, orderBy: { name: 'asc' } })).map(categoryView);
  });

  app.post(`${base}/categories`, { schema: { params: workspaceParams, body: categoryBody } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const category = await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const parent = await categoryFor(tx, workspaceId, request.body.parentId);
      const record = categoryView(await tx.category.create({ data: {
        workspaceId, name: request.body.name.trim(), prefix: request.body.prefix, parentId: parent?.id ?? null,
      } }));
      await audit(tx, request, 'category.created', { actorId, workspaceId, entityId: record.id, newJson: record });
      return record;
    });
    return reply.code(201).send(category);
  });

  app.patch(`${base}/categories/:id`, { schema: { params: assetParams, body: categoryBody } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const prior = await tx.category.findUnique({ where: { workspaceId_id: { workspaceId, id }, archivedAt: null } });
      if (!prior) throw missing();
      const parent = await categoryFor(tx, workspaceId, request.body.parentId);
      const parents = new Set([id]);
      let ancestor = parent;
      while (ancestor) {
        if (parents.has(ancestor.id)) throw conflict('Eine Kategorie kann sich nicht selbst enthalten.');
        parents.add(ancestor.id);
        ancestor = await categoryFor(tx, workspaceId, ancestor.parentId);
      }
      const updated = categoryView(await tx.category.update({
        where: { id, version }, data: {
          name: request.body.name.trim(), prefix: request.body.prefix, parentId: parent?.id ?? null, version: { increment: 1 },
        },
      }));
      await audit(tx, request, 'category.updated', { actorId, workspaceId, entityId: id, oldJson: categoryView(prior), newJson: updated });
      return updated;
    });
  });

  app.delete(`${base}/categories/:id`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const prior = await tx.category.findUnique({ where: { workspaceId_id: { workspaceId, id }, archivedAt: null } });
      if (!prior) throw missing();
      if (await tx.category.count({ where: { workspaceId, parentId: id, archivedAt: null } })
        || await tx.asset.count({ where: { workspaceId, categoryId: id, deletedAt: null } })
        || await tx.customField.count({ where: { workspaceId, categoryId: id, active: true } })) {
        throw conflict('Die Kategorie wird von Unterkategorien, Gegenständen oder eigenen Datenfeldern verwendet.');
      }
      await tx.category.update({ where: { id, version }, data: { archivedAt: new Date(), version: { increment: 1 } } });
      await audit(tx, request, 'category.archived', { actorId, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });

  app.get(`${base}/custom-fields`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await read(request, workspaceId);
    return (await db.customField.findMany({ where: { workspaceId, active: true }, orderBy: { name: 'asc' } })).map(fieldView);
  });

  function choiceOptions(type: string, values: string[] | undefined) {
    const options = [...new Set((values ?? []).map((value) => value.trim()))];
    if (type === 'CHOICE' && !options.length) throw invalid('Mindestens eine Auswahloption ist erforderlich.');
    if (type !== 'CHOICE' && options.length) throw invalid('Auswahloptionen erfordern den Typ Auswahl.');
    return options;
  }

  app.post(`${base}/custom-fields`, { schema: { params: workspaceParams, body: fieldBody } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const field = await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const input = request.body;
      const category = await categoryFor(tx, workspaceId, input.categoryId);
      const record = fieldView(await tx.customField.create({ data: {
        workspaceId, name: input.name.trim(), type: input.type, categoryId: category?.id ?? null,
        options: choiceOptions(input.type, input.options),
      } }));
      await audit(tx, request, 'custom_field.created', { actorId, workspaceId, entityId: record.id, newJson: record });
      return record;
    });
    return reply.code(201).send(field);
  });

  app.patch(`${base}/custom-fields/:id`, { schema: { params: assetParams, body: fieldBody } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const prior = await tx.customField.findFirst({ where: { workspaceId, id, active: true } });
      if (!prior) throw missing();
      const input = request.body;
      const category = await categoryFor(tx, workspaceId, input.categoryId, prior.categoryId);
      const options = choiceOptions(input.type, input.options);
      if (input.type !== prior.type || (category?.id ?? null) !== prior.categoryId || prior.options.some((option) => !options.includes(option))) {
        const used = await tx.$queryRaw<{ found: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM assets WHERE "workspaceId" = ${workspaceId}::uuid AND "customValues" ? ${id}) AS found
        `;
        if (used[0]?.found) throw conflict('Dieses Datenfeld enthält gespeicherte Werte. Name und zusätzliche Optionen können geändert werden.');
      }
      const updated = fieldView(await tx.customField.update({
        where: { id, version }, data: {
          name: input.name.trim(), type: input.type, categoryId: category?.id ?? null, options, version: { increment: 1 },
        },
      }));
      await audit(tx, request, 'custom_field.updated', { actorId, workspaceId, entityId: id, oldJson: fieldView(prior), newJson: updated });
      return updated;
    });
  });

  app.delete(`${base}/custom-fields/:id`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const prior = await tx.customField.findFirst({ where: { workspaceId, id, active: true } });
      if (!prior) throw missing();
      await tx.customField.update({ where: { id, version }, data: { active: false, version: { increment: 1 } } });
      await audit(tx, request, 'custom_field.archived', { actorId, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });

  app.get(`${base}/templates`, { schema: { params: workspaceParams } }, async (request) => {
    const { workspaceId } = request.params;
    await read(request, workspaceId);
    const records = await db.assetTemplate.findMany({ where: { workspaceId }, orderBy: { name: 'asc' } });
    return records.map(({ id, name, payload, version }) => ({ id, name, payload, version: String(version) }));
  });

  app.post(`${base}/templates`, { schema: { params: workspaceParams, body: templateBody } }, async (request, reply) => {
    const { workspaceId } = request.params;
    const template = await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const { name, payload } = request.body;
      await validateInventory(tx, workspaceId, payload);
      const record = await tx.assetTemplate.create({ data: { workspaceId, name: name.trim(), payload } });
      await audit(tx, request, 'asset_template.created', { actorId, workspaceId, entityId: record.id });
      return { ...record, version: String(record.version) };
    });
    return reply.code(201).send(template);
  });

  app.patch(`${base}/templates/:id`, { schema: { params: assetParams, body: templateBody } }, (request) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    return inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      const { name, payload } = request.body;
      await validateInventory(tx, workspaceId, payload);
      const record = await tx.assetTemplate.update({
        where: { id, workspaceId, version }, data: { name: name.trim(), payload, version: { increment: 1 } },
      });
      await audit(tx, request, 'asset_template.updated', { actorId, workspaceId, entityId: id });
      return { ...record, version: String(record.version) };
    });
  });

  app.delete(`${base}/templates/:id`, { schema: { params: assetParams } }, async (request, reply) => {
    const { workspaceId, id } = request.params;
    const version = requireVersion(request);
    await inventoryMutation(db, config, request, workspaceId, 'inventory.manage', async (tx, actorId) => {
      await tx.assetTemplate.delete({ where: { id, workspaceId, version } });
      await audit(tx, request, 'asset_template.deleted', { actorId, workspaceId, entityId: id });
    });
    return reply.code(204).send();
  });
}
