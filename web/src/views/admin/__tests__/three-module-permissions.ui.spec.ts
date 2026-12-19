import { expect, test, type Page } from '@playwright/test';

const person = { id: 'mock-target', name: '虚构员工', employeeNo: 'TEST-PERMISSIONS', status: 'active',
  sysRole: 'employee', systemPermission: 'standard_user', deptId: 'fixture', deptName: '虚构部门', position: '测试岗位' };
const endpoint = `/users/${person.id}/module-permissions`;
const modules = [{ key: 'recruitment', label: '招聘', scope: '招聘查看、经办及导出涉及全部招聘资料；面试参与人仍仅看本人参与内容', options: [
  { value: 'recruitment_view', label: '招聘查看', description: '查看人才、应聘与面试资料，不允许维护或导出。' },
  { value: 'recruitment_demand_review', label: '招聘需求审核', description: '审核招聘需求，不自动授予全量人才资料。' },
  { value: 'talent_hiring_confirm', label: '人才录用确认', description: '处理录用确认。' },
] }, { key: 'archives', label: '档案与合同', scope: '员工档案', options: [
  { value: 'employee_archive_view', label: '档案查看', description: '查看员工档案。' },
  { value: 'employee_contract_manage', label: '合同维护', description: '维护员工合同。' },
] }];
const original = ['talent_hiring_confirm', 'employee_archive_view'];
const latest = ['recruitment_demand_review', 'employee_archive_view', 'employee_contract_manage'];
const firstWrite = { key: 'recruitment', version: 1, capabilities: ['recruitment_view', 'talent_hiring_confirm'] };
const mergedWrite = { key: 'recruitment', version: 2, capabilities: ['recruitment_demand_review', 'recruitment_view'] };

async function conflictScenario(page: Page, failure: 401 | 403 | 503) {
  const writes: { key: string; version: number; capabilities: string[] }[] = [];
  let capabilities = original;
  let reads = 0;
  await page.addInitScript(() => {
    if (location.pathname !== '/users') return;
    localStorage.setItem('token', 'fixture-permission-feedback');
    localStorage.setItem('expiresAt', String(Date.now() + 600000));
  });
  await page.route('**/api/v1/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname.slice('/api/v1'.length);
    let data: unknown = { items: [], total: 0 };
    if (path === '/auth/me') data = { id: 'fixture-operator', name: '虚构管理员', sysRole: 'system_admin',
      loginMode: 'formal', systemPermission: 'system_admin', hrCapabilities: [], businessCapabilities: {}, businessIdentities: [] };
    if (path === '/payroll/access') data = { enabled: false, subjects: [] };
    if (path === '/payroll/grants/options') data = { users: [], subjects: [], capabilities: [] };
    if (['/departments', '/payroll/grants', '/positions', '/contract-subjects'].includes(path)) data = [];
    if (path.includes('personnel-references')) data = [];
    if (path === '/users') data = { items: [person], total: 1, page: 1, pageSize: 20 };
    if (path === `/users/${person.id}`) data = person;
    if (path === endpoint && req.method() === 'GET') {
      reads++;
      if (reads === 2) return route.fulfill({ status: failure, json: { message: failure === 503 ? '暂时无法读取授权' : '无权查看' } });
      if (reads === 3) capabilities = latest;
      data = { version: writes.length + 1, capabilities, modules };
    }
    const target = modules.find(item => path === `${endpoint}/${item.key}`);
    if (target && req.method() === 'PATCH') {
      const body = req.postDataJSON();
      writes.push({ ...body, key: target.key, capabilities: [...body.capabilities].sort() });
      if (writes.length === 1) return route.fulfill({ status: 409, json: { message: '授权已经更新' } });
      const others = capabilities.filter(value => !target.options.some(option => option.value === value));
      capabilities = [...others, ...body.capabilities];
      data = { version: writes.length + 1, capabilities, modules };
    }
    return route.fulfill({ json: { code: 0, data } });
  });
  return { writes, reads: () => reads };
}

