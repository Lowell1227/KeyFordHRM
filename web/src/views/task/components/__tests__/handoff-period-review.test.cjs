const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { createRouter, createMemoryHistory, RouterView, useRoute } = require('vue-router');
const { parse, compileScript } = require('@vue/compiler-sfc');

const root = path.resolve(__dirname, '../../../..');
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
function unloadEvent() {
  const event = new Event('beforeunload', { cancelable: true });
  Object.defineProperty(event, 'returnValue', { value: '', writable: true });
  return event;
}
global.window = new EventTarget();
const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });

function load(file, dependencies) {
  const loaded = new Module(file, module);
  loaded.paths = Module._nodeModulePaths(path.dirname(file));
  const original = loaded.require.bind(loaded);
  loaded.require = id => id in dependencies ? dependencies[id] : id.endsWith('.vue') ? {}
    : id.startsWith('@/') ? load(path.join(root, id.slice(2) + '.ts'), dependencies)
      : id.startsWith('.') ? load(path.resolve(path.dirname(file), id + '.ts'), dependencies) : original(id);
  const text = fs.readFileSync(file, 'utf8');
  const parsed = file.endsWith('.vue') ? parse(text) : null;
  if (parsed) assert.deepEqual(parsed.errors, [], `${file}: SFC must parse`);
  const source = parsed ? compileScript(parsed.descriptor, { id: file }).content : text;
  loaded._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
  return loaded.exports;
}

function review(periodId = 'fictional-october', taskId = 'fictional-task', role = 'employee') {
  return {
    period: { id: periodId, taskId, periodKey: periodId, periodType: 'month', status: role === 'manager' ? 'manager_scoring' : 'self_eval',
      periodStart: '2037-01-01', periodEnd: '2000-01-31', selfEvalDueAt: '2037-02-01', managerDueAt: '2037-02-02',
      employeeSubmittedAt: role === 'manager' ? '2037-01-31' : null, managerSubmittedAt: null,
      draftVersion: 0, selfGrade: 'B', managerGrade: 'B', selfScoreTotal: 80, managerScoreTotal: null, attachments: [] },
    permissions: { viewerRole: role, canEditEmployee: role === 'employee', canEditManager: role === 'manager' },
    context: { cycleName: '虚构周期', employeeName: '虚构员工', statusLabel: '待填写' },
    indicators: [{ indicatorVersionItemId: 'fictional-indicator', name: '虚构指标', weight: 1, isScoreRequired: true,
      progress: null, healthStatus: null, employeeComment: '', selfScore: 80, managerScore: 80, managerComment: '', history: [], attachments: [], alignedObjectives: [] }],
  };
}

async function workspace(t, role, options = {}) {
  const prompts = [], warnings = [], reads = [], writes = [];
  let permit = false, pendingSave, current;
  const deferred = () => new Promise((resolve, reject) => { pendingSave = { resolve, reject }; });
  const api = {
    findOne: async id => {
      reads.push(id);
      if (options.deniedReload && reads.length > 1) throw { response: { status: 403 } };
      return review(id, current?.props.taskId || 'fictional-task', role);
    },
    [role === 'employee' ? 'saveEmployeeDraft' : 'saveManagerDraft']: async (id, body) => {
      writes.push({ id, body });
      if (options.deferred) return deferred();
      if (options.denied) throw { response: { status: 403 } };
      return { draftVersion: 1 };
    },
    [role === 'employee' ? 'submitEmployeeReview' : 'submitManagerReview']: async () => deferred(),
    returnManagerReview: async () => deferred(),
  };
  const dependencies = {
    'element-plus': { ElMessage: { success() {}, error() {}, warning: value => warnings.push(value) },
      ElMessageBox: { confirm: async (...args) => { prompts.push(args); if (!permit) throw 'cancel'; }, prompt: async () => ({ value: '虚构退回说明' }) } },
    '@/api/period-reviews.api': { periodReviewsApi: api },
    '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'fictional-actor' } }) },
    '@/api/performance-lifecycle.api': { performanceLifecycleApi: { detail: async () => ({ lifecycleStatus: 'active' }) } },
  };
  const file = path.join(root, 'views/task/components', role === 'employee' ? 'EmployeePeriodReviewWorkspace.vue' : 'ManagerPeriodReviewWorkspace.vue');
  const component = load(file, dependencies).default;
  const routed = { setup() {
    const route = useRoute();
    const props = vue.reactive({ periodId: String(route.params.periodId), taskId: String(route.params.id), readOnly: false });
    vue.watch(() => [route.params.id, route.params.periodId], () => { props.taskId = String(route.params.id); props.periodId = String(route.params.periodId); });
    const state = component.setup(props, { expose() {}, emit() {} });
    current = { state, props };
    return () => null;
  } };
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/tasks/:id/periods/:periodId', component: routed }, { path: '/tasks', component: { render: () => null } },
  ] });
  const app = renderer.createApp({ render: () => vue.h(RouterView) }); app.use(router);
  await router.push('/tasks/fictional-task/periods/fictional-october'); await router.isReady(); app.mount({});
  t.after(() => app.unmount()); await flush();
  return { router, state: current.state, prompts, reads, writes, warnings, allow: () => { permit = true; }, pending: () => pendingSave };
}

