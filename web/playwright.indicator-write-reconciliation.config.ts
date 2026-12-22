import { defineConfig } from '@playwright/test';

const origin = 'http://127.0.0.1:43961';
if (process.env.PLAYWRIGHT_PREPARE_ACCEPTANCE_DATA !== '0') {
  throw new Error('Indicator reconciliation tests require mock-only mode.');
}

export default defineConfig({
  testDir: './e2e/specs',
  testMatch: ['29-goal-setting-responsive.spec.ts', '10-team-performance-contract.spec.ts'],
  grep: /indicator-write-reconciliation/,
  workers: 1,
  use: { baseURL: origin, serviceWorkers: 'block' },
  webServer: {
    command: 'npm run dev -- --config vite.indicator-write-reconciliation.config.ts',
    url: origin,
    reuseExistingServer: false,
    env: { VITE_API_BASE_URL: '', VITE_DEV_PROXY_TARGET: 'http://127.0.0.1:1' },
  },
});
