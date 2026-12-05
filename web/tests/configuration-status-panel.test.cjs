const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const directory = path.join(__dirname, '../src/views/system');
function load(file, dependencies = {}) {
  const m = new Module(file, module); m.paths = Module._nodeModulePaths(path.dirname(file));
  const original = m.require.bind(m);
  m.require = id => id in dependencies ? dependencies[id] : original(id);
  const source = fs.readFileSync(file, 'utf8');
  const code = file.endsWith('.vue') ? compileScript(parse(source).descriptor, { id: file }).content : source;
  m._compile(ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
function mount(t, read, role = 'system_admin') {
  const auth = vue.reactive({ user: { id: 'fictional-admin-a', sysRole: role } }), route = vue.reactive({ query: {} }), calls = [];
  const component = load(path.join(directory, 'ConfigurationStatusPanel.vue'), {
    vue, 'element-plus': {}, 'vue-router': { useRoute: () => route },
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/api/system-configuration.api': { getConfigurationStatus: () => { calls.push(auth.user.id); return read(); } },
    '@/components/common/ConfigurationLink.vue': {},
    '@/router/configuration-targets': load(path.join(directory, '../../router/configuration-targets.ts')),
    './configuration-status-presentation': load(path.join(directory, 'configuration-status-presentation.ts')),
  }).default;
  const renderer = vue.createRenderer({ createComment: () => ({}), insert() {}, remove() {},
    createElement: () => ({}), createText: () => ({}), setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  let state;
  const app = renderer.createApp({ setup() { state = component.setup({}, { expose() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount());
  return { state, auth, route, calls, unmount: () => app.unmount() };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; }
const status = (extra = {}) => ({ id: 'payroll-access', fields: [], enabled: false,
  verification: 'untested', verifiedAt: null, revision: 0, appliedRevision: 0, ...extra });

test('B panel discards a former admin response after switching accounts and respects HR visibility', async t => {
  const old = deferred(), latest = deferred(); let attempt = 0;
  const view = mount(t, () => ++attempt === 1 ? old.promise : latest.promise);
  assert.deepEqual(view.calls, ['fictional-admin-a']);
  view.auth.user = { id: 'fictional-hr', sysRole: 'hr' }; await flush();
  old.resolve([status({ enabled: true })]); await flush();
  assert.deepEqual(view.state.rows.value, []);
  assert.equal(view.state.loading.value, false);
  await view.state.load(); assert.equal(view.calls.length, 1);
  view.auth.user = { id: 'fictional-admin-b', sysRole: 'system_admin' }; await flush();
  assert.equal(view.state.loading.value, true);
  latest.resolve([status()]); await flush();
  assert.equal(view.state.rows.value[0].enabled, false);
  assert.deepEqual(view.calls, ['fictional-admin-a', 'fictional-admin-b']);
});

test('B panel configuration query changes reset filters and focus the selected row', async t => {
  const originalDocument = global.document, focused = [];
  global.document = { getElementById: id => ({ scrollIntoView: () => focused.push(id) }) };
  t.after(() => { global.document = originalDocument; });
  const view = mount(t, async () => [status()]); await flush();
  view.state.filter.value = 'pending'; view.state.keyword.value = '不匹配';
  view.route.query = { configuration: 'payroll-access' }; await flush();
  assert.equal(view.state.filter.value, 'all'); assert.equal(view.state.keyword.value, '');
  assert.equal(view.state.display.value[0].rows[0].id, 'payroll-access');
  assert.deepEqual(focused, ['config-payroll-access']);
});

test('B panel treats malformed fields as a failed read and can recover explicitly', async t => {
  let value = [status({ fields: [{ label: 'bad', state: 'toString' }] })];
  const view = mount(t, async () => value); await flush();
  assert.equal(view.state.failed.value, true);
  assert.deepEqual(view.state.rows.value, []);
  value = [status()]; await view.state.load();
  assert.equal(view.state.failed.value, false); assert.equal(view.state.rows.value.length, 1);
});

test('B panel unmount invalidates pending reads and never starts new ones', async t => {
  const pending = deferred(); const view = mount(t, () => pending.promise);
  view.unmount(); pending.resolve([status()]); await flush();
  assert.deepEqual(view.state.rows.value, []);
  await view.state.load(); assert.equal(view.calls.length, 1);
});