for (const role of ['employee', 'manager']) {
  const field = role === 'employee' ? 'employeeComment' : 'managerComment';
  test(`${role}: cancel month/employee/list navigation preserves context and draft; discard permits reload`, async t => {
    const v = await workspace(t, role), original = v.router.currentRoute.value.fullPath;
    v.state.formItems[0][field] = '尚未保存';
    for (const to of ['/tasks/fictional-task/periods/fictional-november', '/tasks/other-task/periods/other-period', '/tasks']) {
      await v.router.push(to); await flush();
      assert.equal(v.router.currentRoute.value.fullPath, original, 'cancel must abort navigation before replacing form');
      assert.equal(v.state.formItems[0][field], '尚未保存');
      assert.deepEqual(v.reads, ['fictional-october']);
    }
    v.allow(); await v.router.push('/tasks/fictional-task/periods/fictional-november'); await flush();
    assert.equal(v.state.formItems[0][field], ''); assert.equal(v.state.detail.value.period.id, 'fictional-november');
  });
  test(`${role}: save in progress blocks leaving; completed save allows leaving without discard`, async t => {
    const v = await workspace(t, role, { deferred: true }), original = v.router.currentRoute.value.fullPath;
    v.state.formItems[0][field] = '提交保存的内容'; const saving = v.state.saveDraft();
    await v.router.push('/tasks'); assert.equal(v.router.currentRoute.value.fullPath, original, 'in-flight save cannot leave');
    v.pending().resolve({ draftVersion: 1 }); await saving;
    await v.router.push('/tasks'); assert.equal(v.router.currentRoute.value.path, '/tasks'); assert.equal(v.prompts.length, 0);
  });
  test(`${role}: editing during save retains a dirty draft after the older snapshot is saved`, async t => {
    const v = await workspace(t, role, { deferred: true }), original = v.router.currentRoute.value.fullPath;
    v.state.formItems[0][field] = '先前内容'; const saving = v.state.saveDraft();
    v.state.formItems[0][field] = '保存期间的新输入'; v.pending().resolve({ draftVersion: 1 }); await saving;
    await v.router.push('/tasks'); assert.equal(v.router.currentRoute.value.fullPath, original);
    assert.equal(v.state.formItems[0][field], '保存期间的新输入');
  });
  test(`${role}: submit in progress blocks navigation, successful submit does not report unsaved`, async t => {
    const v = await workspace(t, role), original = v.router.currentRoute.value.fullPath;
    v.state.formItems[0][field] = '待提交'; const submitting = v.state.submitReview();
    await v.router.push('/tasks'); assert.equal(v.router.currentRoute.value.fullPath, original);
    v.pending().resolve({ draftVersion: 1, status: 'completed' }); await submitting;
    await v.router.push('/tasks'); assert.equal(v.router.currentRoute.value.path, '/tasks'); assert.equal(v.prompts.length, 0);
  });
  test(`${role}: submit locks editing, but a draft save keeps editing enabled`, async t => {
    const v = await workspace(t, role, { deferred: true });
    const saving = v.state.saveDraft(); assert.equal(Boolean(v.state.formDisabled?.value), false);
    v.pending().resolve({ draftVersion: 1 }); await saving;
    const submitting = v.state.submitReview();
    assert.equal(Boolean(v.state.formDisabled?.value), true, 'the form must lock while the submit request is pending');
    v.pending().resolve({ draftVersion: 2, status: 'completed' }); await submitting;
  });
  test(`${role}: a 403 freezes writes and preserves input under leave protection`, async t => {
    const v = await workspace(t, role, { denied: true }), original = v.router.currentRoute.value.fullPath;
    v.state.formItems[0][field] = '权限失效前填写'; await v.state.saveDraft();
    assert.equal(v.state.writeBlocked.value, true); await v.state.saveDraft(); assert.equal(v.writes.length, 1);
    await v.router.push('/tasks'); assert.equal(v.router.currentRoute.value.fullPath, original); assert.equal(v.state.formItems[0][field], '权限失效前填写');
  });
  test(`${role}: browser unload protects dirty input but not a clean saved form`, async t => {
    const v = await workspace(t, role);
    const before = unloadEvent(); window.dispatchEvent(before); assert.equal(before.defaultPrevented, false);
    v.state.formItems[0][field] = '刷新前输入'; const dirty = unloadEvent(); window.dispatchEvent(dirty); assert.equal(dirty.defaultPrevented, true);
    await v.state.saveDraft(); const saved = unloadEvent(); window.dispatchEvent(saved); assert.equal(saved.defaultPrevented, false);
  });
  test(`${role}: browser back cancellation restores the prior route without replacing input`, async t => {
    const v = await workspace(t, role);
    await v.router.push('/tasks/fictional-task/periods/fictional-november'); await flush();
    const original = v.router.currentRoute.value.fullPath;
    v.state.formItems[0][field] = '浏览器返回前的输入'; v.router.back(); await flush(); await flush();
    assert.equal(v.router.currentRoute.value.fullPath, original); assert.equal(v.state.formItems[0][field], '浏览器返回前的输入');
  });
  test(`${role}: a denied reload blocks saving retained data rather than exposing the stale form`, async t => {
    const v = await workspace(t, role, { deniedReload: true });
    v.state.formItems[0][field] = '重新读取前的输入'; await v.state.loadReview();
    assert.equal(v.state.writeBlocked.value, true); assert.ok(v.state.error.value);
    await v.state.saveDraft(); assert.equal(v.writes.length, 0); assert.equal(v.state.formItems[0][field], '重新读取前的输入');
  });
}

