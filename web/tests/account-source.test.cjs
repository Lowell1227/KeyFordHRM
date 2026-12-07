const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');

function drawer(t, read, events = async () => ({ items: [], total: 0 })) {
  const filename = path.resolve(__dirname, '../src/views/admin/components/EmployeeAccountSourcesDrawer.vue');
  const script = compileScript(parse(fs.readFileSync(filename, 'utf8')).descriptor, { id: 'account-source' });
  const auth = vue.reactive({ user: { id: 'manager', loginMode: 'formal', canManageEmployeeAccounts: true } });
  const props = vue.reactive({ modelValue: true });
  const dependencies = {
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/api/employee-account-sources.api': { employeeAccountSourcesApi: { list: read, events } },
    '@/utils/date': { formatDateTime: value => value },
  };
  const compiled = new Module(filename, module);
  compiled.require = name => name in dependencies ? dependencies[name] : name.endsWith('.vue') ? {} : module.require(name);
  compiled._compile(ts.transpileModule(script.content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
  const renderer = vue.createRenderer({ createComment: () => ({}), insert() {}, remove() {}, parentNode: () => null, nextSibling: () => null });
  let state;
  const app = renderer.createApp({ setup() { state = compiled.exports.default.setup(props, { expose() {}, emit() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount());
  return { state, props, auth };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const record = { id: 'source-a', tableName: 'talent_candidates', entityId: 'fictional-entity', generation: 1,
  createdLoginMode: 'test', lastLoginMode: 'formal', hasTestMutation: true, testMutationCount: 2 };

test('source list filters are server-paginated and formal edits retain test creation provenance', async t => {
  const calls = [];
  const { state } = drawer(t, async query => { calls.push(query); return { items: [record], total: 41 }; });
  await flush();
  assert.deepEqual(calls[0], { page: 1, pageSize: 20, createdLoginMode: 'test' });
  assert.equal(state.items.value[0].createdLoginMode, 'test');
  assert.equal(state.items.value[0].lastLoginMode, 'formal');
  state.filter.value = 'test-mutated'; state.page.value = 2;
  await state.load();
  assert.deepEqual(calls.at(-1), { page: 2, pageSize: 20, hasTestMutation: true });
  state.filter.value = 'unknown';
  await state.load();
  assert.equal(calls.at(-1).createdLoginMode, 'unknown');
});

test('source details ignore a stale response after selecting another record', async t => {
  let finish;
  const old = new Promise(resolve => { finish = resolve; });
  const { state } = drawer(t, async () => ({ items: [record], total: 1 }), id => id === 'source-a' ? old : Promise.resolve({ items: [{ id: 'new-event' }], total: 1 }));
  await flush();
  const prior = state.openDetails(record);
  await state.openDetails({ ...record, id: 'source-b' });
  finish({ items: [{ id: 'old-event' }], total: 1 }); await prior;
  assert.equal(state.selected.value.id, 'source-b');
  assert.deepEqual(state.events.value, [{ id: 'new-event' }]);
});

test('switching to a test session clears source records and blocks further reads', async t => {
  let calls = 0;
  const { state, auth } = drawer(t, async () => { calls++; return { items: [record], total: 1 }; });
  await flush();
  auth.user.loginMode = 'test'; await flush();
  await state.load(); await state.openDetails(record);
  assert.deepEqual(state.items.value, []);
  assert.equal(state.selected.value, null);
  assert.equal(calls, 1);
});

test('source detail events use paginated object responses and pass the requested window', async t => {
  const calls = [];
  const { state } = drawer(t, async () => ({ items: [record], total: 1 }), async (id, query) => {
    calls.push([id, query]);
    return { items: [{ id: `event-${query.page}`, operation: 'update', loginMode: 'formal' }], total: 125, ...query };
  });
  await flush();
  await state.openDetails(record);
  assert.equal(state.eventTotal.value, 125);
  assert.equal(state.events.value[0].operation, 'update');
  state.eventPage.value = 2;
  await state.loadEvents();
  assert.deepEqual(calls.at(-1), ['source-a', { page: 2, pageSize: 20 }]);
  assert.equal(state.events.value[0].id, 'event-2');
});