async function encounterConflict(page: Page, failure: 401 | 403 | 503 = 503, editArchives = false) {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const { writes, reads } = await conflictScenario(page, failure);
  await page.goto('/users');
  await page.getByRole('tab', { name: '全部', exact: true }).click();
  await page.getByRole('button', { name: '虚构员工的更多操作' }).filter({ visible: true }).click();
  await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
  const dialog = page.getByRole('dialog', { name: '人员设置' });
  await dialog.getByRole('tab', { name: '模块权限' }).click();
  const archives = dialog.getByTestId('module-permissions-archives');
  const archiveToggle = archives.getByTestId('module-permissions-toggle-archives');
  if (editArchives) {
    await archiveToggle.click();
    await expect(archives.getByRole('checkbox', { name: /档案查看/ })).toBeChecked();
    await archives.getByText('档案查看', { exact: true }).click();
    await expect(archives.getByText('取消：档案查看')).toBeVisible();
    await archiveToggle.click();
  }
  const section = dialog.getByTestId('module-permissions-recruitment');
  const toggle = section.getByTestId('module-permissions-toggle-recruitment');
  await toggle.click();
  const input = section.getByRole('checkbox', { name: /招聘查看/ });
  await expect(section.getByRole('checkbox', { name: /人才录用确认/ })).toBeChecked();
  await section.getByText('招聘查看', { exact: true }).click();
  const save = section.getByRole('button', { name: '保存招聘权限' });
  const reload = section.getByRole('button', { name: /加载最新授权/ });
  await save.click();
  await expect(section.getByRole('alert')).toContainText('已保留');
  await expect(input).toBeChecked();
  await expect(save).toBeDisabled();
  await expect(reload).toBeVisible();
  await expect(dialog.getByRole('button', { name: /加载最新授权/ })).toHaveCount(1);
  expect(writes).toEqual([firstWrite]);
  return { errors, writes, reads, dialog, section, toggle, input, save, reload, archives, archiveToggle };
}

test('revocation during conflict recovery stops retry and hides outdated capabilities', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { dialog, reload, writes, input, toggle, reads } = await encounterConflict(page, 403, true);
  await reload.click();
  await expect(dialog.getByRole('alert')).toContainText('重新登录');
  await expect(dialog.getByRole('button', { name: /加载最新授权/ })).toHaveCount(0);
  await expect(input).toHaveCount(0);
  await expect(toggle).toBeDisabled();
  await expect(dialog.getByTestId('module-permissions-toggle-payroll')).toBeEnabled();
  await expect(dialog.getByText(/输入已保留|新增：招聘查看|取消：档案查看|再次保存/)).toHaveCount(0);
  expect(reads()).toBe(2);
  expect(writes).toHaveLength(1);
});

test('401 during reload returns to login without retrying the permission edit', async ({ page }) => {
  const { reload, writes, reads } = await encounterConflict(page, 401);
  page.once('dialog', prompt => prompt.type() === 'beforeunload' ? prompt.accept() : prompt.dismiss());
  await reload.click();
  await expect(page).toHaveURL(/\/login\?redirect=/);
  await expect(page.getByTestId('module-permissions-recruitment')).toHaveCount(0);
  expect(reads()).toBe(2);
  expect(writes).toEqual([firstWrite]);
});

test('a delayed 401 from the previous login does not sign out the new account', async ({ page }) => {
  const { dialog, reload, writes } = await encounterConflict(page);
  const before = page.url();
  await page.route(`**/api/v1${endpoint}`, async route => {
    // The old GET is already in flight. Change storage before releasing its response.
    await page.evaluate(() => {
      localStorage.setItem('token', 'replacement-fixture');
      localStorage.setItem('expiresAt', '4102444800000');
    });
    await route.fulfill({ status: 401, json: { message: '先前登录已过期' } });
  }, { times: 1 });
  await reload.click();
  await expect(dialog.getByRole('alert')).toContainText('重新登录');
  await expect(dialog.getByTestId('module-permissions-recruitment')).toHaveCount(0);
  await expect(page).toHaveURL(before);
  expect(await page.evaluate(() => localStorage.getItem('token') === 'replacement-fixture'
    && localStorage.getItem('expiresAt') === '4102444800000')).toBe(true);
  expect(writes).toEqual([firstWrite]);
});

