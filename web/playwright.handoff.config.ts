import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: /handoff-.*\.ui\.spec\.ts/, fullyParallel: false, workers: 1,
  retries: 0, timeout: 60000, expect: { timeout: 15000 },
  reporter: [['list'], ['json', { outputFile: '../test-results/handoff-correctness/results.json' }]],
  outputDir: `../test-results/handoff-correctness/artifacts-${Date.now()}`,
  use: { baseURL: 'http://127.0.0.1:18606', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
});
