import { ConflictException, ForbiddenException, StreamableFile } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as ExcelJS from 'exceljs';
import * as officeCrypto from 'officecrypto-tool';
import { RosterSensitiveExportService } from '@/users/roster-sensitive-export.service';
import type { AuthUser } from '@/common/types/auth.types';
import { readArchivePayrollRoster } from './payroll-archive-roster';
import { payrollAttendanceHash } from './payroll-attendance-integrity';
import { payrollHash } from './payroll-transaction';
import { attendanceReport } from './payroll-attendance-report';
import { PayrollAttendanceReportService } from './payroll-attendance-report.service';
import { PayrollAttendanceReportController } from './payroll-attendance-report.controller';
import type { PayrollAttendanceType } from './payroll-attendance-normalizer';

jest.mock('./payroll-archive-roster', () => ({ readArchivePayrollRoster: jest.fn() }));

const month = '2037-01', employeeId = 'worker', workDate = month + '-02';
const cell = { employeeId, workDate };
const person = { employeeId, name: '虚构员工', employeeNo: 'A1', workDates: [workDate], status: 'included' as const,
  reason: '', assignmentSource: 'company' as const };
const shift = { employeeId, workDate: new Date(workDate), shift: '夜班', isRest: false,
  startAt: new Date(workDate + 'T13:00Z'), endAt: new Date(workDate + 'T21:00Z') };
function item(type: PayrollAttendanceType, value: string) {
  return { ...cell, type, sourceId: type, sourceVersion: 1, unit: 'hour' as const, effectiveHours: value, hours: value,
    state: 'effective' as const, resolution: 'usable' as const, kind: 'regular' as const,
    startsAt: workDate + 'T21:00:00+08:00', endsAt: workDate + 'T22:00:00+08:00' };
}
function facts(): NonNullable<Parameters<typeof attendanceReport>[2]> {
  return { month, version: 'fixture', issues: [], sync: { complete: true, coverage: [{ ...cell, complete: true }] },
    days: [{ ...cell, units: '0.5', required: true, issues: [], records: [item('normal', '0.1'), item('normal', '0.2'),
      item('business_trip', '1'), item('paid_leave', '0.25'), item('overtime', '2'), item('outing', '0.4'),
      { ...item('normal', '1'), resolution: 'duplicate' }, { ...item('normal', '1'), state: 'revoked' },
      { ...item('makeup', '1'), resolution: 'unresolved', effectiveHours: null },
      { ...item('business_trip', '1'), unit: 'day' }, item('missing_punch', '0'),
    ] }], dingtalk: { complete: true, missingPunches: [{ ...cell, sourceIds: ['missing_punch'], proofHash: '',
      firstObservedAt: '', observedAt: '' }] } };
}

