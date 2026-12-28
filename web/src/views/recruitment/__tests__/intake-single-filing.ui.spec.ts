import { expect, test } from '@playwright/test';

for (const width of [1440, 390]) {
  test('filters pending reasons and safely retries single filing undo at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.addInitScript(() => {
      localStorage.setItem('token', 'fictional-intake-filing');
      localStorage.setItem('expiresAt', String(Date.now() + 3600000));
    });

    const base = {
      revision: 1, transport: 'manual', ownerId: 'editor', sourceChannel: 'referral',
      files: [], issues: [], associatedFromIds: [], parseStatus: 'idle', createdAt: '2037-01-04T00:00:00Z',
    };
    const pending = [
      { ...base, id: 'phone', state: 'needs_material', candidateDraft: { name: '虚构缺手机号' }, pendingReason: 'missing_phone' },
      { ...base, id: 'portfolio', state: 'pending_review', candidateDraft: { name: '虚构作品集' }, pendingReason: 'portfolio_review' },
    ];
    const filed = {
      ...base, id: 'filed', revision: 3, state: 'completed', candidateId: 'talent', candidateName: '虚构已入库',
      undoKind: 'filing', mergeRecord: false,
    };
    const restored = { ...base, id: 'filed', revision: 4, state: 'pending_review', candidateDraft: { name: '虚构已入库' }, pendingReason: 'identity_review' };
    const queries: URLSearchParams[] = [];
    const undoRequests: unknown[] = [];
    let undoCompleted = false;

    await page.route('**/api/v1/**', async route => {
      const url = new URL(route.request().url());
      const apiPath = url.pathname.replace('/api/v1', '');
      let data: unknown = { items: [], total: 0 };
      if (apiPath === '/auth/me') data = { id: 'editor', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
      if (apiPath === '/recruitment-demands/directories') data = { departments: [], positions: [] };
      if (apiPath === '/recruitment-intakes/mailboxes') data = [];
      if (apiPath === '/recruitment-intakes') {
        queries.push(url.searchParams);
        const items = url.searchParams.get('processingScope') === 'processed'
          ? (undoCompleted ? [] : [filed])
          : [...pending, ...(undoCompleted ? [restored] : [])].filter(row =>
            !url.searchParams.has('pendingReason') || row.pendingReason === url.searchParams.get('pendingReason'));
        data = { items, total: items.length };
      }
      if (apiPath === '/recruitment-intakes/filed/merge-undo') {
        data = { allowed: true, rootIntakeId: 'filed', eventId: 'filing-event', receiptCount: 1, expectedRevision: 3, undoKind: 'filing', archivesNewCandidate: true };
      }
      if (apiPath === '/recruitment-intakes/filed/undo-merge') {
        undoRequests.push(route.request().postDataJSON());
        if (undoRequests.length === 1) return route.fulfill({ status: 503, json: { message: '虚构暂时断线' } });
        undoCompleted = true;
        data = restored;
      }
      return route.fulfill({ json: { code: 0, data } });
    });

    await page.goto('/recruitment/intakes');
    const list = width === 390 ? page.locator('.intake-mobile') : page.locator('.el-table__body-wrapper');
    await expect(list.getByText('缺手机号', { exact: true })).toBeVisible();
    await expect(list.getByText('核对作品集归属', { exact: true })).toBeVisible();
    const reason = page.getByRole('combobox', { name: '待办原因' });
    await page.locator('.el-select').filter({ has: reason }).click();
    await page.getByRole('option', { name: '缺手机号', exact: true }).click();
    await expect(list.getByText('虚构作品集', { exact: true })).toHaveCount(0);
    await expect.poll(() => queries[queries.length - 1]?.get('pendingReason')).toBe('missing_phone');
    expect(queries[queries.length - 1]?.get('page')).toBe('1');

    await page.locator('.intake-processing-tools').getByText('已处理', { exact: true }).click();
    await expect(reason).toHaveCount(0);
    await expect(list.getByText('虚构已入库', { exact: true })).toBeVisible();
    expect(queries[queries.length - 1]?.has('pendingReason')).toBe(false);
    await list.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('menuitem', { name: '撤销入库', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: '撤销入库', exact: true });
    await expect(dialog).toContainText('原附件保留在收件中');
    const reasonField = dialog.getByRole('textbox', { name: '撤销原因', exact: true });
    await reasonField.fill('虚构归属需重新核对');
    await dialog.getByRole('button', { name: '撤销入库', exact: true }).click();
    await expect(dialog).toContainText('结果待核实');
    await expect(reasonField).toHaveValue('虚构归属需重新核对');
    await dialog.getByRole('button', { name: '重试撤销', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('已撤销入库，收件已恢复到待处理。', { exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: '待处理', exact: true })).toBeChecked();
    await expect(list.getByText('虚构已入库', { exact: true })).toBeVisible();
    expect(undoRequests).toHaveLength(2);
    expect(undoRequests[1]).toEqual(undoRequests[0]);
    expect(queries[queries.length - 1]?.has('pendingReason')).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}
