import { defineConfig } from '@playwright/test';
const baseURL = 'http://127.0.0.1:5186';
export default defineConfig({
  testDir: './e2e/preview', testMatch: 'payroll-readiness-gaps.spec.ts', workers: 1, fullyParallel: false,
  timeout: 60000, expect: { timeout: 15000 }, retries: 0, reporter: [['list']],
  outputDir: '../test-results/payroll-readiness-gaps',
  use: { baseURL, browserName: 'chromium', channel: 'msedge', trace: 'off', video: 'off', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'tablet', use: { viewport: { width: 1024, height: 768 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
});
