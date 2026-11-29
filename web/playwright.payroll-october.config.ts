import { defineConfig, devices } from '@playwright/test';

if (!process.env.HRM_PAYROLL_OCTOBER_FIXTURE) throw new Error('Requires the owned fictional October fixture');
export default defineConfig({
  testDir: './e2e/preview', testMatch: ['payroll-october-monthly.spec.ts', 'payroll-october-reconciliation.spec.ts', 'payroll-october-role-entry.spec.ts'],
  fullyParallel: false, workers: 1, retries: 0, timeout: 180000, expect: { timeout: 20000 },
  reporter: [['list']], outputDir: '../test-results/payroll-october/playwright',
  use: { baseURL: 'http://127.0.0.1:5174', trace: 'off', video: 'off', screenshot: 'off', actionTimeout: 20000 },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'compact', use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 768 } } },
    { name: 'mobile', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium', viewport: { width: 390, height: 844 } } },
  ],
});
