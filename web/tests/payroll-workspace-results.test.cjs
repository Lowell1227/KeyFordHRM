const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const folder = path.resolve(__dirname, '../src/views/compensation/payroll');
const flush = async () => { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
const deferred = () => { let resolve; let reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };
const ID_A = '11111111-1111-4111-8111-111111111111', ID_B = '22222222-2222-4222-8222-222222222222';
function load(name, deps = {}, cache = new Map()) {
  const filename = path.resolve(folder, name);
  assert.ok(fs.existsSync(filename), `workspace results feature must provide ${name}`);
  if (cache.has(filename)) return cache.get(filename).exports;
  const m = new Module(filename, module); m.paths = Module._nodeModulePaths(path.dirname(filename)); cache.set(filename, m);
  const original = m.require.bind(m);
  m.require = id => {
    if (deps[id]) return deps[id];
    if (id === '@/router/payroll-return-context') return load('../../../router/payroll-return-context.ts', deps, cache);
    if (id.endsWith('.vue')) return {};
    if (id.startsWith('.') && fs.existsSync(path.resolve(path.dirname(filename), id + '.ts'))) return load(path.resolve(path.dirname(filename), id + '.ts'), deps, cache);
    return original(id);
  };
  const source = fs.readFileSync(filename, 'utf8');
  const script = name.endsWith('.vue') ? compileScript(parse(source).descriptor, { id: filename }).content : source;
  m._compile(ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
  return m.exports;
}
const company = (id = ID_A, capabilities = ['payroll_edit']) => ({ id, name: `虚构公司${id}`, capabilities });
function batch(more = {}, rowMore = {}) {
  const person = { employeeId: 'person', employeeName: '虚构员工甲', employeeNo: 'FICTIONAL-01', result: {
    status: 'ready', issues: [], gross: '100.00', socialInsurance: '0.00', housingFund: '0.00', incomeTax: '1.00', net: '99.00', evidence: { input: { fictional: true } },
  }, ...rowMore };
  return { id: 'batch', subjectId: ID_A, month: '2026-10', payMonth: '2026-11', purpose: 'validation', status: 'calculated', version: 9,
    versions: [{ id: 'version', version: 2, status: 'calculated', gross: '100', sourceHash: 'fictional', sources: {}, issues: [],
      approvalPath: [], reviewerCount: 1, approvalStep: 0, submittedById: 'fictional-editor', decisions: [], exports: [], payDate: '2026-11-10',
      netPayments: [], netSnapshot: { schema: 1, payDate: '2026-11-10', sourceHash: 'fictional', rows: [person], totals: null },
      lines: [{ id: 'line', employeeId: 'person', attributionMonth: '2026-10', itemCode: 'fixed', status: 'ready', entitlement: '150.00', paidBefore: '50.00', amount: '100.00', evidence: { employeeName: '虚构员工甲', employeeNo: 'FICTIONAL-01' } }],
    }], ...more };
}
function fixture(t, type = 'table', options = {}) {
  const subjects = options.subjects ?? [company(), company(ID_B)];
  const auth = vue.reactive({ token: 'fictional-token', payrollAccessSequence: 0, user: { id: 'fictional-editor', payrollAccess: { enabled: true, subjects: structuredClone(subjects) } } });
  const route = vue.reactive({ path: '/payroll/monthly', params: { batchId: 'batch', employeeId: 'person' }, query: { month: '2026-10', ...options.query } });
  const calls = [], events = [], navigations = [];
  const api = {
    batches: async (id, month) => { calls.push(['batches', id, month]); return options.list ? options.list(id, month) : [batch({ id: `${id}-batch`, subjectId: id })]; },
    batch: async id => { calls.push(['batch', id]); return options.read ? options.read(id) : batch(); },
  };
  const component = load(type === 'table' ? 'PayrollWorkspaceResults.vue' : 'PayrollWorkspaceEmployeeDetail.vue', {
    '@/stores/auth.store': { useAuthStore: () => auth }, '@/api/payroll.api': { payrollApi: api, payrollError: async error => error.message },
    'vue-router': { useRoute: () => route, useRouter: () => ({ resolve: value => ({ href: value }), replace: value => { navigations.push(value); route.query = value.query; } }) },
    '@/components/common/MobileResultCard.vue': {}, '@/components/common/ListPagination.vue': {},
  }).default;
  const setup = component.setup; let state;
  component.setup = (props, ctx) => { state = setup(props, ctx); return state; }; component.render = () => null;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const props = vue.reactive({ subjects, month: '2026-10', refreshKey: 0, suspended: false, mode: 'all' });
  const app = renderer.createApp({ setup: () => () => vue.h(component, { ...(type === 'table' ? props : {}), onOpen: value => events.push(['open', value]), onContext: value => events.push(['context', value]) }) });
  app.mount({}); t.after(() => app.unmount());
  return { calls, events, navigations, auth, props, route, get state() { return state; } };
}

test('a successful response still needs the monthly batch, version and employee count', async t => {
  const f = fixture(t, 'table', { subjects: [company()], list: () => [batch()] });
  const proof = { batchId: 'batch', versionId: 'version', people: 1, status: 'calculated' };
  for (const mismatch of [{ batchId:'absent' }, { versionId:'replaced' }, { people:2 }, {status:'approved'}]) {
    f.props.resultScopes = { [ID_A]: { ...proof, ...mismatch } };
    await flush();
    assert.equal(f.state.detailStates.value[ID_A], 'error');
    assert.equal(f.state.rows.value.length, 0);
  }
  f.props.resultScopes = { [ID_A]: proof };
  await flush();
  assert.equal(f.state.detailStates.value[ID_A], 'ready');
  assert.equal(f.state.rows.value.length, 1);
});

test('issue shortcuts use the monthly batch, deduplicate people and expire with authorization', async t => {
  const f = fixture(t, 'table', { subjects: [company()], list: () => [
    batch({ id: 'other' }, { result: { status: 'needs_review', issues: [] } }),
    batch({ id: 'active' }, { result: { status: 'needs_review', issues: [] } }),
  ] });
  f.props.activeBatches = { [ID_A]: 'active' };
  await flush();
  assert.deepEqual(f.state.issueCounts.value, { [ID_A]: 1 });
  f.state.focusIssues(ID_A);
  assert.deepEqual(f.events, [['open', { batchId: 'active', employeeId: 'person' }]]);
  f.auth.payrollAccessSequence++;
  assert.deepEqual(f.state.issueCounts.value, {});
  f.state.focusIssues(ID_A);
  assert.equal(f.events.length, 1);
});

test('wage results exclude attendance and materials-only roles without inferring job permissions', () => {
  const { canReadWorkspaceResults } = load('payroll-workspace-results.ts');
  assert.equal(canReadWorkspaceResults(company(ID_A, ['attendance_seal', 'payroll_parameter_review'])), false);
  assert.equal(canReadWorkspaceResults(company(ID_A, ['payroll_review'])), true);
  assert.equal(canReadWorkspaceResults(company(ID_A, ['payroll_settle'])), true);
});

test('projection preserves explicit zero and unknown money and uses calculation version instead of mutation revision', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  const b = batch({}, { result: { status: 'needs_configuration', issues: ['扣缴资料待补'], gross: '0.00', socialInsurance: null, housingFund: '0.00', incomeTax: null, net: null } });
  const [row] = workspaceResultRows(company(), [b]);
  assert.equal(row.calculationVersion, 2);
  assert.equal(row.amounts.gross, '0.00'); assert.equal(row.amounts.socialInsurance, null); assert.equal(row.amounts.net, null);
  assert.equal(row.hasIssues, true); assert.match(row.calculationLabel, /资料待补/);
});

test('an incomplete amount cannot be called calculated even when an upstream row says ready', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  const b = batch(); b.versions[0].netSnapshot.rows[0].result.net = null;
  const [row] = workspaceResultRows(company(), [b]);
  assert.equal(row.hasIssues, true); assert.match(row.calculationLabel, /金额待核对/);
});

