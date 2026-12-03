import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.', testMatch: '**/three-module-*.ui.spec.ts', workers: 1,
  retries: 0, timeout: 30000, reporter: 'list',
  outputDir: '../test-results/three-module-ux',
  use: { baseURL: 'http://127.0.0.1:18784', screenshot: 'only-on-failure' },
  webServer: { command: 'npm run dev -- --host 127.0.0.1 --port 18784 --strictPort',
    url: 'http://127.0.0.1:18784', reuseExistingServer: false },
});
