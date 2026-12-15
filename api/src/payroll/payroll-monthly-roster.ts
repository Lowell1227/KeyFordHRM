import type { PayrollEmployeeScope } from './payroll-contracts';
import { selectEmploymentAt } from '@/employee-archives/employment-timeline';
import { normalizePayrollEmployeeScope, payrollScopeMatches } from './payroll-employment-scope';
import { effectivePayrollParameters } from './payroll-parameter-timeline';
import { payrollMonth } from './payroll-transaction';

export type MonthlyRosterStatus = 'included' | 'unassigned' | 'conflict' | 'excluded';
export type MonthlyRosterPerson = { id: string; name: string; employeeNo: string | null };
export type MonthlyRosterEmployment = {
  id: string; userId: string; contractSubjectId: string | null; effectiveFrom: Date; effectiveTo: Date | null;
  entryDate: Date | null; leaveDate: Date | null; createdAt: Date; employeeStatus: string; employeeNo: string | null;
  user: MonthlyRosterPerson;
};
export type MonthlyRosterPolicy = { id: string; subjectId: string; effectiveFrom: Date; effectiveTo: Date | null; config: unknown };
export type MonthlyRosterRow = { employeeId: string; name: string; employeeNo: string | null; status: MonthlyRosterStatus;
  reason: string; workDates: string[]; assignmentSource: 'company' | 'individual' | null;
  relevantToSubject?: boolean; archiveConflict?: boolean; archiveSubjectId?: string; suggestedByArchive?: boolean;
  handledElsewhere?: boolean };
export type MonthlyRosterInput = { subjectId: string; month: string; includeUnassigned: boolean;
  policies: MonthlyRosterPolicy[]; releases: Array<{ ruleId: string | null; previousParameterId: string | null }>;
  employments: MonthlyRosterEmployment[]; people?: MonthlyRosterPerson[] };

