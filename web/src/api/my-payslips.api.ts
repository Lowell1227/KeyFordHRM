import type { PayslipDetail, PayslipPage } from '@/types/payslip.types';
import http from './http';

const root = '/my-payslips';
const target = (id: string) => `${root}/${encodeURIComponent(id)}`;

export const myPayslipsApi = {
  list: (page: number, pageSize: number, signal: AbortSignal) =>
    http.get<never, PayslipPage>(root, { params: { page, pageSize }, signal }),
  detail: (id: string, signal: AbortSignal) =>
    http.get<never, PayslipDetail>(target(id), { signal }),
  view: (id: string, signal: AbortSignal) =>
    http.post<never, { viewedAt: string }>(`${target(id)}/view`, {}, { signal, skipErrorMessage: true }),
};
