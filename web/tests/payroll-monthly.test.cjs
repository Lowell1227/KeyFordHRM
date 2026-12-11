const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../src');
const file = name => path.join(root, 'views/compensation/payroll', name);
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const summary = (subjectId = 'payer-a', month = '2026-10', canReadRoster = true) => ({ subjectId, month, domain: 'formal', purpose: 'reconciliation',
  roster: { included: canReadRoster ? 21 : null, unassigned: canReadRoster ? 1 : null, conflict: canReadRoster ? 1 : null, excluded: canReadRoster ? 0 : null, scopeCoverage: 'subject_only', canRead: canReadRoster },
  steps: [{ key: 'roster', label: '名单核对', status: 'blocked', count: 2, detail: 'Fictional missing assignments', handler: 'Fictional handler', to: { path: '/payroll/standards', query: { tab: 'rules' }, label: '核对工资规则' } }],
  nextAction: { path: '/payroll/standards', query: { tab: 'rules' }, label: '核对工资规则' }, blockedReasons: ['Fictional missing assignments'], canReadRoster });
const roster = (subjectId = 'payer-a', month = '2026-10', page = 1, total = 21) => ({ subjectId, month, domain: 'formal', sourceHash: 'fictional-source', scopeCoverage: 'subject_only',
  summary: { included: total, unassigned: 0, conflict: 0, excluded: 0 }, total, page, pageSize: 20, canConfigure: true,
  rows: [{ employeeId: `fictional-${page}`, name: `Fictional person ${page}`, employeeNo: null, status: 'included', reason: 'Fictional approved assignment', workDates: ['2026-10-01'], assignmentSource: 'company', action: null }] });

