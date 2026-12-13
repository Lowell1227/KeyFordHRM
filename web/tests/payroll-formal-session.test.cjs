const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const base = path.resolve(__dirname, '../src');
function loadTs(relative, dependencies = {}) {
  const file = path.resolve(base, relative), m = new Module(file, module);
  m.require = id => id in dependencies ? dependencies[id] : id.startsWith('.') ? loadTs(path.resolve(path.dirname(file), `${id}.ts`), dependencies) : require(id);
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
const { routes } = loadTs('router/routes.ts');
const { canAccessRoute, buildNavigation } = loadTs('router/navigation.ts');
const flush = () => new Promise(resolve => setImmediate(resolve));
const slip = { id: 'fictional-slip', month: '2037-02', subjectName: '虚构发薪主体', version: 1, publishedAt: '2037-03-01',
  paymentStatus: 'pending', plannedPayDate: '2037-03-10', viewedAt: null, lines: [{ code: 'fixed', amount: '123.45' }],
  gross: '123.45', socialInsurance: '0.00', housingFund: '0.00', incomeTax: '0.00', net: '123.45' };
function mount(t, fileName, mode = 'test', options = {}) {
  const file = path.join(base, 'views/compensation/payroll', fileName);
  const { descriptor } = parse(fs.readFileSync(file, 'utf8'));
  const script = compileScript(descriptor, { id: 'formal-payroll' });
  const calls = [];
  const auth = vue.reactive({ token: 'fictional', user: { id: 'employee', name: '虚构员工', loginMode: mode } });
  const route = vue.reactive({ params: { id: fileName === 'MyPayslipsView.vue' ? slip.id : 'batch' }, query: {} });
  const dependencies = {
    'element-plus': { ElMessageBox: { confirm: async () => {} } },
    '@element-plus/icons-vue': { Refresh: {}, Download: {} },
    'vue-router': { useRoute: () => route, useRouter: () => ({ push() {}, replace() {}, back() {} }), onBeforeRouteLeave() {}, onBeforeRouteUpdate() {} },
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/router/configuration-targets': { configurationTargets: {} },
    '@/api/my-payslips.api': { myPayslipsApi: {
      list: async () => { calls.push('list'); return { items: [slip], total: 1 }; },
      detail: async () => { calls.push('detail'); return options.read ? options.read() : slip; },
      view: async () => { calls.push('view'); return { viewedAt: '2037-03-02' }; },
    } },
    '@/api/payroll.api': { payrollApi: { export: async () => { calls.push('export'); throw new Error('attempted download'); } }, payrollError: async cause => cause.message },
    './payroll-state': loadTs('views/compensation/payroll/payroll-state.ts'),
    './payroll-workflow-presentation': { payrollTime: value => value, payrollTracePerson: () => '虚构员工' },
  };
  const m = new Module(file, module);
  m.require = id => id in dependencies ? dependencies[id] : id.endsWith('.vue') ? { default: { name: path.basename(id) } } : require(id);
  m._compile(ts.transpileModule(script.content.replace(/import\.meta\.env\.VITE_PREVIEW_MODE/g, "'false'"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, file);
  let state;
  const renderer = vue.createRenderer({ createComment: () => ({}), insert() {}, remove() {}, parentNode: () => null, nextSibling: () => null });
  const props = { allowExport: true }; // Keep automatic batch reads off; populate its real SFC state below.
  const app = renderer.createApp({ setup() { state = m.exports.default.setup(props, { expose() {}, emit() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount());
  const template = compileTemplate({ source: descriptor.template.content, filename: file, id: 'formal-payroll', compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  const view = new Module(file, module);
  view.require = () => ({ ...vue, resolveComponent: name => ({ name }), resolveDirective: () => ({}), withDirectives: node => node });
  view._compile(ts.transpileModule(template.code, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, file);
  function text(node) {
    if (Array.isArray(node)) return node.map(text).join('');
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node !== 'object') return String(node);
    if (node.type === vue.Comment) return '';
    if (node.type?.name === 'el-table') return '';
    if (typeof node.default === 'function') return text(node.default());
    if (node.children && typeof node.children === 'object' && !Array.isArray(node.children))
      return Object.values(node.children).filter(value => typeof value === 'function').map(slot => text(slot({ row: slip }))).join('');
    return text(node.children);
  }
  function renderedText() {
    const setup = vue.proxyRefs(state);
    return text(view.exports.render(setup, [], props, setup, {}, {}));
  }
  return { state, auth, calls, props, renderedText };
}

test('payslip route and navigation require an explicitly formal session', () => {
  const user = { sysRole: 'employee', isAssessorOnly: false, canViewAll: false, payrollAccess: { enabled: true, subjects: [] } };
  const route = routes.find(item => item.name === 'MyPayslips');
  for (const loginMode of ['test', undefined]) {
    assert.equal(canAccessRoute(route, { ...user, loginMode }), false);
    assert.equal(buildNavigation(routes, { ...user, loginMode }).some(module => module.groups.some(group => group.items.some(item => item.name === 'MyPayslips'))), false);
  }
  assert.equal(canAccessRoute(route, { ...user, loginMode: 'formal' }), true);
});

test('test-session real payslip SFC cannot read, render amounts or create a viewed receipt', async t => {
  const view = mount(t, 'MyPayslipsView.vue'); await flush();
  view.state.detail.value = slip; view.state.rows.value = [slip];
  view.state.detailElement.value = { isConnected: true };
  await view.state.loadList(); await view.state.loadDetail();
  view.state.detail.value = slip;
  await view.state.recordView();
  assert.deepEqual(view.calls, []);
  assert.equal(view.renderedText().includes('123.45'), false);
});

test('formal-to-test switch clears displayed payslip data and rejects late sensitive responses', async t => {
  let finish;
  const response = new Promise(resolve => { finish = resolve; });
  const view = mount(t, 'MyPayslipsView.vue', 'formal', { read: () => response }); await flush();
  view.state.detail.value = slip;
  assert.equal(view.renderedText().includes('123.45'), true);
  view.auth.user.loginMode = 'test'; await flush();
  finish(slip); await flush();
  assert.equal(view.state.detail.value, undefined);
  assert.deepEqual(view.state.rows.value, []);
  assert.equal(view.renderedText().includes('123.45'), false);
  assert.equal(view.calls.includes('view'), false);
});

test('test-session real batch SFC cannot offer or invoke sensitive export handlers', async t => {
  const view = mount(t, 'PayrollBatchDetail.vue');
  view.props.access = { enabled: true, subjects: [{ id: 'subject', capabilities: ['payroll_export'] }] };
  view.state.batch.value = { id: 'batch', subjectId: 'subject', purpose: 'validation', status: 'approved', version: 1, events: [],
    versions: [{ id: 'version', version: 1, status: 'approved', approvalPath: [], approvalStep: 0, issues: [], gross: '123.45', lines: [], netSnapshot: null }] };
  view.state.selectedVersion.value = 1;
  assert.equal(view.state.actions.value.includes('export'), false);
  assert.equal(view.renderedText().includes('下载加密工资表'), false);
  await view.state.selectAction('export');
  assert.equal(view.state.action.value, undefined);
  view.state.action.value = 'export'; view.state.filePassword.value = 'fictional-file-password';
  await view.state.run(); await view.state.download('batch', 1, 'fictional-file-password');
  assert.deepEqual(view.calls, []);
});

test('formal session keeps its existing permitted export action', async t => {
  const view = mount(t, 'PayrollBatchDetail.vue', 'formal');
  view.props.access = { enabled: true, subjects: [{ id: 'subject', capabilities: ['payroll_export'] }] };
  view.state.batch.value = { id: 'batch', subjectId: 'subject', purpose: 'validation', status: 'approved', version: 1, events: [],
    versions: [{ id: 'version', version: 1, status: 'approved', approvalPath: [], approvalStep: 0, issues: [], gross: '123.45', lines: [], netSnapshot: null }] };
  view.state.selectedVersion.value = 1;
  assert.equal(view.state.actions.value.includes('export'), true);
  assert.equal(view.renderedText().includes('下载加密工资表'), true);
  await view.state.selectAction('export');
  assert.equal(view.state.action.value, 'export');
  view.state.filePassword.value = 'fictional-file-password';
  view.auth.user.loginMode = 'test';
  assert.equal(view.state.action.value, undefined);
  assert.equal(view.state.filePassword.value, '');
});

test('formal session still reads its own payslip and records a displayed detail once', async t => {
  const view = mount(t, 'MyPayslipsView.vue', 'formal'); await flush();
  assert.equal(view.renderedText().includes('123.45'), true);
  view.state.detailElement.value = { isConnected: true };
  await view.state.recordView(); await flush();
  assert.equal(view.calls.filter(call => call === 'view').length, 1);
  assert.equal(view.state.detail.value.viewedAt, '2037-03-02');
});
