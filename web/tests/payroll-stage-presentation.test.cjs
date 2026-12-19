const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const folder = path.resolve(__dirname, '../src/views/compensation/payroll');
function load(name, deps = {}) {
  const file = path.resolve(folder, name), m = new Module(file, module); m.paths = Module._nodeModulePaths(path.dirname(file));
  const original = m.require.bind(m);
  m.require = id => deps[id] || (id.endsWith('.vue') ? { default: { name: path.basename(id, '.vue') } } : id.startsWith('.') ? load(`${id}.ts`, deps) : original(id));
  const source = fs.readFileSync(file, 'utf8');
  const script = name.endsWith('.vue') ? compileScript(parse(source).descriptor, { id: file }).content : source;
  m._compile(ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
const link = (path, label, query = {}) => ({ path, label, query });
const step = (key, status = 'pending', more = {}) => ({ key, label: key, status, count: null, detail: '虚构来源说明', handler: '虚构经办人',
  to: link(key === 'results' ? '/payroll/results/fictional-batch' : key === 'approval' ? '/payroll/approvals/fictional-batch' : '/payroll/batches/fictional-batch', '打开原记录'), ...more });
const company = (id, steps = [], purpose = 'formal', capabilities = ['payroll_edit']) => ({ subject: { id, name: `虚构公司${id}`, capabilities }, state: 'ready',
  summary: { subjectId: id, month: '2026-10', purpose, domain: 'formal', steps } });
const present = (rows, stage) => load('payroll-stage-presentation.ts').payrollStagePresentation(rows, stage);
function prepared(company) {
  company.summary.roster = { included: 2 };
  company.summary.steps.push(...['roster', 'standards', 'attendance', 'parameters', 'deductions'].map(key => step(key, 'complete', { count: 0 })));
  return company;
}

test('pending signoff count describes a task rather than inventing one missing employee', () => {
  const rows = [company('history', [step('reconciliation', 'waiting', { count: 1, detail: '已提交，等待指定人员签收' })], 'reconciliation')];
  assert.equal(present(rows, 'check').rows[0].item.countText, '待处理 1项');
});

test('each stage selects only its own company action and keeps the source link without creating batch operations', () => {
  const calculation = step('calculation', 'pending', { to: link('/payroll/batches', '建立核算批次', { purpose: 'reconciliation' }) });
  const approval = step('approval', 'pending', { to: link('/payroll/approvals/fictional-batch', '办理工资审批', { version: '2' }), detail: '当前工资节点待我办理' });
  const rows = [prepared(company('a', [calculation, approval, step('results')], 'formal', ['payroll_edit', 'payroll_approve']))];
  const before = structuredClone(rows);
  const calculate = present(rows, 'calculate');
  assert.equal(calculate.rows[0].item.to, calculation.to); assert.equal(calculate.rows[0].item.key, 'calculation');
  assert.equal(calculate.rows[0].actionLabel, '新建批次'); assert.equal(calculation.to.label, '建立核算批次'); assert.match(calculate.whatToDo, /计算|核算/);
  const approve = present(rows, 'approve');
  assert.equal(approve.rows[0].item.to, approval.to); assert.equal(approve.rows[0].actionLabel, '审批工资'); assert.match(approve.rows[0].roleHelp, /待你|轮到你/);
  assert.deepEqual(rows, before); assert.doesNotMatch(JSON.stringify(calculate), /一键|批量核算|发布给员工/);
});

test('historical check and finish use real reconciliation tasks while formal finish uses results', () => {
  const reconciliation = step('reconciliation', 'pending', { to: link('/payroll/batches', '核对历史实付', { readiness: 'list' }) });
  const results = step('results', 'pending', { to: link('/payroll/results/approved', '办理工资结果') });
  const rows = [company('history', [reconciliation], 'reconciliation'), company('formal', [reconciliation, results])];
  assert.deepEqual(present(rows, 'check').rows.map(row => row.item.key), ['reconciliation', 'reconciliation']);
  const finish = present(rows, 'finish');
  assert.equal(finish.rows[0].item.to, reconciliation.to); assert.equal(finish.rows[1].item.to, results.to);
  assert.match(finish.whatToDo, /原.*结果|结果.*详情/); assert.match(finish.completionSignal, /实际|签收/);
});

test('stage instructions follow the selected month purpose instead of mixing historical signoff into formal wage work', () => {
  const formal = [company('a', [])], history = [company('b', [step('reconciliation')], 'reconciliation')];
  assert.doesNotMatch(present(formal, 'check').whatToDo, /历史|首月签收/);
  assert.doesNotMatch(present(formal, 'check').completionSignal, /历史|首月签收/);
  assert.doesNotMatch(present(formal, 'finish').whatToDo, /历史|签收/);
  assert.doesNotMatch(present(formal, 'finish').completionSignal, /历史|签收/);
  assert.match(present(history, 'check').whatToDo, /历史.*实付|历史.*扣缴/);
  assert.doesNotMatch(present(history, 'approve').whatToDo, /在原工资流程办理审批/);
});

test('no assigned approval is never presented as all companies approved, and historical wages do not request wage approval', () => {
  const rows = [company('a', []), company('b', [], 'reconciliation')];
  const p = present(rows, 'approve');
  assert.equal(p.completeCount, 0); assert.equal(p.rows.length, 2); assert.ok(p.rows.every(row => row.item === null));
  assert.equal(p.rows[0].statusLabel, '暂无事项'); assert.match(p.rows[1].detail, /历史.*不.*工资审批|历史.*无需.*工资审批/);
  assert.equal(p.pendingCount, 0); assert.equal(p.completeCount, 0);
  assert.equal(present([company('a', [])], 'check').completeCount, 0);
});

test('failed, loading, cross-company, duplicate or unknown sources never reuse old handlers or actionable links', () => {
  const source = company('a', [step('approval')]);
  for (const changed of [{ ...source, state: 'loading' }, { ...source, state: 'error', error: '重新读取失败' },
    { ...source, summary: { ...source.summary, subjectId: 'other' } }, company('a', [step('approval'), step('approval')]),
    company('a', [step('approval', 'unknown')])]) {
    const row = present([changed], 'approve').rows[0];
    assert.equal(row.item, null); assert.equal(row.handler, ''); assert.equal(row.roleHelp.includes('待你'), false);
    assert.equal(present([changed], 'approve').completeCount, 0);
  }
});

test('invalid, cross-company and cross-month links cannot create actions', () => {
  for (const to of [link('https://outside.invalid', '不可信'), link('/payroll/results/other', '错误阶段'),
    link('/payroll/batches/real', '旧公司', { subjectId: 'other' }), link('/payroll/batches/real', '旧月份', { month: '2026-09' }),
    link('/payroll/batches/real', '多公司操作', { subjectIds: 'a,b' })]) {
    const row = present([company('a', [step('calculation', 'pending', { to })])], 'calculate').rows[0];
    assert.equal(row.item?.to ?? null, null); assert.equal(row.actionLabel, '');
  }
});

test('waiting and permission-limited rows explain who handles the work without claiming it is assigned to me', () => {
  const waiting = present([company('a', [step('approval', 'waiting', { handler: '虚构终审人' })])], 'approve').rows[0];
  assert.match(waiting.roleHelp, /等待/); assert.equal(waiting.handler, '虚构终审人'); assert.doesNotMatch(waiting.roleHelp, /待你|轮到你/);
  const viewer = present([company('a', [step('calculation')], 'formal', ['payroll_view'])], 'calculate').rows[0];
  assert.match(viewer.roleHelp, /查看/); assert.doesNotMatch(viewer.roleHelp, /可.*核算/);
  const restricted = present([company('a', [step('approval', 'pending', { to: null })])], 'approve').rows[0];
  assert.equal(restricted.item.to, null); assert.match(restricted.roleHelp, /授权|权限/);
  const lostDecision = present([company('a', [step('approval', 'pending', { detail: '当前工资节点待我办理' })], 'formal', ['payroll_view'])], 'approve').rows[0];
  assert.doesNotMatch(lostDecision.roleHelp, /待你|轮到你/); assert.match(lostDecision.roleHelp, /授权|审批/);
});

test('completed calculation is only an existing version and completed rows stay available without repeating work', () => {
  const rows = [company('a', [step('calculation', 'complete', { handler: null })]), company('b', [step('calculation', 'complete', { handler: null })])];
  const p = present(rows, 'calculate');
  assert.equal(p.pendingCount, 0); assert.equal(p.completeCount, 2); assert.equal(p.rows.length, 2);
  assert.ok(p.rows.every(row => row.handler === ''));
  assert.equal(p.rows[0].statusLabel, '已核算'); assert.doesNotMatch(p.rows[0].statusLabel, /已发放|已结清/);
});

test('check stage without a calculation result says not calculated and only offers a same-workspace return with valid current evidence', () => {
  const source = step('calculation', 'pending', { to: link('/payroll/batches', '建立核算批次', { subjectId: 'a', month: '2026-10' }) });
  const current = prepared(company('a', [source]));
  const row = present([current], 'check').rows[0];
  assert.equal(row.statusLabel, '尚未核算'); assert.equal(row.returnToCalculation, true); assert.match(row.detail, /第2步/); assert.equal(row.item, null);
  assert.equal(present([company('a', [step('calculation', 'complete')])], 'check').rows[0].statusLabel, '查看核对');
  for (const changed of [company('a', []), company('a', [source, source]), company('a', [source], 'formal', []),
    company('a', [step('calculation', 'pending', { to: link('/payroll/batches', '旧范围', { subjectId: 'other' }) })]),
    { ...current, state: 'error' }]) assert.notEqual(present([changed], 'check').rows[0].returnToCalculation, true);
  assert.notEqual(present([company('a', [source], 'reconciliation')], 'check').rows[0].returnToCalculation, true);
});

test('company rows retain restricted or inapplicable states without redundant aggregate labels', () => {
  const ownerLink = link('/payroll/batches/fictional-batch', '查看工资流程');
  const rows = [company('done', [step('approval', 'complete')]), company('todo', [step('approval', 'pending', { to: ownerLink })]), company('blocked', [step('approval', 'blocked', { to: ownerLink })]),
    company('waiting', [step('approval', 'waiting')]), company('unknown', [step('approval', 'unavailable')]), company('restricted', []),
    company('history', [], 'reconciliation'), { ...company('loading', []), state: 'loading' }];
  const p = present(rows, 'approve');
  assert.equal(p.rows.length, 8); assert.equal(p.pendingCount, 2); assert.equal(p.completeCount, 1);
  assert.deepEqual(p.other, ['等待中 1家', '读取中 1家', '待核实 1家']);
  assert.equal(p.rows.find(row => row.id === 'restricted').status, 'restricted');
  assert.equal(p.rows.find(row => row.id === 'history').status, 'no_task');
});

test('read-only or missing actions are separated from my pending count while their real viewing link remains available', () => {
  const source = step('calculation'), readonly = company('view', [source], 'formal', ['payroll_view']);
  const p = present([readonly, company('owner', [step('calculation', 'blocked')])], 'calculate');
  assert.equal(p.pendingCount, 1); assert.equal(p.rows[0].canAct, false); assert.equal(p.rows[1].canAct, true);
  assert.equal(p.rows[0].item.to, source.to); assert.equal(p.rows[0].statusLabel, '仅查看');
  assert.equal(p.rows[1].statusLabel, '待我办理');
  assert.equal(p.rows[0].actionLabel, '查看核算');
  assert.ok(p.other.includes('仅查看 1家'));
  const missing = present([company('missing', [step('calculation', 'pending', { to: null })])], 'calculate');
  assert.equal(missing.pendingCount, 0); assert.ok(missing.other.includes('待他人办理 1家'));
});

test('approval, reconciliation and result pending counts require an existing allowed handling path', () => {
  const approvalRows = [company('editor', [step('approval', 'pending', { to: link('/payroll/batches/one', '查看工资流程') })]),
    company('approver', [step('approval', 'pending', { detail: '当前工资节点待我办理' })], 'formal', ['payroll_approve']),
    company('viewer', [step('approval', 'pending', { detail: '当前工资节点待我办理' })], 'formal', ['payroll_view'])];
  assert.equal(present(approvalRows, 'approve').pendingCount, 2);
  const reconciliationRows = [company('editor', [step('reconciliation')], 'reconciliation'),
    company('reviewer', [step('reconciliation', 'pending', { to: link('/payroll/approvals', '办理首月签收'), detail: '当前签收节点待我办理' })], 'reconciliation', ['payroll_review']),
    company('viewer', [step('reconciliation')], 'reconciliation', ['payroll_view'])];
  assert.equal(present(reconciliationRows, 'check').pendingCount, 2);
  const resultRows = ['payroll_export', 'payroll_settle', 'payroll_edit', 'payroll_view'].map(capability => company(capability, [step('results')], 'formal', [capability]));
  const results = present(resultRows, 'finish');
  assert.equal(results.pendingCount, 3); assert.equal(results.rows[3].canAct, false);
  assert.equal(results.rows[3].actionLabel, '查看结果');
});

test('completed result without a source action stays visible without synthesizing a view link', () => {
  const p = present([company('paid', [step('results', 'complete', { to: null, handler: null, detail: '本批已办结，保留实际办理记录' })])], 'finish');
  assert.equal(p.rows.length, 1); assert.equal(p.completeCount, 1); assert.equal(p.rows[0].item.to, null);
  assert.equal(p.rows[0].actionLabel, ''); assert.doesNotMatch(p.rows[0].roleHelp, /可回看|打开/);
});

test('click revalidation rejects stale stage, replaced query, failed company and suspended state', () => {
  const { currentStageTask } = load('payroll-stage-presentation.ts');
  const rows = [company('a', [step('approval')])], candidate = present(rows, 'approve').rows[0].item;
  assert.equal(currentStageTask(rows, 'approve', candidate, false).to, rows[0].summary.steps[0].to);
  assert.equal(currentStageTask(rows, 'calculate', candidate, false), undefined);
  assert.equal(currentStageTask(rows, 'approve', candidate, true), undefined);
  assert.equal(currentStageTask([{ ...rows[0], state: 'error' }], 'approve', candidate, false), undefined);
  assert.equal(currentStageTask([company('a', [step('approval', 'pending', { to: link(candidate.to.path, candidate.to.label, { version: 'changed' }) })])], 'approve', candidate, false), undefined);
});

const stageNext = (rows, stage) => load('payroll-stage-presentation.ts').payrollStageNext(rows, stage);
function blockedNext(rows, stage, reason) {
  const next = stageNext(rows, stage);
  assert.equal(next?.disabled, true);
  assert.ok(next.message);
  if (reason) assert.match(next.message, reason);
  return next;
}
const calculatedCompany = (id, purpose = 'formal', extra = [], capabilities = ['payroll_view']) => company(id, [step('calculation', 'complete'), ...extra], purpose, capabilities);
const approvedCompany = (id, resultStatus = 'pending', capabilities = ['payroll_view']) => calculatedCompany(id, 'formal', [
  step('approval', 'complete', { to: link(`/payroll/batches/${id}`, '查看工资流程') }), step('results', resultStatus),
], capabilities);

test('preparation keeps one next destination, enabled only when every selected company is ready', () => {
  const a = prepared(company('a', [step('calculation')]));
  const b = company('b', [step('calculation')]);
  assert.equal(blockedNext([a, b], 'prepare', /1 家已就绪.*1 家待准备/).stage, 'calculate');
  assert.equal(blockedNext([], 'prepare', /选择.*发薪公司/).stage, 'calculate');
  const next = stageNext([a, prepared(b)], 'prepare');
  assert.equal(next.stage, 'calculate');
  assert.equal(next.disabled, undefined);
  assert.match(next.message, /2 家资料已就绪/);
});

test('next navigation moves complete company calculations to checking without mutating records', () => {
  for (const purpose of ['formal', 'reconciliation', 'validation']) {
    const rows = [calculatedCompany('a', purpose), calculatedCompany('b', purpose)], before = structuredClone(rows);
    const next = stageNext(rows, 'calculate');
    assert.equal(next.stage, 'check'); assert.match(next.message, /核对|检查/); assert.deepEqual(Object.keys(next).sort(), ['message', 'stage']);
    assert.deepEqual(rows, before);
  }
  for (const status of ['pending', 'blocked', 'waiting', 'unavailable', 'unknown']) {
    assert.equal(blockedNext([company('a', [step('calculation', status)])], 'calculate').stage, 'check');
  }
  blockedNext([calculatedCompany('a'), company('b', [])], 'calculate', /没有可核实/);
});

test('historical checking skips wage approval only after every actual signoff is complete', () => {
  const rows = [company('a', [step('reconciliation', 'complete')], 'reconciliation', ['payroll_view']),
    company('b', [step('reconciliation', 'complete', { to: link('/payroll/approvals', '办理首月签收') })], 'reconciliation', ['payroll_approve'])];
  const next = stageNext(rows, 'check');
  assert.equal(next.stage, 'finish'); assert.match(next.message, /签收.*归档/); assert.doesNotMatch(next.message, /付款|工资审批/);
  for (const status of ['pending', 'blocked', 'waiting', 'unavailable', 'unknown']) {
    assert.equal(blockedNext([rows[0], company('b', [step('reconciliation', status)], 'reconciliation')], 'check', /签收/).stage, 'finish');
  }
  blockedNext([company('a', [], 'reconciliation')], 'check', /签收/);
  blockedNext(rows, 'approve', /核对结果.*签收/);
});

test('formal checking offers approval viewing after an explicit personal check, never an invented human acceptance', () => {
  const rows = ['pending', 'waiting', 'complete'].map((status, index) => calculatedCompany(String(index), 'formal', [
    step('approval', status, { to: link(`/payroll/batches/batch-${index}`, '查看工资流程') }),
  ]));
  const next = stageNext(rows, 'check');
  assert.equal(next.stage, 'approve'); assert.match(next.message, /核对.*后.*审批.*查看/);
  assert.doesNotMatch(next.message, /人工已核对|已完成全部核对|核对已通过/);
  const assigned = calculatedCompany('assigned', 'formal', [step('approval')], ['payroll_view', 'payroll_approve']);
  assert.equal(stageNext([assigned], 'check').stage, 'approve');
  for (const approval of [undefined, step('approval', 'blocked'), step('approval', 'unavailable'), step('approval', 'unknown'), step('approval', 'pending', { to: null })]) {
    blockedNext([calculatedCompany('a', 'formal', approval ? [approval] : [])], 'check', /核实当前工资审批进度/);
  }
  blockedNext([company('a', [step('calculation', 'pending'), rows[0].summary.steps[1]])], 'check', /先完成.*工资核算/);
});

test('approved companies may enter results only with a real visible results item', () => {
  const rows = [approvedCompany('a'), approvedCompany('b', 'complete')], next = stageNext(rows, 'approve');
  assert.equal(next.stage, 'finish'); assert.match(next.message, /批准.*查看.*结果/); assert.doesNotMatch(next.message, /已付款|已实发/);
  for (const status of ['pending', 'waiting', 'blocked', 'unavailable', 'unknown']) {
    const changed = approvedCompany('a'); changed.summary.steps.find(source => source.key === 'approval').status = status;
    blockedNext([changed], 'approve');
  }
  for (const status of ['waiting', 'blocked', 'unavailable', 'unknown']) blockedNext([approvedCompany('a', status)], 'approve', /没有可查看的工资结果/);
  const onlyApproval = approvedCompany('a', 'pending', ['payroll_approve']);
  onlyApproval.summary.steps.find(source => source.key === 'approval').to = link('/payroll/approvals/a', '查看工资流程');
  blockedNext([onlyApproval], 'approve', /没有可查看的工资结果/);
  onlyApproval.subject.capabilities.push('payroll_export');
  assert.equal(stageNext([onlyApproval], 'approve').stage, 'finish');
  const editorOnly = approvedCompany('editor', 'pending', ['payroll_edit']);
  blockedNext([editorOnly], 'approve', /没有可查看的工资结果/);
  const noResults = approvedCompany('a'); noResults.summary.steps = noResults.summary.steps.filter(source => source.key !== 'results');
  blockedNext([noResults], 'approve', /没有可查看的工资结果/);
});

test('empty, failed, ambiguous or mixed company sources never manufacture the next stage', () => {
  const source = approvedCompany('a');
  const invalid = [{ ...source, state: 'loading' }, { ...source, state: 'error' }, { ...source, summary: undefined },
    { ...source, summary: { ...source.summary, subjectId: 'other' } }, { ...source, summary: { ...source.summary, month: '2026-13' } },
    { ...source, summary: { ...source.summary, purpose: 'unknown' } }, { ...source, subject: { ...source.subject, capabilities: [] } }];
  for (const stage of ['prepare', 'calculate', 'check', 'approve']) {
    blockedNext([], stage, /请选择.*发薪公司/);
    for (const changed of invalid) blockedNext([changed], stage);
    blockedNext([source, source], stage, /办理范围不一致/);
    blockedNext([source, calculatedCompany('b', 'reconciliation')], stage, /办理范围不一致/);
    blockedNext([source, calculatedCompany('b', 'validation')], stage, /办理范围不一致/);
    blockedNext([source, { ...approvedCompany('b'), summary: { ...approvedCompany('b').summary, month: '2026-11' } }], stage, /办理范围不一致/);
  }
  assert.equal(stageNext([source], 'finish'), undefined);
  assert.equal(stageNext([source], 'unknown'), undefined);
});

test('next navigation rejects duplicate, missing and cross-scope source links and never guesses a permission', () => {
  for (const to of [null, link('https://outside.invalid', '外部'), link('/payroll/standards', '错误阶段'),
    link('/payroll/batches/a', '其他公司', { subjectId: 'other' }), link('/payroll/batches/a', '其他月份', { month: '2026-09' }),
    link('/payroll/batches/a', '混合公司', { subjectIds: 'a,b' })]) {
    const row = calculatedCompany('a'); row.summary.steps[0].to = to;
    blockedNext([row], 'calculate');
  }
  const badApproval = calculatedCompany('a', 'formal', [step('approval')]);
  blockedNext([badApproval], 'check', /核实当前工资审批进度/);
  const noResultsLink = approvedCompany('a'); noResultsLink.summary.steps.find(source => source.key === 'results').to = null;
  blockedNext([noResultsLink], 'approve', /没有可查看的工资结果/);
  for (const [stage, key, path] of [['check', 'approval', '/payroll/batches/a'], ['approve', 'results', '/payroll/results/a']]) {
    for (const query of [{ subjectId: 'other' }, { month: '2026-09' }, { subjectIds: 'a,b' }]) {
      const row = approvedCompany('a'); row.summary.steps.find(source => source.key === key).to = link(path, '旧范围', query);
      blockedNext([row], stage);
    }
  }
  const historical = company('history', [step('reconciliation', 'complete', { to: null })], 'reconciliation');
  blockedNext([historical], 'check', /签收/);
  for (const [stage, key] of [['calculate', 'calculation'], ['check', 'approval'], ['approve', 'results']]) {
    const row = approvedCompany('a'); row.summary.steps.push(structuredClone(row.summary.steps.find(source => source.key === key)));
    blockedNext([row], stage);
  }
});

function mountTasks(t, companies, stage = 'approve') {
  const component = load('PayrollStageTasks.vue').default, setup = component.setup; let state;
  component.setup = (props, context) => { state = setup(props, context); return state; }; component.render = () => null;
  const props = vue.reactive({ companies, stage, suspended: false, issueCounts: {} }), events = [], returns = [], issues = [], prepare = [];
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ setup: () => () => vue.h(component, { ...props, onOpenTask: item => events.push(item), onReturnCalculation: id => returns.push(id),
    onOpenIssues: id => issues.push(id), onShowPreparation: () => prepare.push(true) }) });
  app.mount({}); t.after(() => app.unmount());
  const file = path.join(folder, 'PayrollStageTasks.vue'), descriptor = parse(fs.readFileSync(file, 'utf8')).descriptor;
  assert.deepEqual(compileTemplate({ filename: file, id: file, source: descriptor.template.content, compilerOptions: { bindingMetadata: compileScript(descriptor, { id: file }).bindings } }).errors, []);
  return { props, events, returns, issues, prepare, get state() { return state; } };
}

