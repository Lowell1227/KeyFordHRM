const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const root = path.resolve(__dirname, '../src/views/compensation/payroll');
const flush = async () => { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
const later = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function load(name, deps = {}) {
  const file = path.join(root, name + '.ts');
  assert.ok(fs.existsSync(file), `${name} must implement the monthly workspace`);
  const m = new Module(file, module); m.paths = Module._nodeModulePaths(path.dirname(file));
  const original = m.require.bind(m); m.require = id => deps[id] || (id.startsWith('./') ? load(id.slice(2), deps) : original(id));
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
const subject = id => ({ id, name: `虚构公司${id}`, capabilities: ['payroll_edit'] });
const ID_A = '11111111-1111-4111-8111-111111111111', ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333', ID_D = '44444444-4444-4444-8444-444444444444';
const summary = (subjectId, month, steps = [{ key: 'roster', label: '名单核对', status: 'complete', detail: '已核对', count: 0, handler: null, to: null }]) => ({ subjectId, month, purpose: 'formal', domain: 'formal', steps, blockedReasons: [], nextAction: null });
const row = (id, steps) => ({ subject: subject(id), state: 'ready', summary: summary(id, '2026-10', steps) });

test('same-task groups show authorized company states together and retain failed reads as unknown', () => {
  const { workspaceTaskGroups } = load('payroll-workspace');
  const step = (key, status) => ({ key, status, label: key, detail: '虚构核对说明', count: 1, handler: '经办', to: null });
  const companies = [row(ID_A, [step('roster', 'pending'), step('attendance', 'complete')]), row(ID_B, [step('roster', 'complete'), step('attendance', 'blocked')]), { subject: subject(ID_C), state: 'error', error: '读取失败' }];
  const groups = workspaceTaskGroups(companies, 'prepare', false);
  assert.deepEqual(groups.map(group => group.key), ['roster', 'attendance']);
  assert.deepEqual(groups[0].items.map(item => [item.subjectId, item.status]), [[ID_A, 'pending'], [ID_B, 'complete'], [ID_C, 'unavailable']]);
  assert.equal(groups[0].items[2].to, null);
  assert.match(groups[0].items[2].detail, /失败/);
});

test('completed-only tasks are optional and a role never receives missing task actions', () => {
  const { workspaceTaskGroups } = load('payroll-workspace');
  const companies = [row(ID_A, [{ key: 'attendance', label: '考勤核对', status: 'complete', detail: '已封账', count: 0, handler: null, to: null }])];
  assert.deepEqual(workspaceTaskGroups(companies, 'prepare', false), []);
  assert.deepEqual(workspaceTaskGroups(companies, 'prepare', true).map(group => group.key), ['attendance']);
});

test('stage summaries distinguish completed work, missing evidence, other people and failed reads', () => {
  const { workspaceStageStatus } = load('payroll-workspace');
  assert.deepEqual(workspaceStageStatus([], 'prepare'), { label: '暂无范围', tone: 'neutral' });
  assert.deepEqual(workspaceStageStatus([row(ID_A)], 'prepare'), { label: '已完成', tone: 'complete' });
  assert.deepEqual(workspaceStageStatus([{ subject: subject(ID_A), state: 'error', error: '读取失败' }], 'prepare'), { label: '待核实', tone: 'attention' });
  assert.deepEqual(workspaceStageStatus([row(ID_A, [{ key: 'approval', status: 'waiting' }])], 'approve'), { label: '等待中', tone: 'waiting' });
  assert.deepEqual(workspaceStageStatus([row(ID_A, [{ key: 'approval', status: 'pending' }])], 'approve'), { label: '待他人办理', tone: 'waiting' });
  assert.deepEqual(workspaceStageStatus([row(ID_A, [{ key: 'approval', status: 'pending', to: { path: '/payroll/batches/a', query: {}, label: '查看工资流程' } }])], 'approve'), { label: '待我办理', tone: 'pending' });
  assert.notEqual(workspaceStageStatus([row(ID_A, [{ key: 'approval', status: 'complete' }])], 'finish').label, '已完成');
  assert.equal(workspaceStageStatus([row(ID_A, [{ key: 'calculation', status: 'complete' }])], 'check').label, '查看核对');
});

test('one company without applicable stage evidence cannot make all companies appear completed', () => {
  const { workspaceStageStatus } = load('payroll-workspace');
  assert.notEqual(workspaceStageStatus([row(ID_A), row(ID_B, [])], 'prepare').label, '已完成');
});

test('approval-only users open approval even when no task exists, signoff and editing have their own stages', () => {
  const { preferredWorkspaceStage } = load('payroll-workspace');
  const current = row(ID_A, []);
  current.subject.capabilities = ['payroll_approve'];
  assert.equal(preferredWorkspaceStage([current]), 'approve');
  current.summary.purpose = 'reconciliation';
  current.summary.steps = [{ key: 'reconciliation', status: 'pending', detail: '当前签收节点待我办理', to: { path: '/payroll/approvals', query: {}, label: '办理首月签收' } }];
  assert.equal(preferredWorkspaceStage([current]), 'check');
  current.subject.capabilities.push('payroll_edit');
  current.summary.steps.push({ key: 'roster', status: 'blocked' });
  assert.equal(preferredWorkspaceStage([current]), 'prepare');
});

test('new calculations wait for preparation and issue counts never imply all selected companies are approved', () => {
  const { workspaceStageStatus } = load('payroll-workspace');
  const calculate = { key: 'calculation', status: 'pending', to: { path: '/payroll/batches', label: '建立核算批次', query: {} } };
  const current = row(ID_A, [calculate]);
  assert.equal(workspaceStageStatus([current], 'calculate').label, '待准备');
  calculate.to.path = '/payroll/batches/one';
  for (const stage of ['calculate', 'check']) assert.equal(workspaceStageStatus([current], stage, { [ID_A]: 1 }).label, '有待核对');
  const result = row(ID_B, [{ key: 'results', status: 'pending', to: { path: '/payroll/results/one', label: '查看发放进度', query: {} } }]);
  result.subject.capabilities = ['payroll_settle'];
  assert.deepEqual(workspaceStageStatus([result], 'approve'), { label: '结果可查', tone: 'neutral' });
  assert.deepEqual(workspaceStageStatus([current, result], 'approve'), { label: '部分可查', tone: 'neutral' });
});

test('completed preparation can be revisited without a fictitious handler or involved-person zero', () => {
  const { workspaceItems } = load('payroll-workspace');
  const data = [row(ID_A, [{ key: 'standards', label: '工资资料', status: 'complete', detail: '2人已核对', count: 0, handler: null, to: null }])];
  assert.equal(workspaceItems(data, 'prepare', false).length, 0);
  const [item] = workspaceItems(data, 'prepare', true);
  assert.equal(item.handler, ''); assert.equal(item.countText, '');
  assert.equal(item.detail, '2人已核对');
});

test('blocked preparation with no confirmed people never says zero people need work', () => {
  const { workspaceItems } = load('payroll-workspace');
  const [item] = workspaceItems([row(ID_A, [{ key: 'standards', label: '工资资料', status: 'blocked', detail: '先核定人员范围', count: 0, handler: '工资经办人', to: null }])], 'prepare', false);
  assert.equal(item.countText, ''); assert.equal(item.status, 'blocked');
});

function fixture(t, options = {}) {
  const calls = [], routes = [], auth = vue.reactive({ token: 'fictional', payrollAccessSequence: 0, user: { id: 'editor', payrollAccess: { enabled: true, subjects: [ID_A, ID_B, ID_C, ID_D].map(subject) } },
    async refreshPayrollAccess() { this.payrollAccessSequence++; const value = { enabled: true, subjects: [...this.user.payrollAccess.subjects] }; this.user.payrollAccess = value; return value; } });
  const route = vue.reactive({ path: '/payroll/monthly', query: { month: '2026-10', ...(options.query || {}) } });
  const scope = { access: vue.computed({ get: () => auth.user.payrollAccess, set: value => { auth.user.payrollAccess = value; } }),
    subjects: vue.computed({ get: () => auth.user.payrollAccess.subjects, set: value => { auth.user.payrollAccess = { enabled: true, subjects: value }; } }), month: vue.ref('2026-10'), error: vue.ref(''), loading: vue.ref(false),
    refreshAccess: async () => { if (options.refreshAccess) await options.refreshAccess(scope); } };
  const helpers = load('payroll-workspace');
  const deps = { './payroll-workspace': helpers,
    './usePayrollScope': { usePayrollScope: () => scope }, './payroll-monthly-presentation': { monthlyCapabilities: ['payroll_edit'] },
    '@/stores/auth.store': { useAuthStore: () => auth }, 'vue-router': { useRoute: () => route, useRouter: () => ({ replace: value => { routes.push(value); route.query = value.query; return Promise.resolve(); } }) },
    '@/api/payroll.api': { payrollError: async error => error.message },
    '@/api/payroll-monthly.api': { payrollMonthlyApi: {
      companies: async month => (options.directory?.(month) ?? { month, companies: auth.user.payrollAccess.subjects.map(({id}, priority) => ({ id, priority, selectable: true, headcount: 1 })) }), monthly: async (id, month) => { calls.push([id, month]); return options.read ? options.read(id, month) : summary(id, month); } } } };
  if (options.realScope) deps['./usePayrollScope'] = load('usePayrollScope', { ...deps, './payroll-state': {
    payrollBusinessMonth: () => '2026-10', subjectCapabilities: (access, id) => access?.subjects.find(row => row.id === id)?.capabilities ?? [],
  } });
  const { usePayrollWorkspace } = load('usePayrollWorkspace', deps);
  let state;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ setup() { state = usePayrollWorkspace(); return () => null; } }); app.mount({}); t.after(() => app.unmount());
  return { state, calls, scope, route, routes, auth };
}

