import type { MonthlyRosterEmployment, MonthlyRosterRow } from './payroll-monthly-roster';
import { payrollMonth } from './payroll-transaction';

type ReviewRow = Omit<MonthlyRosterRow, 'status'> & {
  status: MonthlyRosterRow['status'] | 'removed';
  changeLabels: string[];
  sharedCandidate: boolean;
};

export function previousPayrollMonth(month: string): string | undefined {
  const previous = payrollMonth(month).start;
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  return previous.getUTCFullYear() >= 2000 ? previous.toISOString().slice(0, 7) : undefined;
}

export function payrollRosterReview(
  month: string, current: MonthlyRosterRow[], previous: MonthlyRosterRow[],
  employments: MonthlyRosterEmployment[], priorEmployments: MonthlyRosterEmployment[],
) {
  const previousIncluded = new Map(previous.filter(row => row.status === 'included').map(row => [row.employeeId, row]));
  const employmentByEmployee = rosterEmployments(employments);
  const priorEmploymentByEmployee = rosterEmployments(priorEmployments);
  const inMonth = (date: Date | null) => date?.toISOString().startsWith(month);
  const rows: ReviewRow[] = current.map(row => {
    const before = previousIncluded.has(row.employeeId);
    const changes: string[] = [];
    if (row.status === 'included' && !before) changes.push('本月新增纳入');
    if (row.status !== 'included' && before) changes.push('上月纳入，本月需核对');
    if (row.relevantToSubject || row.suggestedByArchive || before) {
      const records = employmentByEmployee.get(row.employeeId) ?? [];
      const priorRecords = priorEmploymentByEmployee.get(row.employeeId) ?? [];
      if (records.some(record => inMonth(record.entryDate))) changes.push('本月入职');
      if (records.some(record => inMonth(record.leaveDate))) changes.push('本月离职');
      const companies = new Set(records.flatMap(record => record.contractSubjectId ?? []));
      const previousCompanies = new Set(priorRecords.flatMap(record => record.contractSubjectId ?? []));
      if (companies.size > 1 || before && companies.size > 0 && previousCompanies.size > 0
        && [...companies].some(company => !previousCompanies.has(company))) changes.push('任职公司变动');
    }
    const sharedCandidate = !row.relevantToSubject && !row.suggestedByArchive && !before && (row.status === 'unassigned' || row.status === 'conflict');
    return { ...row, changeLabels: changes, sharedCandidate };
  });
  const currentIds = new Set(rows.map(row => row.employeeId));
  const removed: ReviewRow[] = [...previousIncluded.values()].filter(row => !currentIds.has(row.employeeId)).map(row => ({
    ...row, status: 'removed', reason: '上月纳入，本月名单中未出现，请核对离职、调动或发薪归属。',
    workDates: [], assignmentSource: null, changeLabels: ['本月未纳入'], sharedCandidate: false,
  }));
  const changes = [...rows.filter(row => row.changeLabels.length || row.status === 'unassigned' || row.status === 'conflict'), ...removed];
  return { rows, changes };
}

function rosterEmployments(employments: MonthlyRosterEmployment[]) {
  const result = new Map<string, MonthlyRosterEmployment[]>();
  for (const row of employments) {
    const rows = result.get(row.userId) ?? [];
    rows.push(row);
    result.set(row.userId, rows);
  }
  return result;
}
