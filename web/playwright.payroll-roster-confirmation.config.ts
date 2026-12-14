import { defineConfig } from '@playwright/test';
import base from './playwright.payroll-readiness-gaps.config';

export default defineConfig({
  ...base,
  testMatch: ['payroll-roster-confirmation.spec.ts', 'payroll-materials-clarity.spec.ts', 'payroll-preparation.spec.ts'],
  timeout: 90000,
  expect: { timeout: 20000 },
  outputDir: '../test-results/payroll-roster-confirmation',
  use: { ...base.use, baseURL: 'http://127.0.0.1:5188' },
});
