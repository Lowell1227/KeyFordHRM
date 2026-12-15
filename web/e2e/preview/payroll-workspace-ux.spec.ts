import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';

async function login(page: Page, employeeNo = 'HR001') {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity.task).toBe('payroll-readiness-gaps-20261211');
  expect(identity.database).toBe('hrm_payroll_gaps_20261211');
  const response = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo } });
  expect(response.ok()).toBeTruthy();
  const session = (await response.json()).data;
  await page.addInitScript(({ token, expiresIn }) => {
    localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + expiresIn * 1000));
    localStorage.setItem('passwordChangeRequired', 'false');
  }, { token: session.token, expiresIn: session.expiresIn });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
async function expandPayrollMenu(page: Page) {
  const menu = page.getByRole('button', { name: /薪酬菜单/ });
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded') === 'false') await menu.click();
}

async function openInNewTab(page: Page, click: () => Promise<void>) {
  const originalURL = page.url(), opened = page.context().waitForEvent('page');
  await click();
  const target = await opened; await target.waitForLoadState('domcontentloaded');
  await expect(page).toHaveURL(originalURL);
  return target;
}

test('工资总表默认四家公司并清楚显示五个办理阶段', async ({ page }, testInfo) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=calculate');
  const workspace = page.getByTestId('payroll-workspace');
  await expect(workspace).toBeVisible();
  await expect(page).toHaveURL(/stage=calculate/);
  await expect(workspace).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByTestId('monthly-purpose')).toHaveCount(1);
  await expect(page.getByTestId('monthly-purpose')).toHaveText('隔离验证');
  await expect(page.getByTestId('payroll-company-select')).toContainText('全选');
  const stages = page.getByRole('navigation', { name: '工资办理步骤' });
  for (const name of ['准备资料', '工资总表', '核对结果', '工资审批', '归档与发放'])
    await expect(stages.getByRole('button', { name: new RegExp(name) })).toBeVisible();
  await expect(page.locator('[data-testid="workspace-payroll-row"]:visible')).toHaveCount(8);
  // Company handling now precedes the personnel table; search remains available in its own table section.
  await page.getByRole('textbox', { name: '搜索工资人员' }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('textbox', { name: '搜索工资人员' })).toBeInViewport({ ratio: 1 });
  await expect(workspace).not.toContainText('当前办理人：已完成');
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('monthly-workspace.png'), fullPage: true, animations: 'disabled' });
});

test('工资总表按人打开详情，刷新及返回保留原月份与搜索', async ({ page }, testInfo) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=calculate');
  const rows = page.locator('[data-testid="workspace-payroll-row"]:visible');
  await expect(rows).toHaveCount(8);
  const name = (await rows.first().innerText()).split('\n')[0]!.trim();
  const search = page.getByRole('textbox', { name: '搜索工资人员' });
  await search.fill(name);
  await expect(rows.first()).toContainText(name);
  const count = await rows.count();
  await page.getByTestId('payroll-workspace-results').locator('button:visible').filter({ hasText: /^查看明细$/ }).first().click();
  await expect(page).toHaveURL(/\/payroll\/monthly\/batches\/.+\/people\/.+/);
  const detail = page.getByTestId('workspace-employee-detail');
  await expect(detail).toBeVisible();
  const dialog = page.getByRole('dialog', { name: '个人工资明细', exact: true });
  await expect.poll(async () => { const box = await dialog.boundingBox(); return box ? Math.round(box.x + box.width) : 0; }).toBe(page.viewportSize()!.width);
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('employee-detail.png'), fullPage: true, animations: 'disabled' });
  await page.goBack();
  await expect(detail).toHaveCount(0);
  await expect(search).toHaveValue(name);
  await expect(rows).toHaveCount(count);
  await page.getByTestId('payroll-workspace-results').locator('button:visible').filter({ hasText: /^查看明细$/ }).first().click();
  await expect(detail).toBeVisible();
  await page.reload(); await expect(detail).toBeVisible();
  await page.getByRole('button', { name: '关闭此对话框', exact: true }).click();
  await expect(detail).toHaveCount(0);
  await expect(page).toHaveURL(/month=2026-10/);
  await expect(search).toHaveValue(name);
  await expect(rows).toHaveCount(count);
});

