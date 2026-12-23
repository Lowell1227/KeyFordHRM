const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../src/views/compensation/payroll');
const flush = () => new Promise(resolve => setImmediate(resolve));
function load(file, overrides = {}) {
  const filename = path.join(root, file);
  let source = fs.readFileSync(filename, 'utf8');
  if (file.endsWith('.vue')) source = compileScript(parse(source).descriptor, { id: file }).content;
  const m = new Module(filename, module); m.paths = module.paths;
  m.require = id => {
    if (Object.hasOwn(overrides, id)) return overrides[id];
    if (id.endsWith('.vue')) return {};
    if (id.startsWith('./')) return load(`${id.slice(2)}.ts`, overrides);
    return require(id);
  };
  m._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
  return m.exports;
}
const clone = value => JSON.parse(JSON.stringify(value));
const rule = (overrides = {}) => ({ id: 'rule', subjectId: 'subject', createdById: 'operator', status: 'active', version: 1,
  effectiveFrom: '2037-01-01', config: { fixedSalaryBasis: 'monthly_workdays', employeeScope: { employeeIds: ['a'], evidenceRef: 'Fictional scope' },
    workCalendars: { '2037-01': { sourceVersion: 'fixture', evidenceRef: 'Fictional calendar', days: [{ workDate: '2037-01-05', units: '1' }] } },
    monthlyUnits: {}, paidHourly: {}, overtime: {}, rounding: null, normalHourly: null,
    approvalMode: 'approval_only', reviewers: [], approvers: ['p'], cutoverMonth: null, performance: {} }, ...overrides });

test('company rule evidence distinguishes first setup, missing month and published facts without asserting all materials ready', () => {
  const { ruleMonthEvidence } = load('payroll-materials-state.ts');
  assert.equal(ruleMonthEvidence([], '2037-01').action, 'create');
  const old = rule({ effectiveTo: '2036-12-31', effectiveFrom: '2036-01-01' });
  assert.match(ruleMonthEvidence([old], '2037-01').title, /暂无适用/);
  const published = ruleMonthEvidence([rule()], '2037-01');
  assert.match(published.title, /已发布/); assert.equal(published.ready, false);
  assert.equal(published.records.length, 1); assert.equal(published.action, 'standards');
  const nextMonth = ruleMonthEvidence([rule()], '2037-02');
  assert.match(nextMonth.title, /应出勤日历待补充/); assert.equal(nextMonth.action, 'supplement');
  assert.equal(nextMonth.source.id, 'rule'); assert.equal(nextMonth.ready, false);
});

test('overlapping published versions remain visible without silently selecting the highest version', () => {
  const { ruleMonthEvidence } = load('payroll-materials-state.ts');
  const state = ruleMonthEvidence([rule(), rule({ id: 'rule-2', version: 2 })], '2037-01');
  assert.equal(state.records.length, 2); assert.equal(state.source, undefined);
  assert.equal(state.ready, false); assert.match(state.detail, /生效期间/);
  assert.match(ruleMonthEvidence([rule({ status: 'pending' })], '2037-01').title, /待主管审核/);
});

test('record adoption and rule source use the server projection, never revision ordering or published status alone', () => {
  const { materialRecordUsage, ruleMonthEvidence } = load('payroll-materials-state.ts');
  const selected = rule(), old = rule({ id: 'old', version: 99 });
  const usage = { subjectId: 'subject', month: '2037-01', records: [{ id: selected.id, kind: 'rule', status: 'used' }, { id: old.id, kind: 'rule', status: 'unused' }],
    timelines: [{ kind: 'rule', segments: [{ from: '2037-01-01', to: '2037-01-31', status: 'selected', parameterIds: [selected.id] }] }] };
  assert.equal(materialRecordUsage(usage, selected).label, '本月适用');
  assert.equal(materialRecordUsage(usage, old).label, '本月不适用');
  assert.equal(ruleMonthEvidence([old, selected], '2037-01', usage).source.id, selected.id);
  assert.equal(materialRecordUsage(undefined, selected).label, '待核实');
  assert.match(materialRecordUsage({ ...usage, records: [{ id: selected.id, kind: 'rule', status: 'conflict' }] }, selected).label, /冲突/);
  assert.match(ruleMonthEvidence([selected], '2037-01', { ...usage, timelines: [{ kind: 'rule', segments: [{ status: 'conflict', parameterIds: [selected.id] }] }] }).title, /冲突/);
});

