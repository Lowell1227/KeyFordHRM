// Real Vue/Element Plus UI against fictional HTTP responses; not backend/business acceptance.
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

async function pageFor(t, options = {}) {
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage(), calls = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const user = { id: 'fictional-manager', name: '虚构专员', employeeNo: 'FICTIONAL', sysRole: 'hr_user',
    loginMode: 'formal', authMethod: 'password', accountAccessState: 'enabled', personalPasswordConfigured: true,
    canManageEmployeeAccounts: true, isAssessorOnly: false, canViewAll: false,
    payrollAccess: { enabled: false, subjects: [] }, ...options.user };
  const employee = { id: 'fictional-person', name: '虚构员工', employeeNo: 'FICTIONAL-2', status: 'active',
    deptName: '虚构部门', position: '虚构岗位', employmentType: 'full_time', sysRole: 'employee', isAssessorOnly: false,
    canViewAll: false, accountAccessState: 'pending', hrCapabilities: [], ...options.employee };
  const supervisor = { ...employee, id: 'fictional-supervisor', employeeNo: 'MGR-F', name: '虚构主管' };
  const account = { state: 'pending', version: 3, personalPasswordConfigured: true, bindingState: 'enabled', events: [
    { id: 'fictional-initialization', action: 'initialize_employee_account_delivery', operatorName: '虚构管理员',
      createdAt: '2026-12-07T01:00:00Z', reason: '虚构初始开通范围核对', fromState: 'enabled', toState: 'pending' },
  ], ...options.account };
  const archiveRequest = { id: 'dddd1111-1111-4111-8111-111111111111', userId: employee.id,
    employeeName: employee.name, employeeNo: employee.employeeNo, sourceType: 'manual_archive_change', intakeType: null,
    onboardingStatus: null, recordStatus: 'submitted', profileReviewStatus: 'rejected', performanceReviewStatus: 'not_required',
    validationErrors: [], baseValue: { profile: { education: '专科' } }, proposedValue: { profile: { education: '本科' } },
    changedFields: ['profile.education'], events: [], requestVersion: 1, rejectedReason: '虚构退回核对原因',
    createdAt: '2026-12-07T01:00:00Z', updatedAt: '2026-12-07T01:00:00Z', canResume: false, canCancel: false };
  await page.addInitScript(required => { localStorage.setItem('token', 'fictional-token'); localStorage.setItem('expiresAt', String(Date.now() + 3600000)); localStorage.setItem('passwordChangeRequired', String(required)); }, options.oldPasswordChangeRequired === true);
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), url = new URL(request.url()), p = url.pathname.replace('/api/v1', '');
    calls.push({ method: request.method(), path: p, query: url.searchParams, body: request.postDataJSON() });
    let data = [];
    if (p === '/auth/me') data = user;
    if (p === '/auth/dingtalk/config') data = options.dingtalkEnabled
      ? { enabled: true, appKey: 'fictional-login-app', corpId: 'fictional-corp', redirectUri: new URL('/auth/callback', origin).href }
      : { enabled: false };
    if (p === '/users') data = { items: [{ ...employee, accountAccessState: account.state,
      ...(url.searchParams.get('archived') === 'true' ? { status: 'resigned', archivedAt: '2026-12-01' } : {}),
      ...(url.searchParams.get('cancelledOnboarding') === 'true' ? { status: 'pending_entry', cancelledOnboardingId: archiveRequest.id } : {}),
    }], total: 1, page: 1, pageSize: 20 };
    if (p === '/users' && url.searchParams.get('pageSize') === '50') data = { items: [employee, supervisor], total: 2, page: 1, pageSize: 50 };
    if (p === '/users/fictional-supervisor') data = supervisor;
    if (p === '/users/fictional-person' && request.method() === 'GET') data = employee;
    if (p === '/users/fictional-person/settings') { Object.assign(employee, request.postDataJSON()); data = employee; }
    if (p === '/employee-archives/fictional-person/performance-manager-review') { employee.directManagerId = request.postDataJSON().managerId; data = archiveRequest; }
    if (p === '/employee-archives/applications/list') data = { items: [archiveRequest], total: 1, page: 1, pageSize: 100 };
    if (p === `/employee-archives/applications/${archiveRequest.id}`) data = archiveRequest;
    if (p === '/employee-account-sources') data = { page: Number(url.searchParams.get('page')), pageSize: 20, total: 41,
      items: [{ id: 'fictional-source', tableName: 'talent_candidates', entityId: 'fictional-talent', generation: 1,
        createdLoginMode: url.searchParams.get('createdLoginMode') === 'unknown' ? 'unknown' : 'test',
        createdAt: '2026-12-07T01:00:00Z', lastLoginMode: 'formal', lastChangedAt: '2026-12-07T02:00:00Z',
        hasTestMutation: true, testMutationCount: 2, deletedAt: null }] };
    if (p === '/employee-account-sources/fictional-source/events') data = { total: 1, page: 1, pageSize: 20,
      items: [{ id: 'fictional-event', operation: 'insert', loginMode: 'test', authMethod: 'test_password',
        actorUserId: 'fictional-test-account', occurredAt: '2026-12-07T01:00:00Z', generation: 1 }] };
    if (p.endsWith('/account-access')) {
      if (request.method() === 'PATCH') {
        const body = request.postDataJSON(), prior = account.state;
        assert.equal(body.version, account.version);
        account.state = body.state; account.version++;
        account.events.unshift({ id: String(account.version), action: body.state, operatorName: '虚构专员',
          createdAt: '2026-12-07T01:00:00Z', reason: body.reason, fromState: prior, toState: body.state });
      }
      data = account;
    }
    if (p.endsWith('/account-password-reset')) {
      const body = request.postDataJSON(); assert.equal(body.version, account.version);
      account.personalPasswordConfigured = false; account.version++; data = account;
    }
    if (p.endsWith('/dingtalk-binding/preview')) data = {
      proof: 'fictional-proof', expiresAt: new Date(Date.now() + 300000).toISOString(), name: '虚构员工', employeeName: '虚构员工',
      mobileMasked: '138****0000', phoneComparison: 'matched', nameMatches: true, simulation: true, ...options.bindingPreview,
    };
    if (p.endsWith('/dingtalk-binding/confirm')) {
      account.state = 'enabled'; account.bindingState = 'enabled'; account.version++;
      data = { state: account.state, version: account.version };
    }
    if (p === '/auth/change-password') data = { token: 'fictional-rotated', expiresIn: 3600, passwordChangeRequired: false,
      user: { ...user, authMethod: 'password', personalPasswordConfigured: true } };
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto(`${origin}${options.path ?? 'users'}`);
  return { page, user, employee, account, archiveRequest, calls, errors };
}

