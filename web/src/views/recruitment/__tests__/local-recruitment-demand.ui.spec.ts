import { test, expect } from '@playwright/test';

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]]) {
  test(`local demand draft form works with DingTalk unconfigured at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width: width!, height: height! });
    const writes: Array<Record<string, unknown>> = [];
    const actions: Array<{ action: string; expectedRevision: number }> = [];
    const selfReview = width === 390;
    const reviewer = { id: selfReview ? 'operator' : 'reviewer', name: '虚构审核人' };
    const envelope = (data: unknown) => ({ contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });
    const row = { id: 'local-A', sourceKind: 'local', revision: 1, instanceId: null, sourceState: 'draft',
      rawDepartment: null, rawPosition: null, rawHeadcount: null, deptId: 'dept-A', departmentName: '虚构部门',
      positionId: 'job-A', positionName: '虚构岗位', requestedHeadcount: 2, requestReason: '虚构招聘原因',
      approvedHeadcount: null, lastSyncedAt: null, approvedAt: null, usable: false, issues: ['尚未审核通过'],
      reviewers: [reviewer], allowedActions: ['edit', selfReview ? 'submit_approve' : 'submit', 'withdraw'], events: [] };
    await page.addInitScript(() => { localStorage.setItem('token', 'fictional-local-ui-only'); localStorage.setItem('expiresAt', String(Date.now() + 600000)); });
    await page.route('**/api/v1/**', async route => {
      const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
      if (path === '/auth/me') return route.fulfill(envelope({ id: 'operator', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit', ...(selfReview ? ['recruitment_demand_review'] : [])], businessCapabilities: {} }));
      if (path === '/recruitment-demands/status') return route.fulfill(envelope({ configured: false, missing: ['processCode'], readOnly: true }));
      if (path === '/recruitment-demands/directories') return route.fulfill(envelope({ reviewers: [reviewer], departments: [{ id: 'dept-A', name: '虚构部门' }], positions: [{ id: 'job-A', code: 'FIC', name: '虚构岗位' }] }));
      if (path === '/recruitment-demands/local') { writes.push(route.request().postDataJSON()); return route.fulfill(envelope(row)); }
      if (path === '/recruitment-demands/local-A/local-actions') {
        actions.push(route.request().postDataJSON());
        if (width === 1024 && actions.length === 1) return route.fulfill({ status: 503, json: { message: '暂时无法提交' } });
        Object.assign(row, { revision: 2, sourceState: selfReview ? 'approved' : 'pending', usable: selfReview, allowedActions: [] });
        return route.fulfill(envelope(row));
      }
      if (path === '/recruitment-demands/local-A') return route.fulfill(envelope(row));
      if (path === '/recruitment-demands') return route.fulfill(envelope({ items: writes.length ? [row] : [], total: writes.length ? 1 : 0 }));
      return route.fulfill(envelope(null));
    });
    await page.goto('/recruitment/demands');
    await page.getByRole('button', { name: '新建招聘需求', exact: true }).click({ timeout: 5000 });
    const dialog = page.getByRole('dialog', { name: '新建招聘需求', exact: true });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByText('未保存的内容', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '新建招聘需求', exact: true }).click();
    await dialog.getByRole('button', { name: '存草稿', exact: true }).click();
    await expect(dialog.getByText('请选择有效的 HRM 部门', { exact: true })).toBeVisible();
    await dialog.getByRole('combobox', { name: '申请部门', exact: true }).press('ArrowDown');
    await page.getByRole('option', { name: '虚构部门', exact: true }).click();
    await dialog.getByRole('combobox', { name: '申请岗位', exact: true }).press('ArrowDown');
    await page.getByRole('option', { name: '虚构岗位', exact: true }).click();
    await dialog.getByRole('spinbutton', { name: '申请人数', exact: true }).fill('2');
    await dialog.getByRole('textbox', { name: '招聘原因', exact: true }).fill('虚构招聘原因');
    await expect(dialog.getByText('请选择有效的 HRM 部门', { exact: true })).toHaveCount(0);
    await expect(page.locator('.el-select__popper:visible')).toHaveCount(0);
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `test-results/recruitment-demand-web/local-form-${width}.png`, fullPage: true });
    const primary = selfReview ? '提交并通过' : '提交给虚构审核人审核';
    await expect(dialog.getByRole('button', { name: primary, exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: width === 1440 ? '存草稿' : primary, exact: true }).click();
    await expect(dialog).not.toBeVisible();
    expect(writes).toHaveLength(1); expect(writes[0]).toMatchObject({ deptId: 'dept-A', positionId: 'job-A', headcount: 2, reason: '虚构招聘原因' });
    const detail = page.getByRole('dialog', { name: '招聘需求详情', exact: true });
    await expect(detail).toContainText('虚构岗位');
    if (width === 1024) {
      await expect(detail).toContainText('草稿已保存');
      await detail.getByRole('button', { name: '提交审核', exact: true }).click();
      await page.getByRole('dialog', { name: '提交审核', exact: true }).getByRole('button', { name: '提交审核', exact: true }).click();
      await expect(detail).toContainText('待审核');
      expect(writes).toHaveLength(1);
      expect(actions).toEqual(Array(2).fill({ action: 'submit', expectedRevision: 1 }));
    } else if (selfReview) {
      await expect(detail.getByRole('button', { name: '收简历', exact: true })).toBeVisible();
      expect(actions).toEqual([{ action: 'submit_approve', expectedRevision: 1 }]);
    } else {
      expect(actions).toEqual([]);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/recruitment-demand-web/local-draft-${width}.png`, fullPage: true });
  });
}

