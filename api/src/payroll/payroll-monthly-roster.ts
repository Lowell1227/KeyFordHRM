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
  employments: MonthlyRosterEmployment[] };

// Only dated archive records establish ownership. Approved legacy exceptions can
// flag a discrepancy, but cannot add anyone to another company's roster.
export function projectPayrollMonthlyRoster(input: MonthlyRosterInput): MonthlyRosterRow[] {
  const { start, end } = payrollMonth(input.month);
  const groups = new Map<string, MonthlyRosterEmployment[]>();
  for (const row of input.employments) groups.set(row.userId, [...(groups.get(row.userId) ?? []), row]);
  const scopes = new Map(input.policies.map(row => {
    const scope = (row.config as { employeeScope?: PayrollEmployeeScope } | null)?.employeeScope;
    return [row.id, scope ? normalizePayrollEmployeeScope(scope) : undefined];
  }));
  const links = input.releases.flatMap(row => row.ruleId ? [{ parameterId: row.ruleId, previousParameterId: row.previousParameterId }] : []);
  const timelines = [...new Set(input.policies.map(row => row.subjectId))].map(id => input.policies.filter(row => row.subjectId === id));
  const dates: Array<{ date: string; at: Date; legacy: Array<{ subjectId: string; scope: PayrollEmployeeScope }> }> = [];
  for (let day = +start; day <= +end; day += 86_400_000) {
    const at = new Date(day);
    const legacy = timelines.flatMap(rows => effectivePayrollParameters(rows, links, at)).flatMap(rule => {
      const scope = scopes.get(rule.id);
      return scope ? [{ subjectId: rule.subjectId, scope }] : [];
    });
    dates.push({ date: at.toISOString().slice(0, 10), at, legacy });
  }
  const result: MonthlyRosterRow[] = [];
  for (const [employeeId, history] of groups) {
    const workDates: string[] = [], companies = new Set<string>();
    let local: MonthlyRosterEmployment | undefined, unknown: MonthlyRosterEmployment | undefined;
    let overlap = false, mismatch = false;
    for (const { date, at, legacy } of dates) {
      const { matches } = selectEmploymentAt(history, at);
      const valid = matches.filter(row => ['active', 'probation', 'resigned'].includes(row.employeeStatus)
        && (!row.entryDate || row.entryDate <= at) && (!row.leaveDate || row.leaveDate >= at));
      if (!valid.length) continue;
      if (matches.length > 1) overlap = true;
      for (const row of valid) {
        if (!row.contractSubjectId) unknown = row;
        else companies.add(row.contractSubjectId);
      }
      const own = valid.find(row => row.contractSubjectId === input.subjectId);
      if (!own) continue;
      local = own;
      if (matches.length === 1) workDates.push(date);
      if (legacy.some(({ subjectId, scope }) => subjectId !== input.subjectId
        ? payrollScopeMatches(scope, employeeId, input.subjectId)
        : scope.affiliationCompanyIds?.includes(input.subjectId) && scope.excludedEmployeeIds?.includes(employeeId))) mismatch = true;
    }
    // Missing-company records can only go to the separately authorized HR queue.
    if (!local && (!input.includeUnassigned || companies.size || !unknown)) continue;
    const record = local ?? unknown!;
    const reason = overlap ? '同日任职记录重叠，请先核对员工档案'
      : companies.size > 1 ? '本月跨公司调动，分段归属待核，暂不计薪'
      : unknown ? '有效任职缺少所属公司，请先核对员工档案'
      : mismatch ? '旧发薪规则与档案所属公司不一致，请核对归属并更新工资方案'
      : '按当月有效任职的所属公司纳入';
    const status = overlap || companies.size > 1 || mismatch ? 'conflict' : unknown ? 'unassigned' : 'included';
    result.push({ employeeId, name: record.user.name, employeeNo: record.employeeNo ?? null,
      status, reason, workDates, assignmentSource: local ? 'company' : null, relevantToSubject: !!local,
      archiveConflict: overlap || companies.size > 1 || !!unknown });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.employeeId.localeCompare(b.employeeId));
}