test('historical wages are not projected for approval-only or final-only readers', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  assert.deepEqual(workspaceResultRows(company(ID_A, ['payroll_review']), [batch({ purpose: 'reconciliation' })]), []);
  assert.deepEqual(workspaceResultRows(company(ID_A, ['payroll_settle']), [batch({ purpose: 'reconciliation' })]), []);
});

test('same person in reconciliation, original and correction batches remains separate without automatic totals', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  const rows = workspaceResultRows(company(), [batch(), batch({ id: 'historical', purpose: 'reconciliation' }), batch({ id: 'correction', correctionOfId: 'batch', additionalMonths: ['2026-09'] })]);
  assert.equal(rows.length, 3); assert.equal(new Set(rows.map(row => row.key)).size, 3);
  assert.equal(rows[1].amountBasis, '历史全额'); assert.equal(rows[2].correction, true);
  assert.deepEqual(rows[2].attributionMonths, ['2026-09', '2026-10']);
  assert.equal('totals' in rows[0], false);
});

test('gross-only historical rows use entitlement while normal batches use unsettled amount and missing stays unknown', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  const ordinary = batch(); ordinary.versions[0].netSnapshot = null;
  const historical = structuredClone(ordinary); historical.id = 'historical'; historical.purpose = 'reconciliation';
  const missing = structuredClone(ordinary); missing.id = 'missing'; missing.versions[0].lines[0].amount = null;
  const rows = workspaceResultRows(company(), [ordinary, historical, missing]);
  assert.equal(rows[0].paymentLabel, '实发记录待核实');
  assert.equal(rows[0].amounts.gross, '100.00'); assert.equal(rows[1].amounts.gross, '150.00');
  assert.equal(rows[2].amounts.gross, null); assert.equal(rows[0].amounts.net, null);
});

