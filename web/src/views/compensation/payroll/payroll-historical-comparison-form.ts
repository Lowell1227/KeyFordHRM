import type { PayrollNetSnapshot } from '@/types/payroll.types';
import type { HistoricalComparison, HistoricalFacts, HistoricalPayment } from '@/types/payroll-reconciliation.types';

export interface HistoricalDraft {
  employeeId: string; paymentsProvided: boolean; payments: HistoricalPayment[];
  socialInsurance: string; housingFund: string; incomeTax: string;
  deductionReference: string; differenceReason: string; differenceReference: string;
}
export const emptyHistoricalPayment = (): HistoricalPayment => ({ paidOn: '', amount: '', reference: '' });
export function historicalDateDifference(payDate: string | undefined, payments: HistoricalPayment[] | null): boolean {
  return !!payDate && !!payments?.some(payment => !!payment.paidOn && payment.paidOn !== payDate);
}
export function historicalDraft(snapshot: PayrollNetSnapshot, comparison: HistoricalComparison | null): HistoricalDraft[] {
  return snapshot.rows.map(net => {
    const saved = comparison?.rows.find(row => row.employeeId === net.employeeId);
    return { employeeId: net.employeeId, paymentsProvided: saved?.payments != null,
      payments: saved?.payments?.map(row => ({ ...row })) ?? [emptyHistoricalPayment()],
      socialInsurance: saved?.socialInsurance ?? '', housingFund: saved?.housingFund ?? '', incomeTax: saved?.incomeTax ?? '',
      deductionReference: saved?.deductionReference ?? '', differenceReason: saved?.differenceReason ?? '', differenceReference: saved?.differenceReference ?? '' };
  });
}
export function historicalRows(rows: HistoricalDraft[]): HistoricalFacts[] {
  return rows.map(row => ({ employeeId: row.employeeId, payments: row.paymentsProvided ? row.payments.map(p => ({ ...p, reference: p.reference.trim() })) : null,
    socialInsurance: row.socialInsurance.trim() || null, housingFund: row.housingFund.trim() || null, incomeTax: row.incomeTax.trim() || null,
    deductionReference: row.deductionReference.trim(), differenceReason: row.differenceReason.trim(), differenceReference: row.differenceReference.trim() }));
}
export function historicalErrors(rows: HistoricalDraft[], reason: string): Record<string, string> {
  const errors: Record<string, string> = {}, money = /^\d{1,16}(\.\d{1,2})?$/;
  if (!reason.trim() || reason.trim().length > 500) errors.reason = '请填写本次保存依据，不超过500字';
  rows.forEach((row, index) => {
    const key = (field: string) => `${index}.${field}`;
    for (const field of ['socialInsurance', 'housingFund', 'incomeTax'] as const) {
      if (row[field] && !money.test(row[field])) errors[key(field)] = '金额须非负且最多两位小数';
    }
    if (row.paymentsProvided) row.payments.forEach((payment, p) => {
      const date = new Date(`${payment.paidOn}T00:00:00.000Z`);
      if (!/^[2-9]\d{3}-\d{2}-\d{2}$/.test(payment.paidOn) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== payment.paidOn) errors[key(`payments.${p}.paidOn`)] = '请填写真实有效的实际发放日期';
      if (!money.test(payment.amount)) errors[key(`payments.${p}.amount`)] = '金额须非负且最多两位小数';
      if (!payment.reference.trim() || payment.reference.trim().length > 200) errors[key(`payments.${p}.reference`)] = '请填写凭证引用，不超过200字';
    });
  });
  return errors;
}
