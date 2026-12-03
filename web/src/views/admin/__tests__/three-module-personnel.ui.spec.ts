import { expect, test, type Page } from '@playwright/test';

const employeeId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const person = { id: employeeId, name: '虚构人员长姓名', employeeNo: 'FIXTURE-B', status: 'active',
  sysRole: 'employee', systemPermission: 'standard_user', deptId: 'fixture-dept', deptName: '虚构部门',
  position: '虚构岗位', directReportCount: 0, dingtalkBindingState: 'unbound' };
const employment = { id: 'fixture-employment', employeeNo: person.employeeNo, employeeStatus: 'active',
  companyText: '虚构公司名称用于长文本显示检查', contractSubjectId: 'fixture-company', deptId: 'fixture-dept',
  dept: { id: 'fixture-dept', name: '虚构部门' }, positionId: 'fixture-position', position: person.position,
  changeType: 'promotion', effectiveFrom: '2037-01-01', effectiveTo: null, sourceRequestId: requestId,
  employmentType: 'full_time', jobFamily: '虚构职系' };
const review = { id: requestId, userId: employeeId, employeeName: person.name, employeeNo: person.employeeNo,
  requestVersion: 1, sourceType: 'manual_employment_change', recordStatus: 'submitted',
  profileReviewStatus: 'pending', performanceReviewStatus: 'not_required',
  baseValue: { employee: { ...employment, changeType: 'transfer' } },
  proposedValue: { employee: { ...employment, changeType: 'promotion' } },
  validationErrors: [], validationWarnings: [], createdBy: { name: '虚构经办' },
  createdAt: '2037-01-01T00:00:00Z', updatedAt: '2037-01-01T00:00:00Z', events: [] };

async function fixture(page: Page, reviewerOnly = false) {
  const writes: string[] = [];
  let release: (() => void) | undefined;
  let delayed = false;
  await page.addInitScript(() => {
    localStorage.setItem('token', 'fictional-personnel-ux');
    localStorage.setItem('expiresAt', String(Date.now() + 600000));
  });
  await page.route('**/api/v1/**', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.replace('/api/v1', '');
    let data: unknown = { items: [], total: 0 };
    if (req.method() !== 'GET') writes.push(path);
    if (path === '/auth/me') data = { id: 'fixture-operator', name: '虚构操作员', sysRole: 'hr_user',
      systemPermission: 'hr_user', hrCapabilities: reviewerOnly ? ['employee_archive_review'] : ['employee_archive_edit', 'employee_archive_review'],
      businessCapabilities: {}, businessIdentities: [] };
    if (path === '/payroll/access') data = { enabled: false, subjects: [] };
    if (path === '/departments') data = [{ id: 'fixture-dept', name: '虚构部门', children: [] }];
    if (path === '/positions') data = [{ id: 'fixture-position', name: person.position, jobFamily: '虚构职系', isActive: true }];
    if (path === '/contract-subjects') data = [{ id: 'fixture-company', name: employment.companyText, isActive: true }];
    if (path.includes('personnel-references')) data = [];
    if (path === '/users') data = { items: [person], total: 1, page: 1, pageSize: 20 };
    if (path === `/users/${employeeId}`) data = person;
    if (path === '/employee-archives/reviews/list') data = { items: [review], total: 1, page: 1, pageSize: 10 };
    if (path === `/employee-archives/applications/${requestId}`) data = review;
    if (path === `/employee-archives/${employeeId}`) data = { ...person, dept: employment.dept,
      currentEmployment: employment, employmentHistory: [employment], employeeContracts: [],
      employeeProfile: { school: '虚构学校' }, changeHistory: [], archiveEvents: [], employmentWarnings: [], employeeNumberAssignments: [] };
    if (path === `/employee-archives/${employeeId}/employments` && req.method() === 'POST') {
      if (delayed) await new Promise<void>(resolve => { release = resolve; });
      await route.fulfill({ status: 503, json: { message: '虚构响应中断，结果待核对' } });
      return;
    }
    await route.fulfill({ json: { code: 0, data } });
  });
  return { writes, delay: () => { delayed = true; }, release: () => release?.() };
}

