const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const { createRouter, createMemoryHistory } = require('vue-router');
function load(file) {
  const filename = path.resolve(__dirname, '../src/router', file), m = new Module(filename, module);
  const originalRequire = m.require.bind(m);
  m.require = id => id.startsWith('.') ? load(path.resolve(path.dirname(filename), `${id}.ts`)) : originalRequire(id);
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
  return m.exports;
}
const subjectId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const actor = (more = {}) => ({ userId: 'fictional-hr', expiresAt: Date.now() + 3600000,
  access: { enabled: true, subjects: [{ id: subjectId, name: '虚构甲', capabilities: ['payroll_edit'] }, { id: secondId, name: '虚构乙', capabilities: ['attendance_edit'] }] }, ...more });
function storage() { const entries = new Map(); return { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key), entries }; }
const original = { month: '2026-10', stage: 'prepare', payrollKeyword: '虚构员工', payrollPage: '2', payrollIssues: '1' };

test('task return focuses the original company and topic only while it is still authorized', async () => {
  const { monthlyOriginQuery, trackMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  for (const topic of ['attendance', 'unrecognized']) {
    const session = actor(), store = storage();
    const originRow = secondId + '.' + topic;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/payroll/attendance', component: {} }] });
    const stop = trackMonthlyReturn(router, () => session, store);
    await router.push({ path: '/payroll/attendance', query: {
      ...monthlyOriginQuery('2026-10', 'prepare', [subjectId, secondId]), originRow,
    } });
    assert.equal(monthlyReturnTarget(session, store).query.returnRow, topic === 'attendance' ? originRow : undefined);
    session.access.subjects.pop();
    assert.deepEqual(monthlyReturnTarget(session, store).query,
      { month: '2026-10', stage: 'prepare', subjectIds: subjectId, rangeChanged: '1' });
    stop();
  }
});

test('a separate tab restores only explicitly requested companies and a validated month and stage', async () => {
  const { monthlyOriginQuery, trackMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  const session = actor(), store = storage();
  const query = monthlyOriginQuery('2026-10', 'check', [subjectId, secondId]);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/payroll/deductions', component: {} }] });
  const stop = trackMonthlyReturn(router, () => session, store);
  await router.push({ path: '/payroll/deductions', query: { ...query, subjectId: secondId, employeeId: 'irrelevant', month: '2026-11' } });
  assert.deepEqual(monthlyReturnTarget(session, store), { path: '/payroll/monthly', query: { subjectIds: [subjectId, secondId].join(','), month: '2026-10', stage: 'check' } });
  assert.doesNotMatch([...store.entries.values()].join(''), /irrelevant/);
  session.access.subjects.shift();
  assert.deepEqual(monthlyReturnTarget(session, store)?.query, { subjectIds: secondId, month: '2026-10', stage: 'check', rangeChanged: '1' });
  session.access.subjects = [];
  assert.equal(monthlyReturnTarget(session, store), null);
  stop();
});

test('an invalid link never restores all companies or a stale tab selection', async () => {
  const { monthlyOriginQuery, trackMonthlyReturn, monthlyReturnTarget, rememberMonthlyReturn } = load('payroll-return-context.ts');
  for (const query of [{ originMonth: '2026-10' }, { ...monthlyOriginQuery('2026-10','check',[subjectId]), originStage: 'invalid' },
    { ...monthlyOriginQuery('2026-10','check',[subjectId]), originSubjects: [subjectId, secondId] }]) {
    const session = actor(), store = storage();
    rememberMonthlyReturn(session, { path: '/payroll/monthly', query: original }, store);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/payroll/deductions', component: {} }] });
    const stop = trackMonthlyReturn(router, () => session, store);
    await router.push({ path: '/payroll/deductions', query });
    assert.equal(monthlyReturnTarget(session, store), null);
    stop();
  }
});

test('multi-company and explicitly empty selections survive a return without adding single-company page data', () => {
  const { rememberMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  const session = actor(), store = storage();
  for (const subjectIds of [`${subjectId},${secondId}`, '']) {
    const query = { ...original, subjectIds };
    rememberMonthlyReturn(session, { path: '/payroll/monthly', query: { ...query, employeeId: 'private-person', amount: 'private-amount' } }, store);
    assert.deepEqual(monthlyReturnTarget(session, store), { path: '/payroll/monthly', query });
    assert.doesNotMatch([...store.entries.values()].join(''), /private-person|private-amount/);
  }
});

test('a real router restores the selected subset or empty range after a company-specific task', async () => {
  const { trackMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  for (const subjectIds of [`${subjectId},${secondId}`, '']) {
    const store = storage(), session = actor(), query = { ...original, subjectIds };
    const router = createRouter({ history: createMemoryHistory(), routes: ['/payroll/monthly', '/payroll/standards'].map(path => ({ path, component: {} })) });
    const stop = trackMonthlyReturn(router, () => session, store);
    await router.push({ path: '/payroll/monthly', query });
    await router.push({ path: '/payroll/standards', query: { subjectId: secondId, month: '2026-10' } });
    assert.deepEqual(monthlyReturnTarget(session, store), { path: '/payroll/monthly', query });
    stop();
  }
});

test('the return button uses an explicitly empty range when stored selection is revoked or malformed', async t => {
  const { rememberMonthlyReturn } = load('payroll-return-context.ts');
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  t.after(() => { if (originalStorage) Object.defineProperty(globalThis, 'sessionStorage', originalStorage); else delete globalThis.sessionStorage; });
  for (const malformed of [false, true]) {
    const store = storage(), session = actor();
    rememberMonthlyReturn(session, { path: '/payroll/monthly', query: { ...original, subjectIds: `${subjectId},${secondId}` } }, store);
    if (malformed) for (const key of store.entries.keys()) {
      const saved = JSON.parse(store.getItem(key)); saved.query.subjectIds = [subjectId]; store.setItem(key, JSON.stringify(saved));
    }
    const auth = { user: { id: session.userId, payrollAccess: malformed ? session.access : { enabled: true, subjects: [session.access.subjects[1]] } }, expiresAt: session.expiresAt };
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: store });
    const filename = path.resolve(__dirname, '../src/views/compensation/payroll/PayrollScope.vue'), m = new Module(filename, module);
    m.paths = Module._nodeModulePaths(path.dirname(filename)); const originalRequire = m.require.bind(m);
    m.require = id => id === '@/stores/auth.store' ? { useAuthStore: () => auth }
      : id === 'vue-router' ? { useRouter: () => ({ push() {} }) }
        : id === '@/router/payroll-return-context' ? load('payroll-return-context.ts')
          : id === '@element-plus/icons-vue' ? {} : originalRequire(id);
    const script = compileScript(parse(fs.readFileSync(filename, 'utf8')).descriptor, { id: filename }).content;
    m._compile(ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
    const component = m.exports.default, setup = component.setup; let state;
    component.setup = (props, context) => { state = setup(props, context); return state; }; component.render = () => null;
    const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
    const app = renderer.createApp({ setup: () => () => vue.h(component, { subjects: auth.user.payrollAccess.subjects, subject: secondId, month: '2026-10' }) });
    app.mount({});
    assert.equal(state.canReturn.value, true);
    assert.deepEqual(state.returnTarget.value, { path: '/payroll/monthly', query: { month: '2026-10', subjectIds: '' } });
    app.unmount();
  }
});

test('ambiguous, duplicate, malformed or revoked multi-company return contexts fail closed', () => {
  const { rememberMonthlyReturn, monthlyReturnTarget } = load('payroll-return-context.ts');
  const session = actor();
  for (const query of [{ ...original, subjectIds: `${subjectId},${subjectId}` }, { ...original, subjectIds: [subjectId] },
    { ...original, subjectIds: `${subjectId},bad` }, { ...original, subjectIds: subjectId, subjectId },
    { ...original, subjectIds: '33333333-3333-4333-8333-333333333333' }]) {
    const store = storage();
    rememberMonthlyReturn(session, { path: '/payroll/monthly', query }, store);
    assert.equal(monthlyReturnTarget(session, store), null);
  }
  const store = storage(); rememberMonthlyReturn(session, { path: '/payroll/monthly', query: { ...original, subjectIds: `${subjectId},${secondId}` } }, store);
  assert.equal(monthlyReturnTarget({ ...session, access: { enabled: true, subjects: [session.access.subjects[1]] } }, store), null);
  assert.equal(store.entries.size, 0, 'revoked selected-company context is removed rather than silently broadened');
});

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
