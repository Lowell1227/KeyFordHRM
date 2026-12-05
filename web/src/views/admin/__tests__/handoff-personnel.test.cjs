const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../../..');
const flush = () => new Promise(resolve => setImmediate(resolve));
const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
const row = id => ({ id, departmentName: `Department ${id}`, positionName: `Position ${id}`, status: 'pending', action: 'create', proposedValue: {}, baseValue: {}, createdBy: { name: 'Fictional author' } });
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function load(file, dependencies, source = fs.readFileSync(file, 'utf8')) {
  const loaded = new Module(file, module); loaded.paths = Module._nodeModulePaths(path.dirname(file));
  const original = loaded.require.bind(loaded);
  loaded.require = id => id in dependencies ? dependencies[id] : id.endsWith('.vue') ? {} : id.startsWith('@/') ? load(path.join(root, `${id.slice(2)}.ts`), dependencies) : id.startsWith('.') ? load(path.resolve(path.dirname(file), `${id}.ts`), dependencies) : original(id);
  loaded._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
  return loaded.exports;
}
async function view(t) {
  const pending = { department: [row('one'), row('two')], position: [row('one'), row('two')] };
  const reads = { department: 0, position: 0 }, writes = [], messages = [], prompts = [], events = [];
  let request = async () => ({}), prompt = async () => ({ value: 'Fictional rejection reason' }), failRead = false;
  const api = category => ({
    listChangeRequests: async () => { reads[category]++; if (failRead) throw Error('read failed'); return { items: pending[category].map(item => ({ ...item })), total: pending[category].length }; },
    approveChange: id => { writes.push({ category, action: 'approve', id }); return request(category, id); },
    rejectChange: (id, reason) => { writes.push({ category, action: 'reject', id, reason }); return request(category, id); },
    approve: id => { writes.push({ category, action: 'approve', id }); return request(category, id); },
    reject: (id, reason) => { writes.push({ category, action: 'reject', id, reason }); return request(category, id); },
  });
  const file = path.resolve(__dirname, '../components/PersonnelPendingReviews.vue');
  const dependencies = {
    'element-plus': { ElMessage: Object.fromEntries(['success', 'warning', 'error', 'info'].map(level => [level, value => messages.push({ level, value })])), ElMessageBox: { prompt: (...args) => { prompts.push(args); return prompt(); } } },
    '@element-plus/icons-vue': {}, '@/api/employee-archives.api': { employeeArchivesApi: {} },
    '@/api/departments.api': { departmentsApi: api('department') }, '@/api/positions.api': { positionsApi: api('position') },
    '@/api/users.api': { usersApi: {} }, '@/api/contract-subjects.api': { contractSubjectsApi: {} },
  };
  const previousWindow = globalThis.window;
  globalThis.window = { dispatchEvent: () => {} };
  const component = load(file, dependencies, compileScript(parse(fs.readFileSync(file, 'utf8')).descriptor, { id: file }).content).default;
  let state;
  const app = renderer.createApp({ setup() { state = component.setup({ canReviewEmployee: false, canReviewDepartment: true, canReviewPosition: true }, { expose() {}, emit: value => events.push(value) }); return () => null; } });
  app.mount({}); t.after(() => { app.unmount(); globalThis.window = previousWindow; }); await flush();
  return { state, pending, reads, writes, messages, prompts, events, request: fn => { request = fn; }, prompt: fn => { prompt = fn; }, failRead: value => { failRead = value; } };
}
const cases = [
  ['department', 'approveDepartments', 'selectedDepartments', 'departmentLoading', 'departmentItems', 'loadDepartmentReviews'],
  ['department', 'rejectDepartments', 'selectedDepartments', 'departmentLoading', 'departmentItems', 'loadDepartmentReviews'],
  ['position', 'approvePositions', 'selectedPositions', 'positionLoading', 'positionItems', 'loadPositionReviews'],
  ['position', 'rejectPositions', 'selectedPositions', 'positionLoading', 'positionItems', 'loadPositionReviews'],
];
for (const [category, action, selection, loading, items] of cases) {
  test(`${action}: a conflict cannot unlock before the late success; refresh and preserve only actionable selection`, async t => {
    const v = await view(t), late = deferred();
    v.state[selection].value = [...v.state[items].value];
    v.request(async (_category, id) => { if (id === 'one') throw { response: { status: 409, data: { message: 'Fictional already processed' } } }; await late.promise; v.pending[category] = v.pending[category].filter(item => item.id !== 'two'); return {}; });
    const running = v.state[action](v.state[selection].value).catch(() => {});
    await flush();
    const locked = v.state[loading].value, before = v.writes.length;
    // Re-entrant clicks while an earlier request is still running must not replay either item.
    if (locked) await v.state[action](v.state[selection].value);
    late.resolve(); await running; await flush();
    assert.equal(locked, true, 'batch must remain locked until every request settles');
    assert.equal(v.writes.length, before);
    assert.equal(v.state[loading].value, false);
    assert.deepEqual(v.state[selection].value.map(item => item.id), ['one']);
    assert.equal(v.reads[category], 2); assert.equal(v.reads[category === 'department' ? 'position' : 'department'], 1);
    assert.ok(v.messages.some(item => item.level === 'warning' && item.value.includes('1') && item.value.includes('Fictional already processed')));
    assert.equal(v.events.filter(value => value === 'changed').length, 1);
    if (action.startsWith('reject')) {
      v.request(async () => ({})); await v.state[action](v.state[selection].value);
      assert.equal(v.prompts[1][2].inputValue, 'Fictional rejection reason');
    }
  });
  test(`${action}: another reviewer completing the failed row removes it instead of replaying`, async t => {
    const v = await view(t); v.state[selection].value = [...v.state[items].value];
    v.request(async (_category, id) => { v.pending[category] = v.pending[category].filter(item => item.id !== id); if (id === 'one') throw { response: { status: 409, data: { message: 'Processed elsewhere' } } }; return {}; });
    await v.state[action](v.state[selection].value).catch(() => {});
    assert.deepEqual(v.state[items].value, []); assert.deepEqual(v.state[selection].value, []); assert.equal(v.writes.length, 2);
  });
  test(`${action}: unknown response is reported separately and never auto-selected or replayed`, async t => {
    const v = await view(t); v.state[selection].value = [...v.state[items].value];
    v.request(async (_category, id) => { if (id === 'one') throw { response: { status: 503 } }; v.pending[category] = v.pending[category].filter(item => item.id !== id); return {}; });
    await v.state[action](v.state[selection].value).catch(() => {}); await flush();
    assert.equal(v.writes.length, 2); assert.deepEqual(v.state[selection].value, []);
    assert.ok(v.messages.some(item => /结果.*(?:未知|待核实|待核对)/.test(item.value)), 'unknown result must not be labelled a definite failure');
  });
  test(`${action}: failed list refresh blocks stale actions until an explicit successful read`, async t => {
    const v = await view(t), rows = [...v.state[items].value]; v.state[selection].value = rows;
    v.request(async () => ({})); v.failRead(true);
    await v.state[action](rows); await v.state[action](rows);
    assert.equal(v.writes.length, 2); assert.deepEqual(v.state[selection].value, []);
    assert.equal(v.state.changeReviewRefreshError.value[category], true);
    v.failRead(false); await v.state.refreshChangeReviews(category);
    assert.equal(v.state.changeReviewRefreshError.value[category], false);
  });
}
for (const [category, action, selection, loading, items] of [cases[0], cases[2]]) {
  test(`${category}: a single-row action preserves other selected pending requests`, async t => {
    const v = await view(t); v.state[selection].value = [...v.state[items].value];
    v.request(async (_category, id) => { v.pending[category] = v.pending[category].filter(row => row.id !== id); return {}; });
    await v.state[action]([v.state[items].value[0]]);
    assert.deepEqual(v.state[selection].value.map(row => row.id), ['two']);
  });
  test(`${category}: a later batch cannot silently re-enable an earlier unknown result`, async t => {
    const v = await view(t); v.state[selection].value = [...v.state[items].value];
    v.request(async (_category, id) => { throw { response: { status: id === 'one' ? 503 : 400, data: { message: 'Needs correction' } } }; });
    await v.state[action](v.state[selection].value);
    v.request(async () => ({})); await v.state[action](v.state[selection].value);
    assert.equal(v.state.changeReviewable(category, v.state[items].value.find(row => row.id === 'one')), false);
    const before = v.writes.length; await v.state[action]([v.state[items].value.find(row => row.id === 'one')]);
    assert.equal(v.writes.length, before);
  });
}
for (const [category, action, selection, loading, items] of [cases[1], cases[3]]) {
  test(`${action}: cancelling the reason prompt preserves selection without any writes`, async t => {
    const v = await view(t); v.state[selection].value = [...v.state[items].value]; v.prompt(async () => { throw 'cancel'; });
    await v.state[action](v.state[selection].value);
    assert.equal(v.writes.length, 0); assert.deepEqual(v.state[selection].value.map(row => row.id), ['one', 'two']); assert.equal(v.state[loading].value, false);
  });
}
