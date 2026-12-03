import {defineConfig} from '@playwright/test';
process.env.HRM_INBOX_FIXTURE_PREVIEW='true';
export default defineConfig({testDir:'./e2e/preview',testMatch:'recruitment-inbox.spec.ts',workers:1,retries:0,timeout:60000,reporter:'list',outputDir:'../test-results/inbox-real',use:{baseURL:'http://127.0.0.1:25236',viewport:{width:1440,height:900},screenshot:'only-on-failure',trace:'off'}});
