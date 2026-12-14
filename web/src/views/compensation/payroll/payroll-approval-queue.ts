import type { PayrollBatch, PayrollSubject } from '@/types/payroll.types';
import { batchStatus, currentVersion, needsUpdate, purposeLabels } from './payroll-state';

export type ApprovalQueueMode = 'mine' | 'records';
export interface ApprovalQueueRow {
  id: string; subjectId: string; companyName: string; month: string; payMonth: string;
  calculationVersion: number; status: string; purposeLabel: string; pendingMine: boolean; needsUpdate: boolean;
}
export function approvalQueueRows(subject: PayrollSubject, month: string, batches: PayrollBatch[], actorId: string): ApprovalQueueRow[] {
  if (!actorId || !subject.capabilities.some(capability => ['payroll_review', 'payroll_approve'].includes(capability))) return [];
  return batches.flatMap(batch => {
    const version = currentVersion(batch);
    if (batch.subjectId !== subject.id || batch.month !== month || !['formal', 'validation'].includes(batch.purpose) || !version
      || !version.submittedById || version.submittedById === actorId || !Array.isArray(version.approvalPath)
      || !Number.isInteger(version.reviewerCount) || version.reviewerCount < 0 || version.reviewerCount >= version.approvalPath.length
      || !Number.isInteger(version.approvalStep) || version.approvalStep < 0 || version.approvalStep > version.approvalPath.length
      || new Set(version.approvalPath).size !== version.approvalPath.length) return [];
    const ownIndex = version.approvalPath.indexOf(actorId);
    if (ownIndex < 0 || !subject.capabilities.includes(ownIndex < version.reviewerCount ? 'payroll_review' : 'payroll_approve')) return [];
    const pendingMine = batch.status === 'pending' && version.status === 'pending' && version.approvalStep === ownIndex;
    return [{ id: batch.id, subjectId: subject.id, companyName: subject.name, month: batch.month, payMonth: batch.payMonth,
      calculationVersion: version.version, status: pendingMine ? ownIndex < version.reviewerCount ? '待我复核' : '待我审批' : batchStatus(batch),
      purposeLabel: purposeLabels[batch.purpose], pendingMine, needsUpdate: needsUpdate(batch) }];
  });
}