test('an interrupted edit can compare the latest demand with retained input without issuing another write', async ({ page }) => {
  const row = { id: 'edited-draft', sourceKind: 'local', sourceState: 'draft', revision: 2, deptId: 'dept-A', departmentName: '虚构部门',
    positionId: 'job-A', positionName: '虚构岗位', requestedHeadcount: 2, requestReason: '原申请原因', usable: false, issues: [],
    allowedActions: ['edit', 'submit'], reviewers: [], events: [] };
  const writes: Array<{ expectedRevision: number; headcount: number; reason: string }> = [];
  await page.addInitScript(() => { localStorage.setItem('token', 'fictional-local-ui-only'); localStorage.setItem('expiresAt', String(Date.now() + 600000)); });
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    let data: unknown = null;
    if (path === '/auth/me') data = { id: 'operator', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
    if (path === '/recruitment-demands') data = { items: [row], total: 1 };
    if (path === '/recruitment-demands/status') data = { configured: false, missing: [], readOnly: true };
    if (path === '/recruitment-demands/directories') data = { departments: [{ id: 'dept-A', name: '虚构部门' }], positions: [{ id: 'job-A', name: '虚构岗位' }] };
    if (path === '/recruitment-demands/' + row.id) data = row;
    if (path === '/recruitment-demands/' + row.id + '/local' && route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON(); writes.push(body);
      if (writes.length === 1) { Object.assign(row, { revision: 3, requestedHeadcount: 5, requestReason: '另一经办已更新' }); return route.abort(); }
      Object.assign(row, { revision: 4, requestedHeadcount: body.headcount, requestReason: body.reason }); data = row;
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });
  });
  await page.goto('/recruitment/demands?demandId=' + row.id);
  await page.getByRole('button', { name: '修改需求', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '修改招聘需求', exact: true });
  const reason = dialog.getByRole('textbox', { name: '招聘原因', exact: true });
  await reason.fill('保留这次输入'); await dialog.getByRole('button', { name: '存草稿', exact: true }).click();
  await dialog.getByRole('button', { name: '核对最新版本', exact: true }).click();
  await expect(dialog.getByRole('region', { name: '最新需求详情' })).toContainText('另一经办已更新');
  await expect(reason).toHaveValue('保留这次输入'); expect(writes).toHaveLength(1);
  await dialog.getByRole('button', { name: '继续修改', exact: true }).click();
  await expect(reason).toBeEnabled(); await expect(reason).toHaveValue('保留这次输入');
  await expect(dialog.getByRole('spinbutton', { name: '申请人数' })).toHaveValue('5'); expect(writes).toHaveLength(1);
  await dialog.getByRole('button', { name: '存草稿', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(writes[1]).toMatchObject({ expectedRevision: 3, headcount: 5, reason: '保留这次输入' });
});
