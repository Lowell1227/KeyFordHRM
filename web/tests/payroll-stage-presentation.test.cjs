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

test('pending signoff count describes a task rather than inventing one missing employee', () => {
  const rows = [company('history', [step('reconciliation', 'waiting', { count: 1, detail: '已提交，等待指定人员签收' })], 'reconciliation')];
  assert.equal(present(rows, 'check').rows[0].item.countText, '待处理 1项');
});

test('each stage selects only its own company action and keeps the source link without creating batch operations', () => {
  const calculation = step('calculation', 'pending', { to: link('/payroll/batches', '建立核算批次', { purpose: 'reconciliation' }) });
  const approval = step('approval', 'pending', { to: link('/payroll/approvals/fictional-batch', '办理工资审批', { version: '2' }), detail: '当前工资节点待我办理' });
  const rows = [company('a', [calculation, approval, step('results')], 'formal', ['payroll_edit', 'payroll_approve'])];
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
  assert.match(p.rows[0].detail, /暂无|未提供/); assert.match(p.rows[1].detail, /历史.*不.*工资审批|历史.*无需.*工资审批/);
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

test('pending and completed companies are visible together with separate counts for waiting, unknown and read-only states', () => {
  const ownerLink = link('/payroll/batches/fictional-batch', '查看工资流程');
  const rows = [company('done', [step('approval', 'complete')]), company('todo', [step('approval', 'pending', { to: ownerLink })]), company('blocked', [step('approval', 'blocked', { to: ownerLink })]),
    company('waiting', [step('approval', 'waiting')]), company('unknown', [step('approval', 'unavailable')]), company('restricted', []),
    company('history', [], 'reconciliation'), { ...company('loading', []), state: 'loading' }];
  const p = present(rows, 'approve');
  assert.equal(p.rows.length, 8); assert.equal(p.pendingCount, 2); assert.equal(p.completeCount, 1);
  assert.ok(p.other.includes('等待中 1家')); assert.ok(p.other.includes('待核实 1家'));
  assert.ok(p.other.includes('按授权查看 1家')); assert.ok(p.other.includes('无独立事项 1家')); assert.ok(p.other.includes('读取中 1家'));
});

test('read-only or missing actions are separated from my pending count while their real viewing link remains available', () => {
  const source = step('calculation'), readonly = company('view', [source], 'formal', ['payroll_view']);
  const p = present([readonly, company('owner', [step('calculation', 'blocked')])], 'calculate');
  assert.equal(p.pendingCount, 1); assert.equal(p.rows[0].canAct, false); assert.equal(p.rows[1].canAct, true);
  assert.equal(p.rows[0].item.to, source.to); assert.equal(p.rows[0].statusLabel, '待他人办理');
  assert.equal(p.rows[0].actionLabel, '查看核算');
  assert.ok(p.other.includes('待他人办理 1家'));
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

function mountTasks(t, companies, stage = 'approve') {
  const component = load('PayrollStageTasks.vue').default, setup = component.setup; let state;
  component.setup = (props, context) => { state = setup(props, context); return state; }; component.render = () => null;
  const props = vue.reactive({ companies, stage, suspended: false }), events = [];
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ setup: () => () => vue.h(component, { ...props, onOpenTask: item => events.push(item) }) });
  app.mount({}); t.after(() => app.unmount());
  const file = path.join(folder, 'PayrollStageTasks.vue'), descriptor = parse(fs.readFileSync(file, 'utf8')).descriptor;
  assert.deepEqual(compileTemplate({ filename: file, id: file, source: descriptor.template.content, compilerOptions: { bindingMetadata: compileScript(descriptor, { id: file }).bindings } }).errors, []);
  return { props, events, get state() { return state; } };
}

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