test('calendar always aligns Monday through Sunday, including leap months, without choosing work dates', () => {
  const { workCalendarCells } = load('payroll-work-calendar-form.ts');
  const november = workCalendarCells('2026-11');
  assert.deepEqual(november.slice(0, 7), [null, null, null, null, null, null, '2026-11-01']);
  assert.equal(november.length % 7, 0);
  const leap = workCalendarCells('2028-02').filter(Boolean);
  assert.equal(leap.length, 29); assert.equal(leap[28], '2028-02-29');
  assert.deepEqual(workCalendarCells('2026-13'), []);
});

test('new rule date coverage handles cross-month policies and permits intentional changes within the month', () => {
  const { ruleDraftDateCoverage, previousPayrollMonth } = load('payroll-rule-draft.ts');
  assert.equal(previousPayrollMonth('2026-01'), '2025-12');
  assert.equal(ruleDraftDateCoverage('2028-02').last, '2028-02-29');
  assert.equal(ruleDraftDateCoverage('2026-09', '2026-08-20').partial, false);
  assert.equal(ruleDraftDateCoverage('2026-09', '2026-09-15', '2026-11-01').partial, true);
  assert.equal(ruleDraftDateCoverage('2026-09', '2026-09-01', '2026-09-28').partial, true);
  assert.equal(ruleDraftDateCoverage('2026-09', '2026-12-01', '2026-12-28').error.field, 'effectiveFrom');
  assert.equal(ruleDraftDateCoverage('2026-09', '2026-08-01', '2026-08-31').error.field, 'effectiveTo');
});

const verifiedUsage = (selected, m = '2037-01') => ({
  subjectId: selected.subjectId, month: m, records: [{ id: selected.id, version: selected.version, kind: 'rule', status: 'used' }],
  timelines: [{ kind: 'rule', segments: [{ from: m + '-01', to: m + '-31', status: 'selected', parameterIds: [selected.id] }] }],
});

test('prefill uses only a company’s single verified full-month applicable rule', () => {
  const { verifiedMonthlyRule, shouldReadPreviousRule } = load('payroll-rule-draft.ts');
  const selected = rule(), usage = verifiedUsage(selected);
  assert.equal(verifiedMonthlyRule([selected], usage, 'subject', '2037-01').id, selected.id);
  assert.equal(verifiedMonthlyRule([selected], usage, 'foreign', '2037-01'), undefined);
  assert.equal(verifiedMonthlyRule([rule({ version: 2 })], usage, 'subject', '2037-01'), undefined);
  assert.equal(verifiedMonthlyRule([rule({ status: 'draft' })], usage, 'subject', '2037-01'), undefined);
  for (const status of ['missing', 'conflict', 'unverified', 'invalid']) {
    const other = clone(usage); other.timelines[0].segments[0].status = status;
    assert.equal(verifiedMonthlyRule([selected], other, 'subject', '2037-01'), undefined);
    assert.equal(shouldReadPreviousRule(other, 'subject', '2037-01'), status === 'missing');
  }
  const split = clone(usage); split.timelines[0].segments[0].from = '2037-01-02';
  assert.equal(verifiedMonthlyRule([selected], split, 'subject', '2037-01'), undefined);
});

