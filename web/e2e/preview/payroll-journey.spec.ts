import { test, expect, type Page } from '@playwright/test';

async function login(page: Page, employeeNo = 'HR001') {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity).toMatchObject({ database: 'hrm_payroll_gaps_20261211', domain: 'validation', companyCount: 4 });
  await page.context().route('**/api/v1/payroll/**', route => {
    if (!['GET', 'OPTIONS'].includes(route.request().method())) return route.abort();
    return route.continue();
  });
  await page.goto('/login');
  await page.getByTestId('preview-account').click();
  await page.getByRole('option', { name: new RegExp(employeeNo + '\\)$') }).click();
  await page.getByTestId('preview-login').click();
  await page.waitForURL('**/dashboard');
  await page.getByTestId('nav-module-compensation').click();
  await ready(page);
}
async function ready(page: Page) {
  await expect(page.getByTestId('payroll-workspace')).toHaveAttribute('aria-busy','false');
  await expect(page.getByTestId('monthly-purpose')).toHaveText(['隔离验证']);
  await expect(page.getByTestId('payroll-current-role')).toBeVisible();
}
const step = (page: Page, name: string) => page.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: new RegExp(name) });
async function october(page: Page, stage = 'prepare') {
  await page.goto('/payroll/monthly?month=2026-10&stage=' + stage);
  await ready(page);
}
async function newTab(page: Page, click: () => Promise<void>) {
  const origin = page.url();
  const [dest] = await Promise.all([page.context().waitForEvent('page'), click()]);
  await dest.waitForLoadState('domcontentloaded');
  await expect(page).toHaveURL(origin);
  expect(await dest.evaluate(() => window.opener === null)).toBe(true);
  return dest;
}
test('收起事项仍能看见进度、办理入口和下一步', async ({ page }) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-12&stage=prepare');
  await ready(page);
  await page.getByRole('button', { name: '收起事项' }).click();
  await expect(page.getByTestId('workspace-tasks')).toBeHidden();
  const next = page.getByTestId('preparation-next-step');
  await expect(next.getByRole('button', { name: '下一步：工资总表' })).toBeVisible();
  await expect(next.getByRole('button', { name: '下一步：工资总表' })).toBeDisabled();
  await expect(next).toContainText('4 家待准备');
  await expect(step(page, '准备资料')).toContainText('待核对名单', { timeout: 1500 });
  await expect(page.getByTestId('payroll-primary').getByRole('button')).toBeEnabled();
  await step(page, '工资总表').click();
  await page.getByRole('button', { name: '收起事项' }).click();
  await expect(page.getByTestId('workspace-tasks')).toBeHidden();
  const check = page.getByTestId('workspace-next-step').getByRole('button', { name: '下一步：核对结果' });
  await expect(check).toBeVisible();
  await expect(check).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('模拟一家公司缺少个人工资时，定位展开对应事项，刷新后可继续', async ({ page }) => {
  await login(page);
  await october(page);
  const target = page.getByTestId('preparation-step-standards').locator('.company-task').filter({ hasText: '发薪公司乙' });
  const id = (await target.getAttribute('data-return-row'))!.split('.')[0];
  const url = (value: URL) => value.pathname === '/api/v1/payroll/monthly' && value.searchParams.get('subjectId') === id;
  await page.route(url, async route => {
    const response = await route.fetch();
    const body = await response.json();
    const standard = body.data.steps.find((item: { key: string }) => item.key === 'standards');
    Object.assign(standard, { status: 'pending', count: 1, detail: '虚构员工工资标准待核对' });
    await route.fulfill({ response, json: body });
  });
  await page.getByRole('button', { name: '刷新本月工资' }).click();
  const next = page.getByTestId('preparation-next-step');
  await expect(next).toContainText('3 家已就绪，1 家待准备');
  await page.getByRole('button', { name: '收起事项' }).click();
  await page.getByRole('button', { name: '定位事项' }).click();
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  await expect(target).toContainText('虚构员工工资标准待核对');
  await page.unroute(url);
  await page.getByRole('button', { name: '刷新本月工资' }).click();
  await expect(next.getByRole('button')).toBeEnabled();
  await page.getByRole('button', { name: '收起事项' }).click();
  await next.getByRole('button').click();
  await expect(step(page, '工资总表')).toHaveAttribute('aria-current', 'step');
  await expect(page.getByTestId('payroll-month-data')).toBeVisible();
});

test('首屏按权显示当月职责，按公司定位名单，前置未满足不催核算', async ({ page }) => {
  await login(page);
  await expect(page.getByTestId('payroll-current-role')).toContainText('工资经办');
  await page.goto('/payroll/monthly?month=2026-12&stage=prepare');
  await ready(page);
  await expect(page.getByTestId('payroll-primary')).toContainText('4 家公司待核对发薪名单');
  const company = page.getByTestId('preparation-step-roster').locator('.company-task').filter({hasText:'发薪公司乙'});
  await company.getByRole('button').click();
  const roster = page.getByTestId('monthly-roster');
  await expect(roster.locator('.roster-filter').first()).toContainText('发薪公司乙');
  await expect(roster).toHaveAttribute('aria-busy', 'false');
  await expect(roster.locator('.roster-company')).toHaveCount(1);
  await expect(roster.locator('.roster-company')).toContainText('0 人已纳入');
  await expect(roster.locator('.roster-company')).toContainText('档案匹配 2 人待核');
  await expect(roster).not.toContainText('0 条变动或异常');
  await expect(roster).not.toContainText('PAY-GAPS-3-');
  await expect(roster).toContainText('PAY-GAPS-2-');
  await expect(roster.getByRole('button', { name: '确认本月名单' })).toHaveCount(0);
  const popup = await newTab(page, () => roster.getByRole('button', { name: '设置发薪归属', exact: true }).click());
  await expect(popup).toHaveURL(/\/payroll\/standards\?/);
  expect(new URL(popup.url()).searchParams.get('month')).toBe('2026-12');
  expect(new URL(popup.url()).searchParams.get('subjectId')).toBe(new URL(page.url()).searchParams.get('rosterCompany'));
  await popup.close();
  const toggle = roster.getByTestId('roster-scope-toggle');
  const request = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/payroll/monthly/roster') && url.searchParams.get('scope') === 'pending';
  });
  await toggle.click();
  expect((await request).ok()).toBe(true);
  await expect(roster).toHaveAttribute('aria-busy', 'false');
  await expect(roster).toContainText('暂无跨公司待核人员');
  await expect(roster).not.toContainText('PAY-GAPS-2-');
  await expect(roster.getByRole('button', { name: '设置发薪归属' })).toHaveCount(0);
  await toggle.click();
  await expect(roster.locator('.roster-filter').first()).toContainText('发薪公司乙');
  await expect(roster).toContainText('PAY-GAPS-2-');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goBack();
  await expect(roster).toHaveCount(0);
  await expect(page.getByTestId('payroll-company-select')).toContainText('全选');
  await step(page,'工资总表').click();
  await expect(page.getByTestId('payroll-stage-tasks').getByRole('button', {name:'去准备资料'})).toHaveCount(4);
  await expect(page.getByTestId('payroll-stage-tasks').getByRole('button', {name:'新建批次'})).toHaveCount(0);
});

