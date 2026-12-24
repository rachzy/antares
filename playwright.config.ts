import { defineConfig } from '@playwright/test';

const host = '127.0.0.1';
const baseURL = 'http://' + host + ':52444';
const shaula = host + ':52441';

export default defineConfig({
  testDir: './e2e',
  outputDir: './tmp/playwright-results',
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL,
    serviceWorkers: 'block',
  },
  webServer: [
    {
      command: 'uv run --locked python -m shaula_service.server',
      cwd: 'apps/shaula',
      env: { SHAULA_SERVICE_ADDRESS: shaula },
      port: 52441,
    },
    {
      command: 'mkdir -p tmp && dist/apps/api/api',
      env: {
        ANTARES_DB_PATH: 'tmp/upload-e2e.db',
        ANTARES_ADDR: host + ':52442',
        ANTARES_SHAULA_ADDR: shaula,
        ANTARES_FANG_ADDR: host + ':52443',
        ANTARES_ALLOWED_ORIGINS: baseURL,
      },
      url: 'http://' + host + ':52442/healthz',
    },
    {
      command:
        'vite preview --outDir dist/apps/www/browser --host 127.0.0.1 --port 52444 --strictPort',
      url: baseURL,
    },
  ],
});
