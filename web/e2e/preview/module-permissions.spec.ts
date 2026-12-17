import { test, expect, type Page, type APIRequestContext, type Locator } from '@playwright/test';
import { assertModulePreviewOwnership, createModuleFixture, closeModuleFixture, moduleSession, type ModuleFixture } from './module-permissions-fixture';

type Module = { key: string; label: string; scope: string; options: { value: string; label: string }[] };
type Projection = { version: number; capabilities: string[]; modules: Module[] };
const keys = ['archives', 'lifecycle', 'organization', 'recruitment', 'performance', 'accounts'];
const checkboxName = (label: string) => new RegExp('^' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const endpoint = (id: string) => `/api/v1/users/${id}/module-permissions`;
async function selectCheckbox(input: Locator, checked: boolean) {
  if ((await input.isChecked()) !== checked) await input.locator('..').locator('..').click();
  if (checked) await expect(input).toBeChecked(); else await expect(input).not.toBeChecked();
}
async function projection(request: APIRequestContext, f: ModuleFixture): Promise<Projection> {
  const response = await request.get(endpoint(f.actors.employee!.id), { headers: auth(f.actors.admin!.token) });
  expect(response.status()).toBe(200);
  return (await response.json()).data;
}
async function save(request: APIRequestContext, f: ModuleFixture, key: string, capabilities: string[], version?: number) {
  const current = version ?? (await projection(request, f)).version;
  return request.patch(`${endpoint(f.actors.employee!.id)}/${key}`, {
    headers: auth(f.actors.admin!.token), data: { version: current, capabilities },
  });
}
async function login(page: Page, token: string) {
  await page.goto('/login');
  await page.evaluate(value => { localStorage.setItem('token', value); localStorage.setItem('expiresAt', String(Date.now() + 1800000));
    localStorage.setItem('passwordChangeRequired', 'false'); }, token);
}
async function settings(page: Page, f: ModuleFixture, kind = 'employee') {
  await page.goto('/users');
  const person = f.actors[kind]!;
  await page.getByRole('tab', { name: '全部', exact: true }).click();
  await page.getByPlaceholder('搜索姓名、当前工号或历史工号').fill(person.employeeNo);
  await page.getByPlaceholder('搜索姓名、当前工号或历史工号').press('Enter');
  await page.getByRole('button', { name: `${person.name}的更多操作`, exact: true }).filter({ visible: true }).click();
  await page.getByRole('button', { name: '人员设置', exact: true }).filter({ visible: true }).click();
  return page.getByRole('dialog', { name: '人员设置', exact: true });
}

async function expandModule(dialog: Locator, key: string) {
  const button = dialog.getByTestId(`module-permissions-toggle-${key}`);
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

async function enableFictionalPayroll(request: APIRequestContext, f: ModuleFixture) {
    // Authorized fictional-only configuration; no formal payroll or external integrations.
    const url = '/api/v1/system/configurations/payroll-access';
    const headers = auth(f.actors.admin!.token);
    const current = await request.get(url, { headers }); expect(current.status()).toBe(200);
    let state = (await current.json()).data;
    if (!state.runtime.flags.some((flag: any) => flag.key === 'PAYROLL_ENABLED' && flag.enabled === true)
      || state.runtime.flags.some((flag: any) => flag.key === 'PAYROLL_FORMAL_ENABLED' && flag.enabled === true)) {
      const saved = await request.put(url, { headers, data: { expectedRevision: state.revision, values: { PAYROLL_ENABLED: true, PAYROLL_FORMAL_ENABLED: false } } });
      expect(saved.status(), (await saved.json()).message).toBe(200); state = (await saved.json()).data;
      const verified = await request.post(`${url}/test`, { headers, data: { expectedRevision: state.revision } });
      expect(verified.status()).toBe(201); state = (await verified.json()).data;
      const applied = await request.post(`${url}/apply`, { headers, data: { expectedRevision: state.revision } });
      expect(applied.status()).toBe(201);
    }
}

test.beforeEach(({ baseURL }) => {
  expect(baseURL).toBe('http://localhost:5174');
  assertModulePreviewOwnership();
});

test('user preview entry: controlled administrator reaches module settings through the visible login', async ({ page }, info) => {
  const f = createModuleFixture();
  const errors: string[] = []; page.on('pageerror', () => errors.push('pageerror'));
  try {
    await page.goto('/login');
    await page.getByTestId('preview-account').click();
    await page.getByRole('option', { name: '测试·系统管理员 (ADMIN)', exact: true }).click();
    const signedIn = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/auth/test-login');
    await page.getByTestId('preview-login').click();
    const response = await signedIn; expect(response.status()).toBe(200);
    const user = (await response.json()).data.user;
    expect(user).toMatchObject({ sysRole: 'system_admin', loginMode: 'formal', authMethod: 'preview' });
    await page.waitForURL(url => !url.pathname.endsWith('/login'));
    const dialog = await settings(page, f);
    await dialog.getByRole('tab', { name: '模块权限', exact: true }).click();
    for (const key of [...keys, 'payroll']) await expect(dialog.getByTestId(`module-permissions-toggle-${key}`)).toBeVisible();
    await expandModule(dialog, 'recruitment');
    await expect(dialog.getByRole('checkbox', { name: checkboxName('招聘资料管理') })).toBeAttached();
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('real-preview-login-module-settings.png'), fullPage: true });
  } finally { expect(closeModuleFixture(f).active).toBe(0); }
});

