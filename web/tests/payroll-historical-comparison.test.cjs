const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), ts = require('typescript');
const file = path.resolve(__dirname, '../src/views/compensation/payroll/payroll-historical-comparison-form.ts');
test('historical comparison has a dedicated explicit-facts form', () => assert.equal(fs.existsSync(file), true));
test('signoff presents a reconciliation calculation date, never a payment fact', () => {
  const root = path.resolve(__dirname, '../src/views/compensation/payroll');
  assert.match(fs.readFileSync(path.join(root, 'PayrollReadinessPanel.vue'), 'utf8'), /<PayrollNetResults[^>]+purpose="reconciliation"/);
  const source = fs.readFileSync(path.join(root, 'PayrollNetResults.vue'), 'utf8');
  assert.match(source, /对账核算发放日/); assert.doesNotMatch(source, /历史实际发薪日/);
});
function load() {
  const m = new Module(file, module); m.paths = module.paths;
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, file);
  return m.exports;
}
test('new rows leave all financial facts blank, never inferred from calculated net', () => {
  const row = load().historicalDraft({ rows: [{ employeeId: 'F1', employeeName: 'Fictional', employeeNo: 'F01', result: { net: '83.00' } }] }, null)[0];
  assert.equal(row.socialInsurance, ''); assert.equal(row.housingFund, ''); assert.equal(row.incomeTax, ''); assert.equal(row.paymentsProvided, false);
});
test('explicit zero and multiple actual dates are valid, a missing value is sent as null', () => {
  const form = load(), row = { employeeId: 'F1', paymentsProvided: true, payments: [
    { paidOn: '2026-11-11', amount: '0', reference: 'F-ZERO' }, { paidOn: '2026-12-01', amount: '83.00', reference: 'F-SECOND' }],
    socialInsurance: '0', housingFund: '', incomeTax: '2.00', deductionReference: 'F-D', differenceReason: '', differenceReference: '' };
  assert.deepEqual(form.historicalErrors([row], 'F-REASON'), {});
  const payload = form.historicalRows([row])[0];
  assert.equal(payload.socialInsurance, '0'); assert.equal(payload.housingFund, null); assert.equal(payload.payments.length, 2);
});
test('rejects nonexistent dates, negatives, excess precision and missing voucher references near fields', () => {
  const errors = load().historicalErrors([{ paymentsProvided: true, payments: [{ paidOn: '2026-02-30', amount: '-1', reference: '' }],
    socialInsurance: '0.001', housingFund: '', incomeTax: '', deductionReference: '', differenceReason: '', differenceReference: '' }], '');
  for (const field of ['reason', '0.payments.0.paidOn', '0.payments.0.amount', '0.payments.0.reference', '0.socialInsurance']) assert.ok(errors[field], field);
});
test('date warnings compare actual dates with the calculation date without assigning a tax period', () => {
  const form = load();
  assert.equal(typeof form.historicalDateDifference, 'function');
  assert.equal(form.historicalDateDifference('2026-11-10', [{ paidOn: '2026-11-10' }, { paidOn: '2026-11-10' }]), false);
  assert.equal(form.historicalDateDifference('2026-11-10', [{ paidOn: '2026-12-01' }]), true);
  assert.equal(form.historicalDateDifference('2026-11-10', null), false);
  assert.equal(form.historicalDateDifference('2026-11-10', [{ paidOn: '' }]), false);
});
