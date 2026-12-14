import { expect, test, type Page } from '@playwright/test';

const scopeMonth = '2026-10';
const rosterApi = '/api/v1/payroll/monthly/roster';
const confirmApi = rosterApi + '/confirm';
const workspace = '/payroll/monthly';
type Company = { id: string; name: string };

function rosterLink(month: string, company?: Company) {
  const query = new URLSearchParams({ month, stage: 'prepare', panel: 'roster' });
  if (company) query.set('subjectIds', company.id);
  return workspace + '?' + query;
}

async function login(page: Page, employeeNo = 'HR001') {
  const marker = await page.request.get('/api/v1/__payroll-gaps/identity');
  expect(marker.ok()).toBe(true);
  expect((await marker.json()).data).toMatchObject({
    task: 'payroll-readiness-gaps-20261211',
    database: 'hrm_payroll_gaps_20261211',
    domain: 'validation',
    companyCount: 4,
  });
  const response = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo } });
  expect(response.ok()).toBe(true);
  const session = (await response.json()).data;
  await page.addInitScript(({ token, expiresIn }) => {
    localStorage.setItem('token', token);
    localStorage.setItem('expiresAt', String(Date.now() + expiresIn * 1000));
    localStorage.setItem('passwordChangeRequired', 'false');
  }, session);
  const headers = { authorization: 'Bearer ' + session.token };
  const access = await page.request.get('/api/v1/payroll/access', { headers });
  expect(access.ok()).toBe(true);
  const companies: Company[] = (await access.json()).data.subjects;
  return { companies, headers };
}

async function openedRoster(page: Page) {
  const panel = page.getByRole('dialog', { name: '本月发薪名单', exact: true });
  const roster = panel.getByTestId('monthly-roster');
  await expect(roster).toHaveAttribute('aria-busy', 'false');
  await expect(roster.getByRole('list', { name: '各公司名单确认状态' })).toBeVisible();
  return roster;
}

function trackPayrollWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (!['GET', 'OPTIONS', 'HEAD'].includes(request.method()) && pathname.startsWith('/api/v1/payroll/')) {
      writes.push(pathname);
    }
  });
  return writes;
}

test('四家公司同月看名单，本公司的确认刷新后仍可查', async ({ page }, info) => {
  const { companies } = await login(page);
  expect(companies).toHaveLength(4);
  const company = companies.find(item => item.name.endsWith('甲'));
  expect(company).toBeDefined();
  const writes = trackPayrollWrites(page);
  await page.goto(workspace + '?month=' + scopeMonth + '&stage=prepare');
  await page.getByRole('button', { name: '查看本月发薪名单', exact: true }).click();
  const roster = await openedRoster(page);
  const companyRows = roster.getByRole('listitem');
  await expect(companyRows).toHaveCount(4);
  for (const item of companies) await expect(companyRows.filter({ hasText: item.name })).toHaveCount(1);
  await expect(roster).toContainText('变动和异常');
  const ownRow = companyRows.filter({ hasText: company!.name });
  await expect(ownRow).toContainText(/人已纳入/);
  const confirmation = ownRow.getByRole('button', { name: '确认本月名单', exact: true });
  const alreadyConfirmed = await ownRow.getByText(/名单已确认/).count();
  if (!alreadyConfirmed) {
    await expect(confirmation).toBeEnabled();
    const response = page.waitForResponse(result => new URL(result.url()).pathname === confirmApi
      && result.request().method() === 'POST');
    await confirmation.click();
    const accepted = await response;
    expect(accepted.status()).toBe(201);
    expect(accepted.request().postDataJSON()).toMatchObject({ subjectId: company!.id, month: scopeMonth });
    expect((await accepted.json()).data.state).toBe('confirmed');
  }
  await expect(ownRow.getByText(/名单已确认/)).toBeVisible();
  await page.reload();
  const reopened = await openedRoster(page);
  await expect(reopened.getByRole('listitem').filter({ hasText: company!.name }).getByText(/名单已确认/)).toBeVisible();
  await expect(reopened.getByRole('listitem').filter({ hasText: company!.name })
    .getByRole('button', { name: '确认本月名单', exact: true })).toHaveCount(0);
  expect(writes).toEqual(alreadyConfirmed ? [] : [confirmApi]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('monthly-roster.png'), animations: 'disabled' });
});

test('无已审名单时沿用本公司本月的规则维护入口', async ({ page }) => {
  const { companies } = await login(page);
  const company = companies.find(item => item.name.endsWith('丁'))!;
  const month = '2026-12';
  const writes = trackPayrollWrites(page);
  await page.goto(rosterLink(month, company));
  const roster = await openedRoster(page);
  const row = roster.getByRole('listitem').filter({ hasText: company.name });
  await expect(row.getByText(/暂无已审核的发薪名单|尚无已审核的发薪名单/)).toBeVisible();
  await expect(row.getByRole('button', { name: '确认本月名单', exact: true })).toHaveCount(0);
  const newTab = page.context().waitForEvent('page');
  await row.getByRole('button', { name: '设置发薪归属', exact: true }).click();
  const tab = await newTab;
  try {
    await expect(tab).toHaveURL(/\/payroll\/standards\?/);
    const target = new URL(tab.url());
    expect(target.searchParams.get('subjectId')).toBe(company.id);
    expect(target.searchParams.get('month')).toBe(month);
    expect(target.searchParams.get('tab')).toBe('rules');
  } finally {
    await tab.close();
  }
  expect(writes).toEqual([]);
});

test('窄权身份只看到已授权公司的名单，审批身份仍不能读取发薪候选', async ({ page, browser }) => {
  const { companies, headers } = await login(page, 'EMP002');
  expect(companies).toHaveLength(1);
  const [company] = companies;
  expect(company.name).toMatch(/丁$/);
  const writes = trackPayrollWrites(page);
  await page.goto(rosterLink(scopeMonth));
  const roster = await openedRoster(page);
  const rows = roster.getByRole('listitem');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(company.name);
  await expect(roster.getByRole('button', { name: '确认本月名单', exact: true })).toHaveCount(0);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5188' });
  try {
    const approvalPage = await context.newPage();
    const approval = await login(approvalPage, 'VP001');
    const unauthorized = approval.companies.find(item => item.id !== company.id)!;
    const filters = new URLSearchParams({ subjectId: unauthorized.id, month: scopeMonth });
    const denied = await page.request.get(rosterApi + '?' + filters, { headers });
    expect(denied.status()).toBe(403);
    const approvalsOnly = await approvalPage.request.get(rosterApi + '?' + filters, { headers: approval.headers });
    expect(approvalsOnly.status()).toBe(403);
  } finally {
    await context.close();
  }
  expect(writes).toEqual([]);
});