test('module grants: every module saves independently and a stale version preserves the draft', async ({ page }, info) => {
  const f = createModuleFixture();
  const errors: string[] = []; page.on('pageerror', () => errors.push('pageerror'));
  try {
    await login(page, f.actors.admin!.token);
    const dialog = await settings(page, f);
    await dialog.getByRole('tab', { name: '模块权限', exact: true }).click();
    let state = await projection(page.request, f);
    expect(state.modules.map(m => m.key).sort()).toEqual([...keys].sort());
    const chosen: string[] = [];
    for (const key of keys) {
      const module = state.modules.find(m => m.key === key)!;
      const section = dialog.getByTestId(`module-permissions-${key}`);
      await expect(section).toBeVisible();
      await expandModule(dialog, key);
      expect(module.options.length).toBeGreaterThan(0);
      const option = module.options[0]!;
      await selectCheckbox(section.getByRole('checkbox', { name: checkboxName(option.label) }), true);
      const saved = page.waitForResponse(r => new URL(r.url()).pathname === `${endpoint(f.actors.employee!.id)}/${key}` && r.request().method() === 'PATCH');
      await section.getByRole('button', { name: `保存${module.label}权限`, exact: true }).click();
      expect((await saved).status()).toBe(200);
      chosen.push(option.value); state = await projection(page.request, f);
      for (const capability of chosen) expect(state.capabilities).toContain(capability);
    }
    // Change the version through a real second administrator request after the UI read.
    const recruitment = state.modules.find(m => m.key === 'recruitment')!;
    const section = dialog.getByTestId('module-permissions-recruitment');
    const checkbox = section.getByRole('checkbox', { name: checkboxName(recruitment.options[0]!.label) });
    await selectCheckbox(checkbox, false);
    expect((await save(page.request, f, 'accounts', [])).status()).toBe(200);
    const conflicted = page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname.endsWith('/module-permissions/recruitment'));
    await section.getByRole('button', { name: `保存${recruitment.label}权限`, exact: true }).click();
    expect((await conflicted).status()).toBe(409);
    await expect(checkbox).not.toBeChecked();
    expect((await projection(page.request, f)).capabilities).toContain(recruitment.options[0]!.value);
    await expect(section.getByRole('alert')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath('module-grants-version-conflict.png'), fullPage: true });
  } finally { expect(closeModuleFixture(f).active).toBe(0); }
});

