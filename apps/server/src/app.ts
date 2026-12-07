import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import websocket from '@fastify/websocket';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Prisma } from '@stage/database';
import Fastify, { LogController } from 'fastify';
import { registerAccounts } from './accounts.js';
import { registerAssetFiles } from './asset-files.js';
import { registerAssets } from './assets.js';
import { registerAuth } from './auth.js';
import { registerBarcodes } from './barcodes.js';
import { registerBackups } from './backups.js';
import { registerBookings } from './bookings.js';
import { registerCatalog } from './catalog.js';
import type { AppConfig } from './config.js';
import { registerContainers } from './containers.js';
import { registerDashboard } from './dashboard.js';
import { registerExchange } from './exchange.js';
import { ApiError, missing } from './http.js';
import type { Db } from './http.js';
import { registerInventories } from './inventories.js';
import { registerLabels } from './labels.js';
import { registerMaintenance } from './maintenance.js';
import { registerOperations } from './operations.js';
import { registerPrinting } from './printing.js';
import { registerPush } from './push.js';
import { registerRealtime } from './realtime.js';
import { registerReleases } from './releases.js';
import { registerNotifications } from './reminders.js';
import { registerSync } from './sync.js';
import { registerWorkspaces } from './workspaces.js';

export function buildApp(db: Db, config: AppConfig, logger = false, serveWeb = false, databaseUrl?: string) {
  const app = Fastify({
    logger, genReqId: () => randomUUID(), requestIdHeader: false, trustProxy: config.proxyAddresses ?? false,
    logController: new LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { coerceTypes: false, removeAdditional: 'all', useDefaults: false } },
  });
  void app.register(cookie);
  void app.register(websocket, { options: { maxPayload: 2048 } });
  void app.register(multipart);
  void app.register(helmet, {
    contentSecurityPolicy: { directives: {
      frameAncestors: ["'none'"], imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'", config.origin.replace(/^http/, 'ws')],
      upgradeInsecureRequests: config.secureCookies ? [] : null,
    } },
    strictTransportSecurity: config.secureCookies,
  });
  void app.register(rateLimit, { global: true, max: 240, timeWindow: '1 minute' });
  void app.register(swagger, {
    openapi: { info: { title: 'STAGE INVENTORY API', version: '0.1.0' } },
  });
  if (config.docs) void app.register(swaggerUi, { routePrefix: '/api/dokumentation', staticCSP: true });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-Id', request.id);
  });
  app.addHook('onClose', async () => { await db.$disconnect(); });

  app.setErrorHandler((error, request, reply) => {
    let response: ApiError;
    if (error instanceof ApiError) {
      response = error;
    } else if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2003', 'P2025', 'P2034'].includes(error.code)) {
      response = new ApiError(409, 'CONFLICT', 'Die Daten wurden geändert, sind bereits vorhanden oder werden noch verwendet.');
    } else {
      const standard = error as { statusCode?: number; validation?: { instancePath: string; keyword: string }[]; code?: string };
      if (standard.statusCode === 429) {
        response = new ApiError(429, 'RATE_LIMITED', 'Zu viele Anfragen. Bitte versuche es später erneut.');
      } else if (standard.statusCode === 413) {
        response = new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Die Anfrage ist zu groß.');
      } else if (standard.statusCode && standard.statusCode >= 400 && standard.statusCode < 500) {
        response = new ApiError(standard.statusCode, 'INVALID_INPUT', 'Die Anfrage enthält ungültige Daten.',
          standard.validation?.map(({ instancePath, keyword }) => ({ path: instancePath, rule: keyword })));
      } else {
        request.log.error({ requestId: request.id, errorType: error instanceof Error ? error.name : 'Unknown', errorCode: standard.code }, 'Anfrage fehlgeschlagen');
        response = new ApiError(500, 'INTERNAL_ERROR', 'Ein interner Fehler ist aufgetreten.');
      }
    }
    void reply.code(response.statusCode).send({
      code: response.code, message: response.message, details: response.details ?? null, requestId: request.id,
    });
  });
  app.setNotFoundHandler(() => { throw missing(); });

  void app.register(async (scope) => {
    const api = scope.withTypeProvider<TypeBoxTypeProvider>();
    api.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const safe = ['GET', 'HEAD', 'OPTIONS'].includes(request.method);
      if (!safe && request.headers.origin !== config.origin) {
        const keyRequest = !request.headers.origin && !request.headers.cookie
          && /^Bearer stage_[A-Za-z0-9_-]{43}$/.test(request.headers.authorization ?? '');
        const agentRequest = !request.headers.origin && !request.headers.cookie
          && request.routeOptions.url?.startsWith('/api/v1/agents/')
          && /^Stage(?:Pair|Agent) [A-Za-z0-9_-]{43}$/.test(request.headers.authorization ?? '');
        if (!keyRequest && !agentRequest) throw new ApiError(403, 'ORIGIN_DENIED', 'Die Herkunft der Anfrage ist ungültig.');
      }
    });
    api.get('/health/live', async () => ({ status: 'ok' }));
    api.get('/health/ready', async (_request, reply) => {
      try {
        await db.installation.count();
        return { status: 'ok' };
      } catch {
        return reply.code(503).send({ status: 'unavailable' });
      }
    });
    registerAuth(api, db, config);
    registerAccounts(api, db, config);
    registerWorkspaces(api, db, config);
    registerCatalog(api, db, config);
    registerAssets(api, db, config);
    registerAssetFiles(api, db, config);
    registerOperations(api, db, config);
    registerContainers(api, db, config);
    registerBookings(api, db, config);
    registerInventories(api, db, config);
    registerMaintenance(api, db, config);
    registerNotifications(api, db, config);
    registerBarcodes(api, db, config);
    registerBackups(api, db, config, databaseUrl);
    registerLabels(api, db, config);
    registerPrinting(api, db, config);
    registerExchange(api, db, config);
    registerSync(api, app.withTypeProvider<TypeBoxTypeProvider>(), db, config);
    registerDashboard(api, db, config);
    registerPush(api, db, config);
    registerRealtime(api, db, config);
    registerReleases(api, db, config);
  }, { prefix: '/api/v1' });

  if (serveWeb) {
    const root = fileURLToPath(new URL('../../web/dist/', import.meta.url));
    if (!existsSync(root)) throw new Error('Das Web-Build fehlt. Zuerst pnpm build ausführen.');
    void app.register(async (web) => {
      await web.register(staticFiles, { root, index: ['index.html'] });
      web.get('/p/:token', async (_request, reply) => reply.header('X-Robots-Tag', 'noindex, nofollow')
        .header('Referrer-Policy', 'no-referrer').sendFile('index.html', { cacheControl: false }));
    });
  }

  return app;
}
