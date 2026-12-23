import type { PayrollScheduleDay, PayrollAttendanceSyncSource } from '@prisma/client';
import type { MonthlyRosterRow } from './payroll-monthly-roster';
import type { PayrollAttendanceResult, PayrollNormalizedAttendanceRecord as RecordRow } from './payroll-attendance-normalizer';
import type { AttendanceMakeup, AttendanceMissingPunch } from './payroll-attendance-exceptions';
import type { PayrollDingtalkAttendanceSourceState } from './payroll-dingtalk-attendance';

type Shift = Pick<PayrollScheduleDay, 'employeeId' | 'workDate' | 'shift' | 'startAt' | 'endAt' | 'isRest'>;
type Source = Pick<PayrollAttendanceSyncSource, 'sourceId' | 'sourceVersion' | 'record' | 'employeeId' | 'workDate'>;
type Cell = { employeeId: string; workDate: string };
type Day = PayrollAttendanceResult['days'][number];
type Payload = PayrollAttendanceResult & {
  sync?: { complete: boolean; coverage: (Cell & { complete: boolean })[] };
  dingtalk?: { provider: string; complete: boolean; sourceCoverageComplete?: boolean; jobId: string; issues?: (Cell & { code: string })[];
    missingPunches?: AttendanceMissingPunch[]; makeups?: AttendanceMakeup[] };
};
type Input = {
  month: string; roster: MonthlyRosterRow[]; shifts: Shift[]; sources: Source[];
  snapshot: { version: number; status: string; payload: unknown } | null;
  job: { id: string; status: string; snapshotVersion: number } | null;
  workflowRead: boolean; cutoffAt?: string; damaged?: boolean;
};
const keys = ['overtime', 'trip', 'leave', 'makeup', 'timeOff', 'outing'] as const;
type Key = typeof keys[number];
const categories: Partial<Record<RecordRow['type'], Key>> = {
  overtime: 'overtime', business_trip: 'trip', paid_leave: 'leave', unpaid_leave: 'leave',
  sick_leave: 'leave', makeup: 'makeup', outing: 'outing',
};
export type AttendanceComparisonDetail = {
  employee: string; date: string; shift: string; interval: string; attendance: string; result: string;
  missingShift?: boolean;
};
const point = (row: Cell) => row.employeeId + ':' + row.workDate;
const hash = /^[a-f0-9]{64}$/;
const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const shanghaiDate = (date: Date) => new Date(+date + 8 * 3600000).toISOString().slice(0, 10);
function range(start?: string | Date | null, end?: string | Date | null, workDate?: string) {
  if (!start || !end || !(+new Date(start) < +new Date(end))) return '时段待核';
  const from = new Date(start), to = new Date(end);
  const prefix = workDate && shanghaiDate(from) !== workDate
    ? Date.parse(shanghaiDate(from)) - Date.parse(workDate) === 86400000 ? '次日' : shanghaiDate(from) + ' ' : '';
  return prefix + time.format(from) + '–' + (shanghaiDate(from) !== shanghaiDate(to) ? '次日' : '') + time.format(to);
}
function approvalId(record: RecordRow, source?: Source) {
  // The snapshot's sourceState only contains the most recent sync chunk.
  const saved = source?.record as unknown as PayrollDingtalkAttendanceSourceState & { schema?: number };
  const original = saved?.record, proof = saved?.proof;
  if (saved?.schema !== 1 || proof?.kind !== 'approval' || !hash.test(proof.identityHash) || !hash.test(proof.evidenceHash)
    || !source || source.sourceVersion !== record.sourceVersion || !original || original.sourceId !== record.sourceId
    || source.employeeId !== record.employeeId || source.workDate.toISOString().slice(0, 10) !== record.workDate
    || original.unit !== record.unit || Number(original.hours) !== Number(record.hours)
    || original.overtimeCompensation !== record.overtimeCompensation
    || original.sourceVersion !== record.sourceVersion || point(original) !== point(record) || original.type !== record.type
    || original.state !== record.state || Date.parse(original.startsAt) !== Date.parse(record.startsAt)
    || Date.parse(original.endsAt) !== Date.parse(record.endsAt)) return;
  return proof.identityHash;
}
function makeupInfo(row?: AttendanceMakeup) {
  if (!row) return '';
  const status = { approved: '已通过', pending: '审批中', rejected: '已驳回', cancelled: '已撤销' }[row.status];
  const reference = row.approvalReference && /^[a-zA-Z0-9_-]{1,80}$/.test(row.approvalReference) ? '原单 ' + row.approvalReference : '';
  const times = row.plannedTimes?.filter(at => Number.isFinite(Date.parse(at))).map(at => time.format(new Date(at)));
  return [reference, status, times?.length ? '缺卡点 ' + times.join('、') : '缺卡点待核'].filter(Boolean).join(' · ');
}
function usable(row: RecordRow) {
  return row.state === 'effective' && row.unit === 'hour' && row.resolution === 'usable'
    && Number.isFinite(Number(row.effectiveHours)) && Number(row.effectiveHours) > 0;
}
function punchText(day?: Day) {
  if (!day) return '未读取日考勤';
  if (day.records.some(row => point(row) === point(day) && row.type === 'missing_punch' && row.state === 'effective')) return '存在缺卡记录';
  const times = day.records.filter(row => point(row) === point(day) && row.type === 'normal' && usable(row))
    .map(row => range(row.startsAt, row.endsAt, day.workDate));
  return times.length ? '正常考勤 ' + times.join('、') : '无可核对的正常考勤时段';
}
function makeupReason(shift: Shift, makeup?: AttendanceMakeup, cutoff?: string) {
  if (makeup?.status !== 'approved' || !makeup.missingSourceIds.length || !makeup.plannedTimes?.length || !hash.test(makeup.terminalHash ?? '')
    || !makeup.finishedAt || !cutoff) return '请核对补卡时间、缺卡点与截止时间';
  if (!(Date.parse(makeup.finishedAt) <= Date.parse(cutoff))) return '补卡逾期或截止时间未核实';
  if (!makeup.plannedTimes.every(at => Date.parse(at) === +shift.startAt! || Date.parse(at) === +shift.endAt!))
    return '缺卡点与排班不一致';
  return '';
}

