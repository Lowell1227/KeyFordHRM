import { expect, test, type Page } from '@playwright/test';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const month = '2037-01';
const subjects = [
  { id: first, name: '虚构一公司', capabilities: ['attendance_edit'] },
  { id: second, name: '虚构二公司', capabilities: ['attendance_seal'] },
  { id: other, name: '仅有工资权限', capabilities: ['payroll_edit'] },
];

async function setup(page: Page) {
  const state = { fail: true, calls: [] as string[], writes: [] as string[], revoke: false, jobs: [] as string[], missing: false, gap: false };
  const access = { enabled: true, subjects };
  await page.addInitScript(() => {
    localStorage.setItem('token', 'fictional-attendance-test');
    localStorage.setItem('expiresAt', String(Date.now() + 600000));
  });
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '');
    if (route.request().method() !== 'GET') { state.writes.push(path); return route.abort(); }
    let data: unknown = [];
    if (path === '/auth/me') data = { id: 'fictional-editor', name: '虚构经办', sysRole: 'employee', status: 'active',
      hrCapabilities: [], businessCapabilities: {}, payrollAccess: access };
    if (path === '/notifications/unread-count') data = { count: 0 };
    if (path === '/payroll/access') data = state.revoke ? { enabled: true, subjects: subjects.slice(1) } : access;
    if (path === '/payroll/attendance/dingtalk/jobs') state.jobs.push(url.searchParams.get('subjectId')!);
    if (path === '/payroll/attendance/comparison') {
      const subjectId = url.searchParams.get('subjectId')!;
      state.calls.push(subjectId);
      if (state.fail && subjectId === second) return route.fulfill({ status: 503, json: { message: '虚构读取失败' } });
      const missing = state.missing && subjectId === second;
      const gaps = missing ? Array.from({ length: 245 }, (_, i) => ({
        employee: '缺排班员工' + (i + 1), date: '2037-01-02', shift: '未排班', attendance: '未读取日考勤',
        interval: '', missingShift: true, result: '缺少排班，请补齐月度排班',
      })) : [];
      const entries = ['overtime', 'trip', 'leave', 'makeup', 'timeOff', 'outing'].map(key => {
        if (key === 'outing' && state.gap) {
          const reason = '未核实完整班次，10:00–15:00 缺少记录，请核对打卡或休息安排';
          return { key, status: 'review', value: 1, people: 1, reason, differenceCount: 0, details: [
            { employee: '虚构员工甲', date: '2037-01-02', shift: '早班 09:00–18:00', interval: '09:00–10:00',
              attendance: '正常考勤 15:00–18:00', result: '原单匹配，' + reason },
          ] };
        }
        const status = key === 'timeOff' ? 'ledger' : missing ? 'source' : key === 'outing' ? 'matched'
          : key === 'trip' ? 'unlinked' : key === 'overtime' ? 'difference' : 'review';
        const empty = ['ledger', 'source', 'unlinked'].includes(status);
        const reason = { ledger: '调休使用台账尚未接入', source: '来源待核，暂不能判断是否有单',
          unlinked: '日考勤未见关联单', matched: '', difference: '加班与排班重叠，请核对换班', review: '请核对排班与原单' }[status];
        return { key, status, value: empty ? null : 1, people: empty ? 0 : 1, reason, differenceCount: status === 'difference' ? 1 : 0,
          details: empty ? [] : [{ employee: '虚构员工甲', date: '2037-01-02', shift: '早班 09:00–18:00',
            interval: '09:00–10:00', attendance: status === 'matched' ? '正常考勤 10:00–18:00' : '缺卡',
            result: reason || '原单匹配，班次时段已覆盖' }] };
      });
      data = { subjectId, month, entries, source: '考勤第 2 版', sourceReady: !missing, gaps,
        problems: missing ? ['尚未读取考勤', '审批原单读取未核实', '缺少排班，请补齐月度排班'] : [] };
    }
    await route.fulfill({ json: { code: 0, data } });
  });
  return state;
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
  test.describe(`考勤核对 ${viewport.width}px`, () => {
    test.use({ viewport });
    test('六项按公司汇总，读取失败后重试，详情与月度汇总保留公司范围', async ({ page }) => {
      const state = await setup(page);
      await page.goto(`/payroll/attendance?month=${month}&subjectIds=${first},${second}`);
      await expect(page.getByText('审批核对结果', { exact: true })).toBeVisible();
      await expect(page.getByText(/虚构二公司.*读取失败/).first()).toBeVisible();
      await expect(page.getByRole('button', { name: '相符 0 类', exact: true })).toBeVisible();
      state.fail = false;
      await page.getByRole('button', { name: '重试', exact: true }).click();
      await expect(page.getByRole('button', { name: '相符 1 类', exact: true })).toBeVisible();
      await expect(page.getByText(/虚构二公司.*读取失败/)).toHaveCount(0);
      const list = page.locator(viewport.width < 768 ? '.mobile-result-list' : '.desktop-result-table');
      for (const label of ['加班', '出差', '请假', '补卡', '调休', '外出'])
        await expect(list.getByText(label, { exact: true })).toBeVisible();
      await expect(list.getByText('2 小时', { exact: true }).first()).toBeVisible();
      await expect(list.getByText('未见关联单', { exact: true })).toBeVisible();
      await expect(list.getByText('调休使用台账尚未接入')).toBeVisible();
      await expect(list.getByRole('button', { name: '核对使用' })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(list.getByText('相符', { exact: true })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('comparison.png'), animations: 'disabled' });
      await page.getByRole('button', { name: '有差异 1 类', exact: true }).click();
      await expect(list.getByText('外出', { exact: true })).toHaveCount(0);
      await list.getByRole('button', { name: '核对去向' }).click();
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByText('虚构员工甲', { exact: false }).first()).toBeVisible();
      await expect(drawer.getByText('2037-01-02', { exact: false }).first()).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('details.png'), animations: 'disabled' });
      expect(await drawer.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await drawer.getByRole('button', { name: '返回列表' }).click();
      await expect(list.getByText('外出', { exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: '相符 1 类', exact: true }).click();
      await expect(list.getByText('外出', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '月度汇总', exact: true }).click();
      await page.getByRole('button', { name: '虚构一公司', exact: true }).click();
      await expect(page.getByRole('tab', { name: '异常核对' })).toBeVisible();
      await page.getByRole('button', { name: '审批核对结果', exact: true }).click();
      await expect(page.getByRole('button', { name: '有差异 1 类', exact: true })).toBeVisible();
      expect(new URL(page.url()).searchParams.get('subjectIds')).toBe([first, second].join(','));
      expect(state.calls).not.toContain(other);
      expect(state.writes).toEqual([]);
    });
    test('缺排班集中查看，类别只含本类单据，来源未核不能显示无单或相符', async ({ page }) => {
      const state = await setup(page);
      const list = page.locator(viewport.width < 768 ? '.mobile-result-list' : '.desktop-result-table');
      state.fail = false;
      state.missing = true;
      await page.goto(`/payroll/attendance?month=${month}&subjectId=${second}`);
      await expect(page.getByRole('button', { name: '有差异 0 类' })).toBeVisible();
      await expect(page.getByRole('button', { name: '相符 0 类' })).toBeVisible();
      await expect(page.getByText(/缺排班 245 人日/)).toBeVisible();
      await expect(list.getByText('来源待核', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('本月无单')).toHaveCount(0);
      await page.getByRole('button', { name: '查看共性问题' }).click();
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByText('缺排班员工1', { exact: true })).toBeVisible();
      await expect(drawer.getByText('13', { exact: true })).toBeVisible();
      await drawer.getByPlaceholder('姓名或工号').fill('员工245');
      await expect(drawer.getByText('缺排班员工245', { exact: true })).toBeVisible();
      await expect(drawer.getByRole('button', { name: '查看月度排班' })).toBeVisible();
      await expect(drawer.getByRole('button', { name: '查看月度汇总' })).toBeVisible();
      expect(await drawer.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await drawer.getByRole('button', { name: '返回列表' }).click();
      await page.goto(`/payroll/attendance?month=${month}&subjectIds=${first},${second}`);
      await expect(page.getByRole('button', { name: '相符 0 类' })).toBeVisible();
      await list.getByRole('button', { name: '核对去向' }).click();
      await expect(drawer.getByText('虚构员工甲', { exact: true })).toBeVisible();
      await expect(drawer.getByText(/缺排班员工|缺少排班/)).toHaveCount(0);
      await expect(drawer.locator('.el-pagination')).toHaveCount(0);
      await drawer.getByRole('button', { name: '返回列表' }).click();
      await list.getByRole('button', { name: '核对变更' }).click();
      await expect(drawer.getByText(/缺排班员工|缺少排班/)).toHaveCount(0);
      expect(state.writes).toEqual([]);
    });
    test('外出原单匹配但班中缺记录时只提示核对，刷新后重新判断时段覆盖', async ({ page }) => {
      const state = await setup(page);
      state.gap = true;
      await page.goto(`/payroll/attendance?month=${month}&subjectId=${first}`);
      const list = page.locator(viewport.width < 768 ? '.mobile-result-list' : '.desktop-result-table');
      await expect(page.getByRole('button', { name: '相符 0 类' })).toBeVisible();
      await expect(list.getByText(/10:00–15:00 缺少记录/)).toBeVisible();
      await list.getByRole('button', { name: '核对时段' }).click();
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByText(/原单匹配.*10:00–15:00 缺少记录/)).toBeVisible();
      await expect(drawer.getByText(/正常考勤 15:00–18:00/)).toBeVisible();
      await expect(drawer.getByText(/扣薪|缺勤|旷工/)).toHaveCount(0);
      await drawer.getByRole('button', { name: '返回列表' }).click();
      state.gap = false;
      await page.getByRole('button', { name: '刷新', exact: true }).click();
      await expect(page.getByRole('button', { name: '相符 1 类' })).toBeVisible();
      await expect(list.getByText(/10:00–15:00 缺少记录/)).toHaveCount(0);
      expect(state.writes).toEqual([]);
    });
  });
}

