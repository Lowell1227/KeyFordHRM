import type {
  DingtalkAttendanceDay, DingtalkAttendancePending, DingtalkAttendancePunch,
  DingtalkAttendanceSchedule,
} from "./dingtalk-attendance.service";

/** Only planned times in Beijing time may leave the reader as a comparison. */
export type AttendancePlanComparison = {
  checkType: "OnDuty" | "OffDuty";
  original?: string;
  schedule?: string;
  punch?: string;
  daily?: string;
};
export type PlanMetadata = { original: string | null; features: unknown };
type RecordInfo = { source: string | null; record: string | null };
export type DailyPlan = RecordInfo & {
  planId: string;
  checkType: string;
  plannedAt: string | null;
  checkedAt: string | null;
  processInstanceId: string | null;
};
type Match = {
  row: DingtalkAttendanceSchedule;
  meta: PlanMetadata;
  punch?: DingtalkAttendancePunch;
  info?: RecordInfo;
  daily?: DailyPlan;
  times: string[];
};
type Timestamp = (raw: unknown) => string | null;

export const optionalId = (value: unknown) =>
  (typeof value === "number" && Number.isSafeInteger(value) && value > 0) ||
  (typeof value === "string" && /^[1-9]\d{0,19}$/.test(value)) ? String(value) : null;

function decode(value: unknown): unknown {
  if (typeof value !== "string" || value.length > 16384) return value;
  try { return JSON.parse(value); } catch { return null; }
}

function clock(date: string, value?: string | null): string | undefined {
  if (!value) return;
  const ms = Date.parse(value) - Date.parse(date + "T00:00:00+08:00");
  if (ms < 0 || ms >= 2 * 86400000 || !Number.isFinite(ms)) return;
  return (ms >= 86400000 ? "次日 " : "") + new Date(ms).toISOString().slice(11, ms % 1000 ? 23 : 19);
}

function comparison({ row, meta, punch, daily }: Match): AttendancePlanComparison {
  return {
    checkType: row.checkType as AttendancePlanComparison["checkType"],
    original: clock(row.workDate, meta.original),
    schedule: clock(row.workDate, row.plannedAt),
    punch: clock(row.workDate, punch?.plannedAt),
    daily: clock(row.workDate, daily?.plannedAt),
  };
}

function flexEvidence({ row, meta, punch, daily }: Match, timestamp: Timestamp) {
  const data = decode(meta.features);
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      !row.plannedAt || !meta.original || !punch || !daily?.plannedAt) return;
  const f = data as Record<string, unknown>;
  const range = decode(f.checkOriginFlexMinutes ?? f.flexMinutes);
  const minutes = (Date.parse(row.plannedAt) - Date.parse(meta.original)) / 60000;
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger) ||
      !Number.isInteger(minutes) || minutes <= 0 || minutes < range[0] || minutes > range[1] ||
      daily.plannedAt !== meta.original || ![meta.original, row.plannedAt].includes(punch.plannedAt)) return;
  const featureTime = (value: unknown) =>
    timestamp(typeof value === "string" && /^\d{13}$/.test(value) ? Number(value) : value);
  const adjusted = row.checkType === "OffDuty" && f.timeAdjustBy === "flex_work" &&
    f.flexChangedSource === "normal_leave" && featureTime(f.rootPointTime) === meta.original &&
    featureTime(f.changedCheckTime) === row.plannedAt && punch.plannedAt === row.plannedAt;
  return { adjusted };
}

function coveredByLeave(day: DingtalkAttendanceDay, cards: Match[]) {
  const on = cards.find(c => c.row.checkType === "OnDuty");
  const off = cards.find(c => c.row.checkType === "OffDuty");
  if (!day.complete || day.schedule.length !== 2 || day.punches.length !== 2 ||
      !on?.row.plannedAt || !off?.row.plannedAt || on.row.plannedAt >= off.row.plannedAt ||
      !on.meta.original || !off.meta.original || on.meta.original >= off.meta.original ||
      !on.row.classId || on.row.classId !== off.row.classId) return false;
  const leave = day.approvals.find(a => a.processInstanceId === cards[0].punch?.processInstanceId);
  if (!leave || leave.state !== "approved" || leave.businessType !== 3 || !leave.startsAt || !leave.endsAt) return false;
  const { startsAt, endsAt, processInstanceId } = leave;
  return cards.every(({ row, meta, punch, info, daily, times }) =>
    info?.source === "SYSTEM" && punch?.result === "NotSigned" && punch.approvalLinked &&
    punch.processInstanceId === processInstanceId && daily?.processInstanceId === processInstanceId &&
    (!row.approvalLinked || (!!row.approvalId && row.approvalId === punch.approvalId)) &&
    !!meta.original && !!row.plannedAt && meta.original === daily.plannedAt && meta.original === punch.plannedAt &&
    times.every(time => startsAt <= time && time <= endsAt));
}

