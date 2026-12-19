import { test, expect, type Page } from '@playwright/test';

async function login(page: Page) {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity.task).toBe('payroll-readiness-gaps-20261211');
  expect(identity.database).toBe('hrm_payroll_gaps_20261211');
  const response = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo: 'HR001' } });
  expect(response.ok()).toBe(true);
  const session = (await response.json()).data;
  await page.context().addInitScript(({ token, expiresIn }) => {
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

test('先核对两家名单，必要时在新标签维护归属', async ({ page }, info) => {
  const companies = await login(page), ids = companies.slice(0, 2).map(c => c.id).join(',');
  await page.goto(`/payroll/monthly?month=2026-11&stage=prepare&subjectIds=${ids}`); await settled(page);
  const guide = page.getByTestId('payroll-preparation-guide');
  await expect(guide).toBeVisible();
  for (const key of ['roster', 'standards', 'deductions', 'attendance']) await expect(guide.getByTestId(`preparation-step-${key}`)).toBeVisible();
  await guide.getByTestId('preparation-step-roster').getByRole('button', { name: /办理说明/ }).click();
  const instructions = page.getByRole('dialog', { name: /核对发薪名单/ });
  await expect(instructions.getByText(/保存草稿并提交主管审核/).first()).toBeVisible();
  await instructions.getByRole('button', { name: '关闭此对话框' }).click();
  await expect(instructions).toBeHidden();
  await expect(guide).not.toContainText('待处理 0人');
  const action = guide.getByTestId('preparation-step-roster').getByRole('button', { name: '核对发薪范围', exact: true }).first();
  await expect(action).toBeEnabled();
  const originalURL = page.url();
  await action.click();
  const dialog = page.getByRole('dialog', { name: '本月发薪名单', exact: true });
  const roster = dialog.getByTestId('monthly-roster');
  await expect(roster).toHaveAttribute('aria-busy', 'false');
  await expect(roster.locator('.roster-filter').nth(0)).toContainText('全部所选公司');
  await expect(roster.locator('.roster-filter').nth(1)).toContainText('变动和异常');
  const summary = roster.getByRole('list', { name: '各公司名单确认状态' });
  await expect(summary.getByRole('listitem')).toHaveCount(2);
  const originalCompany = summary.getByRole('listitem').filter({ hasText: companies[0]!.name });
  const settings = originalCompany.getByRole('button', { name: '设置发薪归属' });
  await expect(settings).toBeVisible();
  const target = await openInNewTab(page, () => settings.click());
  await expect(target).toHaveURL(/\/payroll\/standards\?/);
  const query = new URL(target.url()).searchParams;
  expect(query.get('tab')).toBe('rules'); expect(query.get('month')).toBe('2026-11'); expect(query.get('subjectId')).toBe(companies[0]!.id);
  await expect(target.getByRole('tab', { name: '工资规则', exact: true })).toHaveAttribute('aria-selected', 'true');
  await target.close();
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: info.outputPath('monthly-roster.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '关闭此对话框' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(originalURL);
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids.split(',')));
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
  await expect(task.getByRole('heading', { name: '个人工资标准与绩效', exact: true })).toBeVisible();
  await expect(task.getByText('本月工资标准与绩效已齐', { exact: true })).toBeVisible();
  await expect(task).not.toContainText(/待我送审\s*0\s*份/);
  await expect(task).not.toContainText(/待主管审核\s*0\s*份/);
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
  await expect(task).toContainText('本月可沿用有效的个人工资标准');
  await expect(page.getByTestId('payroll-material-usage')).not.toHaveAttribute('open', '');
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
  await expect(task).not.toContainText(/待我送审\s*0\s*份/); await expect(task).not.toContainText(/待主管审核\s*0\s*份/);
  await filters.getByText('全部记录', { exact: true }).click(); await expect(records).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('salary-standard-revisions.png'), fullPage: true, animations: 'disabled' });
  await page.goto(`/payroll/standards?month=2026-11&subjectId=${company!.id}&tab=standards`);
  await expect(page.getByTestId('business-list-page')).toHaveAttribute('aria-busy', 'false');
  await expect(task.getByText('先核对发薪名单', { exact: true })).toBeVisible();
  await expect(filters.getByRole('radio', { name: '本月已发布', exact: true })).toBeChecked();
  const rosterLink = task.getByRole('link', { name: '核对发薪范围', exact: true });
  await expect(rosterLink).toHaveAttribute('target', '_blank');
  const [roster] = await Promise.all([page.context().waitForEvent('page'), rosterLink.click()]);
  await expect(roster).toHaveURL(url => url.pathname === '/payroll/monthly' && url.searchParams.get('panel') === 'roster');
  expect(new URL(roster.url()).searchParams.get('subjectId')).toBe(company!.id);
  expect(new URL(roster.url()).searchParams.get('month')).toBe('2026-11');
  await roster.close();
  await page.getByRole('tab', { name: '工资规则', exact: true }).click();
  await expect(filters.getByRole('heading', { name: '工资规则记录', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '工资标准', exact: true }).click();
  await expect(filters.getByRole('heading', { name: '工资标准记录', exact: true })).toBeVisible();
  await filters.getByText('全部记录', { exact: true }).click(); await expect(records).toHaveCount(2);
  for (const row of await records.all()) await expect(row).toContainText('2026-10');
  expect(new URL(page.url()).searchParams.get('subjectId')).toBe(company!.id);
  expect(new URL(page.url()).searchParams.get('month')).toBe('2026-11');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(writes).toEqual([]);
});
