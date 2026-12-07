import { expect, test, type Page, type Route } from '@playwright/test';

const rosterModules = [
  { key: 'basic', label: '基本与任职', fields: [
    { key: 'name', label: '姓名', defaultSelected: true },
    { key: 'employeeNo', label: '工号', defaultSelected: true },
    { key: 'companyText', label: '所属公司', defaultSelected: false },
    { key: 'status', label: '任职状态', defaultSelected: true },
    { key: 'departmentLevel1', label: '一级部门', defaultSelected: true },
    { key: 'departmentLevel2', label: '二级部门', defaultSelected: true },
    { key: 'departmentLevel3', label: '三级部门', defaultSelected: true },
    { key: 'position', label: '岗位', defaultSelected: true },
    { key: 'directManagerName', label: '绩效直属上级', defaultSelected: true },
    { key: 'entryDate', label: '入职日期', defaultSelected: false },
    { key: 'leaveDate', label: '离职日期', defaultSelected: false },
    { key: 'companyTenure', label: '本次司龄', defaultSelected: false },
  ] },
  { key: 'personal', label: '个人与教育', fields: [
    { key: 'gender', label: '性别', defaultSelected: false },
    { key: 'birthDate', label: '出生日期', defaultSelected: false },
    { key: 'ethnicity', label: '民族', defaultSelected: false },
    { key: 'education', label: '学历', defaultSelected: false },
    { key: 'school', label: '毕业院校', defaultSelected: false },
    { key: 'major', label: '专业', defaultSelected: false },
    { key: 'graduationDate', label: '毕业日期', defaultSelected: false },
    { key: 'professionalTitle', label: '职称', defaultSelected: false },
  ] },
  { key: 'contacts', label: '身份与联系', fields: [
    { key: 'phone', label: '手机号', defaultSelected: false },
    { key: 'email', label: '邮箱', defaultSelected: false },
    { key: 'address', label: '联系地址', defaultSelected: false },
    { key: 'emergencyContact', label: '紧急联系人', defaultSelected: false },
    { key: 'emergencyPhone', label: '紧急联系电话', defaultSelected: false },
    { key: 'idCardConfigured', label: '身份证号已录入', defaultSelected: false },
  ] },
  { key: 'insurance', label: '社保公积金', fields: [
    { key: 'socialSecurityStatus', label: '社保状态', defaultSelected: false },
    { key: 'providentFundStatus', label: '公积金状态', defaultSelected: false },
  ] },
  { key: 'bank', label: '银行信息', fields: [
    { key: 'bankName', label: '开户银行', defaultSelected: false },
    { key: 'bankAccountConfigured', label: '银行卡号已录入', defaultSelected: false },
  ] },
  { key: 'contracts', label: '当前合同', fields: [
    { key: 'contractName', label: '合同名称', defaultSelected: false },
    { key: 'contractType', label: '合同类型', defaultSelected: false },
    { key: 'signingCompany', label: '签约公司', defaultSelected: false },
    { key: 'signedAt', label: '签订日期', defaultSelected: false },
    { key: 'effectiveFrom', label: '生效日期', defaultSelected: false },
    { key: 'expiresAt', label: '到期日期', defaultSelected: false },
  ] },
  { key: 'contractHistory', label: '合同历史', fields: [
    { key: 'contractHistory', label: '历史合同明细', defaultSelected: false },
  ] },
  { key: 'system', label: '系统信息', fields: [
    { key: 'systemPermission', label: '系统权限', defaultSelected: true },
    { key: 'directReportCount', label: '直属下属', defaultSelected: true },
    { key: 'dingtalkBindingState', label: '钉钉登录', defaultSelected: true },
  ] },
];

