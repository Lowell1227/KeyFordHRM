import { expect, test } from '@playwright/test';

const subjectId = '11111111-1111-4111-8111-111111111111', month = '2037-01';
const employee = { id: 'worker', employeeNo: 'HRM-TEST', name: '虚构员工甲' };
const workDate = month + '-02';
const figures = { units: '0.5', normal: '3.5', leave: null, overtime: '2', outing: null, trip: null,
  late: null, early: null, makeup: null, absence: null, missing: 1 };
const daily = { ...figures, workDate, shift: '跨夜班 21:00–次日05:00', required: true, received: true,
  reasons: ['存在缺卡记录'] };
const report = { subjectId, month, version: 2, sealed: false, hash: 'e'.repeat(64), warnings: [],
  comparison: { pendingDays: 1, addedDays: 0, removedDays: 0 }, exportBlockedReason: null,
  rows: [{ ...figures, employeeId: employee.id, name: employee.name, employeeNo: employee.employeeNo,
    pending: 1, scheduled: 1, days: [daily] }] };

for (const width of [1440, 1024, 390]) {
  test('考勤月报 ' + width + 'px，读取重试、缺卡钻取、空名单和独立导出授权', async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const access = { enabled: true, subjects: [{ id: subjectId, name: '虚构企业', capabilities: ['attendance_edit'] }] };
    let fails = true, empty = false;
    const writes: string[] = [];
    await page.addInitScript(() => {
      localStorage.setItem('token', 'fictional-attendance-report');
      localStorage.setItem('expiresAt', String(Date.now() + 600000));
    });
    await page.route('**/api/v1/**', route => {
      const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '');
      if (route.request().method() !== 'GET') { writes.push(path); return route.abort(); }
      let data: unknown = [];
      if (path === '/auth/me') data = { id: 'editor', sysRole: 'employee', loginMode: 'formal', status: 'active',
        name: '虚构经办', hrCapabilities: [], businessCapabilities: {}, payrollAccess: access };
      if (path === '/payroll/access') data = access;
      if (path === '/payroll/employees' && !empty) data = [employee];
      if (path === '/payroll/attendance' && !empty) data = [{ id: 'fixture', month, version: 2, status: 'draft',
        payload: { days: [{ employeeId: employee.id, workDate, units: '0.5', records: [], issues: [] }], issues: [] } }];
      if (path === '/payroll/attendance/report') {
        expect(url.searchParams.get('subjectId')).toBe(subjectId);
        expect(url.searchParams.get('month')).toBe(month);
        expect(url.searchParams.get('version')).toBe('2');
        if (fails) return route.fulfill({ status: 503, json: { message: '月报读取失败' } });
        data = report;
      }
      return route.fulfill({ json: { code: 0, data } });
    });
    await page.goto('/payroll/attendance?view=summary&subjectId=' + subjectId + '&month=' + month);
    await page.getByRole('tab', { name: '员工月报' }).click();
    await expect(page.getByText('月报读取失败')).toBeVisible();
    fails = false;
    await page.getByRole('button', { name: '重新读取月报' }).click();
    const panel = page.getByTestId('attendance-report');
    await expect(panel).toContainText('3.5');
    await expect(panel).toContainText('0.5');
    await expect(panel.getByRole('button', { name: '导出考勤月报' })).toHaveCount(0);
    await panel.getByRole('button', { name: '逐日核对' }).click();
    await expect(panel).toContainText('跨夜班 21:00–次日05:00');
    await expect(panel).toContainText('存在缺卡记录');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await panel.getByRole('button', { name: '返回月报' }).click();
    await expect(panel).toContainText('HRM-TEST');
    empty = true;
    await page.reload();
    await expect(page.getByText('本月暂无可同步考勤的人员')).toBeVisible();
    const link = page.getByRole('link', { name: '查看本月发薪名单' });
    await expect(link).toHaveAttribute('href', /payroll\/monthly.*panel=roster/);
    await expect(page.getByText('维护工资规则')).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  for (const beyondList of [false, true]) test('考勤月报 ' + width + 'px，' + (beyondList ? '超过 50 版时按版号查询' : '旧版保留') +
    '、缺快照重试、加密表导出版本及范围变化', async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const access = { enabled: true, subjects: [{ id: subjectId, name: '虚构企业', capabilities: ['attendance_edit', 'payroll_export'] }] };
    const versions = beyondList ? Array.from({ length: 50 }, (_, index) => 51 - index) : [2, 1];
    const snapshots = versions.map(version => ({ id: 'fixture-' + version, month, version, status: version === 1 ? 'sealed' : 'draft',
      payload: { days: [{ employeeId: employee.id, workDate, units: version === 1 ? '1' : '0.5', records: [], issues: [] }], issues: [] } }));
    const selected = { ...report, version: 1, sealed: true, hash: 'a'.repeat(64),
      rows: report.rows.map(row => ({ ...row, units: '1', normal: '7.5', days: [{ ...daily, units: '1', normal: '7.5' }] })) };
    let missing = true, changed = false;
    const downloads: number[] = [], requested: string[] = [];
    await page.addInitScript(() => {
      localStorage.setItem('token', 'fictional-attendance-report');
      localStorage.setItem('expiresAt', String(Date.now() + 600000));
    });
    await page.route('**/api/v1/**', route => {
      const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '');
      if (path === '/payroll/attendance/report/export') {
        const { expectedVersion, hash } = route.request().postDataJSON();
        expect(hash).toBe(selected.hash);
        downloads.push(expectedVersion);
        return route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'fixture' });
      }
      if (route.request().method() !== 'GET') return route.abort();
      let data: unknown = [];
      if (path === '/auth/me') data = { id: 'editor', sysRole: 'employee', loginMode: 'formal', status: 'active',
        name: '虚构经办', hrCapabilities: [], businessCapabilities: {}, payrollAccess: access };
      if (path === '/payroll/access') data = access;
      if (path === '/payroll/employees') data = [employee];
      if (path === '/payroll/attendance') data = snapshots;
      if (path === '/payroll/attendance/report') {
        requested.push(url.searchParams.get('version') ?? '');
        if (beyondList && url.searchParams.get('version') === '2') return route.fulfill({ json: { code: 0, data: report } });
        expect(url.searchParams.get('version')).toBe('1');
        if (missing) return route.fulfill({ status: 409, json: { message: '缺少第 1 版考勤快照，无法还原' } });
        data = changed ? { ...selected, comparison: { ...selected.comparison, removedDays: 1 },
          exportBlockedReason: '当前名单与原封账范围不一致，已暂停导出' } : selected;
      }
      return route.fulfill({ json: { code: 0, data } });
    });
    await page.goto('/payroll/attendance?view=summary&subjectId=' + subjectId + '&month=' + month);
    await page.locator('.attendance-filters').getByText('第 ' + versions[0] + ' 版 · 待核对', { exact: true }).click();
    if (beyondList) {
      await expect(page.getByRole('option')).toHaveCount(50);
      await expect(page.getByRole('option', { name: '第 1 版 · 已封账' })).toHaveCount(0);
    }
    await page.getByRole('option', { name: beyondList ? '第 2 版 · 待核对' : '第 1 版 · 已封账', exact: true }).click();
    const versionField = page.getByRole('textbox', { name: '历史考勤版号' });
    await expect(versionField).toHaveCount(0);
    await page.getByRole('tab', { name: '员工月报' }).click();
    const panel = page.getByTestId('attendance-report');
    if (beyondList) {
      await expect(panel).toContainText('考勤第 2 版 · 未封账');
      await versionField.fill('0');
      await page.getByRole('button', { name: '按版号查月报' }).click();
      await expect(page.getByText('请输入 1 至 51 之间的整数版号')).toBeVisible();
      expect(requested).toEqual(['2']);
      await versionField.fill('1');
      await versionField.press('Enter');
    }
    await expect(panel).toContainText('缺少第 1 版考勤快照，无法还原');
    if (beyondList) await expect(versionField).toHaveValue('1');
    await expect(panel.getByRole('button', { name: '导出考勤月报' })).toHaveCount(0);
    missing = false;
    await panel.getByRole('button', { name: '重新读取月报' }).click();
    await expect(panel).toContainText('原封账依据');
    await expect(panel).toContainText('考勤第 1 版 · 已封账');
    await expect(panel).toContainText('1 人日待核');
    await expect(panel).toContainText('7.5');
    await expect(panel).toContainText('无法还原原封账表');
    await expect(panel.getByRole('link', { name: /原工资批次/ })).toHaveCount(0);
    if (beyondList) {
      await panel.getByRole('button', { name: '逐日核对' }).click();
      await expect(panel).toContainText('跨夜班');
      await expect(panel.getByRole('button', { name: '日明细' })).toHaveCount(0);
      await panel.getByRole('button', { name: '返回月报' }).click();
      await page.getByRole('tab', { name: '月度汇总' }).click();
      await expect(page.locator('.attendance-filters')).toContainText('第 2 版 · 待核对');
      await page.getByRole('tab', { name: '员工月报' }).click();
      await expect(panel).toContainText('考勤第 1 版 · 已封账');
    }
    await panel.getByRole('button', { name: '导出考勤月报' }).click();
    const dialog = page.getByRole('dialog', { name: '导出考勤月报' });
    await expect(dialog).toContainText('考勤第 1 版');
    await dialog.getByRole('button', { name: '下载加密表格' }).click();
    await expect(dialog).toContainText('请设置 4 至 64 位的独立文件密码');
    await dialog.locator('input').fill(await page.evaluate(() => crypto.randomUUID()));
    const file = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '下载加密表格' }).click();
    expect((await file).suggestedFilename()).toBe(month + '-考勤月报-第1版-已封账.xlsx');
    expect(downloads).toEqual([1]);
    changed = true;
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await expect(panel).toContainText('已暂停导出');
    await expect(panel.getByRole('button', { name: '导出考勤月报' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    if (beyondList) {
      await expect(versionField).toHaveValue('1');
      await page.getByRole('button', { name: '返回原选择' }).click();
      await expect(panel).toContainText('考勤第 2 版 · 未封账');
      expect(requested).toEqual(['2', '1', '1', '1', '1', '2']);
    }
  });
}
