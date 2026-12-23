import { randomUUID } from 'node:crypto';
import { projectPayrollMonthlyRoster } from './payroll-monthly-roster';

const subject = randomUUID(), otherSubject = randomUUID(), company = subject, otherCompany = randomUUID();
const person = randomUUID(), missing = randomUUID(), excluded = randomUUID(), elsewhere = randomUUID();
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
const employment = (id: string, companyId: string | null = company, extra: object = {}): any => ({
  id: randomUUID(), userId: id, contractSubjectId: companyId, effectiveFrom: date('2026-10-01'), effectiveTo: null,
  entryDate: date('2026-10-01'), leaveDate: null, createdAt: date('2026-01-01'), employeeStatus: 'active', employeeNo: id.slice(0, 6),
  user: { id, name: `Fictional ${id.slice(0, 6)}`, employeeNo: id.slice(0, 6) }, ...extra,
});
const policy = (payer = subject, scope: object = { employeeIds: [], affiliationCompanyIds: [company], excludedEmployeeIds: [excluded] }, extra: object = {}): any => ({
  id: randomUUID(), subjectId: payer, effectiveFrom: date('2026-10-01'), effectiveTo: null,
  config: { employeeScope: { evidenceRef: 'Fictional approved payroll scope', ...scope } }, ...extra,
});
function fixture() {
  return { subjectId: subject, month: '2026-10', includeUnassigned: true,
    policies: [policy(), policy(otherSubject, { employeeIds: [], affiliationCompanyIds: [otherCompany] })], releases: [],
    employments: [employment(person), employment(missing, null), employment(excluded), employment(elsewhere, otherCompany)] };
}

describe('monthly payroll roster explanation', () => {
  it('flags a conflicting exclusion and missing company without counting another company', () => {
    const result = projectPayrollMonthlyRoster(fixture());
    expect(result.map(row => [row.employeeId, row.status]).sort()).toEqual([[person, 'included'], [missing, 'unassigned'], [excluded, 'conflict']].sort());
    expect(result.find(row => row.employeeId === person)?.workDates).toHaveLength(31);
    expect(result.find(row => row.employeeId === missing)?.reason).toContain('所属公司');
  });
  it('does not disclose unassigned or unrelated people to a subject-only reader', () => {
    const result = projectPayrollMonthlyRoster({ ...fixture(), includeUnassigned: false });
    expect(result.map(row => row.employeeId).sort()).toEqual([person, excluded].sort());
  });
  it('uses effective employment days instead of current account status or full-month assumptions', () => {
    const s = fixture(); s.employments = [employment(person, company, { entryDate: date('2026-10-15'), leaveDate: date('2026-10-20'), employeeStatus: 'resigned' })];
    const result = projectPayrollMonthlyRoster(s);
    expect(result[0].status).toBe('included'); expect(result[0].workDates).toHaveLength(6);
    expect(result[0].workDates[0]).toBe('2026-10-15'); expect(result[0].workDates.at(-1)).toBe('2026-10-20');
  });
  it('isolates one overlapping employment as a conflict while keeping other candidates visible', () => {
    const s = fixture(); s.employments.push(employment(person, otherCompany));
    const result = projectPayrollMonthlyRoster(s);
    expect(result.find(row => row.employeeId === person)?.status).toBe('conflict');
    expect(result.find(row => row.employeeId === missing)?.status).toBe('unassigned');
  });
  it('flags same-person same-day payer overlap without exposing other payer identifiers', () => {
    const s = fixture(); s.policies.push(policy(otherSubject, { employeeIds: [person] }));
    const result = projectPayrollMonthlyRoster(s).find(row => row.employeeId === person)!;
    expect(result.status).toBe('conflict'); expect(JSON.stringify(result)).not.toContain(otherSubject);
  });
  it('keeps all archive days when a successor expires without reviving any old exclusion', () => {
    const s = fixture(), old = s.policies[0];
    const next = policy(subject, { employeeIds: [person] }, { effectiveFrom: date('2026-10-10'), effectiveTo: date('2026-10-15') });
    old.config.employeeScope.excludedEmployeeIds = [person];
    s.policies = [old, next]; (s.releases as any[]).push({ ruleId: next.id, previousParameterId: old.id });
    const result = projectPayrollMonthlyRoster(s).find(row => row.employeeId === person)!;
    expect(result.workDates).toHaveLength(31); expect(result.status).toBe('conflict');
    s.employments = [employment(person, company, { entryDate: date('2026-10-16') })];
    expect(projectPayrollMonthlyRoster(s)[0].status).toBe('included');
  });
  it('never discovers employees through an old nomination without a valid archive period', () => {
    const s = fixture(); s.policies = [policy(subject, { employeeIds: [person] })]; s.employments = [];
    expect(projectPayrollMonthlyRoster(s)).toEqual([]);
  });
  it('includes local active employees before a wage policy exists', () => {
    const s = fixture(); s.policies = [];
    const rows = projectPayrollMonthlyRoster({ ...s, includeUnassigned: false });
    expect(rows.map(row => row.employeeId).sort()).toEqual([person, excluded].sort());
    expect(rows.every(row => row.status === 'included' && row.workDates.length === 31)).toBe(true);
  });
  it('shows only local dates of a transfer and uses the local employee number', () => {
    const s = fixture(); s.policies = [];
    s.employments = [employment(person, subject, { effectiveTo: date('2026-10-03'), employeeNo: 'LOCAL' }),
      employment(person, otherSubject, { effectiveFrom: date('2026-10-04'), employeeNo: 'OTHER' })];
    const result = projectPayrollMonthlyRoster(s);
    expect(result).toMatchObject([{ employeeNo: 'LOCAL', status: 'conflict', workDates: ['2026-10-01','2026-10-02','2026-10-03'] }]);
    expect(JSON.stringify(result)).not.toContain(otherSubject);
    expect(JSON.stringify(result)).not.toContain('OTHER');
  });
  it('distinguishes a global historical conflict from a conflict in the reviewed subject scope', () => {
    const s = fixture(); s.employments.push(employment(elsewhere, otherCompany));
    expect(projectPayrollMonthlyRoster(s).find(row => row.employeeId === elsewhere)).toBeUndefined();
    s.employments.push(employment(person, company));
    expect(projectPayrollMonthlyRoster(s).find(row => row.employeeId === person)).toMatchObject({ status: 'conflict', relevantToSubject: true });
  });
});