function restOvertime(day: DingtalkAttendanceDay, cards: Match[]) {
  if (!day.schedule.some(s => s.isRest) || cards.length !== 2 || day.punches.length !== 2) return false;
  const start = cards.find(c => c.row.checkType === "OnDuty")?.row.plannedAt;
  const end = cards.find(c => c.row.checkType === "OffDuty")?.row.plannedAt;
  if (!start || !end || start >= end || !day.approvals.some(a =>
    a.businessType === 1 && a.state === "approved" && a.startsAt && a.endsAt &&
    a.startsAt < a.endsAt && a.startsAt < end && a.endsAt > start)) return false;
  // Only the card-list baseline may lose the seconds. Don't round a shift, actual punch or approval.
  return cards.every(({ row, meta, punch, daily, info }) =>
    !row.classId && !row.approvalLinked && !punch?.approvalLinked && !!row.plannedAt && row.plannedAt.endsWith(".000Z") &&
    row.plannedAt === meta.original && row.plannedAt === daily?.plannedAt &&
    info?.source === "USER" && !!info.record && info.record === daily.record &&
    punch?.result === "Normal" && punch.location === "Normal" && !!punch.checkedAt &&
    (punch.plannedAt === row.plannedAt || punch.plannedAt === row.plannedAt.slice(0, 16) + ":00.000Z"));
}

function isUnlinkedMakeup(day: DingtalkAttendanceDay, { row, punch, daily, info }: Match) {
  return !row.approvalLinked && punch?.approvalLinked && !punch.approvalId && !punch.processInstanceId &&
    info?.source === "APPROVE" && daily?.source === "APPROVE" && !daily.processInstanceId &&
    !!info.record && info.record === daily.record && !!punch.checkedAt && punch.checkedAt === daily.checkedAt &&
    day.approvals.some(a => a.businessType === 4 && a.state === "approved" &&
      a.startsAt === punch.checkedAt && a.endsAt === punch.checkedAt);
}

/** Only identical plan times are executable. Richer evidence explains a discrepancy, never resolves pay. */
export function compareDayPlans(
  day: DingtalkAttendanceDay, metadata: Map<string, PlanMetadata>, plans: DailyPlan[],
  punchInfo: WeakMap<DingtalkAttendancePunch, RecordInfo>, timestamp: Timestamp,
): { row: DingtalkAttendanceSchedule; plannedAt: string | null; issue?: DingtalkAttendancePending }[] {
  const cards: Match[] = day.schedule.filter(row => !row.isRest).map(row => {
    const matches = (p: { planId: string; checkType: string }) => p.planId === row.id && p.checkType === row.checkType;
    const punches = day.punches.filter(matches), daily = plans.filter(matches);
    const times = [row, ...punches, ...daily].flatMap(p => p.plannedAt ? [p.plannedAt] : []);
    const punch = punches.length === 1 ? punches[0] : undefined;
    return { row, meta: metadata.get(row.id)!, times: [...new Set(times)], punch,
      info: punch && punchInfo.get(punch), daily: daily.length === 1 ? daily[0] : undefined };
  });
  const overtime = day.complete && plans.length === 2 && restOvertime(day, cards);
  const covered = plans.length === 2 && coveredByLeave(day, cards);
  return cards.map(card => {
    const { row, times } = card;
    if (isUnlinkedMakeup(day, card)) {
      return { row, plannedAt: times.length === 1 ? times[0] : null,
        issue: { code: "MAKEUP_LINK_UNPROVEN", plan: comparison(card) } };
    }
    if (times.length === 1) return { row, plannedAt: times[0] };
    if (!times.length) return { row, plannedAt: null, issue: { code: "SCHEDULE_PLAN_UNPROVEN" } };
    const flex = flexEvidence(card, timestamp);
    let code = "SCHEDULE_PLAN_CONFLICT";
    if (overtime) code = "REST_OVERTIME_REVIEW";
    else if (flex && covered) code = "FLEX_LEAVE_COVERED";
    else if (flex?.adjusted) code = "FLEX_LEAVE_ADJUSTED";
    else if (flex) code = "FLEX_PLAN_REVIEW";
    return { row, plannedAt: null, issue: { code, plan: comparison(card) } };
  });
}