const employee = (id = 'a', name = '档案甲') => ({
  id, name, employeeNo: `TEST-${id}`, deptId: 'dept', deptName: '测试部门',
  sysRole: 'employee', status: 'active', employmentType: 'full_time',
  position: '测试岗位', isAssessorOnly: false, canViewAll: false,
  hrCapabilities: [], businessIdentities: [], entryDate: '2024-01-01',
  archivedAt: null, dingtalkBindingState: 'enabled', companyTenure: '2年10个月',
});
const archive = (id: string) => ({
  ...employee(id, id === 'a' ? '档案甲' : '档案乙'), archiveVersion: 'v1',
  dept: { id: 'dept', name: '测试部门', company: 'fuede' },
  currentEmployment: null,
  employmentHistory: [{ id: 'future', companyText: '未来公司不应显示', effectiveFrom: '2099-01-01', employmentType: 'full_time', entryDate: '2099-01-01', employeeStatus: 'active' }],
  employeeProfile: null, changeHistory: [], rosterManager: null, performanceManager: null,
  dingtalkBinding: { userId: 'mock-ding', enabled: true, lastLoginAt: null },
  employeeContracts: [
    { id: 'old', name: '历史劳动合同', contractType: 'contract', signedAt: '2023-01-01', effectiveFrom: '2023-01-01', expiresAt: '2025-12-31', isActive: true, images: [], attachments: [] },
    { id: 'latest', name: '续签劳动合同', contractType: 'renewal', signedAt: '2026-10-01', effectiveFrom: '2026-10-01', expiresAt: '2028-09-30', isActive: true, images: [], attachments: [] },
  ],
});
async function respond(route: Route, data: unknown) {
  await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ code: 0, message: 'success', data }) });
}
async function mockPage(page: Page, intercept?: (route: Route, url: URL) => Promise<boolean>) {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'archive-quality-mock');
    localStorage.setItem('expiresAt', String(Date.now() + 600_000));
  });
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url());
    if (await intercept?.(route, url)) return;
    const path = url.pathname;
    let data: unknown = [];
    if (path.endsWith('/auth/me')) data = { id: 'admin', name: '测试管理员', sysRole: 'system_admin', canViewAll: true };
    else if (path.endsWith('/notifications/unread-count')) data = 0;
    else if (path.endsWith('/departments')) data = [{ id: 'dept', name: '测试部门', company: 'fuede', children: [] }];
    else if (path.endsWith('/users/export-fields')) data = rosterModules;
    else if (path.endsWith('/users')) data = { items: [employee(), employee('b', '档案乙')], total: 2, page: 1, pageSize: 20 };
    else if (/\/employee-archives\/[ab]$/.test(path)) data = archive(path.slice(-1));
    else if (path.endsWith('/list')) data = { items: [], total: 0, page: 1, pageSize: 20 };
    await respond(route, data);
  });
  await page.goto('/users');
  await expect(page.getByRole('button', { name: '查看档案', exact: true }).filter({ visible: true }).first()).toBeVisible();
}

