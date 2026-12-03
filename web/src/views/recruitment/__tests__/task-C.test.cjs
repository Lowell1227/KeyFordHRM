const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../../..');
const flush = () => new Promise(resolve => setImmediate(resolve));
const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
before(() => Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { location: { origin: 'http://localhost' } }) }));
after(() => { if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else delete globalThis.window; });
function load(file, dependencies = {}, source = fs.readFileSync(file, 'utf8')) {
  const loaded = new Module(file, module); loaded.paths = Module._nodeModulePaths(path.dirname(file));
  const original = loaded.require.bind(loaded);
  loaded.require = id => {
    if (id in dependencies) return dependencies[id];
    if (id.endsWith('.vue')) return {};
    if (id.startsWith('@/')) return load(path.join(root, id.slice(2) + '.ts'), dependencies);
    if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id + '.ts'), dependencies);
    return original(id);
  };
  loaded._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
  return loaded.exports;
}
const demand = id => ({ id, revision: 1, sourceState: 'approved', usable: true, deptId: 'dept', departmentName: 'Fictional department', positionName: 'Fictional job', events: [] });
const receipt = extra => ({ id: 'receipt', revision: 1, state: 'pending_review', transport: 'email', ownerId: 'actor', demandId: 'outside-first-20', applicationDraft: null, candidateDraft: {}, files: [], issues: [], associatedFromIds: [], parseStatus: 'idle', ...extra });
function view(t, relative, { query = {}, props = {}, api = {}, user } = {}) {
  const route = vue.reactive({ query }), auth = vue.reactive({ user: user || { id: 'actor', sysRole: 'system_admin' } });
  const calls = [], guards = [];
  const navigate = async target => { calls.push(target); route.query = target.query; await vue.nextTick(); };
  const dependencies = {
    'vue-router': { useRoute: () => route, useRouter: () => ({ push: navigate, replace: navigate }), onBeforeRouteLeave: guard => guards.push(guard), onBeforeRouteUpdate: guard => guards.push(guard) },
    'element-plus': { ElMessage: { info() {}, success() {}, warning() {} }, ElMessageBox: { confirm: async () => { throw Error('continue editing'); } } },
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/api/recruitment-demands.api': { recruitmentDemandsApi: { list: async () => ({ items: [], total: 0 }), detail: async id => demand(id), status: async () => ({ configured: false }), directories: async () => ({ departments: [], positions: [] }), intentOptions: async () => ({ items: [], total: 0 }), ...api.demands } },
    '@/api/recruitment-intakes.api': { recruitmentIntakesApi: { list: async () => ({ items: [], total: 0 }), mailReviews: async () => ({ items: [], total: 0 }), mailboxes: async () => [], detail: async () => receipt(), ...api.intakes } },
    '@/api/recruitment-postings.api': { recruitmentPostingsApi: { list: async () => ({ items: [], total: 0 }) } },
    '@/api/talent-recruitment.api': { recruitmentError: cause => cause.message, talentRecruitmentApi: { owners: async () => ({ items: [] }), hiringReviews: async () => [], ...api.recruitment } },
    '@/api/talent-pool.api': { talentPoolApi: { list: async () => ({ items: [], total: 0 }), applicationPositions: async () => [], ...api.talents } },
    '@/api/upload.api': { uploadApi: {} },
    '@/api/talent-resume.api': { talentResumeApi: {} },
    '@/composables/useExport': { useExport: () => ({ loading: vue.ref(false), download() {} }) },
  };
  const file = path.join(root, relative), { descriptor } = parse(fs.readFileSync(file, 'utf8'));
  const component = load(file, dependencies, compileScript(descriptor, { id: file }).content).default;
  let state;
  const reactiveProps = vue.reactive(props);
  const app = renderer.createApp({ setup() { state = component.setup(reactiveProps, { expose() {}, emit() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount());
  return { state, route, auth, props: reactiveProps, calls, guards };
}
test('demand detail open/close updates URL without losing list filters or page; back updates the drawer', async t => {
  const v = view(t, 'views/recruitment/RecruitmentDemandsView.vue', { query: { keyword: 'fictional', page: '3', pageSize: '20', demandId: 'old' } }); await flush();
  await v.state.openDetail({ id: 'new' }); await flush();
  assert.equal(v.route.query.demandId, 'new'); assert.equal(v.route.query.page, '3'); assert.equal(v.state.current.value.id, 'new');
  await v.state.closeDetail(); await flush();
  assert.equal(v.route.query.demandId, undefined); assert.equal(v.route.query.keyword, 'fictional'); assert.equal(v.state.drawerOpen.value, false);
  v.route.query = { ...v.route.query, demandId: 'old' }; await flush(); assert.equal(v.state.current.value.id, 'old');
  v.route.query = { keyword: 'fictional', page: '3' }; await flush(); assert.equal(v.state.drawerOpen.value, false); assert.equal(v.state.current.value, null);
});
test('talent local opening preserves exact application ID with no application filters', async t => {
  const v = view(t, 'views/talent/TalentListView.vue', { query: { candidateId: 'old', applicationId: 'old-application' } }); await flush();
  await v.state.openDetail('new', 'new-application'); await flush();
  assert.equal(v.route.query.candidateId, 'new'); assert.equal(v.route.query.applicationId, 'new-application');
  assert.equal(v.state.activeApplicationMatch.value.id, 'new-application');
});
test('opening a mail receipt hydrates its selected demand label without altering application input', async t => {
  const ids = [];
  const v = view(t, 'views/recruitment/RecruitmentIntakesView.vue', { api: { demands: { detail: async id => { ids.push(id); return demand(id); } } } }); await flush();
  await v.state.open('receipt'); await flush();
  assert.ok(ids.includes('outside-first-20')); assert.equal(v.state.demands.value.find(row => row.id === 'outside-first-20').positionName, 'Fictional job');
  assert.equal(v.state.application.deptId, ''); assert.equal(v.state.application.positionName, ''); assert.equal(v.state.review.dirty.value, false);
  await v.state.searchDemands(); assert.ok(v.state.demands.value.some(row => row.id === 'outside-first-20'));
});
test('expired material is readonly, not a closed business; adding material creates a separate receipt', async t => {
  const v = view(t, 'views/recruitment/RecruitmentIntakesView.vue', { api: { intakes: { detail: async () => receipt({ materialExpiredAt: '2037-01-02T00:00:00Z' }) } } }); await flush();
  await v.state.open('receipt'); await flush();
  assert.equal(v.state.editable.value, false); assert.equal(v.state.terminal.value, false);
  await v.state.addNewMaterial(); assert.equal(v.state.current.value, null); assert.equal(v.state.editable.value, true); assert.equal(v.state.form.state, 'pending_review');
});
test('activity summary retains structured reserve reasons and dictionary labels', () => {
  const { talentActivities } = load(path.join(root, 'views/talent/talent-detail-presentation.ts'));
  const [row] = talentActivities([], [{ id: 'application', positionName: 'Fictional job', events: [{ id: 'event', action: 'reserve', createdAt: '2037-01-02T01:02:00Z', reserveReasons: ['commute_distance'], note: 'Fictional note' }] }]);
  assert.deepEqual(row.reserveReasons, ['commute_distance']);
});
test('recruitment times are minute-precision Beijing time even for a UTC input', () => {
  const { formatRecruitmentTime } = load(path.join(root, 'views/recruitment/recruitment-time.ts'));
  assert.equal(formatRecruitmentTime('2037-01-02T01:02:59Z'), '2037-01-02 09:02（北京时间）');
  assert.equal(formatRecruitmentTime('invalid'), '未记录');
});
test('mapping labels never pretend an ID is a business name or use current names as historical names', () => {
  const { intakeMappingHistory } = load(path.join(root, 'views/recruitment/intake-presentation.ts'));
  const rows = intakeMappingHistory({ metadata: { mapping: { before: { demandId: 'fictional-old' }, after: { demandId: 'fictional-new', departmentName: 'Fictional department', positionName: 'Fictional job' } } } });
  assert.match(rows[0].reference, /名称.*未记录/); assert.equal(rows[0].referenceId, 'fictional-old');
  assert.equal(rows[1].reference, 'Fictional department / Fictional job'); assert.equal(rows[1].target.query.demandId, 'fictional-new');
});
test('hiring materials target requires existing recruitment view access and retains exact application', async t => {
  const current = { id: 'application', candidateId: 'candidate', allowedActions: [] };
  const v = view(t, 'views/talent/TalentHiringReviewView.vue', { query: { applicationId: 'application' }, user: { id: 'confirmer', sysRole: 'employee', hrCapabilities: ['talent_hiring_confirm'] }, api: { recruitment: { detail: async () => current } } }); await flush();
  assert.equal(v.state.materialsTarget.value, null);
  v.auth.user.hrCapabilities.push('recruitment_view'); await flush();
  assert.deepEqual(v.state.materialsTarget.value, { path: '/talents', query: { candidateId: 'candidate', applicationId: 'application' } });
});
test('automation timeout preserves edited values through read-latest and requires explicit verification before saving', async t => {
  let policy = { revision: 1, ready: true, readEnabled: false, cleanupEnabled: false }, writes = 0;
  const v = view(t, 'views/system/MailboxAutomationPanel.vue', { props: { mailboxId: 'fictional', appliedRevision: 1 }, api: { intakes: { automationStatus: async () => policy, saveAutomation: async () => { writes++; throw Error('timeout'); } } } }); await flush();
  v.state.form.readEnabled = true; await v.state.save();
  assert.equal(v.state.recovery.value, 'unknown');
  policy = { ...policy, revision: 2, cleanupEnabled: true };
  await v.state.load(true);
  assert.equal(v.state.form.readEnabled, true); assert.equal(v.state.form.cleanupEnabled, false); assert.equal(v.state.status.value.revision, 2); assert.equal(writes, 1);
  await v.state.save(); assert.equal(writes, 1);
  v.state.continueEditing(); assert.equal(v.state.recovery.value, ''); assert.equal(writes, 1);
});
test('automation conflict is known rejection; applied-config refresh keeps edits and invalidates cleanup preview', async t => {
  const v = view(t, 'views/system/MailboxAutomationPanel.vue', { props: { mailboxId: 'fictional', appliedRevision: 1 }, api: { intakes: { automationStatus: async () => ({ revision: 1, ready: true, readEnabled: false, cleanupEnabled: false }), saveAutomation: async () => { throw { response: { status: 409 } }; } } } }); await flush();
  v.state.form.readEnabled = true; await v.state.save(); assert.equal(v.state.recovery.value, 'conflict');
  v.state.preview.value = { token: 'old-token' }; v.props.appliedRevision++; await flush();
  assert.equal(v.state.form.readEnabled, true); assert.equal(v.state.preview.value, null);
  v.auth.user = { id: 'different-admin', sysRole: 'system_admin' }; await flush(); assert.equal(v.state.form.readEnabled, false);
});
test('share dialog guards dirty input and in-flight creation without closing the parent', async t => {
  const v = view(t, 'views/talent/components/TalentShareDrawer.vue', { props: { modelValue: true, candidateId: 'candidate', candidateName: 'Fictional candidate', shares: [] } }); await flush();
  v.state.message.value = 'Fictional draft'; assert.equal(await v.state.leave.prepareToLeave(), false);
  v.state.message.value = ''; v.state.creating.value = true; assert.equal(await v.state.leave.prepareToLeave(), false);
});
test('share still uses public-link defaults and retries a lost response with the same request ID', async t => {
  const requests = [];
  const v = view(t, 'views/talent/components/TalentShareDrawer.vue', { props: { modelValue: true, candidateId: 'candidate', candidateName: 'Fictional candidate', shares: [] }, api: { talents: { createShare: async (id, body) => {
    requests.push({ id, ...body }); if (requests.length === 1) throw Error('response lost'); return { url: '/talents/s/fictional-token' };
  } } } }); await flush();
  v.state.message.value = 'Fictional message'; await v.state.createShare(); await v.state.createShare();
  assert.deepEqual(requests[1], requests[0]); assert.equal(requests[0].isPublicLink, true); assert.equal(requests[0].includeResume, false);
  assert.equal(requests[0].expiresInDays, 7); assert.equal(requests[0].recipientIds, undefined);
  assert.equal(v.state.createdUrl.value, 'http://localhost/talents/s/fictional-token');
  assert.equal(await v.state.leave.prepareToLeave(), true);
  v.state.message.value = 'Changed message'; assert.equal(await v.state.leave.prepareToLeave(), false);
});
test('editing cleanup input invalidates a preview token and cannot confirm it without another preview', async t => {
  let previews = 0, writes = 0;
  const v = view(t, 'views/system/MailboxAutomationPanel.vue', { props: { mailboxId: 'fictional', appliedRevision: 1 }, api: { intakes: {
    automationStatus: async () => ({ revision: 1, ready: true, readEnabled: false, cleanupEnabled: false }),
    automationPreview: async () => ({ token: 'fictional-' + ++previews }), saveAutomation: async () => { writes++; },
  } } }); await flush();
  v.state.form.cleanupEnabled = true; await v.state.save(); assert.equal(v.state.preview.value.token, 'fictional-1');
  v.state.form.readEnabled = true; assert.equal(v.state.preview.value, null);
  await v.state.save(true); assert.equal(previews, 2); assert.equal(writes, 0);
});
