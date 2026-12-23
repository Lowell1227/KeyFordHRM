import { PayrollScheduleDay } from '@prisma/client';
import { selectEmploymentAt } from '@/employee-archives/employment-timeline';
import type { readArchivePayrollRosterSource } from './payroll-archive-roster';
import type { ScheduleError, ScheduleFile, ScheduleSourceRow } from './payroll-schedule.excel';
import { payrollDate, payrollHash, payrollMonth } from './payroll-transaction';

type Archive = Awaited<ReturnType<typeof readArchivePayrollRosterSource>>;
type Schedule = Pick<PayrollScheduleDay, 'shift' | 'isRest' | 'startAt' | 'endAt'>;
type ScheduleRow = {
  sheet: string; row: number; employeeNo: string; name: string; workDate: string;
  action: 'added' | 'changed' | 'unchanged' | 'error'; before: string | null; after: string;
  reason: string | null; errors: ScheduleError[];
};
export type ScheduleChange = {
  row: ScheduleRow; employeeId: string; prior?: PayrollScheduleDay; plan: Schedule;
};
export type SchedulePreview = {
  sheets: string[]; rows: ScheduleRow[]; previewHash: string; canConfirm: boolean; sealed: boolean;
  summary: { added: number; changed: number; unchanged: number; errors: number };
};
const dayMs = 86400000;
const dateKey = (day: Date) => day.toISOString().slice(0, 10);
const atShanghai = (at: Date) => new Date(+at + 8 * 3600000).toISOString();

export function scheduleSnapshot(plan: Schedule) {
  const start = plan.startAt && atShanghai(plan.startAt);
  const end = plan.endAt && atShanghai(plan.endAt);
  return { shift: plan.shift, isRest: plan.isRest, startTime: start?.slice(11, 16) ?? null,
    endTime: end?.slice(11, 16) ?? null, crossDay: start?.slice(0, 10) !== end?.slice(0, 10) };
}

export function scheduleText(value: ReturnType<typeof scheduleSnapshot>) {
  return value.isRest ? '休息' : value.shift + ' ' + value.startTime + '–' + (value.crossDay ? '次日 ' : '') + value.endTime;
}

function readPlan(source: ScheduleSourceRow, date: Date, errors: ScheduleError[]): Schedule | null {
  const { start, end, shift, cross } = source;
  if (!shift || shift.length > 40) errors.push({ field: '班次', message: '请填写 40 字以内的班次名称，休息日填“休息”' });
  if (shift === '休息') {
    if (start || end || cross && cross !== '否') errors.push({ field: '班次', message: '休息日请清空上下班时间，是否跨天留空或填“否”' });
    return { shift, isRest: true, startAt: null, endAt: null };
  }
  const time = /^([01]?\d|2[0-3]):[0-5]\d$/;
  if (!time.test(start)) errors.push({ field: '上班时间', message: '请填写时间，如 09:00' });
  if (!time.test(end)) errors.push({ field: '下班时间', message: '请填写时间，如 18:00' });
  if (!['是', '否'].includes(cross)) errors.push({ field: '是否跨天', message: '请填写“是”或“否”' });
  if (errors.length) return null;
  const startAt = new Date(dateKey(date) + 'T' + start.padStart(5, '0') + ':00+08:00');
  const endAt = new Date(dateKey(new Date(+date + (cross === '是' ? dayMs : 0))) + 'T' + end.padStart(5, '0') + ':00+08:00');
  if (+endAt <= +startAt || +endAt - +startAt >= dayMs) {
    errors.push({ field: '下班时间', message: '下班须晚于上班且班次不足 24 小时，夜班请核对是否跨天' });
    return null;
  }
  return { shift, isRest: false, startAt, endAt };
}

// Bind the number to the actual employment on each day, including a rehire
// within the same month. A name alone never establishes identity.
function assignments(subjectId: string, archives: Archive[]) {
  type Record = Archive['employments'][number];
  const byNumber = new Map<string, Record | null>();
  for (const archive of archives) {
    const history = new Map<string, Record[]>();
    for (const job of archive.employments) {
      if (!history.has(job.userId)) history.set(job.userId, []);
      history.get(job.userId)!.push(job);
    }
    for (const person of archive.rows) {
      if (person.status !== 'included') continue;
      for (const date of person.workDates) {
        const { current, matches } = selectEmploymentAt(history.get(person.employeeId) ?? [], payrollDate(date));
        if (!current || matches.length !== 1 || current.contractSubjectId !== subjectId) continue;
        const employeeNo = current.employeeNo?.trim();
        if (!employeeNo) continue;
        const key = date + ':' + employeeNo;
        byNumber.set(key, byNumber.has(key) ? null : current);
      }
    }
  }
  return byNumber;
}

