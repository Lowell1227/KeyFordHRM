import type { PayrollParameterRelease, PayrollSubject } from '@/types/payroll.types';
import { parameterAppliesInMonth } from './payroll-state';

export type ReviewMode = 'mine' | 'submitted' | 'pending' | 'recent';
export const canReviewPay = (subject: PayrollSubject) => subject.capabilities.some(c => ['payroll_review', 'payroll_approve'].includes(c));
export const canReviewMaterials = (subject: PayrollSubject) => subject.capabilities.includes('payroll_parameter_review');
export const canSubmitMaterials = (subject: PayrollSubject) => subject.capabilities.includes('payroll_edit');

export function materialScope(subject: PayrollSubject, entries: PayrollParameterRelease[], month: string) {
  if (!Array.isArray(entries) || entries.some(row => row.subjectId !== subject.id || !row.snapshot?.effectiveFrom))
    throw new Error('资料所属公司或适用日期不明确，请刷新核实');
  // 发薪日不能唯一推算工资月。单列扣缴，绝不把下月发放推定为本月工资。
  return entries.filter(row => row.kind === 'deduction' || parameterAppliesInMonth(row.snapshot, month));
}

export function matchesReview(subject: PayrollSubject, row: PayrollParameterRelease, actor: string, mode: ReviewMode): boolean {
  if (!actor || row.subjectId !== subject.id) return false;
  if (mode === 'mine') return canReviewMaterials(subject) && row.status === 'pending' && row.reviewerId === actor && row.submittedById !== actor;
  if (mode === 'submitted') return canSubmitMaterials(subject) && row.submittedById === actor;
  if (mode === 'pending') return row.status === 'pending' && (matchesReview(subject, row, actor, 'mine') || matchesReview(subject, row, actor, 'submitted'));
  return true;
}

export async function forReviewCompanies<T>(values: T[], valid: () => boolean, read: (value: T) => Promise<void>) {
  let cursor = 0;
  const worker = async () => { while (cursor < values.length && valid()) await read(values[cursor++]!); };
  await Promise.all(Array.from({ length: Math.min(4, values.length) }, worker));
}
