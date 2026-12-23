// Component-state and presentation regressions; no HTTP, database or dev server.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../src/views/compensation/payroll');
const flush = () => new Promise(resolve => setImmediate(resolve));

function load(file, overrides = {}, render = false) {
  const filename = path.join(root, file);
  assert.ok(fs.existsSync(filename), `Missing payroll presentation: ${file}`);
  let source = fs.readFileSync(filename, 'utf8');
  if (file.endsWith('.vue')) {
    const { descriptor } = parse(source), script = compileScript(descriptor, { id: file, ...(render ? { genDefaultAs: 'View' } : {}) });
    source = script.content;
    if (render) {
      const template = compileTemplate({ source: descriptor.template.content, filename, id: file, compilerOptions: { bindingMetadata: script.bindings } });
      assert.deepEqual(template.errors, []);
      source += `\n${template.code}\nView.render = render;\nexport default View;`;
    }
  }
  source = source.replace(/import\.meta\.env\.VITE_PREVIEW_MODE/g, "'false'");
  const m = new Module(filename, module); m.paths = module.paths;
  m.require = id => {
    if (Object.hasOwn(overrides, id)) return overrides[id];
    if (id.endsWith('.vue')) return {};
    if (id === '../../../api/payroll-change') return load('../../../api/payroll-change.ts', overrides);
    if (id === '@/router/configuration-targets') return load('../../../router/configuration-targets.ts', overrides);
    if (id.startsWith('./')) return load(`${id.slice(2)}.ts`, overrides);
    return require(id);
  };
  m._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
  return m.exports;
}

function rendered(t, file, props) {
  const node = (type, text = '') => ({ type, text, children: [], parent: null });
  const renderer = vue.createRenderer({
    createElement: type => node(type), createText: text => node('#text', text), createComment: () => node('#comment'),
    insert(child, parent, anchor) { const index = anchor ? parent.children.indexOf(anchor) : -1; parent.children.splice(index < 0 ? parent.children.length : index, 0, child); child.parent = parent; },
    remove(child) { child.parent.children.splice(child.parent.children.indexOf(child), 1); },
    setText(child, text) { child.text = text; }, setElementText(child, text) { child.text = text; child.children = []; },
    patchProp() {}, parentNode: child => child.parent, nextSibling: child => child.parent?.children[child.parent.children.indexOf(child) + 1] ?? null,
  });
  const app = renderer.createApp(load(file, {}, true).default, props);
  const pass = { setup: (_, { slots }) => () => vue.h('div', slots.default?.()) };
  app.component('el-timeline', pass);
  app.component('el-timeline-item', { props: ['timestamp'], setup: (props, { slots }) => () => vue.h('div', [props.timestamp, slots.default?.()]) });
  const root = node('root'); app.mount(root); t.after(() => app.unmount());
  // A hidden technical trace cannot satisfy a business summary assertion.
  const visibleText = item => item.type === 'details' ? '' : item.text + item.children.map(visibleText).join('');
  return visibleText(root);
}

async function standards(t, options = {}) {
  const writes = [], navigations = [];
  const scope = { subjects: vue.ref([]), subjectId: vue.ref('subject'), month: vue.ref('2037-01'), has: () => true, loading: vue.ref(false), error: vue.ref(''), refreshAccess: async () => {} };
  const component = load('PayrollStandardsView.vue', {
    vue: { ...vue, onMounted() {}, onScopeDispose() {} },
    'vue-router': { useRoute: () => ({ query: { subjectId: 'subject', month: '2037-01' } }), useRouter: () => ({ push: async value => navigations.push(value) }), onBeforeRouteLeave() {} },
    'element-plus': { ElMessageBox: {} }, '@element-plus/icons-vue': {},
    '@/utils/preview-mode': { isLocalPreview: false }, './usePayrollScope': { usePayrollScope: () => scope },
    '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'operator' } }) },
    '@/api/payroll-monthly.api': { payrollMonthlyApi: { monthly: async () => undefined } },
    '@/api/payroll.api': { payrollApi: {
      standards: async () => options.standards ?? [], rules: async () => options.rules ?? [], employees: async (subject, month) => options.employees?.(month, subject) ?? [],
      operators: async () => [{ id: 'p', name: 'Fictional approver', capabilities: ['payroll_approve'] }], cycles: async () => [],
      createRule: async value => { writes.push(JSON.parse(JSON.stringify(value))); return { id: 'draft', version: 1, ...value }; },
      submitParameter: async () => ({ id: 'release' }),
    }, payrollError: async error => error.message },
  }).default;
  const effect = vue.effectScope(); t.after(() => effect.stop());
  const vm = effect.run(() => component.setup({}, { expose() {} }));
  vm.edit('rule'); vm.rule.value.effectiveFrom = '2037-01-01'; await flush();
  vm.rule.value.config.workCalendars['2037-01'] = { sourceVersion: 'fixture-v1', evidenceRef: 'Fictional calendar', days: [{ workDate: '2037-01-05', units: '1' }] };
  if (!options.blankApprovers) vm.rule.value.config.approvers = ['p'];
  return { vm, writes, navigations, scope };
}

