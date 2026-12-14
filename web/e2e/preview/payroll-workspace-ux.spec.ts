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
  const standards = page.getByTestId('preparation-step-standards');
  await expect(standards.locator('.company-status').getByText('待办', { exact: true }).first()).toBeVisible();
  await expect(tasks).not.toContainText('当前办理人：已完成');
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('preparation-tasks.png'), fullPage: true, animations: 'disabled' });
  const companyName = await page.getByTestId('preparation-step-roster').locator('.company-task .company-name').first().innerText();
  const target = await openInNewTab(page, () => primary.click());
  await expect(target).toHaveURL(/\/payroll\/standards\?/);
  expect(new URL(target.url()).searchParams.get('month')).toBe('2026-11');
  expect(new URL(target.url()).searchParams.get('subjectId')).toMatch(/^[a-f0-9-]{36}$/i);
  await expect(target.getByRole('heading', { name: '工资资料', exact: true })).toBeVisible();
  await expect(target.locator('.subject-select')).toContainText(companyName);
  await expect(target.getByRole('tab', { name: '工资规则', exact: true })).toHaveAttribute('aria-selected', 'true');
  expect(new URL(page.url()).searchParams.get('stage')).toBe('prepare');
  await expect(page.getByTestId('payroll-company-select')).toContainText('全选');
  const targetCompany = new URL(target.url()).searchParams.get('subjectId');
  await target.close();

  const prerequisite = tasks.getByTestId('preparation-step-deductions').getByRole('button', { name: '核对发薪范围', exact: true }).first();
  const deductionTarget = await openInNewTab(page, () => prerequisite.click());
  await expect(deductionTarget).toHaveURL(/\/payroll\/standards\?/);
  const deductionQuery = new URL(deductionTarget.url()).searchParams;
  expect(deductionQuery.get('month')).toBe('2026-11');
  expect(deductionQuery.get('subjectId')).toBe(targetCompany);
  await expect(deductionTarget.getByRole('tab', { name: '工资规则', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('payroll-company-select')).toContainText('全选');
  await deductionTarget.close();
});

test('没有薪酬授权的员工不能进入工资工作区', async ({ page }) => {
  await login(page, 'EMP001');
  await page.goto('/payroll/monthly?month=2026-10');
  await expect(page).not.toHaveURL(/\/payroll\/monthly/);
  await expect(page.getByTestId('workspace-payroll-row')).toHaveCount(0);
});

test('未生成工资结果时保留每家公司的开始核算入口', async ({ page }) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-11&stage=calculate');
  await expect(page.getByTestId('payroll-stage-tasks').getByRole('button', { name: '新建批次', exact: true })).toHaveCount(4);
  await noOverflow(page);
  const firstCompany = page.getByTestId('payroll-stage-tasks').locator('.stage-company').first();
  const subjectId = await firstCompany.getAttribute('data-company-id');
  const target = await openInNewTab(page, () => firstCompany.getByRole('button', { name: '新建批次', exact: true }).click());
  await expect(target).toHaveURL(/\/payroll\/batches\?/);
  expect(new URL(target.url()).searchParams.get('subjectId')).toBe(subjectId);
  expect(new URL(target.url()).searchParams.get('month')).toBe('2026-11');
  await expect(target.getByRole('heading', { name: '工资计算记录', exact: true })).toBeVisible();
  await expect(target.getByRole('button', { name: '新建核算', exact: true })).toBeEnabled();
  expect(new URL(page.url()).searchParams.get('stage')).toBe('calculate');
  await expect(page.getByTestId('payroll-company-select')).toContainText('全选');
  await expect(page.getByTestId('payroll-stage-tasks').locator('.stage-company')).toHaveCount(4);
  await target.close();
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
  const target = await openInNewTab(page, () => company.getByRole('button').click());
  await expect(target).toHaveURL(/\/payroll\/standards\?/);
  const selectedCompany = new URL(target.url()).searchParams.get('subjectId');
  expect(new URL(target.url()).searchParams.get('month')).toBe('2026-11');
  await expect(target.getByRole('heading', { name: '工资资料', exact: true })).toBeVisible();
  await target.getByRole('complementary', { name: '系统导航' }).getByRole('button', { name: '考勤核对', exact: true }).click();
  await expect(target).toHaveURL(/\/payroll\/attendance\?/);
  expect(new URL(target.url()).searchParams.get('subjectId')).toBe(selectedCompany);
  expect(new URL(target.url()).searchParams.get('month')).toBe('2026-11');
  await expect(target.getByRole('heading', { name: '考勤核对', exact: true })).toBeVisible();
  await target.close();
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
  await page.goto(`/payroll/monthly?month=${fixture.month}`);
  await expect(page.getByRole('region', { name: '准备资料', exact: true })).toBeVisible();
  await page.goto(`/payroll/monthly/batches/${fixture.batchId}/people/${fixture.employeeId}?month=${fixture.month}&stage=check`);
  await page.getByTestId('workspace-employee-detail').getByRole('button', { name: '补充资料', exact: true }).click();
  await expect(page).toHaveURL(/\/payroll\/deductions\?/);
  const query = new URL(page.url()).searchParams;
  for (const key of ['subjectId', 'month', 'employeeId', 'payDate']) expect(query.get(key)).toBe(fixture[key]);
  await expect(page.getByRole('heading', { name: '社保、公积金与个税', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '新增扣缴资料', exact: true })).toBeEnabled();
  await expect(page.getByText('fictional-preview-tax-v1', { exact: false }).filter({ visible: true }).first()).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('person-material-entry.png'), fullPage: true, animations: 'disabled' });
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
