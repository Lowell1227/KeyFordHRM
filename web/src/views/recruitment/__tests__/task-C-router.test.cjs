const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { createRouter, createMemoryHistory, RouterView, isNavigationFailure, NavigationFailureType } = require('vue-router');
const { parse, compileScript } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../../..');
const flush = () => new Promise(resolve => setImmediate(resolve));
const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
function load(file, dependencies, source = fs.readFileSync(file, 'utf8')) {
  const loaded = new Module(file, module); loaded.paths = Module._nodeModulePaths(path.dirname(file));
  const original = loaded.require.bind(loaded);
  loaded.require = id => id in dependencies ? dependencies[id] : id.endsWith('.vue') ? {} : id.startsWith('@/') ? load(path.join(root, id.slice(2) + '.ts'), dependencies)
    : id.startsWith('.') ? load(path.resolve(path.dirname(file), id + '.ts'), dependencies) : original(id);
  loaded._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
  return loaded.exports;
}
async function talentRoute(t, applicationId) {
  const file = path.join(root, 'views/talent/TalentListView.vue');
  const dependencies = {
    '@/stores/auth.store': { useAuthStore: () => ({ user: { id: 'fictional-editor', sysRole: 'system_admin' } }) },
    '@/api/talent-pool.api': { talentPoolApi: { list: async () => ({ items: [], total: 0 }), applicationPositions: async () => [] } },
    '@/composables/useExport': { useExport: () => ({ loading: vue.ref(false), download() {} }) },
  };
  const { descriptor } = parse(fs.readFileSync(file, 'utf8'));
  const component = load(file, dependencies, compileScript(descriptor, { id: file }).content).default;
  const { useDialog } = await import(pathToFileURL(path.resolve(__dirname, '../../../../node_modules/element-plus/es/components/dialog/src/use-dialog.mjs')).href);
  let state, lifecycle;
  const closeRequests = [];
  const lifecycleComponent = { props: { modelValue: Boolean }, emits: ['update:modelValue', 'closed', 'open'], setup(props) {
    lifecycle = useDialog(props, vue.ref()); return () => null;
  } };
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/talents', component: {
    setup() { state = component.setup({}, { expose() {}, emit() {} }); return () => vue.h(lifecycleComponent, {
      modelValue: state.detailVisible.value, 'onUpdate:modelValue': value => { closeRequests.push(state.closeDetail(value)); },
    }); },
  } }] });
  const app = renderer.createApp({ render: () => vue.h(RouterView) }); app.use(router);
  await router.push({ path: '/talents', query: { candidateId: 'fictional-candidate', ...(applicationId ? { applicationId } : {}), keyword: 'fictional-filter', page: '3' } });
  await router.isReady(); app.mount({}); t.after(() => app.unmount()); await flush();
  return { state, router, finishDetailLeave: async () => { lifecycle.afterLeave(); await Promise.all(closeRequests); await flush(); } };
}
for (const finish of ['cancel', 'save']) for (const applicationId of [undefined, 'fictional-application']) {
  test(`real Vue Router reopens the same candidate after edit ${finish}, application=${applicationId || 'none'}`, async t => {
    const v = await talentRoute(t, applicationId), before = v.router.currentRoute.value.fullPath;
    v.state.openEdit('fictional-candidate'); assert.equal(v.state.detailVisible.value, false);
    v.state.formDrawer.value = { prepareToLeave: async () => true };
    await v.finishDetailLeave();
    assert.equal(v.state.formVisible.value, true); assert.equal(v.router.currentRoute.value.fullPath, before);
    if (finish === 'save') v.state.onSaved();
    v.state.formVisible.value = false;
    assert.equal(isNavigationFailure(await v.router.push(before), NavigationFailureType.duplicated), true);
    await v.state.openDetail('fictional-candidate', applicationId); await flush();
    assert.equal(v.state.detailVisible.value, true); assert.equal(v.state.activeCandidateId.value, 'fictional-candidate');
    assert.equal(v.state.activeApplicationMatch.value?.id, applicationId); assert.equal(v.router.currentRoute.value.fullPath, before);
    assert.equal(v.router.currentRoute.value.query.keyword, 'fictional-filter'); assert.equal(v.router.currentRoute.value.query.page, '3');
  });
}
test('same-route reopen respects the actual editor leave contract before restoring detail', async t => {
  const v = await talentRoute(t, 'fictional-application'); let checks = 0, permitted = false;
  v.state.openEdit('fictional-candidate');
  v.state.formDrawer.value = { prepareToLeave: async () => { checks++; return permitted; } };
  await v.state.openDetail('fictional-candidate', 'fictional-application');
  assert.equal(checks, 1); assert.equal(v.state.formVisible.value, true); assert.equal(v.state.detailVisible.value, false);
  permitted = true; await v.state.openDetail('fictional-candidate', 'fictional-application');
  assert.equal(checks, 2); assert.equal(v.state.formVisible.value, false); assert.equal(v.state.detailVisible.value, true);
});

test('detail afterLeave notification cannot clear the route or dismiss its replacement editor', async t => {
  const v = await talentRoute(t, 'fictional-application'), before = v.router.currentRoute.value.fullPath;
  v.state.openEdit('fictional-candidate');
  await v.state.closeDetail(false); await flush();
  assert.equal(v.router.currentRoute.value.fullPath, before);
  assert.equal(v.state.formVisible.value, true);
  assert.equal(v.state.activeCandidateId.value, 'fictional-candidate');
});
test('a real user detail close still clears its deep link and preserves list context', async t => {
  const v = await talentRoute(t, 'fictional-application');
  await v.state.closeDetail(false); await flush();
  await v.finishDetailLeave();
  assert.equal(v.state.detailVisible.value, false); assert.equal(v.router.currentRoute.value.query.candidateId, undefined);
  assert.equal(v.router.currentRoute.value.query.applicationId, undefined); assert.equal(v.router.currentRoute.value.query.keyword, 'fictional-filter');
});
