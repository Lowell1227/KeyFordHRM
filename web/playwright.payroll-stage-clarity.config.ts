import { defineConfig } from '@playwright/test';
import base from './playwright.payroll-readiness-gaps.config';
const baseURL = process.env.HRM_PAYROLL_REDO_ACCEPTANCE === '1' ? 'http://127.0.0.1:5187' : base.use?.baseURL;
export default defineConfig({ ...base, use: { ...base.use, baseURL }, testMatch: 'payroll-stage-clarity.spec.ts', outputDir: '../test-results/payroll-stage-clarity' });
