import { expect, test, type Page } from '@playwright/test';

type Company = { id: string; name: string };
type Candidate = { id: string; affiliationCompanyIds?: string[]; unavailableReason?: string };

async function openRuleDraft(page: Page, month: string) {
  const identity = await page.request.get('/api/v1/__payroll-gaps/identity');
  expect(identity.ok()).toBe(true);
  expect((await identity.json()).data).toMatchObject({
    task: 'payroll-readiness-gaps-20261211', database: 'hrm_payroll_gaps_20261211',
    domain: 'validation', companyCount: 4,
  });
  const login = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo: 'HR001' } });
  expect(login.ok()).toBe(true);
  const session = (await login.json()).data as { token: string; expiresIn: number };
  await page.addInitScript(({ token, expiresIn }) => {
    localStorage.setItem('token', token);
    localStorage.setItem('expiresAt', String(Date.now() + expiresIn * 1000));
    localStorage.setItem('passwordChangeRequired', 'false');
  }, session);
  const access = await page.request.get('/api/v1/payroll/access', { headers: { authorization: `Bearer ${session.token}` } });
  expect(access.ok()).toBe(true);
  const companies = (await access.json()).data.subjects as Company[];
  const company = companies.find(item => item.name.endsWith('甲'));
  if (!company) throw new Error('缺少模拟发薪公司');

  const writes: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && path.startsWith('/api/v1/payroll/')) writes.push(path);
  });
  await page.goto(`/payroll/standards?subjectId=${company.id}&month=${month}&tab=rules`);
  await expect(page.getByTestId('business-list-page')).toHaveAttribute('aria-busy', 'false');
  const candidatesResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/employee-scope-candidates'));
  await page.getByRole('button', { name: '新增规则', exact: true }).first().click();
  const candidates = await candidatesResponse;
  expect(candidates.ok()).toBe(true);
  const availablePeople = (await candidates.json()).data as Candidate[];
  const matchingCompany = availablePeople.filter(person => !person.unavailableReason && person.affiliationCompanyIds?.includes(company.id));
  expect(matchingCompany.length).toBeGreaterThan(0);
  expect(availablePeople.length).toBeGreaterThan(matchingCompany.length);
  return { company, matchingCompany, writes, drawer: page.getByRole('dialog', { name: '工资规则草稿', exact: true }) };
}

test('登录后首次点击薪酬遇到网关暂时不可用时，重读授权并进入月度工资', async ({ page }) => {
  const identity = await page.request.get('/api/v1/__payroll-gaps/identity');
  expect((await identity.json()).data).toMatchObject({ domain: 'validation', companyCount: 4 });
  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('preview-account').click();
  await page.getByRole('option', { name: /\(HR001\)$/ }).click();
  await page.getByTestId('preview-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);

  const writes: string[] = [];
  await page.route('**/api/v1/payroll/**', async route => {
    if (['GET', 'HEAD'].includes(route.request().method())) return route.fallback();
    writes.push(new URL(route.request().url()).pathname);
    await route.abort();
  });
  await page.route('**/api/v1/payroll/access', route => route.fulfill({
    status: 503, json: { code: 503, message: 'Fictional gateway unavailable' },
  }), { times: 1 });
  const accessResponse = (status: number) => page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/v1/payroll/access' && response.status() === status);
  const temporaryError = accessResponse(503), recovered = accessResponse(200);
  const payroll = page.getByTestId('nav-module-compensation');
  await payroll.click();
  await temporaryError;
  await recovered;
  await expect(page).toHaveURL(/\/payroll\/monthly(?:\?|$)/);
  await expect(payroll).toBeVisible();
  await expect(page.getByText('工资月份', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test('本期缺少发薪范围时可以整批按本公司档案纳入，例外单独展开', async ({ page }, info) => {
  const { company, matchingCompany, writes, drawer } = await openRuleDraft(page, '2026-12');
  await drawer.getByRole('button', { name: '适用日期', exact: true }).click();
  const validity = drawer.getByTestId('payroll-rule-validity');
  await expect(validity).toContainText('公司算薪规则');
  await expect(validity).toContainText('结束日期留空会持续适用，直到新版生效');
  await expect(validity).toContainText('没有有效规则的日期会提示缺规则');
  await expect(drawer.getByLabel('生效日期', { exact: true })).toHaveValue('2026-12-01');
  await expect(drawer.getByLabel('结束日期', { exact: true })).toHaveValue('');
  await drawer.getByRole('button', { name: '人员范围', exact: true }).click();

  const scope = drawer.getByTestId('payroll-employee-scope-summary');
  const options = drawer.getByRole('button', { name: '档案范围与人员例外', exact: true });
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  await expect(drawer.getByRole('combobox', { name: '单独纳入的员工', exact: true })).toBeHidden();
  await expect(drawer.getByRole('combobox', { name: '员工档案归属公司', exact: true })).toBeHidden();

  await drawer.getByRole('button', { name: '按本公司档案纳入', exact: true }).click();
  await expect(scope).toContainText(company.name);
  await expect(scope).toContainText(`按档案自动纳入 ${matchingCompany.length} 人`);
  const adoption = drawer.getByRole('button', { name: '确认按本公司档案发薪', exact: true });
  await expect(adoption).toBeVisible();
  await adoption.click();
  await expect(drawer.getByLabel('发薪范围依据', { exact: true })).not.toHaveValue('');
  await expect(scope).toContainText(`按档案自动纳入 ${matchingCompany.length} 人`);

  await options.click();
  await expect(options).toHaveAttribute('aria-expanded', 'true');
  await expect(drawer.getByRole('combobox', { name: '员工档案归属公司', exact: true })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: '单独纳入的员工', exact: true })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: '从自动范围排除', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('draft-personnel-default.png'), animations: 'disabled' });
  expect(writes).toEqual([]);
});

test('日历工作日初稿可手调，来源与依据仍需对照实际安排填写', async ({ page }, info) => {
  const { writes, drawer } = await openRuleDraft(page, '2026-11');
  const calendar = drawer.getByTestId('payroll-work-calendar');
  await drawer.getByRole('button', { name: '工作日日历', exact: true }).click();
  const weekend = calendar.getByRole('checkbox', { name: '2026-11-01', exact: true });
  const weekday = calendar.getByRole('checkbox', { name: '2026-11-02', exact: true });
  await expect(weekend).not.toBeChecked();
  await expect(weekday).not.toBeChecked();
  await calendar.getByRole('button', { name: '按周一至周五生成待核日历', exact: true }).click();
  await expect(calendar).toContainText('日期待核对');
  await expect(calendar.getByRole('checkbox', { checked: true })).toHaveCount(21);
  await expect(weekend).not.toBeChecked();
  await expect(weekday).toBeChecked();
  await expect(calendar.getByLabel('日历来源编号', { exact: true })).toHaveValue('');
  await expect(calendar.getByLabel('日历确认依据', { exact: true })).toHaveValue('');
  await calendar.getByText('1日', { exact: true }).click();
  await calendar.getByText('2日', { exact: true }).click();
  await expect(weekend).toBeChecked();
  await expect(weekday).not.toBeChecked();
  await expect(calendar).toContainText('日期待核对');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('draft-calendar-preset.png'), animations: 'disabled' });
  expect(writes).toEqual([]);
});

