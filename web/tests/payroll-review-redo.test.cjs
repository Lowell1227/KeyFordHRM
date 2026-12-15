const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const flush = async () => { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
function release(more = {}) {
  return { id: 'release', subjectId: 'subject', kind: 'rule', ruleId: 'rule-draft', standardId: null, deductionId: null,
    status: 'pending', attempt: 3, parameterVersion: 1, submittedById: 'editor', reviewerId: 'manager',
    submittedBy: { name: '虚构经办' }, reviewer: { name: '虚构主管' }, snapshot: { effectiveFrom: '2037-01-01' }, ...more };
}
async function fixture(t, input = release()) {
  const file = path.resolve(__dirname, '../src/views/compensation/payroll/PayrollParameterReviewsView.vue');
  const descriptor = parse(fs.readFileSync(file, 'utf8')).descriptor;
  const script = compileScript(descriptor, { id: 'payroll-review-redo' }).content;
  const row = vue.ref(input), capabilities = vue.ref(['payroll_edit']), subjectId = vue.ref('subject');
  const auth = vue.reactive({ user: { id: 'editor', payrollAccess: { enabled: true, subjects: [{ id: subjectId, name: '虚构公司', capabilities }] } }, refreshPayrollAccess: async () => {} }), pushes = [], calls = [];
  const api = { parameterReleases: async () => [row.value], withdrawParameter: async (id, attempt, note) => {
    calls.push({ id, attempt, note }); row.value = { ...row.value, status: 'withdrawn' }; return row.value;
  } };
  const loaded = new Module(file, module); loaded.paths = Module._nodeModulePaths(path.dirname(file));
  const original = loaded.require.bind(loaded);
  function helper(filename) {
    const m = new Module(filename, module); m.paths = Module._nodeModulePaths(path.dirname(filename));
    const native = m.require.bind(m);
    m.require = id => id.startsWith('.') ? helper(path.resolve(path.dirname(filename), id + '.ts')) : native(id);
    m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
    return m.exports;
  }
  loaded.require = id => id === 'vue-router' ? { useRoute: () => ({ query: { releaseId: 'release', month: '2037-01' } }), useRouter: () => ({ push: target => pushes.push(target) }), onBeforeRouteLeave() {}, onBeforeRouteUpdate() {} }
    : id === '@/stores/auth.store' ? { useAuthStore: () => auth }

        : id === '@/api/payroll.api' ? { payrollApi: api, payrollError: async cause => cause.message }
          : id === 'element-plus' ? { ElMessageBox: {} }
            : id === './payroll-attendance-mappings' ? { attendanceTypeLabels: {} }
              : id === './payroll-workflow-presentation' ? { payrollTime: value => value }
                : id.endsWith('.vue') ? { default: { render: () => null } } : id.startsWith('.') ? helper(path.resolve(path.dirname(file), id + '.ts')) : original(id);
  loaded._compile(ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  const component = loaded.exports.default, setup = component.setup; let state;
  component.setup = (props, context) => { state = setup(props, context); return state; }; component.render = () => null;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp(component); app.mount({}); t.after(() => app.unmount()); await flush();
  return { state, row, capabilities, subjectId, auth, pushes, calls };
}
test('the original editor withdraws a pending request with its reason then returns to the same rule draft', async t => {
  const f = await fixture(t); assert.equal(f.state.mayWithdraw.value, true); assert.equal(f.state.redoTarget.value, undefined);
  await f.state.decide('withdraw'); assert.equal(f.calls.length, 0); assert.match(f.state.fieldError.value, /原因/);
  f.state.note.value = '虚构：公司选择需重新核对'; await f.state.decide('withdraw');
  assert.deepEqual(f.calls, [{ id: 'release', attempt: 3, note: '虚构：公司选择需重新核对' }]);
  assert.equal(f.state.selected.value.status, 'withdrawn'); assert.equal(f.state.mayWithdraw.value, false);
  f.state.returnToDraft(); assert.deepEqual(f.pushes, [{ path: '/payroll/standards', query: { subjectId: 'subject', month: '2037-01', draftId: 'rule-draft', tab: 'rules' } }]);
});
test('returned standard and deduction requests preserve the source draft without inventing a personal link', async t => {
  for (const [kind, ids, expected] of [
    ['standard', { standardId: 'standard-draft', ruleId: null }, { path: '/payroll/standards', query: { subjectId: 'subject', month: '2037-01', draftId: 'standard-draft', tab: 'standards' } }],
    ['deduction', { deductionId: 'deduction-draft', ruleId: null }, { path: '/payroll/deductions', query: { subjectId: 'subject', month: '2037-01', draftId: 'deduction-draft' } }],
  ]) {
    const f = await fixture(t, release({ kind, ...ids, status: 'returned' }));
    assert.equal(f.state.mayWithdraw.value, false); f.state.returnToDraft(); assert.deepEqual(f.pushes, [expected]); assert.deepEqual(f.calls, []);
  }
});
test('published or missing source drafts cannot be described as withdrawable or routed for redo', async t => {
  for (const row of [release({ status: 'approved' }), release({ status: 'withdrawn', ruleId: null }), release({ submittedById: 'other' }), release({ subjectId: 'other' })]) {
    const f = await fixture(t, row); assert.equal(f.state.mayWithdraw.value, false); assert.equal(f.state.redoTarget.value, undefined);
    f.state.returnToDraft(); await f.state.decide('withdraw'); assert.deepEqual(f.pushes, []); assert.deepEqual(f.calls, []);
  }
});
test('revocation, company changes and busy state stop late withdrawal or redo actions', async t => {
  const pending = await fixture(t); pending.state.note.value = '虚构撤回原因'; pending.capabilities.value = [];
  await pending.state.decide('withdraw'); assert.deepEqual(pending.calls, []);
  const f = await fixture(t, release({ status: 'withdrawn' }));
  f.state.busy.value = true; f.state.returnToDraft(); assert.deepEqual(f.pushes, []);
  f.state.busy.value = false; f.subjectId.value = 'other'; f.state.returnToDraft(); assert.deepEqual(f.pushes, []);
  f.subjectId.value = 'subject'; f.capabilities.value = []; f.state.returnToDraft(); assert.deepEqual(f.pushes, []);
});
