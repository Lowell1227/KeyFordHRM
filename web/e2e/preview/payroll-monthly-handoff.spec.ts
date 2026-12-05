import { test, expect, type Page } from '@playwright/test';
import type { PayrollMonthlySummary } from '../../src/types/payroll-monthly.types';

type Role = 'editor' | 'reviewer' | 'manager' | 'employee' | 'stranger';
type Fixture = {
  fictional: true; webURL: string; apiURL: string;
  actors: Record<Role, { id: string; token: string }>;
  payrollMonthly: { fictional: true; month: string; releaseId: string; approvedId: string; draftId: string;
    reconciliationId: string; foreignBatchId: string; sentinelAmount: string;
    subjects: { undated: string; results: string; foreign: string }; scope: 'projection-and-read-links-only' };
};
const input = process.env.HRM_HANDOFF_FIXTURE;
test.skip(!input, 'Requires parent-owned fictional handoff backend and an explicit in-memory fixture');
const f = (input ? JSON.parse(input) : {}) as Fixture;
if (input) {
  if (f?.fictional !== true || f.payrollMonthly?.fictional !== true || f.payrollMonthly.scope !== 'projection-and-read-links-only') {
    throw new Error('Requires explicitly supplied fictional actors and payrollMonthly seed receipt');
  }
  for (const target of [f.webURL, f.apiURL]) {
    const url = new URL(target);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
      throw new Error('Payroll handoff targets must be explicit loopback HTTP');
    }
  }
  for (const role of ['editor', 'reviewer', 'manager', 'employee', 'stranger'] as Role[]) {
    if (!f.actors[role]?.id || !f.actors[role]?.token) throw new Error('Missing explicit fictional actor id/token');
  }
}
const fixture = f.payrollMonthly;
const boardPath = (subjectId: string) => `/payroll/monthly?subjectId=${subjectId}&month=${fixture.month}`;
const api = (path: string) => new URL(`/api/v1/payroll${path}`, f.apiURL).href;

test.beforeEach(async ({ page }) => {
  const allowed = new Set([new URL(f.webURL).origin, new URL(f.apiURL).origin]);
  // Do not fulfill/mutate API responses. Every assertion uses the parent's real backend.
  await page.route('**/*', route => {
    if (!allowed.has(new URL(route.request().url()).origin) || route.request().method() !== 'GET') return route.abort('blockedbyclient');
    return route.continue();
  });
});
async function board(page: Page, role: Role, subjectId: string) {
  const me = await page.request.get(new URL('/api/v1/auth/me', f.apiURL).href,
    { headers: { Authorization: `Bearer ${f.actors[role].token}` } });
  expect(me.status()).toBe(200);
  expect((await me.json()).data.id).toBe(f.actors[role].id);
  await page.addInitScript(token => {
    localStorage.clear(); sessionStorage.clear(); localStorage.setItem('token', token);
    localStorage.setItem('expiresAt', String(Date.now() + 3600000));
    localStorage.setItem('passwordChangeRequired', 'false');
  }, f.actors[role].token);
  const response = page.waitForResponse(value => value.request().method() === 'GET'
    && new URL(value.url()).pathname === '/api/v1/payroll/monthly'
    && new URL(value.url()).searchParams.get('subjectId') === subjectId);
  await page.goto(boardPath(subjectId));
  const result = await response;
  expect(result.status()).toBe(200);
  expect(result.headers()['cache-control']).toContain('no-store');
  const summary = (await result.json()).data as PayrollMonthlySummary;
  expect(summary).toMatchObject({ subjectId, month: fixture.month, domain: 'formal' });
  expect(JSON.stringify(summary)).not.toMatch(/"(?:gross|amount|net|netSnapshot|settings|incomeTax)"/);
  expect(JSON.stringify(summary)).not.toContain(fixture.sentinelAmount);
  await expect(page.getByTestId('monthly-steps')).toBeVisible();
  await expect(page.getByTestId('monthly-steps')).not.toContainText(fixture.sentinelAmount);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  return summary;
}

