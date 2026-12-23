import http from './http';

export const comparisonKeys = ['overtime', 'trip', 'leave', 'makeup', 'timeOff', 'outing'] as const;
export type ComparisonKey = typeof comparisonKeys[number];
const statuses = ['matched', 'difference', 'source', 'review', 'blocked', 'unlinked', 'ledger'] as const;
export type ComparisonStatus = typeof statuses[number];
export interface AttendanceComparisonDetail {
  employee: string; date: string; shift: string; interval: string; attendance: string; result: string;
  missingShift?: boolean;
}
export interface AttendanceComparisonEntry {
  key: ComparisonKey; value: number | null; people: number; reason: string; details: AttendanceComparisonDetail[];
  status: ComparisonStatus; differenceCount: number;
}
export interface AttendanceComparison {
  subjectId: string; month: string; source: string; sourceReady: boolean; problems: string[]; gaps: AttendanceComparisonDetail[];
  entries: AttendanceComparisonEntry[];
}

export async function readAttendanceComparison(subjectId: string, month: string) {
  const result = await http.get<never, AttendanceComparison>('/payroll/attendance/comparison', {
    params: { subjectId, month }, skipErrorMessage: true,
  });
  if (result?.subjectId !== subjectId || result.month !== month || !Array.isArray(result.gaps)
    || typeof result.sourceReady !== 'boolean' || !Array.isArray(result.problems) || !Array.isArray(result.entries)
    || result.entries.length !== comparisonKeys.length
    || comparisonKeys.some(key => !result.entries.some(entry => entry.key === key && typeof entry.reason === 'string'
      && statuses.includes(entry.status) && Number.isSafeInteger(entry.differenceCount) && entry.differenceCount >= 0
      && (entry.status === 'difference') === (entry.differenceCount > 0)
      && (entry.status === 'ledger') === (key === 'timeOff')
      && (key === 'timeOff' || result.sourceReady === (entry.status !== 'source'))
      && (entry.status !== 'matched' || (!entry.reason && !result.problems.length && entry.value !== null && entry.details?.length))
      && (entry.value === null || Number.isFinite(entry.value)) && Array.isArray(entry.details)))) {
    throw new Error('考勤公司、月份或明细不完整，请重新读取');
  }
  return result;
}
