import { BadRequestException } from '@nestjs/common';

export type PlannedRegularDateMode = 'auto' | 'manual';

type Fields = Record<string, unknown>;

function record(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

function dateKey(value: unknown): string | null {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  if (typeof value === 'string') {
    const calendarDay = value.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(calendarDay)) return null;
    const midnight = new Date(`${calendarDay}T00:00:00.000Z`);
    if (Number.isNaN(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== calendarDay) return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

export function calculatePlannedRegularDate(employee: Fields): string | null {
  const start = dateKey(employee.entryDate ?? employee.effectiveFrom ?? employee.effectiveDate);
  const months = employee.probationMonths;
  if (!start || typeof months !== 'number' || !Number.isInteger(months) || months < 0 || months > 60) return null;
  const date = new Date(`${start}T00:00:00.000Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, end.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

/** Keep provenance in the application snapshot, never in formal employment fields. */
export function applyPlannedRegularDate(
  proposed: Fields,
  requestedMode?: PlannedRegularDateMode,
  previous?: Fields,
  preserveLegacyHistory = false,
): void {
  if (requestedMode !== undefined && requestedMode !== 'auto' && requestedMode !== 'manual') {
    throw new BadRequestException('预计转正日计算方式无效');
  }
  const employee = record(proposed.employee);
  const oldEmployee = previous ? record(previous.employee) : employee;
  const oldMode = record(previous?.draftMeta).plannedRegularDateMode;
  const oldDate = dateKey(oldEmployee.plannedRegularDate);
  // Older first-hire forms calculated from effectiveFrom, while reentry used effectiveDate.
  const matchesAutomatic = oldDate !== null && [oldEmployee.entryDate, oldEmployee.effectiveFrom, oldEmployee.effectiveDate].some(start =>
    oldDate === calculatePlannedRegularDate({ entryDate: start, probationMonths: oldEmployee.probationMonths }));
  const missingOldDate = oldEmployee.plannedRegularDate == null || oldEmployee.plannedRegularDate === '';
  const inferredMode = oldMode === 'manual' || oldMode === 'auto' ? oldMode
    : missingOldDate || matchesAutomatic ? 'auto' : 'manual';
  // A legacy caller without a mode may have intentionally changed the date.
  const newDate = dateKey(employee.plannedRegularDate);
  const changedToManualDate = previous && newDate !== null && newDate !== oldDate
    && newDate !== calculatePlannedRegularDate(employee);
  const mode = requestedMode ?? (changedToManualDate || (preserveLegacyHistory && oldMode !== 'auto' && oldMode !== 'manual')
    ? 'manual' : inferredMode);
  proposed.draftMeta = { ...record(proposed.draftMeta), plannedRegularDateMode: mode };
  if (mode === 'auto') {
    const calculated = calculatePlannedRegularDate(employee);
    // An old snapshot may lack the field altogether; do not turn that omission into a clearing instruction.
    if (calculated !== null || 'plannedRegularDate' in employee || 'plannedRegularDate' in oldEmployee) {
      employee.plannedRegularDate = calculated;
    }
  }
}