test('manager: return locks editing until the request and its reload finish', async t => {
  const v = await workspace(t, 'manager');
  const returning = v.state.returnReview(); await flush();
  assert.equal(Boolean(v.state.formDisabled?.value), true, 'return cannot accept input that its reload will discard');
  v.pending().resolve({ draftVersion: 1 }); await returning;
  assert.equal(Boolean(v.state.formDisabled?.value), false);
});

async function realTaskList(t) {
  const requests = [], cycleReads = [];
  let listState, childState, permit = false;
  const auth = vue.reactive({ user: { id: 'fictional-manager', sysRole: 'employee', hrCapabilities: [] }, isManager: true });
  const item = { id: 'fictional-task', cycleId: 'fictional-cycle', cycleName: '虚构周期', employeeId: 'fictional-employee',
    employeeName: '虚构员工', managerId: 'fictional-manager', stageState: 'pending', status: 'manager_scoring',
    periodReview: { id: 'fictional-october', periodKey: '2037-10', status: 'manager_scoring' } };
  const dependencies = {
    'element-plus': { ElMessage: { success() {}, error() {}, warning() {} }, ElMessageBox: { confirm: async () => { if (!permit) throw 'cancel'; } } },
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/composables/useGoalChangeEntry': { useGoalChangeEntry: () => vue.ref(false) },
    '@/composables/useVisibleRefresh': { useVisibleRefresh() {} },
    '@/api/goal-plans.api': { canMonitorGoals: () => false, goalPlansApi: { findAll: async () => ({ items: [], total: 0 }) } },
    '@/api/cycles.api': { cyclesApi: { findMine: async () => { cycleReads.push(true); return [{ id: 'fictional-cycle', startDate: '2037-01-01', endDate: '2037-12-31' }]; } } },
    '@/api/users.api': { usersApi: { getSubordinates: async () => [] } },
    '@/api/tasks.api': { tasksApi: {
      findMine: async () => ({ items: [], total: 0 }),
      findTeam: async query => { requests.push(query); return { items: [{ ...item }], total: 1, page: query.page, pageSize: query.pageSize,
        counts: { all: 1, pending: 1, completed: 0, notStarted: 0, exempted: 0 }, facets: { departments: [], employees: [] } }; },
    } },
    '@/api/period-reviews.api': { periodReviewsApi: { findOne: async id => review(id, 'fictional-task', 'manager'), saveManagerDraft: async () => ({ draftVersion: 1 }) } },
    '@/api/performance-lifecycle.api': { performanceLifecycleApi: { detail: async () => ({ lifecycleStatus: 'active' }) } },
  };
  const parent = load(path.join(root, 'views/task/TaskListView.vue'), dependencies).default;
  const child = load(path.join(root, 'views/task/components/ManagerPeriodReviewWorkspace.vue'), dependencies).default;
  const childComponent = { props: ['taskId', 'periodId'], setup(props) {
    childState = child.setup(props, { expose() {}, emit() {} }); return () => null;
  } };
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/tasks', component: { setup() {
      // Run the real TaskList setup, watchers and route hooks, with only its DOM replaced.
      listState = parent.setup({}, { expose() {} });
      return () => !listState.goalView.value && listState.selectedTeamTask.value ? vue.h(childComponent, {
        taskId: listState.selectedTeamTask.value.id, periodId: listState.selectedManagerPeriodId.value,
      }) : null;
    } } },
    { path: '/other', component: { render: () => null } },
  ] });
  const app = renderer.createApp({ render: () => vue.h(RouterView) }); app.use(router);
  await router.push('/tasks?scope=team&stage=manager-eval&cycleId=fictional-cycle&taskId=fictional-task&periodId=fictional-october');
  await router.isReady(); app.mount({}); t.after(() => app.unmount());
  for (let i = 0; i < 4; i++) await flush();
  assert.ok(childState?.detail.value, 'the actual TaskList must initialize and mount its monthly review');
  return { router, state: listState, child: () => childState, requests, cycleReads, allow: () => { permit = true; } };
}

