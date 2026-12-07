import type { FastifyRequest } from 'fastify';
import { requireSession, requireWorkspace } from './access.js';
import type { AppConfig } from './config.js';
import { ApiError, workspaceParams } from './http.js';
import type { Api, Db } from './http.js';

export function registerRealtime(app: Api, db: Db, config: AppConfig) {
  async function authorize(request: FastifyRequest, workspaceId: string) {
    if (request.headers.origin !== config.origin) throw new ApiError(403, 'ORIGIN_DENIED', 'Die Herkunft der Verbindung ist ungültig.');
    const actor = await requireSession(db, config, request);
    await requireWorkspace(db, actor, workspaceId, 'inventory.read');
    return actor;
  }
  app.get('/workspaces/:workspaceId/live', {
    websocket: true,
    schema: { params: workspaceParams },
    preValidation: async (request) => { await authorize(request, request.params.workspaceId); },
  }, (socket, request) => {
    const { workspaceId } = request.params;
    let last: string | null = null;
    let timer: NodeJS.Timeout | undefined;
    let closed = false;
    socket.on('message', () => socket.close(1008));
    socket.on('close', () => { closed = true; clearTimeout(timer); });
    socket.on('error', () => { closed = true; clearTimeout(timer); });

    async function tick() {
      if (closed) return;
      try {
        const { user } = await authorize(request, workspaceId);
        const [change, alert] = await Promise.all([
          db.syncChange.findFirst({ where: { workspaceId }, orderBy: { sequence: 'desc' }, select: { sequence: true } }),
          db.notification.findFirst({ where: { workspaceId, userId: user.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { id: true } }),
        ]);
        const fingerprint = `${change?.sequence ?? 0n}:${alert?.id ?? ''}`;
        if (fingerprint !== last && socket.readyState === 1) {
          last = fingerprint;
          socket.send(JSON.stringify({ type: 'refresh' }));
        }
      } catch {
        if (socket.readyState === 1) socket.close(4401);
        return;
      }
      if (!closed) {
        timer = setTimeout(() => void tick(), 4000);
        timer.unref();
      }
    }
    void tick();
  });
}