test('new wage rules explicitly use direct approval and require a final approver', async t => {
  const { vm, writes } = await standards(t, { blankApprovers: true });
  assert.equal(vm.rule.value.config.approvalMode, 'approval_only');
  assert.deepEqual(vm.rule.value.config.reviewers, []);
  await vm.save(); assert.equal(writes.length, 0); assert.match(vm.fields.approvers ?? '', /审批人/);
  vm.rule.value.config.approvers = ['p'];
  await vm.save(); assert.equal(writes.length, 1, JSON.stringify(vm.fields));
  assert.equal(writes[0].config.approvalMode, 'approval_only');
  assert.deepEqual(writes[0].config.reviewers, []);
});

test('copying an old review rule retains its original path until the draft explicitly switches', async t => {
  const { vm } = await standards(t);
  const old = JSON.parse(JSON.stringify(vm.rule.value));
  delete old.config.approvalMode; old.config.reviewers = ['r'];
  const original = JSON.stringify(old);
  vm.edit('rule', old); await flush();
  assert.equal(vm.directApproval.value, false);
  assert.deepEqual(vm.rule.value.config.reviewers, ['r']);
  vm.useDirectApproval();
  assert.equal(vm.directApproval.value, true); assert.equal(vm.rule.value.config.approvalMode, 'approval_only');
  assert.deepEqual(vm.rule.value.config.reviewers, []);
  assert.equal(JSON.stringify(old), original, 'the original approved rule must remain unchanged');
});

test('rule numeric validation attaches each error to its actual field, retaining unconfirmed blanks', async t => {
  const { vm, writes } = await standards(t);
  vm.rule.value.config.normalHourly = 'bad'; vm.rule.value.config.overtime.restday = '-2';
  vm.rule.value.config.paidHourly.absence = '1e2';
  await vm.save();
  assert.match(vm.fields.normalHourly ?? '', /非负/);
  assert.match(vm.fields['overtime.restday'] ?? '', /非负/);
  assert.match(vm.fields['paidHourly.absence'] ?? '', /非负/);
  assert.equal(vm.fields['paidHourly.sick_leave'], undefined);
  assert.equal(writes.length, 0); assert.equal(vm.open.value, true);
});

test('manual performance uses the authorized company archive for each attribution month', async t => {
  const reads = [];
  const { vm, writes } = await standards(t, { employees: (month, subject) => {
    reads.push([subject, month]);
    return month === '2037-01' ? [{ id: 'a', name: 'Fictional A' }, { id: 'b', name: 'Fictional B' }]
      : [{ id: 'c', name: 'Fictional C' }];
  } });
  vm.addMapping(); await flush();
  assert.deepEqual(vm.manualPeopleState('2037-01').employees.map(person => person.id), ['a', 'b']);
  assert.equal(vm.manualPeopleState('2037-02').employees.length, 0);
  vm.mappings.value[0].manualAmounts = { a: '123.40', b: '0' }; vm.mappings.value[0].evidenceRef = 'Fictional monthly input';
  vm.addMapping(); vm.mappings.value[1].month = '2037-02'; await flush();
  assert.deepEqual(reads, [['subject', '2037-01'], ['subject', '2037-02']]);
  assert.deepEqual(vm.manualPeopleState('2037-02').employees.map(person => person.id), ['c']);
  vm.mappings.value[1].manualAmounts = { a: '100' }; vm.mappings.value[1].evidenceRef = 'Fictional second month';
  await vm.save();
  assert.equal(writes.length, 0);
  assert.match(vm.fields['performance.1.manualAmounts.a'], /有效人员范围/);
  assert.equal(vm.fields['performance.0.manualAmounts.a'], undefined);
  vm.mappings.value[1].manualAmounts = { c: '100' };
  await vm.save(); assert.equal(writes.length, 1, JSON.stringify(vm.fields));
  assert.deepEqual(writes[0].config.performance['2037-01'].manualAmounts, { a: '123.40', b: '0.00' });
  assert.deepEqual(writes[0].config.performance['2037-02'].manualAmounts, { c: '100.00' });
  assert.equal(Object.hasOwn(writes[0].config, 'employeeScope'), false);
});

