const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const root = path.resolve(__dirname, '../src/views/compensation/payroll');
function load(name = 'payroll-preparation.ts') {
  const file = path.resolve(root, name);
  assert.ok(fs.existsSync(file), 'preparation guidance must be implemented');
  const m = new Module(file, module); m.paths = Module._nodeModulePaths(root);
  const original = m.require.bind(m);
  m.require = id => id.startsWith('.') ? load(path.resolve(path.dirname(file), id + '.ts')) : original(id);
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
const step = (key, status = 'blocked', extra = {}) => ({ key, label: key, status, detail: '虚构资料尚需核对', count: 2, handler: '虚构经办人', to: { path: key === 'attendance' ? '/payroll/attendance' : key === 'parameters' ? '/payroll/parameter-reviews' : '/payroll/standards', query: {}, label: '打开原办理入口' }, ...extra });
const company = (id, steps = []) => ({ subject: { id, name: `虚构公司${id}`, capabilities: ['payroll_edit', 'attendance_edit', 'attendance_seal'] }, state: 'ready', summary: { subjectId: id, month: '2026-10', roster: { included: 2 }, steps } });

test('guidance has four ordered preparation topics and treats supervisor review separately', () => {
  const { preparationTopics } = load();
  assert.deepEqual(preparationTopics.map(topic => topic.key), ['roster', 'standards', 'deductions', 'attendance']);
  assert.match(preparationTopics[0].where, /本月发薪名单/);
  assert.match(preparationTopics[0].prepare, /员工档案.*所属公司.*任职日期/);
  assert.match(preparationTopics[0].flow.join(' '), /查看变动.*核对员工档案.*刷新名单/);
  assert.match(preparationTopics[1].done, /主管审核/);
  assert.match(preparationTopics[3].where, /考勤管理.*月度排班.*考勤核对/);
  assert.match(preparationTopics[1].where, /工资标准/);
  assert.match(preparationTopics[2].done, /计算实发工资.*检查社保、公积金和个税资料/);
  assert.match(preparationTopics[2].prepare, /累计期初是本次发薪前已有的累计收入、扣除和已缴个税/);
});

test('primary action follows preparation order across all companies, with original links intact', () => {
  const { preparationPrimary } = load();
  const original = step('roster', 'pending', { to: { path: '/payroll/standards', query: { releaseId: 'fictional' }, label: '核对发薪范围' } });
  const primary = preparationPrimary([company('a', [step('standards')]), company('b', [original])]);
  assert.equal(primary.subjectId, 'b'); assert.equal(primary.key, 'roster'); assert.equal(primary.to, original.to);
  assert.deepEqual(primary.to.query, { releaseId: 'fictional' });
});

test('waiting, completed, missing links, and unknown stages never become a primary action', () => {
  const { preparationPrimary } = load();
  assert.equal(preparationPrimary([company('a', [step('roster', 'waiting'), step('standards', 'complete'), step('deductions', 'blocked', { to: null }), step('calculation', 'pending')])]), undefined);
});

test('failed, loading, and mismatched summaries cannot reuse stale handlers or actions', () => {
  const { preparationCompanyState } = load();
  const stale = company('a', [step('roster')]);
  for (const state of ['error', 'loading']) {
    const row = preparationCompanyState({ ...stale, state, error: '本次读取失败' }, 'roster');
    assert.equal(row.item, null); assert.equal(row.handler, ''); assert.doesNotMatch(row.detail, /虚构资料/);
  }
  const row = preparationCompanyState({ ...stale, summary: { ...stale.summary, subjectId: 'old-company' } }, 'roster');
  assert.equal(row.item, null); assert.equal(row.status, 'unavailable');
});

test('narrow authorization shows contact guidance without inventing links or completed work', () => {
  const { preparationCompanyState } = load();
  const row = preparationCompanyState(company('a', [step('attendance')]), 'standards');
  assert.equal(row.status, 'restricted'); assert.equal(row.item, null); assert.match(row.detail, /授权|权限/);
  const noAction = preparationCompanyState(company('a', [step('roster', 'pending', { to: null })]), 'roster');
  assert.equal(noAction.item.to, null); assert.equal(noAction.handler, '虚构经办人'); assert.equal(noAction.contact, '');
  const noHandler = preparationCompanyState(company('a', [step('roster', 'pending', { to: null, handler: null })]), 'roster');
  assert.match(noHandler.contact, /已授权/);
});

test('no pending supervisor requests does not mean all preparation or draft submission is complete', () => {
  const { preparationCompanyState, preparationTopics } = load();
  const row = preparationCompanyState(company('a', [step('parameters', 'complete', { count: 0, handler: null, detail: '没有资料待审' })]), 'parameters');
  assert.equal(row.statusLabel, '当前无待审'); assert.equal(row.handler, '');
  assert.equal(preparationTopics.some(topic => topic.key === 'parameters'), false);
});

test('deductions awaiting net calculation remain blocked with no fictitious missing-person zero', () => {
  const { preparationCompanyState } = load();
  const row = preparationCompanyState(company('a', [step('deductions', 'blocked', { count: 0, handler: null, detail: '扣缴资料已有审核，仍须完成税后实发核算以校验累计期初' })]), 'deductions');
  assert.equal(row.status, 'blocked'); assert.equal(row.countText, ''); assert.equal(row.detail, '个人缴费和个税资料已审核。');
  assert.equal(row.item.detail, '扣缴资料已有审核，仍须完成税后实发核算以校验累计期初');
});

test('action revalidation rejects stale query, failed company, suspended state, and removal of source link', () => {
  const { preparationPrimary, currentPreparationTask } = load();
  const companies = [company('a', [step('roster')])], task = preparationPrimary(companies);
  assert.equal(currentPreparationTask(companies, task, false)?.subjectId, 'a');
  assert.equal(currentPreparationTask(companies, task, true), undefined);
  assert.equal(currentPreparationTask([{ ...companies[0], state: 'error' }], task, false), undefined);
  assert.equal(currentPreparationTask([company('a', [step('roster', 'pending', { to: null })])], task, false), undefined);
  assert.equal(currentPreparationTask([company('a', [step('roster', 'pending', { to: { ...task.to, query: { releaseId: 'other' } } })])], task, false), undefined);
});

test('numeric badges retain pending and actual completed company counts side by side without hiding other states', () => {
  const { preparationGroup } = load();
  const rows = [company('a', [step('roster')]), company('b', [step('roster', 'complete')]), company('c', [step('roster', 'waiting')]), { ...company('d'), state: 'error' }];
  const counts = preparationGroup(rows, 'roster').counts;
  assert.equal(counts.pending, 1); assert.equal(counts.complete, 1); assert.ok(counts.other.includes('等待中 1')); assert.ok(counts.other.includes('待核实 1'));
  const optional = company('a', [step('roster', 'pending', { count: 1, detail: '1名候选待核对，不作为本主体阻断；未定归属不会自动纳入计薪' })]);
  assert.equal(preparationGroup([optional], 'roster').counts.complete, 0); assert.ok(preparationGroup([optional], 'roster').counts.other.includes('名单可用 1（候选待核）'));
  const review = preparationGroup([company('a', [step('parameters', 'complete')])], 'parameters').counts;
  assert.equal(review.complete, 0); assert.ok(review.other.includes('当前无待审 1'));
});

test('invalid link origin, unknown status and duplicate source steps never create actions', () => {
  const { preparationCompanyState, preparationPrimary } = load();
  assert.equal(preparationCompanyState(company('a', [step('roster', 'pending', { to: { path: 'https://outside.invalid', query: {}, label: '不可信' } })]), 'roster').item.to, null);
  assert.equal(preparationCompanyState(company('a', [step('roster', 'new-status')]), 'roster').item, null);
  assert.equal(preparationPrimary([company('a', [step('roster'), step('roster')])]), undefined);
});

const preparationReady = (id = 'a', deductions = step('deductions', 'complete', { count: 0 }), parameters = step('parameters', 'complete', { count: 0 })) => company(id, [
  step('roster', 'complete', { count: 0 }), step('standards', 'complete', { count: 0 }), step('attendance', 'complete', { count: 0 }),
  deductions, parameters, step('calculation', 'pending', { to: { path: '/payroll/batches', query: {}, label: '建立核算批次' } }),
]);
test('an existing navigation link never grants a preparation responsibility', () => {
  const { preparationCompanyState, preparationPrimary } = load();
  const readonly = { ...company('a', [step('standards')]), subject: { id: 'a', name: '虚构只读公司', capabilities: ['payroll_view'] } };
  const row = preparationCompanyState(readonly, 'standards');
  assert.equal(row.decision, 'authorized-person'); assert.equal(row.statusLabel, '待他人办理'); assert.equal(row.canAct, false);
  assert.equal(preparationPrimary([readonly]), undefined); assert.match(row.actionLabel, /^查看/);
});
test('completed work is an optional view, and a known supervisor wait remains a wait', () => {
  const { preparationCompanyState, preparationPrimary } = load();
  const complete = preparationCompanyState(company('a', [step('roster', 'complete')]), 'roster');
  assert.equal(complete.statusLabel, '已按档案纳入'); assert.equal(complete.canAct, false); assert.match(complete.actionLabel, /^查看/);
  const waiting = preparationCompanyState(company('a', [step('parameters', 'waiting', { handler: '虚构主管' })]), 'parameters');
  assert.equal(waiting.statusLabel, '等待中'); assert.equal(waiting.handler, '虚构主管'); assert.equal(waiting.canAct, false);
  assert.equal(preparationPrimary([company('a', [step('parameters', 'waiting')])]), undefined);
});
test('attendance sealing and source collection require their own existing capabilities', () => {
  const { preparationCompanyState } = load();
  const row = (capabilities, status) => preparationCompanyState({ ...company('a', [step('attendance', status)]), subject: { id: 'a', name: '虚构公司', capabilities } }, 'attendance');
  assert.equal(row(['attendance_edit'], 'pending').canAct, false);
  assert.equal(row(['attendance_seal'], 'pending').canAct, true);
  assert.equal(row(['attendance_seal'], 'blocked').canAct, false);
  assert.equal(row(['attendance_edit'], 'blocked').canAct, true);
});
test('the next step requires complete base evidence, no pending review and an audited deduction state for every company', () => {
  const { preparationNextState } = load();
  assert.equal(preparationNextState([preparationReady()]).ready, true);
  const audited = step('deductions', 'blocked', { count: 0, detail: '扣缴资料已有审核，仍须完成税后实发核算以校验累计期初' });
  assert.equal(preparationNextState([preparationReady('a', audited)]).ready, true);
  assert.equal(preparationNextState([preparationReady('a', step('deductions', 'blocked', { count: 0, detail: '未知口径' }))]).ready, false);
  assert.equal(preparationNextState([preparationReady('a', audited, step('parameters', 'waiting', { count: 1 }))]).ready, false);
  assert.equal(preparationNextState([preparationReady(), { ...preparationReady('b'), state: 'error' }]).ready, false);
  assert.equal(preparationNextState([preparationReady('a', step('deductions', 'blocked', { count: 1 }))]).ready, false);
});
test('missing actual pay date is a distinct setup action and never a claim that payroll preparation is ready', () => {
  const { preparationNextState, preparationDateTask } = load();
  const undated = preparationReady('a', step('deductions', 'pending', { count: null, detail: '先核实实际发放日，再维护对应扣缴及期初资料' }), step('parameters', 'unavailable', { count: null, detail: '实际发放日未核定，扣缴资料待核对，不能确认本月资料审核完成' }));
  const next = preparationNextState([undated]);
  assert.equal(preparationDateTask(undated).key, 'calculation'); assert.equal(next.ready, false);
  assert.doesNotMatch(next.detail, /准备完成|资料已齐/);
  assert.equal(preparationDateTask({ ...undated, state: 'loading' }), undefined);
  const blocked = preparationReady('a', undated.summary.steps.find(row => row.key === 'deductions'), step('parameters', 'waiting', { count: null, detail: '资料等待审核' }));
  assert.equal(preparationDateTask(blocked), undefined);
});

test('cross-company unassigned candidates do not block a known approved roster or become required repeat work', () => {
  const { preparationNextState, preparationCompanyState, preparationPrimary } = load();
  const ready = preparationReady(), candidate = step('roster', 'pending', { count: 1, detail: '1名候选待核对，不作为本主体阻断；未定归属不会自动纳入计薪' });
  ready.summary.steps[0] = candidate;
  assert.equal(preparationNextState([ready]).ready, true); assert.equal(preparationPrimary([ready]), undefined);
  const row = preparationCompanyState(ready, 'roster'); assert.equal(row.canAct, false); assert.equal(row.statusLabel, '名单可用'); assert.match(row.detail, /已纳入人员可继续办理/);
  for (const included of [0, null, undefined]) assert.equal(preparationNextState([{ ...ready, summary: { ...ready.summary, roster: { included } } }]).ready, false);
  candidate.status = 'blocked'; assert.equal(preparationNextState([ready]).ready, false);
  candidate.status = 'pending'; candidate.detail = '候选归属未知'; assert.equal(preparationNextState([ready]).ready, false);
});

test('archive suggestions use company counts and never make a company with no approved roster ready', () => {
  const { preparationNextState, preparationCompanyState } = load();
  const ready = preparationReady();
  ready.summary.steps[0] = step('roster', 'pending', { count: 2, detail: '档案匹配 2 人，待核对发薪归属。' });
  ready.summary.roster = { included: 0, unassigned: 2, conflict: 0, suggestedCount: 2, pendingCount: 32, scopeCoverage: 'all_candidates' };
  assert.equal(preparationNextState([ready]).ready, false);
  assert.match(preparationCompanyState(ready, 'roster').detail, /档案匹配 2 人/);
  ready.summary.roster.included = 1;
  assert.equal(preparationNextState([ready]).ready, true);
  ready.summary.steps[0].status = 'blocked';
  assert.equal(preparationNextState([ready]).ready, false);
});

test('shared candidates are separate from each company approved payroll count and never labelled as each company pending people', () => {
  const { preparationCompanyState } = load('payroll-preparation.ts');
  const pending = step('roster', 'pending', { count: 8, detail: '8名候选待核对，不作为本主体阻断；未定归属不会自动纳入计薪' });
  const own = company('a', [pending]); own.summary.roster = { included: 0, unassigned: 8, conflict: 0, excluded: 0, scopeCoverage: 'all_candidates' };
  const row = preparationCompanyState(own, 'roster');
  assert.equal(row.canAct, true); assert.equal(row.countText, ''); assert.match(row.detail, /本公司已纳入 0 人/); assert.match(row.detail, /跨公司共 8 人待定归属，暂不计薪/);
  assert.equal(row.item.to, pending.to); assert.equal(row.item.countText, '');
  own.summary.roster.included = 2;
  assert.equal(preparationCompanyState(own, 'roster').statusLabel, '名单可用');
  assert.equal(preparationCompanyState(own, 'roster').canAct, false);
  for (const changed of [{ scopeCoverage: 'subject_only' }, { unassigned: null }, { conflict: 1 }]) {
    const value = { ...own, summary: { ...own.summary, roster: { ...own.summary.roster, ...changed } } };
    assert.doesNotMatch(preparationCompanyState(value, 'roster').detail, /共享候选池/);
  }
});
test('pending supervisor responsibility uses the explicit parameter-review capability', () => {
  const { preparationCompanyState } = load(), source = company('a', [step('parameters', 'pending')]);
  assert.equal(preparationCompanyState(source, 'parameters').canAct, false);
  source.subject.capabilities.push('payroll_parameter_review'); assert.equal(preparationCompanyState(source, 'parameters').canAct, true);
});

const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const flush = async () => { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
function mountGuide(t, companies) {
  const filename = path.join(root, 'PayrollPreparationGuide.vue'), descriptor = parse(fs.readFileSync(filename, 'utf8')).descriptor;
  const script = compileScript(descriptor, { id: 'payroll-preparation-guide' });
  const template = compileTemplate({ source: descriptor.template.content, filename, id: 'payroll-preparation-guide', compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  const m = new Module(filename, module); m.paths = Module._nodeModulePaths(root);
  const countsStub = { props: ['pending', 'complete', 'other'], setup: props => () => vue.h('span', { 'data-testid': 'unit-task-counts' }, [`待办 ${props.pending}`, `已完成 ${props.complete}`, ...(props.other || [])]) };
  const drawerStub = { props: ['modelValue', 'title'], setup: (props, { slots }) => () => props.modelValue ? vue.h('aside', { role: 'dialog', 'aria-label': props.title }, slots.default?.()) : null };
  const sectionStub = { props: ['title', 'number', 'hasRows', 'guideLabel', 'guideDisabled'], emits: ['guide'], setup: (props, { slots, emit }) => () => vue.h('section', { class: 'unit-task-section', 'data-number': props.number }, [vue.h('header', [vue.h('h3', props.title), slots.summary?.(), vue.h('button', { 'aria-label': props.guideLabel, disabled: props.guideDisabled, onClick: () => emit('guide') }, '办理说明')]), slots.default?.()]) };
  const original = m.require.bind(m);
  m.require = id => id === '@/router/payroll-return-context' ? load('../../../router/payroll-return-context.ts')
    : id === './payroll-preparation' ? load() : id === './PayrollTaskCounts.vue' ? { default: countsStub }
    : id === './PayrollTaskGuideDrawer.vue' ? { default: drawerStub } : id === './PayrollTaskSection.vue' ? { default: sectionStub } : original(id);
  m._compile(ts.transpileModule(script.content + '\n' + template.code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
  const component = m.exports.default; component.render = m.exports.render;
  const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null });
  const remove = child => { if (child.parent) { const siblings = child.parent.children; siblings.splice(siblings.indexOf(child), 1); child.parent = null; } };
  const renderer = vue.createRenderer({
    createElement: type => node(type), createText: text => node('#text', text), createComment: () => node('#comment'),
    insert(child, parent, anchor) { remove(child); const index = anchor ? parent.children.indexOf(anchor) : -1; parent.children.splice(index < 0 ? parent.children.length : index, 0, child); child.parent = parent; }, remove,
    setText(element, text) { element.text = text; }, setElementText(element, text) { element.text = text; for (const child of [...element.children]) remove(child); },
    patchProp(element, key, _old, value) { element.props[key] = value; }, parentNode: child => child.parent, nextSibling: child => child.parent?.children[child.parent.children.indexOf(child) + 1] ?? null,
  });
  const props = vue.reactive({ companies, suspended: false }), events = [];
  const app = renderer.createApp({ setup: () => () => vue.h(component, { ...props, onOpenTask: item => events.push(['open', item]) }) });
  app.component('el-button', { inheritAttrs: false, setup: (_props, { attrs, slots }) => () => vue.h('button', attrs, slots.default?.()) });
  app.component('el-tag', { setup: (_props, { slots }) => () => vue.h('span', slots.default?.()) });
  app.component('RouterLink', { inheritAttrs: false, setup: (_props, { attrs, slots }) => () => vue.h('a', attrs, slots.default?.()) });
  const host = node('root'); app.mount(host); t.after(() => app.unmount());
  return { props, host, events };
}
const walk = node => [node, ...node.children.flatMap(walk)];
const textOf = node => node.text + node.children.map(textOf).join('');
const button = (host, text) => walk(host).find(node => node.type === 'button' && textOf(node).includes(text));

test('all four preparation sections are open and pending and complete company rows remain visible together', async t => {
  const f = mountGuide(t, [company('a', [step('roster', 'complete'), step('standards'), step('deductions'), step('attendance')]), preparationReady('b')]); await flush();
  assert.deepEqual(walk(f.host).filter(node => node.props.id?.startsWith('preparation-body-')).map(node => node.props.id), ['preparation-body-roster', 'preparation-body-standards', 'preparation-body-deductions', 'preparation-body-attendance']);
  assert.equal(walk(f.host).filter(node => node.props.class === 'guide-start').length, 0);
  assert.equal(walk(f.host).filter(node => node.props['data-testid']?.startsWith('preparation-step-')).length, 4);
  assert.deepEqual(walk(f.host).filter(node => String(node.props.class || '').split(' ').includes('unit-task-section')).map(node => node.props['data-number']), [1, 2, 3, 4, 5]);
  for (const body of walk(f.host).filter(node => node.props.id?.startsWith('preparation-body-'))) { assert.match(textOf(body), /虚构公司a/); assert.match(textOf(body), /虚构公司b/); }
  assert.equal(walk(f.host).filter(node => Object.hasOwn(node.props, 'aria-expanded')).length, 0);
  assert.doesNotMatch(textOf(f.host), /显示已完成的事项/);
});

test('schedule links carry one authorized company and the complete monthly return scope', async t => {
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const f = mountGuide(t, ids.map(id => company(id, [step('attendance')]))); await flush();
  const links = () => walk(f.host).filter(node => node.type === 'a' && textOf(node) === '月度排班');
  assert.equal(links().length, 2);
  for (const [index, node] of links().entries()) {
    assert.equal(node.props.target, '_blank');
    assert.equal(node.props.rel, 'noopener noreferrer');
    assert.deepEqual(node.props.to, { path: '/payroll/schedules', query: { subjectId: ids[index], month: '2026-10',
      originStage: 'prepare', originMonth: '2026-10', originSubjects: ids.join(',') } });
  }
  f.props.companies[0].subject.capabilities = ['payroll_edit']; await flush();
  assert.deepEqual(links().map(node => node.props.to.query.subjectId), [ids[1]]);
  f.props.companies[1].state = 'error'; await flush();
  assert.equal(links().length, 0, 'a failed read cannot reuse a previous schedule link');
  f.props.companies[1].state = 'ready';
  f.props.companies[1].summary.subjectId = ids[0]; await flush();
  assert.equal(links().length, 0, 'a mismatched summary cannot link to another company');
  f.props.companies[1].summary.subjectId = ids[1]; await flush();
  assert.equal(links().length, 1);
  f.props.suspended = true; await flush(); assert.equal(links().length, 0);
});

test('source task events are rechecked after link removal and suspension', async t => {
  const f = mountGuide(t, [company('a', [step('roster')])]); await flush();
  const original = button(f.host, '打开原办理入口'); original.props.onClick(); assert.equal(f.events.length, 1); assert.equal(f.events[0][1].key, 'roster');
  assert.equal(original.props.title, '在新标签页打开');
  f.props.companies = [company('a', [step('roster', 'pending', { to: null })])]; await flush();
  original.props.onClick(); assert.equal(f.events.length, 1);
  f.props.companies = [company('a', [step('roster')])]; await flush(); f.props.suspended = true; await flush();
  original.props.onClick(); assert.equal(f.events.length, 1); assert.doesNotMatch(textOf(f.host), /虚构经办人/);
});

test('progress counts companies once and distinguishes waiting, missing access and unread states', () => {
  const { preparationNextState } = load();
  const ok = preparationReady('a');
  const waiting = preparationReady('b', step('deductions', 'complete', { count: 0 }), step('parameters', 'waiting', { count: 1 }));
  const view = preparationReady('c');
  view.subject.capabilities = ['payroll_view'];
  const problem = { ...preparationReady('d'), state: 'error' };
  const result = preparationNextState([ok, waiting, view, problem]);
  assert.equal(result.ready, false);
  assert.equal(result.kind, 'unknown');
  assert.match(result.detail, /1 家已就绪.*1 家待审核.*1 家无核算权限.*1 家待核实.*刷新/);
  assert.equal(preparationNextState([ok]).ready, true);
  assert.equal(preparationNextState([]).ready, false);
  assert.equal(preparationNextState([view]).ready, false);
  const todo = preparationNextState([ok, company('e', [step('roster', 'pending')])]);
  assert.match(todo.detail, /1 家已就绪.*1 家待准备/);
  assert.equal(todo.ready, false);
});

test('the preparation checklist leaves stage navigation to the workspace', async t => {
  const f = mountGuide(t, [preparationReady()]); await flush();
  assert.equal(button(f.host, '下一步：工资总表'), undefined);
  assert.equal(walk(f.host).filter(node => String(node.props.class || '').split(' ').includes('unit-task-section')).length, 5);
});

test('two fully prepared companies show their rows directly and completed entries only offer views', async t => {
  const f = mountGuide(t, [preparationReady('c'), preparationReady('d')]); await flush();
  assert.match(textOf(f.host), /已完成/); assert.doesNotMatch(textOf(f.host), /无需重复|无需重填|需要你处理/); assert.equal(walk(f.host).filter(node => node.props.id?.startsWith('preparation-body-')).length, 4);
  const body = walk(f.host).find(node => node.props.id === 'preparation-body-roster'); assert.ok(body);
  assert.match(textOf(body), /已完成/); assert.equal(button(body, '打开原办理入口'), undefined); assert.ok(button(body, '查看发薪名单'));
  assert.doesNotMatch(textOf(body), /需要你处理|保存草稿后点|准备什么：|无需重复/);
});
test('an undated company receives only its row-level real record action, never a next-stage event', async t => {
  const undated = preparationReady('a', step('deductions', 'pending', { count: null, detail: '先核实实际发放日，再维护对应扣缴及期初资料' }), step('parameters', 'unavailable', { count: null, detail: '实际发放日未核定，扣缴资料待核对，不能确认本月资料审核完成' }));
  const f = mountGuide(t, [undated]); await flush();
  const action = button(f.host, '核对发薪日'); assert.ok(action); assert.equal(button(f.host, '下一步：工资总表'), undefined);
  assert.equal(action.props.title, '在新标签页打开');
  action.props.onClick(); assert.equal(f.events.length, 1); assert.equal(f.events[0][0], 'open'); assert.equal(f.events[0][1].key, 'calculation');
  assert.match(textOf(f.host), /先新建核算批次，再点「核算」填写发薪日。扣缴资料按同一天核对/);
  f.props.companies[0].summary.steps.find(row => row.key === 'attendance').status = 'blocked'; await flush(); action.props.onClick();
  assert.equal(f.events.length, 1); assert.equal(button(f.host, '核对发薪日'), undefined);
});

test('supervisor wait names remain accurate and completed review does not claim materials are ready', async t => {
  const f = mountGuide(t, [company('a', [step('parameters', 'waiting', { handler: '虚构直属主管', detail: '2份资料等待主管审核' })]), company('b', [step('parameters', 'complete', { count: 0, handler: null })])]); await flush();
  assert.match(textOf(f.host), /等待：虚构直属主管/); assert.match(textOf(f.host), /当前无待审/);
  const guide = walk(f.host).find(node => node.type === 'button' && node.props['aria-label'] === '提交资料与主管审核办理说明'); assert.ok(guide); guide.props.onClick(); await flush();
  assert.equal(button(f.host, '查看审核记录').props.title, '在新标签页打开'); assert.equal(guide.props.title, undefined);
  const dialog = walk(f.host).find(node => node.props.role === 'dialog'); assert.ok(dialog);
  assert.match(textOf(dialog), /当前无待审仅表示没有待审单/); assert.match(textOf(dialog), /资料是否齐全看清单.*工资最终审批另行办理/);
});

test('extended preparation instructions open in one guide drawer and close when the scope is suspended', async t => {
  const f = mountGuide(t, [company('a', [step('roster')]), preparationReady('b')]); await flush();
  assert.doesNotMatch(textOf(f.host), /保存草稿后点/);
  const open = walk(f.host).find(node => node.type === 'button' && node.props['aria-label'] === '核对发薪名单办理说明'); assert.ok(open); open.props.onClick(); await flush();
  const dialogs = walk(f.host).filter(node => node.props.role === 'dialog'); assert.equal(dialogs.length, 1); assert.equal(dialogs[0].props['aria-label'], '核对发薪名单办理说明'); assert.match(textOf(dialogs[0]), /所属公司和任职日期.*核对员工档案.*刷新名单/);
  assert.match(textOf(dialogs[0]), /按公司选择待办/); assert.doesNotMatch(textOf(dialogs[0]), /无需重复|无需重填|需要你处理/);
  f.props.suspended = true; await flush(); assert.equal(walk(f.host).filter(node => node.props.role === 'dialog').length, 0);
});

test('empty, loading and suspended scopes never render numeric zero counts as known progress', async t => {
  const f = mountGuide(t, []); await flush();
  const countNodes = () => walk(f.host).filter(node => node.props['data-testid'] === 'unit-task-counts');
  assert.equal(countNodes().length, 0);
  f.props.companies = [{ ...company('a', [step('roster')]), state: 'loading' }]; await flush(); assert.equal(countNodes().length, 0); assert.match(textOf(f.host), /正在读取/);
  f.props.companies = [company('a', [step('roster')])]; await flush(); assert.ok(countNodes().length > 0);
  f.props.suspended = true; await flush(); assert.equal(countNodes().length, 0); assert.doesNotMatch(textOf(f.host), /虚构经办人/);
});

test('an empty scope and a read failure cannot display previous actionable company data', async t => {
  const f = mountGuide(t, []); await flush(); assert.match(textOf(f.host), /请先选择已获授权/); assert.equal(button(f.host, '打开原办理入口'), undefined);
  f.props.companies = [{ ...company('a', [step('roster')]), state: 'error', error: '本次连接失败' }]; await flush();
  assert.match(textOf(f.host), /本次连接失败/); assert.doesNotMatch(textOf(f.host), /虚构经办人/); assert.equal(button(f.host, '打开原办理入口'), undefined);
});

test('only an actionable roster counts while the three dependent topics wait, including a mixed company scope', () => {
  const { preparationPrimary, preparationCompanyState, preparationGroup, currentPreparationTask } = load();
  const first = company('a', [step('roster', 'pending'), step('standards'), step('deductions'), step('attendance', 'blocked', {detail:'等待；补卡与封账截止：时间待定'})]);
  const second = company('b', [step('roster', 'complete'), step('standards'), step('deductions'), step('attendance')]);
  first.summary.roster.included = 0;
  assert.equal(preparationPrimary([second, first]).key, 'roster');
  for (const key of ['standards', 'deductions', 'attendance']) {
    const row = preparationCompanyState(first, key);
    assert.equal(row.canAct, false); assert.equal(row.item, null); assert.equal(row.statusLabel, '等名单确认');
    assert.equal(row.handler, ''); assert.equal(row.countText, '');
    assert.equal(preparationGroup([first, second], key).counts.pending, 1);
    const previous = preparationCompanyState(second, key).item;
    assert.equal(currentPreparationTask([{...first,subject:second.subject,summary:{...first.summary,subjectId:'b'}}], previous, false), undefined);
  }
  assert.match(preparationCompanyState(first, 'attendance').detail, /补卡与封账截止/);
  first.summary.roster.included = 1; first.summary.steps[0].status = 'blocked';
  assert.equal(preparationCompanyState(first, 'standards').decision, 'waiting');
  first.summary.steps[0].status = 'pending';
  first.summary.steps[0].detail = '1名候选待核对，不作为本主体阻断；未定归属不会自动纳入计薪';
  assert.equal(preparationCompanyState(first, 'standards').canAct, true);
});

test('a real review remains actionable and missing permission topics are condensed for supervisors', async t => {
  const review = step('parameters', 'pending');
  const supervisor = company('a', [review]); supervisor.subject.capabilities = ['payroll_parameter_review'];
  const f = mountGuide(t, [supervisor]); await flush();
  assert.equal(walk(f.host).filter(node => node.props.class === 'unit-task-section').length, 1);
  assert.match(textOf(f.host), /无查看权限.*核对发薪名单.*公司规则、工资标准与绩效/);
  assert.equal((textOf(f.host).match(/虚构公司a/g) || []).length, 1);
  assert.equal(load().preparationPrimary([supervisor]).key, 'parameters');
  supervisor.summary.steps.push(step('roster', 'blocked'));
  assert.equal(load().preparationCompanyState(supervisor, 'parameters').canAct, true);
});

test('an undated review opens the authorized calculation record and never a blank review list or duplicate task', async t => {
  const { preparationCompanyState, preparationGroup, preparationPrimary } = load();
  const undated = preparationReady('a', step('deductions', 'pending', { count: null, detail: '先核实实际发放日，再维护对应扣缴及期初资料',
    to: { path: '/payroll/deductions', query: {}, label: '维护扣缴资料' } }),
    step('parameters', 'unavailable', { count: null, detail: '实际发放日未核定，扣缴资料待核对，不能确认本月资料审核完成' }));
  const f = mountGuide(t, [undated]); await flush();
  assert.equal(preparationPrimary([undated]).key, 'calculation'); assert.equal(preparationPrimary([undated]).to.label, '核对发薪日');
  assert.equal(preparationGroup([undated], 'deductions').counts.pending, 1);
  assert.equal(preparationGroup([undated], 'parameters').counts.pending, 0);
  const review = walk(f.host).find(node => node.props['data-testid'] === 'preparation-review');
  assert.equal(button(review, '查看审核记录'), undefined);
  const openDate = button(review, '核对发薪日'); openDate.props.onClick(); assert.equal(f.events[0][1].to.path, '/payroll/batches');
  button(f.host, '查看扣缴资料').props.onClick(); assert.equal(f.events[1][1].to.path, '/payroll/deductions');
  f.props.companies[0].subject.capabilities = ['payroll_parameter_review']; await flush();
  openDate.props.onClick(); assert.equal(f.events.length, 2); assert.equal(button(f.host, '核对发薪日'), undefined);
  const restricted = preparationCompanyState(f.props.companies[0], 'parameters');
  assert.equal(restricted.item, null); assert.equal(restricted.canAct, false);
  f.props.companies[0].subject.capabilities = ['payroll_edit'];
  f.props.companies[0].summary.roster.included = 0; await flush();
  assert.equal(preparationCompanyState(f.props.companies[0], 'parameters').statusLabel, '等名单确认');
});
