import { test, expect, type Page } from '@playwright/test';

type Company = { id: string; name: string };
async function login(page: Page): Promise<Company[]> {
  const marker = await page.request.get('/api/v1/__payroll-gaps/identity');
  expect(marker.ok()).toBe(true);
  expect((await marker.json()).data).toMatchObject({ task: 'payroll-readiness-gaps-20261211', database: 'hrm_payroll_gaps_20261211', domain: 'validation', companyCount: 4 });
  await page.goto('/login');
  await page.getByTestId('preview-account').click();
  await page.getByRole('option', { name: /\(HR001\)$/ }).click();
  const auth = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/auth/test-login') && response.request().method() === 'POST');
  await page.getByTestId('preview-login').click();
  const response = await auth;
  expect(response.ok()).toBe(true);
  const session = (await response.json()).data;
  const access = await page.request.get('/api/v1/payroll/access', { headers: { authorization: `Bearer ${session.token}` } });
  expect(access.ok()).toBe(true);
  await expect(page).toHaveURL(/\/dashboard$/);
  return (await access.json()).data.subjects as Company[];
}

async function openMaterials(page: Page, company: Company, month: string, tab = 'rules') {
  await page.goto(`/payroll/standards?subjectId=${company.id}&month=${month}&tab=${tab}`);
  await expect(page.getByTestId('business-list-page')).toHaveAttribute('aria-busy', 'false');
  return page.getByTestId('payroll-material-task');
}

async function blockWrites(page: Page) {
  const writes: string[] = [];
  await page.route('**/api/v1/payroll/**', route => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
    writes.push(new URL(route.request().url()).pathname);
    return route.abort('blockedbyclient');
  });
  return writes;
}