test('manual amounts are blocked while refreshing and after a transfer or conflict removes a person', async t => {
  let finish, count = 0;
  const updated = new Promise(resolve => { finish = resolve; });
  const { vm, writes } = await standards(t, { employees: () => ++count === 1
    ? [{ id: 'a', name: 'Fictional A' }, { id: 'b', name: 'Fictional B' }] : updated });
  vm.addMapping(); await flush();
  const mapping = vm.mappings.value[0];
  mapping.manualAmounts = { a: '100', conflict: '200' }; mapping.evidenceRef = 'Fictional';
  const reload = vm.loadManualPeople(mapping.month, true);
  assert.equal(vm.manualPeopleState(mapping.month).loading, true);
  assert.deepEqual(vm.manualPeopleState(mapping.month).employees, []);
  await vm.save();
  assert.ok(vm.fields['performance.0.people']); assert.equal(writes.length, 0);
  finish([{ id: 'b', name: 'Fictional B' }]); await reload;
  await vm.save();
  assert.ok(vm.fields['performance.0.manualAmounts.a']); assert.ok(vm.fields['performance.0.manualAmounts.conflict']);
  assert.equal(writes.length, 0);
  mapping.manualAmounts = { b: '150' };
  await vm.save();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].config.performance['2037-01'].manualAmounts, { b: '150.00' });
});

test('submission opens the exact review with the chosen company and month, and a saved old draft clears on scope change', async t => {
  const { vm, scope, navigations } = await standards(t);
  vm.open.value = false;
  await vm.submit('rule', { id: 'draft', version: 1 });
  assert.deepEqual(navigations[0], { path: '/payroll/parameter-reviews', query: { subjectId: 'subject', month: '2037-01', releaseId: 'release' } });
  vm.savedDraft.value = { kind: 'rule', row: { id: 'old-draft' } };
  scope.month.value = '2037-02'; await flush();
  assert.equal(vm.savedDraft.value, undefined);
});

test('real reconciliation defaults to net even when no reviewed deduction profile exists', async t => {
  const b = { id: 'batch', subjectId: 'subject', month: '2037-01', payMonth: '2037-02', purpose: 'reconciliation', status: 'draft', version: 1, versions: [] };
  const effect = vue.effectScope(); t.after(() => effect.stop());
  const component = load('PayrollBatchDetail.vue', {
    vue: { ...vue, onBeforeUnmount() {} },
    'vue-router': { useRoute: () => ({ params: { id: 'batch' }, query: {} }), useRouter: () => ({}), onBeforeRouteLeave() {}, onBeforeRouteUpdate() {} },
    'element-plus': { ElMessageBox: {} }, '@element-plus/icons-vue': {}, '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'hr' } }) },
    '@/api/payroll.api': { payrollApi: { batch: async () => b, employees: async () => [], operators: async () => [], deductionProfiles: async () => [] }, payrollError: async e => e.message },
  }).default;
  const vm = effect.run(() => component.setup({ access: { enabled: true, subjects: [{ id: 'subject', capabilities: ['payroll_edit'] }] } }, { expose() {}, emit() {} }));
  await flush(); assert.equal(vm.calculationMode.value, 'net');
  await vm.selectAction('calculate'); assert.equal(vm.action.value, 'calculate');
  await vm.run(); assert.match(vm.fields.value.payDate, /发薪日/);
});

test('reconciliation net rows cannot offer payment even if an outer caller passes canPay', () => {
  const component = load('PayrollNetResults.vue').default;
  const props = { snapshot: { rows: [] }, payments: [], canPay: true, purpose: 'reconciliation' };
  const vm = component.setup(props, { expose() {}, emit() {} });
  assert.equal(vm.canPayRow({ employeeId: 'a', result: { status: 'ready' } }), false);
});