test('monthly workspace defaults to all authorized companies and keeps an explicit company filter', async t => {
  const all = fixture(t); await flush();
  assert.equal(all.state.allCompaniesSelected.value, true); assert.equal(all.state.selectedCompanyIds.value.length, 4); assert.equal(all.state.rows.value.length, 4);
  assert.deepEqual(all.calls, [ID_A, ID_B, ID_C, ID_D].map(id => [id, '2026-10']));
  const one = fixture(t, { query: { subjectId: ID_B } }); await flush();
  assert.deepEqual(one.calls, [[ID_B, '2026-10']]);
});

test('a valid multi-company deep link reads just that subset and keeps it through stage and month navigation', async t => {
  const f = fixture(t, { query: { subjectIds: `${ID_B},${ID_D}`, stage: 'prepare' } }); await flush();
  assert.deepEqual(f.state.selectedCompanyIds.value, [ID_B, ID_D]); assert.equal(f.state.allCompaniesSelected.value, false);
  assert.deepEqual(f.calls, [[ID_B, '2026-10'], [ID_D, '2026-10']]);
  const count = f.calls.length; f.state.selectStage('check'); await flush();
  assert.equal(f.calls.length, count); assert.equal(f.route.query.subjectIds, `${ID_B},${ID_D}`);
  f.state.month.value = '2026-11'; await flush();
  assert.deepEqual(f.calls.slice(count), [[ID_B, '2026-11'], [ID_D, '2026-11']]);
});