test('prefill keeps stable rules, trusts only this month’s full calendar and never carries over personal inputs', () => {
  const { prefillRuleDraft } = load('payroll-rule-draft.ts');
  const { workCalendarCells } = load('payroll-work-calendar-form.ts');
  const source = rule(), blank = { subjectId: 'subject', effectiveFrom: '2037-02-01',
    config: { ...source.config, employeeScope: undefined, approvers: [], performance: {}, workCalendars: {}, monthlyUnits: {} } };
  const calendar = { sourceVersion: 'approved first month', evidenceRef: 'verified evidence',
    days: workCalendarCells('2037-01').filter(Boolean).map((workDate, index) => ({ workDate, units: index ? '1' : '0' })) };
  source.config.workCalendars = { '2037-01': calendar };
  source.config.overtime = { weekday: '1.5' };
  source.config.employeeScope = { employeeIds: [], excludedEmployeeIds: [], affiliationCompanyIds: ['affiliate'], evidenceRef: 'Approved company map' };
  source.config.performance = { '2037-01': { sourceKind: 'manual', manualAmounts: { a: '999' } } };
  const operators = [{ id: 'p', name: 'Authorized', capabilities: ['payroll_approve'] }];
  const supplied = prefillRuleDraft(blank, source, '2037-01', '2037-02', operators, 'operator');
  assert.equal(supplied.rule.effectiveFrom, '2037-02-01');
  assert.equal(supplied.rule.effectiveTo, undefined);
  assert.equal(supplied.rule.config.employeeScope, undefined);
  assert.deepEqual(supplied.rule.config.approvers, ['p']);
  assert.equal(supplied.rule.config.overtime.weekday, '1.5');
  assert.deepEqual(supplied.rule.config.performance, {});
  assert.deepEqual(supplied.rule.config.workCalendars, {});
  source.config.employeeScope.excludedEmployeeIds = ['a'];
  assert.equal(prefillRuleDraft(blank, source, '2037-01', '2037-02', operators, 'operator').rule.config.employeeScope, undefined);
  assert.equal(prefillRuleDraft(blank, source, '2037-01', '2037-02', operators, 'p').path, false);
  assert.equal(prefillRuleDraft(blank, source, '2037-01', '2037-02', [], 'operator').path, false);
  const same = prefillRuleDraft(blank, source, '2037-01', '2037-01', operators, 'operator');
  assert.equal(same.rule.config.employeeScope, undefined);
  assert.deepEqual(same.rule.config.workCalendars, { '2037-01': calendar });
  same.rule.config.workCalendars['2037-01'].days[0].units = '1';
  assert.equal(calendar.days[0].units, '0');
  calendar.days.pop();
  assert.equal(prefillRuleDraft(blank, source, '2037-01', '2037-01', operators, 'operator').calendar, false);
});

test('withdraw entry needs exactly one pending own application matching company, kind, id and revision', () => {
  const { ownPendingMaterialRelease } = load('payroll-materials-state.ts');
  const row = rule({ status: 'pending' });
  const release = { id: 'application', subjectId: 'subject', ruleId: 'rule', kind: 'rule', parameterVersion: 1, status: 'pending', submittedById: 'operator' };
  assert.equal(ownPendingMaterialRelease([release], row, 'operator')?.id, 'application');
  for (const overrides of [{ subjectId: 'other' }, { submittedById: 'other' }, { ruleId: 'other' }, { kind: 'standard' }, { parameterVersion: 2 }, { status: 'approved' }]) {
    assert.equal(ownPendingMaterialRelease([{ ...release, ...overrides }], row, 'operator'), undefined);
  }
  assert.equal(ownPendingMaterialRelease([release, { ...release, id: 'duplicate' }], row, 'operator'), undefined);
  assert.equal(ownPendingMaterialRelease([release], { ...row, status: 'active' }, 'operator'), undefined);
});

