import { expect, test, type Page } from '@playwright/test';

const person = { id: 'mock-target', name: '虚构员工', employeeNo: 'TEST-PERMISSIONS', status: 'active',
  sysRole: 'employee', systemPermission: 'standard_user', deptId: 'fixture', deptName: '虚构部门', position: '测试岗位' };
const endpoint = `/users/${person.id}/module-permissions`;
const modules = [{ key: 'recruitment', label: '招聘', scope: '招聘查看、经办及导出涉及全部招聘资料；面试参与人仍仅看本人参与内容', options: [
  { value: 'recruitment_view', label: '招聘查看', description: '查看人才、应聘与面试资料，不允许维护或导出。' },
  { value: 'recruitment_demand_review', label: '招聘需求审核', description: '审核招聘需求，不自动授予全量人才资料。' },
] }];

async function conflictScenario(page: Page, revoked = false) {
  const writes: { version: number; capabilities: string[] }[] = [];
  let reads = 0;
  await page.addInitScript(() => {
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
      if (reads === 2) return route.fulfill({ status: revoked ? 403 : 503, json: { message: revoked ? '无权查看' : '暂时无法读取授权' } });
      data = reads === 1 ? { version: 1, capabilities: [], modules }
        : { version: 2, capabilities: ['recruitment_demand_review'], modules };
    }
    if (path === `${endpoint}/recruitment` && req.method() === 'PATCH') {
      writes.push(req.postDataJSON());
      if (writes.length === 1) return route.fulfill({ status: 409, json: { message: '授权已经更新' } });
      data = { version: 3, capabilities: ['recruitment_view'], modules };
    }
    return route.fulfill({ json: { code: 0, data } });
  });
  return writes;
}

async function encounterConflict(page: Page, revoked = false) {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const writes = await conflictScenario(page, revoked);
  await page.goto('/users');
  await page.getByRole('tab', { name: '全部', exact: true }).click();
  await page.getByRole('button', { name: '虚构员工的更多操作' }).filter({ visible: true }).click();
  await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
  const dialog = page.getByRole('dialog', { name: '人员设置' });
  await dialog.getByRole('tab', { name: '模块权限' }).click();
  const section = dialog.getByTestId('module-permissions-recruitment');
  const toggle = section.getByTestId('module-permissions-toggle-recruitment');
  await toggle.click();
  const input = section.getByRole('checkbox', { name: /招聘查看/ });
  await section.getByText('招聘查看', { exact: true }).click();
  const save = section.getByRole('button', { name: '保存招聘权限' });
  const reload = section.getByRole('button', { name: /加载最新授权/ });
  await save.click();
  await expect(section.getByRole('alert')).toContainText('已保留');
  await expect(input).toBeChecked();
  await expect(save).toBeDisabled();
  await expect(reload).toBeVisible();
  await expect(dialog.getByRole('button', { name: /加载最新授权/ })).toHaveCount(1);
  return { errors, writes, dialog, section, toggle, input, save, reload };
}

test('revocation during conflict recovery stops retry and hides outdated capabilities', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { dialog, reload, writes, input } = await encounterConflict(page, true);
  await reload.click();
  await expect(dialog.getByRole('alert')).toContainText('重新登录');
  await expect(dialog.getByRole('button', { name: /加载最新授权/ })).toHaveCount(0);
  await expect(input).toHaveCount(0);
  await expect(dialog.getByText(/输入已保留|新增：招聘查看/)).toHaveCount(0);
  expect(writes).toHaveLength(1);
});

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
  test(`module permission conflict recovers in place and clears stale feedback at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    const { errors, writes, dialog, section, toggle, input, save, reload } = await encounterConflict(page);
    await reload.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('conflict.png') });
    await toggle.click();
    await expect(reload).toBeVisible();
    await toggle.click();
    await reload.click();
    await expect(section.getByRole('alert')).toContainText(/加载.*失败|暂时无法读取/);
    await expect(save).toBeDisabled();
    await expect(input).toBeChecked();
    await reload.click();
    await expect(reload).toHaveCount(0);
    await expect(section.getByRole('alert')).toHaveCount(0);
    await expect(section.getByText(/新增：招聘查看/)).toBeVisible();
    await expect(section.getByText(/取消：招聘需求审核/)).toBeVisible();
    await expect(input).toBeChecked();
    expect(writes).toEqual([{ version: 1, capabilities: ['recruitment_view'] }]);
    await save.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('compare.png') });
    await save.click();
    await expect(section.getByRole('status')).toContainText('已保存');
    await expect(dialog.getByText(/再次保存|重新保存|被其他管理员更新/)).toHaveCount(0);
    await expect(save).toBeDisabled();
    expect(writes).toEqual([{ version: 1, capabilities: ['recruitment_view'] },
      { version: 2, capabilities: ['recruitment_view'] }]);
    await expect(section.getByText(/取消：招聘需求审核/)).toHaveCount(0);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath('saved.png') });
  });
}
