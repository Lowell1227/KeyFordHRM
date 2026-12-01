import { expect, test, type Page } from '@playwright/test';

const response = (data: unknown) => ({ code: 0, data, message: 'success', timestamp: Date.now() });

async function setupPage(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'mock-hr-token');
    localStorage.setItem('expiresAt', String(Date.now() + 600_000));
  });
  await page.route('**/api/v1/goal-changes/entry', route => route.fulfill({ json: response({ available: false }) }));
  await page.route('**/api/v1/employee-archives/applications/list**', route => route.fulfill({
    json: response({ items: [], total: 0, page: 1, pageSize: 100 }),
  }));
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response(0)),
  }));
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(response({
      id: 'hr-1', name: 'HR管理员', sysRole: 'hr', canViewAll: true,
      hrCapabilities: ['employee_archive_edit', 'employee_archive_review'],
    })),
  }));
  await page.route('**/api/v1/departments**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(response([])) }));
  await page.route('**/api/v1/positions**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(response([])) }));
  await page.route('**/api/v1/users**', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response({ total: 0, page: 1, pageSize: 20, items: [] })),
  }));
  await page.route('**/api/v1/contract-subjects**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(response([])) }));
  await page.route('**/api/v1/personnel-reference-data/**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(response([])) }));
  await page.route('**/api/v1/employee-archives/reviews/list**', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response({ total: 0, page: 1, pageSize: 20, items: [] })),
  }));
  await page.route('**/api/v1/employee-archives/issues**', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response({ items: [] })),
  }));
}

function makeRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: 'review-detail-1',
    requestVersion: 2,
    userId: 'employee-yu',
    employeeName: '余焱玲',
    employeeNo: '001',
    sourceType: 'manual_archive_change',
    recordStatus: 'submitted',
    profileReviewStatus: 'pending',
    performanceReviewStatus: 'not_required',
    validationErrors: [],
    validationWarnings: [],
    createdAt: '2026-11-06T08:00:00.000Z',
    updatedAt: '2026-11-06T08:00:00.000Z',
    events: [],
    createdBy: { id: 'admin-1', name: '方园' },
    baseValue: { employee: { jobGrade: 'P3' }, profile: {}, contracts: [] },
    proposedValue: { employee: { jobGrade: 'P6' }, profile: {}, contracts: [] },
    ...overrides,
  };
}

test('审核人在办理详情抽屉内直接通过待审核变更', async ({ page }) => {
  await setupPage(page);
  let detail = makeRequest();
  const approveCalls: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/employee-archives/applications/list**', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response({ items: [detail], total: 1, page: 1, pageSize: 20 })),
  }));
  await page.route('**/api/v1/employee-archives/applications/review-detail-1', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response(detail)),
  }));
  await page.route('**/api/v1/employee-archives/reviews/approve', (route) => {
    approveCalls.push(route.request().postDataJSON() as Record<string, unknown>);
    detail = makeRequest({ profileReviewStatus: 'approved' });
    void route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(response({ succeeded: [{ requestId: 'review-detail-1', scopes: ['profile', 'performance'] }], failed: [] })),
    });
  });

  await page.goto('/users?tab=changes');
  await page.getByRole('button', { name: '查看办理详情', exact: true }).click();
  const detailDialog = page.getByRole('dialog', { name: '档案修改办理详情', exact: true });
  await expect(detailDialog).toBeVisible();

  // 待审核状态下审核人可直接在抽屉内办理
  await expect(detailDialog.getByRole('button', { name: '通过', exact: true })).toBeVisible();
  await expect(detailDialog.getByRole('button', { name: '退回', exact: true })).toBeVisible();
  await detailDialog.getByRole('button', { name: '通过', exact: true }).click();

  await expect.poll(() => approveCalls.length).toBe(1);
  expect(approveCalls[0]).toEqual({ requestIds: ['review-detail-1'], requestVersions: { 'review-detail-1': 2 }, scopes: ['profile', 'performance'] });
  // 审核完成后刷新详情，审核按钮消失
  await expect(detailDialog.getByRole('button', { name: '通过', exact: true })).toHaveCount(0);
  await expect(detailDialog.getByRole('button', { name: '退回', exact: true })).toHaveCount(0);
});

test('审核人在办理详情抽屉内退回待审核变更并填写原因', async ({ page }) => {
  test.setTimeout(60_000);
  await setupPage(page);
  let detail = makeRequest();
  const rejectCalls: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/employee-archives/applications/list**', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response({ items: [detail], total: 1, page: 1, pageSize: 20 })),
  }));
  await page.route('**/api/v1/employee-archives/applications/review-detail-1', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response(detail)),
  }));
  await page.route('**/api/v1/employee-archives/reviews/reject', (route) => {
    rejectCalls.push(route.request().postDataJSON() as Record<string, unknown>);
    detail = makeRequest({ profileReviewStatus: 'rejected' });
    void route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(response({ succeeded: [{ requestId: 'review-detail-1', scopes: ['profile', 'performance'] }], failed: [] })),
    });
  });

  await page.goto('/users?tab=changes');
  await page.getByRole('button', { name: '查看办理详情', exact: true }).click();
  const detailDialog = page.getByRole('dialog', { name: '档案修改办理详情', exact: true });
  await detailDialog.getByRole('button', { name: '退回', exact: true }).click();

  const prompt = page.locator('.el-message-box').filter({ hasText: '退回员工变更' });
  await expect(prompt).toBeVisible();
  await prompt.getByRole('textbox').fill('职级调整依据不足');
  await prompt.getByRole('button', { name: '确认退回' }).click();

  await expect.poll(() => rejectCalls.length).toBe(1);
  expect(rejectCalls[0]).toEqual({ requestIds: ['review-detail-1'], requestVersions: { 'review-detail-1': 2 }, reason: '职级调整依据不足' });
  // 详情刷新为已退回，审核按钮消失
  await expect(detailDialog.getByText('已退回，待修改')).toBeVisible();
  await expect(detailDialog.getByRole('button', { name: '退回', exact: true })).toHaveCount(0);
});