// The snapshot contains working intervals, but no independently verified break schedule.
// A hole in their union requires review. It does not establish an absence.
function shiftCoverage(shift: Shift, day: Day, verified: Set<RecordRow>) {
  if (shift.isRest || !shift.startAt || !shift.endAt) return '';
  const start = +shift.startAt, end = +shift.endAt;
  const spans = day.records.filter(row => point(row) === point(day) && row.kind === 'regular' && usable(row)
    && (row.type === 'normal' || verified.has(row)))
    .map(row => ({ start: Date.parse(row.startsAt), end: Date.parse(row.endsAt), hours: Number(row.effectiveHours) }))
    .filter(span => span.end > span.start && span.end > start && span.start < end)
    .sort((a, b) => a.start - b.start);
  const gaps: string[] = [];
  let cursor = start;
  for (const span of spans) {
    if (span.start > cursor) gaps.push(range(new Date(cursor), new Date(span.start), day.workDate));
    cursor = Math.max(cursor, Math.min(span.end, end));
  }
  if (cursor < end) gaps.push(range(new Date(cursor), shift.endAt, day.workDate));
  if (gaps.length) return '未核实完整班次，' + gaps.join('、') + ' 缺少记录，请核对打卡或休息安排';
  if (spans.some(span => Math.round(span.hours * 3600000) !== span.end - span.start))
    return '有效时长与时段不一致，请核对休息安排';
  return '';
}

function reviewReason(record: RecordRow, verified: boolean, shift: Shift | undefined, day: Day, makeup?: AttendanceMakeup, cutoff?: string) {
  if (record.state !== 'effective') return record.state === 'pending' ? '原单审批中，请核实最终结果' : '原单撤销或变更，请核实最新记录';
  if (record.type === 'overtime' && !record.overtimeCompensation) return '加班补偿方式不明，请核对加班确认单';
  if (!verified) return '原单未匹配，请核实审批来源和版本';
  if (!shift) return '';
  if (record.unit !== 'hour') return '缺少实际时段，请核对审批原单';
  if (!usable(record)) return '有效时长待核，请查看日考勤';
  if (!(Date.parse(record.endsAt) > Date.parse(record.startsAt))) return '审批起止时间待核';
  if (record.type === 'makeup') {
    const reason = makeupReason(shift, makeup, cutoff);
    if (reason) return reason;
  }
  if (day.issues.length || day.records.some(row => row.type === 'missing_punch' && row.state === 'effective' && row.resolution !== 'covered'))
    return '当日存在考勤异常，请核对打卡和审批时段';
  return '';
}
function difference(record: RecordRow, shift: Shift) {
  const start = Date.parse(record.startsAt), end = Date.parse(record.endsAt);
  if (record.type === 'overtime') {
    if (!shift.isRest && start < +shift.endAt! && end > +shift.startAt!) return '加班与排班重叠，请核对换班';
    return '';
  }
  if (shift.isRest || !shift.startAt || !shift.endAt || start < +shift.startAt || end > +shift.endAt)
    return '审批时段与排班不一致';
  return '';
}