test('已审核基本规则可以沿用，生效日期完全错月时不保存', async ({ page }) => {
  const { writes, drawer } = await openRuleDraft(page, '2026-11');
  await expect(drawer.getByTestId('payroll-rule-prefill')).toContainText('已带入 2026-10 已审核规则');
  await drawer.getByRole('button', { name: '适用日期', exact: true }).click();
  const start = drawer.getByLabel('生效日期', { exact: true });
  await expect(start).toHaveValue('2026-11-01');
  await expect(drawer.getByLabel('结束日期', { exact: true })).toHaveValue('');
  await start.fill('2026-12-01');
  await start.press('Tab');
  await drawer.getByRole('button', { name: '保存草稿', exact: true }).click();
  await expect(drawer.getByText('生效日期晚于 2026-11 月末，请切换工资归属月或调整日期', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test('常规项目按需展开，保存草稿自动定位首个待补项目', async ({ page }, info) => {
  const { writes, drawer } = await openRuleDraft(page, '2026-12');
  const section = (name: string) => drawer.getByRole('button', { name, exact: true });
  const scope = section('人员范围');
  const calendar = section('工作日日历');
  const pricing = section('假勤与加班');
  const performance = section('个人绩效');
  const save = drawer.getByRole('button', { name: '保存草稿', exact: true });
  await expect(scope).toHaveAttribute('aria-expanded', 'true');
  for (const panel of [section('适用日期'), calendar, section('工资审批'), pricing, performance]) {
    await expect(panel).toHaveAttribute('aria-expanded', 'false');
  }
  await expect(drawer.getByRole('button', { name: '添加绩效归属月' })).toBeHidden();
  await drawer.getByRole('button', { name: '按本公司档案纳入', exact: true }).click();
  await pricing.click();
  await expect(drawer.getByLabel('正常工资小时单价', { exact: true })).toBeVisible();
  await save.click();
  await expect(scope).toHaveAttribute('aria-expanded', 'true');
  await expect(pricing).toHaveAttribute('aria-expanded', 'false');
  await expect(drawer.getByRole('alert').filter({ hasText: '请核对人员范围、工作日日历' })).toBeVisible();

  await drawer.getByRole('button', { name: '确认按本公司档案发薪', exact: true }).click();
  await save.click();
  await expect(calendar).toHaveAttribute('aria-expanded', 'true');
  await expect(drawer.getByRole('combobox', { name: '舍入规则', exact: true })).toBeVisible();
  await expect(drawer.getByText('请填写日历来源编号、确认依据并选择应出勤日期', { exact: true })).toBeVisible();
  await expect(drawer.getByText('请核对工作日日历。', { exact: true })).toBeVisible();
  await section('工资审批').click();
  await expect(drawer.getByLabel('正式启用月份', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('rule-sections.png'), animations: 'disabled' });
});