for (const width of [1440, 1024, 390]) {
  test(`B personnel required fields, dirty close and back preserve input at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await fixture(page);
    await page.goto('/entry-exit');
    await page.getByRole('complementary', { name: '系统导航' })
      .getByRole('button', { name: '员工档案', exact: true }).click();
    await expect(page).toHaveURL(/\/users(?:\?|$)/);
    await page.getByRole('button', { name: '办理离职', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: '办理离职', exact: true });
    const date = drawer.locator('.el-form-item').filter({ hasText: '最后工作日' }).locator('input');
    const reason = drawer.locator('textarea');
    await date.fill(''); await date.press('Tab');
    await drawer.getByRole('button', { name: '提交审核', exact: true }).click();
    await expect(drawer.getByText('请选择最后工作日', { exact: true })).toBeVisible();
    await expect(drawer.getByText('请填写离职原因', { exact: true })).toBeVisible();
    await reason.fill('虚构原因，离开取消后必须保留');
    for (const action of ['cancel', 'close', 'escape', 'back']) {
      await test.step(`${action}: one leave confirmation, then fully dismissed before the next action`, async () => {
        const confirm = page.locator('.el-message-box');
        await expect(confirm).toHaveCount(0);
        if (action === 'cancel') await drawer.getByRole('button', { name: '取消', exact: true }).click();
        if (action === 'close') await drawer.locator('.el-drawer__close-btn').click();
        if (action === 'escape') await page.keyboard.press('Escape');
        if (action === 'back') await page.evaluate(() => history.back());
        await expect(confirm).toHaveCount(1);
        await expect(confirm).toBeVisible();
        await confirm.getByRole('button', { name: '继续填写', exact: true }).click();
        // ElMessageBox settles its action before afterLeave removes the old dialog.
        await expect(confirm).toHaveCount(0);
        await expect(drawer).toBeVisible();
        await expect(page).toHaveURL(/\/users(?:\?|$)/);
        await expect(reason).toHaveValue('虚构原因，离开取消后必须保留');
      });
    }
    expect(f.writes).toEqual([]);
  });

  test(`B archive transition, same history rows and readable secondary sections at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await fixture(page);
    await page.goto(`/users?employeeId=${employeeId}`);
    const archive = page.locator('.employee-archive-drawer');
    await expect(archive.getByRole('tab')).toHaveCount(4);
    const education = archive.locator('details').filter({ has: page.getByText('个人与教育', { exact: true }) });
    await expect(education).not.toHaveAttribute('open');
    await education.locator('summary').click();
    await expect(education.getByText('虚构学校', { exact: true })).toBeVisible();
    await archive.getByRole('tab', { name: '任职历史', exact: true }).click();
    await archive.locator('.el-collapse-item__header').filter({ hasText: '工号 FIXTURE-B' }).click();
    const rows = archive.locator(width === 390 ? '.employment-mobile-list' : '.desktop-result-table');
    await expect(rows.getByText('晋升', { exact: true })).toBeVisible();
    await expect(rows.getByRole('button', { name: '查看办理详情', exact: true })).toBeVisible();
    await archive.getByRole('button', { name: '新增任职记录', exact: true }).click();
    await expect(archive).not.toBeVisible();
    const editor = page.locator('.el-drawer').filter({ has: page.getByText('新增任职记录', { exact: true }) });
    await expect(editor).toBeVisible();
    await expect(page.locator('.el-drawer:visible')).toHaveCount(1);
    await editor.getByRole('button', { name: '提交审核', exact: true }).click();
    await expect(editor.getByText('请选择生效日期', { exact: true })).toBeVisible();
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await expect(archive).toBeVisible();
    await expect(archive.getByRole('tab', { name: '任职历史', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(archive).toContainText(person.name);
    expect(f.writes).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });

  test(`B reviewer can reach original process and return without edit permission at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await fixture(page, true);
    await page.goto('/entry-exit?tab=reviews&category=employee');
    await page.getByRole('button', { name: '查看变更明细', exact: true }).click();
    await page.getByRole('button', { name: '查看原申请及办理记录', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`tab=reviews.*requestId=${requestId}`));
    const original = page.getByRole('dialog', { name: '档案修改办理详情', exact: true });
    await expect(page.getByRole('dialog', { name: '员工变更明细', exact: true })).not.toBeVisible();
    await expect(page.locator('.el-drawer:visible')).toHaveCount(1);
    await expect(original).toContainText(person.name);
    await expect(original.locator('.application-detail__changes').getByText('调动 → 晋升', { exact: true })).toBeVisible();
    await expect(original.getByRole('button', { name: '编辑档案', exact: true })).toHaveCount(0);
    await original.getByRole('button', { name: '关闭此对话框', exact: true }).click();
    await expect(page).not.toHaveURL(/requestId=/);
    await expect(page.getByRole('button', { name: '查看变更明细', exact: true })).toBeVisible();
    expect(f.writes).toEqual([]);
  });
}

test('B saving freezes inputs and closing, unknown response never offers a repeat write', async ({ page }) => {
  const f = await fixture(page); f.delay();
  await page.goto('/users');
  await page.getByRole('button', { name: '办理离职', exact: true }).click();
  const drawer = page.locator('.el-drawer:visible');
  await drawer.locator('textarea').fill('虚构离职原因');
  await drawer.getByRole('button', { name: '提交审核', exact: true }).click();
  await expect.poll(() => f.writes.length).toBe(1);
  await expect(drawer.locator('textarea')).toBeDisabled();
  await expect(drawer.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
  await expect(drawer.locator('.el-drawer__close-btn')).toHaveCount(0);
  f.release();
  await expect(drawer.getByRole('alert').filter({ hasText: '提交结果尚未确认' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: '提交审核', exact: true })).toBeDisabled();
  expect(f.writes.length).toBe(1);
});
