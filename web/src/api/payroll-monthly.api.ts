import http from './http';
import { payrollSaved } from './payroll-change';
import type { PayrollCompanyInfo, PayrollMonthlyRosterQuery, PayrollMonthlyRosterResult, PayrollMonthlySummary, PayrollRosterConfirmation } from '@/types/payroll-monthly.types';

export const payrollMonthlyApi = {
  companies: (month: string) => http.get<never, { month: string; companies: PayrollCompanyInfo[] }>('/payroll/monthly/companies', {
    params: { month }, skipErrorMessage: true,
  }),
  monthly: (subjectId: string, month: string) => http.get<never, PayrollMonthlySummary>('/payroll/monthly', {
    params: { subjectId, month }, skipErrorMessage: true,
  }),
  roster: (query: PayrollMonthlyRosterQuery) => http.get<never, PayrollMonthlyRosterResult>('/payroll/monthly/roster', {
    params: query, skipErrorMessage: true,
  }),
  confirmRoster: (input: { subjectId: string; month: string; sourceHash: string }) =>
    http.post<never, PayrollRosterConfirmation>('/payroll/monthly/roster/confirm', input, { skipErrorMessage: true }).then(payrollSaved),
};
