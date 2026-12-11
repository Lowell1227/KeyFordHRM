import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import type { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { PayrollAccessService } from './payroll-access.service';
import type { PayrollDomain } from './payroll-contracts';
import { assertPayrollVersion, lockPayrollAuthorization, lockPayrollSubject, payrollDate, payrollMonth } from './payroll-transaction';
import type { AttendanceCorrection, AttendanceCutoffEvidence } from './payroll-attendance-exceptions';

export type AttendanceWindowPhase = 'unconfigured' | 'before_reminders' | 'reminders' | 'closed';
type DefaultWindow = { day: number; time: string | null; reminderDays: number };
type MonthlyWindow = { date: string; time: string; reminderDays: number };
export type OvertimeSource = {
  compensationComponent: string; payValue: string; timeOffValue: string;
  finalHoursField: string; finalUnit: 'hour' | 'minute';
  finalStartsAtField?: string; finalEndsAtField?: string;
};
type AttendanceSources = {
  makeupLink: string | null; remindersEnabled: boolean; overtime: OvertimeSource | null;
};
export type AttendanceWindowConfig = {
  revision: number;
  default: DefaultWindow;
  overrides: Record<string, MonthlyWindow>;
  sources?: AttendanceSources;
  defaultActorId?: string;
  overrideActors?: Record<string, string>;
};
export type SaveAttendanceWindow = {
  subjectId: string; month: string; expectedRevision: number;
  default?: DefaultWindow; override?: MonthlyWindow | null; sources?: AttendanceSources;
};
const defaults: DefaultWindow = { day: 3, time: null, reminderDays: 3 };
const emptySources: AttendanceSources = { makeupLink: null, remindersEnabled: false, overtime: null };
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const fieldPattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/;
const prefix = (domain: PayrollDomain) => `payroll_attendance_window:${domain}:`;
const configKey = (domain: PayrollDomain, subjectId: string) => prefix(domain) + subjectId;
export const attendanceWindowPrefix = prefix;
const nextPayrollMonth = (month: string) => {
  const { end } = payrollMonth(month);
  return new Date(end.getTime() + 86400000).toISOString().slice(0, 7);
};
export function payrollBeijingMonth(now: Date) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 7);
}
export function previousPayrollMonth(month: string) {
  return new Date(payrollMonth(month).start.getTime() - 86400000).toISOString().slice(0, 7);
}
export function resolvePayrollAttendanceWindow(subjectId: string, month: string, config: AttendanceWindowConfig | null, now = new Date()) {
  const next = nextPayrollMonth(month);
  const fallback = config?.default ?? defaults, override = config?.overrides?.[month] ?? null;
  const date = override?.date ?? `${next}-${String(fallback.day).padStart(2, '0')}`;
  const time = override?.time ?? fallback.time;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  const validDate = Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date && date.startsWith(next + '-');
  const cutoff = validDate && time && timePattern.test(time) ? new Date(`${date}T${time}:00+08:00`) : null;
  const start = cutoff ? new Date(cutoff.getTime() - (override?.reminderDays ?? fallback.reminderDays) * 86400000) : null;
  const phase: AttendanceWindowPhase = !cutoff || !start ? 'unconfigured' : now >= cutoff ? 'closed' : now >= start ? 'reminders' : 'before_reminders';
  const sources = config?.sources ?? emptySources;
  return {
    subjectId, month, revision: config?.revision ?? 0, default: fallback, override,
    cutoffAt: cutoff?.toISOString() ?? null, reminderStartsAt: start?.toISOString() ?? null, phase,
    makeup: { monthlyLimit: 3 as const, linkAvailable: !!sources.makeupLink, quotaStatus: 'unverified' as const },
  };
}
type Reader = Prisma.TransactionClient | PrismaService;
export async function readAttendanceWindowConfig(tx: Pick<Reader, 'systemConfig'>, subjectId: string, domain: PayrollDomain) {
  const row = await tx.systemConfig.findUnique({ where: { key: configKey(domain, subjectId) }, select: { value: true } });
  return (row?.value as AttendanceWindowConfig | null | undefined) ?? null;
}

export async function readAttendanceWindowSeal(tx: Reader, subjectId: string, month: string, domain: PayrollDomain) {
  const sealed = await tx.payrollAttendanceSnapshot.findMany({ where: { subjectId, month, domain, status: 'sealed' },
    orderBy: { version: 'asc' }, select: { id: true, sealedHash: true, payload: true } });
  for (const row of sealed) {
    const evidence = (row.payload as unknown as { cutoff?: AttendanceCutoffEvidence } | null)?.cutoff;
    if (evidence && Number.isFinite(Date.parse(evidence.cutoffAt)) && Number.isSafeInteger(evidence.revision) &&
      Array.isArray(evidence.pendingMakeups)) return { sealed: true, first: { id: row.id, sealedHash: row.sealedHash, evidence } };
  }
  return { sealed: sealed.length > 0, first: null };
}

