const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const folder = path.resolve(__dirname, '../src/views/compensation/payroll');
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const subject = id => ({ id, name: `虚构公司${id === A ? '甲' : '乙'}`, capabilities: ['payroll_approve'] });
const batch = (id, more = {}) => ({ id: `batch-${id}`, subjectId: id, month: '2026-10', payMonth: '2026-11', purpose: 'validation', status: 'pending', version: 1,
  versions: [{ id: 'v', version: 1, status: 'pending', submittedById: 'editor', reviewerCount: 0, approvalPath: ['approver'], approvalStep: 0,
    gross: '999999.00', netSnapshot: { private: 'never-project' }, issues: [], lines: [] }], ...more });
function load(name, deps = {}) {
  const file = path.resolve(folder, name), m = new Module(file, module); m.paths = Module._nodeModulePaths(path.dirname(file));
  const original = m.require.bind(m);
  m.require = id => deps[id] || (id === '@/router/payroll-return-context' ? { monthlyReturnTarget: () => null } : id.endsWith('.vue') ? { default: { render: () => null } } : id.startsWith('.') ? load(`${id}.ts`, deps) : original(id));
  const source = fs.readFileSync(file, 'utf8');
  const script = name.endsWith('.vue') ? compileScript(parse(source).descriptor, { id: file }).content.replaceAll('import.meta.env.VITE_PREVIEW_MODE', '"true"') : source;
  m._compile(ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
const flush = async () => { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
const later = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('only the current independently assigned approval node is pending, with no salary fields in queue rows', () => {
  const { approvalQueueRows } = load('payroll-approval-queue.ts');
  const current = batch(A), before = structuredClone(current);
  const row = approvalQueueRows(subject(A), '2026-10', [current], 'approver')[0];
  assert.equal(row.pendingMine, true); assert.equal(row.status, '待我审批'); assert.equal(row.companyName, '虚构公司甲');
  assert.doesNotMatch(JSON.stringify(row), /gross|netSnapshot|999999|never-project/); assert.deepEqual(current, before);
  const waiting = batch(A); waiting.versions[0] = { ...waiting.versions[0], approvalPath: ['reviewer', 'approver'], reviewerCount: 1, approvalStep: 0 };
  assert.equal(approvalQueueRows(subject(A), '2026-10', [waiting], 'approver')[0].pendingMine, false);
  assert.equal(approvalQueueRows({ ...subject(A), capabilities: ['payroll_review'] }, '2026-10', [waiting], 'reviewer')[0].pendingMine, true);
  assert.equal(approvalQueueRows({ ...subject(A), capabilities: ['payroll_review'] }, '2026-10', [waiting], 'approver').length, 0);
  for (const changed of [batch(B), batch(A, { month: '2026-11' }), batch(A, { purpose: 'reconciliation' }), batch(A, { purpose: 'trial' })]) assert.deepEqual(approvalQueueRows(subject(A), '2026-10', [changed], 'approver'), []);
  const self = batch(A); self.versions[0].submittedById = 'approver'; assert.deepEqual(approvalQueueRows(subject(A), '2026-10', [self], 'approver'), []);
});

test('approved and returned participation records remain available without becoming my pending approval', () => {
  const { approvalQueueRows } = load('payroll-approval-queue.ts');
  for (const status of ['approved', 'returned', 'withdrawn']) {
    const source = batch(A, { status }); source.versions[0].status = status;
    const rows = approvalQueueRows(subject(A), '2026-10', [source], 'approver');
    assert.equal(rows.length, 1); assert.equal(rows[0].pendingMine, false);
  }
  assert.deepEqual(approvalQueueRows({ ...subject(A), capabilities: [] }, '2026-10', [batch(A)], 'approver'), []);
  const duplicate = batch(A); duplicate.versions[0].approvalPath = ['approver', 'approver'];
  assert.deepEqual(approvalQueueRows(subject(A), '2026-10', [duplicate], 'approver'), []);
});

async function fixture(t, options = {}) {
  const calls = [], pushes = [];
  const auth = vue.reactive({ token: 'fictional', payrollAccessSequence: 0, user: { id: 'approver', payrollAccess: { enabled: true, subjects: [subject(A), subject(B)] } },
    async refreshPayrollAccess() { this.payrollAccessSequence++; this.user.payrollAccess = { ...this.user.payrollAccess, subjects: [...this.user.payrollAccess.subjects] }; return this.user.payrollAccess; } });
  const route = vue.reactive({ path: '/payroll/approvals', query: { month: '2026-10', ...(options.query || {}) }, params: {} });
  const navigate = target => { pushes.push(target); route.path = target.path; route.params = target.path.startsWith('/payroll/approvals/') ? { id: target.path.split('/').at(-1) } : {};
    route.query = Object.fromEntries(Object.entries(target.query || {}).filter(([, value]) => value !== undefined)); };
  const deps = { 'vue-router': { useRoute: () => route, useRouter: () => ({ push: navigate, replace: navigate }) },
    '@element-plus/icons-vue': { Refresh: {} }, '@/stores/auth.store': { useAuthStore: () => auth },
    '@/api/payroll.api': { payrollError: async error => error.message, payrollApi: { batches: async (id, month) => { calls.push([id, month]); return options.read ? options.read(id, month) : [batch(id, { month })]; } } } };
  const file = path.join(folder, 'PayrollApprovalQueue.vue'), descriptor = parse(fs.readFileSync(file, 'utf8')).descriptor;
  const compiled = compileScript(descriptor, { id: file });
  assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { bindingMetadata: compiled.bindings } }).errors, []);
  const component = load('PayrollApprovalQueue.vue', deps).default, setup = component.setup; let state;
  component.setup = (props, context) => { state = setup(props, context); return state; }; component.render = () => null;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp(component); app.mount({}); t.after(() => app.unmount()); await flush();
  return { calls, pushes, auth, route, state };
}
test('the queue defaults to all authorized companies for one month and returns from details to that full scope', async t => {
  const f = await fixture(t); assert.deepEqual(f.calls, [[A, '2026-10'], [B, '2026-10']]); assert.equal(f.state.rows.value.length, 2);
  const row = f.state.rows.value[0]; f.state.openDetail(row); await flush();
  assert.equal(f.route.query.subjectId, A); assert.equal(f.route.path, `/payroll/approvals/${row.id}`);
  f.state.closeDetail(false); await flush(); assert.equal(f.route.path, '/payroll/approvals');
  assert.equal(f.route.query.subjectId, undefined); assert.equal(f.route.query.subjectIds, undefined); assert.equal(f.state.rows.value.length, 2);
});
test('single company selection limits reads and approved or returned records require their explicit view', async t => {
  const f = await fixture(t, { query: { subjectId: B }, read: async (id, month) => { const row = batch(id, { month, status: 'returned' }); row.versions[0].status = 'returned'; return [row]; } });
  assert.deepEqual(f.calls, [[B, '2026-10']]); assert.equal(f.state.rows.value.length, 0); assert.match(f.state.emptyText.value, /2026-10.*1 家.*当前没有待你/);
  f.state.mode.value = 'records'; await flush(); assert.equal(f.state.rows.value.length, 1); assert.equal(f.state.rows.value[0].companyName, '虚构公司乙');
  assert.equal(f.route.query.approvalScope, 'records');
});
test('invalid, explicitly empty and unauthorized requested scopes never fall back to all companies', async t => {
  for (const query of [{ subjectIds: '' }, { subjectId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, { subjectIds: [A] }, { subjectId: A, subjectIds: B }]) {
    const f = await fixture(t, { query }); assert.equal(f.calls.length, 0); assert.equal(f.state.rows.value.length, 0); assert.ok(f.state.error.value);
  }
});
test('one failed company stays unresolved rather than being reported as no pending approvals', async t => {
  const f = await fixture(t, { read: async id => { if (id === A) throw Error('虚构读取失败'); return []; } });
  assert.equal(f.state.failures.value.length, 1); assert.equal(f.state.rows.value.length, 0); assert.match(f.state.emptyText.value, /读取失败.*未全部核实/);
  assert.match(f.state.countText.value, /另 1 家待核实/);
});
test('month changes discard late results and authorization changes synchronously clear the old queue', async t => {
  const pending = later(), f = await fixture(t, { read: async (id, month) => month === '2026-10' ? pending.promise : [batch(id, { month })] });
  f.state.month.value = '2026-11'; assert.deepEqual(f.state.rows.value, []); await flush();
  pending.resolve([batch(A)]); await flush(); assert.equal(f.state.rows.value.length, 2); assert.ok(f.state.rows.value.every(row => row.month === '2026-11'));
  f.auth.payrollAccessSequence++; assert.deepEqual(f.state.rows.value, []); assert.equal(f.state.suspended.value, true);
  f.auth.user.payrollAccess = { enabled: true, subjects: [subject(B)] }; await flush(); assert.equal(f.state.rows.value.length, 1); assert.equal(f.state.rows.value[0].subjectId, B);
  const old = f.state.rows.value[0]; f.auth.token = 'another'; assert.deepEqual(f.state.rows.value, []); f.state.openDetail(old); assert.notEqual(f.route.params.id, old.id);
});
