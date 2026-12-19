const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const { ref, nextTick } = require('vue');
const root = path.resolve(__dirname, '../src');
function evaluate(filename, source) {
  const loaded = new Module(filename, module);
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = id => id.startsWith('@/') ? read(`${id.slice(2)}.ts`)
    : id.startsWith('.') ? read(path.relative(root, path.resolve(path.dirname(filename), `${id}.ts`))) : originalRequire(id);
  loaded._compile(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
  return loaded.exports;
}
function read(relative) {
  const filename = path.join(root, relative);
  return evaluate(filename, fs.readFileSync(filename, 'utf8'));
}
function handlers(relative, names, context) {
  const filename = path.join(root, relative);
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'));
  const ast = ts.createSourceFile(filename, descriptor.scriptSetup.content, ts.ScriptTarget.Latest, true);
  const functions = ast.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name.text));
  return evaluate(filename, `export function bind(context) { const { ${Object.keys(context).join(',')} } = context;
    ${functions.map(node => node.getText(ast)).join('\n')} return { ${names.join(',')} }; }`).bind(context);
}
test('F07 review differences translate every employment change choice without changing stored values', () => {
  const { employeeReviewValueDisplay } = read('views/admin/components/employee-review-differences.ts');
  for (const [value, label] of Object.entries({ promotion: '晋升', manager_change: '上级变更', status_change: '状态变更',
    data_correction: '历史补录', migration: '历史迁移', rehire: '返聘', transfer: '调动', resignation: '离职',
    hire: '入职', onboarding: '入职', reentry: '再入职', regularization: '转正', correction: '档案更正' })) {
    assert.equal(employeeReviewValueDisplay('changeType', value, {}), label);
  }
});

test('F09 original review opens the selected request, closes only differences and rejects non-reviewers', () => {
  const emits = [], row = { id: 'fictional-review' };
  const context = { props: { canReviewEmployee: true }, emit: (...args) => emits.push(args),
    employeeReviewDrawer: ref({ visible: true, row }) };
  const f = handlers('views/admin/components/PersonnelPendingReviews.vue', ['openOriginalEmployeeReview'], context);
  f.openOriginalEmployeeReview();
  assert.deepEqual(emits, [['application', row.id]]);
  assert.equal(context.employeeReviewDrawer.value.visible, false);
  assert.equal(context.employeeReviewDrawer.value.row.id, row.id);
  context.props.canReviewEmployee = false;
  f.openOriginalEmployeeReview();
  assert.equal(emits.length, 1);
});

function transition(allowLeave = true) {
  const archive = { id: 'fictional-person', name: 'Fictional person' };
  const context = {
    canEditArchive: ref(true), canManageLifecycle: ref(true), employeeArchiveDrawer: ref({ visible: true, data: archive }),
    archiveSection: ref('employment'), archiveEditing: ref(true), archiveLoadGeneration: 3,
    prepareArchiveLeave: async () => allowLeave, nextTick, resignationDraft: ref(null),
    employmentRecordDrawerArchive: ref(null), employmentRecordDrawerMode: ref('default'),
    employmentRecordDrawerVisible: ref(false), employmentArchiveReturn: ref(null), pendingEmploymentOpen: ref(false),
    resignationDepartmentEmployeeId: ref(null), openResignationDepartmentEditor: async () => {},
    resumeResignationAfterDepartment: async () => {}, applicationDetailVisible: ref(false),
  };
  const f = handlers('views/admin/UserManageView.vue',
    ['openEmploymentRecord', 'afterEmployeeArchiveClosed', 'afterEmploymentClosed'], context);
  return { ...f, context, archive };
}
test('F15 archive closes fully before employment opens and Cancel returns to same tab/person', async () => {
  const f = transition();
  await f.openEmploymentRecord(f.archive);
  assert.equal(f.context.employeeArchiveDrawer.value.visible, false);
  assert.equal(f.context.employmentRecordDrawerVisible.value, false, 'wait for archive closed animation');
  await f.afterEmployeeArchiveClosed();
  assert.equal(f.context.employmentRecordDrawerVisible.value, true);
  f.context.employmentRecordDrawerVisible.value = false;
  await f.afterEmploymentClosed();
  assert.equal(f.context.employeeArchiveDrawer.value.visible, true);
  assert.equal(f.context.employeeArchiveDrawer.value.data.id, f.archive.id);
  assert.equal(f.context.archiveSection.value, 'employment');
});
test('F15 dirty archive rejection does not close archive or open employment', async () => {
  const f = transition(false);
  await f.openEmploymentRecord(f.archive);
  assert.equal(f.context.employeeArchiveDrawer.value.visible, true);
  assert.equal(f.context.employmentRecordDrawerVisible.value, false);
});
test('F15 changed archive session cannot reopen stale archive', async () => {
  const f = transition();
  await f.openEmploymentRecord(f.archive);
  await f.afterEmployeeArchiveClosed();
  f.context.employeeArchiveDrawer.value.data = { id: 'different-person' };
  f.context.employmentRecordDrawerVisible.value = false;
  await f.afterEmploymentClosed();
  assert.equal(f.context.employeeArchiveDrawer.value.visible, false);
});
test('parent route leave consults the employment guard', async () => {
  const f = handlers('views/admin/UserManageView.vue', ['preparePersonnelLeave'], {
    preparePersonSettingsLeave: async () => true, performanceEditor: ref(null),
    applicationSaving: ref(false), employeeArchiveDrawer: ref({ visible: false }),
    employeeCreateDrawerVisible: ref(false), employeeReentryDrawerVisible: ref(false),
    employmentRecordDrawerVisible: ref(true), employmentRecordRef: ref({ prepareToLeave: async () => false }),
  });
  assert.equal(await f.preparePersonnelLeave(), false);
});

