import { defineConfig } from '@playwright/test';
import base from './playwright.payroll-readiness-gaps.config';
export default defineConfig({ ...base, testMatch: 'payroll-workspace-ux.spec.ts', outputDir: '../test-results/payroll-workspace-ux' });
