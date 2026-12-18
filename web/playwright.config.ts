import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const apiPort = 33000;
const webPort = 35173;
const apiOrigin = `http://127.0.0.1:${apiPort}`;
const runnerURL = `http://127.0.0.1:${webPort}`;
const locallyManaged = process.env.HRM_E2E_LOCAL === '1';
const listOnly = process.argv.includes('--list');
const baseURL = process.env.PLAYWRIGHT_BASE_URL;
const apiURL = process.env.PLAYWRIGHT_API_BASE_URL;

// A focused run may supply its own already-running, isolated localhost pair.
// It must never run the default Compose seed or start a replacement server.
const dedicated = locallyManaged || !!process.env.CI;
const endpointsMatch = dedicated
  ? baseURL === runnerURL && apiURL === `${apiOrigin}/api/v1`
  : [baseURL, apiURL].every((value, index) => {
      if (!value) return false;
      try {
        const url = new URL(value);
        return url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)
          && !['', '5173', '5174'].includes(url.port) && !url.username && !url.password
          && !url.search && !url.hash && url.pathname === (index ? '/api/v1' : '/');
      } catch { return false; }
    });

// Full E2E mutates its test database. Reject the shared preview/default ports.
if (!listOnly && (!endpointsMatch || process.env.PLAYWRIGHT_PREPARE_ACCEPTANCE_DATA !== '0')) {
  throw new Error('Full E2E requires the dedicated test runner and isolated test endpoints.');
}
if (!listOnly && locallyManaged && (
  !process.env.DATABASE_URL
  || process.env.E2E_EXTERNAL_DATABASE_DISPOSABLE !== 'I_ACKNOWLEDGE_THIS_EXTERNAL_E2E_DATABASE_IS_DISPOSABLE'
  || process.env.E2E_UI_DEPENDENCIES_ISOLATED !== '1'
  || process.env.MINIO_ENDPOINT !== '127.0.0.1'
)) {
  throw new Error('Local full E2E requires a disposable database and explicitly isolated object storage.');
}

export default defineConfig({
  testDir: './e2e/specs',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['html', { open: 'never', outputFolder: fileURLToPath(new URL('./playwright-report/html', import.meta.url)) }],
    ['junit', { outputFile: fileURLToPath(new URL('./playwright-report/results.xml', import.meta.url)) }],
  ],
  use: {
    baseURL,
    trace: 'on-first-retry',
    video: 'on-first-retry',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 720 },
    launchOptions: {
      slowMo: process.env.CI ? 0 : 100,
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  globalSetup: listOnly ? undefined : './e2e/global-setup.ts',
  webServer: !listOnly && locallyManaged
    ? [
        {
          command: 'npm run start',
          cwd: fileURLToPath(new URL('../api', import.meta.url)),
          port: apiPort,
          reuseExistingServer: false,
          env: { PORT: String(apiPort), API_PREFIX: '/api/v1' },
          timeout: 120 * 1000,
        },
        {
          command: `npm run dev -- --host 127.0.0.1 --port ${webPort} --strictPort`,
          port: webPort,
          reuseExistingServer: false,
          env: {
            VITE_API_BASE_URL: '',
            VITE_DEV_PROXY_TARGET: apiOrigin,
            VITE_PREVIEW_MODE: 'false',
            VITE_DINGTALK_APP_KEY: '',
            VITE_DINGTALK_CORP_ID: '',
          },
          timeout: 120 * 1000,
        },
      ]
    : undefined,
});
