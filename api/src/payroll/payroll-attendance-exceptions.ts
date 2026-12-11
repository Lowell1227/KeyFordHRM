import { payrollHash } from './payroll-transaction';
import type { AttendanceWindowPhase } from './payroll-attendance-window.service';

export interface AttendanceMakeup {
  employeeId: string;
  workDate: string;
  processHash: string;
  missingSourceIds: string[];
  plannedTimes?: string[];
  approvalReference?: string;
  submittedAt?: string;
  observedAt?: string;
  finishedAt?: string;
  terminalHash?: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
}
export interface AttendanceMissingPunch {
  employeeId: string;
  workDate: string;
  sourceIds: string[];
  proofHash: string;
  firstObservedAt: string;
  observedAt: string;
  recipientProof?: string;
}
export interface AttendanceCutoffEvidence {
  cutoffAt: string;
  reminderStartsAt: string | null;
  revision: number;
  pendingMakeups: AttendanceMakeup[];
  missingPunches?: AttendanceMissingPunch[];
}
export type AttendanceCorrection = ReturnType<typeof payrollAttendanceCorrection>;

export function eligiblePendingMakeup(facts: {
  submittedAt?: string; observedAt?: string; cutoffAt: string; missingSourceIds: string[];
  coverageComplete: boolean; approvedRule: boolean;
}) {
  const cutoff = Date.parse(facts.cutoffAt), submitted = Date.parse(facts.submittedAt ?? ''), observed = Date.parse(facts.observedAt ?? '');
  return facts.coverageComplete && facts.approvedRule && facts.missingSourceIds.length > 0 &&
    submitted <= cutoff && observed >= cutoff;
}

export function payrollAttendanceCorrection(
  frozen: { snapshotId: string; sealedHash: string; cutoffAt: string },
  pending: Pick<AttendanceMakeup, 'employeeId' | 'workDate' | 'processHash' | 'missingSourceIds' | 'plannedTimes' | 'approvalReference'>,
  terminal: { finishedAt: string; terminalHash: string; status: 'approved' | 'rejected' | 'cancelled' },
) {
  const key = payrollHash(['attendance-correction-v1', frozen.snapshotId, frozen.sealedHash, pending.employeeId,
    pending.workDate, pending.processHash, [...pending.missingSourceIds].sort(), [...(pending.plannedTimes ?? [])].sort(), terminal.terminalHash]);
  return { key, originalSnapshotId: frozen.snapshotId, originalSealedHash: frozen.sealedHash, cutoffAt: frozen.cutoffAt,
    ...pending, ...terminal };
}

export function attendanceNotificationAction(phase: AttendanceWindowPhase, status: string | null) {
  if (phase !== 'reminders') return status === 'failed' ? 'cancel' : 'hold';
  return status === null || status === 'failed' ? 'send' : 'hold';
}
