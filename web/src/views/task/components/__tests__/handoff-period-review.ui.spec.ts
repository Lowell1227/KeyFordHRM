import { expect, test, type Page } from '@playwright/test';
import type { PeriodReviewDetail, TaskDetail } from '@/types/api.types';

// Component fault-injection suite; the parent separately verifies the real isolated API/roles.
type Role = 'employee' | 'manager';
type Mode = 'detail' | 'list' | 'entry' | 'real-list';
const stamp = '2025-10-31T08:00:00.000Z';
function detail(id: string, role: Role): PeriodReviewDetail {
  return {
    period: { id, taskId: id === 'fictional-other-period' ? 'fictional-other-task' : 'fictional-task',
      periodKey: id === 'fictional-october' ? '2025-10' : '2025-11', periodType: 'month',
      status: role === 'manager' ? 'manager_scoring' : 'self_eval', periodStart: '2025-10-01', periodEnd: '2025-10-31',
      selfEvalOpenAt: stamp, selfEvalDueAt: stamp, managerDueAt: stamp, employeeSubmittedAt: role === 'manager' ? stamp : null,
      managerSubmittedAt: null, selfScoreTotal: 80, managerScoreTotal: null, selfGrade: 'B', managerGrade: 'B', attachments: [], draftVersion: 0 },
    context: { cycleName: '虚构周期', employeeName: '虚构员工', employeeNo: null, deptName: '虚构部门', managerName: '虚构上级', statusLabel: '待填写' },
    permissions: { viewerRole: role, canEditEmployee: role === 'employee', canEditManager: role === 'manager' },
    indicators: [{ indicatorVersionItemId: 'fictional-indicator', sourceInstanceId: null, name: '虚构月评指标', description: '虚构目标说明',
      scoringStandard: null, targetValue: null, targetValueText: null, unit: null, weight: 1, isScoreRequired: true,
      monthlyProgressSource: 'none', progress: null, healthStatus: null, actualValueText: null, employeeComment: '', problemReason: null,
      nextMonthPlan: null, supportNeeded: null, attachments: [], selfScore: 80, managerScore: 80, managerComment: '', latestProgress: null,
      alignedObjectives: [], history: [], progressReferences: [] }],
  };
}
async function setup(page: Page, role: Role, mode: Mode, options: { first503?: boolean; deniedRead?: boolean; deniedWrite?: boolean; delayWrite?: boolean } = {}) {
  const reads: string[] = [], writes: Array<{ path: string; body: Record<string, unknown> }> = [], teamQueries: URLSearchParams[] = [];
  const records = new Map<string, PeriodReviewDetail>();
  let release: (() => void) | undefined;
  const record = (id: string) => { if (!records.has(id)) records.set(id, detail(id, role)); return records.get(id)!; };
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace('/api/v1', '');
    const match = path.match(/^\/assessment-periods\/([^/]+)\/(review|employee-draft|manager-draft|employee-submit|manager-submit|manager-return)$/);
    if (match) {
      const [, id, action] = match, data = record(id);
      if (action === 'review') {
        reads.push(id);
        if (options.deniedRead) return route.fulfill({ status: 403, json: { message: '无权读取该月评' } });
        if (options.first503 && reads.length === 1) return route.fulfill({ status: 503, json: { message: '临时读取失败' } });
        return route.fulfill({ json: { code: 0, data } });
      }
      const body = request.postDataJSON(); writes.push({ path, body });
      if (options.delayWrite) await new Promise<void>(resolve => { release = resolve; });
      if (options.deniedWrite) return route.fulfill({ status: 403, json: { message: '办理权限已失效' } });
      data.period.draftVersion++;
      if (action === 'manager-return') {
        data.period.status = 'self_eval'; data.permissions.canEditManager = false;
        return route.fulfill({ json: { code: 0, data: { draftVersion: data.period.draftVersion, status: data.period.status } } });
      }
      if (role === 'employee') data.period.selfGrade = body.selfGrade;
      else data.period.managerGrade = body.managerGrade;
      for (const input of body.indicators) Object.assign(data.indicators.find(item => item.indicatorVersionItemId === input.indicatorVersionItemId)!, input);
      if (action.endsWith('-submit')) {
        data.period.status = role === 'employee' ? 'manager_scoring' : 'completed';
        data.permissions.canEditEmployee = false; data.permissions.canEditManager = false;
      }
      return route.fulfill({ json: { code: 0, data: { draftVersion: data.period.draftVersion, status: data.period.status } } });
    }
    if (path === '/tasks/team') {
      const query = new URL(request.url()).searchParams; teamQueries.push(query);
      return route.fulfill({ json: { code: 0, data: {
        items: [{ id: 'fictional-task', cycleId: 'fictional-cycle', cycleName: '虚构周期', employeeId: 'fictional-employee', employeeName: '虚构员工',
          managerId: 'fictional-manager', deptId: null, deptName: '虚构部门', employeeNo: null, avatarUrl: null, position: null,
          status: 'manager_scoring', stageState: 'pending', updatedAt: stamp, totalScore: null, rawGrade: null,
          periodReview: { id: 'fictional-october', periodKey: '2025-10', periodType: 'month', status: 'manager_scoring', selfScoreTotal: 80, managerScoreTotal: null } }],
        page: Number(query.get('page') || 1), pageSize: Number(query.get('pageSize') || 20), total: 1,
        counts: { all: 1, pending: 1, completed: 0, notStarted: 0, exempted: 0 }, facets: { departments: [], employees: [] },
      } } });
    }
    if (path === '/tasks/mine' || path === '/goal-plans') return route.fulfill({ json: { code: 0, data: { items: [], total: 0, page: 1, pageSize: 100 } } });
    if (path === '/cycles/mine') return route.fulfill({ json: { code: 0, data: [{ id: 'fictional-cycle', name: '虚构周期', startDate: '2025-10-01', endDate: '2025-12-31', scoringFrequency: 'monthly' }] } });
    if (path === '/users/fictional-manager/subordinates') return route.fulfill({ json: { code: 0, data: [] } });
    if (path === '/goal-changes/entry') return route.fulfill({ json: { code: 0, data: { visible: false } } });
    if (path === '/goal-plans/options') return route.fulfill({ json: { code: 0, data: { cycles: [], departments: [] } } });
    if (/^\/tasks\/[^/]+$/.test(path)) {
      const id = path.split('/').pop()!;
      const periods = [record(id === 'fictional-other-task' ? 'fictional-other-period' : 'fictional-october'), record('fictional-november')]
        .map((item, index) => ({ ...item.period, sequence: index + 1 }));
      const task: Partial<TaskDetail> = { id, cycleId: 'fictional-cycle', cycleName: '虚构周期', employeeName: '虚构员工',
        employeeId: 'fictional-employee', managerId: 'fictional-manager', managerName: '虚构上级', deptName: '虚构部门',
        status: role === 'manager' ? 'manager_scoring' : 'self_eval', isExempt: false, workflowVersion: 2, goalWorkflowVersion: 2,
        periods, indicatorInstances: [], flowRecords: [] };
      return route.fulfill({ json: { code: 0, data: task } });
    }
    if (path === '/cycles/fictional-cycle') return route.fulfill({ json: { code: 0, data: { id: 'fictional-cycle', name: '虚构周期', goalWorkflowVersion: 2 } } });
    throw new Error(`Unexpected component request: ${request.method()} ${path}`);
  });
  await page.goto(`/src/views/task/components/__tests__/handoff-period-review.harness.html?role=${role}&mode=${mode}`);
  return { reads, writes, teamQueries, release: () => release?.() };
}
const inputFor = (page: Page, role: Role) => page.getByPlaceholder(role === 'employee' ? '简要说明本月进展和结果' : '填写评价依据或反馈建议', { exact: true });
const discardDialog = (page: Page) => page.getByRole('dialog', { name: '放弃未保存修改？', exact: true });