test('F16 phone employment cards use the exact desktop records and original process link', () => {
  const source = fs.readFileSync(path.join(root, 'views/admin/UserManageView.vue'), 'utf8');
  assert.match(source, /class="mobile-result-list employment-mobile-list"/);
  assert.match(source, /MobileResultCard v-for="record in group.records"/);
  for (const field of ['effectiveFrom', 'effectiveTo', 'companyText', 'position', 'employeeStatus', 'sourceRequestId']) {
    assert.ok(source.includes(`record.${field}`), field);
  }
});

test('F17 account details keep original row data and settings/password permissions', () => {
  const source = fs.readFileSync(path.join(root, 'views/admin/components/PersonnelMoreActions.vue'), 'utf8');
  assert.match(source, /v-if="canEdit"/);
  assert.match(source, /v-if="canReset"/);
  assert.match(source, /DirectReportsPopover/);
  for (const field of ['permissionLabel', 'dingtalkLabel', 'directReportCount']) assert.ok(source.includes(field));
  const view = fs.readFileSync(path.join(root, 'views/admin/UserManageView.vue'), 'utf8');
  assert.match(view, /:can-edit="canEditArchive && !userArchiveView && \['active', 'probation'\].includes\(\(row as ManagedUser\).status\)"/);
  assert.match(view, /:can-reset="canResetPassword && !userArchiveView && \['active', 'probation'\].includes\(\(row as ManagedUser\).status\)"/);
});

test('F17 archive secondary sections fold while all four business tabs remain', () => {
  const source = fs.readFileSync(path.join(root, 'views/admin/UserManageView.vue'), 'utf8');
  assert.match(source, /<details[^>]*class="employee-archive__section archive-secondary"/);
  for (const name of ['current', 'employment', 'contracts', 'changes']) assert.ok(source.includes(`name="${name}"`));
});

test('F09 original review route preserves category and selected request instead of switching to the employee list', async () => {
  const pushes = [];
  const context = { canReviewArchive: ref(true), applicationDetail: ref(null), applicationDetailVisible: ref(false),
    applicationOpenedFromList: ref(false), route: { query: { tab: 'reviews', category: 'employee' } },
    router: { push: async route => pushes.push(route) },
    openApplication: async id => { context.applicationDetail.value = { id }; context.applicationDetailVisible.value = true; },
  };
  const f = handlers('views/admin/UserManageView.vue', ['openReviewApplication'], context);
  await f.openReviewApplication('fixture-request');
  assert.deepEqual(pushes, [{ query: { tab: 'reviews', category: 'employee', requestId: 'fixture-request' } }]);
  assert.equal(context.applicationOpenedFromList.value, true);
});

for (const relative of ['views/admin/UserManageView.vue', 'views/admin/components/PersonnelPendingReviews.vue', 'views/admin/components/PersonnelMoreActions.vue']) {
  test(`${relative} edited template compiles with script bindings`, () => {
    const filename = path.join(root, relative);
    const { descriptor } = parse(fs.readFileSync(filename, 'utf8'));
    const script = compileScript(descriptor, { id: relative });
    assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename, id: relative,
      compilerOptions: { bindingMetadata: script.bindings } }).errors, []);
  });
}
