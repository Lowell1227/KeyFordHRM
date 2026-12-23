import { Prisma, type PayrollScheduleDay } from '@prisma/client';
import type { MonthlyRosterRow } from './payroll-monthly-roster';
import type { PayrollAttendanceResult, PayrollAttendanceType } from './payroll-attendance-normalizer';
import type { AttendanceMissingPunch } from './payroll-attendance-exceptions';

type Shift = Pick<PayrollScheduleDay, 'employeeId' | 'workDate' | 'shift' | 'isRest' | 'startAt' | 'endAt'>;
type Cell = { employeeId: string; workDate: string };
type Payload = PayrollAttendanceResult & {
  sync?: { complete?: boolean; coverage?: (Cell & { complete: boolean })[] };
  dingtalk?: { complete?: boolean; issues?: Cell[]; missingPunches?: AttendanceMissingPunch[] };
};
const hours = ['normal', 'leave', 'overtime', 'outing', 'trip', 'late', 'early', 'makeup', 'absence'] as const;
type Hour = typeof hours[number];
const categories: Partial<Record<PayrollAttendanceType, Hour>> = {
  normal: 'normal', paid_leave: 'leave', unpaid_leave: 'leave', sick_leave: 'leave', overtime: 'overtime',
  outing: 'outing', business_trip: 'trip', late: 'late', early: 'early', makeup: 'makeup', absence: 'absence',
};
const key = (row: Cell) => row.employeeId + ':' + row.workDate;
function quantity(value: unknown) {
  return typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? value : null;
}
function add(before: string | null, value: string) {
  return new Prisma.Decimal(before ?? '0').plus(value).toFixed();
}
function emptyHours(): Record<Hour, string | null> {
  return { normal: null, leave: null, overtime: null, outing: null, trip: null, late: null, early: null, makeup: null, absence: null };
}
function plan(row?: Shift) {
  if (!row) return '未排班';
  if (row.isRest) return '休息';
  if (!row.startAt || !row.endAt || row.endAt <= row.startAt) return '班次时间待核';
  const local = (date: Date) => new Date(+date + 8 * 3600000).toISOString();
  const from = local(row.startAt), to = local(row.endAt);
  return row.shift + ' ' + from.slice(11, 16) + '–' + (from.slice(0, 10) !== to.slice(0, 10) ? '次日' : '') + to.slice(11, 16);
}

