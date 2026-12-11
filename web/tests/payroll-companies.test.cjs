const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const filename = path.resolve(__dirname, '../src/views/compensation/payroll/PayrollCompaniesProgress.vue');
const flush = async () => { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const summary = (subjectId, month) => ({ subjectId, month, steps: [{ key: 'standards', label: '工资资料', status: 'blocked', handler: '虚构经办', detail: '待审核资料', count: 2, to: null }], blockedReasons: ['资料待审核'], nextAction: null });

function fixture(t, read = async (id, month) => summary(id, month)) {
  assert.ok(fs.existsSync(filename), 'multi-company payroll progress must exist');
  const calls = [], selections = [], auth = vue.reactive({ token: 'fictional', user: { id: 'fictional-editor' } });
  const deps = { '@/stores/auth.store': { useAuthStore: () => auth }, '@/api/payroll.api': { payrollError: async error => error.message },
    '@/api/payroll-monthly.api': { payrollMonthlyApi: { monthly: async (id, month) => { calls.push([id, month]); return read(id, month); } } } };
  const m = new Module(filename, module); m.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = m.require.bind(m); m.require = id => deps[id] || original(id);
  const script = compileScript(parse(fs.readFileSync(filename, 'utf8')).descriptor, { id: filename }).content;
  m._compile(ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
  const component = m.exports.default, setup = component.setup; let state;
  component.setup = (props, ctx) => { state = setup(props, ctx); return state; }; component.render = () => null;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const props = vue.reactive({ subjects: ['a', 'b', 'c', 'd'].map(id => ({ id, name: `虚构公司${id}`, capabilities: ['payroll_edit'] })), month: '2026-10', selected: 'a', refreshKey: 0, suspended: false, current: undefined });
  const app = renderer.createApp({ setup: () => () => vue.h(component, { ...props, onSelect: id => selections.push(id) }) });
  app.mount({}); t.after(() => app.unmount());
  return { calls, props, auth, selections, get state() { return state; } };
}

test('all authorized companies load together for the same natural month', async t => {
  const f = fixture(t); await flush();
  assert.deepEqual(f.calls, ['a', 'b', 'c', 'd'].map(id => [id, '2026-10']));
  assert.equal(f.state.rows.value.length, 4);
  assert.ok(f.state.rows.value.every(row => row.state === 'ready'));
});

test('one company failure stays unknown without hiding the other companies', async t => {
  const f = fixture(t, async (id, month) => { if (id === 'b') throw new Error('读取失败'); return summary(id, month); }); await flush();
  assert.equal(f.state.rows.value.find(row => row.id === 'b').state, 'error');
  assert.equal(f.state.rows.value.filter(row => row.state === 'ready').length, 3);
});

test('changing month clears old results before a late response can apply', async t => {
  const old = deferred(); const f = fixture(t, async (id, month) => month === '2026-10' ? old.promise : summary(id, month));
  await flush(); f.props.month = '2026-11'; await flush();
  old.resolve(summary('a', '2026-10')); await flush();
  assert.ok(f.state.rows.value.every(row => row.summary?.month === '2026-11'));
});

test('revoked company results and row actions disappear immediately', async t => {
  const f = fixture(t); await flush(); f.props.subjects = f.props.subjects.filter(row => row.id !== 'b'); await flush();
  assert.equal(f.state.rows.value.some(row => row.id === 'b'), false);
  f.state.selectCompany('b'); assert.deepEqual(f.selections, []);
  f.state.selectCompany('c'); assert.deepEqual(f.selections, ['c']);
});

test('mismatched response cannot be displayed as another company progress', async t => {
  const f = fixture(t, async (_id, month) => summary('unrelated', month)); await flush();
  assert.ok(f.state.rows.value.every(row => row.state === 'error' && !row.summary));
});

test('starting an authorization refresh clears results and rejects the old in-flight response', async t => {
  const old = deferred(); const f = fixture(t, async (id, month) => id === 'b' ? old.promise : summary(id, month));
  await flush(); f.props.suspended = true; await flush();
  assert.deepEqual(f.state.rows.value, []);
  old.resolve(summary('b', '2026-10')); await flush();
  assert.deepEqual(f.state.rows.value, []);
  f.state.selectCompany('a'); assert.deepEqual(f.selections, []);
  f.props.subjects = f.props.subjects.filter(row => row.id !== 'b'); f.props.suspended = false; await flush();
  assert.equal(f.state.rows.value.length, 3);
});

test('stage, detail and handler describe the same blocking step', async t => {
  const f = fixture(t, async (id, month) => ({ ...summary(id, month), steps: [
    { key: 'roster', label: '名单核对', status: 'pending', handler: '虚构名单经办', detail: '请核对名单' },
    { key: 'attendance', label: '考勤核对', status: 'blocked', handler: '虚构封账人', detail: '考勤来源不完整' },
  ] })); await flush();
  assert.equal(f.state.companies.value[0].stage, '考勤核对');
  assert.equal(f.state.companies.value[0].detail, '考勤来源不完整');
  assert.equal(f.state.companies.value[0].handler, '虚构封账人');
});
