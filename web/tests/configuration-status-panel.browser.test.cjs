// Real Vue/Element Plus rendering with fictional HTTP responses, not backend acceptance.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');
const { expect } = require('@playwright/test');
let server, browser, origin;
before(async () => {
  const [{ createServer }, vue] = await Promise.all([import('vite'), import('@vitejs/plugin-vue')]);
  const root = path.resolve(__dirname, '..');
  server = await createServer({ configFile: false, root, plugins: [vue.default()],
    resolve: { alias: { '@': path.join(root, 'src') } }, logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 } });
  await server.listen(); origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await server?.close(); });

const row = (id, extra = {}) => ({ id, enabled: false, fields: [{ label: '虚构凭据', state: 'missing' }],
  verification: 'untested', verifiedAt: null, revision: 0, appliedRevision: 0, ...extra });
const statuses = () => [
  row('dingtalk-login', { enabled: true, revision: 1, appliedRevision: 1, verification: 'passed', testKind: 'connection',
    verifiedAt: '2026-12-05T01:02:00Z', fields: [{ label: 'AppKey', state: 'present' }] }),
  row('dingtalk-notifications'),
  row('dingtalk-calendar', { enabled: true, revision: 5, appliedRevision: 3, verification: 'passed',
    verifiedAt: '2026-12-05T01:02:00Z', fields: [{ label: 'AppKey', state: 'present' }] }),
  row('recruitment-demand'), row('recruitment-mail'), row('ai-resume'),
  row('ai-progress-kimi'), row('ai-progress-deepseek'), row('ai-progress-qwen'),
  row('payroll-attendance', { enabled: null, verification: 'unknown' }), row('payroll-access'),
];
async function pageFor(t, options = {}) {
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage(), calls = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => { localStorage.setItem('token', 'fictional-status-token'); localStorage.setItem('expiresAt', String(Date.now() + 3600000)); });
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), p = new URL(request.url()).pathname.replace('/api/v1', '');
    calls.push({ method: request.method(), path: p });
    let data = [];
    if (p === '/auth/me') data = { id: 'fictional-admin', name: '虚构管理员', sysRole: options.role ?? 'system_admin', isAssessorOnly: false, payrollAccess: { enabled: false, subjects: [] } };
    if (p === '/system/configuration-status') {
      const result = options.read ? await options.read() : statuses();
      if (result === 'fail') { await route.fulfill({ status: 503, json: { message: 'fictional outage' } }); return; }
      data = result;
    }
    if (p.includes('dingtalk-notification')) data = { available: true, enabled: false, effectiveEnabled: false };
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto(`${origin}system${options.query ?? ''}`);
  return { page, calls, errors, panel: page.getByRole('region', { name: '配置总览', exact: true }) };
}

test('B overview: four compact groups, expandable details and readable 1440/1024/390 layouts', async t => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    const { page, panel, calls, errors } = await pageFor(t, { viewport });
    await expect(panel.locator('.configuration-row')).toHaveCount(11);
    for (const name of ['钉钉连接', '招聘接入', 'AI 能力', '薪酬设置']) await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(page.getByText('能力清单', { exact: true })).toHaveCount(0);
    assert.ok(await page.getByRole('heading', { name: '系统概览', exact: true }).count() <= 1);
    const calendar = panel.locator('#config-dingtalk-calendar');
    await expect(calendar).toContainText('待应用');
    await expect(calendar.locator('details')).not.toHaveAttribute('open');
    await calendar.getByText('配置明细', { exact: true }).click();
    await expect(calendar.locator('details')).toHaveAttribute('open', '');
    await expect(calendar).toContainText('AppKey：已填写');
    await expect(calendar.getByRole('link', { name: '查看与配置' })).toHaveAttribute('href', /system\/configurations\/dingtalk-calendar/);
    await expect(calendar.getByRole('link', { name: '查看与配置' })).not.toHaveAttribute('target', '_blank');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(await panel.evaluate(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), small = [];
      while (walker.nextNode()) {
        const node = walker.currentNode, parent = node.parentElement;
        if (!node.textContent.trim() || !parent?.checkVisibility()) continue;
        const fontSize = Number.parseFloat(getComputedStyle(parent).fontSize);
        if (fontSize < 12) small.push({ text: node.textContent, fontSize });
      }
      return small;
    }), []);
    assert.deepEqual(errors, []);
    assert.ok(calls.every(call => call.method === 'GET'));
    const screenshot = path.join(os.tmpdir(), `hrm-configuration-b-${process.pid}-${viewport.width}.png`);
    await page.screenshot({ path: screenshot, fullPage: true });
    t.diagnostic(screenshot);
  }
});

test('B overview: pending/application/optional filters and keyword search use the same statuses', async t => {
  const { panel } = await pageFor(t);
  await expect(panel.locator('.configuration-row')).toHaveCount(11);
  await panel.getByRole('radiogroup').getByText('需处理', { exact: true }).click();
  await expect(panel.getByRole('radio', { name: '需处理', exact: true })).toBeChecked();
  await expect(panel.locator('.configuration-row')).toHaveCount(2);
  await expect(panel.locator('#config-dingtalk-calendar')).toBeVisible();
  await expect(panel.locator('#config-payroll-attendance')).toBeVisible();
  await panel.getByRole('radiogroup').getByText('待应用', { exact: true }).click();
  await expect(panel.locator('.configuration-row')).toHaveCount(1);
  await panel.getByRole('radiogroup').getByText('未启用', { exact: true }).click();
  await expect(panel.locator('.configuration-row')).toHaveCount(8);
  await panel.getByRole('textbox', { name: '搜索配置项目' }).fill('DeepSeek');
  await expect(panel.locator('.configuration-row')).toHaveCount(1);
  await expect(panel.locator('#config-ai-progress-deepseek')).toBeVisible();
  await panel.getByRole('textbox', { name: '搜索配置项目' }).fill('不存在的项目');
  await expect(panel.getByText('没有匹配的配置项目。', { exact: true })).toBeVisible();
});

test('B overview: configuration query still locates the requested row and opens only its details', async t => {
  const { panel } = await pageFor(t, { query: '?configuration=payroll-access' });
  await expect(panel.locator('#config-payroll-access')).toHaveClass(/is-selected/);
  await expect(panel.locator('#config-payroll-access details')).toHaveAttribute('open', '');
  await expect(panel.locator('details[open]')).toHaveCount(1);
});

test('B overview: failed reads clear stale summaries and refresh recovers without writes', async t => {
  let attempts = 0;
  const { panel, calls, errors } = await pageFor(t, { read: () => ++attempts === 2 ? 'fail' : statuses() });
  await expect(panel.locator('.configuration-row')).toHaveCount(11);
  await panel.getByRole('button', { name: '刷新配置状态' }).click();
  await expect(panel.getByRole('alert')).toContainText('暂时无法读取配置状态');
  await expect(panel.locator('.configuration-row')).toHaveCount(0);
  await expect(panel.getByText(/个需处理/)).toHaveCount(0);
  await panel.getByRole('button', { name: '刷新配置状态' }).click();
  await expect(panel.locator('.configuration-row')).toHaveCount(11);
  assert.equal(attempts, 3); assert.deepEqual(errors, []);
  assert.ok(calls.every(call => call.method === 'GET'));
});

test('B overview: HR retains the read-only explanation and does not request admin configuration status', async t => {
  const { panel, calls } = await pageFor(t, { role: 'hr' });
  await expect(panel).toContainText('由系统管理员查看');
  await expect(panel.locator('.configuration-row')).toHaveCount(0);
  assert.ok(!calls.some(call => call.path === '/system/configuration-status'));
});
