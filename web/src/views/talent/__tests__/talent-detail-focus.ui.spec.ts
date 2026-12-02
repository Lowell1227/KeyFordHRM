import { test, expect } from '@playwright/test';

for (const width of [1440, 1024, 390]) {
  test(`talent detail focuses on the person and protects editing at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const candidate = { id: 'candidate-focus', editVersion: 'v1', name: '虚构体验人才', phone: '17000000000',
      expectSalaryMinYuan: 12000, expectSalaryMaxYuan: 15000, expectSalaryUnit: 'yuan_month', salaryNeedsReview: false,
      yearsOfExperience: 3, appliedPosition: '运营', ownerName: '虚构HR', ownerId: 'hr',
      sourceChannel: 'referral', gender: 'unknown', status: 'new', tags: [], employmentStatus: null,
      updatedAt: '2037-01-01T01:00:00Z', files: [], shares: [], followUps: [
        { id: 'follow-1', occurredAt: '2037-01-01T01:00:00Z', createdAt: '2037-01-01T01:00:00Z',
          summary: '已沟通工作地点，下次确认意向', channel: 'phone', nextFollowUpAt: '2037-01-03T00:00:00Z', planStatus: 'pending' },
      ] };
    const application = { id: 'application-focus', candidateId: candidate.id, positionName: '运营', stage: 'screening',
      ownerId: 'hr', ownerName: '虚构HR', departmentNameSnapshot: '虚构部门', revision: 1,
      allowedActions: ['edit', 'start_interview', 'submit_hiring', 'reserve', 'reject', 'withdraw'],
      activitySummary: { scheduledCount: 0, completedCount: 0, unsubmittedFeedbackCount: 0 },
      events: [{ id: 'app-event', action: 'create', actorName: '虚构HR', createdAt: '2037-01-01T00:00:00Z', toStage: 'screening', note: '已建立运营应聘' }],
    };
    const other = { ...application, id: 'application-other', positionName: '财务', events: [] };
    await page.addInitScript(() => {
      localStorage.setItem('token', 'synthetic-talent-focus');
      localStorage.setItem('expiresAt', String(Date.now() + 600000));
    });
    let readOnly = false;
    await page.route('**/api/v1/**', route => {
      const request = route.request(), path = new URL(request.url()).pathname.replace('/api/v1', '');
      let data: unknown = [];
      if (path === '/auth/me') data = { id: 'hr', name: '虚构HR', sysRole: 'employee', hrCapabilities: readOnly ? ['recruitment_view'] : ['recruitment_edit', 'recruitment_delete'], businessCapabilities: {} };
      if (path === '/talents') data = { items: [candidate], total: 1 };
      if (path === '/talents/' + candidate.id) data = candidate;
      if (path === '/talents/' + candidate.id + '/follow-ups') data = candidate.followUps;
      if (path.endsWith('/candidates/' + candidate.id + '/applications')) data = readOnly ? [application, other].map(row => ({ ...row, allowedActions: [] })) : [application, other];
      if (path.endsWith('/applications/' + application.id)) data = application;
      if (path.endsWith('/applications/' + other.id)) data = other;
      if (path === '/talent-interviews') data = [{ id: 'other-interview', applicationId: other.id, status: 'scheduled', startsAt: '2037-01-05T01:00:00Z', endsAt: '2037-01-05T02:00:00Z', participants: [] }];
      if (path.endsWith('/owners')) data = { items: [], total: 0 };
      return route.fulfill({ json: { code: 0, data } });
    });
    await page.goto('/talents?candidateId=' + candidate.id);
    const detail = page.getByRole('dialog', { name: candidate.name, exact: true });
    const summary = detail.getByRole('region', { name: '人才摘要', exact: true });
    await expect(summary).toContainText(candidate.phone);
    await expect(summary).not.toContainText('人才经办人');
    for (const name of ['概览', '应聘', '资料与简历', '办理记录']) await expect(detail.getByRole('tab', { name, exact: true })).toBeVisible();
    await expect(detail.getByText('已沟通工作地点，下次确认意向', { exact: true }).first()).toBeVisible();
    await expect(detail.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);
    await expect(detail.locator('.el-empty:visible')).toHaveCount(0);
    await detail.getByRole('tab', { name: '应聘', exact: true }).click();
    const applicationPanel = detail.locator('.application-panel');
    await expect(applicationPanel.locator('.el-button--primary:visible')).toHaveCount(1);
    await applicationPanel.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('menuitem', { name: '淘汰本次应聘', exact: true }).click();
    await applicationPanel.getByLabel('原因 / 意见').fill('保留本次未提交的原因');
    await detail.getByRole('tab', { name: '资料与简历', exact: true }).click();
    await page.getByRole('button', { name: '继续编辑', exact: true }).click();
    await expect(applicationPanel.getByLabel('原因 / 意见')).toHaveValue('保留本次未提交的原因');
    await expect(detail.getByRole('tab', { name: '应聘', exact: true })).toHaveAttribute('aria-selected', 'true');
    await detail.getByRole('tab', { name: '办理记录', exact: true }).click();
    await page.getByRole('button', { name: '放弃修改', exact: true }).click();
    const records = detail.getByRole('region', { name: '办理记录', exact: true });
    await expect(records).toContainText('运营');
    await expect(records).toContainText('已建立运营应聘');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await detail.screenshot({ path: `test-results/recruitment-ux/talent-focus-${width}.png` });
    await page.goto('/talents?candidateId=' + candidate.id + '&applicationId=unavailable');
    await detail.getByRole('tab', { name: '概览', exact: true }).click();
    await expect(detail).toContainText('应聘记录已变化或不可用');
    await expect(detail.getByRole('button', { name: '建立应聘', exact: true })).toBeHidden();
    await expect(detail.getByText('最近面试', { exact: true })).toHaveCount(0);
    readOnly = true;
    await page.goto('/talents?candidateId=' + candidate.id);
    await expect(detail.getByRole('button', { name: '查看资料', exact: true })).toBeVisible();
    await expect(detail.getByRole('button', { name: '添加简历', exact: true })).toHaveCount(0);
    await expect(detail.getByRole('button', { name: '记录跟进', exact: true })).toHaveCount(0);
    readOnly = false;
    for (const state of [
      { stage: 'interviewing', label: '提交录用', actions: ['submit_hiring'] },
      { stage: 'hiring_review', label: '查看审核进度', actions: [] },
      { stage: 'offered', label: '接受录用', actions: ['accept_offer', 'decline_offer'] },
      { stage: 'accepted', label: '查看入职进度', actions: [] },
      { stage: 'hired', label: '查看应聘', actions: [] },
    ]) {
      application.stage = state.stage; application.allowedActions = state.actions;
      application.activitySummary.completedCount = 1;
      await page.goto('/talents?candidateId=' + candidate.id);
      await expect(detail.getByRole('button', { name: state.label, exact: true })).toBeVisible();
      await expect(detail.locator('.talent-detail__main-actions .el-button--primary')).toHaveCount(1);
    }
  });
}
