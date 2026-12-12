const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { createRouter, createMemoryHistory } = require('vue-router');
function load(file) {
  const filename = path.resolve(__dirname, '../src/router', file), m = new Module(filename, module);
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
  return m.exports;
}
const subjectId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const actor = (more = {}) => ({ userId: 'fictional-hr', expiresAt: Date.now() + 3600000,
  access: { enabled: true, subjects: [{ id: subjectId, name: '虚构甲', capabilities: ['payroll_edit'] }, { id: secondId, name: '虚构乙', capabilities: ['attendance_edit'] }] }, ...more });
function storage() { const entries = new Map(); return { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key), entries }; }
const original = { month: '2026-10', stage: 'prepare', payrollKeyword: '虚构员工', payrollPage: '2', payrollIssues: '1' };

test('real router round trip restores all companies and original filters after company-specific pages', async () => {
  const { trackMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  const { navigationTarget } = load('navigation.ts');
  const store = storage(), session = actor();
  const router = createRouter({ history: createMemoryHistory(), routes: ['/payroll/monthly', '/payroll/attendance', '/payroll/standards'].map(path => ({ path, component: {} })) });
  const stop = trackMonthlyReturn(router, () => session, store);
  await router.push({ path: '/payroll/monthly', query: original });
  await router.push({ path: '/payroll/attendance', query: { subjectId: secondId, month: '2026-10' } });
  await router.push({ path: '/payroll/standards', query: { subjectId: secondId, month: '2026-10' } });
  const restored = monthlyReturnTarget(session, store);
  assert.deepEqual(restored, { path: '/payroll/monthly', query: original });
  await router.push(navigationTarget('/payroll/monthly', router.currentRoute.value, restored));
  assert.deepEqual(router.currentRoute.value.query, original);
  assert.equal('subjectId' in router.currentRoute.value.query, false);
  stop();
});

test('refresh reads only entered filters, excluding detail identities, amounts and arbitrary return paths', () => {
  const { rememberMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  const store = storage(), session = actor();
  rememberMonthlyReturn(session, { path: '/payroll/monthly/batches/private-batch/people/private-employee', query: { ...original, subjectId,
    employeeId: 'never-save', batchId: 'never-save', amount: '987654.32', returnTo: 'https://outside.example' } }, store);
  assert.deepEqual(monthlyReturnTarget(session, store), { path: '/payroll/monthly', query: { ...original, subjectId } });
  assert.doesNotMatch([...store.entries.values()].join(''), /never-save|987654|private-batch|private-employee|outside\.example/);
});

test('malformed or duplicate context fields fail closed instead of restoring all companies', () => {
  const { rememberMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  for (const query of [{ ...original, subjectId: [subjectId, secondId] }, { ...original, subjectId: null }, { ...original, month: ['2026-10'] },
    { ...original, stage: 'pay' }, { ...original, payrollPage: '-1' }, { ...original, payrollIssues: ['1'] }, { ...original, payrollKeyword: 'x'.repeat(101) }]) {
    const store = storage(), session = actor();
    rememberMonthlyReturn(session, { path: '/payroll/monthly', query: original }, store);
    rememberMonthlyReturn(session, { path: '/payroll/monthly', query }, store);
    assert.equal(monthlyReturnTarget(session, store), null);
  }
});

test('another identity, new login, expired login or revoked selected company cannot restore prior context', () => {
  const { rememberMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  const session = actor();
  for (const changed of [{ ...session, userId: 'other' }, { ...session, expiresAt: session.expiresAt + 1 }, { ...session, expiresAt: Date.now() - 1 },
    { ...session, access: { enabled: true, subjects: [{ id: secondId, capabilities: ['attendance_edit'] }] } }, { ...session, access: { enabled: false, subjects: [] } }]) {
    const store = storage(); rememberMonthlyReturn(session, { path: '/payroll/monthly', query: { ...original, subjectId } }, store);
    assert.equal(monthlyReturnTarget(changed, store), null);
  }
});

test('temporary unavailable grants do not overwrite a valid session context; logout clears it', () => {
  const { rememberMonthlyReturn, monthlyReturnTarget, clearMonthlyReturn } = load('payroll-return-context.ts');
  const session = actor(), store = storage();
  rememberMonthlyReturn(session, { path: '/payroll/monthly', query: original }, store);
  rememberMonthlyReturn({ ...session, access: undefined }, { path: '/payroll/monthly', query: original }, store);
  assert.deepEqual(monthlyReturnTarget(session, store), { path: '/payroll/monthly', query: original });
  clearMonthlyReturn(store);
  assert.equal(monthlyReturnTarget(session, store), null);
});

test('cancelled navigation cannot replace the previous monthly entry', async () => {
  const { trackMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  const store = storage(), session = actor();
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/payroll/monthly', component: {} }, { path: '/payroll/standards', component: {} }] });
  trackMonthlyReturn(router, () => session, store);
  await router.push({ path: '/payroll/monthly', query: original });
  router.beforeEach(to => to.query.month === '2026-11' ? false : true);
  await router.push('/payroll/monthly?month=2026-11');
  assert.deepEqual(monthlyReturnTarget(session, store), { path: '/payroll/monthly', query: original });
});

test('tampered storage and unavailable browser storage fail safely', () => {
  const { rememberMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  const session = actor(), store = storage();
  rememberMonthlyReturn(session, { path: '/payroll/monthly', query: original }, store);
  for (const key of store.entries.keys()) store.setItem(key, '{broken');
  assert.equal(monthlyReturnTarget(session, store), null);
  const unavailable = { getItem() { throw Error('disabled'); }, setItem() { throw Error('disabled'); }, removeItem() { throw Error('disabled'); } };
  assert.doesNotThrow(() => rememberMonthlyReturn(session, { path: '/payroll/monthly', query: original }, unavailable));
  assert.equal(monthlyReturnTarget(session, unavailable), null);
});

test('return button requires an actual monthly capability and a current login', () => {
  const { canReturnToMonthly } = load('payroll-return-context.ts');
  assert.equal(canReturnToMonthly(actor()), true);
  assert.equal(canReturnToMonthly(actor({ access: { enabled: true, subjects: [{ id: subjectId, capabilities: ['unknown_future_capability'] }] } })), false);
  assert.equal(canReturnToMonthly(actor({ userId: null })), false);
  assert.equal(canReturnToMonthly(actor({ expiresAt: Date.now() - 1 })), false);
});
