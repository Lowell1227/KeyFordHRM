import { test, expect, type Page } from '@playwright/test';
import { assertModulePreviewOwnership, moduleSession, modulePreviewDatabase } from './module-permissions-fixture';
import { createBindingFixture, closeBindingFixture, type BindingFixture } from './hr-dingtalk-binding-fixture';

const headers = (token: string) => ({ authorization: `Bearer ${token}` });
const path = (f: BindingFixture, suffix: string) => `/api/v1/users/${f.actors.employee!.id}/dingtalk-binding/${suffix}`;
async function account(page: Page, f: BindingFixture) {
  const response = await page.request.get(`/api/v1/users/${f.actors.employee!.id}/account-access`, { headers: headers(f.actors.manager!.token) });
  expect(response.status()).toBe(200); return (await response.json()).data;
}
async function openSettings(page: Page, f: BindingFixture) {
  await page.goto('/login');
  await page.evaluate(token => { localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + 1800000));
    localStorage.setItem('passwordChangeRequired', 'false'); }, f.actors.manager!.token);
  await page.goto('/users');
  await page.getByRole('tab', { name: '全部', exact: true }).click();
  await page.getByPlaceholder('搜索姓名、当前工号或历史工号').fill(f.actors.employee!.employeeNo);
  await page.getByPlaceholder('搜索姓名、当前工号或历史工号').press('Enter');
  await page.getByRole('button', { name: `${f.actors.employee!.name}的更多操作`, exact: true }).filter({ visible: true }).click();
  await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
  return page.getByRole('dialog', { name: '人员设置', exact: true });
}

test.beforeEach(({ baseURL }) => { expect(baseURL).toBe('http://localhost:5174'); assertModulePreviewOwnership(); });

test('HR binding API: verified proof stays scoped, atomic opening revokes test sessions and replay cannot write twice', async ({ page }) => {
  const f = createBindingFixture();
  try {
    const prior = await account(page, f), token = f.actors.manager!.token;
    const preview = await page.request.post(path(f, 'preview'), { headers: headers(token), data: { version: prior.version } });
    expect(preview.status()).toBe(201);
    const candidate = (await preview.json()).data;
    expect(candidate).toMatchObject({ name: f.actors.employee!.name, nameMatches: true, phoneComparison: 'matched', simulation: true });
    expect(JSON.stringify(candidate)).not.toContain(f.mobile);
    expect(JSON.stringify(candidate)).not.toContain(`FICTIONAL_${f.prefix}_employee_union`);
    const confirm = { proof: candidate.proof, confirmed: true };
    expect([403, 409]).toContain((await page.request.post(path(f, 'confirm'), { headers: headers(f.actors.admin!.token), data: confirm })).status());
    expect((await page.request.post(path(f, 'preview'), { headers: headers(f.actors.outsider!.token), data: { version: prior.version } })).status()).toBe(403);
    const oldToken = moduleSession(f, 'employee');
    const opened = await page.request.post(path(f, 'confirm'), { headers: headers(token), data: confirm });
    expect(opened.status()).toBe(201);
    expect((await opened.json()).data).toMatchObject({ state: 'enabled', version: prior.version + 1 });
    expect((await page.request.get('/api/v1/auth/me', { headers: headers(oldToken) })).status()).toBe(401);
    expect((await page.request.post(path(f, 'confirm'), { headers: headers(token), data: confirm })).status()).toBe(409);
    const actual = modulePreviewDatabase(`const u=await db.user.findUniqueOrThrow({where:{id:${JSON.stringify(f.actors.employee!.id)}}});
      console.log(JSON.stringify({state:u.accountAccessState,role:u.sysRole,capabilities:u.hrCapabilities,
      bindings:await db.externalIdentityBinding.count({where:{userId:u.id,endedAt:null}}),
      phonePreserved:u.phone===${JSON.stringify(f.mobile)},employments:await db.employmentRecord.count({where:{userId:u.id}})}));`);
    expect(actual).toEqual({ state: 'enabled', role: 'employee', capabilities: [], bindings: 1, phonePreserved: true, employments: 1 });
    const probationId = f.actors.probationUnbound!.id;
    const probationAccount = await page.request.get(`/api/v1/users/${probationId}/account-access`, { headers: headers(token) });
    expect(probationAccount.status()).toBe(200);
    const probationCandidate = await page.request.post(`/api/v1/users/${probationId}/dingtalk-binding/preview`, {
      headers: headers(token), data: { version: (await probationAccount.json()).data.version },
    });
    expect(probationCandidate.status()).toBe(201);
    const probationOpened = await page.request.post(`/api/v1/users/${probationId}/dingtalk-binding/confirm`, {
      headers: headers(token), data: { proof: (await probationCandidate.json()).data.proof, confirmed: true },
    });
    expect(probationOpened.status()).toBe(201);
    const probationActual = modulePreviewDatabase(`const u=await db.user.findUniqueOrThrow({where:{id:${JSON.stringify(probationId)}}});
      console.log(JSON.stringify({status:u.status,state:u.accountAccessState,bindings:await db.externalIdentityBinding.count({where:{userId:u.id,endedAt:null}})}));`);
    expect(probationActual).toEqual({ status: 'probation', state: 'enabled', bindings: 1 });
  } finally { expect(closeBindingFixture(f).active).toBe(0); }
});