function loader(deps = {}, renderTemplate = false) {
  return function load(filename) {
    const m = new Module(filename, module); m.paths = Module._nodeModulePaths(path.dirname(filename));
    const original = m.require.bind(m);
    m.require = id => Object.hasOwn(deps, id) ? deps[id] : id.endsWith('.vue') ? {} : id.startsWith('./') ? load(path.resolve(path.dirname(filename), `${id}.ts`)) : original(id);
    let source = fs.readFileSync(filename, 'utf8');
    if (filename.endsWith('.vue')) {
      const descriptor = parse(source).descriptor;
      const compiled = compileScript(descriptor, { id: filename });
      const template = compileTemplate({ source: descriptor.template.content, filename, id: filename, compilerOptions: { bindingMetadata: compiled.bindings } });
      assert.deepEqual(template.errors, [], `template errors: ${filename}`);
      source = compiled.content + (renderTemplate ? `\n${template.code}` : '');
    }
    m._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
    if (renderTemplate && filename.endsWith('.vue')) m.exports.default.render = m.exports.render;
    return m.exports;
  };
}
function fixture(t, name = 'PayrollMonthlyView.vue', overrides = {}, renderTemplate = false) {
  assert.ok(fs.existsSync(file(name)), `${name} must implement the monthly payroll surface`);
  const calls = [], pushes = [];
  const route = vue.reactive({ path: '/payroll/monthly', query: { subjectId: 'payer-a', month: '2026-10' } });
  const auth = vue.reactive({ token: 'fictional-session', user: { id: 'fictional-editor' }, refreshPayrollAccess: async () => ({ enabled: true, subjects: ['payer-a', 'payer-b'].map(id => ({ id, name: 'Fictional payer', capabilities: ['payroll_edit'] })) }) });
  const api = { monthly: async (id, month) => { calls.push(['monthly', id, month]); return summary(id, month); },
    roster: async input => { calls.push(['roster', { ...input }]); return roster(input.subjectId, input.month, input.page); }, ...overrides };
  const deps = {
    'vue-router': { useRoute: () => route, useRouter: () => ({ replace: async value => { route.query = value.query; }, push: async value => { pushes.push(value); } }) },
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/api/payroll.api': { payrollError: async error => error.response?.data?.message ?? error.message },
    '@/api/payroll-monthly.api': { payrollMonthlyApi: api }, '@element-plus/icons-vue': {},
    './PayrollCompaniesProgress.vue': { default: { render: () => null } },
    '@/components/common/business-list/BusinessListPage.vue': {}, '@/components/common/MobileResultCard.vue': {}, '@/components/common/ListPagination.vue': {},
  };
  if (renderTemplate) {
    deps['@/components/common/business-list/BusinessListPage.vue'] = { default: { inheritAttrs: false, setup: (_props, { slots }) => () => slots.workspace?.() } };
    deps['./PayrollScope.vue'] = { default: { render: () => null } };
    const child = loader(deps)(file('PayrollMonthlyRoster.vue')).default; child.render = () => null;
    deps['./PayrollMonthlyRoster.vue'] = { default: child };
  }
  const component = loader(deps, renderTemplate)(file(name)).default, setup = component.setup;
  let state;
  component.setup = (props, context) => { state = setup(props, context); return state; };
  if (!renderTemplate) component.render = () => null;
  const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null });
  const remove = child => { if (child.parent) { const siblings = child.parent.children; siblings.splice(siblings.indexOf(child), 1); child.parent = null; } };
  const renderer = vue.createRenderer({
    createElement: type => node(type), createText: text => node('#text', text), createComment: () => node('#comment'),
    insert(child, parent, anchor) { remove(child); parent.children ??= []; const index = anchor ? parent.children.indexOf(anchor) : -1; parent.children.splice(index < 0 ? parent.children.length : index, 0, child); child.parent = parent; },
    remove, setText(element, text) { element.text = text; }, setElementText(element, text) { element.text = text; for (const child of [...element.children]) remove(child); },
    patchProp(element, key, _previous, value) { element.props[key] = value; },
    parentNode: child => child.parent, nextSibling: child => child.parent?.children[child.parent.children.indexOf(child) + 1] ?? null,
  });
  const props = vue.reactive({ subjectId: 'payer-a', month: '2026-10', canRead: true });
  const app = renderer.createApp({ setup: () => () => vue.h(component, props) });
  for (const name of ['el-tag', 'el-button']) app.component(name, { inheritAttrs: false, setup: (_props, { slots }) => () => slots.default?.() });
  const host = node('root'); app.mount(host);
  t.after(() => app.unmount());
  return { calls, pushes, route, auth, api, props, host, get state() { return state; } };
}

test('monthly route is explicitly subject-capability gated, never system-admin granted', () => {
  const entry = loader()(path.join(root, 'router/routes.ts')).routes.find(route => route.path === '/payroll/monthly');
  assert.ok(entry, 'monthly payroll route is missing');
  assert.equal(entry.meta.payrollOnly, true);
  assert.ok(Array.isArray(entry.meta.payrollCapabilities) && entry.meta.payrollCapabilities.length > 0);
  assert.equal(entry.meta.navigation.order, 0);
  const { canAccessRoute } = loader()(path.join(root, 'router/navigation.ts'));
  assert.equal(canAccessRoute(entry, { sysRole: 'system_admin', canViewAll: true, payrollAccess: { enabled: true, subjects: [] } }), false);
  assert.equal(canAccessRoute(entry, { sysRole: 'employee', canViewAll: false, payrollAccess: { enabled: true, subjects: [{ id: 'payer-a', capabilities: ['payroll_parameter_review'] }] } }), true);
});

test('presentation keeps unknown counts unknown and preserves server link plus selected natural month', () => {
  assert.ok(fs.existsSync(file('payroll-monthly-presentation.ts')), 'monthly presentation helpers are missing');
  const p = loader()(file('payroll-monthly-presentation.ts'));
  assert.equal(p.monthlyCount(null), '待核实'); assert.equal(p.monthlyCount(undefined), '待核实'); assert.equal(p.monthlyCount(0), '0');
  assert.deepEqual(p.monthlyTarget({ path: '/payroll/batches', query: { purpose: 'reconciliation', month: 'wrong', subjectId: 'wrong' }, label: 'Reconcile' }, 'payer-a', '2025-04'),
    { path: '/payroll/batches', query: { purpose: 'reconciliation', subjectId: 'payer-a', month: '2025-04' } });
});