test('切到未开始月份显示缺项与处理入口，不沿用已完成或旧工资', async ({ page }, testInfo) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-11&stage=prepare');
  const tasks = page.getByTestId('workspace-tasks');
  await expect(tasks).toBeVisible();
  const primary = page.getByTestId('preparation-step-roster').getByRole('button', { name: '核对发薪范围', exact: true }).first();
  await expect(primary).toHaveText('核对发薪范围');
  await expect(primary).toBeEnabled();
  await expect(tasks).not.toContainText('待处理 0人');
  await expect(tasks).not.toContainText('待处理 0项');
  for (const key of ['standards', 'deductions', 'attendance']) {
    const dependent = page.getByTestId('preparation-step-' + key);
    await expect(dependent.locator('.company-status').getByText('等名单确认', { exact: true })).toHaveCount(4);
    await expect(dependent.locator('.company-task button')).toHaveCount(0);
  }
  await expect(tasks).not.toContainText('当前办理人：已完成');
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('preparation-tasks.png'), fullPage: true, animations: 'disabled' });
  const originalURL = page.url();
  await primary.click();
  const rosterDialog = page.getByRole('dialog', { name: '本月发薪名单', exact: true });
  await expect(rosterDialog).toBeVisible();
  await expect(rosterDialog.getByTestId('monthly-roster')).toHaveAttribute('aria-busy', 'false');
  await expect(rosterDialog.getByRole('list', { name: '各公司名单确认状态' }).getByRole('listitem')).toHaveCount(1);
  await expect(rosterDialog.locator('.roster-filter').first()).toContainText('虚构·发薪公司甲');
  expect(new URL(page.url()).searchParams.get('month')).toBe('2026-11');
  await page.goBack();
  await expect(rosterDialog).toBeHidden();
  await expect(page).toHaveURL(originalURL);
  const prerequisite = page.getByTestId('payroll-primary').getByRole('button', { name: '核对本月名单', exact: true });
  await prerequisite.click();
  await expect(rosterDialog).toBeVisible();
  await expect(rosterDialog.getByTestId('monthly-roster')).toHaveAttribute('aria-busy', 'false');
  await expect(rosterDialog.getByRole('list', { name: '各公司名单确认状态' }).getByRole('listitem')).toHaveCount(4);
  await rosterDialog.getByRole('button', { name: '关闭此对话框' }).click();
  await expect(page).toHaveURL(originalURL);
  await expect(page.getByTestId('payroll-company-select')).toContainText('全选');
});

test('没有薪酬授权的员工不能进入工资工作区', async ({ page }) => {
  await login(page, 'EMP001');
  await page.goto('/payroll/monthly?month=2026-10');
  await expect(page).not.toHaveURL(/\/payroll\/monthly/);
  await expect(page.getByTestId('workspace-payroll-row')).toHaveCount(0);
});

test('名单未就绪时四家公司先回准备资料，不提示新建核算', async ({ page }) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-11&stage=calculate');
  const tasks = page.getByTestId('payroll-stage-tasks');
  await expect(tasks.getByRole('button', { name: '去准备资料', exact: true })).toHaveCount(4);
  await expect(tasks.getByRole('button', { name: '新建批次', exact: true })).toHaveCount(0);
  await expect(tasks.locator('.stage-company-status')).toHaveText(Array(4).fill('待准备'));
  await expect(page.getByTestId('workspace-next-step').getByRole('button')).toBeDisabled();
  await noOverflow(page);
  await tasks.getByRole('button', { name: '去准备资料', exact: true }).first().click();
  await expect(page).toHaveURL(/stage=prepare/);
  expect(new URL(page.url()).searchParams.get('month')).toBe('2026-11');
  await expect(page.getByTestId('payroll-company-select')).toContainText('全选');
  await expect(page.getByTestId('preparation-step-roster').locator('.company-task')).toHaveCount(4);
  expect(page.context().pages()).toHaveLength(1);
});

test('公司筛选保持同一月份，单家公司读取失败不伪装完成', async ({ page }) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=calculate');
  const rows = page.locator('[data-testid="workspace-payroll-row"]:visible');
  await expect(rows).toHaveCount(8);
  await page.getByTestId('payroll-company-select').locator('.el-select__wrapper').click();
  await page.getByTestId('payroll-company-select-all').click();
  await page.getByRole('option', { name: '虚构·发薪公司乙', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(rows).toHaveCount(2);
  const selected = new URL(page.url()).searchParams.get('subjectIds')!;
  expect(selected).toBeTruthy();
  await page.route('**/api/v1/payroll/monthly?**', async route => {
    if (new URL(route.request().url()).searchParams.get('subjectId') === selected) await route.abort('failed');
    else await route.continue();
  });
  await page.goto('/payroll/monthly?month=2026-10&stage=prepare');
  await expect(page.getByRole('alert').filter({ hasText: '虚构·发薪公司乙' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: /准备资料/ })).toContainText('待核实');
  await expect(page.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: /准备资料/ })).not.toContainText('已完成');
  await noOverflow(page);
});

