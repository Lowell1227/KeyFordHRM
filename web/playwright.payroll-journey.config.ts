import { defineConfig } from '@playwright/test';
import preview from './playwright.payroll-rule-defaults.config';

export default defineConfig({
  ...preview,
  testMatch: 'payroll-journey.spec.ts',
  outputDir: '../test-results/payroll-journey',
  use: { ...preview.use, baseURL: 'http://127.0.0.1:5190', screenshot: 'off' },
});
