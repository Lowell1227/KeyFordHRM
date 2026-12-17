const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const flush = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); await vue.nextTick(); } };
function component(t, name, api, props = { userId: 'target' }) {
  const filename = path.resolve(__dirname, '../src/views/admin/components', name);
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'));
  const script = compileScript(descriptor, { id: name });
  const auth = vue.reactive({ user: { id: 'admin', sysRole: 'system_admin', loginMode: 'formal' }, token: 'session' });
  const compiled = new Module(filename, module);
  const dependencies = { '@/stores/auth.store': { useAuthStore: () => auth }, '@/api/users.api': { usersApi: api },
    '@/api/payroll-grants.api': { payrollGrantsApi: api }, '@/types/payroll-grants.types': { payrollGrantLabels: { payroll_view: '工资查看', payroll_edit: '工资核算维护' } } };
  compiled.require = id => id in dependencies ? dependencies[id] : id.endsWith('.vue') ? { default: { name: path.basename(id, '.vue') } } : require(id);
  compiled._compile(ts.transpileModule(script.content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
  let state; const events = [];
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const liveProps = vue.reactive(props);
  const app = renderer.createApp({ setup() { state = compiled.exports.default.setup(liveProps, { expose() {}, emit: (...args) => events.push(args) }); return () => null; } });
  app.mount({}); t.after(() => app.unmount());
  const template = compileTemplate({ source: descriptor.template.content, filename, id: name, compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  const rendered = new Module(filename, module);
  rendered.require = () => ({ ...vue, resolveComponent: name => ({ name }), resolveDirective: () => ({}), withDirectives: (node, bindings) => Object.assign(node, { testDirectives: bindings }) });
  rendered._compile(ts.transpileModule(template.code, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, filename);
  const setup = vue.proxyRefs(state);
  const hidden = node => node?.testDirectives?.some(([directive, value]) => directive === vue.vShow && !value);
  const text = node => Array.isArray(node) ? node.map(text).join('') : typeof node === 'string' ? node : hidden(node) ? '' : node?.default ? text(node.default()) : node?.children ? text(node.children) : '';
  const render = () => rendered.exports.render(setup, [], liveProps, setup, {}, {});
  const descendants = node => Array.isArray(node) ? node.flatMap(descendants) : node && typeof node === 'object' ? [node, ...descendants(node.children?.default ? node.children.default() : node.children)] : [];
  const header = key => descendants(render()).find(node => node.props?.['data-testid'] === `module-permissions-toggle-${key}`);
  const panel = key => descendants(render()).find(node => node.props?.['data-testid'] === `module-permissions-body-${key}`);
  return { state, auth, props: liveProps, events, render, header, panel, hidden, text: () => text(render()) };
}
const modules = ['archives', 'lifecycle', 'organization', 'recruitment', 'performance', 'accounts'].map((key, i) => ({ key, label: ['档案与合同', '入离职与转正', '组织基础', '招聘', '绩效', '员工账号'][i], scope: '按现有数据范围', options: [{ value: key + '_cap', label: key + '操作', description: '虚构能力说明' }] }));
const projection = (version = 1, capabilities = []) => ({ version, capabilities, modules });
test('actual module SFC renders every module including zero grants, with payroll and separate system identity', async t => {
  const view = component(t, 'ModulePermissionsPanel.vue', { getModulePermissions: async () => projection() }); await flush();
  for (const item of modules) assert.ok(view.text().includes(item.label), item.label);
  assert.ok(view.text().includes('考勤与薪酬'));
  assert.ok(view.header('archives'), 'module header is a real control');
  view.header('archives').props.onClick();
  assert.ok(view.text().includes('来源'));
  assert.equal(view.state.canManage.value, true);
});
test('module saves only its own selected capabilities while retaining another module draft', async t => {
  const calls = []; const view = component(t, 'ModulePermissionsPanel.vue', { getModulePermissions: async () => projection(), updateModulePermissions: async (...args) => { calls.push(args); return projection(2, ['archives_cap']); } }); await flush();
  view.state.drafts.value.archives = ['archives_cap']; view.state.drafts.value.recruitment = ['recruitment_cap'];
  await view.state.saveModule('archives');
  assert.deepEqual(calls, [['target', 'archives', { capabilities: ['archives_cap'], version: 1 }]]);
  assert.deepEqual(view.state.drafts.value.recruitment, ['recruitment_cap']);
  assert.equal(view.state.changed('archives'), false); assert.equal(view.state.changed('recruitment'), true);
});
test('409 keeps module input and requires explicit refresh preserving draft before retry', async t => {
  let count = 0; const calls = []; const view = component(t, 'ModulePermissionsPanel.vue', { getModulePermissions: async () => projection(++count), updateModulePermissions: async (...args) => { calls.push(args); throw { response: { status: 409 } }; } }); await flush();
  view.state.drafts.value.archives = ['archives_cap']; await view.state.saveModule('archives');
  assert.deepEqual(view.state.drafts.value.archives, ['archives_cap']); assert.ok(view.state.errors.value.archives.includes('已保留'));
  await view.state.refreshKeepingDrafts(); assert.deepEqual(view.state.drafts.value.archives, ['archives_cap']);
  await view.state.saveModule('archives'); assert.equal(calls[1][2].version, 2);
});
test('failed module save preserves input; test login and stale identity cannot submit', async t => {
  let calls = 0; const view = component(t, 'ModulePermissionsPanel.vue', { getModulePermissions: async () => projection(), updateModulePermissions: async () => { calls++; throw Error('offline'); } }); await flush();
  view.state.drafts.value.archives = ['archives_cap']; await view.state.saveModule('archives'); assert.deepEqual(view.state.drafts.value.archives, ['archives_cap']);
  view.auth.user.loginMode = 'test'; await view.state.saveModule('archives'); assert.equal(calls, 1);
});
const row = { id: 'grant1', userId: 'target', subjectId: 'a', capabilities: ['payroll_view'], revokedAt: null, updatedAt: 'v1', createdAt: 'v0', user: { id: 'target', name: '虚构员工' }, subject: { id: 'a', name: '虚构甲公司' } };
const options = { users: [{ id: 'target' }], subjects: [{ id: 'a', name: '虚构甲公司' }, { id: 'b', name: '虚构乙公司' }], capabilities: ['payroll_view', 'payroll_edit'] };
test('person payroll SFC uses original company grant API, updatedAt and reason without widening scope', async t => {
  const calls = []; const view = component(t, 'EmployeePayrollPermissions.vue', { list: async () => [row], options: async () => options, save: async body => { calls.push(body); return { ...row, capabilities: body.capabilities, updatedAt: 'v2' }; } }); await flush();
  assert.ok(view.text().includes('虚构甲公司')); assert.ok(view.text().includes('虚构乙公司'));
  view.state.drafts.value.a = ['payroll_view', 'payroll_edit']; view.state.reasons.value.a = '虚构授权依据'; await view.state.saveCompany('a');
  assert.deepEqual(calls, [{ userId: 'target', subjectId: 'a', capabilities: ['payroll_view', 'payroll_edit'], expectedUpdatedAt: 'v1', reason: '虚构授权依据' }]);
});
test('clearing payroll rights revokes same grant and failure keeps drafts and reason', async t => {
  const calls = []; const view = component(t, 'EmployeePayrollPermissions.vue', { list: async () => [row], options: async () => options, revoke: async (...args) => { calls.push(args); throw { response: { status: 409 } }; } }); await flush();
  view.state.drafts.value.a = []; view.state.reasons.value.a = '虚构撤销依据'; await view.state.saveCompany('a');
  assert.deepEqual(calls, [['grant1', 'v1', '虚构撤销依据']]); assert.deepEqual(view.state.drafts.value.a, []); assert.equal(view.state.reasons.value.a, '虚构撤销依据');
});

function personnel(t, user, usersApi = {}, archiveApi = {}) {
  const filename = path.resolve(__dirname, '../src/views/admin/UserManageView.vue');
  const descriptor = parse(fs.readFileSync(filename, 'utf8')).descriptor;
  const script = compileScript(descriptor, { id: 'personnel' });
  const auth = vue.reactive({ user, token: 'formal' });
  const permissionsFile = path.resolve(__dirname, '../src/utils/module-permissions.ts');
  const permissions = new Module(permissionsFile, module);
  permissions._compile(ts.transpileModule(fs.readFileSync(permissionsFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, permissionsFile);
  const dependencies = {
    vue: { ...vue, onMounted() {}, onBeforeUnmount() {} },
    'vue-router': { useRoute: () => ({ query: {} }), useRouter: () => ({ replace() {}, push() {} }), onBeforeRouteLeave() {}, onBeforeRouteUpdate() {} },
    'element-plus': { ElMessage: { success() {}, error() {}, warning() {}, info() {} }, ElMessageBox: { confirm: async () => { throw 'cancel'; } } },
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/utils/module-permissions': permissions.exports,
    '@/api/users.api': { usersApi }, '@/api/employee-archives.api': { employeeArchivesApi: archiveApi },
    '@/utils/organization-relations': { isTopLevelDepartmentLeader: () => false },
    '@/utils/employee-lifecycle': { isPersonnelLifecycleRequest: request => !!request.intakeType },
  };
  const compiled = new Module(filename, module);
  compiled.require = id => id in dependencies ? dependencies[id] : id.endsWith('.vue') ? { default: { name: path.basename(id, '.vue') } } : id.startsWith('.') || id.startsWith('@/') ? {} : require(id);
  compiled._compile(ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
  let state;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ setup() { state = compiled.exports.default.setup({ mode: 'users' }, { expose() {}, emit() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount());
  assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename, id: 'personnel', compilerOptions: { bindingMetadata: script.bindings } }).errors, []);
  return { state, auth };
}
test('personnel SFC uses explicit module capabilities, keeping ordinary employee role and separate contract/lifecycle/export', t => {
  const { state, auth } = personnel(t, { id: 'operator', sysRole: 'employee', hrCapabilities: ['employee_contract_manage'] });
  assert.equal(state.canManageContracts.value, true); assert.equal(state.canViewArchive.value, true);
  assert.equal(state.canEditArchive.value, false); assert.equal(state.canManageLifecycle.value, false); assert.equal(state.canExportRoster.value, false);
  auth.user.hrCapabilities = ['employee_directory_export'];
  assert.equal(state.canExportRoster.value, true); assert.equal(state.canViewArchive.value, false);
  assert.equal(state.canManageLifecycle.value, false); assert.equal(state.canManageContracts.value, false);
  auth.user.hrCapabilities = ['employee_lifecycle_manage'];
  assert.equal(state.canManageLifecycle.value, true); assert.equal(state.canViewArchive.value, false); assert.equal(state.canManageContracts.value, false);
  auth.user.sysRole = 'hr'; auth.user.hrCapabilities = [];
  assert.equal(state.canEditArchive.value, false); assert.equal(state.canManageLifecycle.value, false);
  auth.user.hrCapabilities = ['organization_edit'];
  assert.equal(state.canEditOrganization.value, true); assert.equal(state.canReviewDepartmentChanges.value, false);
  auth.user.hrCapabilities = ['organization_review'];
  assert.equal(state.canEditOrganization.value, false); assert.equal(state.canReviewDepartmentChanges.value, true);
  assert.equal(state.visibleProcessingCategoryOptions.value.some(option => option.value === 'reviews'), true);
  assert.equal(state.visibleProcessingCategoryOptions.value.some(option => option.value === 'applications'), false);
});
test('advanced identity save does not overwrite independently saved module capabilities', async t => {
  const calls = []; const { state } = personnel(t, { id: 'admin', sysRole: 'system_admin', loginMode: 'formal' }, { updateSettings: async (...args) => { calls.push(args); }, findAll: async () => ({ items: [], total: 0 }) });
  state.personSettingsDialog.value = { ...state.personSettingsDialog.value, userId: 'target', sysRole: 'system_admin', originalSysRole: 'employee' };
  await state.confirmPersonSettings(); assert.deepEqual(calls, [['target', { sysRole: 'system_admin' }]]);
});
test('personnel close keeps all module inputs when administrator chooses continue editing', async t => {
  const { state } = personnel(t, { id: 'admin', sysRole: 'system_admin', loginMode: 'formal' });
  state.personSettingsDialog.value.visible = true; state.moduleFormDirty.value = true;
  await state.closePersonSettings(); assert.equal(state.personSettingsDialog.value.visible, true);
});
test('lifecycle-only personnel uses minimal lifecycle profile for resignation, never full archive', async t => {
  const calls = []; const { state } = personnel(t, { id: 'operator', sysRole: 'employee', hrCapabilities: ['employee_lifecycle_manage'] }, {}, {
    getArchive: async () => { throw Error('full archive forbidden'); }, getLifecycleProfile: async id => { calls.push(id); return { id, currentEmployment: {} }; },
  });
  await state.openResignation({ id: 'fictional' }); assert.deepEqual(calls, ['fictional']); assert.equal(state.employmentRecordDrawerVisible.value, true);
});
test('inactive company metadata cannot be overridden by an older available-company response', async t => {
  const calls = []; const inactiveRow = { ...row, subject: { ...row.subject, isActive: false } };
  const view = component(t, 'EmployeePayrollPermissions.vue', { list: async () => [inactiveRow], options: async () => options, save: async body => { calls.push(body); } }); await flush();
  view.state.drafts.value.a = ['payroll_view', 'payroll_edit']; view.state.reasons.value.a = '虚构依据';
  await view.state.saveCompany('a'); assert.equal(calls.length, 0);
});

test('all seven module headers are visible and collapsed by default, with saved counts and ARIA controls', async t => {
  const view = component(t, 'ModulePermissionsPanel.vue', { getModulePermissions: async () => projection(1, ['archives_cap']) }); await flush();
  for (const key of [...modules.map(item => item.key), 'payroll']) {
    const header = view.header(key), panel = view.panel(key);
    assert.ok(header, key); assert.equal(header.type, 'button');
    assert.equal(header.props['aria-expanded'], false, key);
    assert.equal(header.props['aria-controls'], panel.props.id, key);
    assert.equal(view.hidden(panel), true, key);
  }
  assert.ok(view.text().includes('已授权 1 项'));
  assert.ok(view.text().includes('已授权 0 项'));
  assert.ok(!view.text().includes('来源'), 'scope and source stay inside collapsed content');
});
test('header controls preserve module drafts through repeated collapse, expansion and saving in progress', async t => {
  let finish; const calls = [];
  const view = component(t, 'ModulePermissionsPanel.vue', { getModulePermissions: async () => projection(), updateModulePermissions: (...args) => { calls.push(args); return new Promise(resolve => { finish = resolve; }); } }); await flush();
  view.header('archives').props.onClick(); await flush(); assert.equal(view.hidden(view.panel('archives')), false);
  view.state.drafts.value.archives = ['archives_cap']; view.state.drafts.value.recruitment = ['recruitment_cap'];
  view.header('archives').props.onClick(); view.header('recruitment').props.onClick(); await flush();
  assert.equal(view.hidden(view.panel('archives')), true); assert.deepEqual(view.state.drafts.value.archives, ['archives_cap']);
  const pending = view.state.saveModule('archives'); await flush();
  view.header('archives').props.onClick(); view.header('archives').props.onClick();
  assert.deepEqual(view.state.drafts.value.archives, ['archives_cap']);
  finish(projection(2, ['archives_cap'])); await pending;
  assert.deepEqual(calls, [['target', 'archives', { capabilities: ['archives_cap'], version: 1 }]]);
  assert.deepEqual(view.state.drafts.value.recruitment, ['recruitment_cap']);
  assert.equal(view.header('archives').props['aria-expanded'], false);
  assert.equal(view.state.changed('archives'), false);
});
test('payroll remains mounted while folded and header distinguishes loading from saved authorization summary', async t => {
  const view = component(t, 'ModulePermissionsPanel.vue', { getModulePermissions: async () => projection() }); await flush();
  assert.ok(view.text().includes('读取中'));
  const payrollChild = () => view.panel('payroll').children.find(node => node.type?.name === 'EmployeePayrollPermissions');
  assert.ok(payrollChild());
  payrollChild().props.onSummary({ ready: true, loading: false, grantedCompanies: 2 }); await flush();
  assert.ok(view.text().includes('已授权 2 家公司'));
  payrollChild().props.onDirty(true); view.header('payroll').props.onClick(); view.header('payroll').props.onClick(); await flush();
  assert.equal(view.hidden(view.panel('payroll')), true); assert.ok(payrollChild()); assert.equal(view.state.payrollDirty.value, true);
  assert.ok(view.text().includes('未保存'));
});
test('payroll summary comes from loaded baseline and never treats pending choices as granted companies', async t => {
  let reads = 0;
  const view = component(t, 'EmployeePayrollPermissions.vue', { list: async () => { reads++; return [row, { ...row, id: 'revoked', subjectId: 'b', revokedAt: 'v0' }]; }, options: async () => options, save: async body => ({ ...row, id: 'new-b', subjectId: 'b', subject: options.subjects[1], capabilities: body.capabilities }) });
  assert.ok(view.events.some(([name, value]) => name === 'summary' && !value.ready)); await flush();
  const summary = () => view.events.filter(([name]) => name === 'summary').at(-1)[1];
  assert.deepEqual(summary(), { ready: true, loading: false, grantedCompanies: 1 });
  view.state.drafts.value.b = ['payroll_edit']; await flush();
  assert.equal(summary().grantedCompanies, 1);
  view.state.reasons.value.b = '虚构授权依据'; await view.state.saveCompany('b'); await flush();
  assert.equal(summary().grantedCompanies, 2);
  assert.equal(reads, 1, 'summary uses the saved baseline without an extra list request');
});
