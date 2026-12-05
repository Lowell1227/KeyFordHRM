import { test, expect, type Page } from '@playwright/test';

const receipt = (id: string) => ({ id, revision: 1, state: 'pending_review', transport: 'manual', ownerId: 'fictional-actor', ownerName: '虚构经办',
  sourceChannel: 'referral', positionName: '', candidateDraft: { name: `虚构收件${id}` }, applicationDraft: {},
  files: [], issues: [], associatedFromIds: [], parseStatus: 'idle', events: [], createdAt: '2037-01-01T00:00:00Z' });
async function fixture(page: Page) {
  const writes: string[] = [];
  await page.addInitScript(() => { localStorage.setItem('token', 'fictional-handoff-b'); localStorage.setItem('expiresAt', String(Date.now() + 600000)); });
  await page.route('**/api/v1/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname.replace('/api/v1', '');
    if (req.method() !== 'GET') writes.push(path);
    let data: unknown = { items: [], total: 0 };
    if (path === '/auth/me') data = { id: 'fictional-actor', name: '虚构经办', sysRole: 'system_admin', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
    else if (path === '/recruitment-intakes') data = { items: [receipt('A'), receipt('B')], total: 2 };
    else if (/^\/recruitment-intakes\/[AB]$/.test(path)) data = receipt(path.slice(-1));
    else if (path === '/recruitment-intakes/mailboxes' || path.includes('personnel-references')) data = [];
    else if (path === '/recruitment-demands/directories') data = { departments: [], positions: [] };
    else if (path === '/talent-recruitment/owners') data = { items: [{ id: 'fictional-actor', name: '虚构经办' }], total: 1 };
    await route.fulfill({ json: { code: 0, data } });
  });
  return writes;
}
function resultRow(page: Page, width: number, id: string) {
  const container = page.locator(width === 390 ? '.intake-page .mobile-result-list:visible' : '.intake-page .desktop-result-table:visible');
  return container.locator(width === 390 ? '.mobile-result-card' : 'tbody tr').filter({ hasText: `虚构收件${id}` });
}
async function reviewTab(page: Page, width: number) {
  const drawer = page.getByRole('dialog', { name: '简历接收详情', exact: true });
  if (width === 390) await drawer.getByRole('navigation', { name: '收件办理步骤' }).getByRole('button', { name: '核对', exact: true }).click();
  return drawer;
}
for (const width of [1440, 390]) {
  test(`handoff B workbench A closes permanently; list B deep link refreshes B at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const writes = await fixture(page);
    await page.goto('/recruitment/intakes?intakeId=A&workQueue=review&ownerId=fictional-actor&state=pending_review');
    const drawer = page.getByRole('dialog', { name: '简历接收详情', exact: true });
    await expect(drawer.getByRole('region', { name: '收件摘要' })).toContainText('虚构收件A');
    await drawer.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(drawer).not.toBeVisible(); await expect(page).not.toHaveURL(/intakeId=/);
    await expect(page).toHaveURL(/workQueue=review/); await expect(page).toHaveURL(/ownerId=fictional-actor/);
    await page.reload(); await expect(drawer).not.toBeVisible();
    const keyword = page.getByRole('textbox', { name: '姓名、手机号、岗位或来源线索', exact: true }); await keyword.fill('虚构');
    await resultRow(page, width, 'B').getByRole('button', { name: '核对入库', exact: true }).click();
    await expect(page).toHaveURL(/intakeId=B/); await expect(keyword).toHaveValue('虚构');
    await expect(drawer.getByRole('region', { name: '收件摘要' })).toContainText('虚构收件B');
    await page.reload(); await expect(drawer.getByRole('region', { name: '收件摘要' })).toContainText('虚构收件B');
    expect(writes).toHaveLength(0);
  });
  test(`handoff B close and real browser Back cancellation preserve URL/draft/filter at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const writes = await fixture(page);
    await page.goto('/recruitment/intakes?state=pending_review');
    const keyword = page.getByRole('textbox', { name: '姓名、手机号、岗位或来源线索', exact: true }); await keyword.fill('虚构');
    await resultRow(page, width, 'A').getByRole('button', { name: '核对入库', exact: true }).click();
    const drawer = await reviewTab(page, width), name = drawer.getByRole('textbox', { name: '候选人姓名', exact: true });
    await name.fill('虚构未保存资料'); const before = page.url(), confirm = page.locator('.el-message-box');
    for (const action of ['close', 'back']) {
      if (action === 'close') await drawer.getByRole('button', { name: '关闭', exact: true }).click();
      else await page.evaluate(() => history.back());
      await expect(confirm).toHaveCount(1); await confirm.getByRole('button', { name: '继续编辑', exact: true }).click();
      await expect(confirm).toHaveCount(0); await expect(page).toHaveURL(before); await expect(name).toHaveValue('虚构未保存资料'); await expect(keyword).toHaveValue('虚构');
    }
    await page.evaluate(() => history.back()); await confirm.getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(confirm).toHaveCount(0); await expect(drawer).not.toBeVisible(); await expect(page).not.toHaveURL(/intakeId=/);
    await page.goForward(); await reviewTab(page, width); await expect(name).toHaveValue('虚构收件A');
    expect(writes).toHaveLength(0);
  });
}
