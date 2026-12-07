import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:5299';

export default defineConfig({
  testDir: './e2e/preview',
  testMatch: 'payslips-ui.spec.ts',
  workers: 1,
  reporter: 'list',
  use: { baseURL },
  webServer: { command: 'npm run dev -- --host 127.0.0.1 --port 5299 --strictPort', url: baseURL },
});