for (const width of [1280, 390]) {
  test(`恢复首次入职后档案区分原登记日期和实际入职，${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const person = { ...employee(), status: 'pending_entry', firstHireArrivalUnconfirmed: true,
      companyTenure: '', entryDate: null };
    await mockPage(page, async (route, url) => {
      if (url.pathname.endsWith('/users')) await respond(route, { items: [person], total: 1, page: 1, pageSize: 20 });
      else if (url.pathname.endsWith('/employee-archives/a')) await respond(route, {
        ...archive('a'), ...person, entryDate: '2024-01-01', employmentHistory: [],
      });
      else return false;
      return true;
    });
    await page.getByRole('button', { name: '查看档案', exact: true }).filter({ visible: true }).first().click();
    const drawer = page.getByRole('dialog', { name: '员工档案', exact: true });
    const arrival = drawer.getByText('实际入职日期', { exact: true }).locator('..');
    await expect(arrival.locator('strong')).toHaveText('未确认到岗');
    await expect(arrival.locator('small')).toContainText('原登记入职日期');
    await expect(arrival.locator('small')).toContainText('2024');
    await expect(drawer.getByText('本次司龄', { exact: true }).locator('..').locator('strong')).toHaveText('—');
  });

  test(`取消的首次入职显示原单和阻挡草稿，${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const filters: Array<string | null> = [];
    const person = { ...employee(), employeeNo: null, status: 'pending_entry', firstHireArrivalUnconfirmed: true, cancelledOnboardingId: 'ended' };
    const request = { id: 'ended', userId: 'a', employeeName: person.name, sourceType: 'manual_employee_create',
      intakeType: 'new_hire', onboardingStatus: 'cancelled', recordStatus: 'cancelled', requestVersion: 3,
      requiresArrivalConfirmation: true, cancelledAt: '2026-11-12T01:00:00Z', createdAt: '2026-11-11T01:00:00Z',
      profileReviewStatus: 'pending', performanceReviewStatus: 'not_required', baseValue: {}, proposedValue: {},
      events: [], canResume: false, canCancel: false, reopenBlock: { message: '重新办理前，请先处理档案变更草稿', requestId: 'draft' } };
    await mockPage(page, async (route, url) => {
      if (url.pathname.endsWith('/users')) {
        const filter = url.searchParams.get('cancelledOnboarding');
        filters.push(filter);
        await respond(route, { items: filter === 'false' ? [] : [person], total: filter === 'false' ? 0 : 1, page: 1, pageSize: 20 });
      } else if (url.pathname.endsWith('/applications/ended')) await respond(route, request);
      else if (url.pathname.endsWith('/applications/draft')) await respond(route, {
        ...request, id: 'draft', sourceType: 'manual_archive_change', intakeType: null, onboardingStatus: null, cancelledAt: null,
        recordStatus: 'draft', reopenBlock: undefined, canResume: true });
      else return false;
      return true;
    });
    await page.getByRole('tab', { name: '待入职', exact: true }).click();
    await expect(page.getByRole('button', { name: '查看取消记录' })).toHaveCount(0);
    await page.getByRole('tab', { name: '历史记录', exact: true }).click();
    await page.getByRole('tab', { name: '取消入职记录', exact: true }).click();
    await page.getByRole('button', { name: '查看取消记录' }).filter({ visible: true }).click();
    await expect(page.getByText(request.reopenBlock.message)).toBeVisible();
    await expect(page.getByRole('button', { name: '重新办理入职' })).toHaveCount(0);
    await page.getByRole('button', { name: '查看待处理申请' }).click();
    await expect(page).toHaveURL(/requestId=draft/);
    expect(filters).toContain('true');
    expect(filters).toContain('false');
  });
}

test('非预览导出隐藏账号设置入口和预览说明，不能使用预览专用改密入口', async ({ page }) => {
  await mockPage(page, async (route, url) => {
    if (!url.pathname.endsWith('/users/export-fields')) return false;
    await respond(route, [{ key: 'contact', label: '身份与联系', fields: [
      { key: 'idNumber', label: '身份证号', defaultSelected: false },
    ] }]);
    return true;
  });
  await page.getByRole('button', { name: '导出花名册', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出花名册', exact: true });
  await dialog.getByText('身份证号', { exact: true }).click();
  await expect(dialog.getByLabel('当前账号密码', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '设置当前账号密码', exact: true })).toHaveCount(0);
  await expect(dialog.getByText(/预览账号与正式账号独立/)).toHaveCount(0);
  await page.goto('/change-password?purpose=export');
  await expect(page).toHaveURL(/\/dashboard$/);
});

for (const width of [1440, 1024, 390]) {
  test(`${width}px 导出选列采用已查询范围并可操作`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : width === 1024 ? 768 : 900 });
    let exportQuery: URLSearchParams | undefined;
    await mockPage(page, async (route, url) => {
      if (!url.pathname.endsWith('/users/export')) return false;
      exportQuery = url.searchParams;
      await route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'mock-xlsx' });
      return true;
    });
    await page.getByPlaceholder('搜索姓名、当前工号或历史工号').fill('尚未点击查询');
    await page.getByRole('button', { name: '导出花名册', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '导出花名册', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('预计导出 2 条记录', { exact: true })).toBeVisible();
    await expect(dialog.getByText(/全部未归档员工|全部部门.*全部系统权限|包含其他分页/)).toHaveCount(0);
    await expect(dialog.getByRole('checkbox', { name: '部门', exact: true })).toHaveCount(0);
    for (const label of ['一级部门', '二级部门', '三级部门']) {
      await expect(dialog.getByRole('checkbox', { name: label, exact: true })).toBeChecked();
    }
    await dialog.getByRole('button', { name: '清空', exact: true }).click();
    await expect(dialog.getByRole('button', { name: '导出 Excel', exact: true })).toBeDisabled();
    const basicModule = dialog.getByRole('checkbox', { name: '选择基本与任职模块', exact: true });
    await dialog.getByText('基本与任职', { exact: true }).click();
    for (const field of rosterModules[0]!.fields) {
      await expect(dialog.getByRole('checkbox', { name: field.label, exact: true })).toBeChecked();
    }
    await dialog.getByText('所属公司', { exact: true }).click();
    await expect(basicModule).toBeChecked({ indeterminate: true });
    await dialog.getByText('基本与任职', { exact: true }).click();
    await expect(dialog.getByRole('checkbox', { name: '所属公司', exact: true })).toBeChecked();
    await dialog.getByText('基本与任职', { exact: true }).click();
    for (const field of rosterModules[0]!.fields) {
      await expect(dialog.getByRole('checkbox', { name: field.label, exact: true })).not.toBeChecked();
    }
    await dialog.getByText('姓名', { exact: true }).click();
    await dialog.getByText('本次司龄', { exact: true }).click();
    await expect(dialog.getByRole('checkbox', { name: '姓名', exact: true })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: '本次司龄', exact: true })).toBeChecked();
    const exportButton = dialog.getByRole('button', { name: '导出 Excel', exact: true });
    await expect(exportButton).toBeInViewport();
    await dialog.getByText('基本与任职', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`export-top-${width}.png`), fullPage: true, animations: 'disabled' });
    await dialog.getByText('钉钉登录', { exact: true }).scrollIntoViewIfNeeded();
    await expect(exportButton).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`export-${width}.png`), fullPage: true, animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '导出 Excel', exact: true }).click();
    expect((await download).suggestedFilename()).toMatch(/^花名册-\d{8}\.xlsx$/);
    expect(exportQuery?.get('columns')).toBe('name,companyTenure');
    expect(exportQuery?.has('keyword')).toBeFalsy();
    expect(exportQuery?.get('includeResigned')).toBe('true');
  });
}

