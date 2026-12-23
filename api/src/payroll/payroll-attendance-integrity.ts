import { payrollHash } from './payroll-transaction';

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
    .map(key => [key, ordered((value as Record<string, unknown>)[key])]));
  return value;
}

// JSONB does not preserve object-key order. Keep this versioned digest local to
// attendance; changing the shared hash would invalidate approved wage history.
export function payrollAttendanceHash(payload: unknown): string {
  return payrollHash({ attendanceDigestVersion: 2, payload: ordered(JSON.parse(JSON.stringify(payload))) });
}

type PersonDay = { employeeId: string; workDate: string };

// The sync flag describes the roster at collection time. Before sealing or
// computing wages, verify both directions against the current dated roster.
export function matchesPayrollAttendanceRoster(expected: PersonDay[], payload?: {
  days?: PersonDay[]; sync?: { coverage?: (PersonDay & { complete: boolean })[] };
}) {
  const key = (day: PersonDay) => JSON.stringify([day.employeeId, day.workDate]);
  const keys = new Set(expected.map(key));
  const matches = (days?: PersonDay[]) => Array.isArray(days) && days.length === keys.size
    && days.every(day => day && keys.has(key(day))) && new Set(days.map(key)).size === keys.size;
  const coverage = payload?.sync?.coverage;
  return expected.length > 0 && keys.size === expected.length && matches(payload?.days)
    && (coverage === undefined || matches(coverage) && coverage.every(day => day.complete === true));
}
