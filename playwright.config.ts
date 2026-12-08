import { defineConfig } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const port = 18787
const baseURL = `http://127.0.0.1:${port}`
if (!process.env.AGENT_E2E_DIR) process.env.AGENT_E2E_DIR = mkdtempSync(join(tmpdir(), 'agent-server-e2e-'))
const testRunDirectory = process.env.AGENT_E2E_DIR

export default defineConfig({
  testDir: '.',
  testMatch: ['tests/e2e/**/*.spec.ts', 'apps/web/e2e/**/*.spec.ts'],
  globalTeardown: './tests/e2e/cleanup.ts',
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run build && npm start',
    env: {
      PORT: String(port),
      AGENT_PROVIDER: 'mock',
      AGENT_MOCK_DELAY_MS: '300',
      // The isolated development server's fixed local identity can exercise market maintenance.
      AGENT_MARKET_ADMIN_USER_IDS: 'f79ea7ec-d39c-4575-9f5e-f5f34cd0dec1',
      AGENT_BUSINESS_DASHBOARD_ADMIN_USER_IDS: 'f79ea7ec-d39c-4575-9f5e-f5f34cd0dec1',
      DATABASE_URL: '',
      AGENT_DATA_DIR: join(testRunDirectory, 'db'),
      AGENT_EXECUTION_ROOT: join(testRunDirectory, 'workspace'),
      AGENT_WEB_ROOT: join(testRunDirectory, 'web'),
      AGENT_LIBRARY_ROOT: join(process.cwd(), 'tests/e2e/fixtures'),
    },
    url: `${baseURL}/api/v1/home`,
    timeout: 120_000,
  },
})