test('payment facts and exact-version cancellation have separate labels; absence is only unregistered', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  const paid = batch({ id: 'paid', status: 'approved' }); paid.versions[0].netPayments = [{ employeeId: 'person', reference: 'fictional' }];
  const cancelled = batch({ id: 'cancelled', events: [{ action: 'remainder_cancelled', version: 2, metadata: { versionId: 'version', employeeId: 'person' } }] });
  const stale = batch({ id: 'stale-event', events: [{ action: 'remainder_cancelled', version: 1, metadata: { versionId: 'old', employeeId: 'person' } }] });
  const rows = workspaceResultRows(company(), [paid, cancelled, stale, batch({ id: 'historical', purpose: 'reconciliation' })]);
  assert.equal(rows[0].paymentLabel, '本批已登记实发'); assert.equal(rows[1].paymentLabel, '未付安排已撤销');
  assert.equal(rows[0].amountBasis, '本批核算');
  assert.equal(rows[2].paymentLabel, '本批未查到个人实发登记'); assert.match(rows[3].paymentLabel, /历史对账/);
});

test('stale sources take precedence and selected-person issues never include another employee message', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  const b = batch({ needsUpdate: true }); b.versions[0].issues = ['other-person：仅另一个人的问题'];
  const [row] = workspaceResultRows(company(), [b]);
  assert.match(row.calculationLabel, /来源.*变化/); assert.equal(row.hasIssues, true);
  assert.equal(JSON.stringify(row.issues).includes('另一个人'), false);
});

test('an employee-ID-prefixed issue only marks its own person as exceptional', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  const b = batch();
  const other = structuredClone(b.versions[0].netSnapshot.rows[0]); other.employeeId = 'other-person'; other.employeeName = '虚构员工乙';
  b.versions[0].netSnapshot.rows.push(other);
  b.versions[0].lines.push({ ...structuredClone(b.versions[0].lines[0]), id: 'other-line', employeeId: 'other-person' });
  b.versions[0].issues = ['other-person：工资标准待核对'];
  const rows = workspaceResultRows(company(), [b]);
  assert.equal(rows.find(row => row.employeeId === 'person').hasIssues, false);
  assert.deepEqual(rows.find(row => row.employeeId === 'person').issues, []);
  assert.equal(rows.find(row => row.employeeId === 'other-person').hasIssues, true);
  assert.deepEqual(rows.find(row => row.employeeId === 'other-person').issues, ['工资标准待核对']);
});

test('unprefixed batch issues remain batch handling hints rather than invented personal anomalies', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  const b = batch(); b.versions[0].issues = ['本批考勤来源尚未全部核对'];
  const [row] = workspaceResultRows(company(), [b]);
  assert.equal(row.hasIssues, false); assert.equal(row.calculationLabel, '已核算');
  assert.deepEqual(row.issues, []); assert.deepEqual(row.batchIssues, ['本批考勤来源尚未全部核对']);
  assert.match(row.batchLabel, /本批.*待核/);
});

test('same-name people use stable net-row issues and do not receive each other’s named issue', () => {
  const { workspaceResultRows } = load('payroll-workspace-results.ts');
  const b = batch(); b.versions[0].netSnapshot.rows[0].employeeName = '同名虚构人员';
  const other = structuredClone(b.versions[0].netSnapshot.rows[0]); other.employeeId = 'other-person';
  other.result.status = 'needs_configuration'; other.result.issues = ['乙扣缴资料待补'];
  b.versions[0].netSnapshot.rows.push(other); b.versions[0].issues = ['同名虚构人员：乙扣缴资料待补'];
  const rows = workspaceResultRows(company(), [b]);
  const first = rows.find(row => row.employeeId === 'person'), second = rows.find(row => row.employeeId === 'other-person');
  assert.equal(first.hasIssues, false); assert.deepEqual(first.issues, []);
  assert.equal(second.hasIssues, true); assert.deepEqual(second.issues, ['乙扣缴资料待补']);
  assert.ok(first.batchIssues.some(issue => /同名/.test(issue)));
  assert.equal(first.batchIssues.some(issue => issue.includes('乙扣缴')), false);
});

