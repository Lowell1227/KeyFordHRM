import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { payrollHash } from './payroll-transaction';
import { payrollParameterDefinition } from './payroll-parameter-definition';
import { assertFormalPayrollRuleEmployments, assertFormalPayrollScopeAvailable, readPayrollScopeCandidates } from './payroll-employment-scope';

import { readArchivePayrollRoster, readFormalPayrollEmployments } from './payroll-archive-roster';

async function readFormalPayrollAssignments(tx: any, subjectId: string, month: string) {
  const records = await readFormalPayrollEmployments(tx, subjectId, month);
  return new Map(records.map(row => [row.userId, row.payrollAssignment.workDates]));
}

const employee = randomUUID(), otherEmployee = randomUUID(), subject = randomUUID(), otherSubject = randomUUID();
const date = (value: string) => new Date(value);
function policy(id: string, subjectId = subject, ids = [employee], from = '2026-11-01', to: string | null = null): any {
  return { id, subjectId, domain: 'formal', status: 'active', version: 1, effectiveFrom: date(from), effectiveTo: to ? date(to) : null,
    config: { employeeScope: { employeeIds: ids, evidenceRef: 'Fictional payer approval' } } };
}
function approved(row: any, previousParameterId: string | null = null): any {
  return { id: `release:${row.id}`, ruleId: row.id, subjectId: row.subjectId, domain: 'formal', status: 'approved', kind: 'rule',
    previousParameterId, parameterVersion: row.version, snapshotHash: payrollHash(payrollParameterDefinition('rule', row)) };
}
function fixture() {
  const p = policy('original'), state = { policies: [p], releases: [approved(p)], employments: [{ id: 'employment', userId: employee,
    contractSubjectId: subject, effectiveFrom: date('2026-11-10'), effectiveTo: date('2026-11-20'), createdAt: date('2026-01-01'),
    employeeStatus: 'active', entryDate: date('2026-11-12'), leaveDate: date('2026-11-18'), employeeNo: 'FICTIONAL',
    user: { id: employee, name: 'Fictional employee', employeeNo: 'FICTIONAL', accountType: 'employee', deletedAt: null } }] as any[] };
  const tx: any = { payrollPolicy: { findMany: jest.fn(async ({ where }) => state.policies.filter(row => (!where.subjectId || row.subjectId === where.subjectId) && row.status === 'active')) },
    payrollParameterRelease: { findMany: jest.fn(async ({ where }) => state.releases.filter(row => row.status === 'approved' && (!where.subjectId || row.subjectId === where.subjectId))) },
    employmentRecord: { findMany: jest.fn(async ({ where }) => state.employments.filter(({ user, userId }) => {
      const account = where.user?.accountType;
      const ids = where.AND.find((part: any) => part.userId)?.userId.in;
      return (!ids || ids.includes(userId))
        && (!account || (account.in ? account.in.includes(user.accountType) : account === user.accountType))
        && (where.user?.deletedAt !== null || user.deletedAt === null);
    })) } };
  return { state, tx };
}
function mixedAccounts() {
  const s = fixture(), employment = s.state.employments[0];
  employment.employeeStatus = 'resigned';
  employment.user.archivedAt = date('2026-11-19');
  for (const accountType of ['test', 'service', 'employee']) {
    const userId = randomUUID();
    s.state.employments.push({ ...employment, id: randomUUID(), userId, employeeStatus: 'active',
      user: { id: userId, accountType, deletedAt: accountType === 'employee' ? date('2026-11-19') : null } });
  }
  return s;
}
describe('dated archive payroll scope and legacy policy safeguards', () => {
  it.each(['named', 'affiliation'])('filters non-employees and deletions but preserves resigned employees for %s rules', async source => {
    const s = mixedAccounts(), scope = s.state.policies[0].config.employeeScope;
    if (source === 'named') scope.employeeIds = s.state.employments.map(row => row.userId);
    else Object.assign(scope, { employeeIds: [], affiliationCompanyIds: [otherSubject] });
    s.state.releases[0] = approved(s.state.policies[0]);
    const assignments = await readFormalPayrollAssignments(s.tx, subject, '2026-11');
    expect([...assignments.keys()]).toEqual([employee]);
    expect(assignments.get(employee)).toHaveLength(7);
    expect((await readFormalPayrollEmployments(s.tx, subject, '2026-11')).map(row => row.userId)).toEqual([employee]);
    for (const [query] of s.tx.employmentRecord.findMany.mock.calls) {
      expect(query.where.user).toEqual({ accountType: 'employee', deletedAt: null });
    }
  });
  it('cannot publish an explicit formal rule for a test identity with an employment record', async () => {
    const s = mixedAccounts(), rule = policy('invalid', subject, [s.state.employments[1].userId]);
    rule.config.workCalendars = { '2026-11': {} };
    await expect(assertFormalPayrollRuleEmployments(s.tx, rule)).rejects.toThrow(ConflictException);
  });
  it('allows test identities only for validation, in both company nomination and timeline queries', async () => {
    const s = mixedAccounts(), scope = { employeeIds: [], affiliationCompanyIds: [subject], evidenceRef: 'Fixture' };
    const rows = await readPayrollScopeCandidates(s.tx, '2026-11', [scope], 'validation');
    expect(rows.map(row => row.userId)).toEqual([employee, s.state.employments[1].userId, s.state.employments[2].userId]);
  });
  it('ignores an old explicit nomination of a test account when checking overlaps with a company rule', async () => {
    const s = mixedAccounts(), old = s.state.policies[0], candidate = policy('candidate', otherSubject, []);
    old.config.employeeScope.employeeIds = [s.state.employments[1].userId];
    s.state.releases[0] = approved(old);
    candidate.config.employeeScope.affiliationCompanyIds = [otherSubject];
    await expect(assertFormalPayrollScopeAvailable(s.tx, candidate, null)).resolves.toBeUndefined();
  });
  it.each(['formal', 'validation'] as const)('uses the archive without a reviewed wage rule in %s', async domain => {
    const s = fixture(); s.state.releases = [];
    const rows = await readArchivePayrollRoster(s.tx, subject, '2026-11', domain);
    expect(rows).toMatchObject([{ employeeId: employee, status: 'included', assignmentSource: 'company' }]);
    expect(rows[0].workDates).toHaveLength(7);
    expect(await readArchivePayrollRoster(s.tx, otherSubject, '2026-11', domain)).toEqual([]);
  });
  it('keeps actual contract history intact and annotates only explicitly assigned employment dates', async () => {
    const s = fixture(), before = JSON.stringify(s.state.employments);
    const records = await readFormalPayrollEmployments(s.tx, subject, '2026-11');
    expect(records[0].contractSubjectId).toBe(subject);
    expect(records[0].payrollAssignment).toMatchObject({ subjectId: subject, workDates: expect.arrayContaining(['2026-11-12', '2026-11-18']) });
    expect(records[0].payrollAssignment.workDates).not.toContain('2026-11-11'); expect(records[0].payrollAssignment.workDates).not.toContain('2026-11-19');
    expect(JSON.stringify(s.state.employments)).toBe(before);
  });
  it('keeps an employee on the roster across legacy rule changes', async () => {
    const s = fixture(), next = policy('next', subject, [otherEmployee], '2026-11-10', '2026-11-15');
    Object.assign(s.state.employments[0], { effectiveFrom: date('2026-11-01'), entryDate: date('2026-11-01') });
    s.state.employments.push({ ...s.state.employments[0], id: 'successor-employment', userId: otherEmployee,
      user: { ...s.state.employments[0].user, id: otherEmployee } });
    s.state.policies.push(next); s.state.releases.push(approved(next, 'original'));
    const days = await readFormalPayrollAssignments(s.tx, subject, '2026-11');
    expect(days.get(employee)).toHaveLength(18); expect(days.get(otherEmployee)).toHaveLength(18);
    expect(days.get(employee)).toContain('2026-11-16');
  });
  it('blocks a conflicting approved nomination in a different company, never redirects the employee', async () => {
    const s = fixture(); s.state.policies[0].status = 'draft';
    const other = policy('other', otherSubject); s.state.policies.push(other); s.state.releases.push(approved(other));
    await expect(readFormalPayrollAssignments(s.tx, subject, '2026-11')).rejects.toThrow(ConflictException);
    expect(await readFormalPayrollEmployments(s.tx, otherSubject, '2026-11')).toEqual([]);
  });
  it('rejects a changed reviewed definition rather than trusting active status alone', async () => {
    const s = fixture(); s.state.policies[0].config.employeeScope.employeeIds = [otherEmployee];
    await expect(readFormalPayrollAssignments(s.tx, subject, '2026-11')).rejects.toThrow(ConflictException);
  });
  it.each(['start', 'end', 'open'])('blocks an employee assigned to different payers during an inclusive overlap: %s', async edge => {
    const s = fixture(), candidate = policy('candidate', otherSubject, [employee], edge === 'end' ? '2026-11-30' : '2026-11-01', edge === 'open' ? null : '2026-11-30');
    await expect(assertFormalPayrollScopeAvailable(s.tx, candidate, null)).rejects.toThrow(ConflictException);
  });
  it('permits adjacent nonoverlapping payer assignments and distinct employees', async () => {
    const s = fixture(); s.state.policies[0].effectiveTo = date('2026-11-30'); s.state.releases[0] = approved(s.state.policies[0]);
    await expect(assertFormalPayrollScopeAvailable(s.tx, policy('candidate', otherSubject, [employee], '2026-12-01'), null)).resolves.toBeUndefined();
    await expect(assertFormalPayrollScopeAvailable(s.tx, policy('distinct', otherSubject, [otherEmployee]), null)).resolves.toBeUndefined();
  });
  it('honors replacement scope removal after its successor expires during cross-subject checks', async () => {
    const s = fixture(), removed = policy('removed', subject, [otherEmployee], '2026-11-10', '2026-11-15');
    s.state.policies.push(removed); s.state.releases.push(approved(removed, 'original'));
    await expect(assertFormalPayrollScopeAvailable(s.tx, policy('candidate', otherSubject, [employee], '2026-11-16'), null)).resolves.toBeUndefined();
  });
  it('does not treat an unapproved payer policy as an assignment', async () => {
    const s = fixture(); s.state.releases = [];
    await expect(assertFormalPayrollScopeAvailable(s.tx, policy('candidate', otherSubject), null)).resolves.toBeUndefined();
  });
  it('rechecks duplicate explicit payer assignments when reading a month, not just when publishing a rule', async () => {
    const s = fixture(), duplicate = policy('duplicate', otherSubject);
    s.state.policies.push(duplicate); s.state.releases.push(approved(duplicate));
    await expect(readFormalPayrollAssignments(s.tx, subject, '2026-11')).rejects.toThrow(ConflictException);
    expect(await readFormalPayrollEmployments(s.tx, otherSubject, '2026-11')).toEqual([]);
  });
  it('does not assign other companies or new arrivals to a legacy group payer', async () => {
    const s = fixture(), companyA = randomUUID(), companyB = randomUUID();
    s.state.policies[0].config.employeeScope = { employeeIds: [], affiliationCompanyIds: [companyA, companyB], evidenceRef: 'Group payroll' };
    s.state.releases[0] = approved(s.state.policies[0]);
    Object.assign(s.state.employments[0], { contractSubjectId: companyA });
    s.state.employments.push({ ...s.state.employments[0], id: 'new-arrival', userId: otherEmployee, contractSubjectId: companyB,
      effectiveFrom: date('2026-12-03'), entryDate: date('2026-12-03'), effectiveTo: null, leaveDate: null });
    expect(await readFormalPayrollEmployments(s.tx, subject, '2026-11')).toEqual([]);
    expect(await readFormalPayrollEmployments(s.tx, subject, '2026-12')).toEqual([]);
    const rows = await readArchivePayrollRoster(s.tx, companyB, '2026-12', 'formal');
    expect(rows[0].status).toBe('conflict');
    expect(rows[0].workDates).toHaveLength(29);
    await expect(readFormalPayrollEmployments(s.tx, companyB, '2026-12')).rejects.toThrow(ConflictException);
  });
  it('keeps legacy overlap checks without letting an old exception redirect payroll', async () => {
    const s = fixture(), company = randomUUID();
    s.state.policies[0].config.employeeScope = { employeeIds: [], affiliationCompanyIds: [company], evidenceRef: 'Default' };
    s.state.releases[0] = approved(s.state.policies[0]);
    Object.assign(s.state.employments[0], { contractSubjectId: company });
    const duplicate = policy('duplicate', otherSubject, []);
    duplicate.config.employeeScope.affiliationCompanyIds = [company];
    await expect(assertFormalPayrollScopeAvailable(s.tx, duplicate, null)).rejects.toThrow(ConflictException);
    await expect(assertFormalPayrollScopeAvailable(s.tx, policy('split', otherSubject), null)).rejects.toThrow(ConflictException);
    s.state.policies[0].config.employeeScope.excludedEmployeeIds = [employee];
    s.state.releases[0] = approved(s.state.policies[0]);
    const split = policy('split', otherSubject);
    await expect(assertFormalPayrollScopeAvailable(s.tx, split, null)).resolves.toBeUndefined();
    s.state.policies.push(split); s.state.releases.push(approved(split));
    expect(await readFormalPayrollEmployments(s.tx, subject, '2026-11')).toHaveLength(0);
    expect(await readFormalPayrollEmployments(s.tx, otherSubject, '2026-11')).toHaveLength(0);
    await expect(readFormalPayrollEmployments(s.tx, company, '2026-11')).rejects.toThrow(ConflictException);
  });
  it('blocks a duplicate assignment introduced by a later employment transfer', async () => {
    const s = fixture(), company = randomUUID(), mapped = policy('mapped', otherSubject, []);
    mapped.config.employeeScope.affiliationCompanyIds = [company];
    s.state.policies.push(mapped); s.state.releases.push(approved(mapped));
    expect(await readFormalPayrollEmployments(s.tx, subject, '2026-11')).toHaveLength(1);
    Object.assign(s.state.employments[0], { contractSubjectId: company });
    expect(await readFormalPayrollEmployments(s.tx, subject, '2026-11')).toEqual([]);
    expect(await readFormalPayrollEmployments(s.tx, otherSubject, '2026-11')).toEqual([]);
    await expect(readFormalPayrollEmployments(s.tx, company, '2026-11')).rejects.toThrow(ConflictException);
  });
  it('holds both sides of a mid-month transfer for review before calculation', async () => {
    const s = fixture(), companyA = subject, companyB = otherSubject;
    s.state.policies[0].config.employeeScope = { employeeIds: [], affiliationCompanyIds: [companyA], evidenceRef: 'First' };
    s.state.releases[0] = approved(s.state.policies[0]);
    const second = policy('second', otherSubject, []);
    second.config.employeeScope.affiliationCompanyIds = [companyB];
    await expect(assertFormalPayrollScopeAvailable(s.tx, second, null)).resolves.toBeUndefined();
    s.state.policies.push(second); s.state.releases.push(approved(second));
    Object.assign(s.state.employments[0], { contractSubjectId: companyA, effectiveTo: date('2026-11-14') });
    s.state.employments.push({ ...s.state.employments[0], id: 'transfer', contractSubjectId: companyB, effectiveFrom: date('2026-11-15'), effectiveTo: null });
    await expect(readFormalPayrollEmployments(s.tx, subject, '2026-11')).rejects.toThrow(/调动/);
    await expect(readFormalPayrollEmployments(s.tx, otherSubject, '2026-11')).rejects.toThrow(/调动/);
    expect((await readArchivePayrollRoster(s.tx, subject, '2026-11','formal'))[0].workDates).toEqual(['2026-11-12', '2026-11-13', '2026-11-14']);
    expect((await readArchivePayrollRoster(s.tx, otherSubject, '2026-11','formal'))[0].workDates).toEqual(['2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18']);
  });
});
