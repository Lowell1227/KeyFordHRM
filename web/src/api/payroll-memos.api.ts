import http from './http';

export interface PayrollMemo {
  id: string;
  month: string;
  title: string;
  note: string;
  done: boolean;
  version: number;
  updatedAt: string;
}
export type PayrollMemoDraft = Omit<PayrollMemo, 'updatedAt'>;
export type MemoStatus = 'all' | 'pending' | 'done';
export type MemoPage = { total: number; items: PayrollMemo[] };
type Search = {
  subjectId: string; month: string; status: MemoStatus; includePrevious: boolean;
  keyword: string; page: number; pageSize: number;
};
export const payrollMemos = {
  search: (input: Search) => http.post<never, MemoPage>('/payroll/memos/search', input, { skipErrorMessage: true }),
  save: (subjectId: string, { id, month, title, note, done, version }: PayrollMemoDraft) =>
    http.post<never, PayrollMemo>('/payroll/memos/save', { subjectId, id, month, title, note, done, version }, { skipErrorMessage: true }),
};
