import { defineConfig } from '@playwright/test';
import base from './playwright.payroll-readiness-gaps.config';
const currentPreview = process.env.HRM_PAYROLL_REDO_ACCEPTANCE === '1';
const baseURL = currentPreview ? 'http://127.0.0.1:5187' : base.use?.baseURL;
const testMatch = currentPreview ? ['payroll-stage-clarity.spec.ts', 'payroll-materials-clarity.spec.ts'] : 'payroll-stage-clarity.spec.ts';
export default defineConfig({ ...base, use: { ...base.use, baseURL }, testMatch, outputDir: '../test-results/payroll-stage-clarity' });
