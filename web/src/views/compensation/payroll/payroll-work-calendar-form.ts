import type { PayrollWorkCalendar } from '@/types/payroll.types';

export function workCalendarCells(month: string): Array<string | null> {
  if (!/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) return [];
  const [year, number] = month.split('-').map(Number);
  const offset = (new Date(Date.UTC(year!, number! - 1, 1)).getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year!, number!, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, index) => index < offset || index >= offset + count
    ? null : `${month}-${String(index - offset + 1).padStart(2, '0')}`);
}

export function weekdayCalendarDraft(month: string): PayrollWorkCalendar {
  return {
    sourceVersion: '',
    evidenceRef: '',
    days: workCalendarCells(month).flatMap((workDate, index) =>
      workDate ? [{ workDate, units: index % 7 < 5 ? '1' : '0' }] : []),
  };
}
