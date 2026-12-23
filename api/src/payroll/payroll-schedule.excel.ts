import { BadRequestException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

export const scheduleFileLimit = 5 * 1024 * 1024;
const maxRows = 10000;
const headers = ['工号', '姓名', '日期', '班次', '上班时间', '下班时间', '是否跨天', '换班原因'];
export type ScheduleError = { field: string; message: string };
export type ScheduleSourceRow = {
  sheet: string; row: number; employeeNo: string; name: string; workDate: string; shift: string;
  start: string; end: string; cross: string; reason: string | null; errors: ScheduleError[];
};
export type ScheduleFile = { sourceHash: string; sheets: string[]; rows: ScheduleSourceRow[] };

export async function buildScheduleTemplate(month: string) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(month + '排班', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
  const hints = ['按任职当日的工号填写，保留前导零。', '与员工档案中的姓名一致。',
    '填写 ' + month + ' 的日期，每人每天一行。可复制此工作表分别填写不同部门。',
    '例如早班、夜班。休息日填“休息”，上下班时间留空。', '北京时间，例如 09:00。', '北京时间，例如 18:00。',
    '填写“是”或“否”。跨夜班的日期按上班日填写。', '调整已导入的班次时必填，最多 200 字。只填写本次需要调整的行。'];
  sheet.columns = headers.map((header, i) => ({ header, width: [18, 16, 19, 16, 16, 16, 17, 40][i],
    style: { numFmt: i === 2 ? 'yyyy-mm-dd' : i === 4 || i === 5 ? 'hh:mm' : '@' } }));
  const first = sheet.getRow(1);
  first.height = 26;
  first.eachCell((cell, i) => {
    cell.note = hints[i - 1];
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF285478' } };
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
  });
  sheet.getCell('G2').dataValidation = { type: 'list', formulae: ['"是,否"'], allowBlank: true };
  return Buffer.from(await book.xlsx.writeBuffer());
}

// Limit expanded XML before handing a compressed workbook to ExcelJS.
async function checkWorkbook(buffer: Buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const entries = Object.values(zip.files);
  if (entries.length > 400 || !zip.file('xl/workbook.xml')) throw new BadRequestException('请使用统一的 .xlsx 排班模板');
  let remaining = 20 * 1024 * 1024;
  for (const entry of entries) {
    if (entry.dir) continue;
    const data = (entry as unknown as { _data: { compressedContent: Uint8Array; compression: { magic: string }; uncompressedSize: number } })._data;
    if (!data || data.uncompressedSize > remaining || /vbaProject|activeX|embeddings/i.test(entry.name)) {
      throw new BadRequestException('工作簿过大或包含嵌入对象，请使用统一模板分部门上传');
    }
    const bytes = data.compression.magic === '\x08\x00'
      ? inflateRawSync(data.compressedContent, { maxOutputLength: Math.max(1, remaining) }) : data.compressedContent;
    if (bytes.length !== data.uncompressedSize || bytes.length > remaining) throw new BadRequestException('请检查工作簿大小和文件格式');
    remaining -= bytes.length;
  }
}

function cellText(cell: ExcelJS.Cell, field: string, errors: ScheduleError[], date1904: boolean): string {
  const value = cell.value;
  if (value == null) return '';
  if (cell.isMerged || typeof value === 'object' && !(value instanceof Date)) {
    errors.push({ field, message: '请取消合并，将公式或链接改为直接填写的值' });
    return '';
  }
  if (field === '日期' && (value instanceof Date || typeof value === 'number')) {
    const date = value instanceof Date ? value : new Date((value - (date1904 ? 24107 : 25569)) * 86400000);
    if (Number.isFinite(+date) && +date % 86400000 === 0) return date.toISOString().slice(0, 10);
    errors.push({ field, message: '请填写不含时间的日期' });
    return '';
  }
  if ((field === '上班时间' || field === '下班时间') && (value instanceof Date || typeof value === 'number')) {
    const ms = value instanceof Date ? ((+value % 86400000) + 86400000) % 86400000 : Math.round(value * 86400000);
    if (ms >= 0 && ms < 86400000 && ms % 60000 === 0) return new Date(ms).toISOString().slice(11, 16);
    errors.push({ field, message: '请按小时和分钟填写时间' });
    return '';
  }
  const text = String(value).trim();
  if (text.length > 200 || text.includes('\0')) {
    errors.push({ field, message: '请删除异常字符，内容不超过 200 字' });
    return '';
  }
  return text;
}

export async function parseScheduleFile(file: Express.Multer.File): Promise<ScheduleFile> {
  if (!file?.buffer?.length || file.buffer.length > scheduleFileLimit || !/\.xlsx$/i.test(file.originalname)) {
    throw new BadRequestException('请上传 5 MB 以内的 .xlsx 排班表');
  }
  const book = new ExcelJS.Workbook();
  try {
    await checkWorkbook(file.buffer);
    await book.xlsx.load(file.buffer as any);
  } catch (e) {
    if (e instanceof BadRequestException) throw e;
    throw new BadRequestException('无法读取排班表，请检查文件是否损坏、加密或格式不符');
  }
  if (!book.worksheets.length || book.worksheets.length > 50) throw new BadRequestException('排班表须包含 1 至 50 个工作表');
  const result: ScheduleFile = { sheets: [], sourceHash: createHash('sha256').update(file.buffer).digest('hex'), rows: [] };
  for (const sheet of book.worksheets) {
    result.sheets.push(sheet.name);
    const headerErrors: ScheduleError[] = [];
    const columns = new Map<string, number>();
    sheet.getRow(1).eachCell((cell, index) => {
      const label = cellText(cell, '表头', headerErrors, false);
      if (!headers.includes(label) || columns.has(label)) headerErrors.push({ field: '表头', message: '请删除多余或重复的列，保留模板列名' });
      columns.set(label, index);
    });
    const missing = headers.slice(0, 7).filter(key => !columns.has(key));
    if (missing.length) headerErrors.push({ field: '表头', message: '请补齐列名 ' + missing.join('、') });
    if (sheet.state === 'hidden' || sheet.state === 'veryHidden') headerErrors.push({ field: '工作表', message: '请先取消隐藏并核对工作表，或删除无关工作表' });
    if (headerErrors.length) {
      result.rows.push({ sheet: sheet.name, row: 1, employeeNo: '', name: '', workDate: '', shift: '', start: '', end: '', cross: '', reason: null, errors: headerErrors });
      continue;
    }
    const allowed = new Set(columns.values());
    sheet.eachRow((row, position) => {
      if (position === 1) return;
      if (result.rows.length >= maxRows) throw new BadRequestException('一次最多导入 10000 行，请分部门上传');
      const errors: ScheduleError[] = [];
      row.eachCell((_, i) => {
        if (!allowed.has(i)) errors.push({ field: '表头', message: '请为有数据的列补上模板表头或删除多余内容' });
      });
      const [employeeNo, name, workDate, shift, start, end, cross, reason] = headers.map(key =>
        columns.has(key) ? cellText(row.getCell(columns.get(key)!), key, errors, !!book.properties.date1904) : '');
      result.rows.push({ sheet: sheet.name, row: position, employeeNo, name, workDate, shift, start, end, cross, reason: reason || null, errors });
    });
  }
  if (!result.rows.length) throw new BadRequestException('排班表没有数据，请从第 2 行开始填写');
  return result;
}
