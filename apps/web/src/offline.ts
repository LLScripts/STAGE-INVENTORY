import type { Asset, AssetInput } from '@stage/shared';
import { api, RequestError } from './api';
import type { Account } from './api';

const name = 'stage-inventory';
let opening: Promise<IDBDatabase> | undefined;
let owner: string | undefined;
const locks = new Map<string, Promise<unknown>>();

type SyncAction = 'asset.create' | 'asset.update' | 'asset.move' | 'asset.stock' | 'asset.file' | 'inventory.scan' | 'packing.scan' | 'repair.open';
export interface OutboxOperation {
  operationId: string; entityId: string; action: SyncAction; baseVersion?: string;
  payload: Record<string, unknown>; dependencies: string[]; localTimestamp: string;
  state: 'pending' | 'conflict' | 'rejected'; message?: string; before?: Asset; optimistic?: Asset;
  attachment?: { file: File; kind: string; hash: string };
}
interface SyncPull {
  epoch: string; reset: boolean; cursor: string; more: boolean;
  changes: { entityId: string; kind: 'upsert' | 'delete'; asset: Asset | null }[];
}
interface Outcome { operationId: string; state: 'applied' | 'pending' | 'conflict' | 'rejected'; result?: Asset; message?: string }
interface CacheValue<T> { value: T; at: string }

function nativeStore() {
  return window.Capacitor?.getPlatform() === 'android' ? window.Capacitor.Plugins.StageStore : undefined;
}

async function encode(value: unknown) {
  const pending = value as OutboxOperation | undefined;
  if (!pending?.attachment?.file || !(pending.attachment.file instanceof File)) return JSON.stringify(value);
  const file = pending.attachment.file;
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return JSON.stringify({ ...pending, attachment: {
    ...pending.attachment, file: { stageFile: true, name: file.name, type: file.type, lastModified: file.lastModified, data },
  } });
}

function decode<T>(value: string): T {
  return JSON.parse(value, (key, entry: unknown) => {
    if (key !== 'file' || typeof entry !== 'object' || !entry || !('stageFile' in entry) || entry.stageFile !== true) return entry;
    if (!('data' in entry) || typeof entry.data !== 'string' || !('name' in entry) || typeof entry.name !== 'string'
      || !('type' in entry) || typeof entry.type !== 'string' || !('lastModified' in entry) || typeof entry.lastModified !== 'number') {
      throw new Error('Das lokale Dateiformat ist ungültig.');
    }
    const bytes = Uint8Array.from(atob(entry.data), (character) => character.charCodeAt(0));
    return new File([bytes], entry.name, { type: entry.type, lastModified: entry.lastModified });
  }) as T;
}

function database() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('data'); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  return opening;
}

