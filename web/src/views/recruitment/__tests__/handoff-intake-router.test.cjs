const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');
const vue = require('vue');
const { createRouter, createMemoryHistory, RouterView } = require('vue-router');
const { parse, compileScript } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../../..');
const flush = () => new Promise(resolve => setImmediate(resolve));
const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
before(() => Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { location: { origin: 'http://localhost' } }) }));
after(() => { if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else delete globalThis.window; });
function load(file, dependencies, source = fs.readFileSync(file, 'utf8')) {
  const loaded = new Module(file, module); loaded.paths = Module._nodeModulePaths(path.dirname(file)); const original = loaded.require.bind(loaded);
  loaded.require = id => id in dependencies ? dependencies[id] : id.endsWith('.vue') ? {} : id.startsWith('@/') ? load(path.join(root, `${id.slice(2)}.ts`), dependencies) : id.startsWith('.') ? load(path.resolve(path.dirname(file), `${id}.ts`), dependencies) : original(id);
  loaded._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file); return loaded.exports;
}
const receipt = id => ({ id, revision: 1, state: 'pending_review', transport: 'email', ownerId: 'fictional-actor', candidateDraft: {}, applicationDraft: {}, files: [], issues: [], associatedFromIds: [], parseStatus: 'idle' });
async function view(t, query = {}, initial) {
  const auth = vue.reactive({ user: { id: 'fictional-actor', sysRole: 'system_admin' } }), reads = [], prompts = [];
  let allowLeave = false, state, lifecycle, detail = async id => receipt(id);
  const dependencies = {
    'element-plus': { ElMessage: { info() {}, success() {}, warning() {} }, ElMessageBox: { confirm: async () => { prompts.push('leave'); if (!allowLeave) throw 'cancel'; } } },
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/api/recruitment-demands.api': { recruitmentDemandsApi: { directories: async () => ({ departments: [], positions: [] }), intentOptions: async () => ({ items: [], total: 0 }) } },
    '@/api/recruitment-intakes.api': { recruitmentIntakesApi: { list: async () => ({ items: [receipt('A'), receipt('B')], total: 2 }), mailReviews: async () => ({ items: [], total: 0 }), mailboxes: async () => [], detail: async id => { reads.push(id); return detail(id); } } },
    '@/api/recruitment-postings.api': { recruitmentPostingsApi: { list: async () => ({ items: [], total: 0 }) } },
    '@/api/talent-recruitment.api': { recruitmentError: cause => cause.message, talentRecruitmentApi: { owners: async () => ({ items: [] }) } },
    '@/api/talent-pool.api': { talentPoolApi: {} }, '@/api/upload.api': { uploadApi: {} }, '@/api/talent-resume.api': { talentResumeApi: {} },
  };
  const file = path.join(root, 'views/recruitment/RecruitmentIntakesView.vue');
  const component = load(file, dependencies, compileScript(parse(fs.readFileSync(file, 'utf8')).descriptor, { id: file }).content).default;
  const { useDialog } = await import(pathToFileURL(path.resolve(__dirname, '../../../../node_modules/element-plus/es/components/dialog/src/use-dialog.mjs')).href);
  const { ID_INJECTION_KEY } = await import(pathToFileURL(path.resolve(__dirname, '../../../../node_modules/element-plus/es/hooks/use-id/index.mjs')).href);
  const { ZINDEX_INJECTION_KEY } = await import(pathToFileURL(path.resolve(__dirname, '../../../../node_modules/element-plus/es/hooks/use-z-index/index.mjs')).href);
  const closeRequests = [];
  const drawer = { props: { modelValue: Boolean }, emits: ['update:modelValue', 'closed', 'open'], setup(props) { lifecycle = useDialog(props, vue.ref()); return () => null; } };
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/intakes', component: { setup() {
    state = component.setup({}, { expose() {}, emit() {} }); return () => vue.h(drawer, { modelValue: state.opened.value, 'onUpdate:modelValue': value => { if (state.updateDrawer) closeRequests.push(state.updateDrawer(value)); else state.opened.value = value; } });
  } } }, { path: '/elsewhere', component: { render: () => null } }] });
  const app = renderer.createApp({ render: () => vue.h(RouterView) }); app.use(router);
  app.provide(ID_INJECTION_KEY, { prefix: 1, current: 0 }); app.provide(ZINDEX_INJECTION_KEY, { current: 0 });
  await router.push(initial || { path: '/intakes', query }); await router.isReady(); app.mount({}); t.after(() => app.unmount()); await flush();
  return { state, router, reads, prompts, allow: () => { allowLeave = true; }, detail: fn => { detail = fn; }, finishLeave: async () => { lifecycle.afterLeave(); await Promise.all(closeRequests); await flush(); } };
}
test('workbench A close clears only intakeId; refreshing the exact route stays closed', async t => {
  const v = await view(t, { intakeId: 'A', workQueue: 'review', ownerId: 'fictional-actor', page: '3' });
  assert.equal(v.state.current.value.id, 'A'); await v.state.closeDrawer(); await flush(); await v.finishLeave();
  assert.equal(v.router.currentRoute.value.query.intakeId, undefined); assert.equal(v.router.currentRoute.value.query.workQueue, 'review'); assert.equal(v.router.currentRoute.value.query.page, '3');
  const refreshed = await view(t, {}, v.router.currentRoute.value.fullPath); assert.equal(refreshed.state.opened.value, false); assert.deepEqual(refreshed.reads, []);
});
test('list B open synchronizes its route without resetting local filters/page and refresh resumes B', async t => {
  const v = await view(t, { state: 'pending_review', ownerId: 'fictional-actor' });
  v.state.filters.keyword = 'Fictional keyword'; v.state.filters.sourceChannel = 'referral'; v.state.page.value = 3;
  await v.state.open('B'); await flush();
  assert.equal(v.router.currentRoute.value.query.intakeId, 'B'); assert.equal(v.state.current.value.id, 'B');
  assert.equal(v.state.filters.keyword, 'Fictional keyword'); assert.equal(v.state.filters.sourceChannel, 'referral'); assert.equal(v.state.page.value, 3);
  const refreshed = await view(t, {}, v.router.currentRoute.value.fullPath); assert.equal(refreshed.state.current.value.id, 'B');
});
test('cancelled close, switch and route navigation preserve the exact URL and draft', async t => {
  const v = await view(t, { intakeId: 'A', workQueue: 'review' }), before = v.router.currentRoute.value.fullPath;
  v.state.draft.value.name = 'Fictional unsaved name';
  await v.state.closeDrawer(); await v.state.open('B'); await v.router.push({ path: '/intakes', query: { ...v.router.currentRoute.value.query, intakeId: 'B' } }); await v.router.push('/elsewhere'); await flush();
  assert.equal(v.router.currentRoute.value.fullPath, before); assert.equal(v.state.current.value.id, 'A'); assert.equal(v.state.draft.value.name, 'Fictional unsaved name'); assert.equal(v.state.opened.value, true); assert.deepEqual(v.reads, ['A']);
});
test('accepted close afterLeave is idempotent and cannot close a replacement detail B', async t => {
  const v = await view(t, { intakeId: 'A' }); await v.state.closeDrawer(); await flush(); await v.finishLeave();
  await v.state.open('B'); await flush(); await v.finishLeave();
  assert.equal(v.state.opened.value, true); assert.equal(v.state.current.value.id, 'B'); assert.equal(v.router.currentRoute.value.query.intakeId, 'B');
});
test('real router Back cancels without draft loss, then accepted Back and Forward restore the matching detail', async t => {
  const v = await view(t); await v.state.open('A'); await flush();
  v.state.draft.value.name = 'Fictional draft'; const before = v.router.currentRoute.value.fullPath;
  v.router.back(); await flush(); await flush();
  assert.equal(v.router.currentRoute.value.fullPath, before); assert.equal(v.state.draft.value.name, 'Fictional draft');
  v.allow(); v.router.back(); await flush(); await flush();
  assert.equal(v.router.currentRoute.value.query.intakeId, undefined); assert.equal(v.state.opened.value, false);
  v.router.forward(); await flush(); await flush(); assert.equal(v.state.current.value.id, 'A'); assert.equal(v.state.opened.value, true);
});
test('closing a loading detail clears its URL and the late response cannot reopen it', async t => {
  const v = await view(t); let finish;
  v.detail(() => new Promise(resolve => { finish = resolve; }));
  await v.state.open('A'); await flush(); assert.equal(v.state.detailLoading.value, true);
  await v.state.closeDrawer(); finish(receipt('A')); await flush();
  assert.equal(v.router.currentRoute.value.query.intakeId, undefined); assert.equal(v.state.opened.value, false); assert.equal(v.state.current.value, null);
});
