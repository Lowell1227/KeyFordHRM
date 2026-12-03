import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.skip(!process.env.HRM_THREE_MODULE_FIXTURE, 'Owned fictional backend must be explicitly provided');
const fixture = process.env.HRM_THREE_MODULE_FIXTURE ? JSON.parse(readFileSync(process.env.HRM_THREE_MODULE_FIXTURE, 'utf8')) : {};
async function login(page: Page, role: string) {
  await page.addInitScript(token => {
    localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + 600000));
  }, fixture.identities[role].token);
}
for (const width of [1440, 1024, 390]) {
  test(`real shared theme keeps dashboard and performance usable at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await login(page, 'editor');
    const errors: string[] = []; page.on('pageerror', e => errors.push(e.name));
    for (const path of ['/dashboard', '/tasks']) {
      await page.goto(path);
      // Cold Vite graph compilation is a fixture startup boundary, not business-response latency.
      await expect(page.locator('#app > *').first()).toBeAttached({ timeout: 15000 });
      await expect(page.locator('h1').first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
    expect(errors).toEqual([]);
  });
  test(`real Nest/PG recruitment deep link survives refresh at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await login(page, 'editor');
    await page.goto(`/recruitment/demands?demandId=${fixture.demandId}`);
    const drawer = page.getByRole('dialog', { name: '招聘需求详情', exact: true });
    await expect(drawer).toContainText('虚构测试专员'); await expect(drawer).toContainText('已审核通过');
    await page.reload(); await expect(drawer).toContainText('虚构测试专员');
    await page.goto(`/talents?candidateId=${fixture.candidateId}`);
    const detail = page.locator('.el-drawer:visible');
    await expect(detail).toContainText('虚构候选人丁');
    await page.reload(); await expect(detail).toContainText('虚构候选人丁');
    await detail.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('menuitem', { name: '编辑资料', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '编辑人才', exact: true });
    await expect(editor.getByPlaceholder('候选人姓名', { exact: true })).toHaveValue('虚构候选人丁');
    await expect(page.locator('.el-drawer:visible')).toHaveCount(1);
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editor).not.toBeVisible();
    await page.getByRole('button', { name: '虚构候选人丁', exact: true }).first().click();
    await expect(page.getByRole('dialog', { name: '虚构候选人丁', exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`candidateId=${fixture.candidateId}`));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: `../test-results/three-module-ux/real-talent-${width}.png`, fullPage: true });
  });
  test(`real reviewer reads authorized actor names without employee directory at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await login(page, 'reviewer');
    const headers = { Authorization: `Bearer ${fixture.identities.reviewer.token}` };
    const result = await page.request.get(`/api/v1/payroll/batches/${fixture.batchId}`, { headers });
    expect(result.status()).toBe(200);
    expect((await result.json()).data.actors.some((row: { name: string }) => row.name === '虚构复核乙')).toBe(true);
    expect((await page.request.get('/api/v1/users', { headers })).status()).toBe(403);
    expect((await page.request.get(`/api/v1/payroll/batches?subjectId=${fixture.otherSubjectId}`, { headers })).status()).toBe(403);
    await page.goto(`/payroll/approvals/${fixture.batchId}?subjectId=${fixture.subjectId}&month=2037-01`);
    const records = page.getByTestId('payroll-business-records').first();
    await expect(records).toContainText('虚构复核乙');
    await expect(page.locator('.detail-toolbar')).toContainText('第 1 版');
    await expect(page.locator('.detail-toolbar')).not.toContainText('第 7 版');
    await page.screenshot({ path: `../test-results/three-module-ux/real-payroll-${width}.png`, fullPage: true });
  });
  test(`real personnel dirty resignation cancel retains input at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await login(page, 'editor');
    await page.goto('/users');
    const rows = page.locator(width === 390 ? '.mobile-result-list' : '.desktop-result-table');
    const row = rows.locator(width === 390 ? '.mobile-result-card' : 'tbody tr').filter({ hasText: 'UX-editor' });
    await row.getByRole('button', { name: '办理离职', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: '办理离职', exact: true });
    await drawer.locator('textarea').fill('虚构未保存内容，仅在隔离环境测试');
    await drawer.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '继续填写', exact: true }).click();
    await expect(page.locator('.el-message-box')).not.toBeVisible();
    await expect(drawer.locator('textarea')).toHaveValue('虚构未保存内容，仅在隔离环境测试');
    await page.screenshot({ path: `../test-results/three-module-ux/real-personnel-${width}.png`, fullPage: true });
  });
}
