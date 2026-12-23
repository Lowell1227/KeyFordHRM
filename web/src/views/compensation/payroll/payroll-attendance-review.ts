import type { PayrollAttendanceReview, PayrollConfirmedAbsence } from '@/types/payroll-absence.types';
import type { AttendanceSyncIssue, AttendanceSyncPlan, PayrollAttendanceSyncJob } from '@/types/payroll.types';

type SyncDay = {
  employeeId: string; workDate: string; kind: 'fetch' | 'review';
  issues: AttendanceSyncIssue[]; plans: AttendanceSyncPlan[];
};
export function attendanceSyncDays(job?: PayrollAttendanceSyncJob) {
  const days = new Map<string, SyncDay>();
  for (const issue of job?.issues ?? []) {
    if (!issue.employeeId || !issue.workDate) continue;
    const key = `${issue.employeeId}:${issue.workDate}`;
    const day: SyncDay = days.get(key) ?? { employeeId: issue.employeeId, workDate: issue.workDate, kind: 'review', issues: [], plans: [] };
    if (issue.kind === 'fetch') day.kind = 'fetch';
    if (!day.issues.some(row => row.code === issue.code && row.mappingKey === issue.mappingKey && row.message === issue.message)) day.issues.push(issue);
    // 上下班可共用一条核对提示，仍需分别保留计划时刻。
    const plan = issue.plan;
    if (plan && (plan.schedule || plan.punch || plan.daily || plan.original) &&
        !day.plans.some(row => row.checkType === plan.checkType && row.schedule === plan.schedule &&
          row.punch === plan.punch && row.daily === plan.daily && row.original === plan.original)) {
      day.plans.push(plan);
    }
    days.set(key, day);
  }
  const checkOrder = { OnDuty: 0, OffDuty: 1 };
  for (const day of days.values()) {
    day.plans.sort((a, b) => checkOrder[a.checkType] - checkOrder[b.checkType]);
  }
  return [...days.values()].sort((a, b) => a.employeeId.localeCompare(b.employeeId) || a.workDate.localeCompare(b.workDate));
}
export function attendanceSyncProgress(job?: PayrollAttendanceSyncJob) {
  const total = job?.totalCells ?? 0, covered = job?.completedCells ?? 0;
  const review = Math.min(Math.max(0, total - covered), attendanceSyncDays(job).filter(day => day.kind === 'review').length);
  return { total, covered, fetch: Math.max(0, total - covered - review), review };
}

const types: Record<string, string> = { normal: '正常出勤', paid_leave: '带薪假', unpaid_leave: '事假', sick_leave: '病假',
  business_trip: '出差', outing: '外出', makeup: '补卡', overtime: '加班', missing_punch: '缺卡', absence: '已核定缺勤', not_required: '无需出勤' };
export function attendanceTime(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return '时间待核对';
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));
}
export function attendanceRecordRows(records: unknown[]) {
  return records.map(value => {
    const row = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    if (row.state === 'effective' && row.type === 'missing_punch' && row.missingPunchTreatment === 'no_deduction' && row.resolution === 'covered') {
      return { typeLabel: '封账时仍缺卡', range: `${attendanceTime(row.startsAt)} 至 ${attendanceTime(row.endsAt)}`,
        hours: '0', status: '已按核定制度计薪' };
    }
    if (row.type === 'overtime' && row.overtimeCompensation === 'time_off' && row.resolution === 'usable') {
      return { typeLabel: '加班转调休', range: `${attendanceTime(row.startsAt)} 至 ${attendanceTime(row.endsAt)}`,
        hours: String(row.effectiveHours), status: '转调休' };
    }
    return { typeLabel: types[String(row.type)] ?? '来源待核对', range: `${attendanceTime(row.startsAt)} 至 ${attendanceTime(row.endsAt)}`,
      hours: row.resolution === 'usable' && typeof row.effectiveHours === 'string' ? row.effectiveHours : '待核定',
      status: row.resolution === 'usable' ? '可计薪' : row.resolution === 'covered' ? '已由有效记录覆盖'
        : row.state === 'revoked' || row.state === 'cancelled' || row.state === 'superseded' ? '已失效' : '待核对' };
  });
}
export function attendanceDayReviews(reviews: PayrollAttendanceReview[], day: { employeeId: string; workDate: string }) {
  return reviews.filter(row => (!row.employeeId || row.employeeId === day.employeeId) && (!row.workDate || row.workDate === day.workDate));
}
export function pendingAbsenceProposals(reviews: PayrollAttendanceReview[], confirmed: Pick<PayrollConfirmedAbsence, 'id'>[], day: { employeeId: string; workDate: string }) {
  return attendanceDayReviews(reviews, day).filter(row => row.kind === 'absence_proposed' && row.id && !confirmed.some(fact => fact.id === row.id)
    && !reviews.some(decision => decision.proposalId === row.id && ['absence_returned', 'absence_revoked'].includes(decision.kind ?? '')));
}
export const attendanceReviewLabels: Record<string, string> = {
  absence_proposed: '提出缺勤核定', absence_confirmed: '通过缺勤核定', absence_returned: '退回缺勤核定', absence_revoked: '撤销缺勤核定',
};
