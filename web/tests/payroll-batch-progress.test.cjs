const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const file = path.resolve(__dirname, '../src/views/compensation/payroll/payroll-batch-progress.ts');
const compiled = new Module(file, module);
compiled._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, file);
const { batchTasks, currentBatchTask } = compiled.exports;

function company() {
  const step = (id, key, status, count, section = 'batches') => ({ key, status, count, label: key, handler: null,
    detail: key, to: { label: key, path: '/payroll/' + section + '/' + id, query: { subjectId: 'company', month: '2026-12' } } });
  return { state: 'ready', subject: { id: 'company', name: '示例公司', capabilities: ['payroll_edit'] },
    summary: { subjectId: 'company', month: '2026-12', domain: 'formal', purpose: 'formal', steps: [],
      batchProgress: [
        { batchId: 'fix', version: 1, purpose: 'formal', correction: true,
          approval: step('fix', 'approval', 'waiting', 1), payment: null, payslip: null },
        { batchId: 'original', version: 2, purpose: 'formal', correction: false,
          approval: step('original', 'approval', 'complete', 0), payment: step('original', 'payment', 'complete', 0),
          payslip: step('original', 'payslip', 'pending', 3) },
      ] } };
}

test('keeps the original, unpaid/unsent counts and correction approval separate and rejects stale versions', () => {
  const row = company();
  const [correction, original] = batchTasks(row, 'finish');
  assert.equal(correction.approval.countText, '待审批 1 人');
  assert.equal(correction.payslip, null);
  assert.equal(original.payslip.countText, '待发布 3 人');
  assert.equal(original.payment.countText, '待登记 0 人');
  assert.equal(currentBatchTask(row, 'finish', original.payslip).to.path, '/payroll/batches/original');
  assert.equal(currentBatchTask(row, 'approve', original.payslip), undefined);
  assert.equal(currentBatchTask(row, 'approve', correction.approval).to.path, '/payroll/batches/fix');
  row.summary.batchProgress[1].version++;
  assert.equal(currentBatchTask(row, 'finish', original.payslip), undefined);
});

test('rejects stale, unapproved, foreign, historical and unauthorized actions', () => {
  for (const mutate of [
    row => { row.state = 'error'; },
    row => { row.summary.purpose = 'reconciliation'; },
    row => { row.summary.batchProgress[1].approval.status = 'waiting'; },
    row => { row.summary.batchProgress[1].payslip.to.query.month = '2026-11'; },
    row => { row.summary.batchProgress[1].payslip.to.query.subjectId = 'other'; },
    row => { row.summary.batchProgress[1].payslip.to.path = '/payroll/batches/fix'; },
    row => { row.subject.capabilities = ['payroll_view']; },
    row => { row.subject.capabilities = ['payroll_settle']; },
  ]) {
    const row = company(), previous = structuredClone(batchTasks(row, 'finish')[1].payslip);
    mutate(row);
    assert.equal(currentBatchTask(row, 'finish', previous), undefined);
  }
});

test('a result-only grant can see registration progress but does not inherit publication or approval actions', () => {
  const row = company();
  row.subject.capabilities = ['payroll_export'];
  const original = row.summary.batchProgress[1];
  original.payment.to.path = '/payroll/results/original';
  const rows = batchTasks(row, 'finish');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].approval.to, null);
  assert.equal(rows[0].payslip, null);
  assert.equal(rows[0].payment.to.path, '/payroll/results/original');
  original.payment.status = 'pending';
  assert.equal(batchTasks(row, 'finish')[0].payment.to, null);
  row.subject.capabilities = ['payroll_settle'];
  assert.equal(batchTasks(row, 'finish')[0].payment.to.path, '/payroll/results/original');
});