for (const target of ['leave', 'goalView']) {
  test(`real TaskList: cancel ${target} keeps filter loading live after saving the protected month`, async t => {
    const v = await realTaskList(t), original = v.router.currentRoute.value.fullPath;
    v.child().formItems[0].managerComment = '列表中的未保存评价';
    await v.router.push(target === 'leave' ? '/other' : { path: '/tasks', query: { ...v.router.currentRoute.value.query, goalView: 'review' } });
    await flush(); assert.equal(v.router.currentRoute.value.fullPath, original);
    assert.equal(v.child().formItems[0].managerComment, '列表中的未保存评价');
    await v.child().saveDraft();
    const before = v.requests.length;
    await v.router.push({ path: '/tasks', query: { ...v.router.currentRoute.value.query, keyword: 'after-cancel' } });
    await flush(); await flush();
    assert.ok(v.requests.slice(before).some(query => query.keyword === 'after-cancel'), 'cancelled navigation must not disable the real TaskList filter watcher');
  });
}
test('real TaskList: a successful goalView switch invalidates and returning initializes the task workspace again', async t => {
  const v = await realTaskList(t), query = { ...v.router.currentRoute.value.query };
  await v.router.push({ path: '/tasks', query: { ...query, goalView: 'review' } }); await flush();
  const before = v.cycleReads.length;
  await v.router.push({ path: '/tasks', query });
  for (let i = 0; i < 4; i++) await flush();
  assert.ok(v.cycleReads.length > before); assert.ok(v.child().detail.value);
});

async function entry(t, { denied = false } = {}) {
  let state, attempts = 0; const reads = [], taskReads = [];
  const component = load(path.join(root, 'views/task/PeriodReviewEntryView.vue'), {
    '@/api/period-reviews.api': { periodReviewsApi: { findOne: async id => {
      reads.push(id); attempts++;
      if (denied || attempts === 1) throw { response: { status: denied ? 403 : 503, data: { message: denied ? '无权访问' : '暂时不可用' } } };
      return review(id, 'fictional-task', 'manager');
    } } },
    '@/api/tasks.api': { tasksApi: { findOne: async id => { taskReads.push(id); return { id, cycleId: 'fictional-cycle', managerId: 'fictional-manager' }; } } },
    '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'fictional-manager' } }) },
  }).default;
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/tasks/:id/periods/:periodId', component: { setup() { state = component.setup({}, { expose() {} }); return () => null; } } },
    { path: '/tasks', component: { render: () => null } },
  ] });
  const app = renderer.createApp({ render: () => vue.h(RouterView) }); app.use(router);
  await router.push('/tasks/fictional-task/periods/fictional-october'); await router.isReady(); app.mount({}); t.after(() => app.unmount()); await flush();
  return { state, router, reads, taskReads };
}
test('DingTalk entry: 503 is retryable in place for the same task/month and manager returns to the same cycle scoring queue', async t => {
  const v = await entry(t); assert.equal(v.state.detail.value, null); assert.equal(Boolean(v.state.canRetry?.value), true, 'temporary failure must expose an in-place retry');
  await v.state.load(); assert.equal(v.state.detail.value.period.id, 'fictional-october');
  assert.deepEqual(v.reads, ['fictional-october', 'fictional-october']); assert.ok(v.taskReads.length >= 1);
  await v.state.goBack(); assert.equal(v.router.currentRoute.value.path, '/tasks');
  assert.deepEqual(v.router.currentRoute.value.query, { scope: 'team', stage: 'manager-eval', cycleId: 'fictional-cycle' });
});
test('DingTalk entry: returning immediately after the first 503 still restores the task cycle scoring queue', async t => {
  const v = await entry(t);
  await v.state.goBack();
  assert.deepEqual(v.router.currentRoute.value.query, { scope: 'team', stage: 'manager-eval', cycleId: 'fictional-cycle' });
});
test('DingTalk entry: 403 never mounts a review or reads task context as a workaround', async t => {
  const v = await entry(t, { denied: true }); assert.equal(v.state.detail.value, null);
  assert.equal(Boolean(v.state.canRetry?.value), false); assert.deepEqual(v.taskReads, []);
});