test('parameter comparison includes membership, zero wages, manual pay, calendar, pricing and ordered approval path', () => {
  const { parameterChanges } = load('payroll-workflow-presentation.ts');
  const config = { employeeScope: { employeeIds: ['a'], evidenceRef: 'Scope v1' }, workCalendars: { '2037-01': { sourceVersion: 'v1', evidenceRef: 'Calendar v1', days: [{ workDate: '2037-01-05', units: '1' }] } }, monthlyUnits: {}, normalHourly: '20', paidHourly: {}, overtime: {}, reviewers: ['r1', 'r2'], approvers: ['p'], performance: { '2037-01': { sourceKind: 'manual', manualAmounts: { a: '0.00' }, evidenceRef: 'Pay v1' } } };
  const previous = { effectiveFrom: '2037-01-01', effectiveTo: null, config };
  const next = JSON.parse(JSON.stringify(previous)); next.config.employeeScope.employeeIds = ['b']; next.config.normalHourly = '25';
  next.config.workCalendars['2037-01'].days[0].units = '0.5'; next.config.performance['2037-01'].manualAmounts.a = '80'; next.config.reviewers.reverse();
  const release = { kind: 'rule', previousParameterId: 'old', previousSnapshot: previous, snapshot: next };
  const labels = id => ({ a: 'Fictional A', b: 'Fictional B', r1: 'Reviewer one', r2: 'Reviewer two', p: 'Approver' }[id] ?? '待核人员');
  const text = JSON.stringify(parameterChanges(release, labels));
  for (const value of ['新增', '移除', 'Fictional A', 'Fictional B', '0.00', '80', '工作日日历', '0.5', '20', '25', 'Reviewer one', 'Reviewer two']) assert.ok(text.includes(value), value);
  const standard = parameterChanges({ kind: 'standard', previousParameterId: 'old', previousSnapshot: { fixedMonthly: '0' }, snapshot: { fixedMonthly: '100' } }, labels);
  assert.ok(standard.some(row => row.label === '固定月薪' && row.before === '0' && row.after === '100'));
});

test('comparison distinguishes missing old snapshot from first setup, without inventing zeros', () => {
  const { parameterChanges } = load('payroll-workflow-presentation.ts');
  const release = { kind: 'standard', previousParameterId: 'old', snapshot: { fixedMonthly: '100', performanceBase: null } };
  const text = JSON.stringify(parameterChanges(release)); assert.match(text, /原值未提供/); assert.doesNotMatch(text, /首次配置/);
  const first = JSON.stringify(parameterChanges({ ...release, previousParameterId: null })); assert.match(first, /首次配置/);
});

test('business evidence describes fixed proration, manual pay, deductions and malformed times safely', () => {
  const { payrollEvidenceRows, payrollTime } = load('payroll-workflow-presentation.ts');
  const evidence = { calculated: { amount: '500.00', evidence: { entries: [{ input: { from: '2037-01-01', to: '2037-01-15', fixedMonthly: '1000', units: '10', monthUnits: '20' }, amount: '500.00' }] } }, manualPerformance: { amount: '80.00', evidenceRef: 'Fictional approved' }, adjustment: '0.00', openingBalanceId: 'opening' };
  const text = JSON.stringify(payrollEvidenceRows(evidence));
  for (const value of ['固定月薪', '1000', '10', '20', '500.00', '人工绩效', '80.00', 'Fictional approved']) assert.ok(text.includes(value), value);
  const tax = JSON.stringify(payrollEvidenceRows({ tax: { cumulative: { income: '10000', taxPaid: '100' }, taxableIncome: '5000', carryForwardCredit: '0' } }));
  assert.match(tax, /累计收入/); assert.match(tax, /累计已扣个税/); assert.match(tax, /累计应纳税所得额/);
  assert.equal(payrollTime(null), '时间未记录'); assert.equal(payrollTime('bad date'), '时间未记录');
  assert.match(payrollTime('2037-01-01T00:00:00Z'), /2037.*01.*01.*08:00/);
});

test('timeline uses real audit facts with Chinese actions, Beijing times, version and operator', () => {
  const { payrollTimeline } = load('payroll-workflow-presentation.ts');
  const rows = payrollTimeline([{ action: 'created', actorId: 'hr', createdAt: '2037-01-01T00:00:00Z' }, { action: 'returned', actorId: 'r', createdAt: '2037-01-02T00:00:00Z', version: 2, metadata: { note: 'Fictional return reason' } }, { action: 'future_unknown', metadata: {} }], id => id === 'hr' ? 'Fictional HR' : 'Fictional reviewer');
  assert.match(JSON.stringify(rows), /创建核算批次/); assert.match(JSON.stringify(rows), /退回经办/);
  assert.match(JSON.stringify(rows), /Fictional return reason/); assert.match(JSON.stringify(rows), /Fictional HR/);
  assert.match(JSON.stringify(rows), /V2/); assert.match(JSON.stringify(rows), /其他业务记录/);
  assert.deepEqual(payrollTimeline([]), []);
});

