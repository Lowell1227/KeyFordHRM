const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');

const root = path.resolve(__dirname, '../src');
const directory = [
  { id: 'position-a', name: 'Current title A', jobFamily: 'Current family A', isActive: true },
  { id: 'position-b', name: 'Current title B', jobFamily: null, isActive: true },
];

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function load(filename, dependencies, source = fs.readFileSync(filename, 'utf8')) {
  const loaded = new Module(filename, module);
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = id => {
    if (id in dependencies) return dependencies[id];
    if (id.endsWith('.vue')) return {};
    if (id.startsWith('@/')) return load(path.join(root, `${id.slice(2)}.ts`), dependencies);
    if (id.startsWith('.')) return load(path.resolve(path.dirname(filename), `${id}.ts`), dependencies);
    return originalRequire(id);
  };
  loaded._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
  return loaded.exports;
}

const renderer = vue.createRenderer({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {},
  parentNode: () => null, nextSibling: () => null,
});

test('resignation keeps actual last working day separate from agreed payroll leave date', async t => {
  let sent;
  const { state } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'resignation' }, {
    createEmployment: async (_, body) => { sent = body; return { id: 'two-date-request', profileReviewStatus: 'pending' }; },
  });
  Object.assign(state.form, { lastWorkingDate: '2037-12-15', leaveDate: '2037-12-30', reason: '虚构日期验收' });
  await settle();
  assert.equal(state.resignationDisableDate.value, '2037-12-16');
  assert.match(state.resignationEffectiveDescription.value, /2037-12-31/);
  await state.submit();
  assert.equal(sent.lastWorkingDate, '2037-12-15');
  assert.equal(sent.leaveDate, '2037-12-30');
  assert.equal(sent.effectiveFrom, '2037-12-30');
});

test('resignation missing or reversed dates stays editable and valid retry submits both values', async t => {
  let submissions = 0;
  const { state } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'resignation' }, {
    createEmployment: async () => { submissions++; return { id: 'two-date-retry', profileReviewStatus: 'pending' }; },
  });
  Object.assign(state.form, { lastWorkingDate: '', leaveDate: '2037-12-30', reason: '虚构日期验收' });
  await state.submit(); assert.equal(submissions, 0); assert.equal(state.fieldErrors.value.lastWorkingDate, '请选择最后工作日');
  state.form.lastWorkingDate = '2037-12-31';
  await state.submit(); assert.equal(submissions, 0); assert.match(state.fieldErrors.value.lastWorkingDate, /不得晚于离职日期/);
  state.form.lastWorkingDate = '2037-12-15';
  await state.submit(); assert.equal(submissions, 1);
});

test('legacy pending resignation requires an actual day and revises the original version rather than creating another request', async t => {
  const fixture = archive(); fixture.latestResignationReview = { id: 'legacy-resignation', requestVersion: 7, profileReviewStatus: 'pending',
    proposedValue: { employee: { leaveDate: '2037-12-30', reason: '' } } };
  let sent;
  const { state } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: fixture, mode: 'resignation' }, {
    reviseResignationDates: async (id, body) => { sent = { id, body }; return { ...fixture.latestResignationReview, requestVersion: 8 }; },
    createEmployment: async () => assert.fail('must revise the original request'),
  });
  assert.equal(state.form.lastWorkingDate, '');
  assert.equal(state.form.leaveDate, '2037-12-30');
  assert.equal(state.resignationReviewLocked.value, false);
  state.form.lastWorkingDate = '2037-12-15'; await state.submit();
  assert.deepEqual(sent, { id: 'legacy-resignation', body: { requestVersion: 7, lastWorkingDate: '2037-12-15', leaveDate: '2037-12-30' } });
});

