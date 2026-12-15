import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './src/views/recruitment/__tests__', testMatch: ['demand-rename.ui.spec.ts', 'recruitment-demand.ui.spec.ts', 'demand-history.ui.spec.ts', 'local-recruitment-demand.ui.spec.ts'], workers: 1, retries: 0, reporter: 'list',
  outputDir: './test-results/demand-rename', use: { baseURL: 'http://127.0.0.1:5201', screenshot: 'only-on-failure' },
  webServer: { command: 'npm run dev -- --host 127.0.0.1 --port 5201 --strictPort', url: 'http://127.0.0.1:5201', reuseExistingServer: false, timeout: 90000 },
});