test('导出字段按模块全选和清空，不遗漏合同历史', async ({ page }) => {
  await mockPage(page);
  await page.getByRole('button', { name: '导出花名册', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出花名册', exact: true });
  await expect(dialog.getByRole('checkbox', { name: '姓名', exact: true })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: '所属公司', exact: true })).not.toBeChecked();
  await dialog.getByRole('button', { name: '全选', exact: true }).click();
  for (const module of rosterModules) {
    await expect(dialog.getByRole('checkbox', { name: `选择${module.label}模块`, exact: true })).toBeChecked();
    for (const field of module.fields) {
      await expect(dialog.getByRole('checkbox', { name: field.label, exact: true })).toBeChecked();
    }
  }
  await dialog.getByRole('button', { name: '清空', exact: true }).click();
  for (const module of rosterModules) {
    await expect(dialog.getByRole('checkbox', { name: `选择${module.label}模块`, exact: true })).not.toBeChecked();
  }
  await expect(dialog.getByRole('button', { name: '导出 Excel', exact: true })).toBeDisabled();
  await dialog.getByText('合同历史', { exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: '历史合同明细', exact: true })).toBeChecked();
  await expect(dialog.getByRole('button', { name: '导出 Excel', exact: true })).toBeEnabled();
});

test('重新打开导出时移除历史部门选择，仍可选择一至三级部门', async ({ page }) => {
  let currentCatalog = false;
  let exportedColumns = '';
  await mockPage(page, async (route, url) => {
    if (url.pathname.endsWith('/users/export-fields')) {
      await respond(route, currentCatalog ? rosterModules : [{ key: 'basic', label: '基本与任职', fields: [
        { key: 'deptName', label: '部门', defaultSelected: true },
      ] }]);
      return true;
    }
    if (url.pathname.endsWith('/users/export')) {
      exportedColumns = url.searchParams.get('columns') ?? '';
      await route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'mock-xlsx' });
      return true;
    }
    return false;
  });
  const open = page.getByRole('button', { name: '导出花名册', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: '导出花名册', exact: true });
  await expect(dialog.getByRole('checkbox', { name: '部门', exact: true })).toBeChecked();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  currentCatalog = true;
  await open.click();
  await expect(dialog.getByRole('checkbox', { name: '部门', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '导出 Excel', exact: true })).toBeDisabled();
  for (const label of ['一级部门', '二级部门', '三级部门']) await dialog.getByText(label, { exact: true }).click();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出 Excel', exact: true }).click();
  await download;
  expect(exportedColumns).toBe('departmentLevel1,departmentLevel2,departmentLevel3');
});