test('工资规则十月沿用、十二月首建入口及错误修正和撤销', async ({ page }, info) => {
  const companies = await login(page), company = companies.find(row => row.name.endsWith('甲'))!;
  expect(company).toBeDefined();
  const writes = await blockWrites(page);
  const task = await openMaterials(page, company, '2026-10');
  await expect(task).toContainText('本月有已发布工资规则');
  await expect(task).toContainText('按生效日期沿用');
  await expect(task.getByRole('button', { name: '查看工资标准', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '新增规则', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '变更规则', exact: true })).toBeVisible();
  await expect(task).not.toContainText(/待我送审\s*0\s*份|待主管审核\s*0\s*份/);
  await task.getByRole('button', { name: '查看工资标准', exact: true }).click();
  await expect(task).toContainText('本月工资标准与绩效已齐');
  await expect(task).toContainText('本月可沿用有效的个人工资标准');
  await expect(page.getByRole('tab', { name: '工资标准', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('payroll-material-usage')).not.toHaveAttribute('open', '');
  await page.screenshot({ path: info.outputPath('october-adopted.png'), animations: 'disabled' });

  await openMaterials(page, company, '2026-12');
  await expect(task).toContainText('本月暂无适用的已发布规则');
  await expect(task.getByRole('button', { name: '新增规则', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '新增规则', exact: true })).toHaveCount(1);
  const candidates = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/employee-scope-candidates'));
  await task.getByRole('button', { name: '新增规则', exact: true }).click();
  expect((await candidates).ok()).toBe(true);
  const form = page.getByRole('dialog', { name: '工资规则草稿' });
  await expect(form).toContainText('公司发薪范围、日历、计薪口径及审批适用于生效期间');
  await form.getByRole('button', { name: '适用日期', exact: true }).click();
  const date = form.getByLabel('生效日期', { exact: true });
  await expect(date).toHaveValue('2026-12-01');
  await date.fill('2027-01-01'); await date.press('Tab');
  await form.getByRole('button', { name: '保存草稿' }).click();
  await expect(form).toContainText('生效日期晚于 2026-12 月末');
  await expect(date).toBeFocused();
  await date.fill('2026-12-02'); await date.press('Tab');
  await expect(form.getByText('生效日期晚于 2026-12 月末，请切换工资归属月或调整日期')).toBeHidden();
  await form.getByRole('button', { name: '撤销填写' }).click();
  await page.getByRole('button', { name: '恢复内容' }).click();
  await expect(date).toHaveValue('2026-12-01');
  await form.getByRole('button', { name: '取消' }).click();
  await expect(form).toBeHidden();
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

// Keep both historical and December fixtures untouched. This test may create or replace an own draft
// for fictional company D limited to November; no submission or publication is allowed.
test('仅十一月的虚构规则草稿，校验失败修正后保存并出现待送审', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', '一次真实隔离草稿写入即可');
  const companies = await login(page), company = companies.find(row => row.name.endsWith('丁'))!;
  expect(company).toBeDefined();
  const task = await openMaterials(page, company, '2026-11');
  const fixtureMarker = 'payroll-material-task-20261219-owned';
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const ruleList = await page.request.get(`/api/v1/payroll/rules?subjectId=${company.id}`, { headers: { authorization: `Bearer ${token}` } });
  expect(ruleList.ok()).toBe(true);
  const ownedDrafts = (await ruleList.json()).data.filter((row: any) => row.subjectId === company.id && row.status === 'draft'
    && row.effectiveFrom.slice(0, 10) === '2026-11-01' && row.effectiveTo?.slice(0, 10) === '2026-11-30'
    && row.config.workCalendars?.['2026-11']?.sourceVersion === fixtureMarker);
  expect(ownedDrafts.length).toBeLessThanOrEqual(1);
  const ownedDraft = ownedDrafts[0];
  let successfulWrites = 0;
  await page.route('**/api/v1/payroll/**', route => {
    const request = route.request();
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.continue();
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/payroll/rules') {
      const payload = request.postDataJSON();
      expect(payload.subjectId).toBe(company.id);
      expect(payload.effectiveFrom).toBe('2026-11-01');
      expect(payload.effectiveTo).toBe('2026-11-30');
      expect(payload.config.workCalendars['2026-11'].sourceVersion).toBe(fixtureMarker);
      expect(payload.replacesDraftId).toBe(ownedDraft?.id);
      expect(payload.expectedVersion).toBe(ownedDraft?.version);
      successfulWrites++;
      return route.continue();
    }
    return route.abort('blockedbyclient');
  });
  if (ownedDraft) {
    await task.getByRole('button', { name: '查看待送审' }).click();
    const row = page.locator('.desktop-result-table .el-table__body tr.el-table__row:visible').filter({ hasText: '草稿' })
      .filter({ has: page.getByRole('cell', { name: `第 ${ownedDraft.version} 版`, exact: true }) });
    await expect(row).toHaveCount(1);
    await row.getByRole('button', { name: '更多' }).click();
    await page.getByRole('menuitem', { name: '修改草稿' }).click();
  } else {
    await task.getByRole('button', { name: '新增规则', exact: true }).click();
  }
  const form = page.getByRole('dialog', { name: /工资规则(草稿)?$/ });
  await form.getByRole('button', { name: '适用日期', exact: true }).click();
  const start = form.getByLabel('生效日期', { exact: true });
  const end = form.getByLabel('结束日期', { exact: true });
  await end.fill('2026-12-31'); await end.press('Tab');
  await start.fill('2026-12-01'); await start.press('Tab');
  await form.getByRole('button', { name: '保存草稿' }).click();
  await expect(form).toContainText('生效日期晚于 2026-11 月末');
  await start.fill('2026-11-01'); await start.press('Tab');
  await end.fill('2026-11-30'); await end.press('Tab');
  await form.getByRole('button', { name: '人员范围', exact: true }).click();
  const scope = form.getByRole('button', { name: '按本公司档案纳入' });
  if (await scope.isVisible()) await scope.click();
  const confirm = form.getByRole('button', { name: '确认按本公司档案发薪' });
  if (await confirm.isVisible()) await confirm.click();
  await expect(form.getByLabel('发薪范围依据', { exact: true })).not.toHaveValue('');
  await form.getByRole('button', { name: '工作日日历', exact: true }).click();
  const calendar = form.getByTestId('payroll-work-calendar');
  const generator = calendar.getByRole('button', { name: '按周一至周五生成待核日历' });
  if (await generator.isVisible()) await generator.click();
  await calendar.getByLabel('日历来源编号').fill(fixtureMarker);
  await calendar.getByLabel('日历确认依据').fill('虚构隔离界面验收');
  const rounding = form.getByRole('combobox', { name: '舍入规则' });
  await rounding.locator('xpath=ancestor::div[contains(@class, "el-select__wrapper")]').click();
  await page.getByRole('option', { name: '按员工工资项汇总后四舍五入到分' }).click();
  await form.getByRole('button', { name: '工资审批', exact: true }).click();
  const cutover = form.getByLabel('正式启用月份', { exact: true });
  await cutover.fill('2026-11'); await cutover.press('Tab');
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/payroll/rules' && response.request().method() === 'POST');
  await form.getByRole('button', { name: '保存草稿' }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  expect((await response.json()).data).toMatchObject({ status: 'draft', subjectId: company.id });
  await expect(form).toBeHidden();
  await expect(task).toContainText('草稿已保存，待送审');
  await expect(task.getByRole('button', { name: '提交主管审核', exact: true })).toBeVisible();
  expect(successfulWrites).toBe(1);
});
