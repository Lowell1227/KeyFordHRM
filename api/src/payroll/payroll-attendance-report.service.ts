import { BadRequestException, ConflictException, ForbiddenException, Injectable, StreamableFile } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { RosterSensitiveExportService } from '@/users/roster-sensitive-export.service';
import { PayrollAccessService } from './payroll-access.service';
import { readArchivePayrollRoster } from './payroll-archive-roster';
import { matchesPayrollAttendanceRoster, payrollAttendanceHash } from './payroll-attendance-integrity';
import { attendanceReport, AttendanceReport } from './payroll-attendance-report';
import { attendanceWorkbook } from './payroll-attendance-report.excel';
import { lockPayrollAuthorization, lockPayrollSubject, payrollHash, payrollMonth } from './payroll-transaction';

type ExportInput = { expectedVersion: number; hash: string; filePassword: string };

@Injectable()
export class PayrollAttendanceReportService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService,
    private readonly crypto: RosterSensitiveExportService) {}

  private async permission(actor: AuthUser, subjectId: string, month: string) {
    payrollMonth(month);
    const scope = await this.access.getAccess(actor);
    const action = scope.subjects.find(row => row.id === subjectId)?.capabilities
      .find(cap => cap === 'attendance_edit' || cap === 'attendance_seal');
    if (!scope.enabled || !action) throw new ForbiddenException('没有该公司的考勤核对权限');
    return action;
  }

  async read(subjectId: string, month: string, actor: AuthUser, version?: number) {
    const action = await this.permission(actor, subjectId, month);
    return this.prisma.$transaction(tx => this.collect(tx, subjectId, month, actor, action, version),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async collect(tx: Prisma.TransactionClient, subjectId: string, month: string, actor: AuthUser,
    action: 'attendance_edit' | 'attendance_seal', version?: number, input?: ExportInput): Promise<AttendanceReport> {
    if (version !== undefined && (!Number.isInteger(version) || version < 0 || version > 2147483647)) {
      throw new BadRequestException('请选择有效的考勤版本');
    }
    await this.access.assert(tx, actor, subjectId, action);
    const domain = await this.access.assertDomain(tx, this.access.maintenancePurpose());
    if (domain === 'formal' && actor.loginMode !== 'formal') throw new ForbiddenException('请使用正式身份读取考勤月报');
    if (input) {
      await this.access.assert(tx, actor, subjectId, 'payroll_export');
      await lockPayrollSubject(tx, subjectId, domain);
      await lockPayrollAuthorization(tx, subjectId);
      await this.access.assert(tx, actor, subjectId, action);
      await this.access.assert(tx, actor, subjectId, 'payroll_export');
      const active = await tx.user.findUnique({ where: { id: actor.id }, select: {
        authVersion: true, accountAccessState: true, accountType: true, status: true, deletedAt: true, archivedAt: true, isAssessorOnly: true,
      } });
      if (!active || active.authVersion !== actor.authVersion || active.deletedAt || active.archivedAt || active.isAssessorOnly
        || !['active', 'probation'].includes(active.status) || (active.accountType !== 'service' && active.accountAccessState !== 'enabled')) {
        throw new ForbiddenException('账号状态已变化，请重新登录后导出');
      }
    }
    const where = { subjectId, month, domain };
    const subject = await tx.contractSubject.findUniqueOrThrow({ where: { id: subjectId }, select: { name: true } });
    const snapshot = await tx.payrollAttendanceSnapshot.findFirst({
      where: version ? { ...where, version } : where, orderBy: { version: 'desc' },
      select: { version: true, status: true, payload: true, sourceHash: true, sealedHash: true, review: true },
    });
    if (version !== undefined && (snapshot?.version ?? 0) !== version) {
      throw new ConflictException(version ? '缺少第 ' + version + ' 版考勤快照，无法还原，请重新选择版本' : '考勤已同步，请刷新后选择版本');
    }
    const payload = snapshot?.payload as unknown as Parameters<typeof attendanceReport>[2];
    const sealed = snapshot?.status === 'sealed';
    if (snapshot && (payload?.month !== month || !Array.isArray(payload.days) || snapshot.sourceHash !== payrollAttendanceHash(payload)
      || payload.days.some(day => !day?.employeeId || !day.workDate?.startsWith(month + '-') || !Array.isArray(day.records) || !Array.isArray(day.issues))
      || (sealed && (snapshot.sealedHash !== payrollHash({ sourceHash: snapshot.sourceHash, review: snapshot.review })
        || !payload.sync?.complete || !Array.isArray(payload.sync.coverage) || !matchesPayrollAttendanceRoster(payload.days, payload))))) {
      throw new ConflictException('第 ' + snapshot.version + ' 版考勤快照不完整或校验失败，无法还原，请核实原始依据');
    }
    const roster = await readArchivePayrollRoster(tx, subjectId, month, domain);
    const shifts = await tx.payrollScheduleDay.findMany({ where, select: {
      employeeId: true, workDate: true, shift: true, startAt: true, endAt: true, isRest: true,
    } });
    const result = { subjectId, subjectName: subject.name, month, version: snapshot?.version ?? 0, sealed,
      ...attendanceReport(roster, shifts, payload ?? null, sealed) };
    const hash = payrollHash({ domain, sourceHash: snapshot?.sourceHash, sealedHash: snapshot?.sealedHash, ...result });
    if (input && result.exportBlockedReason) throw new ConflictException(result.exportBlockedReason);
    if (input && (!snapshot || !result.rows.some(person => person.days.some(day => day.received)))) {
      throw new ConflictException('尚无本月名单对应的考勤记录，请同步考勤后导出');
    }
    if (input && (input.expectedVersion !== result.version || input.hash !== hash)) {
      throw new ConflictException('名单、排班或考勤已变化，请刷新月报后导出');
    }
    return { ...result, hash };
  }

  async download(subjectId: string, month: string, input: ExportInput, actor: AuthUser) {
    if (actor.loginMode !== 'formal') throw new ForbiddenException('请使用正式身份导出考勤月报');
    if (typeof input?.filePassword !== 'string' || input.filePassword.length < 4 || input.filePassword.length > 64
      || !input.filePassword.trim()) throw new BadRequestException('请设置 4 至 64 位的独立文件密码');
    const action = await this.permission(actor, subjectId, month);
    const collect = (tx: Prisma.TransactionClient) => this.collect(tx, subjectId, month, actor, action, input.expectedVersion, input);
    const options = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
    const report = await this.prisma.$transaction(collect, options);
    const plain = await attendanceWorkbook(report, this.access.maintenancePurpose() === 'validation');
    let encrypted: Buffer;
    try { encrypted = await this.crypto.encryptWorkbook(plain, input.filePassword); }
    finally { plain.fill(0); }
    try {
      const checksum = createHash('sha256').update(encrypted).digest('hex');
      await this.prisma.$transaction(async tx => {
        await collect(tx);
        await tx.payrollEvent.create({ data: { subjectId, actorId: actor.id, action: 'attendance_report_export',
          version: report.version || null, metadata: { month, hash: report.hash, checksum, employees: report.rows.length } } });
      }, options);
    } catch (error) { encrypted.fill(0); throw error; }
    return new StreamableFile(encrypted, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="attendance-' + month + '-v' + report.version + '.xlsx"' });
  }
}
