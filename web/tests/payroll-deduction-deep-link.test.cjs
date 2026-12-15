const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../src');
const a = '11111111-1111-4111-8111-111111111111', b = '22222222-2222-4222-8222-222222222222', employee = '33333333-3333-4333-8333-333333333333';
const subjects = ids => ({ enabled: true, subjects: ids.map(id => ({ id, name: `虚构${id[0]}`, capabilities: ['payroll_edit'] })) });
const deferred = () => { let resolve; const promise = new Promise(done => resolve = done); return { resolve, promise }; };
const flush = async () => { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
function fixture(t, { query = {}, grants = async () => subjects([a, b]), batches = async () => [], profiles } = {}) {
  const route = vue.reactive({ path: '/payroll/deductions', query: { subjectId: a, month: '2026-10', employeeId: employee, payDate: '2026-11-10', ...query } });
  const calls = [], replacements = []; let accessReads = 0;
  const auth = vue.reactive({ token: 'fictional', user: { id: 'fictional-editor', payrollAccess: subjects([a, b]) }, async refreshPayrollAccess() { accessReads++; const value = await grants(); this.user.payrollAccess = value; return value; } });
  const api = { payrollError: async error => error.message, payrollApi: {
    batches,
    deductionProfiles: async id => { calls.push(['profiles', id]); return profiles ?? [{ id: 'fictional-profile', subjectId: id, employeeId: employee, payDate: '2026-11-10', status: 'active', version: 1, settings: {}, employee: { name: '虚构人员', employeeNo: 'F001' } }]; },
    employees: async id => { calls.push(['employees', id]); return [{ id: employee, name: '虚构人员', employeeNo: 'F001' }]; },
  } };
  const deps = { 'vue-router': { useRoute: () => route, useRouter: () => ({ replace: target => { replacements.push(target); route.query = target.query; }, push() {} }), onBeforeRouteLeave() {} },
    '@/stores/auth.store': { useAuthStore: () => auth }, '@/api/payroll.api': api, 'element-plus': { ElMessageBox: { confirm: async () => {} } }, '@element-plus/icons-vue': {} };
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const m = new Module(filename, module); m.paths = Module._nodeModulePaths(path.dirname(filename)); cache.set(filename, m);
    const original = m.require.bind(m);
    m.require = id => deps[id] ?? (id.endsWith('.vue') ? {} : id.startsWith('@/') ? load(path.join(root, id.slice(2) + '.ts')) : id.startsWith('.') ? load(path.resolve(path.dirname(filename), id + '.ts')) : original(id));
    const text = fs.readFileSync(filename, 'utf8'), source = filename.endsWith('.vue') ? compileScript(parse(text).descriptor, { id: filename }).content : text;
    m._compile(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
    return m.exports;
  }
  const component = load(path.join(root, 'views/compensation/payroll/PayrollDeductionProfilesView.vue')).default;
  const setup = component.setup; let state;
  component.setup = (props, context) => { state = setup(props, context); return state; }; component.render = () => null;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp(component); app.mount({}); t.after(() => app.unmount());
  return { state, calls, route, auth, replacements, accessReads: () => accessReads };
}

test('deduction guidance distinguishes published records, personal drafts, supervisor work and missing people by date', async t => {
  const current = { subjectId: a, month: '2026-10', status: 'calculated', versions: [{ version: 1, payDate: '2026-11-10' }] };
  const f = fixture(t, { query: { employeeId: undefined, payDate: undefined }, batches: async () => [current] }); await flush();
  const work = () => f.state.work.value;
  assert.match(work().counts, /本月名单 1 人 · 已发布 1 人/); assert.match(work().action, /查看.*月度工资/);
  assert.equal(work().missing, 0);
  const published = f.state.rows.value[0];
  f.state.rows.value.push({...published, status:'draft', createdById:'fictional-editor'}, {...published, status:'returned', createdById:'other'},
    {...published, status:'pending'}, {...published, employeeId:'not-in-roster', status:'pending'}, {...published, payDate:'2026-11-20', status:'pending'});
  assert.match(work().counts, /已发布 1 人.*待我送审 1 份.*待主管审核 1 份.*他人草稿 1 份/);
  assert.match(work().action, /提交主管审核/);
  f.state.rows.value = [{...published, status:'pending'}];
  assert.match(work().action, /等待主管审核/); assert.equal(work().missing, 0);
  f.state.actualPayDate.value = '2026-11-25'; assert.equal(work().missing, 1); assert.match(work().action, /录入/);
  assert.doesNotMatch(f.state.dateContext.value, /已按核算发薪日匹配/);
  f.state.versionRange.value = 'all'; assert.equal(work(), undefined);
  f.state.versionRange.value = 'applicable'; f.state.actualPayDate.value = ''; assert.equal(work(), undefined);
  f.state.actualPayDate.value = '2026-11-10'; f.state.employeeFilter.value = 'not-in-roster'; assert.equal(work(), undefined);
  f.state.employeeFilter.value = employee; assert.match(work().counts, /所选员工/);
  f.state.loading.value = true; assert.equal(work(), undefined);
});

test('fresh page access rejects A after editing permission was revoked even when B remains editable', async t => {
  const f = fixture(t, { grants: async () => subjects([b]) }); await flush();
  assert.equal(f.accessReads(), 1, 'the target page must perform its own fresh authorization');
  assert.deepEqual(f.calls, []); assert.deepEqual(f.state.rows.value, []); assert.deepEqual(f.state.employees.value, []);
  assert.equal(f.state.subjectId.value, ''); assert.match(f.state.error.value, /公司|授权|权限/);
  assert.equal(f.route.query.subjectId, a); assert.equal(f.replacements.length, 0);
});

test('authorization must finish before any personal profiles are fetched', async t => {
  const gate = deferred(), f = fixture(t, { grants: () => gate.promise }); await flush();
  assert.deepEqual(f.calls, []); await f.state.load(); assert.deepEqual(f.calls, []);
  gate.resolve(subjects([a, b])); await flush();
  assert.deepEqual(f.calls, [['profiles', a], ['employees', a]]);
  assert.equal(f.state.actualPayDate.value, '2026-11-10'); assert.equal(f.state.employeeFilter.value, employee);
  assert.equal(f.state.ready.value, true);
});

test('refresh after revocation clears A records immediately and never falls back to B', async t => {
  let allowed = true; const gate = deferred();
  const f = fixture(t, { grants: () => allowed ? Promise.resolve(subjects([a, b])) : gate.promise }); await flush();
  assert.equal(f.state.rows.value.length, 1); const count = f.calls.length; allowed = false;
  const refresh = f.state.refresh();
  assert.deepEqual(f.state.rows.value, []); assert.deepEqual(f.state.employees.value, []);
  gate.resolve(subjects([b])); await refresh; await flush();
  assert.equal(f.calls.length, count); assert.equal(f.state.subjectId.value, ''); assert.equal(f.state.ready.value, false);
  assert.equal(f.route.query.subjectId, a); assert.match(f.state.error.value, /公司|授权|权限/);
});

for (const [name, query] of Object.entries({ company: { subjectId: [a, b] }, missingCompany: { subjectId: undefined }, employee: { employeeId: [employee] }, badEmployee: { employeeId: 'not-an-id' }, date: { payDate: ['2026-11-10'] }, invalidDate: { payDate: '2026-02-30' }, missingDate: { payDate: undefined }, month: { month: ['2026-10'] } })) {
  test(`invalid personal ${name} stops reads and never changes the requested company`, async t => {
    const f = fixture(t, { query }); await flush();
    assert.deepEqual(f.calls, []); assert.equal(f.state.rows.value.length, 0); assert.equal(f.state.subjectId.value, '');
    assert.match(f.state.error.value, /链接|参数|公司|员工|日期|月份/); assert.equal(f.replacements.length, 0);
  });
}

test('in-place invalid navigation clears the previous personal record without reading another company', async t => {
  const f = fixture(t); await flush(); assert.equal(f.state.rows.value.length, 1); const count = f.calls.length;
  f.route.query = { subjectId: [a, b], month: '2026-10', employeeId: employee, payDate: '2026-11-10' }; await flush();
  assert.equal(f.state.rows.value.length, 0); assert.equal(f.calls.length, count); assert.equal(f.state.ready.value, false);
});

test('an explicitly requested company never falls back to a different company after its grant was revoked', async t => {
  const f = fixture(t, { query: { employeeId: undefined, payDate: undefined }, grants: async () => subjects([b]) }); await flush();
  assert.equal(f.state.subjectId.value, ''); assert.deepEqual(f.calls, []); assert.match(f.state.error.value, /公司|授权|权限/);
});

test('unknown calculation date does not display old deductions as current; history remains explicitly available', async t => {
  const f = fixture(t, { query: { employeeId: undefined, payDate: undefined, month: '2026-11' } }); await flush();
  assert.equal(f.state.versionRange.value, 'applicable'); assert.equal(f.state.actualPayDate.value, '');
  assert.equal(f.state.visibleRows.value.length, 0); assert.match(f.state.dateContext.value, /尚未齐全|先核实/);
  f.state.versionRange.value = 'all'; assert.equal(f.state.visibleRows.value.length, 1);
});

test('a unique latest calculation date preselects the material basis while multiple dates require user selection', async t => {
  const batch = date => ({ id: date, subjectId: a, month: '2026-10', status: 'calculated', versions: [{ version: 1, payDate: date }] });
  const unique = fixture(t, { query: { employeeId: undefined, payDate: undefined }, batches: async () => [batch('2026-11-10')] }); await flush();
  assert.equal(unique.state.actualPayDate.value, '2026-11-10'); assert.equal(unique.state.visibleRows.value.length, 1); assert.match(unique.state.dateContext.value, /不代表已经付款/);
  const multiple = fixture(t, { query: { employeeId: undefined, payDate: undefined }, batches: async () => [batch('2026-11-10'), batch('2026-11-20')] }); await flush();
  assert.equal(multiple.state.actualPayDate.value, ''); assert.equal(multiple.state.visibleRows.value.length, 0); assert.match(multiple.state.dateContext.value, /不同发薪日/);
  multiple.state.actualPayDate.value = '2026-11-10'; assert.equal(multiple.state.visibleRows.value.length, 1);
});

test('exact old personal links keep their specified date and do not replace it with a current calculation date', async t => {
  let reads = 0; const f = fixture(t, { batches: async () => { reads++; throw new Error('not needed'); } }); await flush();
  assert.equal(reads, 0); assert.equal(f.state.actualPayDate.value, '2026-11-10'); assert.equal(f.state.visibleRows.value.length, 1);
});

test('draft redo deep link can open its exact record even when calculation date is unknown and current list is empty', async t => {
  const profile = { id: 'fictional-draft', subjectId: a, employeeId: employee, payDate: '2026-11-10', status: 'draft', version: 3,
    createdById: 'fictional-editor', settings: {}, employee: { name: '虚构人员', employeeNo: 'F001' } };
  const f = fixture(t, { query: { employeeId: undefined, payDate: undefined, draftId: profile.id }, profiles: [profile] }); await flush();
  assert.equal(f.state.actualPayDate.value, ''); assert.equal(f.state.visibleRows.value.length, 0);
  assert.equal(f.state.open.value, true); assert.equal(f.state.redoSource.value.id, profile.id); assert.equal(f.state.form.value.payDate, '2026-11-10');
});

test('invalid query during page authorization clears loading and never releases a late personal read', async t => {
  const gate = deferred(), f = fixture(t, { grants: () => gate.promise }); await flush();
  f.route.query = { ...f.route.query, employeeId: [employee] }; await flush();
  assert.equal(f.state.loading.value, false); assert.deepEqual(f.calls, []);
  gate.resolve(subjects([a, b])); await flush();
  assert.deepEqual(f.calls, []); assert.equal(f.state.rows.value.length, 0); assert.match(f.state.error.value, /员工|参数/);
});