async function retrieve<T>(key: string) {
  const store = nativeStore();
  if (store) {
    const { value } = await store.get({ key });
    return value === null ? undefined : decode<T>(value);
  }
  const db = await database();
  return new Promise<T | undefined>((resolve, reject) => {
    const request = db.transaction('data').objectStore('data').get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

async function list<T>(prefix: string) {
  const store = nativeStore();
  if (store) return (await store.list({ prefix })).values.map(decode<T>);
  const db = await database();
  return new Promise<T[]>((resolve, reject) => {
    const request = db.transaction('data').objectStore('data').getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () => reject(request.error);
  });
}

async function update(sets: [string, unknown][] = [], deletions: string[] = [], prefixes: string[] = []) {
  const store = nativeStore();
  if (store) {
    await store.update({ sets: await Promise.all(sets.map(async ([key, value]): Promise<[string, string]> => [key, await encode(value)])), deletions, prefixes });
    return;
  }
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('data', 'readwrite');
    const data = transaction.objectStore('data');
    for (const prefix of prefixes) data.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
    for (const key of deletions) data.delete(key);
    for (const [key, value] of sets) data.put(value, key);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

export const hasOfflineStorage = () => Boolean(nativeStore()) || typeof indexedDB !== 'undefined';
export const offlineMissing = () => new RequestError(503, 'OFFLINE_CACHE_MISSING', 'Für diese Ansicht sind noch keine lokalen Daten verfügbar.', null, null);
const workspaceKey = (userId: string, area: string) => `user/${userId}/area/${area}/`;
const userKey = (userId: string) => `user/${userId}/`;
export const announceSync = (workspaceId: string) => window.dispatchEvent(new CustomEvent<string>('stage-sync', { detail: workspaceId }));

async function locked<T>(key: string, run: () => Promise<T>): Promise<T> {
  if (navigator.locks) return await navigator.locks.request(`stage-${key}`, run);
  const former = locks.get(key);
  const current = (former?.catch(() => undefined) ?? Promise.resolve()).then(run);
  locks.set(key, current);
  try {
    return await current;
  } finally {
    if (locks.get(key) === current) locks.delete(key);
  }
}

export async function activateOffline(account: Account) {
  if (!hasOfflineStorage()) return;
  const previous = await retrieve<Account>('profile');
  owner = account.id;
  const before = previous?.id === account.id ? previous.workspaces : [];
  const allowed = account.workspaces.filter((workspace) => workspace.permissions.includes('inventory.read'));
  const prune = before.filter((workspace) => !allowed.some(({ id }) => id === workspace.id));
  for (const workspace of prune) await removeWorkspaceCache(account.id, workspace.id);
  await update([['profile', account]]);
}

export async function offlineAccount() {
  if (!hasOfflineStorage() || await retrieve<boolean>('logout-pending')) return undefined;
  const profile = await retrieve<Account>('profile');
  owner = profile?.id;
  return profile;
}

export async function logoutPending() {
  return hasOfflineStorage() && Boolean(await retrieve<boolean>('logout-pending'));
}

export async function clearOffline(userId: string, pending = false) {
  if (!hasOfflineStorage()) return;
  owner = undefined;
  await update(pending ? [['logout-pending', true]] : [], ['profile', 'logout-pending'], [userKey(userId)]);
}

export async function clearLogoutPending() {
  if (hasOfflineStorage()) await update([], ['logout-pending']);
}

export async function suspendOffline() {
  owner = undefined;
  if (hasOfflineStorage()) await update([], ['profile']);
}

async function removeWorkspaceCache(userId: string, workspaceId: string) {
  const key = workspaceKey(userId, workspaceId);
  const pending = await list<OutboxOperation>(`${key}op/`);
  await update(pending.map((item) => [`${key}op/${item.operationId}`, {
    ...item, state: 'rejected', message: 'Der Zugriff auf den Bereich wurde entzogen.',
  }]), [`${key}cursor`], [`${key}asset/`, `${key}get/`]);
}

export async function cachedRead<T>(workspaceId: string, path: string, signal?: AbortSignal) {
  const user = owner;
  const key = user ? `${workspaceKey(user, workspaceId)}get/${path}` : null;
  try {
    const value = await api<T>(path, signal ? { signal } : {});
    if (key && user === owner) await update([[key, { value, at: new Date().toISOString() } satisfies CacheValue<T>]]).catch(() => undefined);
    return value;
  } catch (issue) {
    if (!(issue instanceof TypeError) || !key || signal?.aborted || user !== owner) throw issue;
    const cached = await retrieve<CacheValue<T>>(key);
    if (!cached) throw offlineMissing();
    return cached.value;
  }
}

export async function workspaceAssets(workspaceId: string) {
  if (!owner || !hasOfflineStorage()) return [];
  const key = workspaceKey(owner, workspaceId);
  const [assets, operations] = await Promise.all([list<Asset>(`${key}asset/`), list<OutboxOperation>(`${key}op/`)]);
  const all = new Map(assets.map((asset) => [asset.id, asset]));
  for (const op of operations.sort((a, b) => a.localTimestamp.localeCompare(b.localTimestamp))) {
    if (op.optimistic && op.state !== 'rejected') all.set(op.entityId, op.optimistic);
  }
  return [...all.values()];
}

export async function outbox(userId: string, workspaceId?: string) {
  if (!hasOfflineStorage()) return [];
  if (workspaceId) return list<OutboxOperation>(`${workspaceKey(userId, workspaceId)}op/`);
  const account = await retrieve<Account>('profile');
  const current = account?.id === userId ? account.workspaces : [];
  return (await Promise.all(current.map(({ id }) => list<OutboxOperation>(`${workspaceKey(userId, id)}op/`)))).flat();
}

export function getSyncState(userId: string, workspaceId: string) {
  return retrieve<{ epoch: string; cursor: string; last: string }>(`${workspaceKey(userId, workspaceId)}cursor`);
}

export async function enqueueAsset(workspaceId: string, input: AssetInput, operationId: string, before?: Asset) {
  const user = owner;
  if (!user || !hasOfflineStorage()) throw offlineMissing();
  const key = workspaceKey(user, workspaceId);
  return locked(key, async () => {
    if (user !== owner) throw offlineMissing();
    const id = before?.id ?? input.id ?? crypto.randomUUID();
    const records = await list<OutboxOperation>(`${key}op/`);
    const same = records.find((item) => item.operationId === operationId);
    if (same?.optimistic) return same.optimistic;
    const dependency = records.filter((item) => item.entityId === id)
      .sort((a, b) => b.localTimestamp.localeCompare(a.localTimestamp))[0];
    const now = new Date().toISOString();
    const optimistic: Asset = {
      ...before, ...input, id, status: input.status ?? before?.status ?? 'AVAILABLE',
      inventoryNumber: before?.inventoryNumber ?? `Vorläufig ${id.slice(-8).toUpperCase()}`,
      version: before?.version ?? '0', createdAt: before?.createdAt ?? now, updatedAt: now,
      archivedAt: null, deletedAt: null, locationId: before?.locationId ?? null,
      lastCableTest: before?.lastCableTest ?? null, lastInventoryAt: before?.lastInventoryAt ?? null,
    };
    const operation: OutboxOperation = {
      operationId, entityId: id, action: before ? 'asset.update' : 'asset.create', state: 'pending',
      payload: { ...input }, localTimestamp: now, dependencies: dependency ? [dependency.operationId] : [],
      ...(before && { before }), ...(before && !dependency && { baseVersion: before.version }), optimistic,
    };
    await update([[`${key}op/${operationId}`, operation]]);
    announceSync(workspaceId);
    return optimistic;
  });
}

export async function enqueueWorkflow(workspaceId: string, operation: Omit<OutboxOperation, 'state' | 'localTimestamp' | 'dependencies'>) {
  const user = owner;
  if (!user || !hasOfflineStorage()) throw offlineMissing();
  const key = workspaceKey(user, workspaceId);
  await locked(key, async () => {
    if (user !== owner) throw offlineMissing();
    if (await retrieve(`${key}op/${operation.operationId}`)) return;
    const records = await list<OutboxOperation>(`${key}op/`);
    const dependency = records.filter((item) => item.entityId === operation.entityId)
      .sort((a, b) => b.localTimestamp.localeCompare(a.localTimestamp))[0];
    await update([[`${key}op/${operation.operationId}`, {
      ...operation, state: 'pending', localTimestamp: new Date().toISOString(), dependencies: dependency ? [dependency.operationId] : [],
    } satisfies OutboxOperation]]);
  });
  announceSync(workspaceId);
}

export async function syncWorkspace(userId: string, workspaceId: string) {
  if (owner !== userId || !navigator.onLine || !hasOfflineStorage()) return;
  const key = workspaceKey(userId, workspaceId);
  return locked(key, async () => {
    if (owner !== userId) return;
    const root = `/workspaces/${workspaceId}/sync`;
    const clientId = await retrieve<string>(`${userKey(userId)}client`) ?? crypto.randomUUID();
    await update([[`${userKey(userId)}client`, clientId]]);
    try {
      const queued = await outbox(userId, workspaceId);
      const unsent = new Set(queued.map((item) => item.operationId));
      const ready = queued.filter((item) => item.state === 'pending' && item.dependencies.every((dependency) => !unsent.has(dependency)));
      const batch = ready.filter((item) => item.action !== 'asset.file').slice(0, 40);
      if (batch.length) {
        const operations = batch.map(({ operationId, entityId, action, baseVersion, payload, dependencies, localTimestamp }) => ({
          operationId, entityId, action, baseVersion, payload, dependencies, localTimestamp,
        }));
        const response = await api<{ results: Outcome[] }>(`${root}/push`, { method: 'POST', body: { clientId, operations } });
        if (owner !== userId) return;
        for (const result of response.results) {
          const item = batch.find((candidate) => candidate.operationId === result.operationId);
          if (!item) continue;
          if (result.state === 'applied') {
            const writes: [string, unknown][] = [];
            const latest = result.result;
            if (latest?.id === item.entityId && latest.inventoryNumber) {
              writes.push([`${key}asset/${item.entityId}`, { ...latest, scanCodes: item.before?.scanCodes ?? [] }]);
              for (const pending of queued.filter((operation) => operation.dependencies.includes(item.operationId))) {
                writes.push([`${key}op/${pending.operationId}`, { ...pending, baseVersion: latest.version }]);
              }
            }
            await update(writes, [`${key}op/${item.operationId}`]);
          } else {
            await update([[`${key}op/${item.operationId}`, { ...item, state: result.state, message: result.message }]]);
          }
        }
      }
      for (const item of ready.filter((item) => item.action === 'asset.file').slice(0, 5)) {
        const attachment = item.attachment;
        if (!attachment || owner !== userId) continue;
        const body = new FormData();
        body.append('file', attachment.file);
        try {
          await api(`/workspaces/${workspaceId}/assets/${item.entityId}/files?kind=${encodeURIComponent(attachment.kind)}`, {
            method: 'POST', body, operationId: item.operationId, contentHash: attachment.hash,
          });
          if (owner === userId) await update([], [`${key}op/${item.operationId}`]);
        } catch (issue) {
          if (!(issue instanceof RequestError) || issue.status >= 500 || issue.status === 429) throw issue;
          await update([[`${key}op/${item.operationId}`, { ...item, message: issue.message, state: issue.status === 409 ? 'conflict' : 'rejected' }]]);
        }
      }
      let checkpoint = await getSyncState(userId, workspaceId);
      let more = true;
      while (more && owner === userId) {
        const params = checkpoint ? new URLSearchParams({ epoch: checkpoint.epoch, cursor: checkpoint.cursor }) : '';
        const response = await api<SyncPull>(`${root}/pull?${params}`);
        if (owner !== userId) return;
        checkpoint = { epoch: response.epoch, cursor: response.cursor, last: new Date().toISOString() };
        const sets: [string, unknown][] = [[`${key}cursor`, checkpoint]];
        const deletes: string[] = [];
        for (const change of response.changes) {
          if (change.kind === 'upsert' && change.asset) sets.push([`${key}asset/${change.entityId}`, change.asset]);
          else deletes.push(`${key}asset/${change.entityId}`);
        }
        await update(sets, deletes, response.reset ? [`${key}asset/`] : []);
        more = response.more;
      }
    } catch (issue) {
      if (issue instanceof RequestError && (issue.status === 403 || issue.status === 404)) await removeWorkspaceCache(userId, workspaceId);
      throw issue;
    } finally {
      announceSync(workspaceId);
    }
  });
}

export function serverAsset(userId: string, workspaceId: string, id: string) {
  return retrieve<Asset>(`${workspaceKey(userId, workspaceId)}asset/${id}`);
}

export async function resolveOutbox(userId: string, workspaceId: string, item: OutboxOperation, keep: boolean) {
  const key = workspaceKey(userId, workspaceId);
  await locked(key, async () => {
    const pending = await outbox(userId, workspaceId);
    const dependent = pending.filter((operation) => operation.dependencies.includes(item.operationId));
    if (keep) {
      const current = await serverAsset(userId, workspaceId, item.entityId);
      if (!current || item.action !== 'asset.update') throw offlineMissing();
      const operationId = crypto.randomUUID();
      await update([
        [`${key}op/${operationId}`, { ...item, state: 'pending', operationId, baseVersion: current.version, before: current }],
        ...dependent.map((entry): [string, unknown] => [`${key}op/${entry.operationId}`, {
          ...entry, dependencies: entry.dependencies.map((dependency) => dependency === item.operationId ? operationId : dependency),
        }]),
      ], [`${key}op/${item.operationId}`]);
    } else {
      const downstream = new Set([item.operationId]);
      for (const operation of pending.sort((a, b) => a.localTimestamp.localeCompare(b.localTimestamp))) {
        if (operation.dependencies.some((dependency) => downstream.has(dependency))) downstream.add(operation.operationId);
      }
      await update([], [...downstream].map((id) => `${key}op/${id}`));
    }
  });
  announceSync(workspaceId);
}