test('return-to-calculation event is same-workspace navigation and rejects stale stage or suspended evidence', async t => {
  const source = step('calculation', 'pending', { to: link('/payroll/batches', '建立核算批次') });
  const f = mountTasks(t, [prepared(company('a', [source]))], 'check');
  f.state.returnCalculation('a'); assert.deepEqual(f.returns, ['a']); assert.deepEqual(f.events, []);
  f.state.returnCalculation('other'); assert.equal(f.returns.length, 1);
  f.props.suspended = true; await vue.nextTick(); f.state.returnCalculation('a'); assert.equal(f.returns.length, 1);
  f.props.suspended = false; f.props.stage = 'calculate'; await vue.nextTick(); f.state.returnCalculation('a'); assert.equal(f.returns.length, 1);
  f.props.stage = 'check'; f.props.companies[0].summary.steps[0].status = 'complete'; await vue.nextTick(); f.state.returnCalculation('a'); assert.equal(f.returns.length, 1);
});

test('actual stage component emits only the current source action and blocks stale or suspended clicks', async t => {
  const f = mountTasks(t, [company('a', [step('approval')])]);
  const candidate = f.state.presentation.value.rows[0].item;
  f.state.openTask(candidate); assert.equal(f.events.length, 1); assert.equal(f.events[0].to, f.props.companies[0].summary.steps[0].to);
  f.props.suspended = true; await vue.nextTick(); f.state.openTask(candidate); assert.equal(f.events.length, 1);
  f.props.suspended = false; f.props.stage = 'finish'; await vue.nextTick(); f.state.openTask(candidate); assert.equal(f.events.length, 1);
  assert.equal(f.state.presentation.value.rows[0].item, null);
});

