import type { PayrollCapability } from '@/types/payroll.types';
import type { PayrollMonthlyLink, PayrollMonthlyStatus, PayrollRosterStatus } from '@/types/payroll-monthly.types';

export const monthlyCapabilities: PayrollCapability[] = [
  'attendance_edit', 'attendance_seal', 'payroll_view', 'payroll_edit', 'payroll_review',
  'payroll_approve', 'payroll_export', 'payroll_settle', 'payroll_parameter_review',
];
export const rosterLabels: Record<PayrollRosterStatus, string> = {
  included: '已纳入', unassigned: '待补归属', conflict: '日期或归属冲突', excluded: '明确排除',
};
export const monthlyStatusLabels: Record<PayrollMonthlyStatus, string> = {
  complete: '已完成', pending: '待办理', blocked: '需先补齐', waiting: '等待办理', unavailable: '待核实',
};
export function monthlyCount(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? String(value) : '待核实';
}
export function monthlyTarget(link: PayrollMonthlyLink, subjectId: string, month: string) {
  return { path: link.path, query: { ...link.query, subjectId, month } };
}
export function monthlyRosterTarget(subjectId: string, month: string) {
  return { path: '/payroll/monthly', query: { subjectId, month, stage: 'prepare', panel: 'roster' } };
}
