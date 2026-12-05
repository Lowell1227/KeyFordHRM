const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const turn = () => new Promise(resolve => setImmediate(resolve));
function mount(t, read) {
  const file = path.resolve(__dirname, '../src/views/system/ConfigurationHistoryPanel.vue');
  const m = new Module(file, module); m.paths = Module._nodeModulePaths(path.dirname(file));
  const original = m.require.bind(m);
  m.require = name => name === 'vue' ? vue : name === '@/api/system-configuration.api' ? { systemConfigurationApi: { history: read } } : original(name);
  m._compile(ts.transpileModule(compileScript(parse(fs.readFileSync(file, 'utf8')).descriptor, { id: 'configuration-history' }).content,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const props = vue.reactive({ setting: 'ai-resume', revision: 1, appliedRevision: 1 });
  let state;
  const app = renderer.createApp({ setup() { state = m.exports.default.setup(props, { expose() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount()); return { state, props, app };
}
test('configuration history is read only after expanding and preserves pagination scope', async t => {
  const calls = []; const f = mount(t, async (id, page) => { calls.push([id, page]); return { items: [], total: 25, page, pageSize: 20 }; });
  await turn(); assert.equal(calls.length, 0);
  f.state.opened.value = true; await turn();
  await f.state.load(2); assert.deepEqual(calls, [['ai-resume', 1], ['ai-resume', 2]]);
  assert.equal(f.state.result.value.page, 2);
});
test('a delayed old configuration cannot reappear after switching the selected configuration', async t => {
  let resolveOld;
  const f = mount(t, async id => id === 'ai-resume' ? new Promise(resolve => { resolveOld = resolve; }) : { items: [], total: 0, page: 1, pageSize: 20 });
  f.state.opened.value = true; await turn();
  f.props.setting = 'payroll-access'; await turn();
  resolveOld({ items: [{ id: 'old' }], total: 1, page: 1, pageSize: 20 }); await turn();
  assert.deepEqual(f.state.result.value.items, []);
});
test('history read failure is not an empty successful record list and can be retried', async t => {
  let fail = true;
  const f = mount(t, async () => { if (fail) throw Error('unavailable'); return { items: [], total: 0, page: 1, pageSize: 20 }; });
  f.state.opened.value = true; await turn();
  assert.match(f.state.error.value, /读取失败/); assert.equal(f.state.result.value, undefined);
  fail = false; await f.state.load(); assert.equal(f.state.error.value, ''); assert.equal(f.state.result.value.total, 0);
});
