import * as ExcelJS from 'exceljs';
import type { AttendanceReport } from './payroll-attendance-report';

export async function attendanceWorkbook(report: AttendanceReport, preview: boolean) {
  const book = new ExcelJS.Workbook();
  const summary = book.addWorksheet('员工月报'), daily = book.addWorksheet('逐日明细');
  const header = ['应勤单位', '正常出勤（小时）', '请假（小时）', '加班（小时）', '外出（小时）', '出差（小时）',
    '迟到（小时）', '早退（小时）', '补卡（小时）', '缺勤（小时）', '缺卡记录（条）'];
  const { pendingDays, addedDays, removedDays } = report.comparison;
  const basis = report.sealed ? '原封账依据仅含所选版本考勤。缺少当时的档案及排班快照，无法还原原封账表。' : '按所选版本考勤汇总。';
  for (const sheet of [summary, daily]) {
    sheet.addRow([preview ? '虚构预览' : '考勤核对', report.subjectName, report.month,
      report.version ? '第 ' + report.version + ' 版' : '未同步', report.sealed ? '已封账' : '未封账',
      '差异核对', pendingDays + ' 人日待核', '审批差异另行核对']);
    sheet.addRow([basis + '姓名、工号和部门排班取当前资料。— 表示无数据。请假未区分调休，补卡时长不计入正常出勤。']);
    sheet.mergeCells('A2:N2');
    sheet.addRow(['当前资料差异 · 名单新增 ' + addedDays + ' 人日，移出 ' + removedDays + ' 人日。' + report.warnings.join(' ')]);
    sheet.mergeCells('A3:N3');
    sheet.views = [{ state: 'frozen', ySplit: 4, xSplit: 2 }];
  }
  summary.addRow(['工号', '姓名', '当前工作班（个）', ...header, '待核日期数']);
  daily.addRow(['工号', '姓名', '日期', '当前部门排班', '考勤要求', ...header, '核对状态']);
  const values = (row: Pick<AttendanceReport['rows'][number], 'units' | 'normal' | 'leave' | 'overtime' | 'outing' | 'trip'
    | 'late' | 'early' | 'makeup' | 'absence' | 'missing'>) =>
    [row.units, row.normal, row.leave, row.overtime, row.outing, row.trip, row.late, row.early, row.makeup, row.absence, row.missing]
      .map(value => value === null ? '—' : Number(value));
  for (const person of report.rows) {
    const name = [person.employeeNo ?? '未登记', person.name];
    summary.addRow([...name, person.scheduled ?? '—', ...values(person), person.pending]);
    for (const day of person.days) daily.addRow([...name, day.workDate, day.shift,
      day.required === null ? '待核' : day.required ? '应出勤' : '无需正常出勤', ...values(day), day.reasons.join('、') || '已记录']);
  }
  for (const sheet of [summary, daily]) {
    sheet.columns.forEach(column => { column.width = 20; });
    sheet.getColumn(2).width = 32;
    for (const index of [2, 3]) {
      sheet.getRow(index).alignment = { wrapText: true, vertical: 'middle' };
      sheet.getRow(index).height = 32;
    }
    sheet.getRow(4).font = { bold: true };
    sheet.autoFilter = { from: { row: 4, column: 1 }, to: { row: sheet.rowCount, column: sheet.columnCount } };
  }
  daily.getColumn(4).width = 38;
  daily.getColumn(daily.columnCount).width = 72;
  const bytes = await book.xlsx.writeBuffer();
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
}
