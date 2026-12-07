import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { createDatabase } from '@stage/database';
import { TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { readConfig } from './config.js';

const settings = process.env.STAGE_TEST_DATABASE_URL;
const databaseDir = fileURLToPath(new URL('../../../packages/database/', import.meta.url));
const require = createRequire(new URL('../../../packages/database/package.json', import.meta.url));

describe.skipIf(!settings)('T01 – Authentifizierung und Bereichsrechte mit PostgreSQL', () => {
  const origin = 'https://inventory.example.test';
  const setupToken = randomBytes(32).toString('hex');
  const config = readConfig({
    PUBLIC_BASE_URL: origin, OPENAPI_UI: 'true', SETUP_TOKEN: setupToken,
    ENCRYPTION_KEY: randomBytes(32).toString('hex'), SESSION_SECRET: randomBytes(32).toString('hex'),
  });
  const url = new URL(settings ?? 'postgresql://unused@127.0.0.1:1/unused');
  const schema = `stage_test_${randomBytes(8).toString('hex')}`;
  url.searchParams.set('schema', schema);
  const db = createDatabase(url.toString());
  const app = buildApp(db, config);
  const adminPassword = 'Fixture-Passwort-74';
  const memberPassword = 'Fixture-Passwort-51';
  const send = async (method: InjectOptions['method'], path: string, options: {
    cookie?: string; payload?: InjectOptions['payload']; origin?: string; key?: string; version?: string;
  } = {}): Promise<LightMyRequestResponse> => app.inject({
    method: method ?? 'GET', url: `/api/v1${path}`,
    headers: {
      origin: options.origin ?? origin,
      ...(options.cookie && { cookie: options.cookie }),
      ...(options.key && { authorization: `Bearer ${options.key}` }),
      ...(options.version && { 'if-match': `"${options.version}"` }),
    },
    ...(options.payload !== undefined && { payload: options.payload }),
  });

  function cookies(response: LightMyRequestResponse) {
    return response.cookies.map((item) => `${item.name}=${item.value}`).join('; ');
  }

  beforeAll(() => {
    const prismaPackage = require.resolve('prisma/package.json');
    execFileSync(process.execPath, [resolve(prismaPackage, '../build/index.js'), 'migrate', 'deploy'], {
      cwd: databaseDir, env: { ...process.env, DATABASE_URL: url.toString() },
      stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
  }, 30_000);
  afterAll(async () => { await app.close(); });

  it('initialisiert genau einmal und schützt Sitzungen, TOTP, API-Schlüssel und Datenbankbezüge', async () => {
    expect((await send('GET', '/health/ready')).statusCode).toBe(200);
    expect((await app.inject('/api/dokumentation/json')).statusCode).toBe(200);
    expect((await send('GET', '/setup')).json()).toEqual({ configured: false, available: true });
    const setup = { token: setupToken, username: 'test-admin', password: adminPassword, displayName: 'Testverwaltung', workspaceName: 'Testbestand' };
    expect((await send('POST', '/setup', { payload: setup, origin: 'https://foreign.example.test' })).statusCode).toBe(403);
    expect((await send('POST', '/setup', { payload: { ...setup, token: randomBytes(32).toString('hex') } })).statusCode).toBe(401);
    const setupResponses = await Promise.all([send('POST', '/setup', { payload: setup }), send('POST', '/setup', { payload: setup })]);
    expect(setupResponses.map((response) => response.statusCode).sort()).toEqual([201, 409]);

    const loggedIn = await send('POST', '/auth/login', { payload: { username: 'TEST-ADMIN', password: adminPassword, remember: true } });
    expect(loggedIn.statusCode).toBe(200);
    expect(loggedIn.cookies).toHaveLength(2);
    expect(loggedIn.cookies.every((cookie) => cookie.secure && cookie.httpOnly && cookie.sameSite === 'Strict')).toBe(true);
    let admin = cookies(loggedIn);
    const account = (await send('GET', '/me', { cookie: admin })).json();
    const shared = account.workspaces.find((workspace: { kind: string }) => workspace.kind === 'SHARED');
    const privateArea = account.workspaces.find((workspace: { kind: string }) => workspace.kind === 'PRIVATE');
    expect(account.workspaces).toHaveLength(2);

    const root = `/workspaces/${shared.id}`;
    const privateRole = (await send('GET', `/workspaces/${privateArea.id}/roles`, { cookie: admin })).json()[0];
    const roles = (await send('GET', `${root}/roles`, { cookie: admin })).json();
    const viewer = roles.find((role: { systemCode: string }) => role.systemCode === 'VIEWER');
    const editor = roles.find((role: { systemCode: string }) => role.systemCode === 'STAFF');
    expect((await send('POST', `${root}/invitations`, {
      cookie: admin, payload: { username: 'test-team', roleId: privateRole.id },
    })).statusCode).toBe(404);

    const invitation = await send('POST', `${root}/invitations`, { cookie: admin, payload: { username: 'test-team', roleId: viewer.id } });
    expect(invitation.statusCode).toBe(201);
    const request = { token: invitation.json().token, displayName: 'Testteam', password: memberPassword };
    expect((await send('POST', '/invitations/accept', { payload: request })).statusCode).toBe(204);
    expect((await send('POST', '/invitations/accept', { payload: request })).statusCode).toBe(404);

    const memberLogin = await send('POST', '/auth/login', { payload: { username: 'test-team', password: memberPassword } });
    const member = cookies(memberLogin);
    expect(memberLogin.statusCode).toBe(200);
    expect((await send('GET', `/workspaces/${privateArea.id}/members`, { cookie: member })).statusCode).toBe(404);
    expect((await send('GET', `${root}/members`, { cookie: member })).statusCode).toBe(403);
    const memberAccount = (await send('GET', '/me', { cookie: member })).json();
    expect(memberAccount.workspaces.some((workspace: { id: string }) => workspace.id === privateArea.id)).toBe(false);
    const memberOwn = memberAccount.workspaces.find((workspace: { kind: string }) => workspace.kind === 'PRIVATE');
    expect((await send('GET', `/workspaces/${memberOwn.id}/roles`, { cookie: admin })).statusCode).toBe(404);
    const membership = (await send('GET', `${root}/members`, { cookie: admin })).json()
      .find((record: { id: string }) => record.id === memberAccount.id);
    expect((await send('PATCH', `${root}/members/${memberAccount.id}`, {
      cookie: admin, version: membership.version, payload: { roleId: editor.id },
    })).statusCode).toBe(204);
    expect((await send('PATCH', `${root}/members/${memberAccount.id}`, {
      cookie: admin, version: membership.version, payload: { roleId: viewer.id },
    })).statusCode).toBe(409);

    const keyResponse = await send('POST', `${root}/api-keys`, { cookie: member, payload: {
      name: 'Testintegration', days: 5, scope: ['inventory.read'],
    } });
    expect(keyResponse.statusCode).toBe(201);
    const key = keyResponse.json().token;
    expect((await send('GET', '/workspaces', { key })).json().map((workspace: { id: string }) => workspace.id)).toEqual([shared.id]);
    expect((await send('GET', '/me', { key })).statusCode).toBe(403);
    expect((await send('DELETE', `${root}/members/${memberAccount.id}`, {
      cookie: admin, version: String(BigInt(membership.version) + 1n),
    })).statusCode).toBe(204);
    expect((await send('GET', '/workspaces', { key })).statusCode).toBe(401);
    expect((await send('GET', `${root}/sync/pull`, { cookie: member })).statusCode).toBe(404);

    const refreshed = await send('POST', '/auth/refresh', { cookie: admin });
    expect(refreshed.statusCode).toBe(204);
    expect((await send('POST', '/auth/refresh', { cookie: admin })).statusCode).toBe(401);
    expect((await send('GET', '/me', { cookie: cookies(refreshed) })).statusCode).toBe(401);
    admin = cookies(await send('POST', '/auth/login', { payload: { username: 'test-admin', password: adminPassword } }));

    const enrollment = await send('POST', '/auth/totp/setup', { cookie: admin, payload: { password: adminPassword } });
    expect(enrollment.statusCode).toBe(200);
    const uri = enrollment.json().uri;
    const parsed = (await import('otpauth')).URI.parse(uri);
    expect(parsed).toBeInstanceOf(TOTP);
    const code = parsed.generate();
    const confirmation = await send('POST', '/auth/totp/confirm', { cookie: admin, payload: { code } });
    expect(confirmation.statusCode).toBe(200);
    const [backupCode, nextCode] = confirmation.json().recoveryCodes;
    expect(await db.recoveryCode.findUnique({ where: { hash: backupCode } })).toBe(null);
    const login = async () => send('POST', '/auth/login', { payload: { username: 'test-admin', password: adminPassword } });
    const challenge = (await login()).json().challenge;
    expect((await send('POST', '/auth/totp/verify', { payload: { challenge, code } })).statusCode).toBe(401);
    const proof = await send('POST', '/auth/totp/verify', { payload: { challenge, code: backupCode } });
    expect(proof.statusCode).toBe(200);
    const next = (await login()).json().challenge;
    expect((await send('POST', '/auth/totp/verify', { payload: { challenge: next, code: backupCode } })).statusCode).toBe(401);
    expect((await send('POST', '/auth/totp/disable', {
      cookie: cookies(proof), payload: { password: adminPassword, code: nextCode },
    })).statusCode).toBe(204);
    expect((await send('POST', '/auth/logout', { cookie: cookies(proof) })).statusCode).toBe(204);
    expect((await send('GET', '/me', { cookie: cookies(proof) })).statusCode).toBe(401);
    expect(await db.auditLog.count({ where: { action: 'auth.refresh_replay' } })).toBe(1);
  }, 30_000);

  it('begrenzt wiederholte fehlgeschlagene Anmeldungen', async () => {
    for (let attempt = 0; attempt < 9; attempt++) {
      const request = await app.inject({
        method: 'POST', url: '/api/v1/auth/login', remoteAddress: '192.0.2.31', headers: { origin: config.origin },
        payload: { username: 'test-rate-limit', password: 'Test-Falsch-012347' },
      });
      expect(request.statusCode).toBe(attempt < 8 ? 401 : 429);
    }
  });
});
