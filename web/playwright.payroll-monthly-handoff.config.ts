import { defineConfig } from '@playwright/test';

const fixture = JSON.parse(process.env.HRM_HANDOFF_FIXTURE ?? 'null');
if (fixture?.fictional !== true) throw new Error('Explicit fictional HRM_HANDOFF_FIXTURE JSON is required');
const url = new URL(fixture.webURL);
if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
  throw new Error('Payroll handoff browser target must be explicit loopback HTTP');
}

// The parent owns the running backend/frontend. No dotenv, global setup, seed, or webServer.
export default defineConfig({
  testDir: './e2e/preview', testMatch: 'payroll-monthly-handoff.spec.ts',
  fullyParallel: false, workers: 1, retries: 0, timeout: 45000,
  expect: { timeout: 12000 }, reporter: [['list']],
  outputDir: './test-results/payroll-monthly-handoff',
  use: { baseURL: url.origin, browserName: 'chromium', trace: 'off', video: 'off', screenshot: 'only-on-failure' },
  projects: [
    { name: 'pc', use: { viewport: { width: 1440, height: 1000 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
});