export function projectPayrollMonthlyRoster(input: MonthlyRosterInput): MonthlyRosterRow[] {
  const { start, end } = payrollMonth(input.month);
  const groups = new Map<string, MonthlyRosterEmployment[]>();
  for (const row of input.employments) groups.set(row.userId, [...(groups.get(row.userId) ?? []), row]);
  const people = new Map(input.employments.map(row => [row.userId, { ...row.user, employeeNo: row.employeeNo ?? row.user.employeeNo }]));
  for (const row of input.people ?? []) if (!people.has(row.id)) people.set(row.id, row);
  const scopes = new Map(input.policies.map(row => [row.id,
    (row.config as { employeeScope?: PayrollEmployeeScope } | null)?.employeeScope
      ? normalizePayrollEmployeeScope((row.config as { employeeScope: PayrollEmployeeScope }).employeeScope) : undefined]));
  const links = input.releases.flatMap(row => row.ruleId ? [{ parameterId: row.ruleId, previousParameterId: row.previousParameterId }] : []);
  const payers = [...new Set(input.policies.map(row => row.subjectId))];
  const dates: Array<{ date: string; at: Date; policies: MonthlyRosterPolicy[] }> = [];
  for (let value = +start; value <= +end; value += 86_400_000) {
    const at = new Date(value);
    dates.push({ date: at.toISOString().slice(0, 10), at, policies: payers.flatMap(payer =>
      effectivePayrollParameters(input.policies.filter(row => row.subjectId === payer), links, at)) });
  }
  const result: MonthlyRosterRow[] = [];
  for (const [id, person] of people) {
    const history = groups.get(id) ?? [], workDates: string[] = [];
    let conflict = false, missing = false, deliberateExclusion = false, hasEmployment = false, nominated = false;
    let relevantToSubject = false, archiveConflict = false;
    let companyAssignment = false, individualAssignment = false;
    const affiliations = new Set<string | null>();
    let handledElsewhere = false;
    for (const day of dates) {
      const own = day.policies.filter(row => row.subjectId === input.subjectId);
      const ownScopes = own.flatMap(row => scopes.get(row.id) ?? []);
      const explicitlyNamed = ownScopes.some(scope => scope.employeeIds.includes(id));
      if (explicitlyNamed) nominated = true;
      const selected = selectEmploymentAt(history, day.at);
      // A reviewed exclusion, partial assignment or conflict stays with its payer.
      // It must not be suggested again to an unrelated payer or in the shared queue.
      if (input.includeUnassigned && !handledElsewhere) handledElsewhere = day.policies.some(policy => {
        if (policy.subjectId === input.subjectId) return false;
        const scope = scopes.get(policy.id);
        return !!scope && (scope.employeeIds.includes(id) || selected.matches.some(record =>
          record.contractSubjectId && scope.affiliationCompanyIds?.includes(record.contractSubjectId)));
      });
      const relevant = explicitlyNamed || selected.matches.some(row => ownScopes.some(scope =>
        payrollScopeMatches(scope, id, row.contractSubjectId)));
      if (relevant) relevantToSubject = true;
      if (selected.matches.length > 1) {
        if (input.includeUnassigned || relevant) { conflict = true; archiveConflict = true; }
        continue;
      }
      const employment = selected.current;
      if (!employment || !['active', 'probation', 'resigned'].includes(employment.employeeStatus)
        || employment.entryDate && employment.entryDate > day.at || employment.leaveDate && employment.leaveDate < day.at) continue;
      hasEmployment = true;
      affiliations.add(employment.contractSubjectId);
      const matches = day.policies.filter(row => {
        const scope = scopes.get(row.id);
        return scope && payrollScopeMatches(scope, id, employment.contractSubjectId);
      });
      const ownMatches = matches.filter(row => row.subjectId === input.subjectId);
      const excluded = ownScopes.some(scope => employment.contractSubjectId && scope.affiliationCompanyIds?.includes(employment.contractSubjectId)
        && scope.excludedEmployeeIds?.includes(id));
      if (excluded) { deliberateExclusion = true; relevantToSubject = true; }
      if (ownMatches.length) {
        if (matches.length !== 1) conflict = true;
        workDates.push(day.date);
        if (ownMatches.some(row => scopes.get(row.id)?.employeeIds.includes(id))) individualAssignment = true;
        else companyAssignment = true;
      } else if (!matches.length && !excluded) missing = true;
    }
    if (nominated && !hasEmployment) { conflict = true; archiveConflict = true; }
    if (!input.includeUnassigned && !nominated && !workDates.length && !deliberateExclusion) continue;
    if (!conflict && !hasEmployment && !nominated || !conflict && !missing && !workDates.length && !deliberateExclusion) continue;
    const status: MonthlyRosterStatus = conflict ? 'conflict' : missing && input.includeUnassigned ? 'unassigned'
      : workDates.length ? 'included' : deliberateExclusion ? 'excluded' : 'unassigned';
    const reason = status === 'conflict' ? archiveConflict ? '任职区间重叠或缺少已审核任职，请先核对员工档案'
      : '同日发薪归属冲突，请核对已审核发薪范围'
      : status === 'unassigned' ? '当月有效任职日期缺少已审发薪归属，请核对是否纳入；不会自动计薪'
      : status === 'excluded' ? '已审发薪范围明确排除，按原规则保留确认依据'
      : individualAssignment ? '按已审人员例外纳入，仅计算有效任职且已分配的日期'
      : '按已审归属公司映射纳入，仅计算有效任职且已分配的日期';
    // A stable archive affiliation is a suggestion only. It never produces assigned dates.
    const archiveSubjectId = status === 'unassigned' && !relevantToSubject && !handledElsewhere && affiliations.size === 1
      ? [...affiliations][0] : null;
    result.push({ employeeId: id, name: person.name, employeeNo: person.employeeNo, status, reason, workDates,
      ...(archiveSubjectId ? { archiveSubjectId, suggestedByArchive: archiveSubjectId === input.subjectId } : {}),
      ...(handledElsewhere ? { handledElsewhere: true } : {}),
      assignmentSource: individualAssignment ? 'individual' : companyAssignment ? 'company' : null, relevantToSubject, archiveConflict });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.employeeId.localeCompare(b.employeeId));
}