test('HR binding UI: ordinary authorized HR links and opens an employee inside personnel settings', async ({ page }, info) => {
  const f = createBindingFixture(), errors: string[] = [];
  page.on('pageerror', () => errors.push('pageerror'));
  try {
    const dialog = await openSettings(page, f);
    await expect(dialog.getByRole('tab', { name: '模块权限', exact: true })).toHaveCount(0);
    const panel = dialog.getByRole('region', { name: '员工账号管理', exact: true });
    await panel.getByRole('button', { name: '关联钉钉并开通', exact: true }).click();
    await expect(panel.getByRole('textbox', { name: '查找手机号（选填）', exact: true })).toHaveValue('');
    const lookup = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/dingtalk-binding/preview'));
    await panel.getByRole('button', { name: '查找钉钉成员', exact: true }).click();
    expect((await lookup).status()).toBe(201);
    const result = panel.getByRole('region', { name: '钉钉核验结果', exact: true });
    await expect(result).toContainText(f.actors.employee!.name);
    await expect(panel).toContainText('虚构钉钉核验演示');
    expect(await panel.innerText()).not.toContain(f.mobile);
    const prematureWrites: string[] = [];
    const recordWrite = (request: import('@playwright/test').Request) => { if (new URL(request.url()).pathname.endsWith('/dingtalk-binding/confirm')) prematureWrites.push(request.method()); };
    page.on('request', recordWrite);
    await panel.getByRole('button', { name: '核对并关联开通', exact: true }).click();
    await expect(panel).toContainText('请先核对并勾选本人身份');
    expect(prematureWrites).toEqual([]);
    page.off('request', recordWrite);
    const checkbox = panel.getByRole('checkbox', { name: '已核对为该员工本人', exact: true });
    await checkbox.locator('..').locator('..').click();
    await expect(checkbox).toBeChecked();
    const saved = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/dingtalk-binding/confirm'));
    await panel.getByRole('button', { name: '核对并关联开通', exact: true }).click();
    expect((await saved).status()).toBe(201);
    await expect(panel.getByRole('button', { name: '暂停正式登录', exact: true })).toBeVisible();
    await expect(panel).toContainText('已关联·启用');
    await expect(panel.getByRole('button', { name: '关联钉钉并开通', exact: true })).toHaveCount(0);
    expect((await account(page, f)).state).toBe('enabled');
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('hr-linked-and-opened.png'), fullPage: true });
  } finally { expect(closeBindingFixture(f).active).toBe(0); }
});