test('typed pending resignation remains read-only after reopening with two independent dates', async t => {
  const fixture = archive(); fixture.latestResignationReview = { id: 'typed-resignation', requestVersion: 2, profileReviewStatus: 'pending',
    proposedValue: { employee: { lastWorkingDate: '2037-12-15', leaveDate: '2037-12-30', reason: '已提交' } } };
  const { state } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: fixture, mode: 'resignation' });
  assert.equal(state.form.lastWorkingDate, '2037-12-15');
  assert.equal(state.form.leaveDate, '2037-12-30');
  assert.equal(state.resignationReviewLocked.value, true);
  assert.equal(state.resignationDisableDate.value, '2037-12-16');
});

test('returned resignation can correct its reason and resubmit through the existing full request path', async t => {
  const fixture = archive(); fixture.latestResignationReview = { id: 'returned-resignation', requestVersion: 2, profileReviewStatus: 'rejected',
    proposedValue: { employee: { lastWorkingDate: '2037-12-15', leaveDate: '2037-12-30', reason: '' } } };
  let sent;
  const { state } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: fixture, mode: 'resignation' }, {
    createEmployment: async (_, body) => { sent = body; return { id: 'resubmitted-resignation', profileReviewStatus: 'pending' }; },
    reviseResignationDates: async () => assert.fail('returned request must retain full correction path'),
  });
  state.form.reason = '补充核实后的离职原因'; await state.submit();
  assert.equal(sent.reason, '补充核实后的离职原因'); assert.equal(sent.lastWorkingDate, '2037-12-15'); assert.equal(sent.leaveDate, '2037-12-30');
});

async function settle() {
  await vue.nextTick();
  await new Promise(resolve => setImmediate(resolve));
}

// Exercise real component setup and Vue scheduling; only HTTP and UI rendering are replaced.
async function mount(t, name, input, api = {}, positions = async () => directory, confirm = async () => {}) {
  const filename = path.join(root, 'views/admin/components', name);
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'));
  const events = [], messages = [], calls = [];
  const component = load(filename, {
    '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'fictional-editor', sysRole: 'hr' } }) },
    '@/api/upload.api': { uploadApi: {} },
    '@/api/positions.api': { positionsApi: { findAll: positions } },
    '@/api/employee-archives.api': { employeeArchivesApi: {
      createEmployee: async body => { calls.push(body); return { id: 'new-hire-request' }; },
      saveEmployeeCreateDraft: async () => ({ id: 'saved-draft', requestVersion: 2 }),
      ...api,
    } },
    'element-plus': {
      ElMessage: Object.fromEntries(['success', 'warning', 'error', 'info'].map(kind => [kind, value => messages.push([kind, value])])),
      ElMessageBox: { confirm },
    },
  }, compileScript(descriptor, { id: name }).content).default;
  const props = vue.reactive({ modelValue: false, departments: [], ...input });
  let state;
  const app = renderer.createApp({ setup() {
    state = component.setup(props, { emit: (...args) => events.push(args), expose() {} });
    return () => null;
  } });
  app.mount({});
  let mounted = true;
  const unmount = () => { if (mounted) { mounted = false; app.unmount(); } };
  t.after(unmount);
  await settle();
  props.modelValue = true;
  await settle();
  return { state, props, events, messages, calls, unmount };
}

function draft(overrides = {}) {
  return {
    id: 'draft-a', sourceType: 'manual_employee_create', intakeType: 'new_hire',
    userId: null, recordStatus: 'draft', profileReviewStatus: 'pending', requestVersion: 1,
    baseValue: {}, proposedValue: {
      employee: {
        name: 'Fictional new hire', company: 'fuede', companyText: 'Fictional company',
        deptId: 'fixture-dept', positionId: 'position-a', position: 'Stored old title', jobFamily: 'Stored old family',
        entryDate: '2026-11-14', effectiveFrom: '2026-11-14', employmentType: 'full_time', employeeStatus: 'probation',
      }, profile: {}, contracts: [], performance: {},
    }, ...overrides,
  };
}

function archive(id = 'employee-a') {
  const currentEmployment = {
    company: 'fuede', deptId: 'fixture-dept', positionId: 'position-a', position: 'Historical title',
    jobFamily: 'Historical family', effectiveFrom: '2020-01-01', employeeStatus: 'active',
  };
  return { id, name: `Fictional ${id}`, status: 'active', dept: { id: 'fixture-dept' },
    currentEmployment, employmentHistory: [currentEmployment], employeeContracts: [] };
}