async function view(t, options = {}) {
  const writes = [], navigations = [], confirmations = [], rosterReads = [], legacyReads = [];
  const route = vue.reactive({ query: { subjectId: 'subject', month: '2037-01', ...options.query } });
  const scope = { subjects: vue.ref([{ id: 'subject', name: 'Fictional company', capabilities: ['payroll_edit'] }]), subjectId: vue.ref('subject'), month: vue.ref('2037-01'),
    has: () => true, error: vue.ref(''), loading: vue.ref(false), refreshAccess: async () => {} };
  const api = {
    standards: async () => options.standards ?? [], rules: async () => options.rules ?? [], employees: async (subject, month) => {
      rosterReads.push([subject, month]);
      return options.employees?.(subject, month) ?? [{ id: 'a', name: 'Fictional A', employeeNo: 'F001' }];
    },
    operators: async () => options.operators ?? [{ id: 'p', name: 'Fictional final approver', capabilities: ['payroll_approve'] }], cycles: async () => [],
    employeeScopeCandidates: async (...args) => { legacyReads.push(args); return []; },
    materialUsage: async () => options.usage ?? { subjectId: 'subject', month: '2037-01', records: [], timelines: [] },
    parameterReleases: async () => options.releases ?? [],
    createRule: async (value, redo) => { writes.push({ value: clone(value), redo: clone(redo ?? null) }); if (options.rejectSave) throw new Error('Fictional conflict'); return rule({ ...value, id: 'new-rule', status: 'draft', version: 2 }); },
    createStandard: async (value, redo) => { writes.push({ value: clone(value), redo: clone(redo ?? null) }); return { ...value, id: 'new-standard', createdById: 'operator', version: 2, status: 'draft' }; },
  };
  const component = load('PayrollStandardsView.vue', {
    vue: { ...vue, onMounted() {}, onScopeDispose() {} },
    'vue-router': { useRoute: () => route, useRouter: () => ({ push: async value => navigations.push(value), replace: async value => { route.query = value.query; } }), onBeforeRouteLeave() {} },
    'element-plus': { ElMessageBox: { confirm: async (...args) => confirmations.push(args) } }, '@element-plus/icons-vue': {},
    './usePayrollScope': { usePayrollScope: () => scope }, '@/utils/preview-mode': { isLocalPreview: false },
    '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'operator' } }) },
    '@/api/payroll-monthly.api': { payrollMonthlyApi: { monthly: async () => options.summary } },
    '@/api/payroll.api': { payrollApi: api, payrollError: async cause => cause.message },
  }).default;
  const effect = vue.effectScope(); t.after(() => effect.stop());
  const vm = effect.run(() => component.setup({}, { expose() {} }));
  await vm.load(); await flush();
  return { vm, writes, navigations, confirmations, scope, route, rosterReads, legacyReads };
}

test('restore returns nested fields to editor opening values and never changes saved records', async t => {
  const saved = rule({ status: 'draft' }), original = clone(saved);
  const { vm, writes, confirmations } = await view(t, { rules: [saved] });
  vm.redoDraft('rule', saved); await flush();
  vm.rule.value.config.approvers = ['changed']; vm.rule.value.config.workCalendars['2037-01'].days[0].units = '0';
  vm.fields.approvers = 'Fictional validation'; vm.formError.value = 'Fictional error';
  await vm.restoreForm(); await flush();
  const { employeeScope, ...editableConfig } = saved.config;
  assert.ok(employeeScope, 'the old snapshot still holds its original nominations');
  assert.deepEqual(vm.rule.value.config, editableConfig); assert.equal(vm.formError.value, ''); assert.deepEqual(vm.fields, {});
  assert.equal(writes.length, 0); assert.equal(confirmations.length, 1); assert.deepEqual(saved, original);
  assert.equal(vm.redoSource.value.id, saved.id);
});

test('new material drawer carries in its company and month and refuses to save a wholly different month', async t => {
  const approved = rule();
  const { vm, writes } = await view(t, { rules: [approved], usage: verifiedUsage(approved) });
  vm.edit('rule'); await flush();
  assert.equal(vm.rule.value.subjectId, 'subject'); assert.equal(vm.rule.value.effectiveFrom, '2037-01-01');
  assert.equal(vm.prefill.value.version, approved.version);
  assert.deepEqual(vm.rule.value.config.approvers, ['p']);
  vm.rule.value.effectiveFrom = '2037-02-01'; await flush();
  await vm.save();
  assert.match(vm.fields.effectiveFrom, /晚于 2037-01 月末/);
  assert.equal(vm.open.value, true);
  assert.equal(writes.length, 0);
});

