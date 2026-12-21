import dayjs from 'dayjs';

export type PlannedRegularDateMode = 'auto' | 'manual';

function calendarDay(value: string | null | undefined): string {
  if (!value || (value.length > 10 && (!value.includes('T') || !dayjs(value).isValid()))) return '';
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && dayjs(day).isValid() && dayjs(day).format('YYYY-MM-DD') === day ? day : '';
}

export function calculatePlannedRegularDate(entryDate: string | null | undefined, months: number | null | undefined): string {
  const start = calendarDay(entryDate);
  if (!start || months == null || !Number.isInteger(months) || months < 0 || months > 60) return '';
  return dayjs(start).add(months, 'month').format('YYYY-MM-DD');
}

export function inferPlannedRegularDateMode(input: {
  mode?: unknown; entryDate?: string | null; legacyStartDate?: string | null;
  months?: number | null; plannedDate?: string | null;
}): PlannedRegularDateMode {
  if (input.mode === 'manual' || input.mode === 'auto') return input.mode;
  const planned = calendarDay(input.plannedDate);
  if (!input.plannedDate || (planned && (planned === calculatePlannedRegularDate(input.entryDate, input.months)
    || planned === calculatePlannedRegularDate(input.legacyStartDate, input.months)))) return 'auto';
  return 'manual';
}