test('a different browser login invalidates a pending conflict before another read', async ({ page }) => {
  const { dialog, writes, reads } = await encounterConflict(page);
  await page.evaluate(() => {
    localStorage.setItem('token', 'other-fixture');
    window.dispatchEvent(new StorageEvent('storage', { key: 'token', newValue: 'other-fixture', storageArea: localStorage }));
  });
  await expect(dialog.getByRole('alert')).toContainText('重新登录');
  await expect(dialog.getByTestId('module-permissions-recruitment')).toHaveCount(0);
  expect(reads()).toBe(1);
  expect(writes).toEqual([firstWrite]);
});

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
  test(`module permission conflict recovers in place and clears stale feedback at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    const { errors, writes, reads, dialog, section, toggle, input, save, reload, archives, archiveToggle } =
      await encounterConflict(page, 503, true);
    await reload.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('conflict.png') });
    await toggle.click();
    await expect(reload).toBeVisible();
    await toggle.click();
    await reload.click();
    await expect(section.getByRole('alert')).toContainText(/加载.*失败|暂时无法读取/);
    await expect(save).toBeDisabled();
    await expect(input).toBeChecked();
    await expect(section.getByRole('checkbox', { name: /人才录用确认/ })).toBeChecked();
    expect(writes).toEqual([firstWrite]);
    await reload.click();
    await expect(reload).toHaveCount(0);
    await expect(section.getByRole('alert')).toHaveCount(0);
    await expect(section.getByText(/新增：招聘查看/)).toBeVisible();
    await expect(section.getByText(/取消：|新增：.*人才录用确认/)).toHaveCount(0);
    await expect(section.getByRole('checkbox', { name: /招聘需求审核/ })).toBeChecked();
    await expect(section.getByRole('checkbox', { name: /人才录用确认/ })).not.toBeChecked();
    await expect(section.getByRole('status')).toContainText('核对差异后再次保存');
    await expect(input).toBeChecked();
    await expect(archiveToggle).toContainText('待核对');
    await archiveToggle.click();
    await expect(archiveToggle).not.toContainText('待核对');
    await expect(archives.getByRole('status')).toContainText('核对差异后再次保存');
    await expect(archives.getByText('取消：档案查看')).toBeVisible();
    await expect(archives.getByRole('checkbox', { name: /合同维护/ })).toBeChecked();
    await expect(archives.getByText(/取消：.*合同维护/)).toHaveCount(0);
    expect(reads()).toBe(3);
    expect(writes).toEqual([firstWrite]);
    await save.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('compare.png') });
    await save.click();
    await expect(section.getByRole('status')).toContainText('已保存');
    await expect(section.getByText(/再次保存|重新保存|被其他管理员更新/)).toHaveCount(0);
    await expect(save).toBeDisabled();
    expect(writes).toEqual([firstWrite, mergedWrite]);
    await expect(archives.getByRole('status')).toContainText('核对差异后再次保存');
    const saveArchives = archives.getByRole('button', { name: '保存档案与合同权限' });
    await saveArchives.click();
    await expect(archives.getByRole('status')).toContainText('已保存');
    await expect(saveArchives).toBeDisabled();
    await expect(dialog.locator('.module-permissions-panel').getByText(/待核对|再次保存|被其他管理员更新|新增：|取消：/)).toHaveCount(0);
    expect(writes).toEqual([firstWrite, mergedWrite, { key: 'archives', version: 3, capabilities: ['employee_contract_manage'] }]);
    await expect(section.getByRole('checkbox', { name: /招聘需求审核/ })).toBeChecked();
    await expect(section.getByRole('checkbox', { name: /人才录用确认/ })).not.toBeChecked();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath('saved.png') });
  });
}