// Only report facts already resolved by normalization. A missing quantity is distinct
// from an explicit zero. No hours are inferred from shift lengths or schedule units.
export function attendanceReport(roster: MonthlyRosterRow[], shifts: Shift[], payload: Payload | null, sealed = false) {
  const snapshot = new Map(payload?.days.map(day => [key(day), day]));
  const covered = new Set(payload?.sync?.coverage?.filter(day => day.complete).map(key));
  const problems = new Set(payload?.dingtalk?.issues?.map(key));
  const plans = new Map(shifts.map(row => [row.employeeId + ':' + row.workDate.toISOString().slice(0, 10), row]));
  const punches = new Map<string, Set<string>>();
  for (const punch of payload?.dingtalk?.missingPunches ?? []) {
    const ids = punches.get(key(punch)) ?? new Set<string>();
    for (const id of punch.sourceIds) ids.add(id);
    punches.set(key(punch), ids);
  }
  const warnings: string[] = [];
  const included = roster.filter(person => person.status === 'included' && person.workDates.length > 0);
  if (roster.length !== included.length) warnings.push('仅列当月归属明确的员工，请到月度名单核对其余人员。');
  if (!payload) warnings.push('尚无考勤版本，请先核对排班并同步考勤。');
  else if (!payload.sync?.complete || payload.dingtalk?.complete === false || problems.size) {
    warnings.push('考勤来源不完整，请核对同步记录。');
  }
  const expected = new Set(included.flatMap(person => person.workDates.map(workDate => key({ employeeId: person.employeeId, workDate }))));
  const addedDays = payload ? [...expected].filter(id => !snapshot.has(id)).length : 0;
  const removedDays = [...snapshot.keys()].filter(id => !expected.has(id)).length;
  // Never add a newly eligible employee/day to a sealed report, or disclose
  // an original employee/day no longer in the viewer's current roster.
  const visible = sealed ? included.map(person => ({ ...person,
    workDates: person.workDates.filter(workDate => snapshot.has(key({ employeeId: person.employeeId, workDate }))),
  })).filter(person => person.workDates.length > 0) : included;
  const rows = visible.map(({ employeeId, employeeNo, name, workDates }) => {
    const subtotal = emptyHours();
    const totals: { units: string | null; missing: number | null; scheduled: number | null } = { units: null, missing: null, scheduled: null };
    const days = workDates.map(workDate => {
      const id = key({ employeeId, workDate });
      const day = snapshot.get(id), schedule = plans.get(id), shift = plan(schedule);
      const reasons = new Set<string>();
      if (!schedule) reasons.add('未排班');
      else if (schedule.isRest) totals.scheduled ??= 0;
      else {
        if (shift === '班次时间待核') reasons.add(shift);
        else totals.scheduled = (totals.scheduled ?? 0) + 1;
      }
      if (!day) reasons.add('未收到日考勤');
      else {
        if (!covered.has(id) || problems.has(id)) reasons.add('考勤来源待核');
        if (day.issues.length) reasons.add('日考勤有异常');
        if (typeof day.required !== 'boolean' || quantity(day.units) === null) reasons.add('应勤单位待核');
        else if (schedule && day.required === schedule.isRest) reasons.add('排班与应勤要求不一致');
      }
      const facts = emptyHours(), sourceIds = punches.get(id) ?? new Set<string>();
      for (const record of day?.records ?? []) {
        if (key(record) !== id) { reasons.add('记录归属待核'); continue; }
        if (record.state !== 'effective' || record.resolution === 'duplicate') continue;
        if (record.type === 'missing_punch') {
          sourceIds.add(record.sourceId);
          continue;
        }
        if (record.type === 'not_required' || record.resolution === 'covered') continue;
        const field = categories[record.type], value = quantity(record.effectiveHours);
        if (!field || record.unit !== 'hour' || record.resolution !== 'usable' || value === null) {
          reasons.add('时长待核');
          continue;
        }
        if (field === 'overtime' && !record.overtimeCompensation) reasons.add('加班补偿方式待核');
        if (field === 'leave') reasons.add('请核对假别和调休');
        facts[field] = add(facts[field], value);
      }
      if (sourceIds.size) reasons.add('存在缺卡记录');
      const dailyUnits = typeof day?.required === 'boolean' ? quantity(day.units) : null;
      if (dailyUnits !== null) totals.units = add(totals.units, dailyUnits);
      if (sourceIds.size) totals.missing = (totals.missing ?? 0) + sourceIds.size;
      for (const field of hours) if (facts[field] !== null) subtotal[field] = add(subtotal[field], facts[field]!);
      return { workDate, shift, required: day?.required ?? null, units: dailyUnits, ...facts, missing: sourceIds.size || null,
        received: !!day, reasons: [...reasons] };
    });
    return { employeeId, employeeNo, name, ...totals, ...subtotal, days,
      pending: days.filter(day => day.reasons.length).length };
  });
  if (removedDays || [...plans.keys()].some(id => !expected.has(id))) {
    warnings.push('名单或任职日期有变化，已排除范围外的排班和考勤，请核对本月名单。');
  }
  const exportBlockedReason = sealed && (addedDays || removedDays)
    ? '当前名单与原封账范围不一致，仅显示两者共有的人日。无法完整还原原表，已暂停导出，请核对名单和任职日期。'
    : null;
  const comparison = { addedDays, removedDays, pendingDays: rows.reduce((sum, row) => sum + row.pending, 0) };
  return { rows, warnings, comparison, exportBlockedReason };
}
export type AttendanceReport = ReturnType<typeof attendanceReport> & {
  subjectId: string; subjectName: string; month: string; version: number; sealed: boolean; hash: string;
};
