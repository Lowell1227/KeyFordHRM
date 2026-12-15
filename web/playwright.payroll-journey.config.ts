import { defineConfig } from '@playwright/test';
import preview from './playwright.payroll-rule-defaults.config';

export default defineConfig({
  ...preview,
  testMatch: 'payroll-journey.spec.ts',
  outputDir: '../test-results/payroll-journey',
  use: { ...preview.use, screenshot: 'off' },
});
