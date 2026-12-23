'use strict';

const assert = require('node:assert/strict');

async function withFifthCompany(db, fixture) {
  assert.ok(fixture.fictional && fixture.task === 'payroll-readiness-gaps-20261211');
  const [identity] = await db.$queryRawUnsafe('SELECT current_database() AS db, current_user AS role');
  assert.ok(identity.db === 'hrm_payroll_gaps_20261211' && identity.role === identity.db);
  const { hr, admin } = fixture.actorIds;
  return db.$transaction(async tx => {
    assert.equal(fixture.subjects.length, 4);
    const key = 'payroll_monthly_priority_subject_ids';
    const value = fixture.subjects.map(company => company.id);
    await tx.systemConfig.upsert({ where: { key }, create: { key, value }, update: { value } });
    const name = '虚构·发薪公司戊', employeeNo = 'PAY-ARCHIVE-5';
    let company = await tx.contractSubject.findUnique({ where: { name } });
    if (!company) {
      company = await tx.contractSubject.create({ data: { name } });
      const { deptId } = await tx.user.findUniqueOrThrow({ where: { id: hr } });
      const employee = await tx.user.create({ data: { employeeNo, name: '虚构·戊公司员工', deptId,
        status: 'active', accountType: 'service', sysRole: 'employee' } });
      const entryDate = new Date('2026-10-01');
      await tx.employmentRecord.create({ data: { userId: employee.id, employeeNo, deptId, contractSubjectId: company.id,
        effectiveFrom: entryDate, entryDate, employeeStatus: 'active', changeType: 'initial', sourceType: 'initial', createdById: hr } });
      await tx.payrollGrant.create({ data: { subjectId: company.id, userId: hr, grantedById: admin,
        capabilities: ['attendance_edit', 'attendance_seal', 'payroll_edit', 'payroll_view'] } });
    }
    const employee = await tx.user.findUniqueOrThrow({ where: { employeeNo }, select: { id: true, employeeNo: true } });
    const prepared = { ...fixture, subjects: [...fixture.subjects, { id: company.id, name, employees: [employee] }] };
    if (process.env.PAYROLL_INSIGHTS_FIXTURE === 'true') await require('./payroll-insights.fixture.cjs').seedInsights(tx, prepared);
    return prepared;
  });
}
module.exports = { withFifthCompany };