test('company selection undo and redo preserve the current month and stage and can recover an empty choice', async t => {
  const f = fixture(t, { query: { stage: 'prepare' } }); await flush();
  assert.equal(f.state.canUndoCompanySelection.value, false);
  f.state.selectedCompanyIds.value = [ID_A, ID_C]; await flush();
  f.state.selectedCompanyIds.value = []; await flush(); assert.equal(f.state.canUndoCompanySelection.value, true);
  f.state.month.value = '2026-11'; f.state.selectStage('check'); await flush();
  f.state.undoCompanySelection(); await flush(); assert.deepEqual(f.state.selectedCompanyIds.value, [ID_A, ID_C]);
  assert.equal(f.route.query.month, '2026-11'); assert.equal(f.route.query.stage, 'check'); assert.equal(f.state.canRedoCompanySelection.value, true);
  f.state.redoCompanySelection(); await flush(); assert.deepEqual(f.state.selectedCompanyIds.value, []);
  assert.equal(f.route.query.subjectIds, ''); assert.equal(f.route.query.month, '2026-11'); assert.equal(f.route.query.stage, 'check');
  f.state.undoCompanySelection(); await flush(); f.state.selectedCompanyIds.value = [ID_B]; await flush(); assert.equal(f.state.canRedoCompanySelection.value, false);
});

