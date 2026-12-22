import { expect, test, type Page, type Request } from '@playwright/test';

const apiResponse = (data: unknown) => ({
  code: 0,
  message: 'success',
  data,
  timestamp: Date.now(),
});

function goalTaskDetail(weight = 0.8) {
  return {
    id: 'task-goal-1',
    cycleId: 'cycle-2027-q1',
    cycleName: '2027 第一季度绩效考核',
    workflowVersion: 1,
    employeeId: 'employee-1',
    employeeName: '方园',
    employeeNo: 'KF001',
    deptId: 'dept-1',
    deptName: '销售部',
    managerId: 'manager-1',
    managerName: '王主管',
    status: 'indicator_setting',
    isExempt: false,
    updatedAt: '2026-08-29T10:00:00.000Z',
    periods: [],
    indicatorInstances: [{
      id: 'indicator-1',
      taskId: 'task-goal-1',
      name: '重点客户续约',
      description: '完成重点客户续约并提高续约质量',
      scoringStandard: '续约率达到 90%，且无重大客户投诉',
      weight,
      dimensionWeight: 1,
      indicatorType: 'kpi',
      sortOrder: 0,
      visibilityScope: 'supervisors',
      visibleDepartmentIds: [],
      visibleUserIds: [],
      alignedObjectives: [],
    }],
    flowRecords: [],
    workflowContext: {
      stage: 'goal_setting',
      statusLabel: '目标制定中',
      currentHandler: { id: 'employee-1', name: '方园', nodeType: 'employee' },
      currentDeadline: '2027-01-05T10:00:00.000Z',
      canRemind: false,
      reminderNodeType: 'employee',
      reminderAvailableAt: null,
    },
  };
}

async function mockGoalSetting(
  page: Page,
  requests: Request[],
  taskDetail = goalTaskDetail(),
) {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'mock-goal-setting-token');
    localStorage.setItem('expiresAt', String(Date.now() + 60_000));
  });
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse(0)),
  }));
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse({
      id: 'employee-1',
      name: '方园',
      deptId: 'dept-1',
      deptName: '销售部',
      sysRole: 'employee',
      isAssessorOnly: false,
      canViewAll: false,
    })),
  }));
  await page.route('**/api/v1/cycles/cycle-2027-q1', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse({
      id: 'cycle-2027-q1',
      name: '2027 第一季度绩效考核',
      type: 'quarterly',
      startDate: '2027-01-01',
      endDate: '2027-03-31',
      status: 'indicator_setting',
      publishVisibleFields: {},
      gradeAMaxRatio: 0.2,
      gradeBMaxRatio: 0.4,
      gradeCMaxRatio: 0.3,
      gradeDMaxRatio: 0.1,
    })),
  }));
  await page.route('**/api/v1/tasks/reference-indicators**', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse({ page: 1, pageSize: 20, total: 0, items: [] })),
  }));
  await page.route('**/api/v1/objectives**', (route) => {
    const objective = {
      id: '11111111-1111-4111-8111-111111111111',
      title: '提升公司重点客户续约率',
      description: null,
      level: 'company',
      deptId: null,
      deptName: null,
      ownerId: null,
      ownerName: null,
      parentId: null,
      cycleId: 'cycle-2027-q1',
      cycleName: '2027 第一季度绩效考核',
      weight: null,
      priority: 0,
      progress: 0,
      status: 'active',
      reviewStatus: 'approved',
      reviewerId: null,
      reviewerName: null,
      reviewedById: null,
      reviewedByName: null,
      reviewedAt: null,
      reviewComment: null,
      canReview: false,
      ownerReportingDepth: null,
      relatedIndicatorId: null,
      relatedIndicatorName: null,
      createdBy: null,
      creatorName: null,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    };
    const data = route.request().url().includes('/alignment-candidates')
      ? {
          items: [],
          owners: [{
            id: 'manager-1', name: '王主管', avatarUrl: null,
            relation: 'performance_manager', items: [],
          }],
          reason: null,
        }
      : [objective];
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(apiResponse(data)) });
  });
  await page.route('**/api/v1/departments**', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse([{ id: 'dept-1', name: '销售部', isActive: true, children: [] }])),
  }));
  await page.route('**/api/v1/tasks/task-goal-1/indicators', (route) => {
    requests.push(route.request());
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(apiResponse(taskDetail)),
    });
  });
  await page.route('**/api/v1/tasks/task-goal-1', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse(taskDetail)),
  }));
}