test('existing handling target follows capability instead of sending edit-only users to final results', () => {
  const { workspaceBatchTarget } = load('payroll-workspace-results.ts');
  assert.equal(workspaceBatchTarget(batch(), ['payroll_edit']).path, '/payroll/batches/batch');
  assert.equal(workspaceBatchTarget(batch(), ['payroll_review']).path, '/payroll/approvals/batch');
  assert.equal(workspaceBatchTarget(batch(), ['payroll_settle']).path, '/payroll/results/batch');
  assert.equal(workspaceBatchTarget(batch(), ['attendance_edit']), null);
});

test('personal deductions entry uses stable employee ownership and the calculation pay date', () => {
  const { workspaceDeductionTarget, workspaceResultRows } = load('payroll-workspace-results.ts');
  const b = batch(); b.versions[0].netSnapshot.rows[0].result.status = 'needs_configuration';
  b.versions[0].netSnapshot.rows[0].result.issues = ['扣缴资料缺失或无效，请核对[housingFund.items]'];
  const [row] = workspaceResultRows(company(), [b]);
  assert.deepEqual(workspaceDeductionTarget(row, company()), { path: '/payroll/deductions', query: {
    subjectId: ID_A, month: '2026-10', employeeId: 'person', payDate: '2026-11-10',
  } });
  for (const capability of ['payroll_view', 'payroll_review', 'payroll_approve', 'payroll_export', 'payroll_settle']) {
    assert.equal(workspaceDeductionTarget(row, company(ID_A, [capability])), null, capability);
  }
  assert.equal(workspaceDeductionTarget(row, company(ID_B)), null);
  assert.equal(workspaceDeductionTarget({ ...row, netRow: { ...row.netRow, employeeId: 'another-person' } }, company()), null);
  for (const payDate of [null, '', '2026-02-30', '2026-2-01', '2026-11-10T00:00:00Z']) {
    assert.equal(workspaceDeductionTarget({ ...row, payDate }, company()), null, String(payDate));
  }
});

test('personal deductions entry accepts only explicit configuration reasons produced by payroll sources', () => {
  const { workspaceDeductionTarget, workspaceResultRows } = load('payroll-workspace-results.ts');
  for (const issue of [
    '缺少发薪日对应的已审核扣缴资料',
    '缺少该发薪日已通过主管审核的扣缴资料',
    '已审核资料缺少累计基准或不适用于该发薪日，请补充审核',
    '已审核扣缴资料不完整或不适用于该发薪日，请重新维护',
    '请先补齐并审核台账起始日及既往扣除资料[ledger]',
    '扣缴资料缺失或格式无效，请先补齐[ledger]',
    '扣缴资料缺失或无效，请核对[housingFund.items]',
    '扣缴资料缺失或无效，请核对[socialInsurance.items[0].rate]',
    '扣缴资料缺失或无效，请核对[tax.opening.confirmed]',
    '扣缴资料缺失或无效，请核对[tax.brackets[0].rate]',
  ]) {
    const b = batch(); const result = b.versions[0].netSnapshot.rows[0].result;
    result.status = 'needs_configuration'; result.issues = [issue];
    assert.equal(workspaceDeductionTarget(workspaceResultRows(company(), [b])[0], company()).path, '/payroll/deductions', issue);
  }
});

test('actual payroll source, payment, refund, negative-net and unknown issues stay in original handling', () => {
  const { workspaceDeductionTarget, workspaceResultRows } = load('payroll-workspace-results.ts');
  for (const issue of [
    '扣缴资料与主管审核快照不一致',
    '实际扣缴记录的主体或批准来源不一致',
    '实际扣缴记录与批准金额不一致',
    '本月扣除目标低于已扣金额，请另行复核更正[tax.current.standardDeduction]',
    '本月缴费目标低于已扣金额，退款须另行复核[housingFund]',
    '实发金额为负，请复核扣缴或另行处理更正[net]',
    '扣缴资料缺失或无效，请核对[gross]',
    '扣缴资料缺失或无效，请核对[tax.opening.subjectId]',
    '扣缴资料缺失或无效，请核对[tax.unknownField]',
    '扣缴资料缺失或无效，请核对[facts[0].incomeTax]',
    '未识别的个人异常',
  ]) {
    const b = batch(); const result = b.versions[0].netSnapshot.rows[0].result;
    result.status = 'needs_configuration'; result.issues = [issue];
    assert.equal(workspaceDeductionTarget(workspaceResultRows(company(), [b])[0], company()), null, issue);
    result.issues.push('缺少发薪日对应的已审核扣缴资料');
    assert.equal(workspaceDeductionTarget(workspaceResultRows(company(), [b])[0], company()), null, `mixed: ${issue}`);
  }
  const b = batch(); b.versions[0].netSnapshot.rows[0].result.issues = ['缺少发薪日对应的已审核扣缴资料'];
  assert.equal(workspaceDeductionTarget(workspaceResultRows(company(), [b])[0], company()), null, 'a ready result is not a configuration failure');
  b.versions[0].netSnapshot.rows[0].result.status = 'needs_review';
  assert.equal(workspaceDeductionTarget(workspaceResultRows(company(), [b])[0], company()), null, 'a review result must retain its review path');
});