for (const width of [1440, 390]) for (const role of ['employee', 'manager'] as Role[]) {
  const mode: Mode = role === 'employee' ? 'detail' : 'list';
  test(`${role} ${width}px: cancel navigation preserves month/employee/input; confirmed discard loads the selected month`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const v = await setup(page, role, mode), input = inputFor(page, role);
    await input.fill('未保存的虚构内容');
    const original = await page.getByTestId('handoff-route').textContent();
    for (const action of ['换月份', '换员工', '回列表']) {
      await page.getByRole('button', { name: action, exact: true }).click();
      await expect(discardDialog(page)).toBeVisible();
      await discardDialog(page).getByRole('button', { name: '继续编辑', exact: true }).click();
      await expect(input).toHaveValue('未保存的虚构内容');
      await expect(page.getByTestId('handoff-route')).toHaveText(original!);
      expect(v.reads).toEqual(['fictional-october']);
    }
    await page.getByRole('button', { name: '换月份', exact: true }).click();
    await discardDialog(page).getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(page.getByTestId('handoff-route')).toContainText('fictional-november');
    await expect(inputFor(page, role)).toHaveValue('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
  test(`${role} ${width}px: save in flight blocks leaving, saved form leaves with no false warning`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const v = await setup(page, role, mode, { delayWrite: true });
    await inputFor(page, role).fill('虚构保存内容');
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect.poll(() => v.writes.length).toBe(1);
    await expect(inputFor(page, role)).toBeEnabled();
    await page.getByRole('button', { name: '回列表', exact: true }).click();
    await expect(page.getByTestId('handoff-route')).toContainText('fictional-october');
    await expect(discardDialog(page)).toBeHidden(); v.release();
    await expect(page.getByRole('button', { name: '保存草稿', exact: true })).not.toHaveClass(/is-loading/);
    await page.getByRole('button', { name: '回列表', exact: true }).click();
    await expect(page.getByTestId('handoff-queue')).toBeVisible(); await expect(discardDialog(page)).toBeHidden();
  });
  test(`${role} ${width}px: submitting locks form inputs until the request completes`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const v = await setup(page, role, mode, { delayWrite: true }), input = inputFor(page, role);
    await input.fill('提交请求中保持不变');
    await page.getByRole('button', { name: role === 'employee' ? '提交月度自评' : '提交评分', exact: true }).click();
    await expect.poll(() => v.writes.length).toBe(1);
    await expect(input).toBeDisabled();
    await expect(page.getByRole('button', { name: role === 'employee' ? '自评等级 A' : '直属上级等级 A', exact: true })).toBeDisabled();
    await expect(page.getByRole('spinbutton', { name: role === 'employee' ? '本月自评分' : '直属上级评分', exact: true })).toBeDisabled();
    expect((v.writes[0].body.indicators as Array<Record<string, unknown>>)[0][role === 'employee' ? 'employeeComment' : 'managerComment']).toBe('提交请求中保持不变');
    v.release();
    await expect(page.getByRole('button', { name: role === 'employee' ? '提交月度自评' : '提交评分', exact: true })).toHaveCount(0);
  });
  test(`${role} ${width}px: native browser back uses the same cancellation guard`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await setup(page, role, mode);
    await inputFor(page, role).fill('返回前未保存'); const original = await page.getByTestId('handoff-route').textContent();
    await page.evaluate(() => history.back()); await expect(discardDialog(page)).toBeVisible();
    await discardDialog(page).getByRole('button', { name: '继续编辑', exact: true }).click();
    await expect(page.getByTestId('handoff-route')).toHaveText(original!); await expect(inputFor(page, role)).toHaveValue('返回前未保存');
  });
  test(`${role} ${width}px: 403 retains input while preventing further edits and writes`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const v = await setup(page, role, mode, { deniedWrite: true });
    const input = inputFor(page, role); await input.fill('权限变化前的输入');
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByTestId(`${role}-period-write-notice`)).toBeVisible();
    await expect(input).toHaveValue('权限变化前的输入'); await expect(input).toBeDisabled();
    await expect(page.getByRole('button', { name: '保存草稿', exact: true })).toBeDisabled(); expect(v.writes).toHaveLength(1);
  });
}
for (const width of [1440, 390]) {
  for (const target of ['leave', 'goalView']) test(`Real TaskList ${width}px: cancel ${target}, save and search still reads the filtered team`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const v = await setup(page, 'manager', 'real-list');
    const input = inputFor(page, 'manager'); await input.fill('真实列表中的虚构评价');
    const original = await page.getByTestId('handoff-route').textContent();
    if (target === 'leave') await page.getByRole('button', { name: '离开任务页', exact: true }).click();
    else await page.locator('.performance-task-navigation [data-section="review"]').click();
    await expect(discardDialog(page)).toBeVisible();
    await discardDialog(page).getByRole('button', { name: '继续编辑', exact: true }).click();
    await expect(page.getByTestId('handoff-route')).toHaveText(original!); await expect(input).toHaveValue('真实列表中的虚构评价');
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存草稿', exact: true })).not.toHaveClass(/is-loading/);
    await page.getByTestId('team-task-workspace-back').click();
    const search = page.getByRole('textbox', { name: '搜索姓名或工号', exact: true }); await expect(search).toBeVisible();
    await search.fill('after-cancel'); await search.press('Enter');
    await expect.poll(() => v.teamQueries.some(query => query.get('keyword') === 'after-cancel')).toBe(true);
  });
  test(`Manager ${width}px: returning a review locks editing until request completion`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const v = await setup(page, 'manager', 'list', { delayWrite: true });
    const input = inputFor(page, 'manager'); await input.fill('退回请求前的评价');
    await page.getByRole('button', { name: '退回员工补充', exact: true }).click();
    const prompt = page.getByRole('dialog', { name: '退回月度自评', exact: true }); await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: '确认退回', exact: true }).click();
    await expect.poll(() => v.writes.length).toBe(1);
    await expect(input).toBeDisabled();
    await expect(page.getByRole('button', { name: '直属上级等级 A', exact: true })).toBeDisabled();
    v.release(); await expect(page.getByRole('button', { name: '提交评分', exact: true })).toHaveCount(0);
  });
  test(`Manager detail ${width}px: the existing task return action restores the same cycle scoring queue`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await setup(page, 'manager', 'detail');
    await expect(inputFor(page, 'manager')).toBeVisible();
    await page.getByRole('button', { name: '返回绩效待办', exact: true }).click();
    await expect(page.getByTestId('handoff-route')).toHaveText('/tasks?scope=team&stage=manager-eval&cycleId=fictional-cycle');
  });
  test(`Employee DingTalk ${width}px: cancel returning preserves the employee month and input`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await setup(page, 'employee', 'entry');
    await inputFor(page, 'employee').fill('自评入口尚未保存');
    await page.getByRole('button', { name: '返回绩效任务', exact: true }).click();
    await discardDialog(page).getByRole('button', { name: '继续编辑', exact: true }).click();
    await expect(inputFor(page, 'employee')).toHaveValue('自评入口尚未保存');
    await expect(page.getByTestId('handoff-route')).toHaveText('/tasks/fictional-task/periods/fictional-october');
  });
  test(`DingTalk ${width}px: first 503 retries the same month and return restores the manager cycle queue`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const v = await setup(page, 'manager', 'entry', { first503: true });
    await expect(page.getByTestId('period-review-entry-error')).toContainText('临时读取失败');
    await page.getByRole('button', { name: '重试读取本期月评', exact: true }).click();
    await expect(inputFor(page, 'manager')).toBeVisible(); expect(v.reads.every(id => id === 'fictional-october')).toBe(true);
    await inputFor(page, 'manager').fill('钉钉入口未保存输入');
    await page.getByRole('button', { name: '返回直属上级评分', exact: true }).click();
    await discardDialog(page).getByRole('button', { name: '继续编辑', exact: true }).click();
    await expect(inputFor(page, 'manager')).toHaveValue('钉钉入口未保存输入');
    await page.getByRole('button', { name: '返回直属上级评分', exact: true }).click();
    await discardDialog(page).getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(page.getByTestId('handoff-route')).toHaveText('/tasks?scope=team&stage=manager-eval&cycleId=fictional-cycle');
  });
  test(`DingTalk ${width}px: 403 mounts neither employee nor manager form`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await setup(page, 'manager', 'entry', { deniedRead: true });
    await expect(page.getByTestId('period-review-entry-error')).toContainText('无权读取该月评');
    await expect(page.getByTestId('monthly-review-workspace')).toHaveCount(0);
    await expect(page.getByTestId('manager-period-review-workspace')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '重试读取本期月评', exact: true })).toHaveCount(0);
  });
}
