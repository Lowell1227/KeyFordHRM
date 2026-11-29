import { test, expect, type Page, type Response } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PayrollMonthlySummary, PayrollMonthlyRosterResult } from '../../src/types/payroll-monthly.types';

// The integration owner supplies a private manifest for an already prepared fictional backend.
type Actor = { employeeNo: string; password?: string };
type Fixture = {
  fictional: true;
  subjectId: string;
  month: string;
  arbitraryMonth: string;
  actors: { editor: Actor; restricted: Actor; noAccess: Actor };
};
const fixturePath = process.env.HRM_PAYROLL_OCTOBER_FIXTURE;
test.skip(!fixturePath, 'Requires the integration-owned fictional October backend and private fixture manifest');
test.use({ trace: 'off', video: 'off' });
const fixture = (): Fixture => {
  const value = JSON.parse(readFileSync(fixturePath!, 'utf8')) as Fixture;
  expect(value.fictional).toBe(true);
  expect(value.month).toBe('2026-10');
  expect(value.arbitraryMonth).toMatch(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/);
  expect(value.arbitraryMonth).not.toBe(value.month);
  return value;
};
const target = (f: Fixture, month = f.month) => `/payroll/monthly?subjectId=${encodeURIComponent(f.subjectId)}&month=${month}`;
const isRead = (response: Response, suffix: string) => response.request().method() === 'GET' && new URL(response.url()).pathname === `/api/v1/payroll/monthly${suffix}`;
async function login(page: Page, actor: Actor) {
  const failures: Array<{ path: string; status?: number; failure?: string }> = [];
  page.on('response', value => { if (value.status() >= 400) failures.push({ path: new URL(value.url()).pathname, status: value.status() }); });
  page.on('requestfailed', value => failures.push({ path: new URL(value.url()).pathname, failure: value.failure()?.errorText }));
  await page.goto('/login');
  expect(['localhost', '127.0.0.1']).toContain(new URL(page.url()).hostname);
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto('/login');
  if (actor.password) {
    await page.getByTestId('password-login-toggle').click();
    await page.getByTestId('login-employee-no').fill(actor.employeeNo);
    await page.getByTestId('login-password').fill(actor.password);
    await page.getByTestId('login-submit').click();
  } else {
    await page.getByTestId('preview-account').click();
    await page.getByRole('option').filter({ hasText: `(${actor.employeeNo})` }).click();
    await page.getByTestId('preview-login').click();
  }
  try { await expect(page).toHaveURL(/\/dashboard/); }
  catch (cause) {
    await page.getByTestId('login-password').fill('').catch(() => undefined);
    writeFileSync(resolve('../test-results/payroll-october/login-navigation-failure.json'), JSON.stringify(failures));
    throw cause;
  }
}
async function readSummary(page: Page, url: string) {
  const response = page.waitForResponse(value => isRead(value, ''));
  await page.goto(url);
  const result = await response;
  expect(result.status()).toBe(200);
  return (await result.json()).data as PayrollMonthlySummary;
}
async function chooseStatus(page: Page, label: string) {
  const select = page.getByTestId('monthly-roster').locator('.roster-filter');
  await select.locator('.el-select__wrapper').click();
  const combo = select.getByRole('combobox'); await expect(combo).toHaveAttribute('aria-expanded', 'true');
  const list = page.locator(`[id="${await combo.getAttribute('aria-controls')}"]`);
  await expect(list).toBeVisible(); await list.getByRole('option', { name: label, exact: true }).click();
}
async function screenshot(page: Page, path: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
}