test('a first rule uses the company archive and saves without a legacy employee selection', async t => {
  const { vm, writes, rosterReads, legacyReads } = await view(t);
  vm.edit('rule'); await flush();
  assert.deepEqual(rosterReads, [['subject', '2037-01']]);
  assert.deepEqual(vm.employees.value.map(person => person.id), ['a']);
  assert.deepEqual(vm.rule.value.config.approvers, ['p']);
  assert.equal(vm.rule.value.effectiveTo, undefined);
  assert.equal(vm.formDirty.value, false);
  assert.equal(vm.rule.value.config.employeeScope, undefined);
  vm.rule.value.config.workCalendars = clone(rule().config.workCalendars);
  await vm.save();
  assert.equal(writes.length, 1, JSON.stringify(vm.fields));
  assert.equal(writes[0].value.subjectId, 'subject');
  assert.equal(Object.hasOwn(writes[0].value.config, 'employeeScope'), false);
  assert.deepEqual(legacyReads, []);
});

test('an old individual scope is never inherited and a sole self approver gives no default', async t => {
  const self = { id: 'operator', capabilities: ['payroll_approve'] };
  const old = rule({ effectiveFrom: '2036-09-01', effectiveTo: '2036-09-30' }), original = clone(old);
  const { vm, writes, legacyReads } = await view(t, { rules: [old], operators: [self] });
  vm.edit('rule'); await flush();
  assert.equal(vm.rule.value.config.employeeScope, undefined);
  assert.deepEqual(vm.rule.value.config.approvers, []);
  await vm.save();
  assert.match(vm.fields.approvers, /审批人/);
  assert.equal(writes.length, 0);
  assert.deepEqual(old, original);
  assert.deepEqual(legacyReads, []);
});

test('archive lookup failure preserves manual input and retry saves the draft using this month only', async t => {
  let reads = 0;
  const { vm, writes, rosterReads, legacyReads } = await view(t, { employees: async () => {
    if (++reads === 2) throw new Error('Fictional roster unavailable');
    return [{ id: 'a', name: 'Fictional A', employeeNo: 'F001' }];
  } });
  vm.edit('rule'); vm.rule.value.config.workCalendars = clone(rule().config.workCalendars);
  vm.addMapping(); await flush();
  const mapping = vm.mappings.value[0];
  mapping.manualAmounts = { a: '111.20' }; mapping.evidenceRef = 'Fictional confirmation';
  assert.match(vm.manualPeopleState(mapping.month).error, /unavailable/);
  await vm.save();
  assert.equal(writes.length, 0); assert.equal(vm.open.value, true);
  assert.match(vm.fields['performance.0.people'], /重新读取/);
  await vm.loadManualPeople(mapping.month, true); await flush();
  assert.equal(vm.manualPeopleState(mapping.month).error, '');
  assert.deepEqual(mapping.manualAmounts, { a: '111.20' });
  assert.equal(mapping.evidenceRef, 'Fictional confirmation');
  await vm.save();
  assert.equal(writes.length, 1, JSON.stringify(vm.fields));
  assert.equal(vm.open.value, false);
  assert.deepEqual(writes[0].value.config.performance['2037-01'].manualAmounts, { a: '111.20' });
  assert.equal(Object.hasOwn(writes[0].value.config, 'employeeScope'), false);
  assert.deepEqual(rosterReads.slice(0, 3), Array(3).fill(['subject', '2037-01']));
  assert.deepEqual(legacyReads, []);
});