test('a tax-ready person with only line or batch issues gets no personal deductions entry', () => {
  const { workspaceDeductionTarget, workspaceResultRows } = load('payroll-workspace-results.ts');
  const b = batch(); b.versions[0].issues = ['本批扣缴来源待核对', 'person：个人工资标准待补'];
  const [row] = workspaceResultRows(company(), [b]);
  assert.equal(row.hasIssues, true); assert.ok(row.batchIssues.length);
  assert.equal(workspaceDeductionTarget(row, company()), null);
  const grossOnly = batch(); grossOnly.versions[0].netSnapshot = null;
  assert.equal(workspaceDeductionTarget(workspaceResultRows(company(), [grossOnly])[0], company()), null);
});

test('request pool limits independent calls to four', async () => {
  const { runWorkspacePool } = load('payroll-workspace-results.ts');
  let active = 0, maximum = 0;
  await runWorkspacePool(Array.from({ length: 13 }, (_, i) => i), async () => { maximum = Math.max(maximum, ++active); await new Promise(resolve => setImmediate(resolve)); active--; });
  assert.equal(maximum, 4); assert.equal(active, 0);
});

test('table never requests wages for attendance or materials-only companies', async t => {
  const f = fixture(t, 'table', { subjects: [company(ID_A, ['attendance_seal']), company(ID_B, ['payroll_parameter_review'])] });
  await flush(); assert.deepEqual(f.calls, []); assert.equal(f.state.rows.value.length, 0);
});

test('one company failure is explicit and leaves other companies available', async t => {
  const f = fixture(t, 'table', { list: async id => { if (id === ID_B) throw new Error('该公司读取失败'); return [batch()]; } });
  await flush(); assert.equal(f.state.rows.value.length, 1);
  assert.equal(f.state.companies.value.find(row => row.subject.id === ID_B).state, 'error');
  assert.match(f.state.companies.value.find(row => row.subject.id === ID_B).error, /读取失败/);
});

test('changing month clears visible money and ignores late previous-month reads', async t => {
  const old = deferred(); const f = fixture(t, 'table', { list: async (id, month) => month === '2026-10' ? old.promise : [batch({ id: `${id}-new`, subjectId: id, month })] });
  await flush(); f.props.month = '2026-11'; await flush();
  old.resolve([batch()]); await flush();
  assert.ok(f.state.rows.value.every(row => row.batchMonth === '2026-11'));
});

test('suspension and revoked access clear old amounts and do not reinstate stale requests', async t => {
  const old = deferred(); const f = fixture(t, 'table', { list: async () => old.promise });
  await flush(); f.props.suspended = true; await flush(); assert.deepEqual(f.state.rows.value, []);
  old.resolve([batch()]); await flush(); assert.deepEqual(f.state.rows.value, []);
  f.auth.user.payrollAccess = { enabled: false, subjects: [] }; f.props.suspended = false; await flush();
  assert.deepEqual(f.state.rows.value, []); assert.equal(f.calls.length, 2);
});

test('table preserves search and pagination across non-scope refresh and clears them for another wage month', async t => {
  const f = fixture(t, 'table'); await flush(); f.state.search.value = '虚构'; f.state.page.value = 2;
  f.props.refreshKey++; await flush(); assert.equal(f.state.search.value, '虚构');
  f.props.month = '2026-11'; await flush(); assert.equal(f.state.search.value, ''); assert.equal(f.state.page.value, 1);
});

test('history navigation restores a valid search and page together while preserving workspace query fields', async t => {
  const b = batch();
  b.versions[0].netSnapshot.rows = Array.from({ length: 45 }, (_, index) => ({ ...structuredClone(b.versions[0].netSnapshot.rows[0]), employeeId: `person-${index}` }));
  b.versions[0].lines = [];
  const f = fixture(t, 'table', { subjects: [company()], list: async () => [b] }); await flush();
  f.route.query = { month: '2026-10', stage: 'calculate', payrollKeyword: '虚构', payrollPage: '2' }; await flush();
  assert.equal(f.state.search.value, '虚构'); assert.equal(f.state.page.value, 2);
  assert.equal(f.state.visibleRows.value.length, 20);
  assert.equal(f.route.query.month, '2026-10'); assert.equal(f.route.query.stage, 'calculate');
});