test('new-hire automatic regular date follows entry date rather than an older effective date', async t => {
  const opened = await mount(t, 'EmployeeCreateDrawer.vue', {});
  opened.state.form.entryDate = '2037-12-17';
  opened.state.form.effectiveFrom = '2037-12-17';
  await settle();
  assert.equal(opened.state.form.employee.plannedRegularDate, '2038-03-17');
  opened.state.form.entryDate = '2037-12-21';
  await settle();
  assert.equal(opened.state.form.employee.plannedRegularDate, '2038-03-21');
  opened.state.form.employee.probationMonths = 2;
  await settle();
  assert.equal(opened.state.form.employee.plannedRegularDate, '2038-02-21');
});

test('switching only regular-date mode persists even when the date does not change', async t => {
  const restored = draft();
  Object.assign(restored.proposedValue.employee, { entryDate: '2037-12-17', effectiveFrom: '2037-12-17',
    probationMonths: 3, plannedRegularDate: '2038-03-17' });
  restored.proposedValue.draftMeta = { plannedRegularDateMode: 'manual' };
  const writes = [];
  const opened = await mount(t, 'EmployeeCreateDrawer.vue', { draft: restored }, {
    saveEmployeeCreateDraft: async body => { writes.push(body); return { ...restored, requestVersion: 2 }; },
  });
  opened.state.restorePlannedRegularDate();
  await opened.state.persistDraft();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].employee.plannedRegularDate, '2038-03-17');
  assert.equal(writes[0].plannedRegularDateMode, 'auto');
});

test('existing reentry with missing probation months does not invent three months on open', async t => {
  const request = draft({ intakeType: 'reentry', sourceType: 'manual_reentry' });
  Object.assign(request.proposedValue.employee, { effectiveDate: '2037-12-17', probationMonths: null, plannedRegularDate: null });
  request.proposedValue.draftMeta = { plannedRegularDateMode: 'auto' };
  const opened = await mount(t, 'EmployeeReentryDrawer.vue', { employee: { id: 'employee-a', name: 'Fictional' } }, {
    getCurrentReentry: async () => request, getLifecycleProfile: async () => archive(),
  });
  assert.equal(opened.state.form.probationMonths, null);
  assert.equal(opened.state.form.plannedRegularDate, '');
  assert.equal(opened.state.body().probationMonths, null);
});

test('explicit manual regular date survives reopening even when it equals the original automatic date', async t => {
  const restored = draft();
  Object.assign(restored.proposedValue.employee, { entryDate: '2037-12-17', effectiveFrom: '2037-12-17',
    probationMonths: 3, plannedRegularDate: '2038-03-17', actualRegularDate: '2038-04-01' });
  restored.proposedValue.draftMeta = { plannedRegularDateMode: 'manual' };
  const opened = await mount(t, 'EmployeeCreateDrawer.vue', { draft: restored });
  opened.state.form.entryDate = '2037-12-21';
  opened.state.form.effectiveFrom = '2037-12-21';
  await settle();
  assert.equal(opened.state.form.employee.plannedRegularDate, '2038-03-17');
  assert.equal(opened.state.requestBody().plannedRegularDateMode, 'manual');
  opened.state.restorePlannedRegularDate();
  await settle();
  assert.equal(opened.state.form.employee.plannedRegularDate, '2038-03-21');
  assert.equal(opened.state.requestBody().plannedRegularDateMode, 'auto');
  assert.equal(opened.state.form.employee.actualRegularDate, '2038-04-01');
});

