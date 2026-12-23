import { Inject } from '@nestjs/common';
import { RuntimeSettingsService } from '@/system-configuration/runtime-settings.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PayrollAttendanceSyncJob, Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/common/types/auth.types';
import { DingtalkIdentity, DingtalkService } from '@/dingtalk/dingtalk.service';
import { DingtalkAttendanceBinding, DingtalkAttendanceRead, DingtalkAttendanceService } from '@/dingtalk/dingtalk-attendance.service';
import { withDingtalkDeadline } from '@/dingtalk/dingtalk-request-deadline';
import { PayrollAccessService } from './payroll-access.service';
import { PayrollDataService } from './payroll-data.service';
import { AttendanceSyncIssue, AttendanceSyncJob, AttendanceSyncStatus, PayrollAttendanceSyncStartDto, PayrollAttendanceSyncRetryDto } from './dto/payroll-attendance-sync.dto';
import { convertDingtalkAttendance, payrollAbsenceCandidate, payrollDingtalkAttendancePendingLabel, PayrollDingtalkAttendanceConversion, PayrollDingtalkAttendanceOptions, PayrollDingtalkAttendanceSourceState } from './payroll-dingtalk-attendance';
import { payrollScopeEmploymentDays, readReviewedPayrollScopePolicies } from './payroll-employment-scope';
import { readFormalPayrollEmployments } from './payroll-archive-roster';
import { effectivePayrollParameters } from './payroll-parameter-timeline';
import { normalizePayrollWorkCalendar } from './payroll-work-calendar';
import { normalizePayrollPolicy } from './payroll-policy';
import { lockPayrollSubject, payrollDate, payrollHash, payrollMonth } from './payroll-transaction';
import { AttendanceMissingPunch } from './payroll-attendance-exceptions';
import { OvertimeSource, PayrollAttendanceWindowService } from './payroll-attendance-window.service';

type Reader = Prisma.TransactionClient | PrismaService;
type Cell = { employeeId: string; workDate: string; required: boolean; units: string; policyId: string; covered?: boolean };
type Binding = DingtalkAttendanceBinding & { unionId: string };
type Context = { hash: string; cells: Cell[]; bindings: Binding[]; operator: Binding; corpId: string; identity: DingtalkIdentity;
  mappings: Map<string, PayrollDingtalkAttendanceOptions['approvalMappings']>; workflowRead: boolean;
  cutoffAt: string | null; overtimeSource: OvertimeSource | null;
  missingRules: Map<string, PayrollDingtalkAttendanceOptions['approvedMissingPunchRule']> };
type Claim = { job: PayrollAttendanceSyncJob; actor: AuthUser; context: Context; cells: Cell[]; token: string;
  previous: PayrollDingtalkAttendanceSourceState[]; previousHash: string; snapshotHash: string;
  confirmedAbsences: PayrollDingtalkAttendanceOptions['confirmedAbsences'];
  priorMissingPunches: AttendanceMissingPunch[]; afterSeal: boolean };
const active = ['queued', 'processing'];
const retriable = ['failed', 'blocked', 'cancelled'];
const leaseMs = 120_000;
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
function hash(value: unknown): string {
  const sorted = (value: any): any => value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.map(sorted)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
  return payrollHash(sorted(value));
}
const messages: Record<string, string> = {
  ACCESS_BLOCKED: '经办人状态、角色或本主体考勤权限已失效，请重新核对授权',
  CONTEXT_CHANGED: '已审核规则、日历、发薪范围或身份绑定已变化，请重试建立新任务',
  CALENDAR_REQUIRED: '缺少适用的已审核完整月工作日日历，请补齐规则后重试',
  MAPPINGS_REQUIRED: '请在工资规则中明确假勤类别映射并完成审核后重试',
  SCOPE_REQUIRED: '当月没有明确审核的实际发薪人员及有效任职范围，请先核对',
  IDENTITY_REQUIRED: '经办人或发薪员工的有效钉钉身份绑定缺失或冲突，请先核对',
  IDENTITY_UNVERIFIED: '钉钉身份未核验通过，请核对企业、用户绑定、应用权限及IP白名单',
  CONFIGURATION_REQUIRED: '正式钉钉同步配置或已审规则尚不完整，请先核对',
  PRIOR_SNAPSHOT_CHANGED: '当前考勤快照已被其他操作更新，请重新同步，未覆盖已有记录',
  SOURCE_VERSION_NOT_NEWER: '已有更新的考勤来源版本，请重试建立新任务，未覆盖更新记录',
  SOURCE_STATE_CHANGED: '考勤来源索引已变化，请重新同步，未覆盖更新记录',
  SOURCE_STATE_INVALID: '已存考勤来源结构或核验证据异常，请核对后重试，未覆盖已有记录',
  UPSTREAM_SCOPE_MISMATCH: '钉钉返回范围与本次任务不一致，已暂停同步，未覆盖已有记录',
  APPROVAL_TYPE_UNMAPPED: '有假勤类别未配置计薪映射，请补充规则并审核后重试',
  UPSTREAM_REJECTED: '钉钉拒绝取数，请核对应用权限及IP白名单后重试',
  WORKFLOW_PERMISSION_UNCONFIRMED: '假勤审批读取权限尚未确认，请核对应用授权',
  APPROVAL_NOT_FINAL: '假勤审批尚未完成，请核对审批终态后重试',
  APPROVAL_REVOKED: '发现撤销的假勤审批，请核对更正后重试',
  SCHEDULE_PLAN_CONFLICT: '应打卡时间不一致，请核对当天排班。',
  FLEX_PLAN_REVIEW: '弹性班的计划时间不一致，请核对应出勤时段。',
  FLEX_LEAVE_ADJUSTED: '钉钉标记请假后弹性顺延，请核对下班时间和请假时段。',
  FLEX_LEAVE_COVERED: '已批假期覆盖原班次和弹性计划，请核对当天请假时长。',
  MAKEUP_LINK_UNPROVEN: '有同一时刻的已批补卡单，但打卡记录缺少审批编号。请核对补卡原单。',
  REST_OVERTIME_REVIEW: '同日有休息和打卡计划，时刻相差数秒。请核对工作日历、加班时段和补偿方式。',
  DAY_CONVERSION_REQUIRED: '假勤日单位尚无明确换算依据，请先核对',
  DEADLINE_EXCEEDED: '钉钉取数超时，已保留完成部分，可重试继续',
  SYNC_FAILED: '本次同步未完成，已保留完成部分，可重试继续',
};
const globalFailures = new Set(['UPSTREAM_REJECTED', 'TOKEN_UNAVAILABLE', 'TRANSPORT_OR_RESPONSE_FAILED', 'DEADLINE_EXCEEDED',
  'WORKFLOW_PERMISSION_UNCONFIRMED', 'APPROVAL_PERSON_MISMATCH', 'RESPONSE_SCOPE_MISMATCH', 'QUERY_SCOPE_INVALID',
  'HRM_EXPECTATION_INVALID', 'HRM_EXPECTATION_MISSING', 'PREVIOUS_SOURCE_STATE_INVALID', 'SOURCE_VERSION_NOT_NEWER']);