test('monthly initial access refresh issues only one request and follows any natural month', async t => {
  const f = fixture(t); await flush();
  assert.deepEqual(f.calls, [['monthly', 'payer-a', '2026-10']]);
  f.state.month.value = '2025-04'; await flush();
  assert.equal(f.state.dashboard.value.month, '2025-04');
  assert.equal(f.route.query.month, '2025-04');
  f.state.openLink(f.state.dashboard.value.nextAction); assert.equal(f.pushes[0].query.month, '2025-04');
});

test('payer change clears old data synchronously and late success cannot cross scopes', async t => {
  const f = fixture(t); await flush(); const old = deferred(), next = deferred();
  f.api.monthly = id => id === 'payer-a' ? old.promise : next.promise;
  const pending = f.state.load(); f.state.subjectId.value = 'payer-b';
  assert.equal(f.state.dashboard.value, undefined); await flush();
  old.resolve(summary()); await pending; assert.equal(f.state.dashboard.value, undefined);
  next.resolve(summary('payer-b')); await flush(); assert.equal(f.state.dashboard.value.subjectId, 'payer-b');
});

test('another authorized company remains selectable while the current summary is slow', async t => {
  const f = fixture(t); await flush(); const old = deferred();
  f.api.monthly = async (id, month) => id === 'payer-a' ? old.promise : summary(id, month);
  const pending = f.state.load(); f.state.selectCompany('payer-b'); await flush();
  assert.equal(f.state.subjectId.value, 'payer-b');
  assert.equal(f.state.dashboard.value.subjectId, 'payer-b');
  old.resolve(summary('payer-a')); await pending;
  assert.equal(f.state.dashboard.value.subjectId, 'payer-b');
});

test('failed monthly request is not a zero summary and retry recovers in place', async t => {
  const f = fixture(t); await flush();
  f.api.monthly = async () => { throw new Error('Fictional unavailable'); }; await f.state.load();
  assert.equal(f.state.dashboard.value, undefined); assert.match(f.state.loadError.value, /Fictional unavailable/);
  f.api.monthly = async () => summary(); await f.state.load(); assert.equal(f.state.loadError.value, ''); assert.equal(f.state.dashboard.value.roster.included, 21);
});

test('a real HTTP-style bad request remains an error, never an empty roster summary', async t => {
  const f = fixture(t); await flush();
  f.api.monthly = async () => { throw { response: { status: 400, data: { message: 'Fictional invalid business month' } } }; };
  await f.state.load(); assert.equal(f.state.dashboard.value, undefined);
  assert.equal(f.state.loadError.value, 'Fictional invalid business month');
});

