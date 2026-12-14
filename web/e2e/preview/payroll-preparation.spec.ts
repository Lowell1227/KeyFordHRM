import { test, expect, type Page } from '@playwright/test';

async function login(page: Page) {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity.task).toBe('payroll-readiness-gaps-20261211');
  expect(identity.database).toBe('hrm_payroll_gaps_20261211');
  const response = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo: 'HR001' } });
  expect(response.ok()).toBe(true);
  const session = (await response.json()).data;
  await page.addInitScript(({ token, expiresIn }) => {
    localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + expiresIn * 1000));
    localStorage.setItem('passwordChangeRequired', 'false');
  }, session);
  const access = await page.request.get('/api/v1/payroll/access', { headers: { authorization: `Bearer ${session.token}` } });
  expect(access.ok()).toBe(true);
  const companies = (await access.json()).data.subjects as Array<{ id: string; name: string }>;
  expect(companies).toHaveLength(4);
  return companies;
}

async function settled(page: Page) {
  await expect(page.getByTestId('payroll-workspace')).toHaveAttribute('aria-busy', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function openInNewTab(page: Page, click: () => Promise<void>) {
  const originalURL = page.url(), opened = page.context().waitForEvent('page');
  await click();
  const target = await opened; await target.waitForLoadState('domcontentloaded');
  await expect(page).toHaveURL(originalURL);
  return target;
}

test('公司支持全选、任选两家和清空，空选不扩大范围', async ({ page }, info) => {
  const companies = await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=calculate'); await settled(page);
  const select = page.getByTestId('payroll-company-select');
  await expect(select).toBeVisible(); await expect(select).toContainText('全选');
  await select.locator('.el-select__wrapper').click();
  const all = page.getByTestId('payroll-company-select-all');
  await expect(all.getByRole('checkbox')).toBeChecked(); await all.click();
  await expect(page.getByText('请选择至少一家公司', { exact: true })).toBeVisible();
  await expect(page.locator('[data-testid="workspace-payroll-row"]:visible')).toHaveCount(0);
  await page.getByRole('option', { name: companies[0]!.name, exact: true }).click();
  await page.getByRole('option', { name: companies[1]!.name, exact: true }).click();
  await page.keyboard.press('Escape'); await settled(page);
  await expect(page.locator('.workspace-context')).toContainText('2 家公司');
  await expect(page.locator('[data-testid="workspace-payroll-row"]:visible')).toHaveCount(4);
  const selected = new URL(page.url()).searchParams.get('subjectIds')!.split(',');
  expect(new Set(selected)).toEqual(new Set(companies.slice(0, 2).map(c => c.id)));
  await page.screenshot({ path: info.outputPath('two-company-selection.png'), fullPage: false, animations: 'disabled' });
  await page.reload(); await settled(page);
  await expect(page.locator('.workspace-context')).toContainText('2 家公司');
  await select.locator('.el-select__wrapper').click(); await all.click();
  await page.keyboard.press('Escape'); await settled(page);
  await expect(page.locator('[data-testid="workspace-payroll-row"]:visible')).toHaveCount(8);
});

test('准备资料与名单在新标签办理，原页保留两家公司和名单筛选', async ({ page }, info) => {
  const companies = await login(page), ids = companies.slice(0, 2).map(c => c.id).join(',');
  await page.goto(`/payroll/monthly?month=2026-11&stage=prepare&subjectIds=${ids}`); await settled(page);
  const guide = page.getByTestId('payroll-preparation-guide');
  await expect(guide).toBeVisible();
  for (const key of ['roster', 'standards', 'deductions', 'attendance']) await expect(guide.getByTestId(`preparation-step-${key}`)).toBeVisible();
  await guide.getByTestId('preparation-step-roster').getByRole('button', { name: /办理说明/ }).click();
  const instructions = page.getByRole('dialog', { name: /工资规则与发薪名单/ });
  await expect(instructions.getByText(/保存草稿.*提交主管审核/).first()).toBeVisible();
  await instructions.getByRole('button', { name: '关闭此对话框' }).click();
  await expect(instructions).toBeHidden();
  await expect(guide).not.toContainText('待处理 0人');
  await page.screenshot({ path: info.outputPath('preparation-guide.png'), fullPage: true, animations: 'disabled' });
  const action = guide.getByTestId('preparation-step-roster').getByRole('button', { name: '核对发薪范围', exact: true }).first();
  await expect(action).toBeEnabled();
  const target = await openInNewTab(page, () => action.click());
  await expect(target).toHaveURL(/\/payroll\/standards\?/);
  const query = new URL(target.url()).searchParams;
  expect(query.get('tab')).toBe('rules'); expect(query.get('month')).toBe('2026-11'); expect(query.get('subjectId')).toBe(companies[0]!.id);
  await expect(target.getByRole('heading', { name: '工资资料', exact: true })).toBeVisible();
  await expect(target.getByRole('tab', { name: '工资规则', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(target.getByTestId('business-list-page')).toHaveAttribute('aria-busy', 'false');
  await target.getByRole('button', { name: '返回月度工资', exact: true }).click();
  await expect(target.getByTestId('payroll-preparation-guide')).toBeVisible();
  const returned = new URL(target.url()).searchParams;
  expect(returned.get('subjectId')).toBe(companies[0]!.id);
  expect(returned.get('month')).toBe('2026-11');
  expect(returned.get('stage')).toBe('prepare');
  await target.close(); await settled(page);
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids.split(',')));
  expect(new URL(page.url()).searchParams.get('stage')).toBe('prepare');
  await expect(page.locator('.workspace-context')).toContainText('2 家公司');
  const details = page.locator('.workspace-roster');
  await details.locator('summary').filter({ hasText: '查看本月发薪名单' }).click();
  await details.getByRole('button', { name: `${companies[0]!.name} · 查看名单`, exact: true }).click();
  const roster = page.getByTestId('monthly-roster'); await expect(roster).toHaveAttribute('aria-busy', 'false');
  await roster.locator('.roster-filter .el-select__wrapper').click();
  await page.getByRole('option', { name: '待补归属', exact: true }).click();
  await expect(roster).toHaveAttribute('aria-busy', 'false');
  const rosterAction = roster.locator('.desktop-result-table button:visible, .mobile-result-list button:visible').first();
  await expect(rosterAction).toBeVisible();
  const rosterTarget = await openInNewTab(page, () => rosterAction.click());
  await expect(rosterTarget).toHaveURL(/\/payroll\/standards\?/);
  const rosterQuery = new URL(rosterTarget.url()).searchParams;
  expect(rosterQuery.get('subjectId')).toBe(companies[0]!.id); expect(rosterQuery.get('month')).toBe('2026-11');
  await expect(rosterTarget.getByRole('heading', { name: '工资资料', exact: true })).toBeVisible();
  await expect(details).toHaveJSProperty('open', true);
  await expect(roster.locator('.roster-filter')).toContainText('待补归属');
  expect(new URL(page.url()).searchParams.get('stage')).toBe('prepare');
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids.split(',')));
  await rosterTarget.close();
});

test('含未授权公司的多选链接停止读取，用户重新选择后才能继续', async ({ page }) => {
  const companies = await login(page), requests: string[] = [];
  page.on('request', req => { if (/\/api\/v1\/payroll\/monthly\?/.test(req.url())) requests.push(req.url()); });
  await page.goto(`/payroll/monthly?month=2026-10&stage=calculate&subjectIds=${companies[0]!.id},ffffffff-ffff-4fff-8fff-ffffffffffff`);
  await expect(page.getByRole('alert')).toContainText(/授权|所选/);
  await expect(page.locator('[data-testid="workspace-payroll-row"]:visible')).toHaveCount(0);
  expect(requests).toHaveLength(0);
});

test('多选总表查看个人明细，刷新和返回保留公司范围', async ({ page }) => {
  const companies = await login(page), ids = companies.slice(0, 2).map(c => c.id).join(',');
  await page.goto(`/payroll/monthly?month=2026-10&stage=calculate&subjectIds=${ids}`); await settled(page);
  const rows = page.locator('[data-testid="workspace-payroll-row"]:visible');
  await expect(rows).toHaveCount(4);
  await page.getByTestId('payroll-workspace-results').getByRole('button', { name: '查看明细', exact: true }).first().click();
  await expect(page.getByTestId('workspace-employee-detail')).toBeVisible();
  await page.reload(); await expect(page.getByTestId('workspace-employee-detail')).toBeVisible();
  await page.getByRole('button', { name: '关闭此对话框', exact: true }).click(); await settled(page);
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids.split(',')));
  await expect(rows).toHaveCount(4);
});

