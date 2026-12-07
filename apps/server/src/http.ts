import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Prisma, PrismaClient } from '@stage/database';
import { Type } from '@sinclair/typebox';

export type Api = FastifyInstance<import('fastify').RawServerDefault, import('fastify').RawRequestDefaultExpression, import('fastify').RawReplyDefaultExpression, import('fastify').FastifyBaseLogger, TypeBoxTypeProvider>;
export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;

export class ApiError extends Error {
  constructor(public statusCode: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export const invalid = (message: string) => new ApiError(400, 'INVALID_INPUT', message);
export const unauthorized = () => new ApiError(401, 'AUTH_REQUIRED', 'Anmeldung oder Bestätigung fehlgeschlagen.');
export const forbidden = () => new ApiError(403, 'FORBIDDEN', 'Die Berechtigung für diese Aktion fehlt.');
export const missing = () => new ApiError(404, 'NOT_FOUND', 'Der Eintrag wurde nicht gefunden.');
export const conflict = (message: string) => new ApiError(409, 'CONFLICT', message);

export const uuid = Type.String({ format: 'uuid' });
export const username = Type.String({ minLength: 3, maxLength: 64, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.-]+$' });
export const passphrase = Type.String({ minLength: 12, maxLength: 128 });
export const passwordInput = Type.String({ minLength: 1, maxLength: 128 });
export const name = Type.String({ minLength: 1, maxLength: 100, pattern: '\\S' });
export const tokenInput = Type.String({ minLength: 32, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' });
export const version = Type.String({ pattern: '^[1-9][0-9]{0,17}$' });
export const workspaceParams = Type.Object({ workspaceId: uuid });

export async function audit(
  db: Tx, request: FastifyRequest, action: string,
  entry: { actorId?: string; workspaceId?: string; entityId?: string; oldJson?: Prisma.InputJsonValue; newJson?: Prisma.InputJsonValue } = {},
) {
  await db.auditLog.create({ data: { action, requestId: request.id, ...entry } });
}

export function requireVersion(request: FastifyRequest) {
  const match = typeof request.headers['if-match'] === 'string'
    ? /^"([1-9][0-9]{0,17})"$/.exec(request.headers['if-match']) : null;
  if (!match?.[1]) throw new ApiError(400, 'VERSION_REQUIRED', 'Eine gültige Version im If-Match-Header ist erforderlich.');
  return BigInt(match[1]);
}
