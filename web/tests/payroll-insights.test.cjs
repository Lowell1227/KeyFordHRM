const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');

function load(name, imports) {
  const filename = path.resolve(__dirname, '../src', name);
  let source = fs.readFileSync(filename, 'utf8');
  if (filename.endsWith('.vue')) {
    const { descriptor } = parse(source);
    assert.deepEqual(compileTemplate({ source: descriptor.template.content, id: name, filename }).errors, []);
    source = compileScript(descriptor, { id: name }).content;
  }
  const m = new Module(filename, module);
  m.require = id => Object.hasOwn(imports, id) ? imports[id] : require(id);
  m._compile(ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText, filename);
  return m.exports;
}
const month = '2027-01';
function result(subjectId) {
  const gross = '9999999999999999.01';
  const items = ['fixed', 'absence', 'overtime', 'performance', 'adjustment'].map((code, i) => ({
    code, amount: i === 0 ? gross : '0.00',
  }));
  return {
    subjectId, month, domain: 'validation', change: null,
    current: { month, review: false, summary: { gross, people: 1, batches: 1, overtimePeople: 0, items,
      departments: [{ name: null, gross, people: 1 }] } },
    previous: { month: '2026-12', review: false, summary: null },
  };
}

test('rejects mismatched company, month, missing comparisons and even one cent of drift above safe integer precision', async () => {
  let payload = result('A');
  const api = load('api/payroll-insights.api.ts', { './http': { get: async () => payload } });
  const read = () => api.readPayrollInsights('A', month);
  assert.deepEqual(await read(), payload);
  for (const mutate of [
    v => v.subjectId = 'B', v => v.previous.month = month, v => v.change = '0.00',
    v => v.current.summary.departments[0].gross = '9999999999999999.02', v => v.current.summary.items.pop(),
    v => v.current.summary.items[0].amount = '9999999999999999.00', v => v.current.review = true,
  ]) {
    payload = result('A');
    mutate(payload);
    await assert.rejects(read, /范围无法核实/);
  }
});

test('a late report never replaces another company, and changing the account clears the figures', async t => {
  const route = vue.reactive({ path: '/payroll/insights', fullPath: 'A', query: { subjectId: 'A', month } });
  const auth = vue.reactive({ token: 'preview', payrollAccessSequence: 1, user: { id: 'reader', payrollAccess: {
    enabled: true, subjects: ['A', 'B'].map(id => ({ id, capabilities: ['payroll_view'] })),
  } } });
  const calls = [];
  const component = load('views/compensation/payroll/PayrollInsightsView.vue', {
    'vue-router': { useRoute: () => route, useRouter: () => ({}) },
    '@/api/payroll-insights.api': { readPayrollInsights: id => new Promise(resolve => calls.push(() => resolve(result(id)))) },
    '@/api/payroll.api': { payrollError: async e => e.message }, '@/stores/auth.store': { useAuthStore: () => auth },
    './payroll-state': {}, './PayrollScope.vue': {},
  }).default;
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const state = scope.run(() => component.setup({}, { expose() {} }));
  route.query.subjectId = route.fullPath = 'B';
  await vue.nextTick();
  calls[1]();
  await vue.nextTick();
  calls[0]();
  await vue.nextTick();
  assert.equal(state.data.value.subjectId, 'B');
  assert.equal(state.amount(state.summary.value.gross), '9,999,999,999,999,999.01');
  auth.user.id = 'other';
  assert.equal(state.data.value, undefined);
  route.query.subjectId = route.fullPath = 'unavailable';
  await vue.nextTick();
  assert.match(state.error.value, /权限/);
  assert.equal(calls.length, 2);
});
