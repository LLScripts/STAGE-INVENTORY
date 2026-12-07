import { randomBytes } from 'node:crypto';
import { createDatabase } from '@stage/database';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { readConfig } from './config.js';

describe('liveness', () => {
  it('exposes minimal liveness and assigns a server-side request ID', async () => {
    const app = buildApp(createDatabase('postgresql://unused@127.0.0.1:1/unused'), readConfig({
      SESSION_SECRET: randomBytes(32).toString('hex'),
      ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    }));
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health/live',
        headers: { 'x-request-id': 'untrusted' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'ok' });
      expect(response.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
    } finally {
      await app.close();
    }
  });
});
