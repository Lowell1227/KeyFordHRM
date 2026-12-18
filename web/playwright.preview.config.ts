import { defineConfig, devices } from '@playwright/test';
import { previewSpecScope, resolvePreviewOrigin } from '../scripts/preview.mjs';
const baseURL = resolvePreviewOrigin(process.env.HRM_PREVIEW_URL);

// No normal global setup: that setup can prepare data in a different database.
export default defineConfig({
  ...previewSpecScope(baseURL),
  testDir: './e2e/preview', fullyParallel: false, workers: 1, retries: 0,
  timeout: 60000, expect: { timeout: 12000 },
  reporter: [['list']], outputDir: '../test-results/preview',
  use: {
    baseURL, trace: 'off', video: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } },
  ],
});
