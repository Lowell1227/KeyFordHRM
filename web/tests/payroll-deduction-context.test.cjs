const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), ts = require('typescript');
function helpers() {
  const file = path.resolve(__dirname, '../src/views/compensation/payroll/payroll-deduction-context.ts'), m = new Module(file, module);
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
const batch = (id, payDate, extra = {}) => ({ id, subjectId: 'a', month: '2026-10', status: 'calculated', versions: [{ version: 1, payDate }], ...extra });
const row = (id, date, status = 'active', employeeId = 'one') => ({ id, payDate: date, status, employeeId });
test('deduction dates come from the latest current-month non-voided calculation, never the attribution month or old profiles', () => {
  const h = helpers();
  assert.deepEqual(h.deductionCalculationDates([batch('one', '2026-11-10'), batch('void', '2026-11-20', { status: 'voided' })], 'a', '2026-10'), { dates: ['2026-11-10'], complete: true });
  assert.deepEqual(h.deductionCalculationDates([], 'a', '2026-11'), { dates: [], complete: false });
  assert.deepEqual(h.deductionCalculationDates([batch('old', '2026-11-10', { month: '2026-09' })], 'a', '2026-10'), { dates: [], complete: false });
  assert.deepEqual(h.deductionCalculationDates([batch('other', '2026-11-10', { subjectId: 'b' })], 'a', '2026-10'), { dates: [], complete: false });
  assert.deepEqual(h.deductionCalculationDates([batch('one', null, { versions: [{ version: 1, payDate: '2026-11-10' }, { version: 2, payDate: null }] })], 'a', '2026-10'), { dates: [], complete: false });
});
test('separate calculation dates stay separate and an undated or malformed latest version prevents automatic selection', () => {
  const h = helpers();
  assert.deepEqual(h.deductionCalculationDates([batch('one', '2026-11-10'), batch('two', '2026-11-20')], 'a', '2026-10'), { dates: ['2026-11-10', '2026-11-20'], complete: true });
  assert.equal(h.deductionCalculationDates([batch('one', '2026-11-10'), batch('unknown', null)], 'a', '2026-10').complete, false);
  assert.deepEqual(h.deductionCalculationDates([batch('invalid', '2026-02-30')], 'a', '2026-10'), { dates: [], complete: false });
});
test('current view includes only selected-date active and pending material; unknown date does not label old pending as this month', () => {
  const h = helpers(), rows = [row('active', '2026-11-10'), row('draft', '2026-11-10', 'draft'), row('pending', '2026-11-10', 'pending'), row('returned', '2026-11-10', 'returned'), row('history', '2026-11-10', 'disabled'), row('old-pending', '2026-10-10', 'pending')];
  assert.deepEqual(h.deductionContextRows(rows, 'applicable', '', '').map(r => r.id), []);
  assert.deepEqual(h.deductionContextRows(rows, 'applicable', '2026-11-10', '').map(r => r.id), ['active', 'draft', 'pending', 'returned']);
  assert.deepEqual(h.deductionContextRows(rows, 'all', '', '').map(r => r.id), rows.map(r => r.id));
  assert.deepEqual(h.deductionContextRows([...rows, row('other', '2026-11-10', 'active', 'two')], 'applicable', '2026-11-10', 'two').map(r => r.id), ['other']);
});