test('automatic regular date handles leap-month ends and missing probation months without retaining a stale date', async t => {
  const opened = await mount(t, 'EmployeeCreateDrawer.vue', {});
  opened.state.form.entryDate = '2036-01-31'; opened.state.form.effectiveFrom = '2036-01-31';
  opened.state.form.employee.probationMonths = 1;
  await settle();
  assert.equal(opened.state.form.employee.plannedRegularDate, '2036-02-29');
  opened.state.form.employee.probationMonths = null;
  await settle();
  assert.equal(opened.state.form.employee.plannedRegularDate, '');
  opened.state.form.employee.probationMonths = 0;
  await settle();
  assert.equal(opened.state.form.employee.plannedRegularDate, '2036-01-31');
});

test('reentry regular date responds to probation-month edits and keeps an explicit manual override', async t => {
  const request = draft({ intakeType: 'reentry', sourceType: 'manual_reentry' });
  Object.assign(request.proposedValue.employee, { effectiveDate: '2037-12-17', probationMonths: 3, plannedRegularDate: '2038-03-17' });
  request.proposedValue.draftMeta = { plannedRegularDateMode: 'auto' };
  const opened = await mount(t, 'EmployeeReentryDrawer.vue', { employee: { id: 'employee-a', name: 'Fictional' } }, {
    getCurrentReentry: async () => request, getLifecycleProfile: async () => archive(),
  });
  opened.state.form.probationMonths = 2;
  await settle();
  assert.equal(opened.state.form.plannedRegularDate, '2038-02-17');
  opened.state.form.plannedRegularDate = '2038-04-11'; opened.state.markPlannedRegularDateManual();
  opened.state.form.effectiveDate = '2037-12-21';
  await settle();
  assert.equal(opened.state.form.plannedRegularDate, '2038-04-11');
  assert.equal(opened.state.body().plannedRegularDateMode, 'manual');
  opened.state.restorePlannedRegularDate();
  await settle();
  assert.equal(opened.state.form.plannedRegularDate, '2038-02-21');
});

test('accepted recruitment prefill populates only new onboarding fields and leaves existing drafts authoritative', async t => {
  const input = { initialName: 'Fictional accepted applicant', initialPhone: '13800000000', initialRecruitment: { deptId: 'recruitment-dept', positionId: 'position-b', expectedEntryDate: '2037-01-11' } };
  const fresh = await mount(t, 'EmployeeCreateDrawer.vue', input);
  assert.equal(fresh.state.form.deptId, 'recruitment-dept'); assert.equal(fresh.state.form.positionId, 'position-b'); assert.equal(fresh.state.form.entryDate, '2037-01-11');
  assert.equal(fresh.state.form.company, null); assert.equal(fresh.state.form.name, input.initialName);
  const saved = await mount(t, 'EmployeeCreateDrawer.vue', { ...input, draft: draft() });
  assert.equal(saved.state.form.deptId, 'fixture-dept'); assert.equal(saved.state.form.positionId, 'position-a'); assert.equal(saved.state.form.entryDate, '2026-11-14');
});

function review(id = 'request-a') {
  return { id, profileReviewStatus: 'pending', performanceReviewStatus: 'not_required',
    proposedValue: { employee: { leaveDate: '2026-11-14' } } };
}

function fillEmployment(state, reason = 'Fictional reason') {
  Object.assign(state.form, { effectiveFrom: '2026-11-14', lastWorkingDate: '2026-11-14', leaveDate: '2026-11-14', reason });
}

for (const late of [false, true]) test(`new-hire draft matches the selected directory position when directory is ${late ? 'late' : 'ready'}`, async t => {
  const pending = deferred(), original = draft(), before = structuredClone(original);
  const { state, calls } = await mount(t, 'EmployeeCreateDrawer.vue', { draft: original }, {},
    late ? () => pending.promise : undefined);
  if (late) { pending.resolve(directory); await settle(); }
  assert.equal(state.form.employee.position, 'Current title A');
  assert.equal(state.form.employee.jobFamily, 'Current family A');
  await state.submit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].employee.position, 'Current title A');
  assert.equal(calls[0].employee.jobFamily, 'Current family A');
  assert.deepEqual(original, before, 'never mutate the saved snapshot');
});