for (const width of [1440, 1024, 390]) {
  test(`dedicated manager ${width}: minimal directory, account lifecycle, audit and status filter`, async t => {
    const { page, calls, account, errors } = await pageFor(t, { viewport: { width, height: 900 } });
    await expect(page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true })).toBeVisible();
    assert.equal(calls.some(call => call.path.startsWith('/departments')), false);
    assert.equal(calls.some(call => call.path === '/positions'), false, 'account-only directory must not mount unauthorized archive editors');
    await expect(page.getByRole('button', { name: '导出花名册', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '查看档案', exact: true })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: '部门', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
    const dialog = page.getByRole('dialog', { name: '人员设置', exact: true });
    const panel = dialog.getByRole('region', { name: '员工账号管理', exact: true });
    await expect(panel).toContainText('未开通');
    await expect(dialog.getByRole('combobox', { name: '系统权限', exact: true })).toHaveCount(0);
    await expect(dialog.getByText('绩效直属上级', { exact: true })).toHaveCount(0);
    await panel.getByRole('button', { name: '开通正式登录', exact: true }).click();
    await panel.getByRole('button', { name: '开通正式登录', exact: true }).click();
    await expect(panel).toContainText('已开通');
    await expect(panel.getByRole('button', { name: '暂停正式登录', exact: true })).toBeVisible();
    assert.equal(account.personalPasswordConfigured, true);
    await panel.getByRole('button', { name: '暂停正式登录', exact: true }).click();
    await panel.getByRole('textbox').fill('虚构员工申请暂停');
    await panel.getByRole('button', { name: '暂停正式登录', exact: true }).click();
    await expect(panel).toContainText('已暂停');
    assert.equal(account.personalPasswordConfigured, true);
    await panel.getByRole('button', { name: '恢复正式登录', exact: true }).click();
    await panel.getByRole('button', { name: '恢复正式登录', exact: true }).click();
    await expect(panel.getByRole('button', { name: '暂停正式登录', exact: true })).toBeVisible();
    assert.equal(account.personalPasswordConfigured, true);
    await panel.getByRole('button', { name: '重置本人密码', exact: true }).click();
    await panel.getByRole('button', { name: '清除本人密码', exact: true }).click();
    await expect(panel.getByText('请填写重置原因', { exact: true })).toBeVisible();
    assert.equal(calls.filter(call => call.path.endsWith('account-password-reset')).length, 0);
    await panel.getByRole('textbox').fill('虚构员工申请本人重设');
    await panel.getByRole('button', { name: '清除本人密码', exact: true }).click();
    await expect(panel).toContainText('未设置');
    assert.equal(account.state, 'enabled');
    await expect(page.locator('.el-message')).toHaveCount(0);
    const screenshot = path.join(os.tmpdir(), `hrm-account-access-${process.pid}-${width}.png`);
    await page.screenshot({ path: screenshot, fullPage: true }); t.diagnostic(screenshot);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await page.locator('.el-select').filter({ has: page.getByRole('combobox', { name: '账号状态', exact: true }) }).click();
    await page.getByRole('option', { name: '已暂停', exact: true }).click();
    await page.getByRole('button', { name: '查询', exact: true }).click();
    await expect.poll(() => calls.filter(call => call.path === '/users').at(-1)?.query.get('accountAccessState')).toBe('paused');
    await page.getByRole('button', { name: '测试来源', exact: true }).click();
    const sources = page.getByRole('dialog', { name: '测试来源', exact: true });
    await expect(sources.getByRole('button', { name: '来源详情', exact: true }).filter({ visible: true })).toBeVisible();
    assert.equal(calls.filter(call => call.path === '/employee-account-sources').at(-1).query.get('createdLoginMode'), 'test');
    await sources.getByRole('button', { name: '来源详情', exact: true }).filter({ visible: true }).click();
    const details = sources.getByRole('region', { name: '来源详情', exact: true });
    await expect(details).toContainText('创建来源：测试登录；最近来源：正式登录');
    await expect(details).toContainText('使用账号：fictional-test-account');
    await expect(details).toContainText('登录方式：测试密码');
    await sources.locator('.el-select').filter({ has: page.getByRole('combobox', { name: '来源筛选', exact: true }) }).click();
    await page.getByRole('option', { name: '含测试修改', exact: true }).click();
    await expect.poll(() => calls.filter(call => call.path === '/employee-account-sources').at(-1)?.query.get('hasTestMutation')).toBe('true');
    await sources.getByRole('button', { name: '下一页', exact: true }).click();
    await expect.poll(() => calls.filter(call => call.path === '/employee-account-sources').at(-1)?.query.get('page')).toBe('2');
    await expect(sources.getByRole('button', { name: '来源详情', exact: true }).filter({ visible: true })).toBeVisible();
    assert.equal(await sources.getByRole('button', { name: /删除|清理|转正式/ }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const sourceScreenshot = path.join(os.tmpdir(), `hrm-account-sources-${process.pid}-${width}.png`);
    await page.screenshot({ path: sourceScreenshot, fullPage: true }); t.diagnostic(sourceScreenshot);
    assert.deepEqual(errors, []);
    assert.equal(calls.some(call => call.path.startsWith('/employee-archives') || call.path.startsWith('/departments')), false);
  });

  test(`active default ${width}: first query, explicit all tab and reset preserve selected scope`, async t => {
    const { page, calls, errors } = await pageFor(t, { viewport: { width, height: width === 390 ? 844 : width === 1024 ? 768 : 900 } });
    await expect(page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true })).toBeVisible();
    const requests = () => calls.filter(call => call.path === '/users');
    assert.equal(requests()[0].query.get('status'), 'active');
    assert.equal(requests()[0].query.get('includeResigned'), null);
    const active = page.getByRole('tab', { name: '在职', exact: true });
    const all = page.getByRole('tab', { name: '全部', exact: true });
    await expect(active).toHaveAttribute('aria-selected', 'true');
    await page.getByPlaceholder('搜索姓名、当前工号或历史工号').fill('虚构查询');
    await page.getByRole('button', { name: '查询', exact: true }).click();
    await expect.poll(() => requests().at(-1)?.query.get('keyword')).toBe('虚构查询');
    await page.getByRole('button', { name: '重置', exact: true }).click();
    await expect.poll(() => requests().at(-1)?.query.get('keyword')).toBe(null);
    assert.equal(requests().at(-1).query.get('status'), 'active');
    await expect(active).toHaveAttribute('aria-selected', 'true');
    await all.click();
    await expect.poll(() => requests().at(-1)?.query.get('includeResigned')).toBe('true');
    assert.equal(requests().at(-1).query.get('status'), null);
    await page.getByRole('button', { name: '重置', exact: true }).click();
    await expect(all).toHaveAttribute('aria-selected', 'true');
    assert.equal(requests().at(-1).query.get('status'), null);
    await active.click();
    await expect.poll(() => requests().at(-1)?.query.get('status')).toBe('active');
    await expect(page.getByRole('tab', { name: '已离职', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
    const panel = page.getByRole('region', { name: '员工账号管理', exact: true });
    await expect(panel).toContainText('未开通');
    await expect(panel).not.toContainText('待交付测试');
    await expect(panel).toContainText('调整初始开通范围');
    await expect(page.locator('.el-message--error')).toHaveCount(0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(calls.every(call => call.method === 'GET'), true);
    assert.deepEqual(errors, []);
    const screenshot = path.join(os.tmpdir(), `hrm-account-active-${process.pid}-${width}.png`);
    await page.screenshot({ path: screenshot, fullPage: true }); t.diagnostic(screenshot);
  });

  test(`history and archive tasks ${width}: compact tabs, unchanged queries and deep link remain usable`, async t => {
    const { page, calls, errors, archiveRequest } = await pageFor(t, { viewport: { width, height: width === 390 ? 844 : width === 1024 ? 768 : 900 },
      user: { sysRole: 'hr', canManageEmployeeAccounts: false } });
    const users = () => calls.filter(call => call.path === '/users');
    await expect(page.getByRole('tab', { name: '在职', exact: true })).toHaveAttribute('aria-selected', 'true');
    assert.equal(users()[0].query.get('status'), 'active');
    const mainTabs = page.getByRole('tablist', { name: '员工档案分类', exact: true });
    await expect(mainTabs.getByRole('tab')).toHaveText(['全部', '在职', '试用期', '待入职', '已离职', '历史记录']);
    await mainTabs.getByRole('tab', { name: '历史记录', exact: true }).click();
    await expect.poll(() => users().at(-1)?.query.get('archived')).toBe('true');
    const historyTabs = page.getByRole('tablist', { name: '历史记录分类', exact: true });
    await expect(historyTabs.getByRole('tab', { name: '已归档员工', exact: true })).toHaveAttribute('aria-selected', 'true');
    await historyTabs.getByRole('tab', { name: '取消入职记录', exact: true }).click();
    await expect.poll(() => users().at(-1)?.query.get('cancelledOnboarding')).toBe('true');
    assert.equal(users().at(-1).query.get('status'), 'pending_entry');
    assert.equal(users().at(-1).query.get('archived'), null);
    await expect(mainTabs.getByRole('tab', { name: '历史记录', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('未实际入职，不计为离职', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '查看取消记录', exact: true }).filter({ visible: true })).toBeVisible();
    const historyScreenshot = path.join(os.tmpdir(), `hrm-account-history-${process.pid}-${width}.png`);
    await page.screenshot({ path: historyScreenshot, fullPage: true }); t.diagnostic(historyScreenshot);
    await page.getByRole('button', { name: '档案变更待办', exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === '/users' && url.searchParams.get('tab') === 'changes');
    await expect(page.getByRole('heading', { name: '档案变更待办', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '导出花名册', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '返回员工列表', exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === '/users' && !url.searchParams.has('tab'));
    await expect(mainTabs.getByRole('tab', { name: '在职', exact: true })).toHaveAttribute('aria-selected', 'true');
    assert.equal(users().at(-1).query.get('status'), 'active');
    await page.goto(`${origin}users?tab=changes&requestId=${archiveRequest.id}`);
    const detail = page.getByRole('dialog', { name: /办理详情/ });
    await expect(detail).toContainText('虚构员工');
    await expect(detail).toContainText('虚构退回核对原因');
    await detail.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(detail).not.toBeVisible();
    await expect(page).toHaveURL(url => url.searchParams.get('tab') === 'changes' && !url.searchParams.has('requestId'));
    await expect(page.getByRole('heading', { name: '档案变更待办', exact: true })).toBeVisible();
    await expect(page.locator('.el-message--error')).toHaveCount(0);
    assert.equal(calls.every(call => call.method === 'GET'), true);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const screenshot = path.join(os.tmpdir(), `hrm-account-tasks-${process.pid}-${width}.png`);
    await page.screenshot({ path: screenshot, fullPage: true }); t.diagnostic(screenshot);
  });
}

test('test-as-admin sees persistent source banner and cannot submit credentials', async t => {
  const { page, calls, errors } = await pageFor(t, { user: { sysRole: 'system_admin', loginMode: 'test',
    authMethod: 'test_password', accountAccessState: 'paused', canManageEmployeeAccounts: false }, oldPasswordChangeRequired: true });
  await expect(page.getByTestId('test-session-banner')).toContainText('同一系统的数据，操作会保存');
  await page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true }).click();
  await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
  const settings = page.getByRole('dialog', { name: '人员设置', exact: true });
  await expect(settings).toContainText('测试登录仅用于业务测试');
  await expect(settings.getByRole('combobox')).toHaveCount(0);
  await expect(settings.getByRole('button', { name: '保存权限', exact: true })).toHaveCount(0);
  await expect(settings.getByTestId('employee-account-manage-capability')).toHaveCount(0);
  await settings.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(settings).not.toBeVisible();
  await page.getByTestId('header-user-menu').click();
  await page.getByTestId('header-account-security').click();
  await expect(page.getByRole('heading', { name: '账号安全', exact: true })).toBeVisible();
  await expect(page.getByText('当前为测试登录', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '保存本人密码', exact: true })).toHaveCount(0);
  assert.equal(calls.some(call => call.method !== 'GET'), false);
  assert.deepEqual(errors, []);
});

test('performance save leaves permission draft untouched; failed permission save preserves input for retry', async t => {
  const { page, calls } = await pageFor(t, { user: { sysRole: 'system_admin' } });
  await page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true }).click();
  await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
  const dialog = page.getByRole('dialog', { name: '人员设置', exact: true });
  await dialog.getByRole('tab', { name: '系统权限', exact: true }).click();
  await dialog.locator('label.el-checkbox').filter({ hasText: '招聘查看' }).click();
  await dialog.getByRole('tab', { name: '绩效关系', exact: true }).click();
  await dialog.getByRole('combobox').click();
  await page.getByRole('option', { name: /虚构主管/ }).click();
  await expect(dialog.getByText('未保存：系统权限、绩效关系', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '保存绩效关系', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '保存绩效关系', exact: true })).toBeDisabled();
  assert.equal(calls.filter(c => c.method === 'POST' && c.path.endsWith('/performance-manager-review')).length, 1);
  assert.equal(calls.filter(c => c.method === 'PATCH').length, 0);
  await expect(dialog.getByText('未保存：系统权限', { exact: true })).toBeVisible();
  await dialog.getByRole('tab', { name: '系统权限', exact: true }).click();
  await page.route('**/users/fictional-person/settings', route => route.fulfill({ status: 409, json: { code: 409, message: '虚构资料已更新，请核对后重试' } }));
  await dialog.getByRole('button', { name: '保存权限', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('系统权限未保存');
  await expect(dialog.getByRole('checkbox', { name: '招聘查看', exact: true })).toBeChecked();
  await expect(dialog.getByText('未保存：系统权限', { exact: true })).toBeVisible();
  await page.unroute('**/users/fictional-person/settings');
  await dialog.getByRole('button', { name: '保存权限', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '保存权限', exact: true })).toBeDisabled();
});

test('formal password session requires current password and saves rotated session', async t => {
  const { page, calls, errors } = await pageFor(t, { path: 'change-password' });
  const fields = page.getByRole('textbox');
  await fields.nth(1).fill('FictionalNew-927'); await fields.nth(2).fill('FictionalNew-927');
  await page.getByRole('button', { name: '保存本人密码', exact: true }).click();
  await expect(page.getByText('请输入当前本人密码', { exact: true })).toBeVisible();
  assert.equal(calls.some(call => call.path === '/auth/change-password'), false);
  await fields.nth(0).fill('FictionalPrior-726');
  await page.getByRole('button', { name: '保存本人密码', exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('token'))).toBe('fictional-rotated');
  assert.equal(calls.find(call => call.path === '/auth/change-password').body.currentPassword, 'FictionalPrior-726');
  assert.deepEqual(errors, []);
});

test('pending account write keeps personnel dialog open through Escape and disables close', async t => {
  const { page } = await pageFor(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  await page.route('**/users/fictional-person/account-access', async route => {
    if (route.request().method() === 'PATCH') await gate;
    await route.fallback();
  });
  await page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true }).click();
  await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
  const dialog = page.getByRole('dialog', { name: '人员设置', exact: true });
  await dialog.getByRole('button', { name: '开通正式登录', exact: true }).click();
  await dialog.getByRole('button', { name: '开通正式登录', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog.getByRole('button', { name: '暂停正式登录', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeEnabled();
});

for (const width of [1440, 1024, 390]) {
  test(`person settings ${width}: focused tabs, independent saves and unsaved close protection`, async t => {
    const { page, calls, errors } = await pageFor(t, { viewport: { width, height: 844 }, user: { sysRole: 'system_admin' } });
    await page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
    const dialog = page.getByRole('dialog', { name: '人员设置', exact: true });
    await expect(dialog.getByRole('tab', { name: '员工账号', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.locator('.person-settings__summary')).toContainText('FICTIONAL-2');
    await expect(dialog.getByRole('button', { name: '保存权限', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /操作记录/ })).toBeVisible();
    await expect(dialog.getByRole('columnheader', { name: '操作人', exact: true })).toHaveCount(0);
    await dialog.getByRole('tab', { name: '系统权限', exact: true }).click();
    await expect(dialog.getByRole('tab', { name: '系统权限', exact: true })).toHaveAttribute('aria-selected', 'true');
    await dialog.locator('label.el-checkbox').filter({ hasText: '招聘查看' }).click();
    await expect(dialog.getByText('未保存：系统权限', { exact: true })).toBeVisible();
    await dialog.getByRole('tab', { name: '绩效关系', exact: true }).click();
    await expect(dialog.getByRole('button', { name: '保存绩效关系', exact: true })).toBeDisabled();
    await page.waitForTimeout(350); // Let the tab indicator finish its CSS transition before visual evidence.
    await page.screenshot({ path: path.join(os.tmpdir(), `hrm-person-performance-${width}.png`), fullPage: true });
    await dialog.getByRole('tab', { name: '系统权限', exact: true }).click();
    await expect(dialog.getByRole('checkbox', { name: '招聘查看', exact: true })).toBeChecked();
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    const warning = page.getByRole('dialog', { name: '有未保存的修改', exact: true });
    await expect(warning).toBeVisible();
    await warning.getByRole('button', { name: '继续编辑', exact: true }).click();
    await dialog.getByRole('button', { name: '保存权限', exact: true }).click();
    await expect(dialog.getByRole('button', { name: '保存权限', exact: true })).toBeDisabled();
    assert.equal(calls.filter(c => c.method === 'PATCH' && c.path.endsWith('/settings')).length, 1);
    assert.equal(calls.filter(c => c.method !== 'GET' && c.path.includes('performance-manager')).length, 0);
    await expect(dialog).toBeVisible();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    await page.screenshot({ path: path.join(os.tmpdir(), `hrm-person-settings-${width}.png`), fullPage: true });
    assert.deepEqual(errors, []);
  });
}

test('unbound DingTalk gives the verified HR binding path without administrator handoff', async t => {
  const { page, account, calls } = await pageFor(t);
  account.bindingState = 'unbound';
  await page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true }).click();
  await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
  const dialog = page.getByRole('dialog', { name: '人员设置', exact: true });
  await expect(dialog.getByRole('button', { name: '开通正式登录', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '关联钉钉并开通', exact: true })).toBeEnabled();
  await expect(dialog).not.toContainText('请联系系统管理员');
  assert.equal(calls.filter(c => c.method === 'PATCH').length, 0);
});

for (const width of [1440, 390]) {
  test(`verified DingTalk binding ${width}: employee capability, differences, input invalidation and confirmation`, async t => {
    const { page, calls, errors } = await pageFor(t, { viewport: { width, height: 900 },
      user: { sysRole: 'employee', hrCapabilities: ['employee_account_manage'] },
      account: { bindingState: 'unbound' }, bindingPreview: { phoneComparison: 'different' } });
    await page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
    const dialog = page.getByRole('dialog', { name: '人员设置', exact: true });
    const panel = dialog.getByRole('region', { name: '员工账号管理', exact: true });
    await panel.getByRole('button', { name: '关联钉钉并开通', exact: true }).click();
    const phone = panel.getByRole('textbox', { name: '查找手机号（选填）', exact: true });
    await panel.getByRole('button', { name: '查找钉钉成员', exact: true }).click();
    const candidate = panel.getByRole('region', { name: '钉钉核验结果', exact: true });
    await expect(candidate).toContainText('虚构钉钉核验演示');
    await expect(candidate).toContainText('138****0000');
    assert.deepEqual(calls.find(c => c.path.endsWith('/dingtalk-binding/preview')).body, { version: 3 });
    await phone.fill('13900000000');
    await expect(candidate).toHaveCount(0);
    await panel.getByRole('button', { name: '查找钉钉成员', exact: true }).click();
    await expect(candidate).toBeVisible();
    await candidate.getByRole('button', { name: '核对并关联开通', exact: true }).click();
    await expect(candidate).toContainText('请先核对并勾选本人身份');
    await expect(candidate).toContainText('请填写差异原因');
    await candidate.locator('label.el-checkbox').filter({ hasText: '已核对为该员工本人' }).click();
    await expect(candidate.getByRole('checkbox', { name: '已核对为该员工本人', exact: true })).toBeChecked();
    await candidate.getByRole('textbox', { name: '差异原因（必填）', exact: true }).fill('已当面核对本人新手机号');
    assert.equal(calls.some(c => c.path.endsWith('/dingtalk-binding/confirm')), false);
    assert.equal(await dialog.getByRole('dialog').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await candidate.getByRole('button', { name: '核对并关联开通', exact: true }).click();
    await expect(panel.getByRole('button', { name: '暂停正式登录', exact: true })).toBeVisible();
    assert.deepEqual(calls.find(c => c.path.endsWith('/dingtalk-binding/confirm')).body,
      { proof: 'fictional-proof', confirmed: true, reason: '已当面核对本人新手机号' });
    assert.deepEqual(errors, []);
  });
}

test('HR capability groups remain readable on a short phone; footer stays available while content scrolls', async t => {
  const { page } = await pageFor(t, { viewport: { width: 390, height: 667 }, user: { sysRole: 'system_admin' }, employee: { sysRole: 'hr_user', name: '虚构员工' } });
  await page.getByRole('button', { name: '虚构员工的更多操作', exact: true }).filter({ visible: true }).click();
  await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
  const dialog = page.getByRole('dialog', { name: '人员设置', exact: true });
  await dialog.getByRole('tab', { name: '系统权限', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: '档案与组织', exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: '招聘', exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: '绩效', exact: true })).toBeVisible();
  const bounds = await dialog.getByRole('button', { name: '保存权限', exact: true }).boundingBox();
  assert.ok(bounds.y + bounds.height <= 667);
  assert.ok(await dialog.locator('.el-dialog__body').evaluate(el => el.scrollHeight > el.clientHeight));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(os.tmpdir(), 'hrm-person-hr-short-phone.png'), fullPage: true });
});

for (const width of [1440, 390]) {
  test(`DingTalk OAuth ${width}: actual login button requests explicit consent and the pinned enterprise`, async t => {
    const { page, errors } = await pageFor(t, { viewport: { width, height: 844 }, path: 'login', dingtalkEnabled: true });
    let authorization;
    await page.route('https://login.dingtalk.com/**', async route => {
      authorization = new URL(route.request().url());
      await route.fulfill({ contentType: 'text/html', body: '<main>Fictional provider consent boundary</main>' });
    });
    await page.locator('.dingtalk-btn').click();
    await expect.poll(() => authorization?.searchParams.get('prompt')).toBe('consent');
    assert.equal(authorization.searchParams.get('scope'), 'openid corpid');
    assert.equal(authorization.searchParams.get('corpId'), 'fictional-corp');
    assert.equal(authorization.searchParams.get('client_id'), 'fictional-login-app');
    assert.equal(authorization.searchParams.get('response_type'), 'code');
    assert.deepEqual(errors, []);
  });
}