test('stage guidance opens on request and closes when stage, company scope or authorization becomes stale', async t => {
  const f = mountTasks(t, [company('a', [step('approval')])]);
  assert.equal(f.state.guideOpen.value, false); f.state.openGuide(); assert.equal(f.state.guideOpen.value, true);
  f.props.stage = 'finish'; await vue.nextTick(); assert.equal(f.state.guideOpen.value, false);
  f.state.openGuide(); assert.equal(f.state.guideOpen.value, true);
  f.props.companies = [company('b', [step('results')])]; await vue.nextTick(); assert.equal(f.state.guideOpen.value, false);
  f.props.suspended = true; await vue.nextTick(); f.state.openGuide(); assert.equal(f.state.guideOpen.value, false);
});

test('visible results support navigation without manufacturing approval or requiring approval powers', () => {
  const rows = ['b','c','d'].map(id => calculatedCompany(id, 'validation', [step('results')]));
  const view = present(rows, 'approve');
  assert.equal(view.completeCount, 0); assert.equal(view.pendingCount, 0);
  assert.ok(view.rows.every(row => row.statusLabel === '结果可查' && row.item.key === 'results' && !row.canAct));
  assert.equal(stageNext(rows, 'check').disabled, undefined);
  const next = stageNext(rows, 'approve');
  assert.equal(next.stage, 'finish'); assert.equal(next.disabled, undefined);
  assert.doesNotMatch(next.message, /已批准|已付款|已发放/);
  const mixed = [company('a', [step('calculation')], 'validation'), ...rows];
  blockedNext(mixed, 'approve', /3\s*家.*结果/);
  const resultOnly = company('e', [step('results')], 'formal', ['payroll_settle']);
  assert.equal(stageNext([resultOnly], 'approve').disabled, undefined);
  assert.doesNotMatch(present(mixed, 'approve').rows[0].detail, /联系经办人/);
});

