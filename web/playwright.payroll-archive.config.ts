import { defineConfig } from '@playwright/test';
import preview from './playwright.payroll-readiness-gaps.config';

export default defineConfig({
  ...preview,
  testMatch: ['payroll-archive.spec.ts', 'payroll-special-plans.spec.ts', 'payroll-insights.spec.ts'],
  outputDir: '../test-results/payroll-archive',
  use: { ...preview.use, baseURL: 'http://127.0.0.1:5198', channel: undefined, screenshot: 'off' },
});
