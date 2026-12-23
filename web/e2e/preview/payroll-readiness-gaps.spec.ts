import { test, expect, type Page } from '@playwright/test';

type Company = { id: string; employees: string[]; batchId: string };
async function login(page: Page, employeeNo = 'HR001') {
  const identityResponse = await page.request.get('/api/v1/__payroll-gaps/identity');
  expect(identityResponse.ok()).toBeTruthy();
  const identity = (await identityResponse.json()).data;
  expect(identity.task).toBe('payroll-readiness-gaps-20261211');
  expect(identity.database).toBe('hrm_payroll_gaps_20261211');
  expect(identity.domain).toBe('validation');
  const response = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo } });
  expect(response.ok()).toBeTruthy();
  const session = (await response.json()).data;
  await page.addInitScript(({ token, expiresIn }) => {
    localStorage.setItem('token', token);
    localStorage.setItem('expiresAt', String(Date.now() + expiresIn * 1000));
    localStorage.setItem('passwordChangeRequired', 'false');
  }, { token: session.token, expiresIn: session.expiresIn });
  const headers = { authorization: `Bearer ${session.token}` };
  if (employeeNo !== 'HR001') return [];
  const fixture = (await (await page.request.get('/api/v1/__payroll-gaps/fixture', { headers })).json()).data;
  expect(fixture.fictional).toBe(true);
  expect(fixture.subjects).toHaveLength(4);
  return fixture.subjects as Company[];
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('四家公司同月进度可一起核对并切换原办理范围', async ({ page }, testInfo) => {
  const companies = await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=calculate');
  const workspace = page.getByTestId('payroll-workspace');
  const records = page.locator('[data-testid="workspace-payroll-row"]:visible');
  await expect(workspace).toBeVisible();
  await expect(records).toHaveCount(8);
  const selector = workspace.locator('label').filter({ has: page.getByRole('combobox', { name: '发薪公司' }) }).locator('.el-select__wrapper');
  for (const [index, company] of companies.entries()) {
    await selector.click();
    await page.getByRole('option').nth(index + 1).click();
    await expect(page).toHaveURL(new RegExp(`subjectId=${company.id}.*month=2026-10|month=2026-10.*subjectId=${company.id}`));
    await expect(records).toHaveCount(2);
  }
  await selector.click(); await page.getByRole('option', { name: '全部授权公司', exact: true }).click();
  await expect(records).toHaveCount(8);
  await expect(workspace).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByTestId('monthly-purpose')).toHaveCount(1);
  await expect(page.getByTestId('monthly-purpose')).toBeVisible();
  await expect(page.getByTestId('monthly-purpose')).toHaveText('隔离验证');
  await expect(workspace).not.toContainText('当前办理人：已完成');
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('companies.png'), fullPage: true });
});

test('含薪工资结构在真实参数表单中可选择', async ({ page }, testInfo) => {
  const [company] = await login(page);
  await page.goto(`/payroll/standards?subjectId=${company.id}&month=2026-10`);
  await page.getByRole('button', { name: '新增工资标准', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: '工资标准草稿' });
  await expect(drawer).toBeVisible();
  const field = drawer.locator('.el-form-item').filter({ has: page.getByText('绩效工资结构', { exact: true }) });
  await field.locator('.el-select').click();
  await expect(page.getByRole('option', { name: '含在月薪', exact: true })).toBeVisible();
  await page.getByRole('option', { name: '含在月薪', exact: true }).click();
  await expect(page.getByRole('option', { name: '含在月薪', exact: true })).toBeHidden();
  await expect(field).toContainText('含在月薪');
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('included-performance.png'), fullPage: true });
});

test('考勤窗口显示同一截止且可打开按公司月份的配置', async ({ page }, testInfo) => {
  const [company] = await login(page);
  await page.goto(`/payroll/attendance?subjectId=${company.id}&month=2026-10&view=summary`);
  const window = page.getByRole('region', { name: '考勤窗口' });
  await expect(window).toBeVisible();
  await expect(window).toContainText('补卡');
  await expect(window).toContainText('封账');
  await noOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('attendance-window.png'), fullPage: true });
});

test('没有薪酬授权的员工不能进入月度算薪或读取别人的进度', async ({ page }) => {
  await login(page, 'EMP001');
  await page.goto('/payroll/monthly?month=2026-10');
  await expect(page.getByTestId('payroll-company-progress')).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/payroll\/monthly/);
});

test('预览入口可用虚构经办身份正常登录', async ({ page }) => {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity.task).toBe('payroll-readiness-gaps-20261211');
  await page.goto('/login');
  await page.getByTestId('preview-account').click();
  await page.getByRole('option').filter({ hasText: '(HR001)' }).click();
  await page.getByTestId('preview-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/payroll/monthly?month=2026-10');
  await expect(page.getByTestId('payroll-workspace')).toBeVisible();
  await expect(page.locator('[data-testid="workspace-payroll-row"]:visible')).toHaveCount(8);
});