test('detail displays only selected person and their source evidence', async t => {
  const b = batch(); const other = structuredClone(b.versions[0].netSnapshot.rows[0]); other.employeeId = 'other'; other.employeeName = '其他虚构人员'; b.versions[0].netSnapshot.rows.push(other);
  const f = fixture(t, 'detail', { read: async () => b }); await flush();
  assert.equal(f.state.person.value.employeeId, 'person'); assert.equal(f.state.person.value.employeeName, '虚构员工甲');
  assert.ok(f.state.person.value.lines.every(line => line.employeeId === 'person'));
  assert.equal(f.events.length, 0); assert.equal(f.state.handlingTarget.value.path, '/payroll/batches/batch');
});

test('detail opens personal deduction data for the selected company, employee and calculation pay date', async t => {
  const b = batch(); b.versions[0].netSnapshot.rows[0].result.status = 'needs_configuration';
  b.versions[0].netSnapshot.rows[0].result.issues = ['缺少发薪日对应的已审核扣缴资料'];
  const f = fixture(t, 'detail', { read: async () => b }); await flush();
  assert.equal(f.state.deductionTarget.value.path, '/payroll/deductions');
  const oldWindow = globalThis.window;
  globalThis.window = { open: (...args) => f.navigations.push(args) };
  t.after(() => { if (oldWindow) globalThis.window = oldWindow; else delete globalThis.window; });
  f.state.openDeductions();
  assert.deepEqual(f.navigations, [[{ path: '/payroll/deductions', query: { subjectId: ID_A, month: '2026-10', employeeId: 'person', payDate: '2026-11-10',
    originSubjects: f.props.subjects.map(row => row.id).join(','), originMonth: '2026-10', originStage: 'calculate' } }, '_blank', 'noopener,noreferrer']]);
  f.auth.user.payrollAccess = { enabled: true, subjects: [company(ID_A, ['payroll_review'])] };
  assert.equal(f.state.deductionTarget.value, null); f.state.openDeductions();
  assert.equal(f.navigations.length, 1);
  await flush(); assert.equal(f.state.deductionTarget.value, null);
});

test('authorization refresh and a late person response cannot retain a personal deductions link', async t => {
  const old = deferred(); const b = batch(); b.versions[0].netSnapshot.rows[0].result.status = 'needs_configuration';
  b.versions[0].netSnapshot.rows[0].result.issues = ['请先补齐并审核台账起始日及既往扣除资料[ledger]'];
  const f = fixture(t, 'detail', { read: async () => old.promise }); await flush();
  f.auth.payrollAccessSequence++;
  assert.equal(f.state.deductionTarget.value, null);
  old.resolve(b); await flush();
  assert.equal(f.state.person.value, undefined); assert.equal(f.state.deductionTarget.value, null);
  f.state.openDeductions(); assert.equal(f.navigations.length, 0);
});

test('explicit month mismatch fails closed without emitting parent context or retaining money', async t => {
  const f = fixture(t, 'detail', { read: async () => batch({ month: '2026-09' }) }); await flush();
  assert.equal(f.state.person.value, undefined); assert.match(f.state.error.value, /月份.*不一致/); assert.deepEqual(f.events, []);
});

test('direct URL missing month emits context only after authorized batch validation', async t => {
  const f = fixture(t, 'detail'); delete f.route.query.month; await flush();
  assert.ok(f.events.some(([name, value]) => name === 'context' && value.subjectId === ID_A && value.month === '2026-10'));
});

test('late detail response cannot replace a different person or retain wages after 403', async t => {
  const old = deferred(); let count = 0;
  const f = fixture(t, 'detail', { read: async () => ++count === 1 ? old.promise : Promise.reject(new Error('没有该工资查看权限')) });
  await flush(); f.route.params.employeeId = 'other'; await flush(); old.resolve(batch()); await flush();
  assert.equal(f.state.person.value, undefined); assert.match(f.state.error.value, /权限/);
});

test('detail refuses wage requests for summary-only roles and clears loaded wages when grants are revoked', async t => {
  const denied = fixture(t, 'detail', { subjects: [company(ID_A, ['attendance_edit'])] }); await flush(); assert.deepEqual(denied.calls, []);
  const allowed = fixture(t, 'detail'); await flush(); assert.ok(allowed.state.person.value);
  allowed.auth.user.payrollAccess = { enabled: false, subjects: [] }; await flush(); assert.equal(allowed.state.person.value, undefined);
});

