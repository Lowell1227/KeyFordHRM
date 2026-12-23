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
const summary = (subjectId = '11111111-1111-4111-8111-111111111111', month = '2026-10', canReadRoster = true) => ({ subjectId, month, domain: 'formal', purpose: 'reconciliation',
  roster: { included: canReadRoster ? 21 : null, unassigned: canReadRoster ? 1 : null, conflict: canReadRoster ? 1 : null, excluded: canReadRoster ? 0 : null, scopeCoverage: 'subject_only', canRead: canReadRoster },
  steps: [{ key: 'roster', label: '名单核对', status: 'blocked', count: 2, detail: 'Fictional missing assignments', handler: 'Fictional handler', to: { path: '/payroll/standards', query: { tab: 'rules' }, label: '核对工资规则' } }],
  nextAction: { path: '/payroll/standards', query: { tab: 'rules' }, label: '核对工资规则' }, blockedReasons: ['Fictional missing assignments'], canReadRoster });
const roster = (subjectId = '11111111-1111-4111-8111-111111111111', month = '2026-10', page = 1, total = 21) => ({ subjectId, month, scope: 'company', domain: 'formal', sourceHash: 'fictional-source', scopeCoverage: 'subject_only',
  summary: { included: total, unassigned: 0, conflict: 0, excluded: 0 }, total, page, pageSize: 20, canConfigure: true,
  rows: [{ employeeId: `fictional-${page}`, name: `Fictional person ${page}`, employeeNo: null, status: 'included', reason: 'Fictional approved assignment', workDates: ['2026-10-01'], assignmentSource: 'company', action: null }] });
const rosterCompany = (subjectId = summary().subjectId, canRead = true) => ({
  subject: { id: subjectId, name: 'Fictional payer', capabilities: ['payroll_edit'] }, state: 'ready',
  summary: summary(subjectId, '2026-10', canRead),
});

test('monthly roles use only selected company capabilities and preserve separate duties', () => {
  const { monthlyResponsibilities } = loader()(file('payroll-monthly-actions.ts'));
  const employee = { capabilities: ['payroll_view'], name: '主管' };
  assert.equal(monthlyResponsibilities([employee]).label, '工资查看');
  const dual = monthlyResponsibilities([{ capabilities: ['payroll_edit'] }, { capabilities: ['payroll_approve'] }]);
  assert.equal(dual.label, '工资经办、工资审批');
  assert.equal(dual.reviewer, false);
  assert.equal(dual.operator, true);
  const supervisor = monthlyResponsibilities([{ capabilities: ['payroll_parameter_review'] }]);
  assert.equal(supervisor.label, '资料审核');
  assert.equal(supervisor.operator, false);
  assert.equal(supervisor.approver, false);
});

test('employee issues only link to one batch in the active month and company', () => {
  const { monthlyCalculationBatches } = loader()(file('payroll-monthly-actions.ts'));
  const calculation = { key: 'calculation', to: { path: '/payroll/batches/batch-a' } };
  const current = { subjectId: 'a', month: '2026-10', steps: [calculation] };
  const row = { state: 'ready', subject: { id: 'a' }, summary: current };
  assert.deepEqual(monthlyCalculationBatches([row], '2026-10'), { a: 'batch-a' });
  for (const changes of [{ month: '2026-11' }, { subjectId: 'b' }, { steps: [calculation, calculation] }, { steps: [] }]) {
    assert.deepEqual(monthlyCalculationBatches([{ ...row, summary: { ...current, ...changes } }], '2026-10'), {});
  }
  assert.deepEqual(monthlyCalculationBatches([{ ...row, state: 'error' }], '2026-10'), {});
});

