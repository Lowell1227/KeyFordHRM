// Real SFC setup; fictional API responses, no platform or database calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');

const managed = { state: 'pending', version: 3, personalPasswordConfigured: false, bindingState: 'unbound', events: [] };
const candidate = () => ({ proof: 'fictional-proof', expiresAt: new Date(Date.now() + 300000).toISOString(), name: '虚构员工',
  mobileMasked: '138****0000', employeeName: '虚构员工', phoneComparison: 'matched', nameMatches: true, simulation: true });
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
async function panel(t, api = {}, user = {}) {
  const filename = path.resolve(__dirname, '../src/views/admin/components/EmployeeAccountPanel.vue');
  const script = compileScript(parse(fs.readFileSync(filename, 'utf8')).descriptor, { id: 'binding' });
  const auth = vue.reactive({ token: 'fictional-session', user: { id: 'manager', sysRole: 'employee', loginMode: 'formal', canManageEmployeeAccounts: true, ...user } });
  const props = vue.reactive({ userId: 'person-1', userName: '虚构员工' });
  const events = [], writes = [], reads = [];
  const dependencies = {
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/api/users.api': { usersApi: {
      getAccountAccess: async () => ({ ...managed }),
      previewDingtalkBinding: async (...args) => { reads.push(args); return candidate(); },
      confirmDingtalkBinding: async (...args) => { writes.push(args); return { state: 'enabled', version: 4 }; }, ...api,
    } },
    '@/utils/date': { formatDateTime: value => value },
    '@/utils/account-access': { accountAccessLabels: {} },
    'element-plus': { ElMessage: { success() {} } },
  };
  const compiled = new Module(filename, module);
  compiled.require = name => dependencies[name] ?? module.require(name);
  compiled._compile(ts.transpileModule(script.content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
  let state;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ setup() { state = compiled.exports.default.setup(props, { expose() {}, emit: (...args) => events.push(args) }); return () => null; } });
  app.mount({}); t.after(() => app.unmount());
  await state.load();
  return { state, auth, props, events, writes, reads };
}

test('formal employee with account capability can verify stored phone and explicitly bind', async t => {
  const { state, reads, writes, events } = await panel(t);
  state.beginBinding(); await vue.nextTick();
  assert.equal(events.some(e => e[0] === 'dirty' && e[1] === true), true);
  await state.findBinding();
  assert.deepEqual(reads, [['person-1', { version: 3 }]]);
  await state.confirmBinding(); assert.equal(writes.length, 0);
  assert.match(state.bindingConfirmedError.value, /核对/);
  state.bindingConfirmed.value = true;
  await state.confirmBinding();
  assert.deepEqual(writes, [['person-1', { proof: 'fictional-proof', confirmed: true }]]);
  assert.equal(state.bindingOpen.value, false);
  assert.ok(events.some(e => e[0] === 'changed'));
});

test('all name or phone differences require a reason, with no raw identity payload', async t => {
  for (const difference of [{ nameMatches: false }, { phoneComparison: 'different' }, { phoneComparison: 'missing' }]) {
    const { state, writes } = await panel(t, { previewDingtalkBinding: async () => ({ ...candidate(), ...difference }) });
    state.beginBinding(); state.bindingMobile.value = '13800000000'; await vue.nextTick();
    await state.findBinding(); state.bindingConfirmed.value = true;
    await state.confirmBinding(); assert.equal(writes.length, 0);
    assert.match(state.bindingReasonError.value, /原因/);
    state.bindingReason.value = '已当面核对本人'; await state.confirmBinding();
    assert.deepEqual(writes[0][1], { proof: 'fictional-proof', confirmed: true, reason: '已当面核对本人' });
  }
});

test('phone edits immediately clear candidates and supersede delayed lookup', async t => {
  const gate = deferred(); const { state } = await panel(t, { previewDingtalkBinding: () => gate.promise });
  state.beginBinding(); const lookup = state.findBinding();
  state.bindingMobile.value = '13900000000'; await vue.nextTick();
  gate.resolve(candidate()); await lookup;
  assert.equal(state.bindingCandidate.value, null);
});

test('expired proof cannot be submitted even if a timer has not fired', async t => {
  const { state, writes } = await panel(t, { previewDingtalkBinding: async () => ({ ...candidate(), expiresAt: new Date(Date.now() - 1).toISOString() }) });
  state.beginBinding(); await state.findBinding(); state.bindingConfirmed.value = true;
  await state.confirmBinding(); assert.equal(writes.length, 0);
  assert.match(state.bindingError.value, /过期|重新查找/);
});

test('switching employee, logging out or losing capability discard delayed candidate', async t => {
  for (const change of [p => { p.props.userId = 'person-2'; }, p => { p.auth.token = null; p.auth.user = null; }, p => { p.auth.user.canManageEmployeeAccounts = false; }]) {
    const gate = deferred(); const p = await panel(t, { previewDingtalkBinding: () => gate.promise });
    p.state.beginBinding(); const lookup = p.state.findBinding(); change(p); await vue.nextTick();
    gate.resolve(candidate()); await lookup;
    assert.equal(p.state.bindingCandidate.value, null);
    assert.equal(p.state.bindingOpen.value, false);
  }
});

