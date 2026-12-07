/* Real isolated API/PG; only the existing preview's external DingTalk provider is fictional. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const net = require('node:net');
const { chromium, expect } = require('@playwright/test');
const web = path.resolve(__dirname, '../..');
const root = path.resolve(web, '..');
const meta = JSON.parse(fs.readFileSync(path.join(root, 'test-results/account-access-real-preview.json'), 'utf8'));
assert.equal(new URL(meta.url).origin, 'http://localhost:5180');
assert.equal(meta.owner, 'hrm-account-access-isolated-test');
assert.ok(['localhost', '127.0.0.1'].includes(new URL(meta.api).hostname));
assert.equal(new URL(meta.api).pathname, '/api/v1');
const output = path.join(root, 'test-results/account-security-real-browser');
fs.mkdirSync(output, { recursive: true });
const secrets = new Set();
function clean(value) {
  let text = String(value);
  for (const secret of secrets) text = text.split(secret).join('[redacted]');
  return text.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/g, '[redacted]');
}
async function screenshot(page, file) {
  await page.screenshot({ path: path.join(output, file), fullPage: true, mask: [page.locator('input[type="password"]')] });
}
async function localPage(browser, width, proof) {
  const context = await browser.newContext({ viewport: { width, height: 980 } });
  const page = await context.newPage();
  page.on('pageerror', error => proof.errors.push(clean(error.message)));
  page.on('console', message => { if (message.type() === 'error') proof.consoleErrors.push(clean(message.text().split('\n')[0].slice(0, 300))); });
  page.on('response', response => {
    if (response.url().includes('/api/v1/') && response.status() >= 400)
      proof.failedHttp.push({ path: new URL(response.url()).pathname, status: response.status() });
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && !['localhost', '127.0.0.1'].includes(url.hostname)) {
      proof.external.push(url.origin); return route.abort();
    }
    return route.continue();
  });
  return { page, context };
}
function response(page, path) {
  return page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith(path));
}
async function quickLogin(page, employeeNo, name, target) {
  await page.goto(`http://localhost:5180/login?redirect=${encodeURIComponent(target)}`);
  await page.getByTestId('preview-account').click();
  await page.getByRole('option', { name: `${name} (${employeeNo})`, exact: true }).click();
  const login = response(page, '/auth/test-login');
  await page.getByTestId('preview-login').click();
  assert.equal((await login).status(), 200);
  await expect(page).toHaveURL(url => url.pathname === target, { timeout: 15000 });
}
async function passwordLogin(page, password) {
  await page.goto('http://localhost:5181/login?redirect=/change-password');
  await page.getByTestId('password-login-toggle').click();
  await page.getByTestId('login-employee-no').fill(meta.fixtures.employeeNumber);
  await page.getByTestId('login-password').fill(password);
  const login = response(page, '/auth/login');
  await page.getByTestId('login-submit').click();
  assert.equal((await login).status(), 200);
  await expect(page).toHaveURL(url => url.pathname === '/change-password', { timeout: 15000 });
}
async function me(page) {
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const res = await page.request.get(`${meta.api}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status(), 200);
  return (await res.json()).data;
}
let ownedVite, browser, activePage, activeProof;
async function run() {
  // One temporary frontend config variant, using the same existing isolated API and database.
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(5181, '127.0.0.1', () => probe.close(resolve));
  });
  ownedVite = spawn(process.execPath, [path.join(web, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '5181', '--strictPort'], {
    cwd: web, env: { ...process.env, VITE_PREVIEW_MODE: 'false', VITE_DEV_PROXY_TARGET: new URL(meta.api).origin },
    stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  });
  const startupErrors = [];
  ownedVite.stderr.on('data', chunk => startupErrors.push(clean(chunk)));
  let ready = false;
  for (let attempt = 0; attempt < 80 && ownedVite.exitCode === null; attempt++) {
    try { if ((await fetch('http://localhost:5181/login')).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(ready, true, `owned formal-UI preview unavailable: ${startupErrors.join('').slice(0, 400)}`);
  browser = await chromium.launch({ headless: true });
  for (const width of process.argv.includes('--desktop-only') ? [1440] : [1440, 390]) {
    const proof = { width, externalProvider: 'fictional DingTalk only', formalUi: 'owned Vite 5181; same actual API/PG',
      errors: [], consoleErrors: [], failedHttp: [], expectedAuthRejections: [], external: [], scenarios: [] };
    activeProof = proof;
    const hr = await localPage(browser, width, proof);
    activePage = hr.page;
    await quickLogin(hr.page, meta.fixtures.hrNumber, '虚构账号HR', '/users');
    await hr.page.getByRole('button', { name: '虚构账号EMP的更多操作', exact: true }).filter({ visible: true }).click();
    await hr.page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
    const dialog = hr.page.getByRole('dialog', { name: '人员设置', exact: true });
    const panel = dialog.getByRole('region', { name: '员工账号管理', exact: true });
    async function refreshPanel() {
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(dialog).not.toBeVisible();
      const settings = hr.page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true });
      if (!await settings.count()) await hr.page.getByRole('button', { name: '虚构账号EMP的更多操作', exact: true }).filter({ visible: true }).click();
      await settings.click();
      await expect(panel.locator('.account-facts')).toBeVisible();
    }
    async function enable() {
      await refreshPanel();
      await expect(panel.locator('.account-facts')).toBeVisible();
      if (await panel.getByRole('button', { name: '暂停正式登录', exact: true }).count()) return;
      await panel.getByRole('button', { name: '恢复正式登录', exact: true }).click();
      await panel.getByRole('button', { name: '恢复正式登录', exact: true }).click();
      await expect(panel.getByRole('button', { name: '暂停正式登录', exact: true })).toBeVisible();
    }
    async function pause() {
      await refreshPanel();
      await expect(panel.locator('.account-facts')).toBeVisible();
      if (await panel.getByRole('button', { name: '恢复正式登录', exact: true }).count()) return;
      await panel.getByRole('button', { name: '暂停正式登录', exact: true }).click();
      await panel.getByRole('textbox').fill('虚构账号安全验收暂停，保留本人密码');
      await panel.getByRole('button', { name: '暂停正式登录', exact: true }).click();
      await expect(panel.getByRole('button', { name: '恢复正式登录', exact: true })).toBeVisible();
    }
    const contexts = [];
    try {
      await enable();
      const employee = await localPage(browser, width, proof); contexts.push(employee.context); activePage = employee.page;
      await quickLogin(employee.page, meta.fixtures.employeeNumber, '虚构账号EMP', '/change-password');
      const fresh = await me(employee.page);
      assert.equal(fresh.loginMode, 'formal'); assert.equal(fresh.authMethod, 'dingtalk'); assert.equal(fresh.credentialSetupAllowed, true);
      const password = `Fresh-${randomBytes(18).toString('base64url')}`; secrets.add(password);
      const fields = employee.page.locator('input[type="password"]');
      await expect(fields).toHaveCount(2);
      await fields.nth(0).fill(password); await fields.nth(1).fill(password);
      const saved = response(employee.page, '/auth/change-password');
      await employee.page.getByRole('button', { name: '保存本人密码', exact: true }).click();
      const savedResponse = await saved;
      assert.equal(savedResponse.status(), 200);
      const savedBody = await savedResponse.json();
      proof.passwordSave = { code: savedBody.code, message: clean(savedBody.message ?? ''), tokenPresent: Boolean(savedBody.data?.token),
        userPresent: Boolean(savedBody.data?.user), loginMode: savedBody.data?.user?.loginMode, authMethod: savedBody.data?.user?.authMethod };
      assert.equal(savedBody.code, 0);
      await expect(employee.page).toHaveURL(url => url.pathname === '/dashboard', { timeout: 15000 });
      proof.scenarios.push('fresh own DingTalk proof submitted random personal password through actual form');
      await employee.page.goto('http://localhost:5180/change-password');
      await expect(employee.page.getByText('本人密码：已设置。', { exact: false })).toBeVisible();
      await screenshot(employee.page, `personal-password-${width}.png`);
      await employee.context.close(); contexts.pop();

      const formal = await localPage(browser, width, proof); contexts.push(formal.context); activePage = formal.page;
      await passwordLogin(formal.page, password);
      const formalUser = await me(formal.page);
      assert.equal(formalUser.loginMode, 'formal'); assert.equal(formalUser.authMethod, 'password');
      assert.equal(formalUser.personalPasswordConfigured, true);
      await expect(formal.page.getByText('当前本人密码', { exact: true })).toBeVisible();
      const priorToken = await formal.page.evaluate(() => localStorage.getItem('token'));
      proof.scenarios.push('ordinary actual password login returned formal/password session');
      await pause();
      const stale = await formal.page.request.get(`${meta.api}/auth/me`, { headers: { Authorization: `Bearer ${priorToken}` } });
      assert.equal(stale.status(), 401);
      proof.expectedAuthRejections.push({ method: 'GET', path: '/auth/me', status: 401, reason: 'prior formal session revoked by HR pause; direct HTTP negative proof' });
      await formal.context.close(); contexts.pop();

      const testing = await localPage(browser, width, proof); contexts.push(testing.context); activePage = testing.page;
      await passwordLogin(testing.page, '0000');
      const testUser = await me(testing.page);
      assert.equal(testUser.loginMode, 'test'); assert.equal(testUser.authMethod, 'test_password');
      assert.equal(testUser.canManageEmployeeAccounts, false);
      await expect(testing.page.getByText('当前为测试登录', { exact: true })).toBeVisible();
      await expect(testing.page.getByRole('button', { name: '保存本人密码', exact: true })).toHaveCount(0);
      await expect(testing.page.locator('input[type="password"]')).toHaveCount(0);
      await screenshot(testing.page, `test-session-${width}.png`);
      proof.scenarios.push('0000 real password login is test; no credential form or save control');
      await testing.context.close(); contexts.pop();

      await enable();
      const restored = await localPage(browser, width, proof); contexts.push(restored.context); activePage = restored.page;
      await passwordLogin(restored.page, password);
      const restoredUser = await me(restored.page);
      assert.equal(restoredUser.loginMode, 'formal'); assert.equal(restoredUser.authMethod, 'password');
      await expect(restored.page.getByText('当前本人密码', { exact: true })).toBeVisible();
      await screenshot(restored.page, `restored-password-${width}.png`);
      proof.scenarios.push('HR restore reuses the same personal password through actual ordinary login form');
      await restored.context.close(); contexts.pop();
      await pause();
      proof.scenarios.push('fixture returned to paused; personal password retained');
      activePage = hr.page;
      await expect(hr.page.locator('.el-message--error')).toHaveCount(0);
      assert.deepEqual(proof.errors, []); assert.deepEqual(proof.consoleErrors, []);
      assert.deepEqual(proof.failedHttp, []); assert.deepEqual(proof.external, []);
      fs.writeFileSync(path.join(output, `proof-${width}.json`), JSON.stringify(proof, null, 2));
      console.log(`PASS real employee account security ${width}px; random password kept in memory; expected stale-session HTTP401 separated`);
    } catch (error) {
      if (activePage && !activePage.isClosed()) {
        await screenshot(activePage, `failure-${width}.png`).catch(() => {});
        proof.localErrors = (await activePage.locator('.form-error,.el-form-item__error,.el-message').allTextContents()).map(clean);
      }
      throw error;
    } finally {
      // Only the named fictional fixture is touched; restore its starting paused state on success or failure.
      await pause().catch(error => { proof.errors.push(`fixture pause recovery: ${clean(error.message)}`); });
      const hrToken = await hr.page.evaluate(() => localStorage.getItem('token'));
      const headers = { Authorization: `Bearer ${hrToken}` };
      const accountRead = await hr.page.request.get(`${meta.api}/users/${meta.fixtures.employeeId}/account-access`, { headers });
      assert.equal(accountRead.status(), 200);
      const account = (await accountRead.json()).data;
      if (account.state !== 'paused') {
        const cleanup = await hr.page.request.patch(`${meta.api}/users/${meta.fixtures.employeeId}/account-access`, {
          headers, data: { state: 'paused', version: account.version, reason: '虚构账号安全专项结束，恢复暂停' },
        });
        assert.equal(cleanup.status(), 200);
        proof.fixtureCleanupUsedApi = true;
      }
      const finalRead = await hr.page.request.get(`${meta.api}/users/${meta.fixtures.employeeId}/account-access`, { headers });
      assert.equal(finalRead.status(), 200); assert.equal((await finalRead.json()).data.state, 'paused');
      proof.finalState = 'paused';
      fs.writeFileSync(path.join(output, `proof-${width}.json`), JSON.stringify(proof, null, 2));
      for (const context of contexts) await context.close();
      if (!proof.errors.length && !proof.consoleErrors.length && !proof.failedHttp.length) await hr.context.close();
    }
  }
}
run().catch(async error => {
  if (activePage && !activePage.isClosed()) await screenshot(activePage, 'failure.png').catch(() => {});
  fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ ...activeProof, failure: clean(error.message) }, null, 2));
  console.error(error.name, clean(error.message)); process.exitCode = 1;
}).finally(async () => {
  await browser?.close();
  if (ownedVite && ownedVite.exitCode === null) ownedVite.kill();
  secrets.clear();
});