test('review component renders previous and new wages without expanding raw JSON, and honors unavailable reason', t => {
  const base = { kind: 'standard', previousParameterId: 'old', snapshot: { fixedMonthly: '100.00', performanceBase: null, performanceMode: 'additional' }, previousSnapshot: { fixedMonthly: '0.00' } };
  const text = rendered(t, 'PayrollParameterComparison.vue', { release: base });
  assert.match(text, /原值 → 本次提交/); assert.match(text, /0.00/); assert.match(text, /100.00/); assert.match(text, /已变更/);
  const unavailable = rendered(t, 'PayrollParameterComparison.vue', { release: { ...base, previousSnapshot: undefined, comparisonUnavailable: '冻结前版已变化，请核对' } });
  assert.match(unavailable, /冻结前版已变化/); assert.match(unavailable, /原值未提供/); assert.doesNotMatch(unavailable, /首次配置/);
  const { parameterChanges } = load('payroll-workflow-presentation.ts');
  assert.ok(parameterChanges({ ...base, previousSnapshot: undefined }).every(row => row.before === '原值未提供'));
});

test('calculation evidence renders fixed proration and manual pay outside advanced JSON', t => {
  const text = rendered(t, 'PayrollCalculationEvidence.vue', { evidence: { manualPerformance: { amount: '83.21', evidenceRef: 'Fictional approved input' }, calculated: { evidence: { entries: [{ input: { fixedMonthly: '2345', from: '2037-01-01', to: '2037-01-15', units: '8', monthUnits: '20' }, amount: '938.00' }] } } } });
  for (const value of ['固定月薪', '2345', '8 / 20', '938.00', '人工绩效', '83.21', 'Fictional approved input']) assert.ok(text.includes(value), value);
});