test('redo passes optimistic replacement only for own editable drafts and failed saves keep the editor and original intact', async t => {
  const saved = rule({ status: 'returned' }), original = clone(saved);
  const { vm, writes } = await view(t, { rules: [saved], rejectSave: true });
  vm.redoDraft('rule', { ...saved, createdById: 'other' }); assert.equal(vm.open.value, false);
  vm.redoDraft('rule', { ...saved, status: 'pending' }); assert.equal(vm.open.value, false);
  vm.redoDraft('rule', saved); await flush(); await vm.save();
  assert.equal(writes.length, 1, JSON.stringify({ fields: vm.fields, error: vm.formError.value }));
  assert.equal(Object.hasOwn(writes[0].value.config, 'employeeScope'), false);
  assert.deepEqual(writes[0].redo, { replacesDraftId: saved.id, expectedVersion: saved.version });
  assert.equal(vm.open.value, true); assert.match(vm.formError.value, /conflict/); assert.equal(vm.redoSource.value.id, saved.id);
  assert.deepEqual(saved, original);
  vm.edit('rule', saved); await flush(); await vm.save();
  assert.equal(writes[1].redo, null, 'ordinary copying must never archive the copied source');
});

test('a saved rule with missing review prerequisites opens the corresponding panel without approving or saving', async t => {
  const seed = rule({ status: 'draft' });
  const incomplete = { ...seed, config: { ...seed.config, rounding: null, cutoverMonth: null } };
  const { vm, writes } = await view(t, { rules: [incomplete] });
  assert.equal(vm.ruleReviewSection(incomplete), 'calendar');
  assert.equal(vm.ruleReviewSection({ ...incomplete, config: { ...incomplete.config, rounding: 'item_half_up' } }), 'approval');
  vm.completeRuleDraft({ ...incomplete, createdById: 'other' });
  assert.equal(vm.open.value, false);
  vm.completeRuleDraft(incomplete);
  await flush();
  assert.equal(vm.open.value, true);
  assert.equal(vm.activeRuleSection.value, 'calendar');
  assert.equal(vm.redoSource.value.id, incomplete.id);
  assert.equal(writes.length, 0);
});

test('a precise own draft deep link opens redo, while another author or tab cannot open it', async t => {
  const saved = rule({ status: 'draft' });
  const own = await view(t, { rules: [saved], query: { draftId: saved.id, tab: 'rules' } });
  assert.equal(own.vm.open.value, true); assert.equal(own.vm.redoSource.value.id, saved.id);
  const wrong = await view(t, { rules: [saved], query: { draftId: saved.id, tab: 'standards' } });
  assert.equal(wrong.vm.open.value, false); assert.match(wrong.vm.draftLinkError.value, /不可重做/);
  const foreign = await view(t, { rules: [{ ...saved, createdById: 'other' }], query: { draftId: saved.id, tab: 'rules' } });
  assert.equal(foreign.vm.open.value, false);
});

test('own pending record opens its exact existing request while retaining company and month', async t => {
  const pending = rule({ status: 'pending' });
  const release = { id: 'application', subjectId: 'subject', ruleId: 'rule', kind: 'rule', parameterVersion: 1, status: 'pending', submittedById: 'operator' };
  const { vm, navigations } = await view(t, { rules: [pending], releases: [release] });
  await vm.openOwnApplication(pending);
  assert.deepEqual(navigations, [{ path: '/payroll/parameter-reviews', query: { subjectId: 'subject', month: '2037-01', releaseId: 'application' } }]);
  await vm.openOwnApplication({ ...pending, version: 2 }); assert.equal(navigations.length, 1);
});