test('module grants: concurrent saves cannot lose changes and revoked old sessions immediately fail', async ({ page }) => {
  const f = createModuleFixture();
  try {
    const current = await projection(page.request, f);
    const attempts = await Promise.all([
      save(page.request, f, 'recruitment', ['recruitment_view'], current.version),
      save(page.request, f, 'accounts', ['employee_account_manage'], current.version),
    ]);
    expect(attempts.map(r => r.status()).sort()).toEqual([200, 409]);
    expect((await save(page.request, f, 'recruitment', ['recruitment_view'])).status()).toBe(200);
    const token = moduleSession(f, 'employee');
    const allowed = await page.request.get('/api/v1/talents', { headers: auth(token) });
    expect(allowed.status()).toBe(200);
    expect((await save(page.request, f, 'recruitment', [])).status()).toBe(200);
    const stale = await page.request.get('/api/v1/talents', { headers: auth(token) });
    expect([401, 403]).toContain(stale.status());
    const fresh = await page.request.get('/api/v1/talents', { headers: auth(moduleSession(f, 'employee')) });
    expect(fresh.status()).toBe(403);
    // Account managers are never allowed to grant themselves another module.
    expect((await page.request.patch(`${endpoint(f.actors.manager!.id)}/recruitment`, {
      headers: auth(f.actors.manager!.token), data: { version: 0, capabilities: ['recruitment_view'] },
    })).status()).toBe(403);
  } finally { expect(closeModuleFixture(f).active).toBe(0); }
});

test('standard employees execute one explicit module ability while all other modules remain forbidden', async ({ page }, info) => {
  test.setTimeout(120000);
  const f = createModuleFixture();
  try {
    const target = f.actors.outsider!.id;
    const probes: Array<{ key: string; capability: string; path: string; body?: Record<string, unknown> }> = [
      { key: 'archives', capability: 'employee_archive_view', path: `/employee-archives/${target}` },
      { key: 'lifecycle', capability: 'employee_lifecycle_manage', path: `/employee-archives/${target}/lifecycle-profile` },
      { key: 'organization', capability: 'organization_edit', path: `/departments/${f.departmentId}/structure`, body: { name: `虚构${f.prefix}维护部` } },
      { key: 'recruitment', capability: 'recruitment_view', path: '/talents' },
      { key: 'performance', capability: 'cycle_plan_edit', path: '/indicators/import/template' },
      { key: 'accounts', capability: 'employee_account_manage', path: `/users/${target}/account-access` },
    ];
    const probeRequest = (probe: typeof probes[number], token: string) => probe.body
      ? page.request.patch(`/api/v1${probe.path}`, { headers: auth(token), data: probe.body })
      : page.request.get(`/api/v1${probe.path}`, { headers: auth(token) });
    for (const probe of probes) {
      expect((await save(page.request, f, probe.key, [probe.capability])).status()).toBe(200);
      const token = moduleSession(f, 'employee');
      const me = await page.request.get('/api/v1/auth/me', { headers: auth(token) });
      expect(me.status()).toBe(200); expect((await me.json()).data.sysRole).toBe('employee');
      expect((await projection(page.request, f)).capabilities).toEqual([probe.capability]);
      expect((await probeRequest(probe, token)).status(), probe.key).toBe(200);
      for (const other of probes.filter(p => p.key !== probe.key)) {
        expect((await probeRequest(other, token)).status(), `${probe.key} cannot access ${other.key}`).toBe(403);
      }
      expect((await save(page.request, f, probe.key, [])).status()).toBe(200);
    }
    await login(page, moduleSession(f, 'employee')); await page.goto('/dashboard');
    await expect(page.getByRole('button', { name: '人员设置', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('employee-with-no-modules.png'), fullPage: true });
  } finally { expect(closeModuleFixture(f).active).toBe(0); }
});

test('probation accounts: verified identity opens while an unbound identity explains and refuses opening', async ({ page }, info) => {
  const f = createModuleFixture();
  try {
    await login(page, f.actors.admin!.token);
    let dialog = await settings(page, f, 'probationUnbound');
    const unbound = dialog.getByRole('region', { name: '员工账号管理', exact: true });
    await expect(unbound.getByRole('button', { name: '开通正式登录', exact: true })).toBeDisabled();
    await expect(unbound).toContainText('试用期员工也可开通；需先完成钉钉关联');
    await expect(unbound).toContainText('核验并关联该员工身份');
    const url = `/api/v1/users/${f.actors.probationUnbound!.id}/account-access`;
    const before = await page.request.get(url, { headers: auth(f.actors.admin!.token) });
    expect(before.status()).toBe(200); const account = (await before.json()).data;
    const denied = await page.request.patch(url, { headers: auth(f.actors.admin!.token), data: { state: 'enabled', version: account.version } });
    expect(denied.status()).toBe(400); expect((await denied.json()).message).toContain('本人钉钉身份核验和关联');
    await page.screenshot({ path: info.outputPath('probation-unbound-reason.png'), fullPage: true });
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    dialog = await settings(page, f, 'probationBound');
    const bound = dialog.getByRole('region', { name: '员工账号管理', exact: true });
    await expect(bound.getByRole('button', { name: '开通正式登录', exact: true })).toBeEnabled();
    await bound.getByRole('button', { name: '开通正式登录', exact: true }).click();
    const opening = page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname.endsWith(`/${f.actors.probationBound!.id}/account-access`));
    await bound.getByRole('button', { name: '开通正式登录', exact: true }).click();
    expect((await opening).status()).toBe(200);
    await expect(bound.getByRole('button', { name: '暂停正式登录', exact: true })).toBeVisible();
    const profile = await page.request.get('/api/v1/auth/me', { headers: auth(moduleSession(f, 'probationBound')) });
    expect(profile.status()).toBe(200); expect((await profile.json()).data.status).toBe('probation');
    await page.screenshot({ path: info.outputPath('probation-verified-opened.png'), fullPage: true });
  } finally { expect(closeModuleFixture(f).active).toBe(0); }
});

