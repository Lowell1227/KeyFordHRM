import { test, expect } from '@playwright/test';

for (const width of [1440, 1024, 390]) {
  test(`demand uses business actions and a complete process at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const actor = { id: 'hr', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
    const base = { actorName: actor.name, actorId: actor.id, reason: null };
    const fields = { departmentName: '虚构部门', positionName: '运营', requestedHeadcount: 1, requestReason: '业务新增' };
    const row = { id: 'ed70c092-0e6d-4459-93fe-066d4251e12f', sourceKind: 'local', sourceState: 'pending', revision: 3,
      departmentName: '虚构部门', positionName: '运营', requestedHeadcount: 2, requestReason: '新增业务线', createdAt: '2037-01-01T01:00:00Z',
      submittedAt: '2037-01-01T01:00:02Z', submittedByName: actor.name, usable: false, issues: [],
      reviewers: [{ id: 'reviewer', name: '虚构审核人' }], allowedActions: ['withdraw'], events: [
        { ...base, id: 'first', action: 'local_create', revision: 1, createdAt: '2037-01-01T01:00:00Z', reason: '业务新增', details: fields },
        { ...base, id: 'second', action: 'local_submit', revision: 2, createdAt: '2037-01-01T01:00:02Z', details: fields },
        { ...base, id: 'third', action: 'local_update', revision: 3, createdAt: '2037-01-02T01:00:00Z',
          details: { ...fields, requestedHeadcount: 2, requestReason: '新增业务线' } },
      ] };
    await page.addInitScript(() => {
      localStorage.setItem('token', 'synthetic-demand-history');
      localStorage.setItem('expiresAt', String(Date.now() + 600000));
    });
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
      let data: unknown = null;
      if (path === '/auth/me') data = actor;
      if (path === '/recruitment-demands') data = { items: [row], total: 1 };
      if (path === '/recruitment-demands/' + row.id) data = row;
      if (path === '/recruitment-demands/status') data = { configured: false, missing: [], readOnly: true };
      if (path === '/recruitment-demands/directories') data = { departments: [], positions: [], reviewers: row.reviewers };
      return route.fulfill({ json: { code: 0, data } });
    });
    await page.goto('/recruitment/demands');
    await page.getByRole('button', { name: '新建招聘需求', exact: true }).click();
    const form = page.getByRole('dialog', { name: '新建招聘需求', exact: true });
    await expect(form.getByRole('button', { name: '提交审核', exact: true })).toBeVisible();
    await expect(form.getByRole('button', { name: /虚构审核人/ })).toHaveCount(0);
    await form.getByRole('button', { name: '取消', exact: true }).click();
    await page.goto('/recruitment/demands?demandId=' + row.id);
    const detail = page.getByRole('dialog', { name: '招聘需求详情', exact: true });
    const progress = detail.getByRole('region', { name: '需求办理进度' });
    await expect(progress.locator('li[data-state="pending"]')).toHaveCount(2);
    await expect(progress.locator('[aria-current="step"]')).toContainText('审核需求');
    await progress.getByRole('button', { name: '办理记录', exact: true }).click();
    const timeline = progress.getByRole('list', { name: '需求时间线' });
    await expect(timeline.getByText('新建并提交审核', { exact: true })).toBeVisible();
    await expect(timeline).toContainText('申请人数：1 人 → 2 人');
    await expect(timeline).toContainText('招聘原因：业务新增 → 新增业务线');
    await detail.getByRole('button', { name: '更多信息', exact: true }).click();
    await expect(detail).toContainText('创建时间');
    await expect(detail).not.toContainText(row.id);
    await expect(detail.getByText('版本', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await detail.screenshot({ path: `test-results/recruitment-ux/demand-history-${width}.png` });
  });
}
