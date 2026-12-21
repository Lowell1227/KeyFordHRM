import { test, expect } from '@playwright/test';

for (const width of [1440, 390]) {
  test(`application queue stays stable through detail navigation and recovers interrupted reads at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const candidate = { id: 'candidate-queue', name: '虚构应聘人', status: 'new', sourceChannel: 'referral',
      tags: [], files: [], followUps: [], shares: [] };
    const application = { id: 'application-queue', candidateId: candidate.id, candidateName: candidate.name,
      positionName: '虚构岗位', ownerId: 'hr', ownerName: '虚构经办', stage: 'screening', revision: 1,
      allowedActions: ['edit', 'start_interview'], events: [], activitySummary: { scheduledCount: 0, completedCount: 0, unsubmittedFeedbackCount: 0 } };
    let reads = 0;
    let failCount = 0;
    let denied = false;
    let lastKeyword: string | null = null;
    let interviewReads = 0;
    let saves = 0;
    await page.addInitScript(() => {
      localStorage.setItem('token', 'fictional-recruitment-queue');
      localStorage.setItem('expiresAt', String(Date.now() + 600000));
    });
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
      let data: unknown = [];
      if (path === '/auth/me') data = { id: 'hr', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
      if (path === '/talent-recruitment/applications') {
        reads++;
        lastKeyword = new URL(route.request().url()).searchParams.get('keyword');
        if (denied) return route.fulfill({ status: 403, json: { code: 403, message: '无权查看应聘记录' } });
        if (failCount > 0) { failCount--; return route.abort('failed'); }
        data = { items: [application], total: 1 };
      }
      if (path === '/talent-interviews/queue') {
        interviewReads++;
        data = { items: [], total: 0 };
      }
      if (path === '/talents/' + candidate.id) data = candidate;
      if (path === '/talent-recruitment/candidates/' + candidate.id + '/applications') data = [application];
      if (path === '/talent-recruitment/applications/' + application.id) data = application;
      if (path === '/talent-recruitment/applications/' + application.id + '/actions') {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postDataJSON().action).toBe('start_interview');
        saves++;
        application.stage = 'interviewing';
        application.revision++;
        application.allowedActions = ['edit'];
        data = application;
      }
      return route.fulfill({ json: { code: 0, data } });
    });
    await page.goto('/talent-interviews');
    const list = page.getByTestId('business-list-page');
    const action = list.getByRole('button', { name: '办理', exact: true });
    await expect(action).toBeVisible();
    await expect.poll(() => reads).toBe(1);
    await action.click();
    const drawer = page.getByRole('dialog', { name: candidate.name, exact: true });
    await expect(drawer).toBeVisible();
    await drawer.locator('.el-drawer__close-btn').click();
    await expect(drawer).toBeHidden();
    await expect(action).toBeVisible();
    expect(reads).toBe(1);

    const refresh = list.getByRole('button', { name: '刷新', exact: true });
    failCount = 1;
    await refresh.click();
    await expect.poll(() => reads).toBe(3);
    await expect(list).toHaveAttribute('aria-busy', 'false');
    await expect(action).toBeVisible();
    await expect(list.getByText(/列表读取失败/)).toBeHidden();

    failCount = 2;
    await refresh.click();
    await expect(list.getByText(/列表读取失败/)).toBeVisible();
    await expect(list.getByText('当前显示上次成功读取的记录。')).toBeVisible();
    await expect(action).toBeVisible();
    expect(reads).toBe(5);
    await list.getByRole('button', { name: '重试', exact: true }).click();
    await expect(list.getByText(/列表读取失败/)).toBeHidden();
    await expect(action).toBeVisible();
    expect(reads).toBe(6);

    denied = true;
    await refresh.click();
    await expect(list.getByText(/当前无权执行此操作/)).toBeVisible();
    await expect(action).toBeHidden();
    expect(reads).toBe(7);
    denied = false;
    await list.getByRole('button', { name: '重试', exact: true }).click();
    await expect(action).toBeVisible();
    expect(reads).toBe(8);

    await list.getByPlaceholder('搜索候选人或应聘岗位').fill('虚构岗位');
    await list.getByRole('button', { name: '查询', exact: true }).click();
    await expect.poll(() => lastKeyword).toBe('虚构岗位');
    await expect(action).toBeVisible();
    expect(reads).toBe(9);
    await list.getByRole('tab', { name: '面试安排' }).click();
    await expect.poll(() => interviewReads).toBe(1);
    await expect(list.getByText('暂无匹配的面试安排', { exact: true }).filter({ visible: true })).toBeVisible();
    await list.getByRole('tab', { name: '应聘办理' }).click();
    await expect(action).toBeVisible();
    expect(reads).toBe(10);

    await action.click();
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: '更多', exact: true }).filter({ visible: true }).last().click();
    await page.getByRole('menuitem', { name: '进入面试阶段', exact: true }).click();
    await drawer.getByRole('button', { name: '进入面试阶段', exact: true }).click();
    await expect.poll(() => saves).toBe(1);
    await expect.poll(() => reads).toBe(11);
    await drawer.locator('.el-drawer__close-btn').click();
    await expect(drawer).toBeHidden();
    await expect(list.getByText('面试中', { exact: true }).filter({ visible: true })).toBeVisible();
    expect(reads).toBe(11);
  });
}