test('all owned workflow and presentation SFC templates compile', () => {
  for (const file of ['PayrollStandardsView.vue', 'PayrollDeductionProfilesView.vue', 'PayrollAttendanceView.vue', 'PayrollParameterReviewsView.vue', 'PayrollBatchDetail.vue', 'PayrollBatchesView.vue', 'PayrollNetResults.vue', 'PayrollParameterComparison.vue', 'PayrollCalculationEvidence.vue', 'PayrollBusinessRecords.vue']) {
    const filename = path.join(root, file), { descriptor } = parse(fs.readFileSync(filename, 'utf8'));
    const script = compileScript(descriptor, { id: file });
    const result = compileTemplate({ source: descriptor.template.content, filename, id: file, compilerOptions: { bindingMetadata: script.bindings } });
    assert.deepEqual(result.errors, [], file);
  }
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function scopedView(t, file, api = {}, extra = {}) {
  const scope = { subjects: vue.ref([]), subjectId: vue.ref('subject'), month: vue.ref('2037-01'), has: () => true,
    loading: vue.ref(false), error: vue.ref(''), refreshAccess: async () => {} };
  const effect = vue.effectScope(); t.after(() => effect.stop());
  const component = load(file, {
    vue: { ...vue, onMounted() {}, onUnmounted() {}, onBeforeUnmount() {}, onScopeDispose() {} },
    'vue-router': { useRoute: () => ({ params: { id: 'batch' }, query: {} }), useRouter: () => ({ push: async () => {} }), onBeforeRouteLeave() {}, onBeforeRouteUpdate() {} },
    'element-plus': { ElMessageBox: { confirm: async () => {} } }, '@element-plus/icons-vue': {},
    '@/utils/preview-mode': { isLocalPreview: false }, './usePayrollScope': { usePayrollScope: () => scope },
    '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'fictional-editor' } }) },
    '@/api/payroll-absence.api': { payrollAbsenceApi: {} }, '@/api/payroll-recovery.api': { payrollRecoveryApi: {} },
    '@/api/payroll.api': { payrollApi: { employees: async () => [], batches: async () => [], ...api }, payrollError: async e => e.message }, ...extra,
  }).default;
  return { scope, setup: props => effect.run(() => component.setup(props ?? {}, { expose() {}, emit() {} })) };
}
const profile = (subjectId = 'subject') => ({ id: 'profile', subjectId, employeeId: 'a', payDate: '2037-02-10', version: 2,
  status: 'draft', employee: { name: 'Fictional A', employeeNo: 'F001' }, settings: {} });

test('deduction scope invalidates rows immediately and rejects stale copy and submit after a failed switch', async t => {
  const pending = deferred(), writes = [];
  const { scope, setup } = scopedView(t, 'PayrollDeductionProfilesView.vue', {
    deductionProfiles: subject => subject === 'subject' ? Promise.resolve([profile()]) : pending.promise,
    submitParameter: async (...args) => { writes.push(args); return { id: 'release' }; },
  });
  const vm = setup(); await vm.load(); const old = vm.rows.value[0];
  scope.subjectId.value = 'other';
  assert.deepEqual(vm.rows.value, [], 'old-company rows must disappear before the next response');
  assert.deepEqual(vm.employees.value, []);
  await flush(); pending.reject(new Error('new-company offline')); await flush();
  assert.deepEqual(vm.rows.value, []); assert.match(scope.error.value, /offline/);
  vm.edit(old); assert.equal(vm.open.value, false);
  await vm.submit(old); assert.deepEqual(writes, []);
});

test('deduction late success and a stale drawer cannot act for another scope', async t => {
  const old = deferred(), latest = deferred(); let reads = 0; const writes = [];
  const { scope, setup } = scopedView(t, 'PayrollDeductionProfilesView.vue', {
    deductionProfiles: () => ++reads === 1 ? old.promise : latest.promise,
    createDeductionProfile: async value => writes.push(value),
  });
  const vm = setup(), first = vm.load();
  scope.month.value = '2037-02'; await flush(); latest.resolve([profile()]); await flush();
  old.resolve([profile('other')]); await first;
  assert.equal(vm.rows.value[0].subjectId, 'subject');
  vm.edit(); assert.equal(vm.open.value, true);
  scope.subjectId.value = 'other'; await vue.nextTick();
  await vm.save(); assert.deepEqual(writes, []); assert.equal(vm.open.value, false);
});

test('a late deduction failure cannot clear or disable a newer company response', async t => {
  const old = deferred(); let reads = 0;
  const {scope,setup} = scopedView(t,'PayrollDeductionProfilesView.vue',{deductionProfiles:()=>++reads===1?old.promise:Promise.resolve([profile('other')])});
  const vm=setup(),first=vm.load();scope.subjectId.value='other';await flush();
  old.reject(new Error('old company failure'));await first;
  assert.equal(scope.error.value,'');assert.equal(vm.ready.value,true);assert.equal(vm.rows.value[0].subjectId,'other');
});

test('batch label shows calculation version rather than the concurrency revision', () => {
  const { calculationVersionLabel } = load('payroll-state.ts');
  assert.equal(calculationVersionLabel({ version: 9, versions: [{ version: 2 }, { version: 1 }] }), 'V2');
  assert.equal(calculationVersionLabel({ version: 1, versions: [] }), '尚未核算');
});

test('deduction review compares changed field values, pay date and evidence without unchanged noise', () => {
  const { parameterChanges } = load('payroll-workflow-presentation.ts');
  const previous = { payDate: '2037-02-10', settings: { rounding: 'component_half_up', socialInsurance: { items: [{ code: 'pension', base: '3000', rate: '0.08' }], evidenceRef: 'old evidence' }, tax: { opening: { income: '0', evidenceRef: 'old ledger' } } } };
  const next = JSON.parse(JSON.stringify(previous)); next.payDate = '2037-03-10';
  next.settings.socialInsurance.items[0].base = '3500'; next.settings.socialInsurance.evidenceRef = 'new evidence';
  next.settings.tax.opening.evidenceRef = 'new ledger';
  const rows = parameterChanges({ kind: 'deduction', previousParameterId: 'old', previousSnapshot: previous, snapshot: next });
  for (const value of ['发薪日', '2037-02-10', '2037-03-10', '3000', '3500', 'new evidence', 'new ledger']) assert.ok(JSON.stringify(rows).includes(value), value);
  assert.ok(rows.every(row => row.changed)); assert.ok(rows.every(row => !row.label.includes('生效日期')));
  assert.equal(JSON.stringify(previous).includes('3500'), false);
});

test('standards separate published rows from my in-month drafts and keep every revision available', async t => {
  const { vm } = await standards(t, { standards: [
    { id: 'current', status: 'active', effectiveFrom: '2037-01-15', effectiveTo: null },
    { id: 'past', status: 'active', effectiveFrom: '2036-12-01', effectiveTo: '2036-12-31' },
    { id: 'draft', status: 'draft', createdById: 'operator', effectiveFrom: '2037-01-01' },
    { id: 'returned', status: 'returned', createdById: 'operator', effectiveFrom: '2037-01-01' },
    { id: 'other-owner', status: 'draft', createdById: 'other', effectiveFrom: '2037-01-01' },
    { id: 'later', status: 'draft', createdById: 'operator', effectiveFrom: '2037-03-01' },
    { id: 'waiting', status: 'pending', createdById: 'operator', effectiveFrom: '2037-01-01' },
  ].map(row => ({ ...row, subjectId: 'subject' })) });
  vm.open.value = false; await vm.load();
  assert.deepEqual(vm.rows.value.map(row => row.id), ['current']);
  vm.versionRange.value = 'mine'; assert.deepEqual(vm.rows.value.map(row => row.id), ['draft', 'returned']);
  vm.versionRange.value = 'waiting'; assert.deepEqual(vm.rows.value.map(row => row.id), ['waiting']);
  assert.equal(vm.waiting.value, 1);
  assert.equal(vm.canSubmitDraft(vm.standards.value.find(row => row.id === 'other-owner')), false);
  vm.versionRange.value = 'all'; assert.equal(vm.rows.value.length, 7);
});

test('deduction applicability uses an explicitly chosen actual pay date and same-date pending, never the attribution month', async t => {
  const { setup } = scopedView(t, 'PayrollDeductionProfilesView.vue', { deductionProfiles: async () => [profile(), { ...profile(), id: 'other-date', status: 'active', payDate: '2037-01-10' }, { ...profile(), id: 'other-date-pending', status: 'pending', payDate: '2037-01-10' }] });
  const vm = setup(); await vm.load();
  assert.equal(vm.visibleRows.value.length, 0, 'unknown date cannot attribute old drafts to this wage month');
  vm.actualPayDate.value = '2037-02-10'; vm.versionRange.value = 'applicable';
  assert.deepEqual(vm.visibleRows.value.map(row => row.id), ['profile']);
  vm.versionRange.value = 'all'; assert.equal(vm.visibleRows.value.length, 3);
});

test('batch-contained actors name review-only operators without fetching the people directory', async t => {
  const b = { id: 'batch', subjectId: 'subject', month: '2037-01', payMonth: '2037-02', purpose: 'validation', status: 'pending', version: 7,
    actors: [{ id: 'r', name: 'Fictional reviewer' }, { id: 'p', name: 'Fictional approver' }],
    versions: [{ version: 2, approvalPath: ['r', 'p'], approvalStep: 0, reviewerCount: 1, lines: [], issues: [] }] };
  const { setup } = scopedView(t, 'PayrollBatchDetail.vue', { batch: async () => b, employees: () => assert.fail('no employee directory'), operators: () => assert.fail('no operator directory') }, {
    '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'r', name: 'Fictional reviewer' } }) },
  });
  const vm = setup({ access: { enabled: true, subjects: [{ id: 'subject', capabilities: ['payroll_review'] }] } }); await flush();
  assert.equal(vm.operatorName('p'), 'Fictional approver'); assert.equal(vm.actionLabels.value.approve, '复核通过');
  vm.batch.value.versions[0].approvalStep = 1; assert.equal(vm.actionLabels.value.approve, '审批通过');
});

test('direct-approval submissions and calculated status require explicit frozen source intent', async t => {
  const b = { id: 'batch', subjectId: 'subject', month: '2037-01', purpose: 'validation', status: 'calculated', version: 1,
    versions: [{ version: 1, approvalPath: ['p'], approvalStep: 0, reviewerCount: 0, lines: [], issues: [],
      sources: { months: [{ month: '2037-01', sources: { approvalMode: 'approval_only' } }] } }] };
  const { setup } = scopedView(t, 'PayrollBatchDetail.vue', { batch: async () => b }, {
    '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'editor' } }) },
  });
  const vm = setup({ access: { enabled: true, subjects: [{ id: 'subject', capabilities: ['payroll_edit'] }] } }); await flush();
  const { batchStatus } = load('payroll-state.ts');
  assert.equal(vm.actionLabels.value.submit, '提交审批'); assert.equal(batchStatus(vm.batch.value), '待提交审批');
  vm.batch.value.versions[0].sources.months.push({ month: '2036-12', sources: {} });
  assert.notEqual(vm.actionLabels.value.submit, '提交审批'); assert.equal(batchStatus(vm.batch.value), '待提交');
  vm.batch.value.versions[0].reviewerCount = 1; vm.batch.value.versions[0].approvalPath = ['r', 'p'];
  assert.equal(vm.actionLabels.value.submit, '提交复核'); assert.equal(batchStatus(vm.batch.value), '待提交复核');
});

test('rule comparison explains explicit direct approval without calling its empty review path missing', () => {
  const { parameterChanges } = load('payroll-workflow-presentation.ts');
  const rows = parameterChanges({ kind: 'rule', previousParameterId: 'old',
    previousSnapshot: { config: { reviewers: ['r'], approvers: ['p'] } },
    snapshot: { config: { approvalMode: 'approval_only', reviewers: [], approvers: ['p'] } },
  }, id => ({ r: 'Fictional reviewer', p: 'Fictional approver' }[id]));
  assert.ok(rows.some(row => row.label === '工资审批方式' && row.before === '先复核后审批' && row.after === '直接审批'));
  assert.ok(rows.some(row => row.label === '工资复核路径（按顺序）' && row.after === '无需复核'));
});

test('missing config and timeline resolve employees only from authorized evidence, never raw IDs', async t => {
  const b = { id: 'batch', subjectId: 'subject', month: '2037-01', purpose: 'validation', status: 'blocked', versions: [{ version: 1,
    issues: ['private-person：工资标准或规则缺失/生效区间冲突'], lines: [{ id: 'line', employeeId: 'private-person', attributionMonth: '2037-01', itemCode: 'fixed', evidence: { employeeName: 'Fictional A', employeeNo: 'F001' } }], approvalPath: [] }] };
  const { setup } = scopedView(t, 'PayrollBatchDetail.vue', { batch: async () => b }, { '@/stores/auth.store': { useAuthStore: () => ({ user: {} }) } });
  const vm = setup({ access: { enabled: true, subjects: [{ id: 'subject', capabilities: ['payroll_review'] }] } }); await flush();
  assert.match(vm.sourceIssues.value[0].message, /Fictional A.*F001/); assert.doesNotMatch(vm.sourceIssues.value[0].message, /private-person/);
  assert.deepEqual(vm.sourceEntry('payroll-rules','private-person'),{path:'/payroll/standards',query:{subjectId:'subject',month:'2037-01',tab:'rules',employeeId:'private-person'}});
  const { payrollTimeline } = load('payroll-workflow-presentation.ts');
  const events = [{ action: 'settled', metadata: { lineId: 'line', reference: 'REF-1' } }, { action: 'net_paid', metadata: { employeeId: 'private-person', reference: 'REF-2', payDate: '2037-02-10' } }, { action: 'settled', metadata: { lineId: 'missing' } }];
  const before = JSON.stringify(events), rows = payrollTimeline(events, undefined, { lines: b.versions[0].lines });
  assert.match(rows[0].target, /Fictional A.*F001.*2037-01.*固定工资/);
  assert.match(rows[1].target, /Fictional A.*2037-02-10/); assert.match(rows[1].note, /REF-2/);
  assert.match(rows[2].target, /历史.*未记录|待核/); assert.equal(JSON.stringify(events), before);
});

test('historical event target uses its own calculation evidence, never the selected current version', () => {
  const {payrollTimeline}=load('payroll-workflow-presentation.ts');
  const versions=[{version:2,lines:[{id:'new',employeeId:'a',attributionMonth:'2037-01',itemCode:'fixed',evidence:{employeeName:'Current name'}}]},
    {version:1,lines:[{id:'old',employeeId:'a',attributionMonth:'2036-12',itemCode:'fixed',evidence:{employeeName:'Historic name'}}]}];
  const rows=payrollTimeline([{action:'net_paid',version:1,metadata:{employeeId:'a',reference:'Historical voucher'}},{action:'net_paid',version:99,metadata:{employeeId:'a'}}],undefined,{versions});
  assert.match(rows[0].target,/Historic name/);assert.doesNotMatch(rows[0].target,/Current name/);
  assert.match(rows[1].target,/历史.*未记录|待核/);
});

test('attendance date/person/issues filters paginate full data and sealing never uses just the visible page', async t => {
  const days = Array.from({ length: 47 }, (_, i) => ({ employeeId: i < 46 ? 'a' : 'b', workDate: `2037-01-${String(i % 31 + 1).padStart(2, '0')}`, issues: i % 2 ? ['MISSING_PUNCH'] : [], records: [] }));
  const calls = [], snapshot = { id: 'attendance', version: 3, month: '2037-01', status: 'review', payload: { days, issues: [{ code: 'MISSING_PUNCH' }] } };
  const { setup } = scopedView(t, 'PayrollAttendanceView.vue', { sealAttendance: async (...args) => calls.push(args), attendance: async () => [] });
  const vm = setup(); vm.snapshots.value = [snapshot];
  assert.equal(vm.days.value.length, 47); assert.equal(vm.pagedDays.value.length, 20);
  vm.page.value = 2; assert.equal(vm.pagedDays.value.length, 20);
  vm.dateFilter.value = '2037-01-02'; await vue.nextTick(); assert.equal(vm.page.value, 1); assert.equal(vm.days.value.length, 2);
  vm.tab.value = 'issues'; vm.employeeFilter.value = 'b'; await vue.nextTick(); assert.equal(vm.days.value.length, 0);
  await vm.seal(); assert.deepEqual(calls, [['attendance', 3]]);
});

test('payroll local mobile primary-action overrides retain the shared 44px touch minimum', () => {
  for(const file of ['PayrollBatchDetail.vue','PayrollMonthlyView.vue']){
    const {descriptor}=parse(fs.readFileSync(path.join(root,file),'utf8'));
    assert.match(descriptor.styles.map(style=>style.content).join('\n'),/@media\s*\(max-width:\s*768px\)[\s\S]*?min-height:\s*44px/,file);
  }
});