test.describe('goal setting responsive workspace', () => {
  for (const scenario of ['committed', 'draft-committed', 'manual-check', 'other-actor', 'unchanged', 'revoked'] as const) {
    test(`indicator-write-reconciliation employee submit ${scenario}`, async ({ page, baseURL }) => {
      // All API traffic is mocked; an unhandled request must not reach a backend.
      await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
      await page.route('**/api/v1/**', route => route.abort());
      const original = goalTaskDetail(1);
      await mockGoalSetting(page, [], original);
      let reads = 0;
      let writes = 0;
      const writeVersions: string[] = [];
      let latest: unknown = original;
      const savedName = 'Fictional reconciliation goal';
      await page.route('**/api/v1/tasks/task-goal-1', route => {
        reads++;
        if (writes && scenario === 'revoked') return route.fulfill({ status: 403, json: { message: 'Forbidden' } });
        if (writes && scenario === 'manual-check' && reads === 2) return route.abort('internetdisconnected');
        return route.fulfill({ json: apiResponse(latest) });
      });
      await page.route('**/api/v1/tasks/task-goal-1/indicators', route => {
        writes++;
        const body = route.request().postDataJSON();
        writeVersions.push(body.expectedUpdatedAt);
        if (scenario === 'unchanged') return route.abort('timedout');
        const draft = scenario === 'draft-committed';
        latest = {
          ...original, status: draft ? original.status : 'indicator_reviewing', updatedAt: '2026-08-29T10:00:01.000Z',
          indicatorInstances: body.instances.map((item: Record<string, unknown>) => ({
            ...item, id: 'new-indicator', taskId: original.id, alignedObjectives: [], alignedParentIndicators: [],
          })),
          flowRecords: [{ id: 'new-flow', taskId: original.id, cycleId: original.cycleId, actorId: scenario === 'other-actor' ? 'manager-1' : 'employee-1',
            nodeType: 'indicator_setting', action: draft ? 'comment' : 'submit', extraData: { type: draft ? 'indicator_draft_saved' : 'indicator_employee_submitted' }, createdAt: '2026-08-29T10:00:01.000Z' }],
          workflowContext: draft ? original.workflowContext : { ...original.workflowContext, statusLabel: '待主管审核', currentHandler: { id: 'manager-1', name: 'Fictional manager', nodeType: 'manager' } },
        };
        return route.abort('timedout');
      });
      await page.goto('/tasks/task-goal-1?stage=goal-setting');
      await page.getByTestId('goal-name-input-0').fill(savedName);
      await page.getByRole('button', { name: scenario === 'draft-committed' ? '保存草稿' : '提交上级审核' }).click();
      const notice = page.getByTestId('indicator-write-notice');
      if (scenario === 'manual-check') {
        await expect(notice).toContainText('暂时无法核对');
        await expect(page.getByTestId('goal-name-input-0')).toHaveValue(savedName);
        await expect(page.getByRole('button', { name: '提交上级审核' })).toBeDisabled();
        await notice.getByRole('button', { name: '重新核对结果' }).click();
      }
      if (scenario === 'unchanged') {
        await expect(notice).toContainText('服务器仍为原版本及原状态');
        await expect(notice.getByRole('button', { name: '继续编辑' })).toHaveCount(0);
        await notice.getByRole('button', { name: '重新核对结果' }).click();
        await notice.getByRole('button', { name: '继续编辑' }).click();
        await expect(page.getByTestId('goal-name-input-0')).toHaveValue(savedName);
        await expect(page.getByRole('button', { name: '提交上级审核' })).toBeEnabled();
        expect(writes).toBe(1);
        await page.getByRole('button', { name: '提交上级审核' }).click();
        await expect(notice).toContainText('服务器仍为原版本及原状态');
        expect(writeVersions).toEqual([original.updatedAt, original.updatedAt]);
        return;
      } else if (scenario === 'other-actor' || scenario === 'revoked') {
        await expect(notice).toContainText('请勿重复操作');
        await expect(page.getByTestId('goal-name-input-0')).toHaveValue(savedName);
        await expect(page.getByRole('button', { name: '提交上级审核' })).toBeDisabled();
        if (scenario === 'revoked') await expect(notice.getByRole('button', { name: '重新核对结果' })).toHaveCount(0);
      } else if (scenario === 'draft-committed') {
        await expect(notice).toContainText('服务器目标内容与本次填写一致');
        await expect(page.getByTestId('goal-name-input-0')).toHaveValue(savedName);
        await expect(page.getByRole('button', { name: '提交上级审核' })).toBeEnabled();
      } else {
        await expect(notice).toContainText('服务器目标内容与本次填写一致');
        await expect(notice).toContainText('Fictional manager');
        await expect(page.getByRole('button', { name: '提交上级审核' })).toHaveCount(0);
      }
      expect(writes).toBe(1);
      expect(reads).toBe(scenario === 'manual-check' ? 3 : 2);
    });
  }
  test('keeps goal setting visible when an unconfirmed monthly period was opened early', async ({ page }) => {
    const earlyPeriodTask = {
      ...goalTaskDetail(),
      workflowVersion: 2,
      status: 'indicator_drafting',
      periods: [{
        id: 'period-opened-too-early',
        periodKey: '2026-07',
        periodType: 'monthly',
        sequence: 1,
        periodStart: '2026-07-01',
        periodEnd: '2026-07-31',
        selfEvalOpenAt: '2026-07-25T00:00:00.000Z',
        selfEvalDueAt: '2026-07-31T00:00:00.000Z',
        managerDueAt: '2026-08-03T00:00:00.000Z',
        status: 'self_eval',
        employeeSubmittedAt: null,
        managerSubmittedAt: null,
      }],
    };
    let monthlyReviewRequests = 0;
    await page.route('**/api/v1/assessment-periods/*/review', (route) => {
      monthlyReviewRequests += 1;
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'CONFLICT', message: '本期目标版本尚未确认' }),
      });
    });
    await mockGoalSetting(page, [], earlyPeriodTask);

    await page.goto('/tasks/task-goal-1?stage=goal-setting');

    await expect(page.getByTestId('performance-stage-title')).toHaveText('目标制定');
    await expect(page.getByTestId('goal-setting-workspace')).toBeVisible();
    await expect(page.getByText('月度自评加载失败')).toHaveCount(0);
    expect(monthlyReviewRequests).toBe(0);
  });

  test('uses the compact mode by default and switches to a complete PC editor without losing data', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const requests: Request[] = [];
    await mockGoalSetting(page, requests);

    await page.goto('/tasks/task-goal-1?stage=goal-setting');

    const workspace = page.getByTestId('goal-setting-workspace');
    await expect(workspace).toBeVisible();
    const reference = page.getByTestId('goal-setting-reference');
    await expect(reference).toBeVisible();
    await expect(page.getByTestId('goal-setting-reference-open')).toHaveCount(0);
    await expect(page.getByTestId('goal-setting-reference-drawer')).toHaveCount(0);
    await expect(page.getByTestId('goal-setting-simple-editor')).toBeVisible();
    await expect(page.getByTestId('goal-setting-complete-fields')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '添加目标' })).toBeVisible();
    await expect(page.getByRole('button', { name: '从指标库引入' })).toBeVisible();
    await expect(page.getByRole('button', { name: '保存草稿' })).toBeVisible();
    await expect(page.getByRole('button', { name: '提交上级审核' })).toBeVisible();
    await expect(page.getByTestId('indicator-visibility-indicator-1')).toBeVisible();
    await expect(page.getByTestId('goal-align-open-0')).toBeVisible();

    const editorBox = await page.getByTestId('goal-setting-simple-editor').boundingBox();
    const referenceBox = await reference.boundingBox();
    expect(editorBox).not.toBeNull();
    expect(referenceBox).not.toBeNull();
    expect(referenceBox!.x).toBeGreaterThan(editorBox!.x + editorBox!.width - 1);

    await expect(page.getByTestId('goal-setting-mode-switch')).toHaveAccessibleName('切换到完整模式');

    const visibilityWrapper = page.getByTestId('indicator-visibility-indicator-1');
    const nameWrapper = page.locator('.goal-name .el-input__wrapper').first();
    await expect(visibilityWrapper).toHaveCSS('background-color', 'rgb(239, 246, 255)');
    await expect(visibilityWrapper).toHaveCSS('border-radius', '999px');
    expect(await visibilityWrapper.evaluate((element) => getComputedStyle(element).backgroundColor))
      .not.toBe(await nameWrapper.evaluate((element) => getComputedStyle(element).backgroundColor));

    await page.getByTestId('goal-name-input-0').fill('重点客户续约与增购');
    await page.getByRole('button', { name: '切换到完整模式' }).click();
    await expect(page.getByTestId('goal-setting-complete-editor')).toBeVisible();
    await expect(page.getByTestId('goal-setting-complete-fields')).toBeVisible();
    await expect(page.getByTestId('goal-setting-complete-fields').getByText('描述')).toBeVisible();
    await expect(page.getByTestId('goal-setting-complete-fields').getByText('衡量标准')).toBeVisible();
    await expect(page.getByText('目标量', { exact: true })).toBeVisible();
    await expect(page.getByText('完成量', { exact: true })).toBeVisible();
    await expect(page.getByTestId('goal-name-input-0')).toHaveValue('重点客户续约与增购');

    await page.getByTestId('goal-description-input-0').fill('完成重点客户续约并推动增购');
    await page.getByTestId('goal-standard-input-0').fill('续约率达到 90%');
    await page.getByTestId('goal-target-input-0').fill('90');
    await page.getByTestId('goal-unit-input-0').fill('%');

    await page.getByTestId('goal-align-open-0').click();
    await expect(page.getByTestId('alignment-owner-manager-1')).toContainText('王主管');
    await expect(page.getByTestId('alignment-owner-manager-1')).toContainText('暂无可对齐目标');
    await page.getByTestId('goal-align-select-0').click();
    await page.getByRole('option', { name: '提升公司重点客户续约率' }).click();
    await page.keyboard.press('Escape');

    await page.getByTestId('indicator-visibility-indicator-1').click();
    await page.getByText('全公司可见', { exact: true }).click();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: '保存草稿' }).click();
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0].postDataJSON()).toMatchObject({
      action: 'save',
      instances: [{
        name: '重点客户续约与增购',
        description: '完成重点客户续约并推动增购',
        scoringStandard: '续约率达到 90%',
        targetValueText: '90',
        unit: '%',
        visibilityScope: 'company',
        alignedObjectiveIds: ['11111111-1111-4111-8111-111111111111'],
      }],
    });

    await page.getByRole('button', { name: '提交上级审核' }).click();
    await expect(page.getByTestId('goal-weight-feedback')).toContainText('提交前需调整为 100%');
    expect(requests).toHaveLength(1);

    await page.getByTestId('goal-weight-input-0').locator('input').fill('100');
    await page.getByRole('button', { name: '提交上级审核' }).click();
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1].postDataJSON()).toMatchObject({ action: 'submit' });

    await expect(page.getByTestId('performance-reference-panel')).toBeVisible();
  });

  test('starts each newly added goal with an empty weight', async ({ page }) => {
    await mockGoalSetting(page, []);
    await page.goto('/tasks/task-goal-1?stage=goal-setting');

    await page.getByRole('button', { name: '添加目标' }).click();
    await expect(page.getByTestId('goal-weight-input-1').locator('input')).toHaveValue('');
    await expect(page.getByTestId('goal-weight-feedback')).toContainText('80.00%');
  });

  test('shows operation records as a latest-first timeline with progressive disclosure', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const historyTask = {
      ...goalTaskDetail(1),
      flowRecords: [
        {
          id: 'draft-1', taskId: 'task-goal-1', cycleId: 'cycle-2027-q1',
          nodeType: 'indicator_setting', action: 'comment', actorName: '方园',
          createdAt: '2026-09-02T08:00:00.000Z', extraData: { type: 'indicator_draft_saved', count: 2 },
        },
        {
          id: 'submit-1', taskId: 'task-goal-1', cycleId: 'cycle-2027-q1',
          nodeType: 'indicator_setting', action: 'submit', actorName: '方园',
          createdAt: '2026-09-02T08:20:00.000Z', extraData: { type: 'indicator_employee_submitted', count: 2 },
        },
        {
          id: 'reject-1', taskId: 'task-goal-1', cycleId: 'cycle-2027-q1',
          nodeType: 'indicator_setting', action: 'reject', actorName: '王主管', comment: '衡量标准不完整',
          createdAt: '2026-09-02T08:40:00.000Z',
        },
        {
          id: 'draft-2', taskId: 'task-goal-1', cycleId: 'cycle-2027-q1',
          nodeType: 'indicator_setting', action: 'comment', actorName: '方园',
          createdAt: '2026-09-02T09:00:00.000Z', extraData: { type: 'indicator_draft_saved', count: 2 },
        },
        {
          id: 'submit-2', taskId: 'task-goal-1', cycleId: 'cycle-2027-q1',
          nodeType: 'indicator_setting', action: 'submit', actorName: '方园',
          createdAt: '2026-09-02T09:20:00.000Z', extraData: { type: 'indicator_employee_submitted', count: 2 },
        },
        {
          id: 'review-save-1', taskId: 'task-goal-1', cycleId: 'cycle-2027-q1',
          nodeType: 'indicator_setting', action: 'comment', actorName: '王主管',
          createdAt: '2026-09-02T09:40:00.000Z', extraData: { type: 'indicator_review_saved', count: 2 },
        },
        {
          id: 'approve-1', taskId: 'task-goal-1', cycleId: 'cycle-2027-q1',
          nodeType: 'indicator_confirm', action: 'approve', actorName: '王主管',
          createdAt: '2026-09-02T10:00:00.000Z', extraData: { type: 'indicator_review_approved', count: 2 },
        },
      ],
    };
    await mockGoalSetting(page, [], historyTask);

    await page.goto('/tasks/task-goal-1?stage=goal-setting');

    const reference = page.getByTestId('goal-setting-reference');
    await reference.getByRole('button', { name: '展开参考信息' }).click();
    await reference.getByRole('tab', { name: '操作记录' }).click();
    const timeline = page.getByTestId('indicator-operation-timeline');
    await expect(timeline).toBeVisible();
    const visibleRecords = timeline.getByTestId('indicator-operation-record');
    await expect(visibleRecords).toHaveCount(5);
    await expect(visibleRecords.first()).toContainText('王主管');
    await expect(visibleRecords.first()).toContainText('审核通过了 2 条指标');
    await expect(visibleRecords.first().locator('time')).toHaveText(/^2026-09-02 \d{2}:\d{2}$/);
    await expect(timeline).not.toContainText(/AM|PM/);

    const returnedRecord = visibleRecords.filter({ hasText: '退回指标' });
    await expect(returnedRecord).toContainText('退回原因');
    await expect(returnedRecord).toContainText('衡量标准不完整');

    await timeline.getByRole('button', { name: '查看全部 7 条' }).click();
    await expect(visibleRecords).toHaveCount(7);
    await expect(visibleRecords.last()).toContainText('保存草稿了 2 条指标');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('shows an active return once and clears it after resubmission', async ({ page }) => {
    const returnedAt = '2026-09-02T08:00:00.000Z';
    const submittedAt = '2026-09-02T09:00:00.000Z';
    const returned = {
      ...goalTaskDetail(1),
      status: 'indicator_drafting',
      flowRecords: [{
        id: 'return-1', taskId: 'task-goal-1', cycleId: 'cycle-2027-q1',
        nodeType: 'indicator_setting', action: 'reject', comment: '内容不完整', createdAt: returnedAt,
      }],
    };
    await mockGoalSetting(page, [], returned);
    await page.goto('/tasks/task-goal-1?stage=goal-setting');

    await expect(page.getByTestId('indicator-return-notice')).toHaveText(/退回原因.*内容不完整/);
    await expect(page.getByTestId('goal-name-input-0')).toBeEditable();

    const resubmitted = {
      ...returned,
      status: 'indicator_reviewing',
      flowRecords: [...returned.flowRecords, {
        id: 'submit-2', taskId: 'task-goal-1', cycleId: 'cycle-2027-q1',
        nodeType: 'indicator_setting', action: 'submit', createdAt: submittedAt,
        extraData: { type: 'indicator_employee_submitted' },
      }],
    };
    await page.unroute('**/api/v1/tasks/task-goal-1');
    await page.route('**/api/v1/tasks/task-goal-1', (route) => route.fulfill({
      contentType: 'application/json', body: JSON.stringify(apiResponse(resubmitted)),
    }));
    await page.reload();

    await expect(page.getByTestId('indicator-return-notice')).toHaveCount(0);
    await expect(page.getByText('待主管审核', { exact: true })).toBeVisible();
    const withdrawRequests: Request[] = [];
    await page.route('**/api/v1/tasks/task-goal-1/indicators/withdraw', (route) => {
      withdrawRequests.push(route.request());
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(apiResponse({
          id: 'task-goal-1', status: 'indicator_drafting', updatedAt: submittedAt,
        })),
      });
    });
    await page.getByRole('button', { name: '撤回并编辑' }).click();
    await page.getByRole('button', { name: '撤回并编辑' }).last().click();
    await expect.poll(() => withdrawRequests.length).toBe(1);
    expect(withdrawRequests[0].postDataJSON()).toEqual({ expectedUpdatedAt: returned.updatedAt });
  });

  test('turns both modes into mobile cards with no horizontal overflow or covered final row', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockGoalSetting(page, []);

    await page.goto('/tasks/task-goal-1?stage=goal-setting');

    await expect(page.getByTestId('goal-setting-simple-editor')).toBeVisible();
    await page.getByTestId('indicator-visibility-indicator-1').click();
    const visibilityPanel = page.locator('.indicator-visibility-popper');
    await expect(visibilityPanel).toBeVisible();
    const visibilityBox = await visibilityPanel.boundingBox();
    expect(visibilityBox).not.toBeNull();
    expect((visibilityBox?.x ?? 0) + (visibilityBox?.width ?? 0)).toBeLessThanOrEqual(390);
    await page.getByTestId('indicator-visibility-indicator-1').click();
    await expect(visibilityPanel).toBeHidden();
    await page.getByRole('button', { name: '切换到完整模式' }).click();
    await expect(page.getByTestId('goal-setting-complete-editor')).toBeVisible();

    const actionBar = page.getByTestId('goal-setting-actions');
    await expect(actionBar).toHaveCSS('position', 'fixed');
    await expect(actionBar.getByRole('button', { name: '提交上级审核' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    const lastGoal = page.getByTestId('goal-setting-row').last();
    await lastGoal.scrollIntoViewIfNeeded();
    const actionBox = await actionBar.boundingBox();
    const lastGoalBox = await lastGoal.boundingBox();
    expect(actionBox).not.toBeNull();
    expect(lastGoalBox).not.toBeNull();
    expect(lastGoalBox!.y + lastGoalBox!.height).toBeLessThanOrEqual(actionBox!.y);
  });
});
