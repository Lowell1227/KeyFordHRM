import { test, expect, type Page, type Locator } from '@playwright/test';

const person = { id: '11111111-1111-4111-8111-111111111111', name: '虚构员工甲', employeeNo: 'UX001', status: 'active', sysRole: 'employee', deptId: 'dept', position: '虚构专员', hrCapabilities: [], directReportCount: 0 };
const intake = { id: 'receipt-ui', revision: 1, state: 'pending_review', transport: 'manual', sourceChannel: 'referral', ownerId: 'editor', ownerName: '虚构经办', demandId: null, postingId: null, positionName: null, candidateDraft: { name: '虚构候选人甲' }, parseStatus: 'idle', parseResult: null, files: [], issues: [], associatedFromIds: [], events: [], mail: { bodyText: '虚构简历正文，仅供界面回归。', receivedAt: '2037-01-02T01:00:00Z' }, createdAt: '2037-01-02T01:00:00Z', updatedAt: '2037-01-02T01:00:00Z' };
async function setup(page: Page) {
  await page.addInitScript(() => { localStorage.setItem('token', 'fictional-ui'); localStorage.setItem('expiresAt', String(Date.now() + 600000)); });
  await page.route('**/api/v1/**', async route => {
    if (route.request().method() !== 'GET') return route.abort();
    const p = new URL(route.request().url()).pathname.replace('/api/v1', '');
    let data: unknown = { items: [], total: 0 };
    if (p === '/auth/me') data = { id: 'editor', name: '虚构经办', sysRole: 'hr', status: 'active', hrCapabilities: ['recruitment_edit', 'employee_archive_edit', 'employee_archive_review'], businessCapabilities: {} };
    if (p === '/notifications/unread-count') data = { count: 0 };
    if (p === '/users') data = { items: [person], total: 1 };
    if (p === '/departments') data = [];
    if (p === '/recruitment-intakes') data = { items: [intake], total: 1, page: 1, pageSize: 20 };
    if (p === '/recruitment-intakes/receipt-ui') data = intake;
    if (p === '/talent-recruitment/owners') data = { items: [{ id: 'editor', name: '虚构经办' }], total: 1 };
    if (p === '/recruitment-demands/directories') data = { departments: [], positions: [] };
    if (p.endsWith('/mailboxes')) data = [];
    await route.fulfill({ json: { code: 0, data } });
  });
}
async function ratio(locator: Locator) {
  return locator.evaluate(el => {
    const parse = (value: string) => (value.match(/[\d.]+/g) || []).map(Number);
    const over = (color: number[], bg: number[]) => color.slice(0, 3).map((c, i) => c * (color[3] ?? 1) + bg[i] * (1 - (color[3] ?? 1)));
    const chain: Element[] = []; for (let node: Element | null = el; node; node = node.parentElement) chain.unshift(node);
    let bg = [255, 255, 255]; for (const node of chain) bg = over(parse(getComputedStyle(node).backgroundColor), bg);
    const fg = over(parse(getComputedStyle(el).color), bg);
    const light = (rgb: number[]) => rgb.reduce((sum, v, i) => { v /= 255; return sum + (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i]; }, 0);
    const a = light(fg), b = light(bg); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  });
}

test('normal primary and auxiliary text have readable contrast', async ({ page }) => {
  await setup(page); await page.goto('/recruitment/intakes');
  const add = page.getByRole('button', { name: '添加简历', exact: true }); await expect(add).toBeVisible();
  expect(await ratio(add)).toBeGreaterThanOrEqual(4.5);
  const hint = page.locator('.desktop-result-table .row-secondary').first();
  expect(await ratio(hint)).toBeGreaterThanOrEqual(4.5);
});
test('success status text remains readable on its tinted background', async ({ page }) => {
  await setup(page); await page.goto('/users');
  const tag = page.locator('.desktop-result-table .el-tag--success').first(); await expect(tag).toBeVisible();
  expect(await ratio(tag)).toBeGreaterThanOrEqual(4.5);
});
test('short landscape keeps result rows available by scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 }); await setup(page); await page.goto('/recruitment/intakes');
  const row = page.locator('.desktop-result-table tbody tr').first(); await expect(row).toBeVisible();
  await row.scrollIntoViewIfNeeded(); await expect(row).toBeInViewport();
  expect(await page.locator('.el-table__body-wrapper').first().evaluate(el => el.clientHeight)).toBeGreaterThan(40);
});
test('mobile main drawer actions have comfortable touch areas', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 844 }); await setup(page); await page.goto('/recruitment/intakes?intakeId=receipt-ui');
  const drawer = page.getByRole('dialog', { name: '简历接收详情', exact: true });
  const next = drawer.getByRole('button', { name: '去核对', exact: true }); await expect(next).toBeVisible();
  expect((await next.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await drawer.getByRole('button', { name: '关闭', exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
});
test('drawer honors reduced-motion preference without changing state', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); await setup(page); await page.goto('/recruitment/intakes?intakeId=receipt-ui');
  const drawer = page.getByRole('dialog', { name: '简历接收详情', exact: true }); await expect(drawer).toBeVisible();
  const durations = await drawer.evaluate(el => getComputedStyle(el).transitionDuration.split(',').map(v => v.trim().endsWith('ms') ? parseFloat(v) / 1000 : parseFloat(v)));
  expect(Math.max(...durations)).toBeLessThanOrEqual(.01);
});
