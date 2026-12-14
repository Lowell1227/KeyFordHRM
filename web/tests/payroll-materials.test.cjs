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
  const writes = [], navigations = [], confirmations = [];
  const route = vue.reactive({ query: { subjectId: 'subject', month: '2037-01', ...options.query } });
  const scope = { subjects: vue.ref([{ id: 'subject', name: 'Fictional company', capabilities: ['payroll_edit'] }]), subjectId: vue.ref('subject'), month: vue.ref('2037-01'),
    has: () => true, error: vue.ref(''), loading: vue.ref(false), refreshAccess: async () => {} };
  const api = {
    standards: async () => options.standards ?? [], rules: async () => options.rules ?? [], employees: async () => [{ id: 'a', name: 'Fictional A', employeeNo: 'F001' }],
    operators: async () => [{ id: 'p', name: 'Fictional final approver', capabilities: ['payroll_approve'] }], cycles: async () => [],
    employeeScopeCandidates: async () => [{ id: 'a', name: 'Fictional A', employeeNo: 'F001' }],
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
  return { vm, writes, navigations, confirmations, scope, route };
}

test('restore returns nested fields to editor opening values and never changes saved records', async t => {
  const saved = rule({ status: 'draft' }), original = clone(saved);
  const { vm, writes, confirmations } = await view(t, { rules: [saved] });
  vm.redoDraft('rule', saved); await flush();
  vm.rule.value.config.approvers = ['changed']; vm.rule.value.config.workCalendars['2037-01'].days[0].units = '0';
  vm.fields.approvers = 'Fictional validation'; vm.formError.value = 'Fictional error';
  await vm.restoreForm(); await flush();
  assert.deepEqual(vm.rule.value.config, saved.config); assert.equal(vm.formError.value, ''); assert.deepEqual(vm.fields, {});
  assert.equal(writes.length, 0); assert.equal(confirmations.length, 1); assert.deepEqual(saved, original);
  assert.equal(vm.redoSource.value.id, saved.id);
});

test('redo passes optimistic replacement only for own editable drafts and failed saves keep the editor and original intact', async t => {
  const saved = rule({ status: 'returned' }), original = clone(saved);
  const { vm, writes } = await view(t, { rules: [saved], rejectSave: true });
  vm.redoDraft('rule', { ...saved, createdById: 'other' }); assert.equal(vm.open.value, false);
  vm.redoDraft('rule', { ...saved, status: 'pending' }); assert.equal(vm.open.value, false);
  vm.redoDraft('rule', saved); await flush(); await vm.loadScopePeople(); await vm.save();
  assert.equal(writes.length, 1, JSON.stringify({ fields: vm.fields, error: vm.formError.value }));
  assert.deepEqual(writes[0].redo, { replacesDraftId: saved.id, expectedVersion: saved.version });
  assert.equal(vm.open.value, true); assert.match(vm.formError.value, /conflict/); assert.equal(vm.redoSource.value.id, saved.id);
  assert.deepEqual(saved, original);
  vm.edit('rule', saved); await flush(); await vm.loadScopePeople(); await vm.save();
  assert.equal(writes[1].redo, null, 'ordinary copying must never archive the copied source');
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
