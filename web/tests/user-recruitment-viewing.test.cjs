const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const { loadSource } = require('./module-permissions-loader.cjs');
const { PERMISSION_MODULES } = loadSource(path.resolve(__dirname, '../../api/src/auth/module-permission-catalog.ts'));
const { maintainedHrCapabilities } = loadSource('utils/business-permissions.ts');
const { hasModuleCapability } = loadSource('utils/module-permissions.ts');
const recruitment = PERMISSION_MODULES.find(module => module.key === 'recruitment');
const recruitmentKeys = new Set(recruitment.options.map(option => option.value));
const flush = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); await vue.nextTick(); } };

// Real panel setup, reactive state and compiled template. Only its HTTP boundary is synthetic.
async function fixture(t, capabilities = []) {
  const filename = path.resolve(__dirname, '../src/views/admin/components/ModulePermissionsPanel.vue');
  const descriptor = parse(fs.readFileSync(filename, 'utf8')).descriptor;
  const script = compileScript(descriptor, { id: 'recruitment-grants' });
  const writes = [], target = { id: 'fictional-employee', sysRole: 'employee' };
  let persisted = [...capabilities], version = 4;
  const projection = () => ({ version, capabilities: [...persisted], modules: PERMISSION_MODULES });
  const auth = vue.reactive({ user: { id: 'fictional-admin', sysRole: 'system_admin', loginMode: 'formal', isAssessorOnly: false }, token: 'fictional-session' });
  const usersApi = {
    getModulePermissions: async id => { assert.equal(id, target.id); return projection(); },
    updateModulePermissions: async (id, key, body) => {
      writes.push([id, key, { ...body, capabilities: [...body.capabilities] }]);
      assert.equal(id, target.id); assert.equal(key, 'recruitment'); assert.equal(body.version, version);
      assert.deepEqual(Object.keys(body).sort(), ['capabilities', 'version']);
      assert.equal(body.capabilities.every(value => recruitmentKeys.has(value)), true);
      persisted = [...persisted.filter(value => !recruitmentKeys.has(value)), ...body.capabilities]; version++;
      return projection();
    },
    updateSettings: async () => { assert.fail('Module grants must never use the role/settings bulk writer'); },
  };
  const compiled = new Module(filename, module); compiled.paths = module.paths;
  const dependencies = { '@/stores/auth.store': { useAuthStore: () => auth }, '@/api/users.api': { usersApi } };
  compiled.require = name => name in dependencies ? dependencies[name] : name.endsWith('.vue') ? { default: { name: path.basename(name, '.vue') } } : require(name);
  compiled._compile(ts.transpileModule(script.content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
  let state;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const props = vue.reactive({ userId: target.id });
  const app = renderer.createApp({ setup() { state = compiled.exports.default.setup(props, { expose() {}, emit() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount()); await flush();
  const template = compileTemplate({ source: descriptor.template.content, filename, id: 'recruitment-grants', compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  const rendered = new Module(filename, module);
  rendered.require = () => ({ ...vue, resolveComponent: name => ({ name }), resolveDirective: () => ({}), withDirectives: node => node });
  rendered._compile(ts.transpileModule(template.code, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, filename);
  const setup = vue.proxyRefs(state);
  const text = node => Array.isArray(node) ? node.map(text).join('') : typeof node === 'string' ? node : node?.default ? text(node.default()) : node?.children ? text(node.children) : '';
  return { state, auth, target, writes, persisted: () => [...persisted], text: () => text(rendered.exports.render(setup, [], props, setup, {}, {})) };
}

test('the real recruitment panel renders server viewing and editing options for standard employees', async t => {
  const f = await fixture(t);
  f.state.toggleModule('recruitment');
  assert.ok(f.text().includes(recruitment.options.find(option => option.value === 'recruitment_view').label));
  assert.ok(f.text().includes(recruitment.options.find(option => option.value === 'recruitment_edit').label));
  assert.ok(f.text().includes('保存招聘权限'));
});

test('an employee saves viewing independently without becoming HR or receiving hiring confirmation', async t => {
  const f = await fixture(t);
  f.state.drafts.value.recruitment = ['recruitment_view']; await f.state.saveModule('recruitment');
  assert.deepEqual(f.writes, [['fictional-employee', 'recruitment', { version: 4, capabilities: ['recruitment_view'] }]]);
  assert.equal(f.target.sysRole, 'employee'); assert.deepEqual(f.persisted(), ['recruitment_view']);
  assert.equal(hasModuleCapability({ ...f.target, hrCapabilities: f.persisted() }, 'talent_hiring_confirm'), false);
});

test('standard employee role retains previously maintained performance and hiring abilities', async t => {
  const original = ['talent_hiring_confirm', 'cycle_plan_edit', 'recruitment_view'];
  assert.deepEqual(maintainedHrCapabilities('employee', original), [...original].sort());
  const f = await fixture(t, original);
  f.state.drafts.value.recruitment = ['talent_hiring_confirm']; await f.state.saveModule('recruitment');
  assert.deepEqual(f.persisted().sort(), ['cycle_plan_edit', 'talent_hiring_confirm']);
  assert.equal(f.target.sysRole, 'employee');
});

test('revoking viewing preserves an existing independent hiring confirmation', async t => {
  const f = await fixture(t, ['recruitment_view', 'talent_hiring_confirm']);
  f.state.drafts.value.recruitment = ['talent_hiring_confirm']; await f.state.saveModule('recruitment');
  assert.deepEqual(f.writes[0][2].capabilities, ['talent_hiring_confirm']);
  assert.deepEqual(f.persisted(), ['talent_hiring_confirm']);
});

test('unchanged independent recruitment capabilities do not trigger an unnecessary save', async t => {
  const f = await fixture(t, ['recruitment_view', 'talent_hiring_confirm']);
  f.state.drafts.value.recruitment = ['talent_hiring_confirm', 'recruitment_view'];
  await f.state.saveModule('recruitment'); assert.deepEqual(f.writes, []);
});

test('a standard employee can receive editing without automatic management, export or hiring confirmation', async t => {
  const f = await fixture(t);
  f.state.drafts.value.recruitment = ['recruitment_edit']; await f.state.saveModule('recruitment');
  const subject = { ...f.target, hrCapabilities: f.persisted() };
  assert.equal(hasModuleCapability(subject, 'recruitment_edit'), true);
  assert.equal(hasModuleCapability(subject, 'recruitment_view'), true);
  for (const ability of ['recruitment_manage', 'recruitment_export', 'talent_hiring_confirm', 'employee_archive_edit']) assert.equal(hasModuleCapability(subject, ability), false, ability);
});

test('adding operating preserves explicitly selected viewing and hiring confirmation without changing role', async t => {
  const f = await fixture(t, ['recruitment_view', 'talent_hiring_confirm']);
  f.state.drafts.value.recruitment = ['recruitment_view', 'talent_hiring_confirm', 'recruitment_edit'];
  await f.state.saveModule('recruitment'); await f.state.saveModule('recruitment');
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.persisted().sort(), ['recruitment_edit', 'recruitment_view', 'talent_hiring_confirm']);
  assert.equal(f.target.sysRole, 'employee');
});

test('revoking explicit viewing preserves the existing operator and independent confirmer', async t => {
  const f = await fixture(t, ['recruitment_edit', 'recruitment_view', 'talent_hiring_confirm']);
  f.state.drafts.value.recruitment = ['recruitment_edit', 'talent_hiring_confirm']; await f.state.saveModule('recruitment');
  assert.deepEqual(f.persisted().sort(), ['recruitment_edit', 'talent_hiring_confirm']);
  assert.equal(hasModuleCapability({ ...f.target, hrCapabilities: f.persisted() }, 'recruitment_view'), true);
});

test('saving recruitment preserves other module grants and their unsaved drafts', async t => {
  const f = await fixture(t, ['cycle_plan_edit', 'employee_archive_review']);
  f.state.drafts.value.archives = ['employee_archive_edit'];
  f.state.drafts.value.recruitment = ['recruitment_edit']; await f.state.saveModule('recruitment');
  assert.deepEqual(f.writes[0][2].capabilities, ['recruitment_edit']);
  assert.deepEqual(f.persisted().sort(), ['cycle_plan_edit', 'employee_archive_review', 'recruitment_edit']);
  assert.deepEqual(f.state.drafts.value.archives, ['employee_archive_edit']);
  assert.equal(f.state.changed('archives'), true); assert.equal(f.state.changed('recruitment'), false);
});

test('test login, non-administrator and mixed assessor cannot assign an employee recruitment capability', async t => {
  for (const change of [{ loginMode: 'test' }, { sysRole: 'employee' }, { isAssessorOnly: true }]) {
    const f = await fixture(t); Object.assign(f.auth.user, change); await flush();
    f.state.drafts.value.recruitment = ['recruitment_edit']; await f.state.saveModule('recruitment');
    assert.deepEqual(f.writes, []);
  }
});
