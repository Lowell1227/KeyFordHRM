const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const auth = { user: null };
function load(relative) {
  const filename = path.resolve(__dirname, '../src', relative);
  const m = new Module(filename, module); m.paths = module.paths;
  m.require = name => name === '@/stores/auth.store' ? { useAuthStore: () => auth }
    : name.startsWith('@/') ? load(name.slice(2) + '.ts')
    : name.startsWith('.') ? load(path.relative(path.resolve(__dirname, '../src'), path.resolve(path.dirname(filename), name)) + '.ts') : require(name);
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText, filename); return m.exports;
}
const nav = load('router/navigation.ts'), { routes } = load('router/routes.ts');
const talent = load('views/talent/useTalentPermissions.ts');
const reference = load('utils/personnel-reference-permissions.ts');
const business = load('utils/business-permissions.ts');
const capabilities = load('utils/module-permissions.ts');
const user = (...hrCapabilities) => ({ sysRole: 'employee', hrCapabilities, canViewAll: false, isAssessorOnly: false });
const route = name => routes.find(r => r.name === name);

test('standard employee abilities expose only their matching modules', () => {
  for (const [capability, name] of [['employee_archive_view','Users'], ['employee_contract_manage','Users'], ['employee_directory_export','Users'],
    ['employee_lifecycle_manage','PersonnelLifecycle'], ['organization_edit','Organization'],
    ['personnel_reference_edit','BasicData'], ['confirmation_manage','ConfirmationManage'], ['cycle_plan_edit','Cycles']]) {
    assert.ok(route(name), name);
    assert.equal(nav.canAccessRoute(route(name), user(capability)), true, capability);
    assert.equal(nav.canAccessRoute(route(name), user()), false, 'missing ' + capability);
  }
});
test('HR and technical administrator roles do not implicitly grant business modules', () => {
  for (const sysRole of ['hr', 'hr_user', 'system_admin']) {
    const actor = { ...user(), sysRole };
    for (const name of ['TalentPool', 'RecruitmentIntakes','Organization','BasicData','PersonnelLifecycle','ConfirmationManage']) {
      assert.equal(nav.canAccessRoute(route(name), actor), false, `${sysRole}/${name}`);
    }
  }
});
test('archive and recruitment abilities do not grant each other and export is independent', () => {
  assert.equal(capabilities.hasModuleCapability(user('employee_directory_export'), 'employee_archive_view'), false);
  for (const cap of ['employee_archive_edit','employee_archive_review']) {
    auth.user = { ...user(cap), sysRole: 'hr_user' };
    assert.equal(talent.useTalentPermissions().canRead.value, false);
    assert.equal(nav.canAccessRoute(route('TalentPool'), auth.user), false);
  }
  auth.user = user('recruitment_edit');
  const edit = talent.useTalentPermissions();
  assert.equal(edit.canEdit.value, true); assert.equal(edit.canExport.value, false);
  assert.equal(edit.canDelete.value, false); assert.equal(edit.canShare.value, false);
  assert.equal(nav.canAccessRoute(route('Users'), auth.user), false);
  auth.user = user('recruitment_export');
  assert.equal(talent.useTalentPermissions().canRead.value, true);
  assert.equal(talent.useTalentPermissions().canExport.value, true);
  assert.equal(talent.useTalentPermissions().canEdit.value, false);
  auth.user = user('recruitment_manage');
  const manage = talent.useTalentPermissions();
  assert.equal(manage.canRead.value, true); assert.equal(manage.canEdit.value, true);
  assert.equal(manage.canDelete.value, true); assert.equal(manage.canShare.value, true);
  assert.equal(manage.canExport.value, false); assert.equal(manage.canOnboard.value, false);
});
test('dictionary maintenance is an independent ability and education lookup does not imply it', () => {
  assert.equal(reference.canWritePersonnelReferenceData(user('personnel_reference_edit')), true);
  assert.equal(reference.canWritePersonnelReferenceData(user('employee_archive_edit')), false);
  assert.equal(reference.canReadPersonnelReferenceData(user('recruitment_edit'), 'education'), true);
  assert.equal(reference.canReadPersonnelReferenceData(user('recruitment_edit'), 'job_family'), false);
  assert.equal(business.canMaintainContractSubjects(user('personnel_reference_edit')), true);
  assert.deepEqual(business.maintainedHrCapabilities('employee', ['recruitment_edit', 'employee_archive_view']), ['employee_archive_view', 'recruitment_edit']);
});
test('mixed assessor identities fail every explicit management capability', () => {
  const actor = { ...user('recruitment_edit', 'personnel_reference_edit', 'confirmation_manage'), isAssessorOnly: true, sysRole: 'hr' };
  assert.equal(nav.canAccessRoute(route('ConfirmationManage'), actor), false);
  assert.equal(reference.canWritePersonnelReferenceData(actor), false);
  auth.user = actor; assert.equal(talent.useTalentPermissions().canEdit.value, false);
  const technical = { ...user(), sysRole: 'system_admin', isAssessorOnly: true };
  assert.equal(nav.canAccessRoute(route('RecruitmentPlanning'), technical), false);
  assert.equal(nav.canAccessRoute(route('SystemConfiguration'), technical), false);
  assert.equal(nav.canAccessRoute(route('TalentInterviewDetail'), technical), true);
});

