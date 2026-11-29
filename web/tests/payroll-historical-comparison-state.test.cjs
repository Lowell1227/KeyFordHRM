const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), ts = require('typescript');
const vue = require('vue'), { parse, compileScript } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../src/views/compensation/payroll');
const flush = () => new Promise(resolve => setImmediate(resolve));
const file = path.join(root, 'PayrollHistoricalComparison.vue');
test('the evidence editor is embedded as a dedicated component', () => assert.equal(fs.existsSync(file), true));
function fixture(t) {
  const calls = [], emitted = [], row = { employeeId: 'F1', employeeName: 'Fictional', employeeNo: 'F01',
    result: { net: '83.00', socialInsurance: '10.00', housingFund: '5.00', incomeTax: '2.00' } };
  const data = { subjectId: 'S1', batchId: 'B1', month: '2026-10', batchVersion: 4, versionId: 'V1', calculationVersion: 1,
    netSnapshot: { rows: [row] }, comparison: null, summary: { total: 1, missing: 1, matched: 0, differences: 0, ready: false, revision: 0, hash: null }, canEdit: true, blockedReason: null };
  const api = { comparison: async () => data, save: async (_id, input) => { calls.push(structuredClone(input)); throw { response: { status: 409 }, message: 'Changed version' }; } };
  const dependencies = { '@/api/payroll-reconciliation.api': { payrollReconciliationApi: api }, '@/api/payroll.api': { payrollError: async e => e.message },
    'element-plus': { ElMessageBox: { confirm: async () => undefined } }, '@element-plus/icons-vue': {} };
  function load(file) {
    const m = new Module(file, module); m.paths = module.paths; const original = m.require.bind(m);
    m.require = name => Object.hasOwn(dependencies, name) ? dependencies[name] : name.startsWith('./') ? load(path.resolve(root, `${name}.ts`)) : original(name);
    const text = fs.readFileSync(file, 'utf8'), source = file.endsWith('.vue') ? compileScript(parse(text).descriptor, { id: file }).content : text;
    m._compile(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, file);
    return m.exports;
  }
  const component = load(file).default, props = vue.reactive({ batchId: 'B1', subjectId: 'S1', readonly: false }); let state;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ setup() { state = component.setup(props, { expose() {}, emit: (...event) => emitted.push(event) }); return () => null; } });
  app.mount({}); t.after(() => app.unmount());
  return { api, props, calls, emitted, get state() { return state; } };
}
test('409 preserves the exact draft and request ID for retries; 403 disables further writes', async t => {
  const f = fixture(t); await flush(); f.state.reason.value = 'F-REASON';
  f.state.rows.value[0].incomeTax = '0'; const before = JSON.stringify(f.state.rows.value);
  await f.state.save(); assert.equal(JSON.stringify(f.state.rows.value), before); assert.equal(f.state.error.value, 'Changed version');
  await f.state.save(); assert.deepEqual(f.calls[0], f.calls[1]);
  f.api.save = async () => { throw { response: { status: 403 }, message: 'Revoked grant' }; };
  await f.state.save(); assert.equal(f.state.forbidden.value, true); assert.equal(f.state.canEdit.value, false);
  f.api.save = async () => { assert.fail('must not write after revocation'); }; await f.state.save();
  assert.equal(f.emitted.at(-1)[1].ready, false);
});
test('a late response cannot populate a different subject or batch', async t => {
  const f = fixture(t); await flush(); let finish;
  f.api.comparison = () => new Promise(resolve => { finish = resolve; }); const pending = f.state.load();
  f.props.subjectId = 'S2'; f.props.batchId = ''; await flush();
  finish({ subjectId: 'S1', batchId: 'B1' }); await pending;
  assert.equal(f.state.data.value, undefined); assert.equal(f.state.rows.value.length, 0);
});