test('an explicit authorized company must match the batch company and may not repair parent scope through context', async t => {
  const f = fixture(t, 'detail', { query: { subjectId: ID_B } }); await flush();
  assert.equal(f.state.person.value, undefined); assert.equal(f.state.batch.value, undefined);
  assert.match(f.state.error.value, /公司.*不一致/); assert.deepEqual(f.events, []);
});

test('multi-company detail accepts only an explicitly selected authorized company and blocks empty or ambiguous ranges before reading', async t => {
  const selected = fixture(t, 'detail', { query: { subjectIds: `${ID_A},${ID_B}` } }); await flush();
  assert.ok(selected.state.person.value);
  for (const query of [{ subjectIds: '' }, { subjectIds: `${ID_A},${ID_A}` }, { subjectIds: [ID_A] },
    { subjectIds: `${ID_A},99999999-9999-4999-8999-999999999999` }, { subjectIds: ID_A, subjectId: ID_A }]) {
    const f = fixture(t, 'detail', { query }); await flush();
    assert.deepEqual(f.calls, []); assert.equal(f.state.person.value, undefined); assert.match(f.state.error.value, /公司/);
  }
  const mismatch = fixture(t, 'detail', { query: { subjectIds: ID_B } }); await flush();
  assert.equal(mismatch.state.person.value, undefined); assert.match(mismatch.state.error.value, /公司.*不一致/);
});

test('a selected company with attendance-only access does not prevent reading a different selected company with wage access', async t => {
  const f = fixture(t, 'detail', { query: { subjectIds: `${ID_A},${ID_B}` }, subjects: [company(ID_A), company(ID_B, ['attendance_edit'])] });
  await flush(); assert.ok(f.state.person.value); assert.equal(f.state.person.value.subjectId, ID_A);
  const denied = fixture(t, 'detail', { query: { subjectIds: ID_B }, subjects: [company(ID_A), company(ID_B, ['attendance_edit'])] });
  await flush(); assert.deepEqual(denied.calls, []); assert.equal(denied.state.person.value, undefined);
});

test('changing a multi-company range or revoking a selected company immediately discards person money and stale requests', async t => {
  const f = fixture(t, 'detail', { query: { subjectIds: `${ID_A},${ID_B}` } }); await flush(); assert.ok(f.state.person.value);
  f.route.query.subjectIds = ID_B; assert.equal(f.state.person.value, undefined); await flush();
  assert.match(f.state.error.value, /公司.*不一致/);
  f.route.query.subjectIds = `${ID_A},${ID_B}`; await flush(); assert.ok(f.state.person.value);
  f.auth.user.payrollAccess.subjects = [company(ID_A)];
  assert.equal(f.state.person.value, undefined); await flush(); assert.match(f.state.error.value, /公司/);
  const old = deferred(), late = fixture(t, 'detail', { query: { subjectIds: `${ID_A},${ID_B}` }, read: async () => old.promise });
  await flush(); late.route.query.subjectIds = ''; await flush(); old.resolve(batch()); await flush();
  assert.equal(late.state.person.value, undefined); assert.deepEqual(late.events, []);
});

test('ambiguous or unauthorized company query values are rejected before reading wage amounts', async t => {
  for (const subjectId of [null, [ID_A], [ID_A, ID_B], '', 'unauthorized-company']) {
    const f = fixture(t, 'detail', { query: { subjectId } }); await flush();
    assert.deepEqual(f.calls, []); assert.equal(f.state.person.value, undefined);
    assert.match(f.state.error.value, /公司|授权/);
  }
});

test('changing the company query clears a loaded person synchronously before the next response', async t => {
  const f = fixture(t, 'detail', { query: { subjectId: ID_A } }); await flush(); assert.ok(f.state.person.value);
  f.route.query.subjectId = ID_B;
  assert.equal(f.state.person.value, undefined); assert.equal(f.state.batch.value, undefined);
  await flush(); assert.match(f.state.error.value, /公司.*不一致/);
});

test('a late company-A response cannot return money after the URL changes to company B', async t => {
  const old = deferred(); const f = fixture(t, 'detail', { query: { subjectId: ID_A }, read: async () => old.promise });
  await flush(); f.route.query.subjectId = ID_B; await flush(); old.resolve(batch()); await flush();
  assert.equal(f.state.person.value, undefined); assert.equal(f.state.batch.value, undefined);
  assert.match(f.state.error.value, /公司.*不一致/); assert.deepEqual(f.events, []);
});