test('无考勤权限的公司不读取，清空选择不扩大到全选', async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/payroll/attendance?month=${month}&subjectIds=${other}`);
  await expect(page.getByText(/无考勤权限/).first()).toBeVisible();
  await page.goto(`/payroll/attendance?month=${month}&subjectIds=`);
  await expect(page.getByText('请选择发薪公司', { exact: true }).first()).toBeVisible();
  expect(state.calls).toEqual([]);
});

test('汇总深链和浏览器返回保留封账公司，不尝试读经办人的同步任务', async ({ page }) => {
  const state = await setup(page);
  state.fail = false;
  await page.goto(`/payroll/attendance?month=${month}&subjectId=${second}&view=summary`);
  await expect(page.getByRole('tab', { name: '封账记录' })).toBeVisible();
  await page.getByRole('button', { name: '审批核对结果', exact: true }).click();
  await expect(page.getByRole('button', { name: '有差异 1 类', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('tab', { name: '月度汇总' })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('subjectId')).toBe(second);
  await page.goForward();
  await expect(page.getByRole('button', { name: '有差异 1 类', exact: true })).toBeVisible();
  expect(state.calls).toEqual([second, second]);
  expect(state.jobs).toEqual([]);
});

test('重试前撤销一家公司的考勤权限，移除旧数据并仅重试有权公司', async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/payroll/attendance?month=${month}&subjectIds=${first},${second}`);
  await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
  state.fail = false;
  state.revoke = true;
  state.calls.length = 0;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByRole('button', { name: '有差异 1 类', exact: true })).toBeVisible();
  await expect(page.getByText(/部分所选公司无考勤权限/)).toBeVisible();
  expect(state.calls).toEqual([second]);
  await page.locator('.desktop-result-table').getByRole('button', { name: '核对去向' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toContainText('虚构二公司');
  await expect(drawer).not.toContainText('虚构一公司');
  await drawer.getByRole('button', { name: '查看月度排班' }).click();
  await expect(page).toHaveURL(/\/payroll\/schedules\?/);
  expect(new URL(page.url()).searchParams.get('subjectId')).toBe(second);
  expect(new URL(page.url()).searchParams.get('month')).toBe(month);
});