test('payroll remains company scoped and system administrator identity grants no salary access', async ({ page }, info) => {
  const f = createModuleFixture();
  try {
    await enableFictionalPayroll(page.request, f);
    await login(page, f.actors.admin!.token);
    const dialog = await settings(page, f);
    await dialog.getByRole('tab', { name: '模块权限', exact: true }).click();
    await expandModule(dialog, 'payroll');
    const company = dialog.getByTestId(`payroll-company-${f.subjectIds[0]}`);
    await selectCheckbox(company.getByRole('checkbox', { name: checkboxName('工资查看') }), true);
    await company.getByRole('textbox').fill('仅虚构模块权限隔离验收');
    const grant = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/payroll/grants' && r.request().method() === 'POST');
    await company.getByRole('button', { name: '保存该公司权限', exact: true }).click();
    expect((await grant).status()).toBe(201);
    await expect(company.getByRole('status')).toContainText('该公司权限已保存');
    await expect(dialog.getByTestId(`payroll-company-${f.subjectIds[1]}`).getByRole('checkbox', { name: checkboxName('工资查看') })).not.toBeChecked();
    await page.screenshot({ path: info.outputPath('payroll-company-grant.png'), fullPage: true });
    const token = moduleSession(f, 'employee');
    const scope = await page.request.get('/api/v1/payroll/access', { headers: auth(token) });
    expect(scope.status()).toBe(200);
    const access = (await scope.json()).data; expect(access.enabled).toBe(true);
    expect(access.subjects.map((s: any) => s.id)).toEqual([f.subjectIds[0]]);
    for (const [subjectId, expected] of [[f.subjectIds[0], 200], [f.subjectIds[1], 403]] as const) {
      expect((await page.request.get(`/api/v1/payroll/employees?subjectId=${subjectId}&month=2026-12`, { headers: auth(token) })).status()).toBe(expected);
    }
    expect((await page.request.get(`/api/v1/payroll/employees?subjectId=${f.subjectIds[0]}&month=2026-12`, { headers: auth(f.actors.admin!.token) })).status()).toBe(403);
    expect((await projection(page.request, f)).capabilities).not.toContain('payroll_view');
  } finally { expect(closeModuleFixture(f).active).toBe(0); }
});