function requireShape(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new BadRequestException('考勤窗口设置格式不正确');
  }
}
function checkReminder(days: number) {
  if (!Number.isInteger(days) || days < 1 || days > 31) throw new BadRequestException('提醒开始须在截止前 1 至 31 天');
}
function verifiedMakeupLink(value: string | null) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 2048) throw new BadRequestException('请提供已核实的钉钉补卡表单链接');
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !/^([a-z0-9-]+\.)*dingtalk\.com$/i.test(url.hostname) || url.port ||
      url.username || url.password || [...url.searchParams.keys()].some(key => /token|secret|password|authCode/i.test(key))) throw new Error();
    return url.href;
  } catch { throw new BadRequestException('请提供已核实的钉钉补卡表单链接'); }
}
function validateSources(input: AttendanceSources) {
  requireShape(input, ['makeupLink', 'remindersEnabled', 'overtime']);
  const makeupLink = verifiedMakeupLink(input.makeupLink);
  if (typeof input.remindersEnabled !== 'boolean' || (input.remindersEnabled && !makeupLink)) {
    throw new BadRequestException('开启提醒前请配置补卡表单链接');
  }
  const overtime = input.overtime;
  if (overtime !== null) {
    requireShape(overtime, ['compensationComponent', 'payValue', 'timeOffValue', 'finalHoursField', 'finalUnit', 'finalStartsAtField', 'finalEndsAtField']);
    const options = [overtime.payValue, overtime.timeOffValue];
    const fields = [overtime.compensationComponent, overtime.finalHoursField, overtime.finalStartsAtField, overtime.finalEndsAtField];
    if (fields.slice(0, 2).some(field => !field) || fields.some(field => field !== undefined && !fieldPattern.test(field)) ||
      !!overtime.finalStartsAtField !== !!overtime.finalEndsAtField ||
      !['hour', 'minute'].includes(overtime.finalUnit) || new Set(options).size !== 2 ||
      options.some(value => typeof value !== 'string' || !value.trim() || value.length > 120) ||
      ['duration', 'duration_unit', 'begin_time', 'end_time'].includes(overtime.finalHoursField) ||
      (overtime.finalStartsAtField && new Set([overtime.finalHoursField, overtime.finalStartsAtField, overtime.finalEndsAtField]).size !== 3)) {
      throw new BadRequestException('请提供独立且已核实的终审补偿组件和最终核定字段');
    }
  }
  return { makeupLink, remindersEnabled: input.remindersEnabled, overtime };
}