test('no fallback when results are stale, ambiguous, missing rights or explicitly awaiting approval', () => {
  const cases = [
    calculatedCompany('a', 'formal', [step('results', 'pending', { to: link('/payroll/results/other', '历史批次') })]),
    calculatedCompany('a', 'formal', [step('results', 'pending', { to: link('/payroll/results', '工资记录') })]),
    calculatedCompany('a', 'formal', [step('results', 'pending', { to: link('/payroll/results/fictional-batch', '旧公司', { subjectId: 'b' }) })]),
    calculatedCompany('a', 'formal', [step('results'), step('results')]),
    calculatedCompany('a', 'formal', [step('results')], ['payroll_edit']),
    calculatedCompany('a', 'formal', [step('results'), step('approval', 'waiting')]),
    calculatedCompany('a', 'formal', [step('results'), step('approval', 'complete', { to: null })]),
    calculatedCompany('a', 'reconciliation', [step('results')]),
    company('a', [step('calculation'), step('results')], 'formal', ['payroll_view']),
  ];
  for (const row of cases) {
    blockedNext([row], 'approve');
    assert.notEqual(present([row], 'approve').rows[0].item?.key, 'results');
  }
});

test('result-only approval link rechecks access and batch before opening an existing result', async t => {
  const company = calculatedCompany('b', 'formal', [step('results')]);
  const f = mountTasks(t, [company]);
  const candidate = f.state.presentation.value.rows[0].item;
  f.state.openTask(candidate);
  assert.equal(f.events[0].key, 'results');
  assert.equal(f.events[0].to.path, '/payroll/results/fictional-batch');
  f.props.companies[0].subject.capabilities = []; await vue.nextTick();
  f.state.openTask(candidate);
  f.props.companies[0].subject.capabilities = ['payroll_view'];
  f.props.companies[0].summary.steps[0].to.path = '/payroll/batches/new-batch'; await vue.nextTick();
  f.state.openTask(candidate);
  assert.equal(f.events.length, 1);
});