test('directory export shows only basic fields and never grants archive or sensitive exports', async ({ page }, info) => {
  const f = createModuleFixture();
  try {
    expect((await save(page.request, f, 'organization', ['employee_directory_export'])).status()).toBe(200);
    const token = moduleSession(f, 'employee');
    await login(page, token); await page.goto('/users');
    await page.getByPlaceholder('搜索姓名、当前工号或历史工号').fill(f.prefix);
    await page.getByPlaceholder('搜索姓名、当前工号或历史工号').press('Enter');
    const fieldsLoaded = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/users/export-fields');
    await page.getByRole('button', { name: '导出花名册', exact: true }).click();
    const response = await fieldsLoaded; expect(response.status()).toBe(200);
    const groups = (await response.json()).data;
    const fields = groups.flatMap((group: any) => group.fields.map((field: any) => field.key));
    expect(fields).toContain('name'); expect(fields).toContain('employeeNo');
    for (const key of ['idNumber', 'bankAccount', 'phone', 'email', 'birthDate', 'contractHistory']) expect(fields).not.toContain(key);
    const dialog = page.getByRole('dialog', { name: '导出花名册', exact: true });
    await expect(dialog.getByRole('region', { name: '安全验证' })).toHaveCount(0);
    const downloaded = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '导出 Excel', exact: true }).click();
    expect((await downloaded).suggestedFilename()).toMatch(/\.xlsx$/);
    expect((await page.request.get(`/api/v1/users/export?keyword=${f.prefix}&columns=idNumber`, { headers: auth(token) })).status()).toBe(403);
    expect((await page.request.get(`/api/v1/employee-archives/${f.actors.outsider!.id}`, { headers: auth(token) })).status()).toBe(403);
    await page.screenshot({ path: info.outputPath('directory-only-export.png'), fullPage: true });
  } finally { expect(closeModuleFixture(f).active).toBe(0); }
});

test('final explicit boundaries: historical organization review and recruitment management stay independent', async ({ request }) => {
  const f = createModuleFixture();
  try {
    expect((await save(request, f, 'organization', ['organization_review'])).status()).toBe(200);
    let token = moduleSession(f, 'employee');
    expect((await request.get('/api/v1/departments/change-requests', { headers: auth(token) })).status()).toBe(200);
    expect((await request.patch(`/api/v1/departments/${f.departmentId}/structure`, { headers: auth(token), data: { name: '不得修改的虚构部门' } })).status()).toBe(403);
    expect((await request.get('/api/v1/talents', { headers: auth(token) })).status()).toBe(403);
    expect((await save(request, f, 'organization', [])).status()).toBe(200);
    expect((await save(request, f, 'recruitment', ['recruitment_manage'])).status()).toBe(200);
    token = moduleSession(f, 'employee');
    const list = await request.get('/api/v1/talents', { headers: auth(token) });
    expect(list.status()).toBe(200);
    const data = (await list.json()).data;
    const candidate = data.items[0];
    expect(candidate).toBeTruthy();
    expect((await request.get(`/api/v1/talents/${candidate.id}/delete-impact`, { headers: auth(token) })).status()).toBe(200);
    expect((await request.get('/api/v1/talents/export', { headers: auth(token) })).status()).toBe(403);
    expect((await save(request, f, 'recruitment', ['recruitment_edit'])).status()).toBe(200);
    token = moduleSession(f, 'employee');
    expect((await request.get(`/api/v1/talents/${candidate.id}/delete-impact`, { headers: auth(token) })).status()).toBe(403);
    expect((await save(request, f, 'recruitment', [])).status()).toBe(200);
    expect((await save(request, f, 'archives', ['employee_archive_view'])).status()).toBe(200);
    token = moduleSession(f, 'employee');
    expect((await request.get('/api/v1/users?needsMaintenance=true', { headers: auth(token) })).status()).toBe(200);
  } finally { expect(closeModuleFixture(f).active).toBe(0); }
});

