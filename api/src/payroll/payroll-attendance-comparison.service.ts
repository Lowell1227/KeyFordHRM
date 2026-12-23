import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { RuntimeSettingsService } from '@/system-configuration/runtime-settings.service';
import { PayrollAccessService } from './payroll-access.service';
import { readArchivePayrollRoster } from './payroll-archive-roster';
import { payrollMonth } from './payroll-transaction';
import { compareAttendance } from './payroll-attendance-comparison';
import { PayrollAttendanceWindowService } from './payroll-attendance-window.service';
import { payrollAttendanceHash } from './payroll-attendance-integrity';

@Injectable()
export class PayrollAttendanceComparisonService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService,
    private readonly settings: RuntimeSettingsService, private readonly windows: PayrollAttendanceWindowService) {}

  async read(subjectId: string, month: string, actor: AuthUser) {
    payrollMonth(month);
    const scope = await this.access.getAccess(actor);
    const action = scope.subjects.find(row => row.id === subjectId)?.capabilities
      .find(cap => cap === 'attendance_edit' || cap === 'attendance_seal');
    if (!scope.enabled || !action) throw new ForbiddenException('没有该公司的考勤核对权限');
    return this.prisma.$transaction(async tx => {
      await this.access.assert(tx, actor, subjectId, action);
      const domain = await this.access.assertDomain(tx, this.access.maintenancePurpose());
      if (domain === 'formal' && actor.loginMode !== 'formal') throw new ForbiddenException('请使用正式身份核对考勤');
      const where = { subjectId, month, domain };
      const roster = await readArchivePayrollRoster(tx, subjectId, month, domain);
      const shifts = await tx.payrollScheduleDay.findMany({ where, select: {
        employeeId: true, workDate: true, shift: true, startAt: true, endAt: true, isRest: true,
      } });
      const snapshot = await tx.payrollAttendanceSnapshot.findFirst({
        where, orderBy: { version: 'desc' }, select: { version: true, status: true, payload: true, sourceHash: true },
      });
      const job = domain === 'formal' ? await tx.payrollAttendanceSyncJob.findFirst({
        where, orderBy: { observationVersion: 'desc' }, select: { id: true, status: true, snapshotVersion: true },
      }) : null;
      const sources = snapshot && job ? await tx.payrollAttendanceSyncSource.findMany({
        where, select: { sourceId: true, sourceVersion: true, record: true, workDate: true, employeeId: true },
      }) : [];
      const workflowRead = domain === 'formal' && this.settings.get<string>('DINGTALK_ATTENDANCE_WORKFLOW_READ_CONFIRMED') === 'true';
      const window = snapshot ? await this.windows.internalWindow(tx, subjectId, month, domain) : null;
      const cutoffAt = window?.seal.sealed && !window.seal.first ? undefined : window?.window.cutoffAt ?? undefined;
      const intact = snapshot && snapshot.sourceHash === payrollAttendanceHash(snapshot.payload);
      return { subjectId, month, ...compareAttendance({ month, roster, shifts, snapshot: intact ? snapshot : null,
        job, sources, workflowRead, cutoffAt, damaged: !!snapshot && !intact }) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
}