test('authorization refresh freezes selection history and retains it only after the same scope is verified', async t => {
  const f = fixture(t); await flush(); f.state.selectedCompanyIds.value = [ID_B]; await flush();
  f.auth.payrollAccessSequence++; assert.equal(f.state.canUndoCompanySelection.value, false);
  f.state.undoCompanySelection(); assert.deepEqual(f.state.selectedCompanyIds.value, [ID_B]);
  f.auth.user.payrollAccess = { enabled: true, subjects: [ID_A, ID_B, ID_C, ID_D].map(subject) }; await flush();
  assert.equal(f.state.canUndoCompanySelection.value, true); f.state.undoCompanySelection(); await flush();
  assert.deepEqual(f.state.selectedCompanyIds.value, [ID_A, ID_B, ID_C, ID_D]);
  f.auth.user.payrollAccess = { enabled: true, subjects: [ID_A, ID_B].map(subject) }; await flush();
  assert.equal(f.state.canUndoCompanySelection.value, false); assert.equal(f.state.canRedoCompanySelection.value, false);
  f.state.redoCompanySelection(); assert.deepEqual(f.state.selectedCompanyIds.value, [ID_A, ID_B]);
  assert.equal(f.state.removedSelection.value, true); assert.deepEqual(f.state.rows.value.map(row => row.subject.id), [ID_A, ID_B]);
});

test('external company navigation and identity changes do not replay the previous selection session', async t => {
  const f = fixture(t); await flush(); f.state.selectedCompanyIds.value = [ID_A]; await flush();
  f.route.query = { ...f.route.query, subjectIds: ID_C }; await flush(); assert.equal(f.state.canUndoCompanySelection.value, false);
  f.state.selectedCompanyIds.value = [ID_B]; await flush(); assert.equal(f.state.canUndoCompanySelection.value, true);
  f.auth.user.id = 'another-editor'; await flush(); assert.equal(f.state.canUndoCompanySelection.value, false);
  f.state.selectedCompanyIds.value = [ID_C]; await flush(); f.auth.token = 'another-session'; await flush(); assert.equal(f.state.canUndoCompanySelection.value, false);
});

test('a failed authorization check discards selection history rather than restoring it after an error clears', async t => {
  const f = fixture(t); await flush(); f.state.selectedCompanyIds.value = [ID_A]; await flush();
  assert.equal(f.state.canUndoCompanySelection.value, true); f.scope.error.value = '授权读取失败';
  assert.equal(f.state.canUndoCompanySelection.value, false); f.scope.error.value = ''; await flush();
  assert.equal(f.state.canUndoCompanySelection.value, false); assert.equal(f.state.canRedoCompanySelection.value, false);
});

test('multiple selected companies limit reads and an explicitly empty selection never means all companies', async t => {
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const f = fixture(t); await flush();
  f.auth.user.payrollAccess = { enabled: true, subjects: ids.map(subject) }; await flush();
  f.state.selectedCompanyIds.value = ids; await flush();
  assert.equal(f.state.allCompaniesSelected.value, true);
  f.state.selectedCompanyIds.value = [ids[1]];
  assert.deepEqual(f.state.rows.value, []); await flush();
  assert.deepEqual(f.state.visibleSubjects.value.map(row => row.id), [ids[1]]);
  assert.equal(f.route.query.subjectIds, ids[1]);
  const count = f.calls.length;
  f.state.selectedCompanyIds.value = [];
  assert.deepEqual(f.state.rows.value, []); await flush();
  assert.deepEqual(f.state.visibleSubjects.value, []); assert.equal(f.calls.length, count);
  assert.equal(f.route.query.subjectIds, ''); assert.match(f.state.error.value, /请选择至少一家公司/);
  const restored = fixture(t, { query: { subjectIds: '' } }); await flush();
  assert.deepEqual(restored.calls, []); assert.deepEqual(restored.state.selectedCompanyIds.value, []);
});