test('web capability implications exactly match the API for every standard role and capability', () => {
  const filename = path.resolve(__dirname, '../../api/src/auth/hr-capabilities.ts');
  const server = new Module(filename, module);
  server._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, filename);
  const { HR_CAPABILITIES, hasHrCapability } = server.exports;
  for (const sysRole of ['employee', 'manager', 'dept_head', 'vp', 'hr_user', 'hr', 'system_admin']) {
    for (const cap of [null, ...HR_CAPABILITIES]) for (const isAssessorOnly of [false, true]) {
      const actor = { sysRole, hrCapabilities: cap ? [cap] : [], isAssessorOnly };
      for (const asked of HR_CAPABILITIES) assert.equal(capabilities.hasModuleCapability(actor, asked), hasHrCapability(actor, asked), `${sysRole}/${cap}/${asked}/${isAssessorOnly}`);
    }
  }
});

test('directory-only export opens the existing export dialog without requiring archive visibility', () => {
  const { parse } = require('@vue/compiler-sfc');
  const filename = path.resolve(__dirname, '../src/views/admin/UserManageView.vue');
  const descriptor = parse(fs.readFileSync(filename, 'utf8')).descriptor;
  const ast = ts.createSourceFile(filename, descriptor.scriptSetup.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const handler = ast.statements.find(s => ts.isFunctionDeclaration(s) && s.name.text === 'openRosterExport');
  const { ref } = require('vue');
  const context = { canExportRoster: ref(true), appliedUserQuery: ref({ keyword: '虚构' }), userLoading: ref(false), userLoadError: ref(''), isApplicationsCategory: ref(false),
    rosterExportVisible: ref(false), rosterExportQuery: ref({}), rosterExportTotal: ref(0), userTotal: ref(1), total: ref(1), selectedUsers: ref([]) };
  const code = `return (${handler.getText(ast)});`;
  const open = new Function(...Object.keys(context), code)(...Object.values(context));
  open(); assert.equal(context.rosterExportVisible.value, true);
  context.rosterExportVisible.value = false; context.canExportRoster.value = false;
  open(); assert.equal(context.rosterExportVisible.value, false);
});

test('recruitment feedback SFC requires management ability even if a stale response permits return', async t => {
  const vue = require('vue'); const { parse, compileScript } = require('@vue/compiler-sfc');
  const filename = path.resolve(__dirname, '../src/views/talent/components/TalentInterviewFeedback.vue');
  const script = compileScript(parse(fs.readFileSync(filename, 'utf8')).descriptor, { id: 'feedback-management' });
  const item = { userId: 'fictional-other', status: 'submitted', revision: 1 };
  const data = { canReturn: true, canEdit: false, own: null, items: [item], interviewVersion: 1 };
  for (const [ability, expected] of [['recruitment_edit', false], ['recruitment_manage', true]]) {
    auth.user = user(ability); const calls = [];
    const dependencies = { vue, '../useTalentPermissions': talent, '../useRecruitmentLeaveGuard': { useRecruitmentLeaveGuard: () => ({ prepareToLeave: async () => true }) },
      '@/api/talent-recruitment.api': { recruitmentError: e => e.message, talentRecruitmentApi: { feedback: async () => data,
        returnFeedback: async (...args) => { calls.push(args); return data; } } }, '@/utils/date': { formatDate: () => '' },
      '@/types/talent.types': { FEEDBACK_OUTCOME_LABELS: {} } };
    const compiled = new Module(filename, module); compiled.paths = module.paths;
    compiled.require = name => name in dependencies ? dependencies[name] : require(name);
    compiled._compile(ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
    let state;
    const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
    const app = renderer.createApp({ setup() { state = compiled.exports.default.setup({ interviewId: 'fictional-interview', interviewVersion: 1 }, { expose() {}, emit() {} }); return () => null; } });
    app.mount({}); t.after(() => app.unmount()); await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.canReturn.value, expected);
    await state.beginReturn(item); assert.equal(Boolean(state.returningId.value), expected);
    state.returnNote.value = '虚构退回依据'; await state.returnFeedback(item);
    assert.equal(calls.length, expected ? 1 : 0);
  }
});
