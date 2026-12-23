import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { PayrollAccessService } from './payroll-access.service';
import { readArchivePayrollRosterSource } from './payroll-archive-roster';
import type { PayrollDomain } from './payroll-contracts';
import { lockFormalPayrollScope } from './payroll-employment-scope';
import { buildScheduleTemplate, parseScheduleFile, ScheduleFile } from './payroll-schedule.excel';
import { previewSchedule, ScheduleChange, SchedulePreview, scheduleSnapshot, scheduleText } from './payroll-schedule-preview';
import { lockPayrollAuthorization, lockPayrollSubject, payrollDate, payrollMonth } from './payroll-transaction';

type Range = { subjectId: string; month: string };
type Scope = Range & { domain: PayrollDomain };
const eventAction = 'attendance_schedule_import';
const changeSelect = { sheet: true, row: true, reason: true, createdAt: true, actor: { select: { name: true } } };
const dayMs = 86400000;

@Injectable()
export class PayrollScheduleService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService) {}

  private async scope(input: Range, actor: AuthUser, edit = false) {
    const { subjectId, month } = input;
    payrollMonth(month);
    const domain = await this.access.assertDomain(this.prisma, this.access.maintenancePurpose());
    if (domain === 'formal' && actor.loginMode !== 'formal') throw new ForbiddenException('请使用正式账号办理排班');
    const canEdit = edit || (await this.access.getAccess(actor)).subjects.some(subject =>
      subject.id === subjectId && subject.capabilities.includes('attendance_edit'));
    await this.access.assert(this.prisma, actor, subjectId, canEdit ? 'attendance_edit' : 'attendance_seal');
    return { scope: { subjectId, month, domain }, canEdit };
  }

  async list(input: Range & { page?: number; pageSize?: number; keyword?: string }, actor: AuthUser) {
    const { scope, canEdit } = await this.scope(input, actor);
    const { page = 1, pageSize = 20 } = input, keyword = input.keyword?.trim();
    const where: Prisma.PayrollScheduleDayWhereInput = { ...scope, ...(keyword && { OR: [
      { name: { contains: keyword, mode: 'insensitive' } }, { employeeNo: { contains: keyword, mode: 'insensitive' } },
    ] }) };
    const [sealed, total, days] = await this.prisma.$transaction([
      this.prisma.payrollAttendanceSnapshot.findFirst({ where: { ...scope, status: 'sealed' }, select: { id: true } }),
      this.prisma.payrollScheduleDay.count({ where }),
      this.prisma.payrollScheduleDay.findMany({ where, orderBy: [{ workDate: 'asc' }, { employeeNo: 'asc' }, { id: 'asc' }],
        take: pageSize, skip: (page - 1) * pageSize,
        include: { changes: { select: changeSelect, orderBy: { version: 'desc' }, take: 1 } } }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { sealed: !!sealed, canEdit: canEdit && !sealed, total, items: days.map(day => {
      const { id, employeeId, employeeNo, name, workDate, version, changes: [change] } = day;
      return { id, employeeId, employeeNo, name, workDate: workDate.toISOString().slice(0, 10), version, ...scheduleSnapshot(day),
        operator: change.actor.name, updatedAt: change.createdAt, sheet: change.sheet, row: change.row, reason: change.reason };
    }) };
  }

  async history(input: Range & { id: string }, actor: AuthUser) {
    const { scope } = await this.scope(input, actor);
    const day = await this.prisma.payrollScheduleDay.findFirst({ where: { ...scope, id: input.id },
      select: { changes: { select: { ...changeSelect, version: true, before: true, after: true }, orderBy: { version: 'desc' } } } });
    if (!day) throw new NotFoundException('未找到该公司本月的排班记录');
    return day.changes.map(({ version, actor, createdAt, sheet, row, reason, before, after }) => ({
      version, operator: actor.name, createdAt, sheet, row, reason,
      before: before ? scheduleText(before as ReturnType<typeof scheduleSnapshot>) : null,
      after: scheduleText(after as ReturnType<typeof scheduleSnapshot>),
    }));
  }

  async template(input: Range, actor: AuthUser) {
    await this.scope(input, actor, true);
    return buildScheduleTemplate(input.month);
  }

  async preview(input: Range, upload: Express.Multer.File, actor: AuthUser): Promise<SchedulePreview> {
    const { scope } = await this.scope(input, actor, true);
    const file = await parseScheduleFile(upload);
    const { preview } = await this.inspect(this.prisma, scope, file, actor.id);
    return preview;
  }

  private async inspect(tx: Prisma.TransactionClient, scope: Scope, file: ScheduleFile, actorId: string) {
    const { subjectId, domain, month } = scope;
    const { start, end } = payrollMonth(month);
    const next = new Date(+end + dayMs);
    const nextMonth = next.toISOString().slice(0, 7), lastDay = end.toISOString().slice(0, 10);
    const touchesEnd = file.rows.some(row => row.workDate === lastDay);
    const archives = [await readArchivePayrollRosterSource(tx, subjectId, month, domain)];
    if (touchesEnd && file.rows.some(row => row.workDate === lastDay && row.cross === '是')) {
      archives.push(await readArchivePayrollRosterSource(tx, subjectId, nextMonth, domain));
    }
    const ids = archives[0].rows.filter(row => row.status === 'included').map(row => row.employeeId);
    const existing = ids.length ? await tx.payrollScheduleDay.findMany({ where: {
      subjectId, domain, employeeId: { in: ids }, workDate: { gte: new Date(+start - dayMs), lte: next },
    } }) : [];
    const closed = await tx.payrollAttendanceSnapshot.findMany({ where: { subjectId, domain, status: 'sealed',
      month: { in: touchesEnd ? [month, nextMonth] : [month] } }, select: { month: true }, distinct: ['month'] });
    return previewSchedule({ ...scope, actorId, file, archives, existing,
      sealed: closed.some(item => item.month === month), nextSealed: closed.some(item => item.month === nextMonth) });
  }

  async confirm(input: Range & { previewHash: string }, upload: Express.Multer.File, actor: AuthUser) {
    const { scope } = await this.scope(input, actor, true);
    const { domain, subjectId } = scope, { previewHash } = input;
    const file = await parseScheduleFile(upload);
    // ReadCommitted refreshes the seal and grant reads after waiting for a concurrent
    // seal or import on the same subject lock. Parsing stays outside this transaction.
    return this.prisma.$transaction(async tx => {
      if (domain === 'formal') await lockFormalPayrollScope(tx);
      await lockPayrollSubject(tx, subjectId, domain);
      await lockPayrollAuthorization(tx, subjectId);
      if (await this.access.assertDomain(tx, this.access.maintenancePurpose()) !== domain) throw new ConflictException('排班环境已变化，请重新预览');
      await this.access.assert(tx, actor, subjectId, 'attendance_edit');
      const { preview, changes } = await this.inspect(tx, scope, file, actor.id);
      if (preview.sealed) throw new ConflictException('本月考勤已封账，请走考勤更正流程');
      if (!preview.summary.errors && !changes.length && await tx.payrollEvent.findFirst({
        where: { subjectId, actorId: actor.id, action: eventAction, AND: [
          { metadata: { path: ['previewHash'], equals: previewHash } }, { metadata: { path: ['sourceHash'], equals: file.sourceHash } },
          { metadata: { path: ['domain'], equals: domain } }, { metadata: { path: ['month'], equals: scope.month } },
        ] },
        select: { id: true },
      })) return preview.summary;
      if (preview.previewHash !== previewHash) throw new ConflictException('文件、任职或原排班已变化，请重新预览后再导入');
      if (!preview.canConfirm) throw new BadRequestException('没有可导入的变更，请核对错误行或原有排班');
      await this.persist(tx, scope, changes, actor.id, file.sourceHash);
      await tx.payrollEvent.create({ data: { subjectId, actorId: actor.id, action: eventAction,
        metadata: { domain, month: scope.month, previewHash, sourceHash: file.sourceHash, summary: preview.summary } } });
      return preview.summary;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30000 });
  }

  private async persist(tx: Prisma.TransactionClient, scope: Scope, changes: ScheduleChange[], actorId: string, sourceHash: string) {
    const days = changes.map(({ prior, employeeId, row, plan }) => ({
      id: prior?.id ?? randomUUID(), ...scope, employeeId, employeeNo: row.employeeNo, name: row.name,
      workDate: payrollDate(row.workDate), ...plan, version: (prior?.version ?? 0) + 1,
    }));
    const added = days.filter(day => day.version === 1), modified = days.filter(day => day.version > 1);
    if (added.length) await tx.payrollScheduleDay.createMany({ data: added });
    if (modified.length) {
      // One bounded bulk update instead of a round trip for every changed shift.
      const count = await tx.$executeRaw`
        UPDATE "payroll_schedule_days" AS day SET "employee_no" = p."employeeNo", "name" = p."name",
          "shift" = p."shift", "start_at" = p."startAt", "end_at" = p."endAt", "is_rest" = p."isRest", "version" = p."version"
        FROM jsonb_to_recordset(${JSON.stringify(modified)}::jsonb) AS p("id" uuid, "employeeNo" text, "name" text,
          "shift" text, "startAt" timestamptz, "endAt" timestamptz, "isRest" boolean, "version" integer)
        WHERE day."id" = p."id" AND day."version" = p."version" - 1
          AND day."domain" = ${scope.domain} AND day."subject_id" = ${scope.subjectId}::uuid AND day."month" = ${scope.month}`;
      if (count !== modified.length) throw new ConflictException('排班已被更新，请重新预览');
    }
    await tx.payrollScheduleChange.createMany({ data: changes.map(({ row, prior, plan }, index) => ({
      dayId: days[index].id, version: days[index].version, actorId, sourceHash, sheet: row.sheet, row: row.row,
      reason: row.reason, before: prior ? scheduleSnapshot(prior) : Prisma.DbNull, after: scheduleSnapshot(plan),
    })) });
  }
}