test('unknown batch payDate keeps the original assigned deduction review actionable', async ({ page }, info) => {
  const summary = await board(page, 'manager', fixture.subjects.undated);
  const step = summary.steps.find(row => row.key === 'parameters');
  expect(step).toMatchObject({ status: 'pending', count: null, to: { path: '/payroll/parameter-reviews',
    query: { subjectId: fixture.subjects.undated, month: fixture.month, releaseId: fixture.releaseId } } });
  expect(step?.detail).toContain('扣缴'); expect(step?.detail).toContain('待核对');
  expect(summary.nextAction).toEqual(step?.to);
  expect(summary.canReadRoster).toBe(false);
  const panel = page.locator('[data-step="parameters"]');
  await expect(panel).toContainText('待核实');
  await page.screenshot({ path: info.outputPath('undated-board.png'), fullPage: true });
  await panel.getByRole('button', { name: step!.to!.label, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('releaseId')).toBe(fixture.releaseId);
  expect(new URL(page.url()).searchParams.get('subjectId')).toBe(fixture.subjects.undated);
  expect(new URL(page.url()).searchParams.get('month')).toBe(fixture.month);
  const dialog = page.getByRole('dialog', { name: '工资资料审核' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '审核并发布', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('original-deduction-request.png'), fullPage: true });
});

for (const role of ['editor', 'reviewer'] as const) {
  test(`${role === 'editor' ? 'view+settle' : 'settle-only'} reaches the same approved result despite a newer draft`, async ({ page, request }, info) => {
    const summary = await board(page, role, fixture.subjects.results);
    const result = summary.steps.find(row => row.key === 'results');
    expect(result).toMatchObject({ status: 'pending', to: { path: `/payroll/results/${fixture.approvedId}`,
      query: { subjectId: fixture.subjects.results, month: fixture.month } } });
    expect(summary.nextAction).toEqual(result?.to);
    if (role === 'editor') expect(summary.steps.find(row => row.key === 'calculation')?.to?.path).toBe(`/payroll/batches/${fixture.draftId}`);
    expect(result?.to?.path).not.toContain(fixture.reconciliationId);
    const headers = { Authorization: `Bearer ${f.actors[role].token}` };
    for (const path of [`/monthly?subjectId=${fixture.subjects.foreign}&month=${fixture.month}`, `/batches/${fixture.foreignBatchId}`]) {
      expect((await request.get(api(path), { headers })).status()).toBe(403);
    }
    if (role === 'reviewer') {
      for (const id of [fixture.draftId, fixture.reconciliationId]) expect((await request.get(api(`/batches/${id}`), { headers })).status()).toBe(403);
    }
    await page.screenshot({ path: info.outputPath(`${role}-separate-progress.png`), fullPage: true });
    const response = page.waitForResponse(value => value.request().method() === 'GET'
      && new URL(value.url()).pathname === `/api/v1/payroll/batches/${fixture.approvedId}`);
    await page.locator('[data-step="results"]').getByRole('button', { name: result!.to!.label, exact: true }).click();
    const detail = await response; expect(detail.status()).toBe(200);
    const batch = (await detail.json()).data;
    expect(batch).toMatchObject({ id: fixture.approvedId, subjectId: fixture.subjects.results, purpose: 'formal', status: 'approved' });
    expect(batch.versions[0].netPayments).toEqual([]);
    expect(batch.versions[0].lines).toEqual([]);
    await expect(page).toHaveURL(new RegExp(`/payroll/results/${fixture.approvedId}`));
    await expect(page.locator('.payroll-detail')).toBeVisible();
    await expect(page.getByTestId('payroll-action-error')).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get('month')).toBe(fixture.month);
  });
}

test('ungranted fictional identity cannot read either payroll subject', async ({ request }) => {
  const headers = { Authorization: `Bearer ${f.actors.stranger.token}` };
  for (const subjectId of [fixture.subjects.undated, fixture.subjects.results]) {
    expect((await request.get(api(`/monthly?subjectId=${subjectId}&month=${fixture.month}`), { headers })).status()).toBe(403);
  }
});