test('confirmation conflict retains phone/reason but discards proof and asks to refresh', async t => {
  const { state } = await panel(t, { confirmDingtalkBinding: async () => { throw { response: { status: 409, data: { message: '账号已变化' } } }; } });
  state.beginBinding(); state.bindingMobile.value = '13800000000'; await vue.nextTick();
  await state.findBinding(); state.bindingConfirmed.value = true; state.bindingReason.value = '已当面核对';
  await state.confirmBinding();
  assert.equal(state.bindingMobile.value, '13800000000'); assert.equal(state.bindingReason.value, '已当面核对');
  assert.equal(state.bindingCandidate.value, null); assert.match(state.bindingError.value, /刷新/);
});

test('test login cannot look up or confirm binding; busy remains until lookup completes', async t => {
  const blocked = await panel(t, {}, { loginMode: 'test' });
  blocked.state.beginBinding(); await blocked.state.findBinding(); await blocked.state.confirmBinding();
  assert.equal(blocked.reads.length, 0); assert.equal(blocked.writes.length, 0);
  const gate = deferred(); const { state, events } = await panel(t, { previewDingtalkBinding: () => gate.promise });
  state.beginBinding(); const lookup = state.findBinding();
  assert.equal(events.at(-1)[0], 'busy'); assert.equal(events.at(-1)[1], true);
  gate.resolve(candidate()); await lookup;
  assert.deepEqual(events.filter(e => e[0] === 'busy').slice(-2), [['busy', true], ['busy', false]]);
});

test('refresh clears proof but preserves input and allows a new verified lookup', async t => {
  const { state, writes, reads } = await panel(t);
  state.beginBinding(); state.bindingMobile.value = '13800000000'; await state.findBinding();
  state.bindingReason.value = '已核对'; state.bindingConfirmed.value = true;
  await state.load();
  assert.equal(state.bindingCandidate.value, null); assert.equal(state.bindingConfirmed.value, false);
  assert.equal(state.bindingMobile.value, '13800000000'); assert.equal(state.bindingReason.value, '已核对');
  await state.confirmBinding(); assert.equal(writes.length, 0);
  await state.findBinding(); assert.equal(reads.length, 2);
});

test('network uncertainty blocks duplicate confirms and lookups until status refresh', async t => {
  let attempts = 0;
  const { state, reads } = await panel(t, { confirmDingtalkBinding: async () => { attempts++; throw new Error('timeout'); } });
  state.beginBinding(); await state.findBinding(); state.bindingConfirmed.value = true;
  await state.confirmBinding(); await state.confirmBinding(); await state.findBinding();
  assert.equal(attempts, 1); assert.equal(reads.length, 1); assert.equal(state.bindingNeedsRefresh.value, true);
  await state.load(); assert.equal(state.bindingNeedsRefresh.value, false);
});

test('confirmation returned after employee switch cannot mutate the new panel or show success', async t => {
  const gate = deferred(); const { state, props, events } = await panel(t, { confirmDingtalkBinding: () => gate.promise });
  state.beginBinding(); await state.findBinding(); state.bindingConfirmed.value = true;
  const confirm = state.confirmBinding(); props.userId = 'person-2'; await vue.nextTick();
  gate.resolve({ state: 'enabled', version: 4 }); await confirm;
  assert.equal(state.bindingOpen.value, false); assert.equal(state.bindingCandidate.value, null);
  assert.equal(events.some(e => e[0] === 'changed'), false);
});

test('expiry timer removes confirmation while preserving readable candidate', async t => {
  const { state } = await panel(t, { previewDingtalkBinding: async () => ({ ...candidate(), expiresAt: new Date(Date.now() + 30).toISOString() }) });
  state.beginBinding(); await state.findBinding(); state.bindingConfirmed.value = true;
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(state.bindingExpired.value, true); assert.equal(state.bindingConfirmed.value, false);
  assert.ok(state.bindingCandidate.value);
});

test('lookup failures keep phone; 403 locks until refresh; invalid phone sends no request', async t => {
  const { state, reads } = await panel(t);
  state.beginBinding(); state.bindingMobile.value = '123'; await state.findBinding();
  assert.equal(reads.length, 0); assert.match(state.bindingMobileError.value, /11位/);
  const failed = await panel(t, { previewDingtalkBinding: async () => { throw { response: { status: 403, data: { message: '权限已撤销' } } }; } });
  failed.state.beginBinding(); failed.state.bindingMobile.value = '13800000000'; await failed.state.findBinding();
  assert.equal(failed.state.bindingMobile.value, '13800000000'); assert.equal(failed.state.bindingNeedsRefresh.value, true);
  assert.match(failed.state.bindingError.value, /权限已撤销/);
});