test('导出字段加载失败可以重试，不能用旧字段继续导出', async ({ page }) => {
  let fail = true;
  await mockPage(page, async (route, url) => {
    if (!url.pathname.endsWith('/users/export-fields')) return false;
    if (fail) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'temporarily unavailable' }) });
    } else {
      await respond(route, rosterModules);
    }
    return true;
  });
  await page.getByRole('button', { name: '导出花名册', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出花名册', exact: true });
  await expect(dialog.getByText('导出字段加载失败，请重试。', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '导出 Excel', exact: true })).toBeDisabled();
  fail = false;
  await dialog.getByRole('button', { name: '重试', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: '姓名', exact: true })).toBeChecked();
  await expect(dialog.getByRole('button', { name: '导出 Excel', exact: true })).toBeEnabled();
});

test('导出面板仅显示后端允许的模块和字段', async ({ page }) => {
  const allowed = [rosterModules[0]!, rosterModules.at(-1)!].map(module => ({
    ...module, fields: module.fields.filter(field => field.defaultSelected),
  }));
  let exportQuery: URLSearchParams | undefined;
  await mockPage(page, async (route, url) => {
    if (url.pathname.endsWith('/users/export-fields')) {
      await respond(route, allowed);
      return true;
    }
    if (url.pathname.endsWith('/users/export')) {
      exportQuery = url.searchParams;
      await route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'mock-xlsx' });
      return true;
    }
    return false;
  });
  await page.getByRole('button', { name: '导出花名册', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出花名册', exact: true });
  await expect(dialog.getByText('姓名', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: '手机号', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('checkbox', { name: '选择当前合同模块', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: '全选', exact: true }).click();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出 Excel', exact: true }).click();
  await download;
  expect(exportQuery?.get('columns')).toBe(allowed.flatMap(module => module.fields.map(field => field.key)).join(','));
});

test('快速连续查询时，旧响应不能覆盖最新结果', async ({ page }) => {
  let releaseSlow: (() => void) | undefined;
  let slowStarted = false;
  await mockPage(page, async (route, url) => {
    if (!url.pathname.endsWith('/users') || !url.searchParams.get('keyword')) return false;
    const slow = url.searchParams.get('keyword') === '慢查询';
    if (slow) { slowStarted = true; await new Promise<void>(resolve => { releaseSlow = resolve; }); }
    await respond(route, { items: [employee(slow ? 'slow' : 'fast', slow ? '慢查询员工' : '快查询员工')], total: 1 });
    return true;
  });
  const search = page.getByPlaceholder('搜索姓名、当前工号或历史工号');
  await search.fill('慢查询');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect.poll(() => slowStarted).toBeTruthy();
  await search.fill('快查询');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(page.getByText('快查询员工', { exact: true }).filter({ visible: true })).toBeVisible();
  const response = page.waitForResponse(res => res.url().includes('keyword=') && decodeURIComponent(res.url()).includes('慢查询'));
  releaseSlow?.();
  await response;
  await page.waitForTimeout(150);
  await expect(page.getByText('快查询员工', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText('慢查询员工', { exact: true }).filter({ visible: true })).toHaveCount(0);
});

test('查询失败有明确提示和重试，不伪装成空名单', async ({ page }) => {
  let fail = false;
  await mockPage(page, async (route, url) => {
    if (!fail || !url.pathname.endsWith('/users')) return false;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'temporarily unavailable' }) });
    return true;
  });
  fail = true;
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(page.getByText('员工列表加载失败，请重试。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出花名册', exact: true })).toBeDisabled();
  fail = false;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByText('档案甲', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText('员工列表加载失败，请重试。', { exact: true })).toHaveCount(0);
});