test('无审核权限的办理人不显示抽屉内审核按钮', async ({ page }) => {
  await setupPage(page);
  // 普通 HR：可编辑档案但无 employee_archive_review 能力
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(response({
      id: 'hr-2', name: '普通HR', sysRole: 'hr_user', canViewAll: false,
      hrCapabilities: ['employee_archive_edit'],
    })),
  }));
  const detail = makeRequest();
  await page.route('**/api/v1/employee-archives/applications/list**', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response({ items: [detail], total: 1, page: 1, pageSize: 20 })),
  }));
  await page.route('**/api/v1/employee-archives/applications/review-detail-1', (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(response(detail)),
  }));

  await page.goto('/users?tab=changes');
  await page.getByRole('button', { name: '查看办理详情', exact: true }).click();
  const detailDialog = page.getByRole('dialog', { name: '档案修改办理详情', exact: true });
  await expect(detailDialog).toBeVisible();
  await expect(detailDialog.getByRole('button', { name: '通过', exact: true })).toHaveCount(0);
  await expect(detailDialog.getByRole('button', { name: '退回', exact: true })).toHaveCount(0);
});

for (const width of [390, 1440]) {
  test(`草稿只展示真实事件，不能审核，两个审核范围有独立标题 ${width}px`, async ({ page }) => {
    await setupPage(page);
    await page.setViewportSize({ width, height: 900 });
    for (const sourceType of ['manual_employee_create', 'manual_archive_change']) {
      const id = sourceType === 'manual_employee_create' ? '00000000-0000-4000-8000-000000000001' : '00000000-0000-4000-8000-000000000002';
      const detail = makeRequest({ id, sourceType, recordStatus: 'draft', employeeName: '虚构档案', events: [
        { id: 'saved', action: 'save_employee_archive_draft', createdAt: '2026-11-06T08:00:00Z' },
      ], canResume: true });
      const url = `**/api/v1/employee-archives/applications/${id}`;
      await page.route(url, route => route.fulfill({ json: response(detail) }));
      await page.goto(`/users?requestId=${id}`);
      const drawer = page.getByRole('dialog', { name: /办理详情/ });
      const timeline = drawer.getByTestId('personnel-application-timeline');
      await expect(timeline).toContainText('保存草稿');
      await expect(timeline).not.toContainText('已提交');
      await expect(timeline).not.toContainText('待审核');
      await expect(drawer.getByRole('button', { name: /^(通过|退回)$/ })).toHaveCount(0);
      await expect(drawer.getByRole('button', { name: '继续编辑' })).toBeVisible();
    }
    const timestamp = '2026-11-06T09:00:00Z';
    const detail = makeRequest({ profileReviewStatus: 'approved', performanceReviewStatus: 'approved', events:
      ['profile', 'performance'].map(scope => ({ id: scope, action: 'approve_employee_data_change', createdAt: timestamp, newValue: { scopes: [scope] } })) });
    await page.route('**/api/v1/employee-archives/applications/00000000-0000-4000-8000-000000000003', route => route.fulfill({ json: response(detail) }));
    await page.goto('/users?requestId=00000000-0000-4000-8000-000000000003');
    const timeline = page.getByTestId('personnel-application-timeline');
    await expect(timeline.getByText('基础档案审核', { exact: true })).toBeVisible();
    await expect(timeline.getByText('绩效关系审核', { exact: true })).toBeVisible();
  });

  test(`取消本次入职按原因办理且其他需说明 ${width}px`, async ({ page }) => {
    await setupPage(page);
    await page.setViewportSize({ width, height: 900 });
    const detail = makeRequest({ id: '00000000-0000-4000-8000-000000000004', sourceType: 'manual_employee_create', intakeType: 'new_hire',
      onboardingStatus: 'submitted', canCancel: true });
    await page.route('**/api/v1/employee-archives/applications/00000000-0000-4000-8000-000000000004', route => route.fulfill({ json: response(detail) }));
    let reason = '';
    await page.route('**/api/v1/employee-archives/applications/00000000-0000-4000-8000-000000000004/cancel', route => {
      reason = route.request().postDataJSON().reason;
      return route.fulfill({ json: response(detail) });
    });
    await page.goto('/entry-exit?requestId=00000000-0000-4000-8000-000000000004');
    await page.getByRole('button', { name: '取消本次入职', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '取消本次入职', exact: true });
    await dialog.getByText('其他', { exact: true }).click();
    await dialog.getByRole('button', { name: '确认取消' }).click();
    await expect(dialog.getByText('请填写具体原因')).toBeVisible();
    expect(reason).toBe('');
    if (width === 390) {
      await dialog.getByRole('textbox').fill('岗位计划暂缓');
    } else {
      await dialog.getByText('候选人放弃', { exact: true }).click();
    }
    await dialog.getByRole('button', { name: '确认取消' }).click();
    await expect.poll(() => reason).toBe(width === 390 ? '其他：岗位计划暂缓' : '候选人放弃');
  });
}
