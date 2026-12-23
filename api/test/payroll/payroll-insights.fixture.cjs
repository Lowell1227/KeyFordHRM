'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

// Synthetic approval for the read-only report. No grants, payments or messages.
async function seedInsights(tx, fixture) {
  const database = 'hrm_payroll_gaps_20261211', task = 'payroll-readiness-gaps-20261211';
  const month = '2026-10', domain = 'validation', name = '虚构·发薪公司戊';
  const [identity] = await tx.$queryRaw`SELECT current_database() AS db, current_user AS role`;
  assert.ok(identity.db === database && identity.role === database && !tx.$transaction);
  assert.ok(fixture.fictional === true && fixture.task === task && fixture.month === month && fixture.subjects.length === 5);
  const marker = await tx.systemConfig.findUniqueOrThrow({ where: { key: 'local_preview_fixture_v1' } });
  assert.ok(marker.value.fictional === true && marker.value.task === task);
  const company = fixture.subjects[4], subjectId = company.id;
  assert.ok(company.name === name && company.employees.length === 1);
  const [{ id: employeeId, employeeNo }] = company.employees;
  assert.equal(employeeNo, 'PAY-ARCHIVE-5');
  const { hr, approver } = fixture.actorIds;
  assert.equal(await tx.contractSubject.count({ where: { id: subjectId, name } }), 1);
  assert.equal(await tx.user.count({ where: { accountType: 'service', OR: [
    { id: hr, employeeNo: 'HR001' }, { id: approver, employeeNo: 'VP001' }, { id: employeeId, employeeNo },
  ] } }), 3);
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'payroll:' + domain + ':' + subjectId}, 0))`;
  const existing = await tx.payrollBatch.findFirst({ where: { subjectId, purpose: domain, month }, select: { id: true } });
  if (existing) return existing.id;
  const job = await tx.employmentRecord.findFirstOrThrow({
    where: { userId: employeeId, employeeNo, contractSubjectId: subjectId, effectiveFrom: new Date('2026-10-01') },
    select: { id: true, userId: true, contractSubjectId: true, effectiveFrom: true, effectiveTo: true, employeeNo: true,
      user: { select: { name: true } } },
  });
  const sources = JSON.parse(JSON.stringify({ months: [{ month, sources: {
    month, subjectId, domain, approvalMode: 'approval_only', employments: [job], fictional: true,
  } }] }));
  const sourceHash = createHash('sha256').update(JSON.stringify(sources)).digest('hex');
  const amounts = { fixed: '4800.00', absence: '-80.00', overtime: '160.00', performance: '300.00', adjustment: '20.00' };
  const now = new Date();
  const batch = await tx.payrollBatch.create({ data: {
    subjectId, purpose: domain, month, payMonth: '2026-11', version: 3, status: 'approved', createdById: hr,
    versions: { create: {
      version: 1, status: 'approved', sources, sourceHash, issues: [], gross: '5200.00', createdAt: now,
      calculatedById: hr, submittedById: hr, submittedAt: now, approvedAt: now, approvalPath: [approver], reviewerCount: 0, approvalStep: 1,
      decisions: { create: { actorId: approver, step: 0, action: 'approve', note: '虚构分析样例' } },
      lines: { create: Object.entries(amounts).map(([itemCode, amount]) => ({
        employeeId, attributionMonth: month, itemCode, status: 'ready', amount, entitlement: amount, paidBefore: '0.00',
        evidence: { employeeNo, employeeName: job.user.name, fictional: true },
      })) },
    } },
  }, select: { id: true, versions: { select: { lines: { select: { id: true, itemCode: true } } } } } });
  await tx.payrollReservation.createMany({ data: batch.versions[0].lines.map(line => ({
    subjectId, employeeId, domain, attributionMonth: month, itemCode: line.itemCode, lineId: line.id,
  })) });
  return batch.id;
}

module.exports = { seedInsights };