test('办理中变更不提供与当前内容无关的花名册导出', async ({ page }) => {
  await mockPage(page);
  await page.getByRole('button', { name: '档案变更待办', exact: true }).click();
  await expect(page.getByRole('button', { name: '导出花名册', exact: true })).toHaveCount(0);
});

test('期限内合同直接展示，已到期可展开，详情不冒用未来任职', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-02T04:00:00Z'));
  await mockPage(page);
  await page.getByRole('button', { name: '查看档案', exact: true }).filter({ visible: true }).first().click();
  const drawer = page.getByRole('dialog', { name: '员工档案', exact: true });
  await expect(drawer.getByText('2年10个月', { exact: true })).toBeVisible();
  await expect(drawer.getByText('未来公司不应显示', { exact: true })).toHaveCount(0);
  await drawer.getByRole('tab', { name: '合同材料', exact: true }).click();
  await expect(drawer.getByRole('heading', { name: /期限内合同/ })).toBeVisible();
  await expect(drawer.locator('.employee-archive__contract-card').filter({ visible: true })).toHaveCount(1);
  await expect(drawer.locator('.employee-archive__contract-head')).toContainText('续签劳动合同');
  await drawer.getByRole('button', { name: /已到期合同/ }).click();
  await expect(drawer.locator('.employee-archive__contract-card').filter({ visible: true })).toHaveCount(2);
  await expect(drawer.locator('.employee-archive__contract-head').filter({ hasText: '历史劳动合同' })).toBeVisible();
});

test('Excel 接口失败显示可读原因并保留勾选字段', async ({ page }) => {
  await mockPage(page, async (route, url) => {
    if (!url.pathname.endsWith('/users/export')) return false;
    await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: '导出数量超过 5000 条，请缩小筛选范围' }) });
    return true;
  });
  await page.getByRole('button', { name: '导出花名册', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出花名册', exact: true });
  await dialog.getByRole('button', { name: '导出 Excel', exact: true }).click();
  await expect(dialog.getByText('导出数量超过 5000 条，请缩小筛选范围', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: '姓名', exact: true })).toBeChecked();
});

test('钉钉操作完成后不会把下一位员工的详情覆盖回上一位', async ({ page }) => {
  let releaseWrite: (() => void) | undefined;
  let writeStarted = false;
  await mockPage(page, async (route, url) => {
    if (url.pathname.endsWith('/employee-archives/a/dingtalk-binding')) {
      writeStarted = true;
      await new Promise<void>(resolve => { releaseWrite = resolve; });
      await respond(route, {});
      return true;
    }
    if (url.pathname.endsWith('/employee-archives/a')) {
      await respond(route, { ...archive('a'), dingtalkBindingState: writeStarted ? 'enabled' : 'disabled' });
      return true;
    }
    return false;
  });
  await page.getByRole('button', { name: '查看档案', exact: true }).filter({ visible: true }).first().click();
  const drawer = page.getByRole('dialog', { name: '员工档案', exact: true });
  await drawer.locator('.el-switch__core').click();
  await expect.poll(() => writeStarted).toBeTruthy();
  await drawer.getByRole('button', { name: '下一位待处理', exact: true }).click();
  await expect(drawer.getByRole('heading', { name: '档案乙', exact: true })).toBeVisible();
  const refreshed = page.waitForResponse(res => res.url().endsWith('/employee-archives/a'));
  releaseWrite?.();
  await refreshed;
  await page.waitForTimeout(150);
  await expect(drawer.getByRole('heading', { name: '档案乙', exact: true })).toBeVisible();
});

test('详情读取失败保留抽屉并可重试', async ({ page }) => {
  let fail = true;
  await mockPage(page, async (route, url) => {
    if (!fail || !url.pathname.endsWith('/employee-archives/a')) return false;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'temporarily unavailable' }) });
    return true;
  });
  await page.getByRole('button', { name: '查看档案', exact: true }).filter({ visible: true }).first().click();
  const drawer = page.getByRole('dialog', { name: '员工档案', exact: true });
  await expect(drawer.getByText('档案加载失败，请重试。', { exact: true })).toBeVisible();
  fail = false;
  await drawer.getByRole('button', { name: '重新加载', exact: true }).click();
  await expect(drawer.getByRole('heading', { name: '档案甲', exact: true })).toBeVisible();
});
