import { test, expect, type Page } from '@playwright/test';

async function login(page: Page, employeeNo = 'HR001') {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity).toMatchObject({ database: 'hrm_payroll_gaps_20261211', domain: 'validation', companyCount: 5 });
  await page.goto('/login');
  await page.getByTestId('preview-account').click();
  await page.getByRole('option', { name: new RegExp(employeeNo + '\\)$') }).click();
  await page.getByTestId('preview-login').click();
  await page.waitForURL('**/dashboard');
}

const headers = (page: Page) => page.evaluate(() => ({ authorization: 'Bearer ' + localStorage.getItem('token') }));
async function companies(page: Page) {
  const fixture = (await (await page.request.get('/api/v1/__payroll-gaps/fixture', { headers: await headers(page) })).json()).data;
  expect(fixture.fictional).toBe(true);
  expect(fixture.subjects).toHaveLength(5);
  expect(fixture.subjects[4].name).toBe('虚构·发薪公司戊');
  return fixture.subjects as { id: string; name: string }[];
}

test('薪酬分析按批准结果显示，读取失败后能重新读取，切公司清空原金额', async ({ page }) => {
  await login(page);
  const subjects = await companies(page);
  const path = '/payroll/insights?month=2026-10&subjectId=' + subjects[4]!.id;
  const report = page.getByTestId('payroll-insights');
  const gross = report.getByTestId('insights-gross');
  await page.goto(path);
  await expect(gross, '需要隔离预览启用 PAYROLL_INSIGHTS_FIXTURE').toHaveText('5,200.00');
  await expect(report).toContainText('虚构验证数据');
  await expect(report).toContainText('暂不计算环比');
  const breakdown = report.getByRole('table', { name: '工资构成' });
  await expect(breakdown.getByRole('row').filter({ hasText: '加班工资' })).toContainText('160.00');
  await expect(breakdown.getByRole('row').filter({ hasText: '假勤差额' })).toContainText('-80.00');
  await expect(report).toContainText('未单列补贴');
  await expect(report.getByRole('table', { name: '部门工资与成本归属' })).toContainText('虚构·薪酬验收部门');
  await expect(report).not.toContainText('PAY-ARCHIVE-5');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

  await page.route('**/api/v1/payroll/insights?*', route => route.abort(), { times: 1 });
  await report.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(report).toContainText('薪酬分析读取失败');
  await expect(gross).toHaveCount(0);
  await report.getByRole('button', { name: '重新读取' }).click();
  await expect(gross).toHaveText('5,200.00');

  await report.locator('.subject-select').click();
  await page.getByRole('option').filter({ hasText: subjects[0]!.name }).click();
  await expect(page).toHaveURL(new RegExp(subjects[0]!.id));
  await expect(report).toContainText('本月暂无有效的已批准工资');
  await expect(gross).toHaveCount(0);
  await expect(report).not.toContainText('5,200.00');
});

test('薪酬分析拒绝跨公司和仅有工资经办权限的账号，禁止指定其他用途', async ({ page }) => {
  await login(page);
  const subjects = await companies(page);
  const params = { month: '2026-10', subjectId: subjects[4]!.id };
  const api = '/api/v1/payroll/insights';
  const response = await page.request.get(api, { headers: await headers(page), params });
  expect(response.ok()).toBeTruthy();
  expect(response.headers()['cache-control']).toContain('no-store');
  expect(await response.text()).not.toMatch(/PAY-ARCHIVE-5|employeeId|approvalPath|sourceHash|netSnapshot/);
  // Global validation strips unrelated query fields. The environment must still own the purpose.
  const extra = await page.request.get(api, { headers: await headers(page), params: { ...params, purpose: 'formal' } });
  expect((await extra.json()).data).toMatchObject({ domain: 'validation', subjectId: params.subjectId });
  const invalid = await page.request.get(api, { headers: await headers(page), params: { ...params, month: '2026-13' } });
  expect(invalid.status()).toBe(400);

  await page.evaluate(() => localStorage.clear());
  await login(page, 'EMP002');
  for (const company of subjects.slice(3)) {
    const denied = await page.request.get(api, { params: { ...params, subjectId: company.id }, headers: await headers(page) });
    expect(denied.status()).toBe(403);
  }
  await page.goto('/payroll/insights?month=2026-10&subjectId=' + params.subjectId);
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByTestId('insights-gross')).toHaveCount(0);
});
