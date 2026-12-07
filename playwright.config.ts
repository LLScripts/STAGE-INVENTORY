import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

const origin = 'http://127.0.0.1:3307';
process.env.STAGE_E2E_SETUP_TOKEN ??= randomBytes(32).toString('hex');

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: origin,
    trace: 'retain-on-failure',
    ...(process.env.STAGE_E2E_BROWSER === 'msedge' && { channel: 'msedge' }),
  },
  webServer: {
    command: 'node tests/e2e/server.mjs',
    url: `${origin}/api/v1/health/ready`,
    env: { STAGE_E2E_ORIGIN: origin },
    reuseExistingServer: false,
  },
});