function loader(deps = {}, renderTemplate = false) {
  return function load(filename) {
    const m = new Module(filename, module); m.paths = Module._nodeModulePaths(path.dirname(filename));
    const original = m.require.bind(m);
    m.require = id => Object.hasOwn(deps, id) ? deps[id] : id.endsWith('.vue') ? {} : id.startsWith('.') ? load(path.resolve(path.dirname(filename), `${id}.ts`)) : original(id);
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
  const route = vue.reactive({ path: '/payroll/monthly', query: { subjectId: '11111111-1111-4111-8111-111111111111', month: '2026-10' } });
  const auth = vue.reactive({ token: 'fictional-session', payrollAccessSequence: 0,
    user: { id: 'fictional-editor', payrollAccess: { enabled: true,
      subjects: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'].map(id => ({ id, name: 'Fictional payer', capabilities: ['payroll_edit'] })) } },
    async refreshPayload() { return { enabled: true, subjects: [...this.user.payrollAccess.subjects] }; },
    async refreshPayrollAccess() {
      this.payrollAccessSequence++;
      try {
        const value = await this.refreshPayload();
        this.user.payrollAccess = value;
        return value;
      } catch (cause) {
        this.user.payrollAccess = { enabled: false, subjects: [] };
        throw cause;
      }
    },
    logout() { this.payrollAccessSequence++; this.token = null; this.user = null; },
  });
  const api = { monthly: async (id, month) => summary(id, month),
    roster: async input => { calls.push(['roster', { ...input }]); return roster(input.subjectId, input.month, input.page); }, ...overrides };
  const empty = { render: () => null };
  const deps = {
    '@/router/payroll-return-context': loader()(path.join(root, 'router/payroll-return-context.ts')),
    'vue-router': { onBeforeRouteLeave() {}, onBeforeRouteUpdate() {}, useRoute: () => route, useRouter: () => ({
      replace: async value => { route.query = value.query; },
      push: async value => { pushes.push(value); route.query = value.query; },
      resolve: ({ path, query }) => ({ href: `${path}?${new URLSearchParams(query)}` }),
      back: () => {},
    }) },
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/api/payroll.api': { payrollError: async error => error.response?.data?.message ?? error.message },
    '@/api/payroll-monthly.api': { payrollMonthlyApi: {
      companies: async month => ({ month, companies: auth.user.payrollAccess.subjects.map(({id}, priority) => ({ id, priority, selectable: true, headcount: 1 })) }),
      monthly: async (id, month) => { calls.push(['monthly', id, month]); return api.monthly(id, month); },
      roster: input => api.roster(input),
    } }, '@element-plus/icons-vue': { ArrowRight: empty, Check: empty, RefreshRight: empty },
    './PayrollCompaniesProgress.vue': { default: { render: () => null } },
    '@/components/common/business-list/BusinessListPage.vue': {}, '@/components/common/MobileResultCard.vue': {}, '@/components/common/ListPagination.vue': {},
  };
  if (renderTemplate) {
    deps['@/components/common/business-list/BusinessListPage.vue'] = { default: { inheritAttrs: false, setup: (_props, { slots }) => () => slots.workspace?.() } };
    deps['@/components/common/business-list/BusinessDetailDrawer.vue'] = { default: {
      props: ['modelValue'], inheritAttrs: false, setup: (props, { slots }) => () => props.modelValue ? slots.default?.() : null,
    } };
    deps['./PayrollWorkspaceResults.vue'] = { default: empty };
    deps['./PayrollCompanySelect.vue'] = { default: empty };
    deps['./PayrollPreparationGuide.vue'] = { default: empty };
    deps['./PayrollStageTasks.vue'] = { default: empty };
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
  const props = vue.reactive(name === 'PayrollMonthlyRoster.vue' ? { companies: [rosterCompany()], month: '2026-10' } : {});
  const app = renderer.createApp({ setup: () => () => vue.h(component, props) });
  app.component('el-button', { inheritAttrs: false, setup: (_props, { attrs, slots }) => () => vue.h('button', attrs, slots.default?.()) });
  for (const name of ['el-tag', 'el-date-picker', 'el-select', 'el-option', 'el-icon', 'el-checkbox']) app.component(name,
    { inheritAttrs: false, setup: (_props, { slots }) => () => slots.default?.() });
  app.component('RouterView', empty);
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
  const selection = loader()(file('payroll-company-selection.ts'));
  const { canAccessRoute } = loader({ '../views/compensation/payroll/payroll-company-selection': selection })(path.join(root, 'router/navigation.ts'));
  assert.equal(canAccessRoute(entry, { sysRole: 'system_admin', canViewAll: true, payrollAccess: { enabled: true, subjects: [] } }), false);
  assert.equal(canAccessRoute(entry, { sysRole: 'employee', canViewAll: false, payrollAccess: { enabled: true, subjects: [{ id: '11111111-1111-4111-8111-111111111111', capabilities: ['payroll_parameter_review'] }] } }), true);
});

test('presentation keeps unknown counts unknown and preserves server link plus selected natural month', () => {
  assert.ok(fs.existsSync(file('payroll-monthly-presentation.ts')), 'monthly presentation helpers are missing');
  const p = loader()(file('payroll-monthly-presentation.ts'));
  assert.equal(p.monthlyCount(null), '待核实'); assert.equal(p.monthlyCount(undefined), '待核实'); assert.equal(p.monthlyCount(0), '0');
  assert.deepEqual(p.monthlyTarget({ path: '/payroll/batches', query: { purpose: 'reconciliation', month: 'wrong', subjectId: 'wrong' }, label: 'Reconcile' }, '11111111-1111-4111-8111-111111111111', '2025-04'),
    { path: '/payroll/batches', query: { purpose: 'reconciliation', subjectId: '11111111-1111-4111-8111-111111111111', month: '2025-04' } });
});

test('monthly initial access refresh issues only one request and follows any natural month', async t => {
  const f = fixture(t); await flush();
  assert.deepEqual(f.calls, [['monthly', '11111111-1111-4111-8111-111111111111', '2026-10']]);
  f.state.month.value = '2025-04'; await flush();
  assert.equal(f.state.rows.value.length, 1);
  assert.equal(f.state.rows.value[0].summary.month, '2025-04');
  assert.equal(f.route.query.month, '2025-04');
  const item = loader()(file('payroll-workspace.ts')).workspaceItems(f.state.rows.value, 'prepare', false)[0];
  const opened = [];
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { open: (...args) => opened.push(args) } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete globalThis.window;
  });
  f.state.openTask(item);
  assert.deepEqual(opened, []);
  assert.deepEqual(f.pushes, [{ path: '/payroll/monthly', query: {
    month: '2025-04', stage: 'prepare', subjectId: '11111111-1111-4111-8111-111111111111', panel: 'roster', rosterCompany: item.subjectId,
  } }]);
});

test('payer change clears old data synchronously and late success cannot cross scopes', async t => {
  const f = fixture(t); await flush(); const old = deferred(), next = deferred();
  f.api.monthly = id => id === '11111111-1111-4111-8111-111111111111' ? old.promise : next.promise;
  const pending = f.state.refresh(); await flush(); f.state.selectedCompanyIds.value = ['22222222-2222-4222-8222-222222222222'];
  assert.deepEqual(f.state.rows.value, []); await flush();
  old.resolve(summary()); await pending;
  assert.equal(f.state.rows.value[0].subject.id, '22222222-2222-4222-8222-222222222222'); assert.equal(f.state.rows.value[0].summary, undefined);
  next.resolve(summary('22222222-2222-4222-8222-222222222222')); await flush(); assert.equal(f.state.rows.value[0].summary.subjectId, '22222222-2222-4222-8222-222222222222');
});

test('another authorized company remains selectable while the current summary is slow', async t => {
  const f = fixture(t); await flush(); const old = deferred();
  f.api.monthly = async (id, month) => id === '11111111-1111-4111-8111-111111111111' ? old.promise : summary(id, month);
  const pending = f.state.refresh(); await flush(); f.state.selectedCompanyIds.value = ['22222222-2222-4222-8222-222222222222']; await flush();
  assert.deepEqual(f.state.selectedCompanyIds.value, ['22222222-2222-4222-8222-222222222222']);
  assert.equal(f.state.rows.value[0].summary.subjectId, '22222222-2222-4222-8222-222222222222');
  old.resolve(summary('11111111-1111-4111-8111-111111111111')); await pending;
  assert.equal(f.state.rows.value[0].summary.subjectId, '22222222-2222-4222-8222-222222222222');
});

test('failed monthly request is not a zero summary and retry recovers in place', async t => {
  const f = fixture(t); await flush();
  f.api.monthly = async () => { throw new Error('Fictional unavailable'); }; await f.state.refresh();
  assert.equal(f.state.rows.value[0].summary, undefined); assert.match(f.state.rows.value[0].error, /Fictional unavailable/);
  f.api.monthly = async () => summary(); await f.state.refresh();
  assert.equal(f.state.rows.value[0].state, 'ready'); assert.equal(f.state.rows.value[0].summary.roster.included, 21);
  assert.equal(f.state.failures.value.length, 0);
});

test('a real HTTP-style bad request remains an error, never an empty roster summary', async t => {
  const f = fixture(t); await flush();
  f.api.monthly = async () => { throw { response: { status: 400, data: { message: 'Fictional invalid business month' } } }; };
  await f.state.refresh(); assert.equal(f.state.rows.value[0].summary, undefined);
  assert.equal(f.state.rows.value[0].state, 'error');
  assert.equal(f.state.rows.value[0].error, 'Fictional invalid business month');
});

test('restricted monthly response never requests roster and null counts are not normalized', async t => {
  const f = fixture(t, 'PayrollMonthlyView.vue', { monthly: async () => summary('11111111-1111-4111-8111-111111111111', '2026-10', false) }); await flush();
  assert.equal(f.state.rows.value[0].summary.roster.included, null); assert.equal(f.calls.some(row => row[0] === 'roster'), false);
  assert.equal(f.state.rosterCompanies.value.length, 0);
});

test('the rendered workspace reads a roster only after opening its drawer and both server grants', async t => {
  const f = fixture(t, 'PayrollMonthlyView.vue', {}, true); await flush();
  assert.equal(f.calls.filter(row => row[0] === 'roster').length, 0, 'a permitted summary alone must not read the personnel directory');
  const all = node => [node, ...node.children.flatMap(all)];
  const text = node => node.text + node.children.map(text).join('');
  const button = all(f.host).find(node => node.type === 'button' && text(node).includes('查看本月发薪名单'));
  assert.ok(button, 'the permitted template must offer a company roster action');
  button.props.onClick(); await flush();
  assert.equal(f.calls.filter(row => row[0] === 'roster').length, 1, 'the real template branch must mount the roster after the company action');
  f.auth.refreshPayload = async () => ({ enabled: true,
    subjects: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Fictional reviewer payer', capabilities: ['payroll_review'] }] });
  for (const [canReadRoster, canRead] of [[false, true], [true, false], [false, false]]) {
    f.api.monthly = async () => ({ ...summary('11111111-1111-4111-8111-111111111111', '2026-10', canReadRoster),
      roster: { ...summary().roster, canRead } });
    await f.state.refresh(); await flush();
    assert.deepEqual(f.state.subjects.value[0].capabilities, ['payroll_review']);
    assert.equal(f.state.rosterCompanies.value.length, 0);
    assert.equal(f.calls.filter(row => row[0] === 'roster').length, 1, 'either denied grant must prevent a hidden roster reader');
  }
});

test('an external access refresh unmounts an expanded revoked roster and does not keep reading it', async t => {
  const f = fixture(t, 'PayrollMonthlyView.vue', {}, true); await flush();
  const all = node => [node, ...node.children.flatMap(all)];
  const text = node => node.text + node.children.map(text).join('');
  const button = all(f.host).find(node => node.type === 'button' && text(node).includes('查看本月发薪名单'));
  assert.ok(button); button.props.onClick(); await flush();
  assert.equal(f.calls.filter(row => row[0] === 'roster' && row[1].subjectId === '11111111-1111-4111-8111-111111111111').length, 1);
  assert.equal(f.state.rosterCompanies.value[0].subject.id, '11111111-1111-4111-8111-111111111111');
  const access = deferred(); f.auth.refreshPayload = () => access.promise;
  const pending = f.auth.refreshPayrollAccess();
  assert.deepEqual(f.state.rows.value, []);
  assert.deepEqual(f.state.rosterCompanies.value, [], 'the selected roster must disappear before the refreshed payload arrives');
  await flush();
  assert.equal(all(f.host).some(node => node.type === 'button' && text(node).includes('查看本月发薪名单')), false);
  access.resolve({ enabled: true, subjects: [{ id: '22222222-2222-4222-8222-222222222222', name: 'Fictional remaining payer', capabilities: ['payroll_edit'] }] });
  await pending; await flush();
  assert.deepEqual(f.state.subjects.value.map(row => row.id), ['22222222-2222-4222-8222-222222222222']);
  assert.deepEqual(f.state.rosterCompanies.value, []);
  f.route.query = { month: '2026-10', stage: 'prepare' }; await flush();
  f.state.selectedCompanyIds.value = ['22222222-2222-4222-8222-222222222222']; await flush();
  assert.equal(f.state.rows.value[0].summary.subjectId, '22222222-2222-4222-8222-222222222222');
  assert.equal(f.state.rosterOpen.value, false);
  assert.equal(f.calls.filter(row => row[0] === 'roster' && row[1].subjectId === '11111111-1111-4111-8111-111111111111').length, 1);
  assert.equal(f.calls.filter(row => row[0] === 'roster' && row[1].subjectId === '22222222-2222-4222-8222-222222222222').length, 0, 'remaining companies also require an explicit roster action');
});

test('workspace task counts use people, documents or items without turning attendance person-days into people', () => {
  const steps = [
    { key: 'roster', count: 3, unit: '人' }, { key: 'standards', count: 4, unit: '人' },
    { key: 'deductions', count: 5, unit: '人' }, { key: 'parameters', count: 2, unit: '份' },
    { key: 'approval', count: 1, unit: '份' }, { key: 'attendance', count: 11, unit: '项' },
    { key: 'calculation', count: 7, unit: '项' }, { key: 'reconciliation', count: null, unit: '' },
  ];
  const { workspaceItems } = loader()(file('payroll-workspace.ts'));
  const data = [{ subject: { id: '11111111-1111-4111-8111-111111111111', name: 'Fictional payer', capabilities: ['payroll_edit'] }, state: 'ready',
    summary: { ...summary(), steps: steps.map(row => ({ ...row, label: row.key, status: 'pending', handler: null, to: null,
      detail: row.key === 'attendance' ? '待补覆盖10个人日，待核问题1项' : 'Fictional status' })) } }];
  const items = ['prepare', 'calculate', 'check', 'approve'].flatMap(stage => workspaceItems(data, stage, false));
  for (const step of steps) {
    const item = items.find(row => row.key === step.key);
    assert.ok(item, `${step.key} must be present in its workspace stage`);
    assert.equal(item.countText, step.count === null ? '' : `待处理 ${step.count}${step.unit}`);
    assert.doesNotMatch(item.countText, /涉及人数/);
    if (step.key === 'attendance') {
      assert.match(item.detail, /待补覆盖10个人日，待核问题1项/);
    }
  }
});

test('logout invalidates in-flight workspace before it can expose data', async t => {
  const f = fixture(t); await flush(); const old = deferred(); f.api.monthly = () => old.promise;
  const pending = f.state.refresh(); await flush(); f.auth.logout(); assert.deepEqual(f.state.rows.value, []);
  old.resolve(summary()); await pending; assert.deepEqual(f.state.rows.value, []);
});

test('roster uses remote status/pagination and reaches the last partial page', async t => {
  const f = fixture(t, 'PayrollMonthlyRoster.vue'); await flush();
  const company = f.props.companies[0];
  assert.equal(f.calls[0][1].page, 1);
  assert.equal(f.calls[0][1].status, 'changes');
  await f.state.loadCompany(company, 2); assert.equal(f.state.rows.value[0].name, 'Fictional person 2');
  assert.equal(f.calls.at(-1)[1].page, 2);
  f.state.status.value = 'conflict'; await flush();
  assert.equal(f.calls.at(-1)[1].status, 'conflict'); assert.equal(f.calls.at(-1)[1].page, 1);
});

test('company rosters never mix in the shared directory and pending is fetched only once with its own pager', async t => {
  const own = rosterCompany(), other = rosterCompany('22222222-2222-4222-8222-222222222222');
  own.summary.roster.scopeCoverage = other.summary.roster.scopeCoverage = 'all_candidates';
  const requests = [];
  const f = fixture(t, 'PayrollMonthlyRoster.vue', { roster: async input => {
    requests.push(input);
    return { ...roster(input.subjectId, input.month, input.page, 23), scope: input.scope,
      rows: [{ ...roster().rows[0], status: 'unassigned', sharedCandidate: input.scope === 'pending' || input.subjectId === other.subject.id }] };
  } });
  f.props.companies = [own, other]; await flush();
  assert.deepEqual(f.state.rows.value.map(row => [row.company.id, row.sharedCandidate]), [[own.subject.id, false]]);
  f.state.companyFilter.value = other.subject.id; await flush();
  assert.deepEqual(f.state.rows.value, []);
  f.state.pendingView.value = true; await flush();
  assert.equal(requests.filter(row => row.scope === 'pending').length, 1);
  assert.equal(requests.at(-1).status, undefined);
  assert.equal(f.state.rows.value[0].sharedCandidate, true);
  assert.equal(f.state.confirmationCandidates.value.length, 0);
  assert.equal(f.state.changeSummary({ suggestedCount: 2, changeCount: 2 }), '');
  assert.equal(f.state.changeSummary({ suggestedCount: 2, changeCount: 3 }), '另有 1 条变动或异常');
  await f.state.loadCompany(own, 2); assert.equal(requests.at(-1).page, 2);
  f.state.pendingView.value = false; await flush();
  assert.equal(requests.at(-1).subjectId, other.subject.id);
  assert.equal(requests.at(-1).scope, 'company');
  assert.equal(requests.at(-1).page, 1);
  assert.equal(requests.at(-1).status, 'changes');
  f.state.pendingView.value = true; await flush();
  f.props.companies.forEach(company => { company.summary.roster.scopeCoverage = 'subject_only'; });
  await flush();
  assert.equal(f.state.pendingView.value, false);
  assert.equal(f.state.pendingReader.value, undefined);
  assert.equal(requests.at(-1).scope, 'company');
  assert.equal(f.state.rows.value.some(row => row.sharedCandidate), false);
});

test('roster revocation clears rows immediately and makes no further roster calls', async t => {
  const f = fixture(t, 'PayrollMonthlyRoster.vue'); await flush(); const pending = deferred(); f.api.roster = () => pending.promise;
  const company = f.props.companies[0];
  const load = f.state.loadCompany(company); f.props.companies = []; assert.deepEqual(f.state.rows.value, []);
  pending.resolve(roster()); await load; await flush(); assert.deepEqual(f.state.rows.value, []);
  const count = f.calls.length; await f.state.loadCompany(company, 2); assert.equal(f.calls.length, count);
});

test('roster failure retains filter and page, hides stale rows and allows retry', async t => {
  const f = fixture(t, 'PayrollMonthlyRoster.vue'); await flush();
  const company = f.props.companies[0], id = company.subject.id;
  f.state.status.value = 'conflict'; await flush();
  await f.state.loadCompany(company, 2); f.api.roster = async () => { throw new Error('Fictional page unavailable'); };
  await f.state.loadCompany(company, 2);
  assert.equal(f.state.states.value[id].requestedPage, 2);
  assert.equal(f.state.status.value, 'conflict'); assert.deepEqual(f.state.rows.value, []);
  assert.match(f.state.states.value[id].readError, /unavailable/);
  f.api.roster = async input => roster(input.subjectId, input.month, input.page);
  await f.state.loadCompany(company, 2); assert.equal(f.state.states.value[id].data.page, 2);
});

test('a late error cannot clear a new payer result or its loading state', async t => {
  const f = fixture(t); await flush(); const old = deferred(); f.api.monthly = id => id === '11111111-1111-4111-8111-111111111111' ? old.promise : Promise.resolve(summary(id));
  const pending = f.state.refresh(); await flush(); f.state.selectedCompanyIds.value = ['22222222-2222-4222-8222-222222222222']; await flush();
  old.reject(new Error('Fictional stale error')); await pending;
  assert.equal(f.state.rows.value[0].summary.subjectId, '22222222-2222-4222-8222-222222222222'); assert.equal(f.state.failures.value.length, 0); assert.equal(f.state.loading.value, false);
});

test('refresh is single-flight and a revoked explicit company requires a new authorized selection', async t => {
  const f = fixture(t); await flush(); const access = deferred();
  f.auth.refreshPayload = () => access.promise;
  const a = f.state.refresh(), b = f.state.refresh(); assert.equal(a, b); assert.deepEqual(f.state.rows.value, []);
  access.resolve({ enabled: true, subjects: [{ id: '22222222-2222-4222-8222-222222222222', name: 'Fictional other payer', capabilities: ['payroll_edit'] }] });
  await a; await flush(); assert.deepEqual(f.state.selectedCompanyIds.value, []); assert.equal(f.state.removedSelection.value, true); assert.deepEqual(f.state.rows.value, []);
  assert.match(f.state.error.value, /授权/);
  f.state.selectedCompanyIds.value = ['22222222-2222-4222-8222-222222222222']; await flush(); assert.equal(f.state.rows.value[0].summary.subjectId, '22222222-2222-4222-8222-222222222222');
  assert.equal(f.calls.filter(row => row[0] === 'monthly' && row[1] === '22222222-2222-4222-8222-222222222222').length, 1);
});

test('a refresh click during an ongoing summary read cannot start a duplicate read', async t => {
  const f = fixture(t); await flush(); const pending = deferred(); t.after(() => pending.resolve(summary()));
  let reads = 0; f.api.monthly = () => { reads++; return pending.promise; };
  const first = f.state.refresh(); await flush(); const refresh = f.state.refresh(); await flush();
  assert.equal(first, refresh);
  assert.equal(reads, 1); pending.resolve(summary()); await Promise.all([first, refresh]);
});

test('roster accepts the server-clamped last valid page if the result set shrinks', async t => {
  const f = fixture(t, 'PayrollMonthlyRoster.vue'); await flush();
  const company = f.props.companies[0];
  f.api.roster = async input => { f.calls.push(['roster', { ...input }]); return roster(input.subjectId, input.month, 1, 1); };
  await f.state.loadCompany(company, 2);
  const data = f.state.states.value[company.subject.id].data;
  assert.equal(data.page, 1); assert.equal(data.total, 1); assert.equal(data.rows.length, 1);
  assert.deepEqual(f.calls.map(row => row[1].page), [1, 2]);
});

test('a cross-scope server response is rejected instead of displayed', async t => {
  const f = fixture(t); await flush(); f.api.monthly = async () => summary('22222222-2222-4222-8222-222222222222'); await f.state.refresh();
  assert.equal(f.state.rows.value[0].summary, undefined); assert.match(f.state.rows.value[0].error, /不一致/);
  f.api.monthly = async () => summary('11111111-1111-4111-8111-111111111111', '2026-11'); await f.state.refresh();
  assert.equal(f.state.rows.value[0].summary, undefined); assert.match(f.state.rows.value[0].error, /不一致/);
});

test('monthly API carries only agreed query fields with local error handling', async () => {
  const filename = path.join(root, 'api/payroll-monthly.api.ts'); assert.ok(fs.existsSync(filename), 'monthly read API is missing');
  const calls = [];
  const { payrollMonthlyApi } = loader({ './http': { default: { get: (...args) => { calls.push(args); return Promise.resolve({}); } } } })(filename);
  await payrollMonthlyApi.monthly('11111111-1111-4111-8111-111111111111', '2025-04');
  await payrollMonthlyApi.roster({ subjectId: '11111111-1111-4111-8111-111111111111', month: '2025-04', page: 2, pageSize: 20, status: 'excluded' });
  assert.deepEqual(calls[0], ['/payroll/monthly', { params: { subjectId: '11111111-1111-4111-8111-111111111111', month: '2025-04' }, skipErrorMessage: true }]);
  assert.deepEqual(calls[1], ['/payroll/monthly/roster', { params: { subjectId: '11111111-1111-4111-8111-111111111111', month: '2025-04', page: 2, pageSize: 20, status: 'excluded' }, skipErrorMessage: true }]);
});
