import { defineConfig } from '@playwright/test';
import preview from './playwright.payroll-journey.config';

export default defineConfig({
  ...preview,
  testMatch: ['payroll-journey.spec.ts', 'payroll-deduction-repair.spec.ts', 'payroll-material-task.spec.ts'],
  timeout: 90000,
  expect: { timeout: 18000 },
  outputDir: '../test-results/payroll-ux',
  use: { ...preview.use, actionTimeout: 15000, baseURL: 'http://127.0.0.1:5191' },
});
