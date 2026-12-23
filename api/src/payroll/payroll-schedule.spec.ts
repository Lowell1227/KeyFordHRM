import * as ExcelJS from 'exceljs';
import { ForbiddenException } from '@nestjs/common';
import { PayrollScheduleController } from './payroll-schedule.controller';
import { buildScheduleTemplate, parseScheduleFile } from './payroll-schedule.excel';
import { PayrollScheduleService } from './payroll-schedule.service';
import { readArchivePayrollRosterSource } from './payroll-archive-roster';

jest.mock('./payroll-archive-roster', () => ({ readArchivePayrollRosterSource: jest.fn() }));

const subjectId = '10000000-0000-4000-8000-000000000001', month = '2026-12';
const range = { subjectId, month };
const actor: any = { id: 'actor', loginMode: 'formal' };
const person = { employeeId: 'one', name: '甲员', employeeNo: '001' };
const work = ['001', '甲员', '2026-12-01', '早班', '09:00', '18:00', '否'];
const rest = ['002', '乙员', '2026-12-01', '休息'];
const night = ['001', '甲员', '2026-12-31', '夜班', '22:00', '06:00', '是'];
const headers = ['工号', '姓名', '日期', '班次', '上班时间', '下班时间', '是否跨天', '换班原因'];

function dates(m: string) {
  return Array.from({ length: 31 }, (_, i) => m + '-' + String(i + 1).padStart(2, '0'));
}
function scopeData(m = month) {
  const rows = [person, { employeeId: 'two', name: '乙员', employeeNo: '002' }].map(p =>
    ({ ...p, status: 'included', workDates: dates(m) }));
  const employments = rows.map(r => ({ userId: r.employeeId, id: 'job-' + r.employeeId, contractSubjectId: subjectId,
    effectiveFrom: new Date('2026-01-01'), effectiveTo: null as Date | null,
    user: { name: r.name, employeeNo: r.employeeNo }, employeeNo: r.employeeNo as string | null }));
  return { rows, employments };
}
async function upload(...sheets: unknown[][][]) {
  const book = new ExcelJS.Workbook();
  sheets.forEach((rows, i) => book.addWorksheet('部门' + (i + 1)).addRows([headers, ...rows]));
  return { originalname: '排班.xlsx', buffer: Buffer.from(await book.xlsx.writeBuffer()) } as Express.Multer.File;
}
function fixture() {
  const data = scopeData(), next = scopeData('2027-01');
  (readArchivePayrollRosterSource as jest.Mock).mockImplementation(async (_tx, _id, m) => m === month ? data : next);
  const days: any[] = [], events: any[] = [], closed: any[] = [];
  const tx: any = {
    $transaction: jest.fn(callback => callback(tx)), $queryRaw: jest.fn(), $executeRaw: jest.fn().mockResolvedValue(1),
    payrollScheduleDay: {
      findMany: jest.fn(async () => days),
      createMany: jest.fn(async input => { days.push(...input.data); }),
    },
    payrollScheduleChange: { createMany: jest.fn() },
    payrollAttendanceSnapshot: { findMany: jest.fn(async () => closed) },
    payrollEvent: { create: jest.fn(input => events.push(input.data)), findFirst: jest.fn(async () => events[0]) },
  };
  const access: any = { assert: jest.fn(), assertDomain: jest.fn().mockResolvedValue('formal'), maintenancePurpose: () => 'formal' };
  const service = new PayrollScheduleService(tx, access);
  const controller = new PayrollScheduleController(service);
  return { tx, service, controller, data, next, days, events, closed, access };
}

