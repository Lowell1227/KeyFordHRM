import { defineConfig } from '@playwright/test';
import base from './playwright.payroll-readiness-gaps.config';
export default defineConfig({ ...base, testMatch: 'payroll-direct-approval.spec.ts', outputDir: '../test-results/payroll-direct-approval' });