test('the page prioritizes first setup, existing rule, own returned draft, and pending changes separately', async t => {
  const current = rule();
  const first = await view(t, { query: { tab: 'rules' } });
  assert.equal(first.vm.taskPresentation.value.action, 'create');
  const existing = await view(t, { query: { tab: 'rules' }, rules: [current], usage: verifiedUsage(current) });
  assert.equal(existing.vm.taskPresentation.value.action, 'standards');
  assert.equal(existing.vm.showCreateInRecords.value, false);
  assert.match(existing.vm.taskPresentation.value.detail, /沿用/);
  const returned = rule({ id: 'returned', status: 'returned' });
  const changes = await view(t, { query: { tab: 'rules' }, rules: [current, returned], usage: verifiedUsage(current) });
  assert.equal(changes.vm.taskPresentation.value.action, 'mine');
  assert.match(changes.vm.taskPresentation.value.title, /退回/);
  const pending = rule({ status: 'pending', id: 'pending' });
  const review = await view(t, { query: { tab: 'rules' }, rules: [current, pending], usage: verifiedUsage(current) });
  assert.equal(review.vm.taskPresentation.value.action, 'waiting');
  assert.match(review.vm.taskPresentation.value.detail, /已发布/);
});

test('a saved draft prompt cannot follow the user to a different material tab', async t => {
  const saved = rule({ status: 'draft' });
  const { vm } = await view(t, { query: { tab: 'rules' }, rules: [saved] });
  vm.savedDraft.value = { kind: 'rule', row: saved };
  assert.equal(vm.taskPresentation.value.action, 'saved');
  vm.tab.value = 'standards';
  assert.notEqual(vm.taskPresentation.value.action, 'saved');
  vm.tab.value = 'rules';
  assert.equal(vm.taskPresentation.value.action, 'saved');
});

test('verified uncovered days remain actionable after inspection without treating conflicts as gaps', async t => {
  const current = rule({ effectiveTo: '2037-01-15' });
  const usage = verifiedUsage(current);
  usage.timelines[0].segments = [
    { from: '2037-01-01', to: '2037-01-15', status: 'selected', parameterIds: [current.id] },
    { from: '2037-01-16', to: '2037-01-31', status: 'missing', parameterIds: [] },
  ];
  const { vm, writes } = await view(t, { query: { tab: 'rules' }, rules: [current], usage });
  assert.equal(vm.taskPresentation.value.action, 'inspect');
  assert.equal(vm.canChangeRule.value, true);
  vm.changeRule();
  assert.equal(vm.rule.value.effectiveFrom, '2037-01-16');
  assert.equal(vm.rule.value.effectiveTo, '2037-01-31');
  assert.equal(vm.activeRuleSection.value, 'validity');
  assert.equal(vm.formDirty.value, false);
  assert.equal(writes.length, 0);
  vm.usage.value.timelines[0].segments[1].status = 'conflict';
  assert.equal(vm.canChangeRule.value, false);
});

test('a refreshed submitted or replaced draft cannot keep a stale save receipt actionable', async t => {
  const saved = rule({ status: 'draft' });
  const { vm } = await view(t, { query: { tab: 'rules' }, rules: [saved] });
  vm.savedDraft.value = { kind: 'rule', row: saved };
  assert.equal(vm.taskPresentation.value.action, 'saved');
  vm.rules.value = [{ ...saved, status: 'pending' }];
  assert.equal(vm.taskPresentation.value.action, 'waiting');
  assert.doesNotMatch(vm.taskPresentation.value.detail, /仍按适用的已发布资料/);
  vm.rules.value = [{ ...saved, version: 2 }];
  assert.equal(vm.taskPresentation.value.action, 'mine');
  vm.rules.value = [{ ...saved, createdById: 'other' }];
  assert.notEqual(vm.taskPresentation.value.action, 'saved');
  vm.rules.value = [{ ...saved, effectiveFrom: '2037-02-01' }];
  assert.notEqual(vm.taskPresentation.value.action, 'saved');
  vm.tab.value = 'standards';
  const standard = { ...saved, employeeId: 'a', fixedMonthly: '1', performanceBase: null, performanceMode: 'none', evidence: 'fictional' };
  delete standard.config;
  vm.standards.value = [standard]; vm.savedDraft.value = { kind: 'standard', row: standard };
  assert.equal(vm.taskPresentation.value.action, 'saved');
  assert.match(vm.taskPresentation.value.detail, /Fictional A/);
  vm.employeeFilter.value = 'b';
  assert.notEqual(vm.taskPresentation.value.action, 'saved');
});
