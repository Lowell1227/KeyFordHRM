import type { PayrollBatchProgress, PayrollMonthlyStep } from '@/types/payroll-monthly.types';
import type { WorkspaceCompany, WorkspaceStage } from './payroll-workspace';
import type { StageTaskItem } from './payroll-stage-presentation';

export type BatchRow = Omit<PayrollBatchProgress, 'approval' | 'payslip' | 'payment'> & {
  approval: StageTaskItem;
  payslip: StageTaskItem | null;
  payment: StageTaskItem | null;
};

export function batchTasks(company: WorkspaceCompany, stage: WorkspaceStage): BatchRow[] {
  const { summary, subject } = company;
  if (!['approve', 'finish'].includes(stage) || company.state !== 'ready' || summary?.subjectId !== subject.id
    || !summary || !Array.isArray(summary.batchProgress) || summary.purpose !== summary.domain) return [];
  const has = (...caps: string[]) => subject.capabilities.some(cap => caps.includes(cap));
  const full = has('payroll_edit', 'payroll_view'), final = has('payroll_export', 'payroll_settle', 'payroll_view');
  const approver = has('payroll_review', 'payroll_approve');
  if (!full && !final && !approver) return [];

  return summary.batchProgress.flatMap(batch => {
    if (batch.purpose !== summary.domain || !/^[\w-]+$/.test(batch.batchId)
      || batch.version !== null && (!Number.isSafeInteger(batch.version) || batch.version < 1)) return [];
    const item = (key: 'approval' | 'payslip' | 'payment', step: PayrollMonthlyStep): StageTaskItem => {
      const link = step.to, path = link?.path, pending = step.status === 'pending';
      const batches = path === `/payroll/batches/${batch.batchId}` && full;
      const results = path === `/payroll/results/${batch.batchId}` && final;
      const approvals = path === `/payroll/approvals/${batch.batchId}` && approver;
      const allowed = key === 'approval' ? approvals || batches && (!pending || has('payroll_edit'))
        : key === 'payslip' ? batches && (!pending || has('payroll_edit'))
          : pending ? results && has('payroll_settle') : results || batches;
      const to = allowed && step.key === key && link?.query?.subjectId === subject.id && link.query.month === summary.month
        && Object.keys(link.query).length === 2 ? link : null;
      const countText = step.count == null ? '' : `${key === 'approval' ? '待审批' : key === 'payslip' ? '待发布' : '待登记'} ${step.count} 人`;
      return { ...step, key, id: `${subject.id}:${batch.batchId}:${batch.version}:${key}`, subjectId: subject.id,
        companyName: subject.name, to, countText, handler: step.handler ?? '' };
    };
    if (!batch.approval || batch.approval.key !== 'approval') return [];
    const approval = item('approval', batch.approval);
    const approved = approval.status === 'complete' && batch.version !== null;
    const payslip = approved && full && batch.payslip ? item('payslip', batch.payslip) : null;
    const payment = approved && (full || final) && batch.payment ? item('payment', batch.payment) : null;
    if (!approval.to && !payslip && !payment) return [];
    return [{ ...batch, approval, payslip, payment }];
  });
}

export function currentBatchTask(company: WorkspaceCompany, stage: WorkspaceStage,
  candidate: Pick<StageTaskItem, 'id' | 'subjectId' | 'key' | 'to'>): StageTaskItem | undefined {
  if (!candidate.to || candidate.subjectId !== company.subject.id) return;
  for (const batch of batchTasks(company, stage)) {
    const tasks = stage === 'approve' ? [batch.approval] : [batch.approval, batch.payslip, batch.payment];
    const current = tasks.find(task => task?.id === candidate.id && task.key === candidate.key);
    if (current?.to && current.to.path === candidate.to.path && current.to.label === candidate.to.label &&
      current.to.query.month === candidate.to.query?.month && current.to.query.subjectId === candidate.to.query?.subjectId) return current;
  }
}