test('从四家公司进入乙公司不同页面，返回保留四家与工资月', async ({ page }, info) => {
  await login(page);
  await october(page);
  const groups = info.project.name === 'desktop'
    ? ['preparation-step-attendance','preparation-step-deductions','preparation-step-standards','preparation-review']
    : ['preparation-step-attendance'];
  for (const group of groups) {
    const company = page.getByTestId(group).locator('.company-task').filter({ hasText: '发薪公司乙' });
    const dest = await newTab(page, () => company.getByRole('button').click());
    await dest.getByRole('button', { name: '返回月度工资' }).click();
    await ready(dest);
    const params = new URL(dest.url()).searchParams;
    expect(params.get('month')).toBe('2026-10');
    expect(params.get('stage')).toBe('prepare');
    expect(params.get('subjectIds')?.split(',')).toHaveLength(4);
    await expect(dest.getByTestId('payroll-company-select')).toContainText('全选');
    await expect(dest.getByText('重新核对授权')).toHaveCount(0);
    const returned = dest.getByTestId(group).locator('.company-task').filter({ hasText: '发薪公司乙' });
    await expect(returned).toBeFocused();
    await expect(returned).toBeInViewport();
    await dest.close();
  }
});

test('下一步回到环节标题，问题直达本人明细，折叠后切审批发放有正文', async ({ page }) => {
  await login(page);
  await october(page);
  await page.getByRole('button', { name: /下一步.*工资总表/ }).click();
  await expect(step(page,'工资总表')).toHaveAttribute('aria-current','step');
  await expect(step(page,'工资总表')).toBeInViewport();
  const issue = page.getByTestId('payroll-stage-tasks').getByRole('button',{ name:'查看问题' });
  await expect(issue).toHaveCount(1);
  await issue.click();
  const detail = page.getByTestId('workspace-employee-detail');
  await expect(detail).toContainText('缺少发薪日对应的已审核扣缴资料');
  const dest = await newTab(page, () => detail.getByRole('button',{name:'补充资料'}).click());
  await expect(dest).toHaveURL(/payroll\/deductions/);
  await dest.getByRole('button', { name: '返回月度工资' }).click();
  await ready(dest);
  await expect(step(dest,'工资总表')).toHaveAttribute('aria-current','step');
  await dest.close();
  await page.goBack();
  await expect(detail).toHaveCount(0);
  await page.getByRole('button', { name: '收起事项' }).click();
  await expect(page.getByTestId('workspace-flow-body')).toBeHidden();
  await expect(page.getByTestId('payroll-month-data')).toBeVisible();
  for (const label of ['工资审批','归档与发放']) {
    await step(page,label).click();
    await expect(page.getByTestId('workspace-flow-body')).toBeVisible();
    await expect(page.getByTestId('payroll-stage-tasks')).toContainText('公司乙');
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('工资审批人直达第四步，待我审批和已参与分开，回到原环节', async ({ page }) => {
  await login(page, 'VP001');
  await expect(page.getByTestId('payroll-current-role')).toContainText('工资审批');
  await expect(step(page, '工资审批')).toHaveAttribute('aria-current', 'step');
  await october(page, 'approve');
  const reviews = page.getByTestId('payroll-my-reviews');
  await expect(reviews.getByRole('button', { name: '待我审批 0' })).toBeVisible();
  const records = reviews.getByRole('button', { name: '我参与的记录 3' });
  await expect(records).toBeVisible();
  await step(page, '核对结果').click();
  await expect(page).toHaveURL(/stage=check/);
  const dest = await newTab(page, () => records.click());
  const queue = dest.getByTestId('payroll-approval-queue');
  await expect(queue).toContainText('2026-10 · 所选 4 家公司 · 待我审批 0 批 · 我参与的记录 3 批');
  await expect(queue.getByRole('button', { name: '查看记录' }).first()).toBeVisible();
  await expect(queue.getByRole('button', { name: '办理审批' })).toHaveCount(0);
  await dest.getByRole('button', { name: '返回月度工资' }).click();
  await ready(dest);
  await expect(step(dest, '核对结果')).toHaveAttribute('aria-current', 'step');
  await expect(dest.getByTestId('payroll-company-select')).toContainText('全选');
  await dest.close();
});

test('主管按工资月审规则和标准，扣缴按发薪日另看', async ({ page }) => {
  await login(page, 'MGR001');
  await expect(page.getByTestId('payroll-current-role')).toContainText('资料审核');
  await october(page);
  const reviews = page.getByTestId('payroll-my-reviews');
  const mine = reviews.getByRole('button', { name: '待我审核 0' });
  await expect(mine).toBeVisible();
  const dest = await newTab(page, () => mine.click());
  const tasks = dest.getByTestId('payroll-material-review');
  await expect(tasks).toContainText('4 家公司 · 2026-10 适用的工资规则与标准');
  await expect(tasks).toContainText('暂无待我审核的资料');
  await dest.getByRole('button', { name: '返回月度工资' }).click();
  await ready(dest);
  await expect(step(dest, '准备资料')).toHaveAttribute('aria-current', 'step');
  await dest.close();
  const tax = await newTab(page, () => reviews.getByRole('button', { name: /扣缴待审/ }).click());
  await expect(tax.getByTestId('payroll-material-review')).toContainText('扣缴资料 · 所有发薪日');
  expect(await tax.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await tax.close();
});

test('经办仅选已有发放结果的三家公司，第4步下一步能查看进度', async ({ page }) => {
  await login(page);
  await october(page, 'approve');
  await page.getByTestId('payroll-company-select').click();
  await page.getByRole('option',{ name:/发薪公司甲/ }).click();
  await page.keyboard.press('Escape');
  const next = page.getByTestId('workspace-next-step').getByRole('button');
  await expect(next).toBeEnabled();
  await next.click();
  await expect(step(page,'归档与发放')).toHaveAttribute('aria-current','step');
  await expect(page.getByTestId('payroll-stage-tasks').getByRole('button',{name:/查看发放进度/})).toHaveCount(3);
});