describe('月度计划排班', () => {
  it('下载模板可直接填，工号保留前导零，Excel 日期和时间以北京时间记录', async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await buildScheduleTemplate(month) as any);
    const sheet = book.worksheets[0];
    expect((sheet.getRow(1).values as string[]).slice(1)).toEqual(headers);
    sheet.addRow(['001', '甲员', new Date('2026-12-01'), '早班', 9 / 24, 18 / 24, '否']);
    const file = { originalname: 'test.xlsx', buffer: Buffer.from(await book.xlsx.writeBuffer()) } as Express.Multer.File;
    const { controller } = fixture();
    const preview = await controller.preview(range, file, actor);
    expect(preview.rows[0]).toMatchObject({ employeeNo: '001', workDate: '2026-12-01', action: 'added', after: '早班 09:00–18:00' });
  });

  it('读取多表，列出隐藏或表头错误的工作表，拒绝公式、损坏的文件', async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet('甲').addRows([headers, [{ formula: '1+1', result: '001' }, ...work.slice(1)]]);
    book.addWorksheet('乙', { state: 'hidden' }).addRow(headers);
    book.addWorksheet('丙').addRow(['工号']);
    const file = { originalname: 'test.xlsx', buffer: Buffer.from(await book.xlsx.writeBuffer()) } as Express.Multer.File;
    const parsed = await parseScheduleFile(file);
    expect(parsed.sheets).toEqual(['甲', '乙', '丙']);
    expect(parsed.rows.map(r => r.errors[0].field)).toEqual(['工号', '工作表', '表头']);
    await expect(parseScheduleFile({ ...file, buffer: Buffer.from('oops') })).rejects.toThrow('无法读取');
  });

  it('跨工作表重复两行都报错，错行整理后再预览才能确认', async () => {
    const { controller, tx } = fixture();
    const bad = await upload([work, rest], [work, ['002', '乙员', '2026-12-02', '早班', '12:00', '10:00', '否']]);
    const preview = await controller.preview(range, bad, actor);
    expect(preview.summary).toEqual({ added: 1, errors: 3, changed: 0, unchanged: 0 });
    expect(preview.rows[2]).toMatchObject({ sheet: '部门2', row: 2, action: 'error' });
    expect(preview.canConfirm).toBe(false);
    await expect(controller.confirm({ ...range, previewHash: preview.previewHash }, bad, actor)).rejects.toThrow('错误行');
    expect(tx.payrollScheduleDay.createMany).not.toHaveBeenCalled();
    const corrected = await upload([work], [rest]);
    const fixed = await controller.preview(range, corrected, actor);
    expect(fixed.canConfirm).toBe(true);
    expect(tx.payrollScheduleDay.createMany).not.toHaveBeenCalled();
    await controller.confirm({ ...range, previewHash: fixed.previewHash }, corrected, actor);
    expect(tx.payrollScheduleDay.createMany.mock.calls[0][0].data).toMatchObject([
      { employeeId: 'one', startAt: new Date('2026-12-01T01:00:00Z'), endAt: new Date('2026-12-01T10:00:00Z') },
      { employeeId: 'two', isRest: true, startAt: null, endAt: null },
    ]);
    expect(tx.payrollScheduleChange.createMany.mock.calls[0][0].data[1]).toMatchObject({ sheet: '部门2', row: 2, actorId: actor.id });
    const again = await controller.confirm({ ...range, previewHash: fixed.previewHash }, corrected, actor);
    expect(again.unchanged).toBe(2);
    expect(tx.payrollEvent.create).toHaveBeenCalledTimes(1);
  });

  it('单行重导调整须填原因，只写变化日期，保存变更前后和来源', async () => {
    const { service, tx } = fixture();
    const first = await upload([work, rest]);
    const { previewHash } = await service.preview(range, first, actor);
    await service.confirm({ ...range, previewHash }, first, actor);
    const adjust = ['001', '甲员', '2026-12-01', '休息', '', '', '否'];
    const invalid = await service.preview(range, await upload([adjust]), actor);
    expect(invalid.rows[0].errors[0].field).toEqual('换班原因');
    const file = await upload([[...adjust, '部门调班']]);
    const review = await service.preview(range, file, actor);
    expect(review.rows[0]).toMatchObject({ action: 'changed', before: '早班 09:00–18:00', after: '休息' });
    await service.confirm({ ...range, previewHash: review.previewHash }, file, actor);
    expect(tx.payrollScheduleDay.createMany).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.payrollScheduleChange.createMany.mock.calls[1][0].data).toMatchObject([
      { version: 2, reason: '部门调班', sheet: '部门1', row: 2,
        before: { shift: '早班', isRest: false, startTime: '09:00' }, after: { shift: '休息', isRest: true, startTime: null } },
    ]);
    expect(tx.payrollEvent.create.mock.calls[1][0].data.metadata).not.toHaveProperty('rows');
  });

  it('仅允许当日已核定归属的工号和姓名，再入职按当日工号匹配', async () => {
    const { service, data } = fixture();
    data.employments[0].effectiveTo = new Date('2026-12-02');
    data.employments.push({ ...data.employments[0], effectiveFrom: new Date('2026-12-04'), effectiveTo: null, employeeNo: '003', id: 'rehire' });
    data.rows[0].employeeNo = '003';
    data.rows[1].status = 'conflict';
    const file = await upload([work, rest, ['001', '甲员', '2026-12-04', '休息'], ['003', '甲员', '2026-12-04', '休息'],
      ['003', '错误姓名', '2026-12-05', '休息'], ['', '甲员', '2026-12-06', '休息'], ['001', '甲员', '2026-12-03', '休息']]);
    const preview = await service.preview(range, file, actor);
    expect(preview.rows.map(row => row.action)).toEqual(['added', 'error', 'error', 'added', 'error', 'error', 'error']);
    expect(preview.canConfirm).toBe(false);
  });

  it('历史任职缺少工号时不能以当前工号代替，姓名不匹配单独标错', async () => {
    const { service, data, tx } = fixture();
    const file = await upload([work, ['002', '错名', '2026-12-02', '休息']]);
    data.employments[0].employeeNo = null;
    expect(data.employments[0].user.employeeNo).toBe('001');
    const preview = await service.preview(range, file, actor);
    expect(preview.canConfirm).toBe(false);
    expect(preview.rows[0].errors).toEqual([{ field: '工号', message: expect.stringContaining('当日任职工号') }]);
    expect(preview.rows[1].errors).toEqual([{ field: '姓名', message: expect.stringContaining('姓名') }]);
    await expect(service.confirm({ ...range, previewHash: preview.previewHash }, file, actor)).rejects.toThrow('错误行');
    expect(tx.payrollScheduleDay.createMany).not.toHaveBeenCalled();
  });

  it('拒绝他月、无效日期、时间倒置、超过一天、休息填时间和跨表相邻班次重叠', async () => {
    const { service } = fixture();
    const file = await upload([
      ['001', '甲员', '2026-11-30', '休息'], ['001', '甲员', '2026-12-32', '休息'],
      ['001', '甲员', '2026-12-02', '白班', '12:00', '09:00', '否'],
      ['001', '甲员', '2026-12-03', '夜班', '12:00', '18:00', '是'],
      ['001', '甲员', '2026-12-04', '休息', '12:00'],
      ['001', '甲员', '2026-12-05', '夜班', '20:00', '06:00', '是'],
    ], [['001', '甲员', '2026-12-06', '白班', '05:00', '12:00', '否']]);
    const result = await service.preview(range, file, actor);
    expect(result.summary.errors).toBe(7);
    expect(result.rows[5].errors[0].message).toContain('次日');
    expect(result.rows[6].errors[0].message).toContain('前日');
  });

  it('跨月保留完整起止时间，校验次日归属、封账以及两侧已存排班', async () => {
    const { service, days, closed, next } = fixture();
    const file = await upload([night]);
    const check = async () => (await service.preview(range, file, actor)).rows[0];
    expect(await check()).toMatchObject({ action: 'added', after: '夜班 22:00–次日 06:00' });
    next.rows[0].status = 'conflict';
    expect((await check()).errors[0].message).toContain('任职');
    next.rows[0].status = 'included';
    closed.push({ month: '2027-01' });
    expect((await check()).errors[0].message).toContain('封账');
    closed.pop();
    days.push({ employeeId: 'one', workDate: new Date('2027-01-01'), shift: '早班', startAt: new Date('2027-01-01T05:55:00+08:00'),
      endAt: new Date('2027-01-01T14:00:00+08:00') });
    expect((await check()).errors[0].message).toContain('重叠');
    days[0].startAt = new Date('2027-01-01T06:00:00+08:00');
    const { previewHash } = await service.preview(range, file, actor);
    await service.confirm({ ...range, previewHash }, file, actor);
    expect(days[1]).toMatchObject({ startAt: new Date('2026-12-31T14:00:00Z'), endAt: new Date('2026-12-31T22:00:00Z') });
    days.push({ employeeId: 'one', workDate: new Date('2026-11-30'), shift: '夜班', startAt: new Date('2026-11-30T22:00:00+08:00'),
      endAt: new Date('2026-12-01T09:05:00+08:00') });
    expect((await service.preview(range, await upload([work]), actor)).rows[0].errors[0].message).toContain('前日');
  });

  it('确认绑定文件、账号、任职快照和现有排班版本，发生变化须重新预览', async () => {
    const { service, tx, data, days } = fixture();
    const file = await upload([work]);
    const { previewHash } = await service.preview(range, file, actor);
    const input = { ...range, previewHash };
    await expect(service.confirm(input, await upload([rest]), actor)).rejects.toThrow('重新预览');
    await expect(service.confirm(input, file, { ...actor, id: 'other' })).rejects.toThrow('重新预览');
    data.employments[0].effectiveFrom = new Date('2026-02-01');
    await expect(service.confirm(input, file, actor)).rejects.toThrow('重新预览');
    data.employments[0].effectiveFrom = new Date('2026-01-01');
    days.push({ employeeId: 'one', version: 2, shift: '休息', isRest: true, workDate: new Date('2026-12-01') });
    await expect(service.confirm(input, file, actor)).rejects.toThrow('重新预览');
    expect(tx.payrollScheduleDay.createMany).not.toHaveBeenCalled();
    expect(tx.payrollScheduleChange.createMany).not.toHaveBeenCalled();
  });

  it('等待公司锁时若发生封账，锁内重新读取所有已封账版本并终止导入', async () => {
    const { service, tx, closed } = fixture();
    const file = await upload([work]);
    const { previewHash } = await service.preview(range, file, actor);
    tx.$queryRaw.mockImplementationOnce(async () => {}).mockImplementationOnce(async () => { closed.push({ month }); });
    await expect(service.confirm({ ...range, previewHash }, file, actor)).rejects.toThrow('已封账');
    expect(tx.payrollAttendanceSnapshot.findMany.mock.calls[1][0].where).toMatchObject({ domain: 'formal', subjectId, status: 'sealed' });
    expect(tx.payrollScheduleDay.createMany).not.toHaveBeenCalled();
    expect(tx.payrollEvent.create).not.toHaveBeenCalled();
    expect((await service.preview(range, file, actor)).canConfirm).toBe(false);
  });

  it('正式域禁用测试登录，确认时重新核对考勤经办授权', async () => {
    const { service, access, tx } = fixture();
    const file = await upload([work]);
    await expect(service.preview(range, file, { ...actor, loginMode: 'test' })).rejects.toThrow('正式账号');
    const { previewHash } = await service.preview(range, file, actor);
    access.assert.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ForbiddenException('已撤权'));
    await expect(service.confirm({ ...range, previewHash }, file, actor)).rejects.toThrow('已撤权');
    expect(access.assert).toHaveBeenLastCalledWith(tx, actor, subjectId, 'attendance_edit');
    expect(tx.payrollScheduleDay.createMany).not.toHaveBeenCalled();
  });
});