test('ambiguous or invalid month query values are rejected before reading wage amounts', async t => {
  for (const month of [null, ['2026-10'], '', '2026-13']) {
    const f = fixture(t, 'detail', { query: { month } }); await flush();
    assert.deepEqual(f.calls, []); assert.equal(f.state.person.value, undefined); assert.match(f.state.error.value, /月份无效/);
  }
});

for (const partialFailure of [false, true]) test(partialFailure
  ? 'partial success keeps user-selected page two through detail navigation and remount with a real router'
  : 'page two survives detail navigation, close and remount through an asynchronous real router authorization guard', { timeout: 4000 }, async t => {
  const { createRouter, createMemoryHistory, RouterView, isNavigationFailure } = require('vue-router');
  const subjects = partialFailure ? [company(), company(ID_B)] : [company()];
  const auth = vue.reactive({ token: 'fictional', payrollAccessSequence: 0, user: { id: 'fictional-editor', payrollAccess: { enabled: true, subjects: structuredClone(subjects) } } });
  const props = vue.reactive({ subjects, month: '2026-10', refreshKey: 0, suspended: false, mode: 'all' });
  const b = batch(); b.versions[0].netSnapshot.rows = Array.from({ length: 45 }, (_, index) => ({ ...structuredClone(b.versions[0].netSnapshot.rows[0]), employeeId: `person-${index}` })); b.versions[0].lines = [];
  const component = load('PayrollWorkspaceResults.vue', {
    '@/stores/auth.store': { useAuthStore: () => auth }, '@/api/payroll.api': { payrollApi: { batches: async id => {
      if (partialFailure && id === ID_B) throw new Error('虚构公司b读取失败');
      return [b];
    } }, payrollError: async error => error.message },
    '@/components/common/MobileResultCard.vue': {}, '@/components/common/ListPagination.vue': {},
  }).default;
  const setup = component.setup; let state, app;
  component.setup = (input, context) => { state = setup(input, context); return state; }; component.render = () => null;
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/payroll/monthly', component: { setup: () => () => vue.h('div', [vue.h(component, { ...props }), vue.h(RouterView)]) }, children: [{ path: 'batches/:batchId/people/:employeeId', component: { render: () => null } }] }] });
  let navigationCount = 0;
  const stopLoop = router.beforeEach(() => ++navigationCount <= 6); t.after(stopLoop);
  await router.push(`/payroll/monthly?month=2026-10&stage=calculate${partialFailure ? '' : '&payrollPage=2'}`);
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const mount = () => { app = renderer.createApp({ render: () => vue.h(RouterView) }); app.use(router); app.mount({}); };
  mount(); t.after(() => app?.unmount()); await flush();
  if (partialFailure) {
    assert.equal(state.companies.value.find(row => row.subject.id === ID_B).state, 'error');
    assert.equal(state.rows.value.length, 45);
    state.search.value = '虚构'; state.page.value = 2; state.persistFilters(); await flush();
    assert.equal(router.currentRoute.value.query.payrollPage, '2');
    assert.equal(router.currentRoute.value.query.payrollKeyword, '虚构');
  }
  assert.equal(state.page.value, 2); assert.equal(state.visibleRows.value[0].employeeId, 'person-20');
  const removeGuard = router.beforeEach(async () => {
    auth.payrollAccessSequence++; props.suspended = true; props.subjects = [];
    await flush();
    auth.user.payrollAccess = { enabled: true, subjects: structuredClone(subjects) }; props.subjects = subjects; props.suspended = false;
    await flush();
  }); t.after(removeGuard);
  const failure = await router.push({ path: '/payroll/monthly/batches/batch/people/person-20', query: { ...router.currentRoute.value.query } });
  await flush(); assert.equal(isNavigationFailure(failure), false); assert.equal(router.currentRoute.value.params.employeeId, 'person-20');
  assert.equal(state.page.value, 2); assert.equal(router.currentRoute.value.query.payrollPage, '2');
  if (partialFailure) {
    const detailUrl = router.currentRoute.value.fullPath;
    app.unmount(); await router.replace(detailUrl); mount(); await flush();
    assert.equal(router.currentRoute.value.params.employeeId, 'person-20');
    assert.equal(state.page.value, 2); assert.equal(state.visibleRows.value[0].employeeId, 'person-20');
  }
  const backDone = new Promise(resolve => { const stop = router.afterEach(() => { stop(); resolve(); }); }); router.back(); await backDone; await flush();
  assert.equal(router.currentRoute.value.path, '/payroll/monthly'); assert.equal(state.page.value, 2);
  const refreshUrl = router.currentRoute.value.fullPath;
  app.unmount(); await router.push(refreshUrl); mount(); await flush();
  assert.equal(state.page.value, 2); assert.equal(state.visibleRows.value[0].employeeId, 'person-20');
});
