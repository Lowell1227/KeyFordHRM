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
  subjectId: string, current: MonthlyRosterRow[], previous: MonthlyRosterRow[],
  employments: MonthlyRosterEmployment[],
) {
  const previousIncluded = new Map(previous.filter(row => row.status === 'included').map(row => [row.employeeId, row]));
  const employmentByEmployee = rosterEmployments(employments);
  const localDate = (row: MonthlyRosterRow, date: Date | null) => date && row.workDates.includes(date.toISOString().slice(0, 10));
  const rows: ReviewRow[] = current.map(row => {
    const before = previousIncluded.has(row.employeeId);
    const changes: string[] = [];
    if (row.status === 'included' && !before) changes.push('本月新增纳入');
    if (row.status !== 'included' && before) changes.push('上月纳入，本月需核对');
    if (row.relevantToSubject || row.suggestedByArchive || before) {
      const records = (employmentByEmployee.get(row.employeeId) ?? []).filter(record => record.contractSubjectId === subjectId);
      if (records.some(record => localDate(row, record.entryDate))) changes.push('本月入职');
      if (records.some(record => localDate(row, record.leaveDate))) changes.push('本月离职');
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
