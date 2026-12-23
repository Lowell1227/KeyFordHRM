import http from './http';
import { payrollSaved } from './payroll-change';
import type { HistoricalComparisonDetail, HistoricalComparisonInput } from '@/types/payroll-reconciliation.types';

const root = '/payroll/readiness/requests/comparison';
const localErrors = { skipErrorMessage: true };
export const payrollReconciliationApi = {
  comparison: (batchId: string) => http.get<never, HistoricalComparisonDetail>(`${root}/${encodeURIComponent(batchId)}`, localErrors),
  save: (batchId: string, input: HistoricalComparisonInput) => http.post<never, HistoricalComparisonDetail>(`${root}/${encodeURIComponent(batchId)}`, input, localErrors).then(payrollSaved),
};