test('薪酬目录用清楚的业务名称，基础资料入口保留工资月份', async ({ page }, testInfo) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=calculate');
  const sidebar = page.getByRole('complementary', { name: '系统导航' });
  const materials = sidebar.getByRole('button', { name: '基础资料', exact: true });
  const records = sidebar.getByRole('button', { name: '工资记录', exact: true });
  await expect(materials).toHaveAttribute('aria-expanded', 'false');
  await expect(records).toHaveAttribute('aria-expanded', 'false');
  await materials.click();
  const contributions = sidebar.getByRole('button', { name: '社保、公积金与个税', exact: true });
  await expect(contributions).toBeVisible();
  await contributions.click();
  await expect(page).toHaveURL(/\/payroll\/deductions\?/);
  expect(new URL(page.url()).searchParams.get('month')).toBe('2026-10');
  await expect(page.getByRole('heading', { name: '社保、公积金与个税', exact: true })).toBeVisible();
  await expect(materials).toHaveAttribute('aria-expanded', 'true');
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('payroll-materials-menu.png'), fullPage: true, animations: 'disabled' });
});

test('工资记录按计算和付款区分，直达旧链接展开对应菜单', async ({ page }, testInfo) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=calculate');
  const sidebar = page.getByRole('complementary', { name: '系统导航' });
  const records = sidebar.getByRole('button', { name: '工资记录', exact: true });
  await records.click();
  await sidebar.getByRole('button', { name: '工资计算记录', exact: true }).click();
  await expect(page).toHaveURL(/\/payroll\/batches\?/);
  await expect(page.getByRole('heading', { name: '工资计算记录', exact: true })).toBeVisible();
  await page.goto('/payroll/results?month=2026-10');
  await expect(page.getByRole('heading', { name: '工资与付款记录', exact: true })).toBeVisible();
  await expect(records).toHaveAttribute('aria-expanded', 'true');
  await expect(sidebar.getByRole('button', { name: '工资与付款记录', exact: true })).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('payroll-records-menu.png'), fullPage: true, animations: 'disabled' });
});

test('审批人只看到已授权的菜单，不出现工资资料或付款入口', async ({ page }) => {
  await login(page, 'VP001');
  await page.goto('/payroll/monthly?month=2026-10');
  const process = page.getByRole('navigation', { name: '工资办理步骤' });
  await expect(process.getByRole('button', { name: /工资审批/ })).toHaveAttribute('aria-current', 'step');
  await expect(page.getByTestId('payroll-stage-tasks').locator('.stage-company-detail')).toHaveText(Array(4).fill('当前环节暂无待办。'));
  await expect(page.getByTestId('workspace-next-step')).toContainText('当前没有可查看的发放结果。');
  await expect(page.getByTestId('workspace-next-step').getByRole('button')).toBeDisabled();
  await expect(page.getByTestId('payroll-stage-tasks')).not.toContainText(/请联系经办人|已批准/);
  await page.goto('/payroll/monthly?month=2026-10&stage=prepare');
  await expect(process.getByRole('button', { name: /准备资料/ })).toHaveAttribute('aria-current', 'step');
  await expandPayrollMenu(page);
  const sidebar = page.getByRole('complementary', { name: '系统导航' });
  await expect(sidebar.getByRole('button', { name: '月度工资', exact: true })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: '工资审批', exact: true })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: '基础资料', exact: true })).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: '工资记录', exact: true })).toHaveCount(0);
  await noOverflow(page);
});

