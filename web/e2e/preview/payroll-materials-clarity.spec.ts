import { test, expect, type Page } from '@playwright/test';

async function login(page: Page) {
  const marker = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(marker.task).toBe('payroll-readiness-gaps-20261211');
  expect(marker.database).toBe('hrm_payroll_gaps_20261211');
  const response = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo: 'HR001' } });
  expect(response.ok()).toBe(true);
  const session = (await response.json()).data;
  await page.context().addInitScript(({ token, expiresIn }) => {
    localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + expiresIn * 1000));
    localStorage.setItem('passwordChangeRequired', 'false');
  }, session);
  const access = await page.request.get('/api/v1/payroll/access', { headers: { authorization: `Bearer ${session.token}` } });
  expect(access.ok()).toBe(true);
  return (await access.json()).data.subjects[0] as { id: string; name: string };
}

test('本月适用版本与原批次冻结依据分清，查看依据保留历史', async ({ page }, info) => {
  const company = await login(page);
  const adoption = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/payroll/material-usage'));
  await page.goto(`/payroll/standards?subjectId=${company.id}&month=2026-10&tab=rules`);
  const result = await adoption; expect(result.status()).toBe(200);
  const data = (await result.json()).data;
  expect(data.subjectId).toBe(company.id); expect(data.month).toBe('2026-10');
  expect(JSON.stringify(data)).not.toMatch(/"(?:fixedMonthly|performanceBase|config|submittedBy|user)"/);
  await expect(page.getByTestId('business-list-page')).toHaveAttribute('aria-busy', 'false');
  const usage = page.getByTestId('payroll-material-usage');
  if (!await usage.evaluate((element: HTMLDetailsElement) => element.open)) await usage.locator('summary').click();
  await expect(usage.getByText(/按当前已审资料推算本月适用/)).toBeVisible();
  await expect(usage).toContainText('工资计算记录中的冻结依据');
  await expect(usage).toContainText('公司工资规则');
  await expect(page.getByRole('columnheader', { name: '本月适用', exact: true }).or(page.locator('.mobile-result-list').getByText(/本月适用：/).first()).first()).toBeVisible();
  const records = page.locator('.desktop-result-table:visible,.mobile-result-list:visible');
  await records.getByRole('button', { name: '查看依据', exact: true }).first().click();
  const detail = page.getByRole('dialog', { name: '版本依据', exact: true });
  await expect(detail.getByRole('heading', { name: '本月适用情况 · 2026-10', exact: true })).toBeVisible();
  await expect(detail).toContainText('原批次的实际采用依据以工资计算记录为准');
  await expect(detail.getByText('高级追溯 · 完整版本', { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('subjectId')).toBe(company.id);
  expect(new URL(page.url()).searchParams.get('month')).toBe('2026-10');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('rule-adoption-evidence.png'), fullPage: false, animations: 'disabled' });
});

test('规则预览可核对发薪范围，必填时机清楚且日历按星期对齐，撤销不写业务数据', async ({ page }, info) => {
  const company = await login(page), writes: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/v1/payroll/')) writes.push(new URL(request.url()).pathname); });
  await page.goto(`/payroll/standards?subjectId=${company.id}&month=2026-11&tab=rules`);
  await expect(page.getByTestId('business-list-page')).toHaveAttribute('aria-busy', 'false');
  const candidates = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/payroll/employee-scope-candidates'));
  await page.getByRole('button', { name: '新增规则', exact: true }).first().click();
  expect((await candidates).status()).toBe(200);
  const drawer = page.getByRole('dialog', { name: '工资规则草稿', exact: true });
  await expect(drawer.getByRole('heading', { name: '发薪人员', exact: true })).toBeVisible();
  const exceptions = drawer.getByRole('button', { name: '档案范围与人员例外', exact: true });
  await expect(exceptions).toBeVisible();
  if (await exceptions.getAttribute('aria-expanded') === 'false') await exceptions.click();
  await expect(drawer.getByRole('combobox', { name: '单独纳入的员工', exact: true })).toBeEnabled();
  await expect(drawer.getByTestId('payroll-rule-prefill')).toContainText('已带入 2026-10 已审核规则');
  await expect(drawer.getByTestId('payroll-draft-requirements')).toContainText('保存草稿必填');
  await expect(drawer.getByRole('group', { name: '工资规则填写分区' })).toBeVisible();
  const calendar = drawer.getByTestId('payroll-work-calendar');
  await drawer.getByRole('button', { name: '工作日日历', exact: true }).click();
  await expect(calendar.getByLabel('日历来源编号', { exact: true })).toBeVisible();
  await expect(calendar).toContainText('与工资资料的修订版本不同');
  expect(await calendar.locator('.weekday').allTextContents()).toEqual(['周一','周二','周三','周四','周五','周六','周日']);
  await expect(calendar.getByRole('checkbox')).toHaveCount(30);
  expect(await calendar.locator('.workdays').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(7);
  const sunday = await calendar.locator('.weekday').nth(6).boundingBox(), first = await calendar.locator('[data-work-date="2026-11-01"]').boundingBox();
  expect(Math.abs(first!.x - sunday!.x)).toBeLessThan(1);
  await expect(calendar.getByRole('checkbox', { name: '2026-11-01', exact: true })).not.toBeChecked();
  await calendar.getByLabel('日历来源编号', { exact: true }).fill('虚构界面核对，不保存');
  await calendar.getByText('1日', { exact: true }).click();
  await expect(calendar.getByRole('checkbox', { name: '2026-11-01', exact: true })).toBeChecked();
  await drawer.getByRole('button', { name: '撤销填写', exact: true }).click();
  await page.getByRole('button', { name: '恢复内容', exact: true }).click();
  await expect(calendar.getByLabel('日历来源编号', { exact: true })).toHaveValue('');
  await expect(calendar.getByRole('checkbox', { name: '2026-11-01', exact: true })).not.toBeChecked();
  await drawer.getByRole('button', { name: '工资审批', exact: true }).click();
  await expect(drawer.getByRole('combobox', { name: '最终审批人', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await drawer.getByRole('button', { name: '工作日日历', exact: true }).click();
  await expect(drawer.locator('#payroll-rule-calendar')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('rule-calendar-week-alignment.png'), fullPage: false, animations: 'disabled' });
  await drawer.getByRole('button', { name: '取消', exact: true }).click();
  expect(writes).toEqual([]);
});

test('规则草稿按归属月带入生效日，日期完全错月时不能保存', async ({ page }) => {
  const company = await login(page), writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/payroll/rules')) writes.push(request.url());
  });
  await page.goto(`/payroll/standards?subjectId=${company.id}&month=2026-11&tab=rules`);
  await expect(page.getByTestId('business-list-page')).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: '新增规则', exact: true }).first().click();
  const drawer = page.getByRole('dialog', { name: '工资规则草稿', exact: true });
  await drawer.getByRole('button', { name: '适用日期', exact: true }).click();
  const effectiveFrom = drawer.getByLabel('生效日期', { exact: true });
  await expect(effectiveFrom).toHaveValue('2026-11-01');
  await expect(drawer.getByLabel('结束日期', { exact: true })).toHaveValue('');
  await effectiveFrom.fill('2026-12-01');
  await effectiveFrom.press('Tab');
  await drawer.getByRole('button', { name: '保存草稿', exact: true }).click();
  await expect(drawer.getByText('生效日期晚于 2026-11 月末，请切换工资归属月或调整日期', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});
