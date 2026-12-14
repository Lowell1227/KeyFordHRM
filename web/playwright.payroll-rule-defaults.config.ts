import { defineConfig } from '@playwright/test';
import preview from './playwright.payroll-readiness-gaps.config';

export default defineConfig({
  ...preview,
  testMatch: ['payroll-rule-defaults.spec.ts', 'payroll-materials-clarity.spec.ts'],
  outputDir: '../test-results/payroll-rule-defaults',
  use: { ...preview.use, baseURL: 'http://127.0.0.1:5189' },
});