test('同类待办集中四家公司，新标签跨资料考勤办理时原页保留范围和筛选', async ({ page }, testInfo) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-11&stage=prepare&payrollKeyword=demo&payrollPage=2&payrollIssues=1');
  const roster = page.getByTestId('preparation-step-roster');
  await expect(roster.locator('.company-task')).toHaveCount(4);
  const company = roster.locator('.company-task').filter({ hasText: '虚构·发薪公司乙' });
  await company.getByRole('button', { name: '核对发薪范围', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: '本月发薪名单', exact: true });
  await expect(drawer.locator('.roster-filter').first()).toContainText('虚构·发薪公司乙');
  const target = await openInNewTab(page, () => drawer.getByRole('button', { name: '设置发薪归属', exact: true }).click());
  await expect(target).toHaveURL(/\/payroll\/standards\?/);
  const selectedCompany = new URL(target.url()).searchParams.get('subjectId');
  expect(new URL(target.url()).searchParams.get('month')).toBe('2026-11');
  await expect(target.getByRole('heading', { name: '工资资料', exact: true })).toBeVisible();
  await expandPayrollMenu(target);
  await target.getByRole('complementary', { name: '系统导航' }).getByRole('button', { name: '考勤核对', exact: true }).click();
  await expect(target).toHaveURL(/\/payroll\/attendance\?/);
  expect(new URL(target.url()).searchParams.get('subjectId')).toBe(selectedCompany);
  expect(new URL(target.url()).searchParams.get('month')).toBe('2026-11');
  await expect(target.getByRole('heading', { name: '考勤核对', exact: true })).toBeVisible();
  await target.close();
  await drawer.getByRole('button', { name: '关闭此对话框' }).click();
  await expect(drawer).toBeHidden();
  await expect(roster.locator('.company-task')).toHaveCount(4);
  await expect(page.getByTestId('payroll-company-select')).toContainText('全选');
  const query = new URL(page.url()).searchParams;
  expect(query.get('month')).toBe('2026-11'); expect(query.get('subjectId')).toBeNull();
  expect(query.get('stage')).toBe('prepare'); expect(query.get('payrollKeyword')).toBe('demo');
  expect(query.get('payrollPage')).toBe('2'); expect(query.get('payrollIssues')).toBe('1');
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('grouped-monthly-return.png'), fullPage: true, animations: 'disabled' });
});

test('明确的个人缴费异常按原权限直达员工和发薪日', async ({ page }, testInfo) => {
  const fixturePath = process.env.PAYROLL_ISSUE_FIXTURE_PATH;
  test.skip(!fixturePath, '需本任务独立虚构库的个人异常样本');
  const fixture = JSON.parse(fs.readFileSync(fixturePath!, 'utf8'));
  await login(page);
  await page.goto(`/payroll/monthly?month=${fixture.month}&stage=prepare`);
  await expect(page.getByRole('region', { name: '准备资料', exact: true })).toBeVisible();
  await page.goto(`/payroll/monthly/batches/${fixture.batchId}/people/${fixture.employeeId}?month=${fixture.month}&stage=check`);
  const detail = page.getByTestId('workspace-employee-detail');
  const target = await openInNewTab(page, () => detail.getByRole('button', { name: '补充资料', exact: true }).click());
  await expect(target).toHaveURL(/\/payroll\/deductions\?/);
  const query = new URL(target.url()).searchParams;
  for (const key of ['subjectId', 'month', 'employeeId', 'payDate']) expect(query.get(key)).toBe(fixture[key]);
  await expect(target.getByRole('heading', { name: '社保、公积金与个税', exact: true })).toBeVisible();
  await expect(target.getByRole('button', { name: '新增扣缴资料', exact: true })).toBeEnabled();
  await expect(target.getByText('fictional-preview-tax-v1', { exact: false }).filter({ visible: true }).first()).toBeVisible();
  await noOverflow(target);
  await target.screenshot({ path: testInfo.outputPath('person-material-entry.png'), fullPage: true, animations: 'disabled' });
  await target.close();
  await expect(detail).toBeVisible();
  const record = await openInNewTab(page, () => detail.getByRole('button', { name: '打开原工资记录', exact: true }).click());
  await expect(record).toHaveURL(new RegExp('/payroll/batches/' + fixture.batchId));
  await record.close();
  await expect(detail).toBeVisible();
});

test('个人资料链接在原公司失权时停止，不转入另一家公司', async ({ page }) => {
  const fixturePath = process.env.PAYROLL_ISSUE_FIXTURE_PATH;
  test.skip(!fixturePath, '需本任务独立虚构库的个人异常样本');
  const fixture = JSON.parse(fs.readFileSync(fixturePath!, 'utf8'));
  await login(page);
  const reads: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (/\/payroll\/(deduction-profiles|employees)$/.test(url.pathname)) reads.push(url.pathname);
  });
  await page.route('**/api/v1/payroll/access', async route => {
    const response = await route.fetch(); const body = await response.json();
    body.data.subjects = body.data.subjects.map((subject: { id: string; capabilities: string[] }) => subject.id === fixture.subjectId
      ? { ...subject, capabilities: subject.capabilities.filter(capability => capability !== 'payroll_edit') } : subject);
    await route.fulfill({ response, json: body });
  });
  const query = new URLSearchParams({ subjectId: fixture.subjectId, month: fixture.month, employeeId: fixture.employeeId, payDate: fixture.payDate });
  await page.goto('/payroll/deductions?' + query);
  await expect(page.getByRole('alert').filter({ hasText: '薪酬主体授权' })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('subjectId')).toBe(fixture.subjectId);
  expect(reads).toEqual([]);
  await expect(page.getByRole('button', { name: '新增扣缴资料', exact: true })).toBeDisabled();
});