test('submitting before the directory arrives waits for visible and submitted position values to agree', async t => {
  const pending = deferred();
  const { state, calls } = await mount(t, 'EmployeeCreateDrawer.vue', { draft: draft() }, {}, () => pending.promise);
  const submitting = state.submit();
  await settle();
  assert.equal(calls.length, 0);
  pending.resolve(directory);
  await submitting;
  assert.equal(calls.length, 1);
  assert.equal(state.form.employee.position, 'Current title A');
  assert.equal(calls[0].employee.position, 'Current title A');
  assert.equal(calls[0].employee.jobFamily, 'Current family A');
});

test('failed directory loading retains input, blocks submission and can be retried', async t => {
  const pending = deferred();
  let loads = 0;
  const { state, calls } = await mount(t, 'EmployeeCreateDrawer.vue', { draft: draft() }, {},
    () => ++loads === 1 ? pending.promise : Promise.resolve(directory));
  state.form.profile.school = 'Retain school input';
  const submitting = state.submit();
  await settle();
  assert.equal(calls.length, 0);
  pending.reject(new Error('Directory unavailable'));
  await submitting;
  assert.equal(calls.length, 0);
  assert.equal(state.form.profile.school, 'Retain school input');
  assert.ok(state.fieldErrors['employee.positionId']);
  assert.equal(state.checkingStep.value, false);
  await state.submit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].employee.position, 'Current title A');
});

test('closing during the directory wait cannot submit or navigate the abandoned new-hire draft', async t => {
  const pending = deferred();
  const { state, props, calls, events } = await mount(t, 'EmployeeCreateDrawer.vue', { draft: draft() }, {}, () => pending.promise);
  const submitting = state.submit();
  await settle();
  props.modelValue = false;
  await settle();
  pending.resolve(directory);
  await submitting;
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
});

test('late directory uses the current draft and preserves unrelated new input', async t => {
  const pending = deferred();
  const { state, props } = await mount(t, 'EmployeeCreateDrawer.vue', { draft: draft() }, {}, () => pending.promise);
  const next = draft({ id: 'draft-b' });
  next.proposedValue.employee.positionId = 'position-b';
  props.draft = next;
  await settle();
  state.form.profile.school = 'New input after switching';
  pending.resolve(directory);
  await settle();
  assert.equal(state.form.employee.position, 'Current title B');
  assert.equal(state.form.employee.jobFamily, '');
  assert.equal(state.form.profile.school, 'New input after switching');
});

test('late directory does not restore a cleared position or erase free-text input', async t => {
  const pending = deferred();
  const { state } = await mount(t, 'EmployeeCreateDrawer.vue', { draft: draft() }, {}, () => pending.promise);
  state.form.positionId = '';
  await settle();
  state.form.employee.position = 'Manual title';
  state.form.employee.jobFamily = 'Manual family';
  pending.resolve(directory);
  await settle();
  assert.equal(state.form.positionId, '');
  assert.equal(state.form.employee.position, 'Manual title');
  assert.equal(state.form.employee.jobFamily, 'Manual family');
});

test('fresh new hire selection takes directory values including an empty family', async t => {
  const { state } = await mount(t, 'EmployeeCreateDrawer.vue', {});
  state.form.positionId = 'position-a';
  await settle();
  assert.equal(state.form.employee.jobFamily, 'Current family A');
  state.form.positionId = 'position-b';
  await settle();
  assert.equal(state.form.employee.position, 'Current title B');
  assert.equal(state.form.employee.jobFamily, '');
});

for (const late of [false, true]) test(`directory ${late ? 'arrival' : 'cache'} does not normalize an established employee snapshot`, async t => {
  const pending = deferred();
  const { state } = await mount(t, 'EmployeeCreateDrawer.vue', { draft: draft({ userId: 'established-employee', appliedAt: '2026-01-01T00:00:00Z' }) }, {},
    late ? () => pending.promise : undefined);
  if (late) { pending.resolve(directory); await settle(); }
  assert.equal(state.form.employee.position, 'Stored old title');
  assert.equal(state.form.employee.jobFamily, 'Stored old family');
});

