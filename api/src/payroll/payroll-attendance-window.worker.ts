import { ForbiddenException, HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import type { AuthUser } from '@/common/types/auth.types';
import { DingtalkService } from '@/dingtalk/dingtalk.service';
import { PrismaService } from '@/prisma/prisma.service';
import { RuntimeSettingsService } from '@/system-configuration/runtime-settings.service';
import { PayrollAccessService } from './payroll-access.service';
import { AttendanceMakeup, AttendanceMissingPunch, attendanceNotificationAction } from './payroll-attendance-exceptions';
import { PayrollAttendanceSyncService } from './payroll-attendance-sync.service';
import {
  attendanceWindowPrefix, AttendanceWindowConfig, payrollBeijingMonth, previousPayrollMonth,
  readAttendanceWindowConfig, readAttendanceWindowSeal, resolvePayrollAttendanceWindow,
} from './payroll-attendance-window.service';
import type { PayrollDomain } from './payroll-contracts';
import { PayrollDataService } from './payroll-data.service';
import { payrollScopeEmploymentDays } from './payroll-employment-scope';
import { readFormalPayrollEmployments } from './payroll-archive-roster';
import { lockPayrollSubject, payrollHash, payrollMonth } from './payroll-transaction';

const type = 'payroll_attendance_makeup';
type Candidate = { employeeId: string; recipientProof: string; sources: Array<{ sourceId: string; workDate: string }> };
type SnapshotEvidence = { dingtalk?: { missingPunches?: AttendanceMissingPunch[]; makeups?: AttendanceMakeup[] } };
const actorSelect = { id: true, name: true, sysRole: true, deptId: true, isAssessorOnly: true, canViewAll: true, hrCapabilities: true } as const;
function cutoffRequest(subjectId: string, month: string, cutoffAt: string) {
  const h = payrollHash(['attendance-cutoff-refresh-v1', subjectId, month, cutoffAt]);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const responsible = (config: AttendanceWindowConfig, month: string) =>
  config.overrides?.[month] ? config.overrideActors?.[month] : config.defaultActorId;

@Injectable()
export class PayrollAttendanceWindowWorker {
  private readonly logger = new Logger(PayrollAttendanceWindowWorker.name);
  private running = false;
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PayrollAccessService,
    private readonly data: PayrollDataService,
    private readonly sync: PayrollAttendanceSyncService,
    private readonly dingtalk: DingtalkService,
    @Inject(RuntimeSettingsService) private readonly config: ConfigService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(now = new Date()) {
    if (this.running || !this.access.enabled()) return;
    this.running = true;
    try {
      const domain = await this.access.assertDomain(this.prisma, this.access.maintenancePurpose());
      const prefix = attendanceWindowPrefix(domain);
      const configs = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: prefix } }, select: { key: true, value: true } });
      const current = payrollBeijingMonth(now), previous = previousPayrollMonth(current);
      for (const config of configs) {
        const subjectId = config.key.slice(prefix.length);
        if (!isUUID(subjectId)) continue;
        for (const month of [previous, current]) {
          try { await this.runWindow(subjectId, month, domain, config.value as AttendanceWindowConfig, now); }
          catch (error) { if (!(error instanceof HttpException)) this.logger.warn('考勤窗口任务未完成，将按原状态继续检查'); }
        }
      }
    } finally { this.running = false; }
  }

  async reminderStatus(subjectId: string, month: string, actor: AuthUser) {
    const domain = await this.reminderDomain(subjectId, month, actor);
    const logs = await this.prisma.notificationLog.findMany({
      where: { type, AND: [{ extraData: { path: ['subjectId'], equals: subjectId } }, { extraData: { path: ['month'], equals: month } },
        { extraData: { path: ['domain'], equals: domain } }] },
      select: { id: true, userId: true, status: true, channel: true, sentAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' }, take: 200,
    });
    return logs.map(row => ({ id: row.id, employeeId: row.userId, status: row.status === 'pending' ? 'unknown' : row.status,
      channel: row.channel, acceptedAt: row.sentAt, createdAt: row.createdAt }));
  }

  async retryReminders(subjectId: string, month: string, actor: AuthUser) {
    const domain = await this.reminderDomain(subjectId, month, actor);
    const config = await readAttendanceWindowConfig(this.prisma, subjectId, domain);
    if (!config || !config.sources?.remindersEnabled) return this.reminderStatus(subjectId, month, actor);
    await this.sendReminders(subjectId, month, domain, config, actor, true);
    return this.reminderStatus(subjectId, month, actor);
  }

  private async reminderDomain(subjectId: string, month: string, actor: AuthUser) {
    payrollMonth(month);
    const domain = await this.access.assertDomain(this.prisma, this.access.maintenancePurpose());
    try { await this.access.assert(this.prisma, actor, subjectId, 'attendance_edit'); }
    catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      await this.access.assert(this.prisma, actor, subjectId, 'attendance_seal');
    }
    return domain;
  }

  private async runWindow(subjectId: string, month: string, domain: PayrollDomain, config: AttendanceWindowConfig, now: Date) {
    const window = resolvePayrollAttendanceWindow(subjectId, month, config, now);
    if (!window.cutoffAt || !['closed', 'reminders'].includes(window.phase)) return;
    if ((await readAttendanceWindowSeal(this.prisma, subjectId, month, domain)).sealed) return;
    const actorId = responsible(config, month);
    if (!actorId || !isUUID(actorId)) return;
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: actorSelect });
    if (!actor) return;
    await this.access.assert(this.prisma, actor, subjectId, 'attendance_seal');
    if (window.phase === 'reminders') {
      await this.sendReminders(subjectId, month, domain, config, actor);
      return;
    }
    const snapshot = await this.latest(subjectId, month, domain);
    if (!snapshot || snapshot.status !== 'draft') return;
    const payload = snapshot.payload as unknown as SnapshotEvidence & { issues?: unknown[]; sync?: { complete?: boolean } };
    if (payload.sync?.complete && !payload.issues?.length) {
      await this.data.seal(snapshot.id, snapshot.version, actor, { now, windowRevision: config.revision });
      return;
    }
    // Only resume an existing formal job that already has individually observed missing punches.
    // The verified-sync service repeats live person/company authorization before any external read.
    if (domain !== 'formal' || !payload.dingtalk?.missingPunches?.some(fact => Date.parse(fact.firstObservedAt) <= Date.parse(window.cutoffAt!))) return;
    const requestId = cutoffRequest(subjectId, month, window.cutoffAt);
    if (await this.prisma.payrollAttendanceSyncJob.findUnique({ where: { requestId }, select: { id: true } })) return;
    const job = await this.prisma.payrollAttendanceSyncJob.findFirst({ where: { subjectId, month, domain, status: 'blocked' },
      orderBy: { createdAt: 'desc' }, select: { id: true, createdById: true } });
    if (!job) return;
    const editor = await this.prisma.user.findUnique({ where: { id: job.createdById }, select: actorSelect });
    if (editor) await this.sync.retry(job.id, { requestId }, editor);
  }

  private latest(subjectId: string, month: string, domain: PayrollDomain) {
    return this.prisma.payrollAttendanceSnapshot.findFirst({ where: { subjectId, month, domain }, orderBy: { version: 'desc' },
      select: { id: true, version: true, status: true, payload: true } });
  }

  private async candidates(subjectId: string, month: string, domain: PayrollDomain) {
    const snapshot = await this.latest(subjectId, month, domain);
    if (!snapshot || snapshot.status !== 'draft') return [];
    const evidence = (snapshot.payload as unknown as SnapshotEvidence).dingtalk;
    if (!evidence?.missingPunches?.length) return [];
    const employments = await readFormalPayrollEmployments(this.prisma, subjectId, month);
    const eligible = new Set(payrollScopeEmploymentDays(employments, month).flatMap(row =>
      employments.find(entry => entry.id === row.employment.id)?.payrollAssignment.workDates.includes(row.workDate)
        ? [`${row.employeeId}:${row.workDate}`] : []));
    const submitted = new Set((evidence?.makeups ?? []).filter(row => row.status === 'pending').flatMap(row => row.missingSourceIds));
    const candidates = new Map<string, Candidate>();
    for (const row of evidence?.missingPunches ?? []) {
      if (!row.recipientProof || !eligible.has(`${row.employeeId}:${row.workDate}`) ||
        !row.sourceIds.some(sourceId => !submitted.has(sourceId))) continue;
      const key = `${row.employeeId}:${row.recipientProof}`;
      const current = candidates.get(key) ?? { employeeId: row.employeeId, sources: [], recipientProof: row.recipientProof };
      current.sources.push(...row.sourceIds.filter(sourceId => !submitted.has(sourceId)).map(sourceId => ({ sourceId, workDate: row.workDate })));
      candidates.set(key, current);
    }
    return [...candidates.values()];
  }

  private async sendReminders(subjectId: string, month: string, domain: PayrollDomain, config: AttendanceWindowConfig, actor: AuthUser, retryOnly = false) {
    const { phase, cutoffAt } = resolvePayrollAttendanceWindow(subjectId, month, config);
    if (phase !== 'reminders' || !cutoffAt || !config.sources?.makeupLink || !config.sources.remindersEnabled ||
      domain !== 'formal' || this.config.get<string>('DINGTALK_NOTIFICATION_ENABLED') !== 'true') return;
    if ((await readAttendanceWindowSeal(this.prisma, subjectId, month, domain)).sealed) return;
    for (const candidate of await this.candidates(subjectId, month, domain)) {
      const target = await this.recipient(candidate);
      if (!target) continue;
      const log = await this.claim(subjectId, month, domain, candidate, cutoffAt, actor, retryOnly);
      if (!log) continue;
      const result = await this.dingtalk.sendAttendanceMakeupNotification(target, log.title, log.content, config.sources.makeupLink, async () => {
        if (await this.recipient(candidate) !== target) return false;
        const eligible = (await this.candidates(subjectId, month, domain)).find(row =>
          row.employeeId === candidate.employeeId && row.recipientProof === candidate.recipientProof);
        if (!eligible || log.sourceIds.some(sourceId => !eligible.sources.some(row => row.sourceId === sourceId))) return false;
        const current = await readAttendanceWindowConfig(this.prisma, subjectId, domain);
        if (!current || current.revision !== config.revision || resolvePayrollAttendanceWindow(subjectId, month, current).phase !== 'reminders' ||
          this.config.get<string>('DINGTALK_NOTIFICATION_ENABLED') !== 'true') return false;
        if ((await readAttendanceWindowSeal(this.prisma, subjectId, month, domain)).sealed) return false;
        try {
          if (retryOnly) await this.reminderDomain(subjectId, month, actor);
          else {
            if (responsible(current, month) !== actor.id) return false;
            await this.access.assert(this.prisma, actor, subjectId, 'attendance_seal');
          }
        } catch { return false; }
        return resolvePayrollAttendanceWindow(subjectId, month, current).phase === 'reminders';
      });
      await this.prisma.notificationLog.updateMany({ where: { id: log.id, status: 'pending' }, data: {
        status: result.status, sentAt: result.status === 'accepted' ? new Date() : null,
        extraData: { subjectId, month, domain, cutoffAt, sourceIds: log.sourceIds, ...(result.taskId ? { externalId: result.taskId } : {}) },
      } });
    }
  }

  private async claim(subjectId: string, month: string, domain: PayrollDomain, candidate: Candidate, cutoffAt: string,
    actor: AuthUser, retryOnly: boolean) {
    return this.prisma.$transaction(async tx => {
      // A group is one delivery, but every source in it is reserved under the same subject lock.
      await lockPayrollSubject(tx, subjectId, domain);
      const history = await tx.notificationLog.findMany({
        where: { userId: candidate.employeeId, type, AND: [
          { extraData: { path: ['subjectId'], equals: subjectId } }, { extraData: { path: ['domain'], equals: domain } },
          { extraData: { path: ['month'], equals: month } }, { extraData: { path: ['cutoffAt'], equals: cutoffAt } },
        ] }, select: { status: true, extraData: true },
      });
      const states = new Map<string, Set<string>>();
      for (const entry of history) {
        for (const sourceId of (entry.extraData as { sourceIds?: string[] } | null)?.sourceIds ?? []) {
          const found = states.get(sourceId) ?? new Set<string>();
          found.add(entry.status);
          states.set(sourceId, found);
        }
      }
      const selected = candidate.sources.filter(source => {
        const seen = states.get(source.sourceId) ?? new Set<string>();
        if ([...seen].some(status => status !== 'failed' && status !== 'cancelled')) return false;
        return retryOnly === seen.has('failed');
      });
      const sourceIds = [...new Set(selected.map(source => source.sourceId))].sort();
      if (!sourceIds.length) return null;
      const dates = [...new Set(selected.map(source => source.workDate))].sort();
      const dedupeKey = `payroll-makeup:${payrollHash([domain, subjectId, month, candidate.employeeId, cutoffAt, sourceIds])}`;
      const title = '考勤缺卡提醒';
      const deadline = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).format(new Date(cutoffAt));
      const content = `考勤记录有 ${sourceIds.length} 条未处理缺卡，涉及 ${dates.join('、')}。请于北京时间 ${deadline} 前在钉钉选择缺卡记录并填写原因。每月可补 3 次，按缺卡记录计次，额度以钉钉为准。`;
      const existing = await tx.notificationLog.findUnique({ where: { dedupeKey }, select: { id: true, status: true } });
      if (existing) {
        if (existing.status !== 'cancelled' && attendanceNotificationAction('reminders', existing.status) !== 'send') return null;
        const saved = await tx.notificationLog.updateMany({ where: { id: existing.id, status: existing.status },
          data: { status: 'pending', senderId: actor.id, content } });
        return saved.count === 1 ? { id: existing.id, title, content, sourceIds } : null;
      }
      const log = await tx.notificationLog.create({ data: { dedupeKey, userId: candidate.employeeId, senderId: actor.id,
        type, title, content, channel: 'dingtalk', status: 'pending', extraData: { subjectId, month, domain, cutoffAt, sourceIds } }, select: { id: true } });
      return { id: log.id, title, content, sourceIds };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private async recipient(candidate: Candidate) {
    const corpId = this.config.get<string>('DINGTALK_CORP_ID');
    const user = await this.prisma.user.findFirst({ where: { id: candidate.employeeId, status: { in: ['active', 'probation'] },
      deletedAt: null, archivedAt: null }, select: { dingtalkId: true, dingtalkUnionId: true } });
    if (!user || !corpId) return null;
    const bindings = await this.prisma.externalIdentityBinding.findMany({ where: { userId: candidate.employeeId, provider: 'dingtalk' },
      select: { externalUserId: true, externalUnionId: true, status: true, endedAt: true } });
    const enabled = bindings.filter(row => row.status === 'enabled' && row.endedAt === null);
    if (bindings.length && enabled.length !== 1) return null;
    const local = enabled[0];
    if (local && (local.externalUserId && user.dingtalkId && local.externalUserId !== user.dingtalkId ||
      user.dingtalkUnionId && local.externalUnionId !== user.dingtalkUnionId)) return null;
    const userId = local?.externalUserId ?? user.dingtalkId, unionId = local?.externalUnionId ?? user.dingtalkUnionId;
    return userId && unionId && candidate.recipientProof === payrollHash([corpId, userId, unionId]) ? userId : null;
  }
}