export function previewSchedule(input: {
  subjectId: string; month: string; domain: string; actorId: string;
  file: ScheduleFile; archives: Archive[]; existing: PayrollScheduleDay[]; sealed: boolean; nextSealed: boolean;
}): { preview: SchedulePreview; changes: ScheduleChange[] } {
  const { file, month, subjectId, domain, actorId, sealed, nextSealed } = input;
  const roster = assignments(subjectId, input.archives);
  const existing = new Map(input.existing.map(day => [day.employeeId + ':' + dateKey(day.workDate), day]));
  const proposed = new Map<string, ScheduleChange>();
  const endDate = dateKey(payrollMonth(month).end);
  const rows: ScheduleRow[] = [];
  const evidence: unknown[] = [];
  for (const source of file.rows) {
    const { sheet, row, employeeNo, name, workDate, reason } = source;
    const errors = [...source.errors];
    const rowView: ScheduleRow = { sheet, row, employeeNo, name, workDate, action: 'error', before: null, after: '', reason, errors };
    rows.push(rowView);
    if (row === 1) continue;
    if (!employeeNo) errors.push({ field: '工号', message: '请填写员工当日有效工号' });
    if (!name) errors.push({ field: '姓名', message: '请填写员工姓名' });
    let date: Date;
    try { date = payrollDate(workDate); }
    catch { errors.push({ field: '日期', message: '请填写有效日期，如 ' + month + '-01' }); continue; }
    if (!workDate.startsWith(month + '-')) {
      errors.push({ field: '日期', message: '请仅填写 ' + month + ' 的上班日期，其他月份分开导入' });
      continue;
    }
    const plan = readPlan(source, date, errors);
    if (plan) rowView.after = scheduleText(scheduleSnapshot(plan));
    if (!employeeNo || !name) continue;
    const job = roster.get(workDate + ':' + employeeNo);
    if (!job) {
      errors.push({ field: '工号', message: '未匹配到唯一的当日任职工号，请核对工号、任职日期和所属公司，档案缺少工号时先补齐' });
      continue;
    }
    if (job.user.name !== name) {
      errors.push({ field: '姓名', message: '姓名与当日任职工号不符，请核对员工档案' });
      continue;
    }
    if (!plan) continue;
    const employeeId = job.userId, key = employeeId + ':' + workDate;
    const prior = existing.get(key);
    const tomorrow = dateKey(new Date(+date + dayMs));
    const nextJob = roster.get(tomorrow + ':' + employeeNo);
    const spills = plan.endAt && +plan.endAt > +date + dayMs - 8 * 3600000;
    if (spills && nextJob?.userId !== employeeId) {
      errors.push({ field: '下班时间', message: '夜班跨出有效任职期间，请核对次日的任职、工号和所属公司' });
    }
    if (prior) {
      rowView.before = scheduleText(scheduleSnapshot(prior));
      const changed = prior.shift !== plan.shift || prior.isRest !== plan.isRest
        || prior.startAt?.getTime() !== plan.startAt?.getTime() || prior.endAt?.getTime() !== plan.endAt?.getTime();
      rowView.action = changed ? 'changed' : 'unchanged';
      if (changed && !reason) errors.push({ field: '换班原因', message: '调整已导入班次时请填写换班原因' });
    } else rowView.action = 'added';
    if (nextSealed && workDate === endDate && (spills || prior?.endAt && +prior.endAt > +date + dayMs - 8 * 3600000)) {
      errors.push({ field: '下班时间', message: '夜班涉及已封账的次月，请走考勤更正流程' });
    }
    if (proposed.has(key)) {
      const error = { field: '日期', message: '同一员工同一天重复，请核对所有工作表，只保留一行' };
      errors.push(error);
      const first = proposed.get(key)!.row;
      if (!first.errors.some(item => item.message === error.message)) first.errors.push(error);
      continue;
    }
    proposed.set(key, { row: rowView, employeeId, prior, plan });
    const neighbors = [-1, 0, 1].map(offset => existing.get(employeeId + ':' + dateKey(new Date(+date + offset * dayMs))));
    evidence.push([job, spills ? nextJob : null, neighbors.map(day => day && [day.id, day.version, scheduleSnapshot(day)])]);
  }
  // Compare the final proposed set, not an old shift that this same upload replaces.
  for (const { row, employeeId, plan } of proposed.values()) {
    if (!plan.startAt || !plan.endAt) continue;
    for (const offset of [-1, 1]) {
      const adjacent = employeeId + ':' + dateKey(new Date(+payrollDate(row.workDate) + offset * dayMs));
      const other = proposed.get(adjacent)?.plan ?? existing.get(adjacent);
      if (other?.startAt && other.endAt && other.startAt < plan.endAt && other.endAt > plan.startAt) {
        row.errors.push({ field: '上下班时间', message: '与' + (offset < 0 ? '前' : '次') + '日班次重叠，请调整起止时间' });
      }
    }
  }
  const summary = { added: 0, changed: 0, unchanged: 0, errors: 0 };
  for (const row of rows) {
    if (row.errors.length) row.action = 'error';
    if (row.action === 'error') summary.errors++;
    else summary[row.action]++;
  }
  const previewHash = payrollHash({ actorId, domain, subjectId, month, sourceHash: file.sourceHash, sealed, evidence, rows });
  const canConfirm = !sealed && !summary.errors && summary.added + summary.changed > 0;
  return { preview: { sheets: file.sheets, rows, previewHash, canConfirm, sealed, summary },
    changes: canConfirm ? [...proposed.values()].filter(item => item.row.action !== 'unchanged') : [] };
}