test('employment history retains its stored position name and family after directory load', async t => {
  const pending = deferred();
  const { state } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'default' }, {}, () => pending.promise);
  pending.resolve(directory);
  await settle();
  assert.equal(state.form.position, 'Historical title');
  assert.equal(state.form.jobFamily, 'Historical family');
});

for (const mode of ['default', 'resignation']) {
  test(`${mode} current submission hands off the request once and blocks duplicate clicks`, async t => {
    const pending = deferred(), calls = [];
    const { state, events, messages } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode }, {
      createEmployment: (id, body) => { calls.push({ id, body }); return pending.promise; },
    });
    fillEmployment(state);
    const submitting = state.submit();
    await state.submit();
    pending.resolve(review());
    await submitting;
    assert.equal(calls.length, 1);
    assert.equal(calls[0].id, 'employee-a');
    assert.equal(calls[0].body.reason, 'Fictional reason');
    assert.deepEqual(events, [['update:modelValue', false], ['submitted', 'request-a']]);
    assert.equal(messages.filter(([kind]) => kind === 'success').length, 1);
    assert.equal(state.saving.value, false);
  });

  for (const transition of ['close', 'reopen', 'employee', 'mode']) {
    test(`${mode} ignores success after ${transition} without closing or overwriting the current form`, async t => {
      const pending = deferred();
      const { state, props, events, messages } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode }, {
        createEmployment: () => pending.promise,
      });
      fillEmployment(state);
      const submitting = state.submit();
      if (transition === 'close' || transition === 'reopen') {
        props.modelValue = false;
        await settle();
        if (transition === 'reopen') props.modelValue = true;
      } else if (transition === 'employee') props.archive = archive('employee-b');
      else props.mode = mode === 'default' ? 'resignation' : 'default';
      await settle();
      fillEmployment(state, 'New session input');
      pending.resolve(review());
      await submitting;
      assert.deepEqual(events, []);
      assert.deepEqual(messages, []);
      assert.equal(state.resignationReview.value, null);
      assert.equal(state.form.reason, 'New session input');
    });
  }

  for (const outcome of ['resolve', 'reject']) {
    test(`${mode} stale ${outcome} cannot clear a newer submission's saving state`, async t => {
      const first = deferred(), second = deferred(), calls = [];
      const { state, props, events, messages } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode }, {
        createEmployment: (id, body) => { calls.push({ id, body }); return calls.length === 1 ? first.promise : second.promise; },
      });
      fillEmployment(state);
      const oldSubmission = state.submit();
      props.modelValue = false;
      await settle();
      props.archive = archive('employee-b');
      props.modelValue = true;
      await settle();
      fillEmployment(state, 'New employee input');
      assert.equal(state.saving.value, false, 'the new session must not inherit old saving state');
      const newSubmission = state.submit();
      assert.equal(calls.length, 2);
      first[outcome](outcome === 'resolve' ? review() : new Error('Old request failed'));
      await oldSubmission;
      assert.equal(state.saving.value, true);
      assert.equal(state.form.reason, 'New employee input');
      assert.deepEqual(events, []);
      assert.deepEqual(messages, []);
      second.resolve(review('request-b'));
      await newSubmission;
      assert.deepEqual(events, [['update:modelValue', false], ['submitted', 'request-b']]);
      assert.equal(state.saving.value, false);
    });
  }
}

test('switching employee without closing resets the form instead of carrying the prior resignation reason', async t => {
  const { state, props } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'resignation' });
  fillEmployment(state, 'Employee A reason');
  props.archive = archive('employee-b');
  await settle();
  assert.equal(state.form.reason, '');
});

test('refreshing the same employee department preserves the in-progress resignation draft', async t => {
  const { state, props } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'resignation' });
  fillEmployment(state, 'Keep current reason');
  props.archive = { ...archive(), dept: { id: 'updated-department' } };
  await settle();
  assert.equal(state.form.deptId, 'updated-department');
  assert.equal(state.form.reason, 'Keep current reason');
  assert.equal(state.form.leaveDate, '2026-11-14');
});

