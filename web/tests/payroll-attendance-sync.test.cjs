const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
function load() {
  const filename = path.resolve(__dirname, '../src/views/compensation/payroll/payroll-attendance-review.ts'), m = new Module(filename, module);
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
  return m.exports;
}
test('sync progress counts person-days once, separates unvisited fetch work from review, and retains exact dates', () => {
  const { attendanceSyncProgress, attendanceSyncDays } = load();
  const job = { totalCells: 12, completedCells: 8, pendingCells: 3, issues: [
    { code: 'DAY_COVERAGE_MISSING', message: 'Missing source', employeeId: 'a', workDate: '2035-11-02', kind: 'fetch' },
    { code: 'QUERY_COVERAGE_INCOMPLETE', message: 'Incomplete', employeeId: 'a', workDate: '2035-11-02', kind: 'fetch' },
    { code: 'MISSING_PUNCH', message: 'Unconfirmed punch', employeeId: 'a', workDate: '2035-11-03', kind: 'review' },
    { code: 'NORMAL_COVERAGE_UNPROVEN', message: 'Check evidence', employeeId: 'b', workDate: '2035-11-03', kind: 'review' },
    { code: 'ACCESS_BLOCKED', message: 'Grant revoked' },
  ] };
  assert.deepEqual(attendanceSyncProgress(job), { total: 12, covered: 8, fetch: 2, review: 2 });
  assert.deepEqual(attendanceSyncDays(job).map(row => [row.employeeId, row.workDate, row.kind, row.issues.length]), [
    ['a', '2035-11-02', 'fetch', 2], ['a', '2035-11-03', 'review', 1], ['b', '2035-11-03', 'review', 1],
  ]);
  assert.equal(job.issues[2].code, 'MISSING_PUNCH');
});
test('legacy/global failures never invent covered cells or absence decisions', () => {
  const { attendanceSyncProgress, attendanceSyncDays } = load();
  assert.deepEqual(attendanceSyncProgress({ totalCells: 6, completedCells: 0, pendingCells: 4, issues: [{ code: 'SYNC_FAILED' }] }),
    { total: 6, covered: 0, fetch: 6, review: 0 });
  assert.deepEqual(attendanceSyncDays(), []);
  assert.deepEqual(attendanceSyncProgress(), { total: 0, covered: 0, fetch: 0, review: 0 });
});
test('sync panel paginates exact person-days, filters without counting duplicates and resets for a new job', async t => {
  const filename = path.resolve(__dirname, '../src/views/compensation/payroll/PayrollAttendanceSyncPanel.vue');
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'));
  const script = compileScript(descriptor, { id: filename });
  const template = compileTemplate({ source: descriptor.template.content, filename, id: filename, compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  const m = new Module(filename, module); m.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = m.require.bind(m);
  m.require = id => id === './payroll-attendance-review' ? load() : id.endsWith('.vue') ? {} : original(id);
  m._compile(ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const issues = Array.from({ length: 12 }, (_, index) => ({ code: 'MISSING_PUNCH', message: 'Check punch evidence',
    employeeId: 'a', workDate: `2035-11-${String(index + 1).padStart(2, '0')}`, kind: 'review' }));
  const props = vue.reactive({ jobs: [{ id: 'first', totalCells: 12, completedCells: 0, issues }], busy: false, error: '', employees: [{ id: 'a', name: 'Fictional' }] });
  let state;
  const app = renderer.createApp({ setup() { state = m.exports.default.setup(props, { emit() {}, expose() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount());
  assert.equal(state.visibleDays.value.length, 10);
  assert.equal(state.configurationIssues.value.length, 0);
  assert.equal(state.employeeName('a'), 'Fictional');
  state.issuePage.value = 2; assert.equal(state.visibleDays.value[0].workDate, '2035-11-11');
  state.issueFilter.value = 'fetch'; await vue.nextTick();
  assert.equal(state.visibleDays.value.length, 0); assert.equal(state.issuePage.value, 1);
  state.issueFilter.value = 'all'; await vue.nextTick(); state.issuePage.value = 2;
  props.jobs = [{ id: 'second', totalCells: 1, completedCells: 0, issues: [issues[0], { code: 'ACCESS_BLOCKED', message: 'Grant revoked' }] }];
  await vue.nextTick();
  assert.equal(state.issuePage.value, 1); assert.equal(state.visibleDays.value.length, 1);
  assert.equal(state.configurationIssues.value[0].code, 'ACCESS_BLOCKED');
});
