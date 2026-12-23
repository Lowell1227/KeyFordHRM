import { expect, test, type Page } from '@playwright/test';

const subjectId = '11111111-1111-4111-8111-111111111111', month = '2037-10';
const worker = { id: 'private-worker-id', employeeNo: 'TEST', name: '虚构考勤核对员工甲' };
const day = { employeeId: worker.id, workDate: month + '-02', kind: 'review' };
const conflict = { ...day, code: 'REST_OVERTIME_REVIEW', message: '同日有休息和打卡计划，时刻相差数秒。请核对工作日历、加班时段和补偿方式。' };
const issues = [
  // 同步结果可能先返回下班，表格仍应按上班、下班排列。
  { ...conflict, plan: { checkType: 'OffDuty', schedule: '次日 04:00:25', punch: '次日 04:00:00', daily: '次日 04:00:25', original: '次日 04:00:25' } },
  { ...conflict, plan: { checkType: 'OnDuty', schedule: '19:30:15', punch: '19:30:00', daily: '19:30:15', original: '19:30:15' } },
  { ...day, code: 'CALENDAR_OR_RESTS_UNPROVEN', message: '日历或休息时段待核' },
  { ...day, workDate: month + '-03', code: 'FLEX_LEAVE_ADJUSTED', message: '钉钉标记请假后弹性顺延，请核对下班时间和请假时段。',
    plan: { checkType: 'OffDuty', schedule: '18:08:00', daily: '18:00:00', punch: '18:08:00', original: '18:00:00' } },
  { ...day, workDate: month + '-04', code: 'MAKEUP_LINK_UNPROVEN', message: '有同一时刻的已批补卡单，但打卡记录缺少审批编号。请核对补卡原单。',
    plan: { checkType: 'OffDuty', daily: '18:00:00', punch: '18:03:00' } },
  { ...day, workDate: month + '-05', code: 'FLEX_LEAVE_COVERED', message: '已批假期覆盖原班次和弹性计划，请核对当天请假时长。',
    plan: { checkType: 'OnDuty', schedule: '09:08:00', daily: '09:00:00', punch: '09:00:00', original: '09:00:00' } },
  { ...day, workDate: month + '-06', code: 'FLEX_PLAN_REVIEW', message: '弹性班的计划时间不一致，请核对应出勤时段。',
    plan: { checkType: 'OnDuty', schedule: '09:08:00', daily: '09:00:00', original: '09:00:00' } },
  { employeeId: 'private-worker-unknown', workDate: month + '-07', code: 'SCHEDULE_PLAN_CONFLICT', message: '应打卡时间来源冲突' },
];

