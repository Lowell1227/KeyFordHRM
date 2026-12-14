import http from './http';
import type { PayrollMonthlyRosterQuery, PayrollMonthlyRosterResult, PayrollMonthlySummary, PayrollRosterConfirmation } from '@/types/payroll-monthly.types';

export const payrollMonthlyApi = {
  monthly: (subjectId: string, month: string) => http.get<never, PayrollMonthlySummary>('/payroll/monthly', {
    params: { subjectId, month }, skipErrorMessage: true,
  }),
  roster: (query: PayrollMonthlyRosterQuery) => http.get<never, PayrollMonthlyRosterResult>('/payroll/monthly/roster', {
    params: query, skipErrorMessage: true,
  }),
  confirmRoster: (input: { subjectId: string; month: string; sourceHash: string }) =>
    http.post<never, PayrollRosterConfirmation>('/payroll/monthly/roster/confirm', input, { skipErrorMessage: true }),
};