const actor = { id: 'editor', loginMode: 'formal', authVersion: 8 } as AuthUser;
function fixture() {
  const payload = facts();
  const snapshot = { version: 2, status: 'draft', payload, sourceHash: payrollAttendanceHash(payload), review: [], sealedHash: null as string | null };
  const original = { ...snapshot, version: 1, status: 'sealed', payload: facts() };
  original.payload.days[0].units = '1';
  original.sourceHash = payrollAttendanceHash(original.payload);
  original.sealedHash = payrollHash({ sourceHash: original.sourceHash, review: original.review });
  const shifts = [{ ...shift }];
  const event = jest.fn(), encryptWorkbook = jest.fn(async (_plain: Buffer, _password: string): Promise<Buffer> => Buffer.from('fake encrypted'));
  const tx = { contractSubject: { findUniqueOrThrow: async () => ({ name: '虚构企业' }) },
    payrollAttendanceSnapshot: { findFirst: jest.fn(async ({ where }: { where: { version?: number } }): Promise<typeof snapshot | null> =>
      where.version === 1 ? original : !where.version || where.version === 2 ? snapshot : null) },
    payrollScheduleDay: { findMany: async () => shifts },
    user: { findUnique: async () => ({ status: 'active', authVersion: 8, accountAccessState: 'enabled' }) },
    payrollEvent: { create: event }, $queryRaw: jest.fn() };
  const grants = ['attendance_seal', 'payroll_export'];
  const access = { getAccess: async () => ({ enabled: true, subjects: [{ id: 'one', capabilities: grants }] }),
    assert: jest.fn(async (_tx, _actor, subject, action) => {
      if (subject !== 'one' || !grants.includes(action)) throw new ForbiddenException();
    }), maintenancePurpose: () => 'validation', assertDomain: jest.fn(async () => 'validation') };
  const prisma = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) };
  jest.mocked(readArchivePayrollRoster).mockResolvedValue([person]);
  const service = new PayrollAttendanceReportService(prisma as never, access as never, { encryptWorkbook } as never);
  const controller = new PayrollAttendanceReportController(service);
  const query = { subjectId: 'one', month };
  const read = (version?: string) => controller.read({ ...query, version }, actor);
  const download = async (auth = actor, selected?: string) => {
    const { hash, version } = await read(selected);
    return controller.download(query, { hash, expectedVersion: version, filePassword: randomUUID() }, auth);
  };
  return { read, download, service, access, grants, tx, shifts, snapshot, original, event, encryptWorkbook };
}

