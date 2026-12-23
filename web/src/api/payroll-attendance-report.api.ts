import type { AxiosResponse } from 'axios';
import http from './http';

type Figures = {
  units: string | null; normal: string | null; leave: string | null; overtime: string | null;
  outing: string | null; trip: string | null; late: string | null; early: string | null;
  makeup: string | null; absence: string | null; missing: number | null;
};
export type ReportDay = Figures & {
  workDate: string; shift: string; received: boolean; required: boolean | null; reasons: string[];
};
export type ReportPerson = Figures & {
  employeeId: string; name: string; employeeNo: string | null; scheduled: number | null; pending: number; days: ReportDay[];
};
export interface AttendanceReport {
  subjectId: string; month: string; version: number; sealed: boolean; hash: string; warnings: string[]; rows: ReportPerson[];
  comparison: { addedDays: number; removedDays: number; pendingDays: number };
  exportBlockedReason: string | null;
}

const root = '/payroll/attendance/report';
export async function readAttendanceReport(subjectId: string, month: string, version: number) {
  const report = await http.get<never, AttendanceReport>(root, { params: { subjectId, month, version }, skipErrorMessage: true });
  if (report?.subjectId !== subjectId || report.month !== month || report.version !== version
    || typeof report.sealed !== 'boolean' || !report.comparison
    || [report.comparison.addedDays, report.comparison.removedDays, report.comparison.pendingDays].some(value => !Number.isSafeInteger(value) || value < 0)
    || (report.exportBlockedReason !== null && !report.exportBlockedReason?.trim())
    || !Array.isArray(report.rows) || !Array.isArray(report.warnings) || !/^[a-f0-9]{64}$/.test(report.hash)
    || report.rows.some(person => !Array.isArray(person.days) || person.days.some(day => !day.workDate.startsWith(month + '-')))) {
    throw new Error('公司、月份或考勤版本已变化，请刷新后重试');
  }
  return report;
}

export async function exportAttendanceReport(report: AttendanceReport, filePassword: string) {
  const response = await http.post<never, AxiosResponse<Blob>>(root + '/export',
    { expectedVersion: report.version, hash: report.hash, filePassword },
    { params: { subjectId: report.subjectId, month: report.month }, responseType: 'blob', timeout: 60000, skipErrorMessage: true });
  if (String(response.headers['content-type']).includes('application/json')) throw { response: { data: response.data } };
  if (!(response.data instanceof Blob) || !response.data.size ||
    !String(response.headers['content-type']).includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')) {
    throw new Error('导出文件不完整，请重试');
  }
  return response.data;
}