const fetchIssues = new Set(['DAY_COVERAGE_MISSING', 'DAY_COVERAGE_INCOMPLETE', 'QUERY_COVERAGE_INCOMPLETE', 'READ_FAILED',
  'PAGINATION_INVALID', 'PAGINATION_LIMIT', 'PAGINATION_STALLED', 'PAGINATION_DUPLICATE', 'RESPONSE_INVALID']);
const sameDay = (a: { employeeId?: string; workDate?: string }, b: Cell) => a.employeeId === b.employeeId && a.workDate === b.workDate;
const planCodes = new Set(['SCHEDULE_PLAN_CONFLICT', 'FLEX_PLAN_REVIEW', 'FLEX_LEAVE_ADJUSTED',
  'FLEX_LEAVE_COVERED', 'MAKEUP_LINK_UNPROVEN', 'REST_OVERTIME_REVIEW']);
function safePlan(raw: AttendanceSyncIssue['plan']): AttendanceSyncIssue['plan'] {
  if (!raw || (raw.checkType !== 'OnDuty' && raw.checkType !== 'OffDuty')) return;
  const result: NonNullable<AttendanceSyncIssue['plan']> = { checkType: raw.checkType };
  for (const key of ['schedule', 'punch', 'daily', 'original'] as const) {
    const value = raw[key];
    if (typeof value === 'string' && /^(?:次日 )?(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?$/.test(value)) result[key] = value;
  }
  return result;
}
function issue(code: string, mappingKey?: unknown, cell?: Pick<Cell, 'employeeId' | 'workDate'>, raw?: AttendanceSyncIssue['plan']): AttendanceSyncIssue {
  const safeCode = /^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? code : 'SYNC_FAILED';
  const plan = cell && planCodes.has(safeCode) ? safePlan(raw) : undefined;
  return { code: safeCode, message: messages[safeCode] ?? payrollDingtalkAttendancePendingLabel(safeCode),
    ...(plan ? { plan } : {}),
    ...(cell ? { employeeId: cell.employeeId, workDate: cell.workDate, kind: fetchIssues.has(safeCode) ? 'fetch' as const : 'review' as const } : {}),
    ...(typeof mappingKey === 'string' && mappingKey.length <= 200 && /^\d{1,3}:[^:\r\n]{1,190}:[^:\r\n]{0,190}$/.test(mappingKey) ? { mappingKey } : {}) };
}
// Keep the complete failure list in the job and snapshot. A time conflict alone also
// produces coverage and pairing errors, which must not direct HR to fetch the day again.
function displayIssues(issues: AttendanceSyncIssue[]) {
  const key = (entry: AttendanceSyncIssue) => `${entry.employeeId}:${entry.workDate}`;
  const diagnoses = new Set(issues.filter(entry => entry.employeeId && entry.workDate && planCodes.has(entry.code)).map(key));
  const summaries = ['QUERY_COVERAGE_INCOMPLETE', 'DAY_COVERAGE_INCOMPLETE', 'SHIFT_PAIR_UNPROVEN', 'MISSING_RECORD'];
  return issues.filter(entry => !diagnoses.has(key(entry)) || !summaries.includes(entry.code));
}
class Blocked extends Error {
  constructor(readonly code: string) { super(code); }
}
class Fenced extends Error {}

@Injectable()
export class PayrollAttendanceSyncService {
  private readonly logger = new Logger(PayrollAttendanceSyncService.name);
  private running = false;
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService, private readonly data: PayrollDataService,
    private readonly gateway: DingtalkAttendanceService, private readonly dingtalk: DingtalkService, @Inject(RuntimeSettingsService) private readonly config: ConfigService,
    @Optional() private readonly windows?: PayrollAttendanceWindowService) {}
  async start(input: PayrollAttendanceSyncStartDto, actor: AuthUser): Promise<AttendanceSyncJob> {
    this.keys(input, ['subjectId', 'month', 'requestId']); this.uuid(input.subjectId); this.uuid(input.requestId); payrollMonth(input.month);
    return this.transaction(async tx => {
      await this.lock(tx, input.subjectId, input.month);
      const current = await this.authorize(tx, actor.id, input.subjectId);
      return this.enqueue(tx, input.subjectId, input.month, input.requestId, current);
    });
  }
  async list(subjectId: string, month: string, actor: AuthUser): Promise<AttendanceSyncJob[]> {
    this.uuid(subjectId); payrollMonth(month);
    await this.authorize(this.prisma, actor.id, subjectId);
    const rows = await this.prisma.payrollAttendanceSyncJob.findMany({ where: { subjectId, month, domain: 'formal' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100 });
    return rows.map(row => this.view(row));
  }
  async cancel(id: string, actor: AuthUser): Promise<AttendanceSyncJob> {
    const header = await this.header(id);
    return this.transaction(async tx => {
      await this.lock(tx, header.subjectId, header.month); await this.authorize(tx, actor.id, header.subjectId);
      const row = await tx.payrollAttendanceSyncJob.findUniqueOrThrow({ where: { id } });
      if (row.status === 'cancelled') return this.view(row);
      if (!active.includes(row.status)) throw new ConflictException('当前任务已结束，不能取消');
      return this.view(await tx.payrollAttendanceSyncJob.update({ where: { id }, data: {
        status: 'cancelled', leaseToken: null, leaseUntil: null, finishedAt: new Date(),
      } }));
    });
  }
  async retry(id: string, input: PayrollAttendanceSyncRetryDto, actor: AuthUser): Promise<AttendanceSyncJob> {
    this.keys(input, ['requestId']); this.uuid(input.requestId); const header = await this.header(id);
    return this.transaction(async tx => {
      await this.lock(tx, header.subjectId, header.month);
      const current = await this.authorize(tx, actor.id, header.subjectId);
      const old = await tx.payrollAttendanceSyncJob.findUniqueOrThrow({ where: { id } });
      return this.enqueue(tx, header.subjectId, header.month, input.requestId, current, old);
    });
  }

  @Cron(CronExpression.EVERY_10_SECONDS)
  async dispatch(): Promise<void> {
    if (this.running || this.config.get<string>('HRM_PREVIEW') === 'true'
      || this.config.get<string>('DINGTALK_ATTENDANCE_SYNC_ENABLED') !== 'true' || !this.access.enabled()) return;
    this.running = true;
    try {
      const deadline = Date.now() + 60_000;
      let chunks = 0;
      const rows = await this.prisma.payrollAttendanceSyncJob.findMany({ where: { domain: 'formal', OR: [
        { status: 'queued' }, { status: 'processing', leaseUntil: { lt: new Date() } },
      ] }, orderBy: { createdAt: 'asc' }, take: 10, select: { id: true } });
      for (const row of rows) {
        // Finish each leased transaction; the budget only prevents claiming another chunk.
        while (chunks < 8 && Date.now() < deadline) {
          const claim = await this.claim(row.id);
          if (!claim) break;
          chunks++;
          const heartbeat = setInterval(() => { void this.prisma.payrollAttendanceSyncJob.updateMany({ where: {
            id: claim.job.id, status: 'processing', leaseToken: claim.token, leaseUntil: { gt: new Date() },
          }, data: { leaseUntil: new Date(Date.now() + leaseMs) } }).catch(() => undefined); }, 30_000);
          heartbeat.unref();
          try { await this.execute(claim); }
          catch (error) { if (!(error instanceof Fenced)) await this.fail(claim, error); break; }
          finally { clearInterval(heartbeat); }
        }
        if (chunks === 8 || Date.now() >= deadline) break;
      }
    } catch {
      // Provider/database errors may contain private identities or tokens; never log the exception.
      this.logger.warn('考勤同步调度中断，已保存任务将按租约恢复');
    } finally { this.running = false; }
  }

  private async enqueue(tx: Prisma.TransactionClient, subjectId: string, month: string, requestId: string, actor: AuthUser, old?: PayrollAttendanceSyncJob) {
    const requestHash = hash({ operation: old ? 'retry' : 'start', subjectId, month, actorId: actor.id, retryOfId: old?.id ?? null });
    const replay = await tx.payrollAttendanceSyncJob.findUnique({ where: { requestId } });
    if (replay) {
      if (replay.requestHash !== requestHash) throw new ConflictException('该请求标识已用于其他同步内容或经办人');
      return this.view(replay);
    }
    if (old && !retriable.includes(old.status)) throw new ConflictException('仅已阻断、失败或取消的任务可以重试');
    if (await tx.payrollAttendanceSyncJob.findFirst({ where: { subjectId, month, domain: 'formal', status: { in: active } } })) throw new ConflictException('该主体当月已有同步任务，请查看进度或先取消');
    let context: Context | undefined, problems: AttendanceSyncIssue[] = [];
    try { context = await this.context(tx, subjectId, month, actor); }
    catch (error) { problems = [this.errorIssue(error)]; }
    const snapshot = await this.snapshot(tx, subjectId, month);
    const resume = old && context && old.contextHash === context.hash && old.snapshotVersion === (snapshot?.version ?? 0)
      && hash(this.cellScope(old)) === hash(context.cells);
    const cells = resume ? this.progressCells(old!) : context?.cells ?? [];
    const cursor = this.nextCursor(cells, 0);
    if (resume) problems = this.savedIssues(old!).filter(entry => entry.employeeId && entry.workDate);
    const row = await tx.payrollAttendanceSyncJob.create({ data: { subjectId, month, domain: 'formal', requestId, requestHash,
      createdById: actor.id, retryOfId: old?.id ?? null, status: context ? 'queued' : 'blocked',
      contextHash: context?.hash ?? null, cells: json(cells), totalCells: cells.length,
      cursor, pendingCells: cells.filter(cell => cell.covered === false).length,
      snapshotVersion: snapshot?.version ?? 0, issues: json(problems), finishedAt: context ? null : new Date() } });
    return this.view(row);
  }
  private async claim(id: string): Promise<Claim | null> {
    return this.transaction(async tx => {
      const header = await tx.payrollAttendanceSyncJob.findUnique({ where: { id } });
      if (!header) return null;
      await this.lock(tx, header.subjectId, header.month);
      const job = await tx.payrollAttendanceSyncJob.findUniqueOrThrow({ where: { id } });
      if (!active.includes(job.status) || job.status === 'processing' && job.leaseUntil && +job.leaseUntil > Date.now()) return null;
      try {
        const actor = await this.authorize(tx, job.createdById, job.subjectId);
        const context = await this.context(tx, job.subjectId, job.month, actor);
        if (context.hash !== job.contextHash || hash(context.cells) !== hash(this.cellScope(job))) throw new Blocked('CONTEXT_CHANGED');
        const snapshot = await this.snapshot(tx, job.subjectId, job.month);
        if ((snapshot?.version ?? 0) !== job.snapshotVersion) throw new Blocked('PRIOR_SNAPSHOT_CHANGED');
        const first = context.cells[job.cursor];
        if (!first) throw new Blocked('CONTEXT_CHANGED');
        const cells = [first];
        const progress = this.progressCells(job);
        for (const next of context.cells.slice(job.cursor + 1, job.cursor + 4)) {
          const last = cells[cells.length - 1];
          if (progress[job.cursor + cells.length].covered === true || next.employeeId !== first.employeeId || next.policyId !== first.policyId || +payrollDate(next.workDate) - +payrollDate(last.workDate) !== 86400000) break;
          cells.push(next);
        }
        const previous = await this.sources(tx, job, cells);
        if (previous.some(row => row.sourceVersion > job.observationVersion)) throw new Blocked('SOURCE_VERSION_NOT_NEWER');
        const token = randomUUID();
        await tx.payrollAttendanceSyncJob.update({ where: { id }, data: { status: 'processing', leaseToken: token,
          leaseUntil: new Date(Date.now() + leaseMs), attempts: { increment: 1 }, finishedAt: null } });
        const payload = snapshot?.payload as { confirmedAbsences?: PayrollDingtalkAttendanceOptions['confirmedAbsences'];
          dingtalk?: { missingPunches?: AttendanceMissingPunch[] } } | undefined;
        const afterSeal = snapshot?.status === 'sealed' || !!(this.windows && await tx.payrollAttendanceSnapshot.findFirst({
          where: { subjectId: job.subjectId, month: job.month, domain: 'formal', status: 'sealed' }, select: { id: true },
        }));
        return { job, actor, context, cells, token, previous, previousHash: hash(previous), snapshotHash: this.snapshotHash(snapshot),
          confirmedAbsences: Array.isArray(payload?.confirmedAbsences) ? payload.confirmedAbsences : [],
          priorMissingPunches: payload?.dingtalk?.missingPunches ?? [], afterSeal };
      } catch (error) {
        await tx.payrollAttendanceSyncJob.update({ where: { id }, data: { status: 'blocked', issues: json([...this.savedIssues(job), this.errorIssue(error)]),
          leaseToken: null, leaseUntil: null, finishedAt: new Date() } });
        return null;
      }
    });
  }
  private async execute(claim: Claim) {
    await this.verifyIdentities(claim);
    const first = claim.cells[0], last = claim.cells[claim.cells.length - 1];
    const binding = claim.context.bindings.find(row => row.employeeId === first.employeeId)!;
    const publicBinding = ({ employeeId, dingtalkUserId, corpId }: Binding): DingtalkAttendanceBinding => ({ employeeId, dingtalkUserId, corpId });
    const read = await this.gateway.readRange({ month: claim.job.month, from: first.workDate, to: last.workDate,
      organization: { corpId: claim.context.corpId, verified: true }, operator: publicBinding(claim.context.operator),
      bindings: [publicBinding(binding)], workflowInstanceRead: claim.context.workflowRead,
      ...(claim.context.overtimeSource ? { overtimeSource: claim.context.overtimeSource } : {}) }, claim.context.identity);
    if (read.month !== claim.job.month || read.scope.from !== first.workDate || read.scope.to !== last.workDate
      || read.scope.employeeIds.length !== 1 || read.scope.employeeIds[0] !== first.employeeId) throw new Blocked('UPSTREAM_SCOPE_MISMATCH');
    const seen = new Set<string>();
    for (const day of read.days) {
      if (!claim.cells.some(cell => sameDay(day, cell)) || seen.has(day.workDate)) throw new Blocked('UPSTREAM_SCOPE_MISMATCH');
      seen.add(day.workDate);
    }
    for (const pending of read.pending) {
      if (pending.employeeId && pending.employeeId !== first.employeeId || pending.workDate && !claim.cells.some(cell => cell.workDate === pending.workDate)) throw new Blocked('UPSTREAM_SCOPE_MISMATCH');
      if (globalFailures.has(pending.code)) throw new Blocked(pending.code);
    }
    const explainedPartial = read.pending.length > 0 || read.days.some(day => !day.complete) || read.days.length < claim.cells.length;
    const convert = (cells: Cell[]) => {
      const days = read.days.filter(day => cells.some(cell => sameDay(day, cell)));
      const pending = read.pending.filter(entry => !entry.workDate || cells.some(cell => cell.workDate === entry.workDate));
      return convertDingtalkAttendance({ ...read, days, pending,
        scope: { employeeIds: [first.employeeId], from: cells[0].workDate, to: cells[cells.length - 1].workDate },
        complete: (read.complete || explainedPartial) && days.length === cells.length && days.every(day => day.complete) && !pending.length,
      }, { expected: cells.map(({ employeeId, workDate, required, units }) => ({ employeeId, workDate, required, units })),
        observationVersion: claim.job.observationVersion, previous: claim.previous.filter(row => cells.some(cell => sameDay(row.record, cell))),
        confirmedAbsences: claim.confirmedAbsences, approvalMappings: claim.context.mappings.get(first.policyId)!,
        requireOvertimeProof: true, cutoffAt: claim.context.cutoffAt, afterSeal: claim.afterSeal,
        approvedMissingPunchRule: claim.context.missingRules.get(first.policyId), priorMissingPunches: claim.priorMissingPunches });
    };
    // Preserve source coverage separately from calculation readiness when publishing contiguous days.
    const groups: Array<{ cells: Cell[]; complete: boolean; coverageComplete: boolean }> = [];
    for (const cell of claim.cells) {
      const converted = convert([cell]);
      const global = converted.pending.find(entry => globalFailures.has(entry.code));
      if (global) throw new Blocked(global.code);
      const group = groups[groups.length - 1];
      const { complete, coverageComplete } = converted;
      if (group?.complete === complete && group.coverageComplete === coverageComplete) group.cells.push(cell);
      else groups.push({ cells: [cell], complete, coverageComplete });
    }
    let job = claim.job, snapshotHash = claim.snapshotHash;
    for (const [index, group] of groups.entries()) {
      const converted = convert(group.cells);
      const global = converted.pending.find(entry => globalFailures.has(entry.code));
      if (global) throw new Blocked(global.code);
      const previous = claim.previous.filter(row => group.cells.some(cell => sameDay(row.record, cell)));
      const result = await this.publish({ ...claim, job, cells: group.cells, previous, previousHash: hash(previous), snapshotHash },
        converted, read, index === groups.length - 1);
      job = result.job; snapshotHash = this.snapshotHash(result.snapshot);
    }
  }
  private async publish(claim: Claim, converted: PayrollDingtalkAttendanceConversion, read: DingtalkAttendanceRead, lastGroup: boolean) {
    const absenceCandidates = read.days.flatMap(day => {
      const expected = claim.cells.find(cell => cell.employeeId === day.employeeId && cell.workDate === day.workDate);
      if (!expected || read.pending.some(issue => (!issue.employeeId || issue.employeeId === day.employeeId) && (!issue.workDate || issue.workDate === day.workDate))) return [];
      const candidate = payrollAbsenceCandidate(day, { employeeId: expected.employeeId, workDate: expected.workDate,
        required: expected.required, units: expected.units }); return candidate ? [candidate] : [];
    });
    // Only skip the converter's duplicate summary. Direct workflow failures on other cards remain.
    const pending = converted.pending.filter(entry => entry.code !== 'APPROVAL_LINK_UNPROVEN' || entry.endpoint ||
      !read.pending.some(raw => raw.code === 'MAKEUP_LINK_UNPROVEN' &&
        raw.employeeId === entry.employeeId && raw.workDate === entry.workDate));
    const issues = [...new Map(pending.flatMap(entry => claim.cells.filter(cell =>
      (!entry.employeeId || entry.employeeId === cell.employeeId) && (!entry.workDate || entry.workDate === cell.workDate)).map(cell => {
      const value = issue(entry.code, entry.mappingKey, cell, entry.plan);
      return [hash(value), value] as const;
    }))).values()];
    let publishedJob!: PayrollAttendanceSyncJob;
    const snapshot = await this.data.syncVerified({ subjectId: claim.job.subjectId, month: claim.job.month,
      sourceKey: `dt-job:${hash({ jobId: claim.job.id, cursor: claim.job.cursor, observationVersion: claim.job.observationVersion, source: converted.sourceKey })}`,
      input: converted.input, scope: converted.scope, complete: converted.complete }, claim.actor, async tx => {
      // Lock the fencing row as well as the subject/month. Serializable callbacks reject stale row versions.
      await tx.$queryRaw`SELECT id FROM payroll_attendance_sync_jobs WHERE id = ${claim.job.id}::uuid FOR UPDATE`;
      await this.lock(tx, claim.job.subjectId, claim.job.month);
      const current = await tx.payrollAttendanceSyncJob.findUniqueOrThrow({ where: { id: claim.job.id } });
      if (current.status !== 'processing' || current.leaseToken !== claim.token || !current.leaseUntil || +current.leaseUntil <= Date.now()
        || current.cursor !== claim.job.cursor) throw new Fenced();
      const actor = await this.authorize(tx, current.createdById, current.subjectId);
      const context = await this.context(tx, current.subjectId, current.month, actor);
      if (context.hash !== current.contextHash || context.hash !== claim.context.hash) throw new Blocked('CONTEXT_CHANGED');
      const snapshot = await this.snapshot(tx, current.subjectId, current.month);
      if (this.snapshotHash(snapshot) !== claim.snapshotHash || (snapshot?.version ?? 0) !== current.snapshotVersion) throw new Blocked('PRIOR_SNAPSHOT_CHANGED');
      const previous = await this.sources(tx, current, claim.cells);
      if (hash(previous) !== claim.previousHash) throw new Blocked('SOURCE_STATE_CHANGED');
      for (const source of converted.sourceState) {
        const prior = previous.find(row => row.sourceId === source.sourceId);
        if (source.sourceVersion > current.observationVersion || prior && (source.sourceVersion < prior.sourceVersion ||
          source.sourceVersion === prior.sourceVersion && source.fingerprint !== prior.fingerprint)) throw new Blocked('SOURCE_VERSION_NOT_NEWER');
        const key = { subjectId: current.subjectId, month: current.month, domain: 'formal', sourceId: source.sourceId };
        const data = { employeeId: source.record.employeeId, workDate: payrollDate(source.record.workDate),
          sourceVersion: source.sourceVersion, fingerprint: source.fingerprint,
          record: json({ schema: 1, record: source.record, proof: source.proof ?? null }) };
        await tx.payrollAttendanceSyncSource.upsert({ where: { subjectId_month_domain_sourceId: key }, create: { ...key, ...data }, update: data });
      }
      const cells = this.progressCells(current);
      for (const cell of cells) if (claim.cells.some(part => sameDay(cell, part))) cell.covered = converted.complete;
      const cursor = this.nextCursor(cells, current.cursor + claim.cells.length);
      const pendingCells = cells.filter(cell => cell.covered === false).length;
      const completedCells = cells.filter(cell => cell.covered === true).length;
      const complete = completedCells === current.totalCells;
      const finished = cursor === current.totalCells;
      const retained = this.savedIssues(current).filter(entry => entry.employeeId && entry.workDate && !claim.cells.some(cell => sameDay(entry, cell)));
      const allIssues = [...retained, ...issues];
      publishedJob = await tx.payrollAttendanceSyncJob.update({ where: { id: current.id }, data: {
        status: !lastGroup ? 'processing' : finished ? complete ? 'completed' : 'blocked' : 'queued', cursor, cells: json(cells), pendingCells,
        snapshotVersion: (snapshot?.version ?? 0) + 1, issues: json(allIssues),
        ...(lastGroup ? { leaseToken: null, leaseUntil: null } : {}), finishedAt: finished ? new Date() : null,
      } });
      return json({ schema: 1, provider: 'dingtalk', jobId: current.id, observationVersion: current.observationVersion,
        contextHash: context.hash, completedCells, totalCells: current.totalCells, complete,
        sourceStateHash: hash(converted.sourceState), sourceState: converted.sourceState, absenceCandidates, issues: allIssues,
        sourceCoverageComplete: converted.coverageComplete,
        missingPunches: converted.missingPunches.map(fact => {
          const binding = context.bindings.find(row => row.employeeId === fact.employeeId)!;
          return { ...fact, recipientProof: payrollHash([context.corpId, binding.dingtalkUserId, binding.unionId]) };
        }), makeups: converted.makeups });
    });
    return { job: publishedJob, snapshot };
  }

  private async context(tx: Reader, subjectId: string, month: string, actor: AuthUser): Promise<Context> {
    const corpId = this.config.get<string>('DINGTALK_CORP_ID');
    const appKey = this.config.get<string>('DINGTALK_APP_KEY');
    const identity = Object.freeze({ corpId, appKey, appSecret: this.config.get<string>('DINGTALK_APP_SECRET') });
    const workflowRead = this.config.get<string>('DINGTALK_ATTENDANCE_WORKFLOW_READ_CONFIRMED') === 'true';
    if (!corpId?.trim() || !appKey?.trim()) throw new Blocked('CONFIGURATION_REQUIRED');
    const { policies, releases } = await readReviewedPayrollScopePolicies(tx, subjectId);
    const records = await readFormalPayrollEmployments(tx, subjectId, month);
    const days = payrollScopeEmploymentDays(records, month).filter(row => {
      const record = records.find(record => record.id === row.employment.id);
      return record?.payrollAssignment.workDates.includes(row.workDate);
    });
    if (!days.length) throw new Blocked('SCOPE_REQUIRED');
    const employeeIds = [...new Set([actor.id, ...days.map(row => row.employeeId)])].sort();
    const users = await tx.user.findMany({ where: { id: { in: employeeIds } }, select: { id: true, status: true, deletedAt: true,
      archivedAt: true, dingtalkId: true, dingtalkUnionId: true } });
    const external = await tx.externalIdentityBinding.findMany({ where: { userId: { in: employeeIds }, provider: 'dingtalk' },
      select: { userId: true, externalUserId: true, externalUnionId: true, status: true, endedAt: true } });
    const bindings: Binding[] = employeeIds.map(id => {
      const user = users.find(row => row.id === id), all = external.filter(row => row.userId === id);
      const enabled = all.filter(row => row.status === 'enabled' && row.endedAt === null);
      if (!user || user.deletedAt || user.archivedAt || all.length && enabled.length !== 1) throw new Blocked('IDENTITY_REQUIRED');
      const binding = enabled[0];
      const userId = binding?.externalUserId ?? user.dingtalkId;
      const unionId = binding?.externalUnionId ?? user.dingtalkUnionId;
      if (!userId?.trim() || !unionId?.trim() || binding && (user.dingtalkId && user.dingtalkId !== userId ||
        user.dingtalkUnionId && user.dingtalkUnionId !== unionId || !binding.externalUserId && user.dingtalkUnionId !== unionId)) throw new Blocked('IDENTITY_REQUIRED');
      return { employeeId: id, dingtalkUserId: userId, unionId, corpId };
    });
    if (new Set(bindings.map(row => row.dingtalkUserId)).size !== bindings.length || new Set(bindings.map(row => row.unionId)).size !== bindings.length) throw new Blocked('IDENTITY_REQUIRED');
    const windowState = await this.windows?.internalWindow(tx, subjectId, month, 'formal');
    const cutoffAt = windowState?.window.cutoffAt ?? null;
    const overtimeSource = windowState?.config?.sources?.overtime ?? null;
    const mappings = new Map<string, PayrollDingtalkAttendanceOptions['approvalMappings']>(), calendars = new Map<string, ReturnType<typeof normalizePayrollWorkCalendar>>();
    const missingRules = new Map<string, PayrollDingtalkAttendanceOptions['approvedMissingPunchRule']>();
    const links = releases.filter(row => row.ruleId).map(row => ({ parameterId: row.ruleId!, previousParameterId: row.previousParameterId }));
    const cells: Cell[] = [];
    for (const row of days) {
      const selected = effectivePayrollParameters(policies, links, payrollDate(row.workDate));
      if (selected.length !== 1) throw new Blocked('SCOPE_REQUIRED');
      const policy = selected[0];
      if (!calendars.has(policy.id)) {
        const raw = policy.config as unknown as { attendanceMappings?: unknown; workCalendars?: Record<string, unknown> };
        if (raw.attendanceMappings === undefined) throw new Blocked('MAPPINGS_REQUIRED');
        try { calendars.set(policy.id, normalizePayrollWorkCalendar(month, raw.workCalendars?.[month])); }
        catch { throw new Blocked('CALENDAR_REQUIRED'); }
        try {
          const normalized = normalizePayrollPolicy(policy.config);
          mappings.set(policy.id, normalized.attendanceMappings!);
          if (normalized.missingPunch) missingRules.set(policy.id, { policyId: policy.id, evidenceRef: normalized.missingPunch.evidenceRef });
        }
        catch { throw new Blocked('MAPPINGS_REQUIRED'); }
      }
      const calendar = calendars.get(policy.id)!.days.find(day => day.workDate === row.workDate)!;
      cells.push({ employeeId: row.employeeId, workDate: row.workDate, required: new Prisma.Decimal(calendar.units).gt(0), units: calendar.units, policyId: policy.id });
    }
    cells.sort((a, b) => a.employeeId.localeCompare(b.employeeId) || a.workDate.localeCompare(b.workDate));
    const contextHash = hash({ corpId, appKey, workflowRead, ...(cutoffAt ? { cutoffAt } : {}),
      ...(overtimeSource ? { overtimeSource } : {}), ...(missingRules.size ? { missingRules: [...missingRules.entries()].sort() } : {}),
      operator: { id: actor.id, sysRole: actor.sysRole, deptId: actor.deptId,
      isAssessorOnly: actor.isAssessorOnly, canViewAll: actor.canViewAll, hrCapabilities: [...(actor.hrCapabilities ?? [])].sort() },
      cells, bindings, records: records.map(({ user, ...record }) => record).sort((a, b) => a.id.localeCompare(b.id)),
      policies: policies.filter(row => calendars.has(row.id)).map(row => ({ id: row.id, version: row.version,
        effectiveFrom: row.effectiveFrom, effectiveTo: row.effectiveTo, calendar: calendars.get(row.id), mappings: mappings.get(row.id),
        releases: releases.filter(link => link.ruleId === row.id) })).sort((a, b) => a.id.localeCompare(b.id)) });
    return { hash: contextHash, cells, bindings: bindings.filter(row => row.employeeId !== actor.id || days.some(day => day.employeeId === actor.id)),
      operator: bindings.find(row => row.employeeId === actor.id)!, mappings, corpId, workflowRead, identity, cutoffAt, overtimeSource, missingRules };
  }
  private async verifyIdentities(claim: Claim) {
    try {
      await withDingtalkDeadline(async signal => {
        const token = await this.dingtalk.getAccessToken(signal, claim.context.identity);
        const target = claim.context.bindings.find(row => row.employeeId === claim.cells[0].employeeId)!;
        for (const binding of [...new Map([claim.context.operator, target].map(row => [row.employeeId, row])).values()]) {
          const user = await this.dingtalk.fetchUserDetail(binding.dingtalkUserId, token, signal) as Awaited<ReturnType<DingtalkService['fetchUserDetail']>> & { corpId?: string; corp_id?: string };
          // The configured enterprise token must resolve the exact saved user/union pair; the gateway also checks returned corp fields.
          if (user.userid !== binding.dingtalkUserId || user.unionid !== binding.unionId || user.active === false ||
            user.corpId && user.corpId !== binding.corpId || user.corp_id && user.corp_id !== binding.corpId) throw new Blocked('IDENTITY_UNVERIFIED');
        }
      });
    } catch { throw new Blocked('IDENTITY_UNVERIFIED'); }
  }
  private async authorize(tx: Reader, id: string, subjectId: string): Promise<AuthUser> {
    if (this.config.get<string>('HRM_PREVIEW') === 'true' || this.config.get<string>('DINGTALK_ATTENDANCE_SYNC_ENABLED') !== 'true') throw new ForbiddenException('真实钉钉考勤同步尚未开放，预览仅使用虚构数据');
    const user = await tx.user.findUnique({ where: { id }, select: { id: true, name: true, sysRole: true, deptId: true,
      isAssessorOnly: true, canViewAll: true, hrCapabilities: true, status: true, deletedAt: true, archivedAt: true } });
    if (!user || !['active', 'probation'].includes(user.status) || user.deletedAt || user.archivedAt || user.isAssessorOnly) throw new ForbiddenException('当前经办人不可办理同步');
    await this.access.assert(tx, user, subjectId, 'attendance_edit'); await this.access.assertDomain(tx, 'formal');
    return user;
  }
  private sources(tx: Reader, job: PayrollAttendanceSyncJob, cells: Cell[]): Promise<PayrollDingtalkAttendanceSourceState[]> {
    return tx.payrollAttendanceSyncSource.findMany({ where: { subjectId: job.subjectId, month: job.month, domain: 'formal',
      employeeId: { in: [...new Set(cells.map(row => row.employeeId))] }, workDate: { gte: payrollDate(cells[0].workDate), lte: payrollDate(cells[cells.length - 1].workDate) } },
      orderBy: { sourceId: 'asc' } }).then(rows => rows.map(row => {
        const object = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value)
          ? value as Record<string, unknown> : null;
        const stored = object(row.record);
        if (!stored) throw new Blocked('SOURCE_STATE_INVALID');
        const envelope = ['schema', 'record', 'proof'].some(key => Object.prototype.hasOwnProperty.call(stored, key));
        let record = stored, proof: PayrollDingtalkAttendanceSourceState['proof'];
        if (envelope) {
          if (stored.schema !== 1 || !object(stored.record) || Object.keys(stored).some(key => !['schema', 'record', 'proof'].includes(key))) throw new Blocked('SOURCE_STATE_INVALID');
          record = object(stored.record)!;
          if (stored.proof != null) {
            const value = object(stored.proof);
            if (!value || Object.keys(value).some(key => !['kind', 'identityHash', 'evidenceHash', 'terminalHash', 'previousFingerprint'].includes(key))
              || !['derived-normal', 'approval', 'punch', 'superseded-normal'].includes(value.kind as string)
              || !['identityHash', 'evidenceHash'].every(key => typeof value[key] === 'string' && /^[a-f0-9]{64}$/.test(value[key] as string))
              || ['terminalHash', 'previousFingerprint'].some(key => value[key] !== undefined && (typeof value[key] !== 'string' || !/^[a-f0-9]{64}$/.test(value[key] as string)))) throw new Blocked('SOURCE_STATE_INVALID');
            proof = value as unknown as PayrollDingtalkAttendanceSourceState['proof'];
          }
        }
        // Legacy raw records carry no proof; never infer adapter provenance from their type.
        if (record.sourceId !== row.sourceId || record.sourceVersion !== row.sourceVersion || record.employeeId !== row.employeeId
          || record.workDate !== row.workDate.toISOString().slice(0, 10)) throw new Blocked('SOURCE_STATE_INVALID');
        return { sourceId: row.sourceId, sourceVersion: row.sourceVersion, fingerprint: row.fingerprint,
          record: record as unknown as PayrollDingtalkAttendanceSourceState['record'], ...(proof ? { proof } : {}) };
      }));
  }
  private async fail(claim: Claim, error: unknown) {
    const current = await this.prisma.payrollAttendanceSyncJob.findUnique({ where: { id: claim.job.id } });
    await this.prisma.payrollAttendanceSyncJob.updateMany({ where: { id: claim.job.id, status: 'processing', leaseToken: claim.token,
      leaseUntil: { gt: new Date() } }, data: { status: error instanceof Blocked || error instanceof ForbiddenException || error instanceof ConflictException ? 'blocked' : 'failed',
      issues: json([...(current ? this.savedIssues(current) : []), this.errorIssue(error)]), leaseToken: null, leaseUntil: null, finishedAt: new Date() } });
  }
  private errorIssue(error: unknown) {
    return issue(error instanceof Blocked ? error.code : error instanceof ForbiddenException ? 'ACCESS_BLOCKED'
      : error instanceof ConflictException || error instanceof BadRequestException ? 'CONFIGURATION_REQUIRED' : 'SYNC_FAILED');
  }
  private snapshot(tx: Reader, subjectId: string, month: string) {
    return tx.payrollAttendanceSnapshot.findFirst({ where: { subjectId, month, domain: 'formal' }, orderBy: { version: 'desc' },
      select: { id: true, version: true, sourceHash: true, payload: true, status: true, review: true, sealedHash: true } });
  }
  private snapshotHash(snapshot: Awaited<ReturnType<PayrollAttendanceSyncService['snapshot']>>) {
    return hash(snapshot ? { id: snapshot.id, version: snapshot.version, sourceHash: snapshot.sourceHash,
      status: snapshot.status, review: snapshot.review, sealedHash: snapshot.sealedHash,
      proof: (snapshot.payload as any)?.dingtalk ?? null } : null);
  }
  private async header(id: string) {
    this.uuid(id); const row = await this.prisma.payrollAttendanceSyncJob.findUnique({ where: { id }, select: { id: true, subjectId: true, month: true } });
    if (!row) throw new NotFoundException('考勤同步任务不存在'); return row;
  }
  private async lock(tx: Prisma.TransactionClient, subjectId: string, month: string) {
    await lockPayrollSubject(tx, subjectId, 'formal');
    await lockPayrollSubject(tx, `${subjectId}:${month}`, 'attendance-sync:formal');
  }
  private async transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try { return await this.prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 60000 }); }
    catch (error) {
      if ((error as { code?: string })?.code === 'P2002' || (error as { code?: string })?.code === 'P2034') throw new ConflictException('同步任务并发变化，请重新读取后重试');
      throw error;
    }
  }
  private keys(value: unknown, keys: string[]) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new BadRequestException('同步请求包含不支持的客户端字段');
  }
  private uuid(value: string) { if (typeof value !== 'string' || !isUUID(value)) throw new BadRequestException('同步任务或请求标识不正确'); }
  private progressCells(row: PayrollAttendanceSyncJob): Cell[] {
    return (row.cells as unknown as Cell[]).map((cell, index) => ({ ...cell,
      ...(cell.covered === undefined && index < row.cursor ? { covered: true } : {}) }));
  }
  private cellScope(row: PayrollAttendanceSyncJob) {
    return (row.cells as unknown as Cell[]).map(({ employeeId, workDate, required, units, policyId }) => ({ employeeId, workDate, required, units, policyId }));
  }
  private nextCursor(cells: Cell[], cursor: number) {
    while (cells[cursor]?.covered === true) cursor++;
    return cursor;
  }
  private savedIssues(row: PayrollAttendanceSyncJob): AttendanceSyncIssue[] {
    const cells = new Map((row.cells as unknown as Cell[]).map(cell => [`${cell.employeeId}:${cell.workDate}`, cell]));
    return Array.isArray(row.issues) ? row.issues.map(value => {
      const entry = value as unknown as AttendanceSyncIssue;
      const cell = cells.get(`${entry.employeeId}:${entry.workDate}`);
      return issue(entry.code, entry.mappingKey, cell, entry.plan);
    }) : [issue('SYNC_FAILED')];
  }
  private view(row: PayrollAttendanceSyncJob): AttendanceSyncJob {
    return { id: row.id, subjectId: row.subjectId, month: row.month, domain: 'formal', status: row.status as AttendanceSyncStatus,
      observationVersion: row.observationVersion, totalCells: row.totalCells, completedCells: this.progressCells(row).filter(cell => cell.covered === true).length,
      pendingCells: row.pendingCells, attempts: row.attempts, issues: displayIssues(this.savedIssues(row)), createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
      finishedAt: row.finishedAt?.toISOString() ?? null, canCancel: active.includes(row.status), canRetry: retriable.includes(row.status) };
  }
}