async function openSync(page: Page) {
  const access = { enabled: true, subjects: [{ id: subjectId, name: '虚构企业', capabilities: ['attendance_edit'] }] };
  const snapshot = { id: 'fictional', version: 2, month, status: 'draft',
    payload: { days: [{ employeeId: worker.id, workDate: day.workDate, units: '1', issues: [], records: [
      { sourceId: 'private-source-id', employeeId: worker.id, type: 'normal', approvalReference: '虚构单据-01',
        startsAt: '2037-10-02T19:30:00+08:00', endsAt: '2037-10-03T04:00:00+08:00' },
    ] }], issues: [] } };
  const writes: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('token', 'fictional-attendance-sync');
    localStorage.setItem('expiresAt', String(Date.now() + 600000));
  });
  // Only the browser fixture renders the formal sync panel. All API responses are local mocks.
  await page.route('**/src/utils/preview-mode.ts*', route => route.fulfill({
    contentType: 'application/javascript', body: 'export const isLocalPreview = false;',
  }));
  await page.route('**/api/v1/**', route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace('/api/v1', '');
    let data: unknown = [];
    if (request.method() !== 'GET') {
      writes.push(path);
      if (path !== '/payroll/attendance/fictional/review' || request.method() !== 'POST') return route.abort();
      expect(request.postDataJSON()).toEqual({ employeeId: worker.id, workDate: day.workDate, note: '已核对班次' });
      if (writes.length === 1) return route.fulfill({ status: 503, json: { message: '核对说明保存失败' } });
      data = snapshot;
    }
    if (path === '/auth/me') data = { id: 'editor', name: '虚构经办', status: 'active', sysRole: 'employee',
      hrCapabilities: [], businessCapabilities: {}, payrollAccess: access };
    if (path === '/payroll/access') data = access;
    if (path === '/payroll/employees') data = [worker];
    if (path === '/payroll/attendance') data = [snapshot];
    if (path === '/payroll/attendance/window') data = { phase: 'before_reminders' };
    if (path === '/payroll/attendance/fictional/absence') data = { actors: [], review: [], candidates: [], confirmed: [] };
    if (path === '/payroll/attendance/dingtalk/jobs') {
      expect(url.searchParams.get('subjectId')).toBe(subjectId);
      expect(url.searchParams.get('month')).toBe(month);
      data = [{ id: 'private-job-id', status: 'blocked', canRetry: true, subjectId, month, totalCells: 7, completedCells: 1,
        updatedAt: '2037-10-08T00:00:00Z', issues }];
    }
    return route.fulfill({ json: { code: 0, data } });
  });
  await page.goto('/payroll/attendance?view=summary&subjectId=' + subjectId + '&month=' + month);
  await page.getByRole('button', { name: '同步记录' }).click();
  return writes;
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
  test('考勤同步 ' + viewport.width + 'px，同人日计划对照、旧问题与核对说明重试', async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const writes = await openSync(page);
    const panel = page.getByRole('dialog', { name: '钉钉考勤同步' });
    await expect(panel).toContainText('待核对 6 人日');
    await expect(panel.getByRole('button', { name: '更正后重新同步' })).toBeVisible();
    await expect(panel.getByRole('button', { name: '补取未完成人日' })).toHaveCount(0);
    const days = panel.getByRole('listitem');
    await expect(days).toHaveCount(6);
    const first = days.filter({ hasText: day.workDate });
    await expect(first.getByText(conflict.message)).toHaveCount(1);
    await expect(first.getByText('日历或休息时段待核')).toBeVisible();
    await expect(first.getByText('19:30:00').first()).toBeHidden();
    await first.getByText('对照计划时刻').click();
    await expect(first).toContainText('北京时间');
    await expect(first).toContainText('不能据此判定迟到或早退');
    const table = first.getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveText(['来源', '上班', '下班']);
    await expect(table.getByRole('row', { name: /排班计划/ }).getByRole('cell')).toHaveText(['19:30:15', '次日 04:00:25']);
    await expect(table.getByRole('row', { name: /打卡基准/ }).getByRole('cell')).toHaveText(['19:30:00', '次日 04:00:00']);
    await expect(table.getByRole('row', { name: /日明细/ }).getByRole('cell')).toHaveText(['19:30:15', '次日 04:00:25']);
    await expect(table.getByRole('row', { name: /原班次/ }).getByRole('cell')).toHaveText(['19:30:15', '次日 04:00:25']);
    await expect(table.locator('.plan-difference')).toHaveText(['19:30:00', '次日 04:00:00']);
    await expect(panel).not.toContainText(/private-|已补卡|SCHEDULE_PLAN_CONFLICT/);
    await expect(panel.getByText(/打卡记录缺少审批编号/)).toBeVisible();
    await expect(panel.getByText(/请假后弹性顺延/)).toBeVisible();
    await expect(panel.getByText(/核对当天请假时长/)).toBeVisible();
    const legacy = days.filter({ hasText: '应打卡时间来源冲突' });
    await expect(legacy).toContainText('员工姓名待核对');
    await expect(legacy.getByText('对照计划时刻')).toHaveCount(0);
    await expect(panel.getByText('对照计划时刻')).toHaveCount(5);
    expect(await panel.locator('.el-drawer__body').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await panel.screenshot({ path: testInfo.outputPath('sync-plan.png') });
    const flex = days.filter({ hasText: '弹性班的计划时间' });
    await flex.getByText('对照计划时刻').click();
    await expect(flex.getByText('09:08:00')).toBeVisible();
    await expect(flex.getByRole('row', { name: /打卡基准/ }).getByRole('cell')).toHaveText('—');
    expect(writes).toEqual([]);

    await first.getByRole('button', { name: '核对当日依据' }).click();
    const detail = page.getByRole('dialog', { name: worker.name + ' · ' + day.workDate });
    const note = detail.getByRole('textbox', { name: '核对说明' });
    const save = detail.getByRole('button', { name: '保存核对说明' });
    await note.fill('已核对班次');
    await save.click();
    await expect(detail.getByText('核对说明保存失败')).toBeVisible();
    await expect(note).toHaveValue('已核对班次');
    await save.click();
    await expect(detail.getByText('核对记录已保存')).toBeVisible();
    await expect(note).toHaveValue('');
    await expect(detail.getByText('核对说明保存失败')).toHaveCount(0);
    expect(writes).toEqual(Array(2).fill('/payroll/attendance/fictional/review'));
    await detail.getByText('原始依据').click();
    await expect(detail.getByText(/虚构单据-01/)).toBeVisible();
    await expect(detail).not.toContainText('private-');
  });
}