test('经办人从核对进入月度汇总，失败后保留核对说明，重试在当前抽屉显示保存记录', async ({ page }) => {
  const state = await setup(page);
  const employee = { id: 'fictional-person', employeeNo: 'TEST01', name: '虚构员工甲' };
  const day = { employeeId: employee.id, workDate: '2037-01-02', units: '1', required: true, records: [], issues: [] };
  const review: object[] = [];
  const row = { id: 'fixture', month, status: 'review', version: 1, review, payload: { days: [day], issues: [] } };
  const respond = (data: unknown) => ({ json: { code: 0, data } });
  let attempts = 0;
  await page.route('**/api/v1/payroll/employees?*', route => route.fulfill(respond([employee])));
  await page.route('**/api/v1/payroll/attendance?*', route => route.fulfill(respond([row])));
  await page.route('**/api/v1/payroll/attendance/fixture/absence', route => route.fulfill(respond({
    candidates: [], confirmed: [], review, actors: [{ id: 'fictional-editor', name: '虚构经办' }],
  })));
  await page.route('**/api/v1/payroll/attendance/fixture/review', route => {
    if (++attempts === 1) return route.fulfill({ status: 409, json: { message: '虚构核对失败' } });
    review.push({ ...route.request().postDataJSON(), actorId: 'fictional-editor', at: '2037-01-05T09:00:00+08:00' });
    return route.fulfill(respond(row));
  });
  await page.goto(`/payroll/attendance?month=${month}&subjectId=${first}`);
  await page.getByRole('button', { name: '月度汇总', exact: true }).click();
  await page.locator('.desktop-result-table').getByRole('button', { name: '日明细' }).click();
  const drawer = page.getByRole('dialog');
  const input = drawer.getByRole('textbox', { name: '核对说明' });
  const save = drawer.getByRole('button', { name: '保存核对说明' });
  await save.click();
  await expect(drawer.getByText('请填写核对结论与依据')).toBeVisible();
  await input.fill('虚构班次已核对');
  await save.click();
  await expect(drawer.getByText('虚构核对失败')).toBeVisible();
  await expect(input).toHaveValue('虚构班次已核对');
  await save.click();
  await expect(drawer.getByText('核对记录已保存')).toBeVisible();
  await expect(drawer.getByText('虚构班次已核对', { exact: true })).toBeVisible();
  await expect(drawer.getByText('虚构核对失败')).toHaveCount(0);
  expect(attempts).toBe(2);
  expect(review).toHaveLength(1);
  expect(state.writes).toEqual([]);
});
