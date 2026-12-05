import { test, expect, type Page } from '@playwright/test';

type Category = 'department' | 'position';
type Scenario = 'partial' | 'elsewhere' | 'unknown';
const request = (id: string) => ({ id, departmentId: null, positionId: null, departmentName: `虚构部门${id}`, positionName: `虚构岗位${id}`,
  status: 'pending', action: 'create', proposedValue: { name: `虚构变更${id}` }, baseValue: {}, warnings: [],
  createdBy: { id: 'fictional-author', name: '虚构提交人' }, createdAt: '2037-01-01T00:00:00Z' });

async function fixture(page: Page, category: Category, scenario: Scenario) {
  await page.addInitScript(() => { localStorage.setItem('token', 'fictional-handoff-b'); localStorage.setItem('expiresAt', String(Date.now() + 600000)); });
  const writes: Array<{ id: string; action: string; reason?: string }> = [];
  let rows = [request('one'), request('two')], release = () => {}, retried = false;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const prefix = category === 'department' ? '/departments' : '/positions';
  await page.route('**/api/v1/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname.replace('/api/v1', '');
    let data: unknown = { items: [], total: 0 };
    if (path === '/auth/me') data = { id: 'fictional-reviewer', name: '虚构审核人', sysRole: 'system_admin', systemPermission: 'system_admin', hrCapabilities: [], businessCapabilities: {} };
    else if (path === '/departments' || path === '/positions' || path === '/contract-subjects' || path.includes('personnel-references')) data = [];
    else if (path === `${prefix}/change-requests`) data = { items: rows, total: rows.length };
    else if (path.startsWith(`${prefix}/change-requests/`) && req.method() === 'POST') {
      const [, id, action] = path.match(/\/change-requests\/([^/]+)\/(approve|reject)$/)!;
      writes.push({ id: id!, action: action!, ...(action === 'reject' ? { reason: req.postDataJSON().reason } : {}) });
      if (id === 'one' && !retried) {
        if (scenario === 'elsewhere') rows = rows.filter(row => row.id !== id);
        return route.fulfill({ status: scenario === 'unknown' ? 503 : 409, json: { message: '虚构冲突：请核对当前申请' } });
      }
      if (id === 'two') await delayed;
      rows = rows.filter(row => row.id !== id); data = { ...request(id!), status: action === 'approve' ? 'approved' : 'rejected' };
    }
    await route.fulfill({ json: { code: 0, data } });
  });
  return { writes, release: () => release(), retrySucceeds: () => { retried = true; } };
}

for (const width of [1440, 390]) for (const category of ['department', 'position'] as const) for (const action of ['approve', 'reject'] as const) {
  test(`handoff B ${category} ${action} settles all, preserves retry selection/reason at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const f = await fixture(page, category, 'partial');
    await page.goto(`/entry-exit?tab=reviews&category=${category}`);
    const workspace = page.locator('.pending-review-workspace');
    const visibleRows = workspace.locator(width === 390 ? '.mobile-result-list:visible' : '.desktop-result-table:visible');
    const row = (id: string) => visibleRows.locator(width === 390 ? '.mobile-result-card' : 'tbody tr').filter({ hasText: `${category === 'department' ? '虚构部门' : '虚构岗位'}${id}` });
    for (const id of ['one', 'two']) {
      await row(id).locator('label.el-checkbox').click();
      await expect(row(id).getByRole('checkbox')).toBeChecked();
    }
    const batch = workspace.getByRole('button', { name: action === 'approve' ? /^批量通过/ : '批量退回' });
    await batch.click();
    const prompt = page.locator('.el-message-box');
    if (action === 'reject') { await prompt.getByRole('textbox').fill('虚构退回原因必须保留'); await prompt.getByRole('button', { name: '确认退回', exact: true }).click(); }
    try {
      await expect.poll(() => f.writes.length).toBe(2);
      await expect(batch).toHaveClass(/is-loading/);
      expect(f.writes.filter(row => row.id === 'two')).toHaveLength(1);
    } finally { f.release(); }
    const result = page.getByTestId(`${category}-review-results`);
    await expect(result).toContainText('成功 1 项；失败 1 项');
    await expect(result).toContainText('虚构冲突');
    await expect(row('two')).toHaveCount(0); await expect(row('one').getByRole('checkbox')).toBeChecked();
    await expect(batch).not.toHaveClass(/is-loading/);
    if (action === 'reject') {
      await batch.click(); await expect(prompt.getByRole('textbox')).toHaveValue('虚构退回原因必须保留');
      await prompt.getByRole('button', { name: '取消', exact: true }).click(); await expect(prompt).toHaveCount(0);
      expect(f.writes).toHaveLength(2);
    } else {
      f.retrySucceeds(); await batch.click(); await expect.poll(() => f.writes.length).toBe(3);
      await expect(row('one')).toHaveCount(0); expect(f.writes.filter(row => row.id === 'two')).toHaveLength(1);
    }
  });
}

for (const width of [1440, 390]) for (const scenario of ['elsewhere', 'unknown'] as const) {
  test(`handoff B ${scenario} never silently replays a processed/unknown request at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const f = await fixture(page, 'department', scenario);
    await page.goto('/entry-exit?tab=reviews&category=department');
    const workspace = page.locator('.pending-review-workspace'), rows = workspace.locator(width === 390 ? '.mobile-result-list:visible' : '.desktop-result-table:visible');
    if (width === 390) {
      await expect(rows.locator('.mobile-result-card')).toHaveCount(2);
      for (const checkbox of await rows.locator('label.el-checkbox').all()) await checkbox.click();
    }
    else await rows.locator('thead label.el-checkbox').click();
    await workspace.getByRole('button', { name: /^批量通过/ }).click();
    try { await expect.poll(() => f.writes.length).toBe(2); } finally { f.release(); }
    const result = page.getByTestId('department-review-results'); await expect(result).toContainText('成功 1 项');
    if (scenario === 'elsewhere') await expect(rows.getByRole('checkbox')).toHaveCount(width === 390 ? 0 : 1);
    else {
      await expect(result).toContainText('结果待核实 1 项');
      const pending = rows.locator(width === 390 ? '.mobile-result-card' : 'tbody tr').filter({ hasText: '虚构部门one' });
      await expect(pending.getByRole('checkbox')).toBeDisabled(); await expect(pending.getByRole('button', { name: '通过', exact: true })).toBeDisabled();
    }
    expect(f.writes).toHaveLength(2);
  });
}
