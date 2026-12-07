/* Standalone task preview only; real isolated API is started by account-access.integration.cjs --serve. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const meta = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../..', 'test-results/account-access-real-preview.json'), 'utf8'));
assert.equal(new URL(meta.url).origin, 'http://localhost:5180');
assert.equal(meta.owner, 'hrm-account-access-isolated-test');
const output = path.resolve(__dirname, '../../..', 'test-results/account-access-real-browser');
fs.mkdirSync(output, { recursive: true });
let lastPage;
let lastDiagnostics;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 980 } });
      const page = await context.newPage(), errors = [], external = [], consoleErrors = [], failedHttp = []; lastPage = page;
      lastDiagnostics = { width, errors, external, consoleErrors, failedHttp };
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() !== 'error') return;
        consoleErrors.push(message.text().split('\n')[0].slice(0, 300)
          .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
          .replace(/[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/g, '[redacted]'));
      });
      page.on('response', response => {
        if (response.url().includes('/api/v1/') && response.status() >= 400)
          failedHttp.push({ path: new URL(response.url()).pathname, status: response.status() });
      });
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (['http:', 'https:'].includes(url.protocol) && !['localhost', '127.0.0.1'].includes(url.hostname)) {
          external.push(url.origin); return route.abort();
        }
        return route.continue();
      });
      await page.goto(meta.url);
      await expect(page.getByRole('combobox', { name: '预览身份' })).toBeVisible();
      await page.getByTestId('preview-account').click();
      await page.getByRole('option', { name: `虚构账号HR (${meta.fixtures.hrNumber})`, exact: true }).click();
      const loginResponse = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/auth/test-login'));
      await page.getByTestId('preview-login').click();
      assert.equal((await loginResponse).status(), 200);
      await expect(page).toHaveURL(url => url.pathname === '/users', { timeout: 15000 });
      await page.getByRole('button', { name: '虚构账号EMP的更多操作', exact: true }).filter({ visible: true }).click();
      await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
      const dialog = page.getByRole('dialog', { name: '人员设置', exact: true });
      const panel = dialog.getByRole('region', { name: '员工账号管理', exact: true });
      await expect(panel.getByRole('button', { name: '恢复正式登录', exact: true })).toBeVisible();
      await panel.getByRole('button', { name: '恢复正式登录', exact: true }).click();
      await panel.getByRole('button', { name: '恢复正式登录', exact: true }).click();
      await expect(panel.getByRole('button', { name: '暂停正式登录', exact: true })).toBeVisible();
      await expect(panel).toContainText('已设置');
      await expect(page.locator('.el-message--error')).toHaveCount(0);
      await page.screenshot({ path: path.join(output, `account-${width}.png`), fullPage: true });
      await panel.getByRole('button', { name: '暂停正式登录', exact: true }).click();
      await panel.getByRole('textbox').fill('虚构页面验收暂停，保留本人密码');
      await panel.getByRole('button', { name: '暂停正式登录', exact: true }).click();
      await expect(panel.getByRole('button', { name: '恢复正式登录', exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await page.getByRole('button', { name: '测试来源', exact: true }).click();
      const sourceDialog = page.getByRole('dialog', { name: '测试来源', exact: true });
      await expect(sourceDialog.getByRole('button', { name: '来源详情', exact: true }).filter({ visible: true }).first()).toBeVisible();
      await sourceDialog.getByRole('button', { name: '来源详情', exact: true }).filter({ visible: true }).first().click();
      await expect(sourceDialog.getByRole('region', { name: '来源详情', exact: true })).toContainText('创建 · 测试登录');
      await page.screenshot({ path: path.join(output, `source-${width}.png`), fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2), false);
      assert.deepEqual(errors, []); assert.deepEqual(external, []);
      assert.deepEqual(failedHttp, [], 'isolated role path must not issue failing API requests');
      assert.deepEqual(consoleErrors, [], 'Vue/global console errors must be resolved');
      await expect(page.locator('.el-message--error')).toHaveCount(0);
      await context.close();
      console.log(`PASS real isolated account/source UI ${width}px, no script/console errors, failed API requests, error toasts or external requests`);
    }
  } catch (error) {
    if (lastPage && !lastPage.isClosed()) {
      await lastPage.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
      const diagnostics = { ...lastDiagnostics, pathname: new URL(lastPage.url()).pathname };
      fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify(diagnostics, null, 2));
      console.error(JSON.stringify(diagnostics));
    }
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error.name, error.message); process.exitCode = 1; });