test('工资资料分开本月办理和记录，明确本人送审与主管审核状态', async ({ page }, info) => {
  const companies = await login(page), company = companies.find(subject => subject.name.endsWith('甲'));
  expect(company).toBeDefined();
  const writes: string[] = [];
  await page.route('**/api/v1/**', route => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
    writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.abort('blockedbyclient');
  });
  await page.goto(`/payroll/standards?month=2026-10&subjectId=${company!.id}&tab=standards`);
  await expect(page.getByRole('heading', { name: '工资资料', exact: true })).toBeVisible();
  await expect(page.getByTestId('business-list-page')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('tab', { name: '工资标准', exact: true })).toHaveAttribute('aria-selected', 'true');
  const task = page.getByTestId('payroll-material-task'), filters = page.getByTestId('payroll-material-records');
  await expect(task.getByRole('heading', { name: '本月办理', exact: true })).toBeVisible();
  await expect(task.getByText('本月工资标准与绩效已齐', { exact: true })).toBeVisible();
  await expect(task).toContainText(/待我送审\s*0\s*份/);
  await expect(task).toContainText(/待主管审核\s*0\s*份/);
  await expect(filters.getByRole('heading', { name: '工资标准记录', exact: true })).toBeVisible();
  await expect(page.locator('summary').filter({ hasText: '相关办理' })).toHaveCount(0);
  await expect(filters.getByRole('radio', { name: '本月已发布', exact: true })).toBeChecked();
  for (const label of ['本月已发布', '待我送审', '待主管审核', '全部记录']) await expect(filters.getByText(label, { exact: true })).toBeVisible();
  if (info.project.name === 'mobile') {
    const segmented = filters.locator('.el-segmented');
    expect(await segmented.evaluate(element => {
      const box = element.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && element.scrollWidth <= element.clientWidth;
    })).toBe(true);
  }
  const records = info.project.name === 'mobile'
    ? page.locator('.mobile-result-list .mobile-result-card:visible')
    : page.locator('.desktop-result-table .el-table__body tr.el-table__row:visible');
  await expect(records).toHaveCount(2);
  for (const row of await records.all()) {
    await expect(row).toContainText('已发布');
    await expect(row).toContainText('第 1 版');
  }
  if (info.project.name !== 'mobile') await expect(page.getByRole('columnheader', { name: '修订版本', exact: true })).toBeVisible();
  await expect(page.getByText(/每次保存新草稿会增加一版/)).toBeVisible();
  const evidence = page.getByRole('button', { name: '查看依据', exact: true }).filter({ visible: true }).first();
  await evidence.click();
  const detail = page.getByRole('dialog', { name: '版本依据', exact: true });
  await expect(detail).toBeVisible(); await expect(detail.getByText('高级追溯 · 完整版本', { exact: true })).toBeVisible();
  await detail.getByRole('button', { name: '关闭此对话框', exact: true }).click(); await expect(detail).toBeHidden();
  await filters.getByText('待我送审', { exact: true }).click();
  await expect(filters.getByRole('radio', { name: '待我送审', exact: true })).toBeChecked();
  await expect(page.getByText('本月暂无待我送审资料', { exact: true }).filter({ visible: true })).toBeVisible(); await expect(records).toHaveCount(0);
  await filters.getByText('待主管审核', { exact: true }).click();
  await expect(filters.getByRole('radio', { name: '待主管审核', exact: true })).toBeChecked(); await expect(records).toHaveCount(0);
  await expect(task).toContainText(/待我送审\s*0\s*份/); await expect(task).toContainText(/待主管审核\s*0\s*份/);
  await filters.getByText('全部记录', { exact: true }).click(); await expect(records).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('salary-standard-revisions.png'), fullPage: true, animations: 'disabled' });
  await page.goto(`/payroll/standards?month=2026-11&subjectId=${company!.id}&tab=standards`);
  await expect(page.getByTestId('business-list-page')).toHaveAttribute('aria-busy', 'false');
  await expect(task.getByText('先核对发薪名单', { exact: true })).toBeVisible();
  await expect(filters.getByRole('radio', { name: '本月已发布', exact: true })).toBeChecked();
  await task.getByRole('button', { name: '查看工资规则', exact: true }).click();
  await expect(page.getByRole('tab', { name: '工资规则', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(filters.getByRole('heading', { name: '工资规则记录', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('subjectId')).toBe(company!.id);
  expect(new URL(page.url()).searchParams.get('month')).toBe('2026-11');
  await page.getByRole('tab', { name: '工资标准', exact: true }).click();
  await expect(filters.getByRole('heading', { name: '工资标准记录', exact: true })).toBeVisible();
  await filters.getByText('全部记录', { exact: true }).click(); await expect(records).toHaveCount(2);
  for (const row of await records.all()) await expect(row).toContainText('2026-10');
  expect(new URL(page.url()).searchParams.get('subjectId')).toBe(company!.id);
  expect(new URL(page.url()).searchParams.get('month')).toBe('2026-11');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(writes).toEqual([]);
});