test('missing preparation prevents inviting a new calculation and points back to step one', async t => {
  const source = step('calculation', 'pending', { to: link('/payroll/batches', '建立核算批次') });
  const current = prepared(company('a', [source]));
  current.summary.steps.find(item => item.key === 'attendance').status = 'blocked';
  const f = mountTasks(t, [current], 'calculate');
  const view = f.state.presentation.value;
  assert.equal(view.pendingCount, 0); assert.equal(view.rows[0].item, null);
  assert.equal(view.rows[0].showPreparation, true);
  assert.equal(present([current], 'check').rows[0].showPreparation, true);
  assert.match(blockedNext([current], 'calculate').message, /准备资料/);
  f.state.showPreparation('a'); assert.equal(f.prepare.length, 1);
  f.props.suspended = true; await vue.nextTick(); f.state.showPreparation('a'); assert.equal(f.prepare.length, 1);
});

test('a single concrete employee issue is reachable from both steps and stale counts never trigger it', async t => {
  const f = mountTasks(t, [company('a', [step('calculation')])], 'calculate');
  f.props.issueCounts = { a: 1 }; await vue.nextTick();
  for (const stage of ['calculate', 'check']) {
    f.props.stage = stage; await vue.nextTick();
    const row = f.state.presentation.value.rows[0];
    assert.equal(row.issueCount, 1); assert.match(row.detail, /1\s*人/);
    assert.notEqual(row.returnToCalculation, true);
    f.state.openIssues('a');
  }
  assert.deepEqual(f.issues, ['a','a']);
  f.props.suspended = true; await vue.nextTick(); f.state.openIssues('a');
  f.props.suspended = false; f.props.issueCounts = {}; await vue.nextTick(); f.state.openIssues('a');
  f.props.issueCounts = { a: 3 }; f.props.companies[0].state = 'error'; await vue.nextTick(); f.state.openIssues('a');
  assert.equal(f.issues.length, 2);
});