describe('考勤月报', () => {
  it('已有第 2 版时读取、两次导出复核和工作表均使用所选第 1 版，原封账快照不变', async () => {
    const { read, download, original, event, tx, encryptWorkbook } = fixture();
    const before = structuredClone(original);
    expect((await read()).rows[0].units).toBe('0.5');
    const selected = await read('1');
    expect(selected).toMatchObject({ version: 1, sealed: true, exportBlockedReason: null,
      comparison: { addedDays: 0, removedDays: 0, pendingDays: 1 }, rows: [{ units: '1' }] });
    const book = new ExcelJS.Workbook();
    encryptWorkbook.mockImplementation(async bytes => {
      await book.xlsx.load(Uint8Array.from(bytes).buffer);
      return Buffer.from('encrypted');
    });
    const file = await download(actor, '1');
    expect(file.getHeaders().disposition).toContain(month + '-v1.xlsx');
    for (const sheet of book.worksheets) {
      expect(sheet.getCell('D1').value).toBe('第 1 版');
      expect(sheet.getCell('E1').value).toBe('已封账');
      expect(sheet.getCell('G1').value).toBe('1 人日待核');
      expect(sheet.getCell('A2').value).toContain('无法还原原封账表');
      expect(sheet.getCell('A3').value).toContain('当前资料差异');
    }
    expect(book.worksheets[0].getCell('D5').value).toBe(1);
    expect(book.worksheets[1].getCell('F5').value).toBe(1);
    const queries = tx.payrollAttendanceSnapshot.findFirst.mock.calls.slice(1);
    expect(queries).toHaveLength(4);
    for (const [query] of queries) expect(query.where).toEqual({ subjectId: 'one', month, domain: 'validation', version: 1 });
    expect(original).toEqual(before);
    expect(event.mock.calls[0][0].data.version).toBe(1);
  });

  it('指定旧版缺失、校验失败或覆盖快照缺失时不回退到最新版，也不导出', async () => {
    const { read, download, original, encryptWorkbook, event } = fixture();
    await expect(read('0')).rejects.toThrow('考勤已同步');
    await expect(read('3')).rejects.toThrow('无法还原');
    original.sealedHash = null;
    await expect(read('1')).rejects.toThrow('无法还原');
    delete original.payload.sync!.coverage;
    original.sourceHash = payrollAttendanceHash(original.payload);
    original.sealedHash = payrollHash({ sourceHash: original.sourceHash, review: original.review });
    await expect(download(actor, '1')).rejects.toThrow('无法还原');
    expect(encryptWorkbook).not.toHaveBeenCalled();
    expect(event).not.toHaveBeenCalled();
  });

  it('补录日期和移出人员分开计数，封账时的可见人日不被增补，禁止导出缺失原始范围的报表', async () => {
    const { read, download, event, encryptWorkbook } = fixture();
    const added = { ...person, employeeId: 'other', name: '新增人员' };
    jest.mocked(readArchivePayrollRoster).mockResolvedValue([{ ...person, workDates: [workDate, month + '-03'] }, added]);
    const report = await read('1');
    expect(report.comparison).toMatchObject({ addedDays: 2, removedDays: 0 });
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0].days).toHaveLength(1);
    await expect(download(actor, '1')).rejects.toThrow('已暂停导出');
    jest.mocked(readArchivePayrollRoster).mockResolvedValue([added]);
    const changed = await read('1');
    expect(changed.comparison).toMatchObject({ addedDays: 1, removedDays: 1 });
    expect(changed.rows).toEqual([]);
    expect(JSON.stringify(changed)).not.toContain(person.name);
    await expect(download(actor, '1')).rejects.toThrow('已暂停导出');
    expect(event).not.toHaveBeenCalled();
    expect(encryptWorkbook).not.toHaveBeenCalled();
  });

  it('旧版导出加密期间快照丢失，终止交付并清除内容', async () => {
    const { download, tx, event, encryptWorkbook } = fixture();
    const encrypted = Buffer.from('encrypted');
    encryptWorkbook.mockImplementation(async () => {
      tx.payrollAttendanceSnapshot.findFirst.mockResolvedValue(null);
      return encrypted;
    });
    await expect(download(actor, '1')).rejects.toThrow('无法还原');
    expect(encrypted.every(byte => byte === 0)).toBe(true);
    expect(event).not.toHaveBeenCalled();
  });

  it('只累加有效小时，跨夜排班、应勤单位和缺卡分别列示，不折算天数或重复计入', () => {
    const { rows } = attendanceReport([person], [shift], facts());
    expect(rows[0]).toMatchObject({ scheduled: 1, pending: 1, units: '0.5', normal: '0.3', leave: '0.25', overtime: '2',
      outing: '0.4', trip: '1', missing: 1, makeup: null, absence: null });
    expect(rows[0].days[0].shift).toEqual('夜班 21:00–次日05:00');
    expect(rows[0].days[0].reasons).toEqual(expect.arrayContaining(['时长待核', '请核对假别和调休', '加班补偿方式待核']));
  });

  it('无排班或无考勤不填零，归属冲突和任职区间外的记录排除且提示', () => {
    const outside = month + '-01';
    const { warnings, rows } = attendanceReport([{ ...person, workDates: [outside] },
      { ...person, employeeId: 'another', status: 'conflict' }], [shift], facts());
    expect(warnings).toHaveLength(2);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ normal: null, units: null, missing: null, scheduled: null, pending: 1,
      days: [{ workDate: outside, reasons: ['未排班', '未收到日考勤'] }] });
    expect(attendanceReport([person], [shift], null).rows[0]).toMatchObject({ units: null, normal: null, scheduled: 1 });
  });

  it('明确休息日和零单位保留原值', () => {
    const payload = facts();
    payload.dingtalk = { complete: true, missingPunches: [] };
    payload.days[0] = { ...cell, units: '0', required: false, records: [], issues: [] };
    const { rows } = attendanceReport([person], [{ ...shift, isRest: true }], payload);
    expect(rows[0]).toMatchObject({ units: '0', scheduled: 0, normal: null, pending: 0 });
  });

  it('跨公司和仅有导出权限都不可读取，损坏的考勤不出表', async () => {
    const { service, read, snapshot, grants, tx } = fixture();
    await expect(service.read('two', month, actor)).rejects.toThrow(ForbiddenException);
    grants.shift();
    await expect(read()).rejects.toThrow(ForbiddenException);
    expect(tx.payrollAttendanceSnapshot.findFirst).not.toHaveBeenCalled();
    grants.push('attendance_edit');
    snapshot.sourceHash = 'damaged';
    await expect(read()).rejects.toThrow(ConflictException);
  });

  it('考勤封账权限不能代替导出授权或正式登录', async () => {
    const { grants, download, event, encryptWorkbook } = fixture();
    await expect(download({ ...actor, loginMode: 'test' } as AuthUser)).rejects.toThrow(ForbiddenException);
    grants.pop();
    await expect(download()).rejects.toThrow(ForbiddenException);
    expect(encryptWorkbook).not.toHaveBeenCalled();
    expect(event).not.toHaveBeenCalled();
  });

  it('正式域拒绝测试登录读取月报，未取得快照时仅能查排班待核项', async () => {
    const { access, service, read, download, tx, encryptWorkbook } = fixture();
    access.assertDomain.mockResolvedValue('formal');
    await expect(service.read('one', month, { ...actor, loginMode: 'test' })).rejects.toThrow(ForbiddenException);
    expect(tx.payrollAttendanceSnapshot.findFirst).not.toHaveBeenCalled();
    tx.payrollAttendanceSnapshot.findFirst.mockResolvedValue(null);
    const report = await read();
    expect(report.version).toBe(0);
    expect(report.rows[0]).toMatchObject({ pending: 1, normal: null, units: null, missing: null, scheduled: 1 });
    await expect(download()).rejects.toThrow('同步考勤后导出');
    expect(encryptWorkbook).not.toHaveBeenCalled();
  });

  it('导出两张工作表，空数值保留标记，仅记录审计摘要', async () => {
    const { download, event, encryptWorkbook } = fixture();
    const book = new ExcelJS.Workbook();
    encryptWorkbook.mockImplementation(async plain => {
      await book.xlsx.load(Uint8Array.from(plain).buffer);
      return Buffer.from('encrypted');
    });
    await expect(download()).resolves.toBeInstanceOf(StreamableFile);
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(['员工月报', '逐日明细']);
    expect(book.worksheets[0].getCell('E5').value).toBe(0.3);
    expect(book.worksheets[0].getCell('L5').value).toBe('—');
    expect(book.worksheets[1].getCell('D5').value).toContain('次日');
    expect(encryptWorkbook.mock.calls[0][0].every(byte => byte === 0)).toBe(true);
    expect(event.mock.calls[0][0].data.action).toBe('attendance_report_export');
    expect(JSON.stringify(event.mock.calls)).not.toContain(person.name);
    expect(JSON.stringify(event.mock.calls)).not.toContain(encryptWorkbook.mock.calls[0][1]);
  });

  it('加密月报用原文件密码打开后保留汇总与逐日明细', async () => {
    const { download, encryptWorkbook } = fixture();
    const exporter = new RosterSensitiveExportService({} as never, {} as never);
    encryptWorkbook.mockImplementation((plain, password) => exporter.encryptWorkbook(plain, password));
    const stream = (await download()).getStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const password = encryptWorkbook.mock.calls[0][1];
    expect(officeCrypto.isEncrypted(bytes)).toBe(true);
    const restored = new ExcelJS.Workbook();
    await restored.xlsx.load(await officeCrypto.decrypt(bytes, { password }) as unknown as Parameters<typeof restored.xlsx.load>[0]);
    expect(restored.worksheets.map(sheet => sheet.name)).toEqual(['员工月报', '逐日明细']);
    expect(restored.worksheets[0].getCell('E5').value).toBe(0.3);
    expect(restored.worksheets[1].getCell('D5').value).toContain('次日');
  }, 15000);

  it.each(['revoke', 'shift'])('文件生成期间出现 %s 时拒绝交付', async change => {
    const { download, event, encryptWorkbook, shifts, grants } = fixture();
    encryptWorkbook.mockImplementation(async () => {
      if (change === 'revoke') grants.pop();
      else shifts[0].shift = '换班';
      return Buffer.from('encrypted');
    });
    await expect(download()).rejects.toThrow(change === 'revoke' ? ForbiddenException : ConflictException);
    expect(event).not.toHaveBeenCalled();
  });
});