test('malformed multi-company URLs and mixed legacy parameters never expand the requested range', async t => {
  const id = '11111111-1111-4111-8111-111111111111';
  for (const query of [{ subjectIds: 'not-a-uuid' }, { subjectIds: `${id},${id}` }, { subjectIds: [id] },
    { subjectIds: `${id},` }, { subjectIds: id, subjectId: id }]) {
    const f = fixture(t, { query }); await flush();
    assert.deepEqual(f.calls, []); assert.deepEqual(f.state.rows.value, []); assert.match(f.state.error.value, /公司/);
  }
});

test('revoking one explicitly selected company retains only still-authorized selections and warns the user', async t => {
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const f = fixture(t); await flush();
  f.auth.user.payrollAccess = { enabled: true, subjects: ids.map(subject) }; await flush();
  f.state.selectedCompanyIds.value = ids; await flush();
  f.auth.user.payrollAccess = { enabled: true, subjects: [subject(ids[1])] };
  assert.deepEqual(f.state.rows.value, []); assert.deepEqual(f.state.visibleSubjects.value, []); await flush();
  assert.equal(f.state.removedSelection.value, true); assert.deepEqual(f.state.selectedCompanyIds.value, [ids[1]]);
  f.state.selectedCompanyIds.value = [ids[1]]; await flush();
  assert.equal(f.state.error.value, ''); assert.equal(f.state.rows.value[0].subject.id, ids[1]);
});

test('an unauthorized explicit company never falls back to reading all other companies', async t => {
  const f = fixture(t, { query: { subjectId: '99999999-9999-4999-8999-999999999999' } }); await flush();
  assert.deepEqual(f.calls, []); assert.deepEqual(f.state.rows.value, []);
  assert.match(f.state.error.value, /授权/);
});

test('duplicate company parameters are rejected instead of becoming all companies', async t => {
  const f = fixture(t, { query: { subjectId: [ID_B, 'outside'] } }); await flush();
  assert.deepEqual(f.calls, []); assert.match(f.state.error.value, /公司/);
});

test('correcting an invalid company recovers with the real scope without hiding an access read failure', async t => {
  const f = fixture(t, { realScope: true }); await flush();
  f.route.query = { month: '2026-10', subjectId: '99999999-9999-4999-8999-999999999999' }; await flush();
  assert.match(f.state.error.value, /授权/);
  f.state.selectedCompanyIds.value = [ID_B]; await flush();
  assert.equal(f.state.error.value, ''); assert.equal(f.state.rows.value.length, 1);
  assert.equal(f.state.rows.value[0].subject.id, ID_B);
  f.auth.refreshPayrollAccess = async () => { throw new Error('Fictional access service unavailable'); };
  await f.state.refresh(); f.state.selectedCompanyIds.value = [ID_C]; await flush();
  assert.match(f.state.error.value, /access service unavailable/); assert.deepEqual(f.state.rows.value, []);
});

test('a company failure preserves other companies while never reporting all preparation complete', async t => {
  const f = fixture(t, { read: async (id, month) => { if (id === ID_C) throw new Error('暂时不可用'); return summary(id, month); } }); await flush();
  assert.equal(f.state.rows.value.filter(row => row.state === 'ready').length, 3);
  assert.equal(load('payroll-workspace').workspaceStageStatus(f.state.rows.value, 'prepare').label, '待核实');
});