test('current submission errors retain the input and allow a retry', async t => {
  const { state, events } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'default' }, {
    createEmployment: async () => { throw { isAxiosError: true, response: { status: 400 } }; },
  });
  fillEmployment(state);
  await state.submit();
  assert.equal(state.form.reason, 'Fictional reason');
  assert.equal(state.saving.value, false);
  assert.deepEqual(events, []);
});

test('employment close and route leave use the same dirty guard and preserve cancelled input', async t => {
  const prompts = [];
  const { state, events } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'default' }, {}, undefined,
    async (...args) => { prompts.push(args); throw 'cancel'; });
  assert.equal(await state.prepareToLeave(), true, 'clean opening needs no confirmation');
  fillEmployment(state);
  assert.equal(await state.prepareToLeave(), false);
  await state.close();
  let closed = false;
  await state.beforeClose(() => { closed = true; });
  assert.equal(closed, false);
  assert.equal(prompts.length, 3);
  assert.equal(state.form.reason, 'Fictional reason');
  assert.deepEqual(events, []);
});

test('saving employment blocks every close path without prompting', async t => {
  const pending = deferred();
  const { state, events } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'default' }, {
    createEmployment: () => pending.promise,
  }, undefined, async () => { assert.fail('saving must not ask to discard'); });
  fillEmployment(state);
  const submitting = state.submit();
  assert.equal(await state.prepareToLeave(), false);
  await state.close();
  await state.beforeClose(() => { assert.fail('saving cannot close'); });
  assert.deepEqual(events, []);
  pending.resolve(review());
  await submitting;
});

test('unknown employment result keeps input and blocks duplicate submission', async t => {
  let calls = 0;
  const { state, events } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'default' }, {
    createEmployment: async () => { calls++; throw new Error('Connection lost'); },
  });
  fillEmployment(state);
  await state.submit();
  assert.equal(state.resultUnknown.value, true);
  assert.match(state.submitError.value, /核对/);
  await state.submit();
  assert.equal(calls, 1);
  assert.equal(state.form.reason, 'Fictional reason');
  assert.deepEqual(events, []);
});

for (const mode of ['default', 'resignation']) test(`${mode} required fields focus the first inline error without a toast`, async t => {
  const { state, calls, messages } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode });
  const focus = [], scroll = [];
  state.formElement.value = { querySelector: selector => ({
    scrollIntoView: options => scroll.push([selector, options]),
    querySelector: () => ({ focus: () => focus.push(true) }),
  }) };
  Object.assign(state.form, { effectiveFrom: '', leaveDate: '', reason: '  ' });
  await state.submit();
  assert.equal(calls.length, 0);
  assert.ok(state.fieldErrors.value[mode === 'resignation' ? 'leaveDate' : 'effectiveFrom']);
  if (mode === 'resignation') assert.ok(state.fieldErrors.value.reason);
  assert.equal(focus.length, 1);
  assert.equal(scroll.length, 1);
  assert.equal(messages.length, 0);
});

test('unmounted employment editor ignores its pending submission response', async t => {
  const pending = deferred();
  const { state, events, messages, unmount } = await mount(t, 'EmploymentRecordDrawer.vue', { archive: archive(), mode: 'default' }, {
    createEmployment: () => pending.promise,
  });
  fillEmployment(state);
  const submitting = state.submit();
  unmount();
  pending.resolve(review());
  await submitting;
  assert.deepEqual(events, []);
  assert.deepEqual(messages, []);
});

for (const name of ['EmployeeCreateDrawer.vue', 'EmploymentRecordDrawer.vue']) test(`${name} script and template compile together`, () => {
  const filename = path.join(root, 'views/admin/components', name);
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'));
  const script = compileScript(descriptor, { id: name });
  const result = compileTemplate({ source: descriptor.template.content, filename, id: name,
    compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(result.errors, []);
});