@Injectable()
export class PayrollAttendanceWindowService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService) {}

  async internalWindow(tx: Reader, subjectId: string, month: string, domain: PayrollDomain, now = new Date()) {
    const config = await readAttendanceWindowConfig(tx, subjectId, domain);
    const view = resolvePayrollAttendanceWindow(subjectId, month, config, now);
    const seal = await readAttendanceWindowSeal(tx, subjectId, month, domain);
    const anchor = seal.first?.evidence;
    const window = anchor ? { ...view, cutoffAt: anchor.cutoffAt, reminderStartsAt: anchor.reminderStartsAt, phase: 'closed' as const } : view;
    return { config, seal, window, cutoffRevision: anchor?.revision ?? view.revision };
  }

  async read(subjectId: string, month: string, actor: AuthUser) {
    const domain = await this.access.assertDomain(this.prisma, this.access.maintenancePurpose());
    const access = await this.access.getAccess(actor);
    if (!access.subjects.some(row => row.id === subjectId && row.capabilities.some(value =>
      ['attendance_edit', 'attendance_seal', 'payroll_edit', 'payroll_view'].includes(value)))) {
      throw new ForbiddenException('没有该公司主体的考勤权限');
    }
    const { config, seal, window, cutoffRevision } = await this.internalWindow(this.prisma, subjectId, month, domain);
    const frozenPendingMakeups = (seal.first?.evidence.pendingMakeups ?? []).map(fact => ({
      employeeId: fact.employeeId, workDate: fact.workDate, processHash: fact.processHash, approvalReference: fact.approvalReference,
    }));
    const originalSnapshotId = seal.first?.id ?? null;
    const audit = originalSnapshotId && frozenPendingMakeups.length ? await this.prisma.payrollEvent.findMany({
      where: { subjectId, action: 'attendance_late_makeup', metadata: { path: ['originalSnapshotId'], equals: originalSnapshotId } },
      select: { metadata: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }) : [];
    const recordedCorrections = audit.flatMap(event => {
      const fact = event.metadata as Partial<AttendanceCorrection> | null;
      if (!fact?.key || !fact.finishedAt || !fact.status || fact.originalSnapshotId !== originalSnapshotId ||
        !['approved', 'rejected', 'cancelled'].includes(fact.status)) return [];
      const pending = frozenPendingMakeups.find(row => row.employeeId === fact.employeeId && row.workDate === fact.workDate && row.processHash === fact.processHash);
      return pending ? [{ ...pending, key: fact.key, originalSnapshotId, finishedAt: fact.finishedAt, status: fact.status }] : [];
    });
    const historicalUnknown = seal.sealed && originalSnapshotId === null;
    return { ...window, ...(historicalUnknown ? { cutoffAt: null, reminderStartsAt: null, phase: 'unconfigured' as const } : {}),
      cutoffRevision: historicalUnknown ? null : cutoffRevision, sealed: seal.sealed, sources: config?.sources ?? emptySources,
      originSnapshotId: originalSnapshotId, frozenPendingMakeups, recordedCorrections };
  }

  async save(input: SaveAttendanceWindow, actor: AuthUser) {
    requireShape(input, ['subjectId', 'month', 'expectedRevision', 'default', 'override', 'sources']);
    if (!isUUID(input.subjectId) || ![input.default, input.override, input.sources].some(value => value !== undefined)) {
      throw new BadRequestException('请选择发薪公司及需要调整的设置');
    }
    const { subjectId, month } = input;
    const next = nextPayrollMonth(month);
    if (input.default !== undefined) {
      requireShape(input.default, ['day', 'time', 'reminderDays']);
      const { day, time, reminderDays } = input.default;
      if (!Number.isInteger(day) || day < 1 || day > 31 || (time !== null && (typeof time !== 'string' || !timePattern.test(time)))) {
        throw new BadRequestException('请填写正确的默认截止日期和北京时间');
      }
      checkReminder(reminderDays);
    }
    if (input.override != null) {
      requireShape(input.override, ['date', 'time', 'reminderDays']);
      const { date, time, reminderDays } = input.override;
      payrollDate(date);
      if (!date.startsWith(next + '-') || typeof time !== 'string' || !timePattern.test(time)) {
        throw new BadRequestException('单月考勤截止须为次月的有效日期及北京时间');
      }
      checkReminder(reminderDays);
    }
    const sources = input.sources === undefined ? undefined : validateSources(input.sources);
    await this.prisma.$transaction(async tx => {
      const domain = await this.access.assertDomain(tx, this.access.maintenancePurpose());
      await this.access.assert(tx, actor, subjectId, 'attendance_seal');
      await lockPayrollSubject(tx, subjectId, domain);
      await lockPayrollAuthorization(tx, subjectId);
      await this.access.assert(tx, actor, subjectId, 'attendance_seal');
      const previous = await readAttendanceWindowConfig(tx, subjectId, domain);
      assertPayrollVersion(previous?.revision ?? 0, input.expectedRevision);
      if (input.override !== undefined && await tx.payrollAttendanceSnapshot.findFirst({ where: { subjectId, month, domain, status: 'sealed' }, select: { id: true } })) {
        throw new ConflictException('本月已有封账版本，截止时点已冻结');
      }
      const config: AttendanceWindowConfig = {
        revision: (previous?.revision ?? 0) + 1, default: input.default ?? previous?.default ?? defaults,
        overrides: { ...previous?.overrides }, overrideActors: { ...previous?.overrideActors },
      };
      const defaultActorId = input.default ? actor.id : previous?.defaultActorId;
      if (defaultActorId) config.defaultActorId = defaultActorId;
      if (input.override) {
        config.overrides[month] = input.override;
        config.overrideActors![month] = actor.id;
      } else if (input.override === null) {
        delete config.overrides[month];
        delete config.overrideActors![month];
      }
      if (Object.keys(config.overrides).length > 120) throw new BadRequestException('单月窗口设置最多保留 120 条');
      config.sources = sources ?? previous?.sources ?? emptySources;
      const key = configKey(domain, subjectId), value = config as unknown as Prisma.InputJsonValue;
      await tx.systemConfig.upsert({ where: { key }, create: { key, value, updatedBy: actor.id }, update: { value, updatedBy: actor.id, updatedAt: new Date() } });
      await tx.payrollEvent.create({ data: { subjectId, actorId: actor.id, action: 'attendance_window_saved',
        metadata: { month, revision: config.revision, default: config.default, override: config.overrides[month] ?? null, sourcesChanged: !!sources } } });
    });
    return this.read(subjectId, month, actor);
  }
}
