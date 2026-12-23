import type { AxiosResponse } from 'axios';
import http from './http';

export interface ScheduleRange { subjectId: string; month: string }
export interface ScheduleDay {
  id: string; employeeId: string; employeeNo: string; name: string; workDate: string; shift: string;
  startTime: string | null; endTime: string | null; isRest: boolean; crossDay: boolean;
  operator: string; reason: string | null; updatedAt: string; version: number; sheet: string; row: number;
}
export interface ScheduleHistory {
  version: number; operator: string; createdAt: string; sheet: string; row: number;
  reason: string | null; before: string | null; after: string;
}
export type ScheduleTotals = Record<'added' | 'changed' | 'unchanged' | 'errors', number>;
export interface SchedulePreview {
  previewHash: string; canConfirm: boolean; sealed: boolean; sheets: string[]; summary: ScheduleTotals;
  rows: Array<{
    sheet: string; row: number; employeeNo: string; name: string; workDate: string;
    action: 'added' | 'changed' | 'unchanged' | 'error'; before: string | null; after: string;
    reason: string | null; errors: Array<{ field: string; message: string }>;
  }>;
}
export interface SchedulePage { canEdit: boolean; sealed: boolean; total: number; items: ScheduleDay[] }

import { payrollSaved } from './payroll-change';
const path = '/payroll/attendance/schedules';
const options = { skipErrorMessage: true, timeout: 60000 };
function upload(range: ScheduleRange, file: File, previewHash?: string) {
  const form = new FormData();
  form.append('subjectId', range.subjectId);
  form.append('month', range.month);
  if (previewHash) form.append('previewHash', previewHash);
  form.append('file', file);
  return form;
}
export const scheduleApi = {
  list: (params: ScheduleRange & { keyword?: string; page: number; pageSize: number }) =>
    http.get<never, SchedulePage>(path, { params, ...options }),
  history: (params: ScheduleRange & { id: string }) =>
    http.get<never, ScheduleHistory[]>(path + '/history', { params, ...options }),
  template: (params: ScheduleRange) =>
    http.get<never, AxiosResponse<Blob>>(path + '/template', { params, ...options, responseType: 'blob' }),
  preview: (range: ScheduleRange, file: File) =>
    http.post<never, SchedulePreview>(path + '/preview', upload(range, file), options),
  confirm: (range: ScheduleRange, file: File, hash: string) =>
    http.post<never, ScheduleTotals>(path + '/confirm', upload(range, file, hash), options).then(payrollSaved),
};