test('module accordion: collapsed headers retain drafts and saved counts with readonly payroll summary', async ({ page }, info) => {
  test.setTimeout(120000);
  const f = createModuleFixture();
  const errors: string[] = [], uiPayrollWrites: string[] = [];
  page.on('pageerror', () => errors.push('pageerror'));
  try {
    await enableFictionalPayroll(page.request, f);
    const prepared = await page.request.post('/api/v1/payroll/grants', { headers: auth(f.actors.admin!.token), data: {
      userId: f.actors.employee!.id, subjectId: f.subjectIds[0], capabilities: ['payroll_view'], expectedUpdatedAt: null, reason: '仅虚构折叠界面只读汇总验收',
    } });
    expect(prepared.status()).toBe(201);
    page.on('request', request => { if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/v1/payroll/grants')) uiPayrollWrites.push(request.method()); });
    await login(page, f.actors.admin!.token);
    const dialog = await settings(page, f);
    await dialog.getByRole('tab', { name: '模块权限', exact: true }).click();
    const state = await projection(page.request, f);
    const header = (key: string) => dialog.getByTestId(`module-permissions-toggle-${key}`);
    const body = (key: string) => dialog.getByTestId(`module-permissions-body-${key}`);
    for (const key of [...keys, 'payroll']) {
      await expect(header(key)).toBeVisible(); await expect(header(key)).toHaveAttribute('aria-expanded', 'false');
      await expect(body(key)).toBeHidden();
      expect(await header(key).getAttribute('aria-controls')).toBe(await body(key).getAttribute('id'));
    }
    await expect(header('archives')).toContainText('已授权 0 项');
    await expect(header('payroll')).toContainText('已授权 1 家公司');
    await page.screenshot({ path: info.outputPath('01-module-headers-collapsed.png'), fullPage: true });
    const archive = state.modules.find(module => module.key === 'archives')!, recruitment = state.modules.find(module => module.key === 'recruitment')!;
    const archiveOption = archive.options.find(option => option.value === 'employee_archive_view')!;
    const recruitmentOption = recruitment.options.find(option => option.value === 'recruitment_view')!;
    await expandModule(dialog, 'archives'); await expandModule(dialog, 'recruitment');
    await expect(body('archives')).toBeVisible(); await expect(body('recruitment')).toBeVisible();
    const archiveCheckbox = body('archives').getByRole('checkbox', { name: checkboxName(archiveOption.label) });
    const recruitmentCheckbox = body('recruitment').getByRole('checkbox', { name: checkboxName(recruitmentOption.label) });
    await selectCheckbox(archiveCheckbox, true); await selectCheckbox(recruitmentCheckbox, true);
    await header('archives').click(); await expect(body('archives')).toBeHidden(); await expect(recruitmentCheckbox).toBeChecked();
    await expandModule(dialog, 'archives'); await expect(archiveCheckbox).toBeChecked();
    await header('recruitment').click(); await expandModule(dialog, 'recruitment'); await expect(recruitmentCheckbox).toBeChecked();
    await page.screenshot({ path: info.outputPath('02-multiple-modules-drafts-retained.png'), fullPage: true });
    const saving = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `${endpoint(f.actors.employee!.id)}/archives`);
    await body('archives').getByRole('button', { name: `保存${archive.label}权限`, exact: true }).click();
    expect((await saving).status()).toBe(200);
    await expect(header('archives')).toContainText('已授权 1 项');
    await expect(header('archives')).not.toContainText('未保存');
    await expect(header('recruitment')).toContainText('已授权 0 项'); await expect(header('recruitment')).toContainText('未保存');
    const saved = await projection(page.request, f);
    expect(saved.capabilities).toEqual(['employee_archive_view']); await expect(recruitmentCheckbox).toBeChecked();
    await header('archives').click(); await header('recruitment').click();
    await expandModule(dialog, 'payroll');
    await expect(body('payroll').getByTestId(`payroll-company-${f.subjectIds[0]}`).getByRole('checkbox', { name: checkboxName('工资查看') })).toBeChecked();
    await expect(body('payroll').getByTestId(`payroll-company-${f.subjectIds[1]}`).getByRole('checkbox', { name: checkboxName('工资查看') })).not.toBeChecked();
    await header('payroll').click(); await expect(header('payroll')).toContainText('已授权 1 家公司');
    await expect(body('payroll')).toBeHidden();
    expect(uiPayrollWrites).toEqual([]); expect(errors).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('03-saved-count-payroll-summary.png'), fullPage: true });
    await info.attach('accordion-proof', { body: JSON.stringify({ viewport: info.project.name, fixture: f.prefix, savedCapabilities: saved.capabilities, recruitmentDraftRetained: true, payrollCompanies: 1, browserErrors: errors.length, payrollUiWrites: uiPayrollWrites.length }), contentType: 'application/json' });
  } finally { expect(closeModuleFixture(f).active).toBe(0); }
});