export function compareAttendance(input: Input) {
  const { snapshot, job, roster } = input;
  const payload = snapshot?.payload as Payload | undefined;
  const evidence = payload?.dingtalk;
  const sources = new Map(input.sources.map(row => [row.sourceId, row]));
  const days = new Map((payload?.days ?? []).map(day => [point(day), day]));
  const covered = new Set(payload?.sync?.coverage?.filter(row => row.complete === true).map(point));
  const shifts = new Map(input.shifts.map(row => [row.employeeId + ':' + row.workDate.toISOString().slice(0, 10), row]));
  const makeups = new Map(evidence?.makeups?.map(row => [point(row) + row.processHash, row]));
  const missing = new Set(evidence?.missingPunches?.map(point));
  const failures = new Map(evidence?.issues?.map(row => [point(row), row.code]));
  const gaps: AttendanceComparisonDetail[] = [];
  const problems = new Set<string>();
  const buckets = new Map(keys.map(key => [key, {
    key, details: [] as AttendanceComparisonDetail[], reasons: new Set<string>(), hours: 0,
    approvals: new Set<string>(), employees: new Set<string>(), unknownCount: false,
    differences: new Map<string, string>(),
  }]));
  if (!roster.length) problems.add('当月人员范围待核，请核对员工档案');
  if (input.damaged) problems.add('考勤版本校验失败，请重新核实来源');
  else if (!snapshot) problems.add('尚未读取考勤，请到月度汇总核对来源');
  else if (payload?.month !== input.month || payload?.sync?.complete !== true || evidence?.complete !== true
    || evidence.sourceCoverageComplete !== true || evidence.provider !== 'dingtalk'
    || !job || job.id !== evidence.jobId || job.snapshotVersion !== snapshot.version || job.status !== 'completed' || evidence.issues?.length)
    problems.add('来源读取不完整，请到月度汇总核对同步记录');
  if (!input.workflowRead) problems.add('审批原单读取未核实，请核对来源');
  const expected = new Set(roster.filter(person => person.status === 'included').flatMap(person =>
    person.workDates.map(date => person.employeeId + ':' + date)));
  if (roster.some(person => person.status !== 'included' || !person.workDates.length)) problems.add('员工归属待核，请核对当月名单');
  if ([...days.keys(), ...shifts.keys()].some(id => !expected.has(id))) problems.add('人员或日期范围已变化，请核对当月名单');
  if (snapshot && [...expected].some(id => !days.has(id) || !covered.has(id) || failures.has(id)))
    problems.add('日考勤读取不完整，请核对同步记录');
  const sourceReady = problems.size === 0;
  const processed = new Set<string>();
  const byDay = new Map<string, AttendanceComparisonDetail>();
  for (const person of roster) {
    const employee = person.name + (person.employeeNo ? ' · ' + person.employeeNo : '');
    if (person.status !== 'included' || !person.workDates.length) {
      gaps.push({ employee, date: '', interval: '', shift: '', attendance: '', result: person.reason });
      continue;
    }
    for (const date of person.workDates) {
      const id = person.employeeId + ':' + date;
      if (processed.has(id)) continue;
      processed.add(id);
      const plan = shifts.get(id), day = days.get(id);
      const shift = !plan ? '未排班' : plan.isRest ? '休息' : plan.shift + ' ' + range(plan.startAt, plan.endAt);
      const attendance = missing.has(id) ? '存在缺卡记录' : punchText(day);
      const detail = { employee, date, shift, attendance, interval: '' };
      if (evidence?.makeups?.length) byDay.set(id, { ...detail, result: '' });
      const gap = !plan ? '缺少排班，请补齐月度排班'
        : !plan.isRest && (!plan.startAt || !plan.endAt || plan.endAt <= plan.startAt) ? '班次时间待核'
        : failures.get(id) === 'DAY_CONVERSION_REQUIRED' ? '审批按天填报，请核对实际时段'
        : snapshot && (failures.has(id) || !day || !covered.has(id)) ? '日考勤读取不完整，请核对同步记录'
        : day && day.required !== !plan.isRest ? '排班与考勤应出勤状态不一致' : '';
      if (gap) { problems.add(gap); gaps.push({ ...detail, missingShift: !plan, result: gap }); }
      if (!day) continue;
      const proofs = new Map<RecordRow, string>();
      const verified = new Set<RecordRow>();
      for (const row of day.records) {
        if (!categories[row.type] || point(row) !== id || row.resolution === 'duplicate') continue;
        const proof = approvalId(row, sources.get(row.sourceId));
        if (!proof) continue;
        proofs.set(row, proof);
        if (plan && row.type !== 'overtime' && !difference(row, plan)
          && (row.type !== 'makeup' || !makeupReason(plan, makeups.get(id + proof), input.cutoffAt)))
          verified.add(row);
      }
      const coverage = plan && !gap && sourceReady ? shiftCoverage(plan, day, verified) : '';
      for (const row of day.records) {
        const key = categories[row.type];
        if (!key || point(row) !== id || row.resolution === 'duplicate') continue;
        const bucket = buckets.get(key)!;
        const proof = proofs.get(row);
        const makeup = key === 'makeup' && proof ? makeups.get(id + proof) : undefined;
        if (makeup) makeups.delete(id + proof);
        const review = reviewReason(row, !!proof, plan, day, makeup, input.cutoffAt);
        const mismatch = !review && plan && !gap && sourceReady ? difference(row, plan) : '';
        if (mismatch && proof) bucket.differences.set(proof, mismatch);
        const reason = review || mismatch || (key === 'overtime' ? '请核对实际加班人和打卡时段'
          : coverage || (missing.has(id) && key !== 'makeup' ? '核对缺卡点与批准时段' : ''));
        if (reason) bucket.reasons.add(reason);
        if (row.state === 'effective' && row.resolution === 'usable' && row.unit === 'hour') {
          if (proof) bucket.approvals.add(proof);
          else bucket.unknownCount = true;
          bucket.employees.add(person.employeeId);
          if (Number.isFinite(Number(row.effectiveHours))) bucket.hours += Number(row.effectiveHours);
        }
        const destination = row.type === 'overtime' && row.overtimeCompensation
          ? row.overtimeCompensation === 'time_off' ? ' · 转调休' : ' · 加班费' : '';
        const result = !sourceReady ? '来源待核，暂不能核实原单和班次'
          : gap ? '请先处理共性问题' : reason || (key === 'leave' ? '请区分请假和调休' : '班次时段已覆盖');
        bucket.details.push({ ...detail, interval: [range(row.startsAt, row.endsAt, date) + destination, makeupInfo(makeup)].filter(Boolean).join(' · '),
          result: (sourceReady && proof && usable(row) ? '原单匹配，' : '') + result });
      }
    }
  }
  for (const fact of makeups.values()) {
    const detail = byDay.get(point(fact));
    if (!detail) continue;
    const bucket = buckets.get('makeup')!, result = '存在尚未匹配的补卡单，请核对缺卡点';
    bucket.reasons.add(result);
    bucket.details.push({ ...detail, interval: makeupInfo(fact), result });
  }
  const common = [...problems];
  const entries = [...buckets.values()].map(row => {
    // Existing paid leave does not identify compensatory time used. Never count it as ordinary leave.
    if (row.key === 'leave' && row.details.length) row.reasons.add('请假单尚未区分调休，请核实假别');
    const duration = row.key === 'overtime' || row.key === 'outing';
    const value = row.key === 'leave' || row.key === 'timeOff' ? null : duration ? row.hours || null
      : row.unknownCount ? null : row.approvals.size || null;
    // A complete read covers daily attendance and its linked approvals only.
    const status = row.key === 'timeOff' ? 'ledger' : !sourceReady ? 'source'
      : row.differences.size ? 'difference' : !row.details.length ? 'unlinked'
      : row.reasons.size || value === null ? 'review' : gaps.length ? 'blocked' : 'matched';
    const reason = status === 'ledger' ? '调休使用台账尚未接入'
      : status === 'source' ? '来源待核，暂不能判断是否有单'
      : status === 'unlinked' ? '日考勤未见关联单'
      : status === 'blocked' ? '请先处理共性问题'
      : status === 'matched' ? '' : [...row.differences.values()][0] || [...row.reasons][0] || '请核实审批记录';
    return { key: row.key, value, people: row.employees.size, status, differenceCount: row.differences.size, reason, details: row.details };
  });
  return { entries, gaps, sourceReady, problems: common,
    source: input.damaged ? '考勤版本待核' : snapshot ? '考勤第 ' + snapshot.version + ' 版 · ' + (snapshot.status === 'sealed' ? '已封账' : '未封账') : '尚无考勤版本' };
}