test('real monthly summary and server-paged roster keep October and any selected month on PC/mobile', async ({ page }, info) => {
  const f = fixture(); await login(page, f.actors.editor);
  const rosterResponse = page.waitForResponse(value => isRead(value, '/roster'));
  const summary = await readSummary(page, target(f));
  expect(summary.canReadRoster).toBe(true);
  expect(summary.month).toBe(f.month);
  await expect(page.getByTestId('monthly-purpose')).toContainText(summary.purpose === 'reconciliation' ? '历史工资对账' : '隔离验证');
  const first = await rosterResponse; expect(first.status()).toBe(200);
  const list = (await first.json()).data as PayrollMonthlyRosterResult;
  expect(list.total, 'Prepared fixture must have >20 visible fictional candidates to exercise a partial last page').toBeGreaterThan(list.pageSize);
  expect(list.total % list.pageSize).not.toBe(0);
  const pager = page.getByTestId('monthly-roster').locator('.el-pagination');
  const lastPage = Math.ceil(list.total / list.pageSize);
  let last = list;
  for (let index = 1; index < lastPage; index++) {
    const next = page.waitForResponse(value => isRead(value, '/roster') && new URL(value.url()).searchParams.get('page') === String(index + 1));
    await pager.locator('.btn-next').click();
    const response = await next; expect(response.status()).toBe(200); last = (await response.json()).data;
  }
  await expect(pager.locator('.btn-next')).toBeDisabled();
  expect(last.page).toBe(lastPage); expect(last.rows.length).toBe(list.total % list.pageSize);
  const mobile = (page.viewportSize()?.width ?? 1440) <= 768;
  const visibleList = page.getByTestId(mobile ? 'monthly-roster-mobile' : 'monthly-roster-table');
  for (const row of last.rows) await expect(visibleList).toContainText(row.name);
  const filtered = page.waitForResponse(value => isRead(value, '/roster') && new URL(value.url()).searchParams.get('status') === 'conflict');
  await chooseStatus(page, '日期或归属冲突');
  const filteredResponse = await filtered; expect(filteredResponse.status()).toBe(200);
  expect(new URL(filteredResponse.url()).searchParams.get('page')).toBe('1');
  await expect(page.getByTestId('monthly-roster-mobile')).toBeVisible({ visible: mobile });
  await expect(page.getByTestId('monthly-roster-table')).toBeVisible({ visible: !mobile });
  await screenshot(page, info.outputPath(`monthly-${info.project.name}.png`));
  if (summary.nextAction) {
    await page.getByTestId('monthly-next').getByRole('button', { name: summary.nextAction.label, exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('month')).toBe(f.month);
    expect(new URL(page.url()).searchParams.get('subjectId')).toBe(f.subjectId);
  }
  const any = await readSummary(page, target(f, f.arbitraryMonth));
  expect(any.month).toBe(f.arbitraryMonth);
  await page.reload(); await expect(page.getByTestId('payroll-monthly')).toContainText(f.arbitraryMonth);
});

test('real restricted role reads only its summary and never issues a roster request', async ({ page }) => {
  const f = fixture(); await login(page, f.actors.restricted);
  const requests: string[] = [];
  page.on('request', value => { if (new URL(value.url()).pathname === '/api/v1/payroll/monthly/roster') requests.push(value.url()); });
  const summary = await readSummary(page, target(f)); expect(summary.canReadRoster).toBe(false);
  await expect(page.getByTestId('monthly-steps')).toBeVisible();
  await expect(page.getByTestId('monthly-roster')).toHaveCount(0);
  if (summary.roster.included === null) await expect(page.getByTestId('monthly-roster-summary')).toContainText('待核实');
  expect(requests).toEqual([]);
});

test('failed reads do not display zero counts and real backend retry restores the summary', async ({ page }) => {
  const f = fixture(); await login(page, f.actors.editor);
  const pattern = '**/api/v1/payroll/monthly?*';
  await page.route(pattern, route => route.abort('failed'), { times: 1 });
  await page.goto(target(f));
  await expect(page.getByTestId('monthly-error')).toBeVisible();
  await expect(page.getByTestId('monthly-roster-summary')).toHaveCount(0);
  const retry = page.waitForResponse(value => isRead(value, ''));
  await page.getByTestId('monthly-error').getByRole('button', { name: '重新加载' }).click();
  expect((await retry).status()).toBe(200);
  await expect(page.getByTestId('monthly-error')).toHaveCount(0);
  await expect(page.getByTestId('monthly-roster-summary')).toBeVisible();
});

test('an actual backend 400 stays a visible error rather than zero people', async ({ page }) => {
  const f = fixture(); await login(page, f.actors.editor);
  await page.route('**/api/v1/payroll/monthly?*', route => {
    const url = new URL(route.request().url()); url.searchParams.set('month', '2026-13');
    return route.continue({ url: url.href });
  }, { times: 1 });
  const response = page.waitForResponse(value => isRead(value, ''));
  await page.goto(target(f)); expect((await response).status()).toBe(400);
  await expect(page.getByTestId('monthly-error')).toBeVisible();
  await expect(page.getByTestId('monthly-roster-summary')).toHaveCount(0);
  const retry = page.waitForResponse(value => isRead(value, ''));
  await page.getByTestId('monthly-error').getByRole('button', { name: '重新加载' }).click();
  expect((await retry).status()).toBe(200);
  await expect(page.getByTestId('monthly-roster-summary')).toBeVisible();
});

test('system role without a subject grant has neither monthly page nor implicit salary access', async ({ page }) => {
  const f = fixture(); await login(page, f.actors.noAccess);
  await page.goto(target(f));
  await expect(page).not.toHaveURL(/\/payroll\/monthly/);
  await expect(page.getByTestId('payroll-monthly')).toHaveCount(0);
  const result = await page.evaluate(async subjectId => {
    const response = await fetch(`/api/v1/payroll/monthly?subjectId=${encodeURIComponent(subjectId)}&month=2026-10`, { headers: { Authorization: `Bearer ${localStorage.getItem('token') ?? ''}` } });
    return response.status;
  }, f.subjectId);
  expect(result).toBe(403);
});
