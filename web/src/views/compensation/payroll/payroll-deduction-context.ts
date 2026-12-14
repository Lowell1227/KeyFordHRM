import type { PayrollBatch, PayrollDeductionProfile } from '@/types/payroll.types';

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
// A calculation date is a material-selection basis, not evidence of an actual payment.
export function deductionCalculationDates(batches: PayrollBatch[], subjectId: string, month: string): { dates: string[]; complete: boolean } {
  if (batches.some(batch => batch.subjectId !== subjectId || batch.month !== month)) return { dates: [], complete: false };
  const current = batches.filter(batch => batch.status !== 'voided');
  const dates = new Set<string>();
  let complete = current.length > 0;
  for (const batch of current) {
    const versions = [...batch.versions].sort((a, b) => b.version - a.version), latest = versions[0];
    const date = typeof latest?.payDate === 'string' ? latest.payDate.slice(0, 10) : '';
    if (!latest || versions.filter(version => version.version === latest.version).length !== 1 || !validDate(date)) complete = false;
    else dates.add(date);
  }
  return { dates: [...dates].sort(), complete };
}
export function deductionContextRows<T extends Pick<PayrollDeductionProfile, 'employeeId' | 'payDate' | 'status'>>(
  rows: T[], range: 'all' | 'applicable', payDate: string, employeeId: string,
): T[] {
  return rows.filter(row => (!employeeId || row.employeeId === employeeId) && (range === 'all'
    || validDate(payDate) && row.payDate.slice(0, 10) === payDate && ['active', 'draft', 'pending', 'returned'].includes(row.status)));
}