test('month changes clear old rows synchronously and reject late responses', async t => {
  const old = later(); const f = fixture(t, { read: async (id, month) => month === '2026-10' ? old.promise : summary(id, month) }); await flush();
  f.scope.month.value = '2026-11'; assert.deepEqual(f.state.rows.value, []); await flush();
  old.resolve(summary(ID_A, '2026-10')); await flush();
  assert.equal(f.state.rows.value.length, 4);
  assert.ok(f.state.rows.value.every(row => row.summary?.month === '2026-11'));
});

test('authorization refresh and identity changes immediately remove old company results', async t => {
  let refreshGate;
  const f = fixture(t, { refreshAccess: async () => { if (refreshGate) await refreshGate.promise; } }); await flush();
  refreshGate = later(); const pending = f.state.refresh();
  assert.deepEqual(f.state.rows.value, []); assert.equal(f.state.refreshing.value, true);
  f.scope.subjects.value = [subject(ID_A)]; refreshGate.resolve(); await pending; await flush();
  assert.equal(f.state.rows.value.length, 1);
  f.auth.token = 'another-fictional'; assert.deepEqual(f.state.rows.value, []);
});

test('navigating the process preserves company and month without refetching summaries', async t => {
  const f = fixture(t, { query: { subjectId: ID_B } }); await flush(); const count = f.calls.length;
  f.state.selectStage('check'); await flush();
  assert.equal(f.calls.length, count);
  assert.equal(f.route.query.month, '2026-10'); assert.equal(f.route.query.subjectId, ID_B); assert.equal(f.route.query.stage, 'check');
});

test('a router authorization refresh suspends and replaces the parent scope using current Pinia grants', async t => {
  const f = fixture(t, { realScope: true }); await flush(); assert.equal(f.state.rows.value.length, 4);
  const gate = later();
  f.auth.refreshPayrollAccess = async () => { f.auth.payrollAccessSequence++; await gate.promise; const value = { enabled: true, subjects: [subject(ID_B)] }; f.auth.user.payrollAccess = value; return value; };
  const pending = f.auth.refreshPayrollAccess();
  assert.deepEqual(f.state.rows.value, []); assert.equal(f.state.suspended.value, true);
  gate.resolve(); await pending; await flush();
  assert.equal(f.state.rows.value.length, 1); assert.equal(f.state.rows.value[0].subject.id, ID_B);
  assert.deepEqual(f.state.subjects.value.map(row => row.id), [ID_B]);
});

test('company directory shows active non-priority companies, excludes empty companies from all and ignores ungranted entries', async t => {
  const directory = month => ({ month, companies: [
    { id: ID_A, priority: null, headcount: 1, selectable: true },
    { id: ID_B, priority: 1, headcount: 0, selectable: true },
    { id: ID_C, priority: 0, headcount: 3, selectable: true },
    { id: ID_D, priority: 2, headcount: 0, selectable: false },
    { id: 'outside', priority: null, headcount: 9, selectable: true },
  ] });
  const f = fixture(t, { directory }); await flush();
  assert.deepEqual(f.state.companyOptions.value.map(c => c.id), [ID_C, ID_B, ID_D, ID_A]);
  assert.deepEqual(f.state.selectedCompanyIds.value, [ID_C, ID_B, ID_A]);
  assert.deepEqual(f.calls.map(([id]) => id), [ID_C, ID_B, ID_A]);
});

test('a stale, failed or incomplete directory never reads another month or expands to all', async t => {
  const delayed = later();
  let broken = true;
  const f = fixture(t, { directory: async month => {
    if (month === '2026-10') return delayed.promise;
    if (broken) return { month, companies: [] };
    return { month, companies: [ID_A, ID_B, ID_C, ID_D].map(id => ({ id, selectable: id === ID_B })) };
  } });
  await flush();
  f.state.month.value = '2026-11'; await flush();
  assert.match(f.state.error.value, /公司范围已变化/);
  assert.deepEqual(f.calls, []);
  broken = false;
  await f.state.refresh(); await flush();
  delayed.resolve({ month: '2026-10', companies: [] }); await flush();
  assert.equal(f.state.error.value, '');
  assert.deepEqual(f.calls, [[ID_B, '2026-11']]);
  assert.equal(f.state.rows.value[0].summary.month, '2026-11');
});
