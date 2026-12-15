const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { compileScript, parse } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../src/views/compensation/payroll');
function load(file, deps = {}) {
  const filename = path.resolve(root, file);
  const m = new Module(filename, module);
  m.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = m.require.bind(m);
  m.require = id => deps[id] ?? (id.startsWith('.') ? load(path.resolve(path.dirname(filename), id + '.ts'), deps) : original(id));
  const raw = fs.readFileSync(filename, 'utf8');
  const source = file.endsWith('.vue') ? compileScript(parse(raw).descriptor, { id: file }).content : raw;
  m._compile(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
  return m.exports;
}
const review = load('payroll-material-reviews.ts');
const subject = (id, ...capabilities) => ({ id, name: '虚构公司' + id, capabilities });
const A = subject('a', 'payroll_approve'), B = subject('b', 'payroll_parameter_review'), C = subject('c', 'payroll_edit');
const release = (subjectId, values = {}) => ({ subjectId, kind: 'rule', snapshot: { effectiveFrom: '2025-01-01', effectiveTo: null },
  status: 'pending', reviewerId: 'me', submittedById: 'other', ...values });
test('month applies to rules and standards by interval, never by submission or deduction payment date', () => {
  const rule = release(B.id);
  const partial = release(B.id, { kind: 'standard', snapshot: { effectiveFrom: '2026-10-31', effectiveTo: '2026-10-31' } });
  const future = release(B.id, { snapshot: { effectiveFrom: '2026-11-01' } });
  const deduction = release(B.id, { kind: 'deduction', snapshot: { effectiveFrom: '2026-12-20', payDate: '2026-12-20' } });
  assert.deepEqual(review.materialScope(B, [rule, partial, future, deduction], '2026-10'), [rule, partial, deduction]);
  assert.throws(() => review.materialScope(B, [release(A.id)], '2026-10'));
  assert.equal(review.matchesReview(B, rule, 'me', 'mine'), true);
  for (const changed of [{ status: 'approved' }, { reviewerId: 'another' }, { submittedById: 'me' }, { subjectId: 'other' }])
    assert.equal(review.matchesReview(B, { ...rule, ...changed }, 'me', 'mine'), false);
  assert.equal(review.matchesReview(C, release(C.id), 'me', 'mine'), false);
});
const flush = async () => { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); };
async function fixture(t, api) {
  const props = vue.reactive({ companies: [A, B, C].map(subject => ({ subject })), month: '2026-10', stage: 'check', refreshKey: 0, suspended: false });
  const context = { user: { id: 'me' }, token: 'test' }, links = [];
  const component = load('PayrollMyReviews.vue', {
    'vue-router': { useRouter: () => ({ resolve: target => { links.push(target); return { href: target.path }; } }) },
    '@/stores/auth.store': { useAuthStore: () => context },
    '@/router/payroll-return-context': { monthlyOriginQuery: (month, stage, ids) => ({ originMonth: month, originStage: stage, originSubjects: ids.join(',') }) },
    '@/api/payroll.api': { payrollApi: api },
  }).default;
  const scope = vue.effectScope(), priorWindow = globalThis.window;
  globalThis.window = { open: (_, target, flags) => { assert.equal(target, '_blank'); assert.match(flags, /noopener/); } };
  t.after(() => { scope.stop(); if (priorWindow === undefined) delete globalThis.window; else globalThis.window = priorWindow; });
  const state = scope.run(() => component.setup(props, { expose() {} }));
  await flush(); return { state, props, links };
}
test('mixed responsibilities use only authorized companies and preserve the complete original scope in new tabs', async t => {
  const batches = [], materials = [];
  const { state, links } = await fixture(t, {
    batches: async (id, month) => {
      batches.push(id);
      return ['approved', 'pending'].map(status => ({ id: status, month, subjectId: id, status, purpose: 'validation',
        versions: [{ status, version: 1, submittedById: 'other', approvalPath: ['me'], approvalStep: 0, reviewerCount: 0 }] }));
    },
    parameterReleases: async id => {
      materials.push(id);
      return [release(id), release(id, { kind: 'deduction' }), release(id, { submittedById: 'me', reviewerId: 'someone' })];
    },
  });
  assert.deepEqual(batches, ['a']); assert.deepEqual(materials, ['b','c']);
  const counts = state.counts.value;
  assert.deepEqual([counts.approval, counts.records, counts.mine, counts.submitted, counts.deductions], [1, 2, 1, 1, 1]);
  for (const key of ['records', 'mine', 'submitted', 'deductions']) state.open(key);
  assert.deepEqual(links.map(link => link.query.subjectIds), ['a', 'b', 'c', 'b,c']);
  assert.ok(links.every(link => link.query.originStage === 'check' && link.query.originSubjects === 'a,b,c' && link.query.month === '2026-10'));
  assert.equal(links.at(-1).query.reviewKind, 'deductions');
});
test('late, wrong-month and failed sources cannot masquerade as verified zeroes', async t => {
  let finish;
  const delayed = new Promise(resolve => { finish = resolve; });
  const { state, props, links } = await fixture(t, {
    batches: async (id, month) => month === '2026-10' ? delayed : [{ subjectId: id, month: '2026-10' }],
    parameterReleases: async id => { if (id === 'b') throw Error('failed'); return []; },
  });
  props.month = '2026-11'; await flush(); finish([]); await flush();
  assert.equal(state.counts.value.mineError, 1);
  assert.equal(state.count('mine', [B], state.counts.value.mineError), '待核实');
  assert.equal(state.counts.value.approvalError, 1);
  props.suspended = true; await flush(); state.open('approval');
  assert.equal(state.counts.value, undefined); assert.deepEqual(links, []);
});
