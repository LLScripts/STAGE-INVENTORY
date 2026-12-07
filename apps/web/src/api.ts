export class RequestError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId: string | null, public details: unknown) {
    super(message);
  }
}

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  version?: string;
  operationId?: string;
  contentHash?: string;
  session?: boolean;
  signal?: AbortSignal;
}
const nativeSessionRoutes = new Set(['/auth/login', '/auth/totp/verify', '/auth/refresh', '/auth/logout', '/auth/password']);

async function send(path: string, options: Options) {
  const nativeSession = window.Capacitor?.Plugins.StageSession;
  if (nativeSession && options.method === 'POST' && nativeSessionRoutes.has(path)) {
    try {
      const { status, body } = await nativeSession.request({ path, body: options.body === undefined ? '' : JSON.stringify(options.body) });
      return new Response(status === 204 || status === 205 ? null : body, { status, headers: { 'Content-Type': 'application/json' } });
    } catch (issue) {
      if ((issue as { code?: string } | undefined)?.code === 'NETWORK') throw new TypeError('Die Verbindung zum Server ist unterbrochen.');
      throw new RequestError(503, 'AUTH_STORAGE', 'Die Gerätesitzung konnte nicht geladen werden.', null, null);
    }
  }
  const headers = new Headers();
  if (options.version) headers.set('If-Match', `"${options.version}"`);
  if (options.operationId) headers.set('Idempotency-Key', options.operationId);
  if (options.contentHash) headers.set('X-Content-SHA256', options.contentHash);
  if (options.body instanceof FormData) {
    return fetch(`/api/v1${path}`, { method: options.method ?? 'POST', headers, body: options.body });
  }
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  return fetch(`/api/v1${path}`, {
    method: options.method ?? 'GET', headers,
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    ...(options.signal && { signal: options.signal }),
  });
}

let refreshing: Promise<boolean> | undefined;
function refreshSession() {
  const renew = async () => {
    const current = await send('/me', {});
    if (current.ok) return true;
    return (await send('/auth/refresh', { method: 'POST' })).ok;
  };
  const withLock = async () => navigator.locks
    ? navigator.locks.request('stage-session-refresh', renew)
    : renew();
  refreshing ??= withLock().finally(() => { refreshing = undefined; });
  return refreshing;
}

export async function apiRaw(path: string, options: Options = {}): Promise<Response> {
  let response = await send(path, options);
  if (response.status === 401 && options.session !== false && await refreshSession()) {
    response = await send(path, options);
  }
  if (!response.ok) {
    const error = await response.json().catch(() => null) as { code?: string; message?: string; requestId?: string; details?: unknown } | null;
    throw new RequestError(response.status, error?.code ?? 'NETWORK', error?.message ?? 'Der Server konnte die Anfrage nicht verarbeiten.', error?.requestId ?? null, error?.details);
  }
  return response;
}

export async function api<T = void>(path: string, options: Options = {}): Promise<T> {
  const response = await apiRaw(path, options);
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export interface Workspace {
  id: string;
  name: string;
  kind: 'PRIVATE' | 'SHARED';
  permissions: string[];
  version: string;
}

export interface Account {
  id: string;
  username: string;
  displayName: string;
  isSystemAdmin: boolean;
  totpEnabled: boolean;
  version: string;
  workspaces: Workspace[];
  reauthenticatedAt: string;
}

export function errorMessage(error: unknown) {
  return error instanceof RequestError ? error.message : 'Die Verbindung zum Server ist unterbrochen.';
}

export const timeLabel = (value: string) => new Date(value).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