test('restricted monthly response never requests roster and null counts are not normalized', async t => {
  const f = fixture(t, 'PayrollMonthlyView.vue', { monthly: async () => summary('payer-a', '2026-10', false) }); await flush();
  assert.equal(f.state.dashboard.value.roster.included, null); assert.equal(f.calls.some(row => row[0] === 'roster'), false);
  assert.match(fs.readFileSync(file('PayrollMonthlyView.vue'), 'utf8'), /v-if="dashboard\.canReadRoster/);
});

test('the rendered dashboard mounts roster only for a permitted server response', async t => {
  const f = fixture(t, 'PayrollMonthlyView.vue', {}, true); await flush();
  assert.equal(f.calls.filter(row => row[0] === 'roster').length, 1, 'permitted template branch must actually mount the roster component');
  f.api.monthly = async () => summary('payer-a', '2026-10', false); await f.state.load(); await flush();
  assert.equal(f.calls.filter(row => row[0] === 'roster').length, 1, 'restricted template branch must not mount a hidden roster reader');
  const restricted = fixture(t, 'PayrollMonthlyView.vue', { monthly: async () => summary('payer-a', '2026-10', false) }, true);
  await flush(); assert.equal(restricted.calls.length, 0);
});

test('rendered step counts use people, documents or items without turning attendance person-days into people', async t => {
  const steps = [
    { key: 'roster', count: 3, unit: '人' }, { key: 'standards', count: 4, unit: '人' },
    { key: 'deductions', count: 5, unit: '人' }, { key: 'parameters', count: 2, unit: '份' },
    { key: 'approval', count: 1, unit: '份' }, { key: 'attendance', count: 11, unit: '项' },
    { key: 'future_step', count: 7, unit: '项' }, { key: 'unavailable_step', count: null, unit: '' },
  ];
  const f = fixture(t, 'PayrollMonthlyView.vue', { monthly: async () => ({ ...summary('payer-a', '2026-10', false),
    steps: steps.map(row => ({ ...row, label: row.key, status: 'pending', handler: null, to: null,
      detail: row.key === 'attendance' ? '待补覆盖10个人日，待核问题1项' : 'Fictional status' })) }) }, true);
  await flush();
  const all = node => [node, ...node.children.flatMap(all)];
  const text = node => node.text + node.children.map(text).join('');
  for (const step of steps) {
    const article = all(f.host).find(node => node.props['data-step'] === step.key);
    assert.ok(article, `${step.key} must be rendered`);
    assert.ok(text(article).includes(step.count === null ? '待核实' : `${step.count}${step.unit}`), text(article));
    assert.doesNotMatch(text(article), /涉及人数/);
    if (step.key === 'attendance') {
      assert.match(text(article), /待核项/);
      assert.match(text(article), /待补覆盖10个人日，待核问题1项/);
    }
  }
});

test('logout invalidates in-flight dashboard before it can expose data', async t => {
  const f = fixture(t); await flush(); const old = deferred(); f.api.monthly = () => old.promise;
  const pending = f.state.load(); f.auth.token = ''; assert.equal(f.state.dashboard.value, undefined);
  old.resolve(summary()); await pending; assert.equal(f.state.dashboard.value, undefined);
});

test('roster uses remote status/pagination and reaches the last partial page', async t => {
  const f = fixture(t, 'PayrollMonthlyRoster.vue'); await flush();
  assert.equal(f.calls[0][1].page, 1);
  f.state.page.value = 2; await flush(); assert.equal(f.state.data.value.rows[0].name, 'Fictional person 2');
  assert.equal(f.calls.at(-1)[1].page, 2);
  f.state.status.value = 'conflict'; await flush();
  assert.equal(f.calls.at(-1)[1].status, 'conflict'); assert.equal(f.calls.at(-1)[1].page, 1);
});

test('roster revocation clears rows immediately and makes no further roster calls', async t => {
  const f = fixture(t, 'PayrollMonthlyRoster.vue'); await flush(); const pending = deferred(); f.api.roster = () => pending.promise;
  const load = f.state.load(); f.props.canRead = false; assert.equal(f.state.data.value, undefined);
  pending.resolve(roster()); await load; await flush(); assert.equal(f.state.data.value, undefined);
  const count = f.calls.length; f.state.page.value = 2; await flush(); assert.equal(f.calls.length, count);
});

test('roster failure retains filter and page, hides stale rows and allows retry', async t => {
  const f = fixture(t, 'PayrollMonthlyRoster.vue'); await flush();
  f.state.page.value = 2; await flush(); f.api.roster = async () => { throw new Error('Fictional page unavailable'); };
  await f.state.load(); assert.equal(f.state.page.value, 2); assert.equal(f.state.data.value, undefined); assert.match(f.state.error.value, /unavailable/);
  f.api.roster = async input => roster(input.subjectId, input.month, input.page); await f.state.load(); assert.equal(f.state.data.value.page, 2);
});

test('a late error cannot clear a new payer result or its loading state', async t => {
  const f = fixture(t); await flush(); const old = deferred(); f.api.monthly = id => id === 'payer-a' ? old.promise : Promise.resolve(summary(id));
  const pending = f.state.load(); f.state.subjectId.value = 'payer-b'; await flush();
  old.reject(new Error('Fictional stale error')); await pending;
  assert.equal(f.state.dashboard.value.subjectId, 'payer-b'); assert.equal(f.state.loadError.value, ''); assert.equal(f.state.busy.value, false);
});

test('refresh is single-flight and removes a revoked payer without losing another authorized payer', async t => {
  const f = fixture(t); await flush(); const access = deferred();
  f.auth.refreshPayrollAccess = () => access.promise;
  const a = f.state.refresh(), b = f.state.refresh(); assert.equal(a, b); assert.equal(f.state.dashboard.value, undefined);
  access.resolve({ enabled: true, subjects: [{ id: 'payer-b', name: 'Fictional other payer', capabilities: ['payroll_edit'] }] });
  await a; await flush(); assert.equal(f.state.subjectId.value, 'payer-b'); assert.equal(f.state.dashboard.value.subjectId, 'payer-b');
  assert.equal(f.calls.filter(row => row[0] === 'monthly' && row[1] === 'payer-b').length, 1);
});

test('a refresh click during an ongoing summary read cannot start a duplicate read', async t => {
  const f = fixture(t); await flush(); const pending = deferred(); t.after(() => pending.resolve(summary()));
  let reads = 0; f.api.monthly = () => { reads++; return pending.promise; };
  const first = f.state.load(), refresh = f.state.refresh(); await flush();
  assert.equal(reads, 1); pending.resolve(summary()); await Promise.all([first, refresh]);
});

test('roster moves to the last valid server page once if the result set shrinks', async t => {
  const f = fixture(t, 'PayrollMonthlyRoster.vue'); await flush();
  f.api.roster = async input => { f.calls.push(['roster', { ...input }]); return { ...roster(input.subjectId, input.month, input.page, 1), rows: input.page === 1 ? roster().rows : [] }; };
  f.state.page.value = 2; await flush(); await flush();
  assert.equal(f.state.page.value, 1); assert.equal(f.state.data.value.total, 1); assert.equal(f.state.data.value.rows.length, 1);
  assert.deepEqual(f.calls.slice(-2).map(row => row[1].page), [2, 1]);
});

test('a cross-scope server response is rejected instead of displayed', async t => {
  const f = fixture(t); await flush(); f.api.monthly = async () => summary('payer-b'); await f.state.load();
  assert.equal(f.state.dashboard.value, undefined); assert.match(f.state.loadError.value, /不一致/);
});

test('monthly API carries only agreed query fields with local error handling', async () => {
  const filename = path.join(root, 'api/payroll-monthly.api.ts'); assert.ok(fs.existsSync(filename), 'monthly read API is missing');
  const calls = [];
  const { payrollMonthlyApi } = loader({ './http': { default: { get: (...args) => { calls.push(args); return Promise.resolve({}); } } } })(filename);
  await payrollMonthlyApi.monthly('payer-a', '2025-04');
  await payrollMonthlyApi.roster({ subjectId: 'payer-a', month: '2025-04', page: 2, pageSize: 20, status: 'excluded' });
  assert.deepEqual(calls[0], ['/payroll/monthly', { params: { subjectId: 'payer-a', month: '2025-04' }, skipErrorMessage: true }]);
  assert.deepEqual(calls[1], ['/payroll/monthly/roster', { params: { subjectId: 'payer-a', month: '2025-04', page: 2, pageSize: 20, status: 'excluded' }, skipErrorMessage: true }]);
});
