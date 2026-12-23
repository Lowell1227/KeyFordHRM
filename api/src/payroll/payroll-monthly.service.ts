import { BadRequestException, ConflictException, ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { PayrollAccessService } from './payroll-access.service';
import { PayrollMonthlyCompaniesQueryDto, PayrollMonthlyQueryDto, PayrollMonthlyRosterConfirmDto, PayrollMonthlyRosterQueryDto } from './dto/payroll-monthly.dto';
import { AuthUser } from '@/common/types/auth.types';
import { isUUID } from 'class-validator';
import { hasHrCapability } from '@/auth/hr-capabilities';
import { PayrollCapability } from './payroll-access';
import { matchesPayrollAttendanceRoster } from './payroll-attendance-integrity';
import { canReadMonthlyRoster, monthlyCompanies } from './payroll-monthly-companies';
import { PayrollDomain } from './payroll-contracts';
import { payrollParameterEligibleUser } from './payroll-parameter-access';
import { lockPayrollAuthorization, lockPayrollSubject, payrollHash, payrollMonth } from './payroll-transaction';
import { MonthlyRosterRow } from './payroll-monthly-roster';
import { readArchivePayrollRosterSource } from './payroll-archive-roster';
import { lockFormalPayrollScope, readReviewedPayrollScopePolicies } from './payroll-employment-scope';
import { effectivePayrollParameters } from './payroll-parameter-timeline';
import { payrollParameterDefinition } from './payroll-parameter-definition';
import { payrollParameterReviewerWhere } from './payroll-parameter-access';
import { PayrollPolicyConfig } from './payroll-contracts';
import { parsePayrollReadinessRecord } from './dto/payroll-readiness.dto';
import { PayrollReadinessService } from './payroll-readiness.service';
import { assertPayrollNetShape } from './payroll-net';
import { PayrollAttendanceWindowService } from './payroll-attendance-window.service';
import { payrollRosterReview, previousPayrollMonth } from './payroll-roster-review';
import { hydratePayrollApprovalModes } from './payroll-approval-mode';
import { approvedBatch, assignedApproval, batchSummary, monthlyApprovalSelect, monthlyBatchProgress, PayrollBatchProgress } from './payroll-monthly-progress';

export type PayrollMonthlyLink = { path: string; query: Record<string, string>; label: string };
type Scope = { actor: AuthUser; capabilities: PayrollCapability[]; canConfigure: boolean; canReadRoster: boolean; signature: string; configurableIds: string[] };
type Summary = Record<'included' | 'unassigned' | 'conflict' | 'excluded', number>;
type RosterConfirmation = { state: 'pending' | 'confirmed' | 'changed'; canConfirm: boolean; confirmedAt: string | null; reason: string | null };
const ROSTER_CONFIRMED = 'monthly_roster_confirmed';
export type PayrollMonthlyStep = { key: string; label: string; status: 'complete' | 'pending' | 'blocked' | 'waiting' | 'unavailable';
  resultScope?: { batchId: string; versionId: string; people: number; status: string };
  standardEmployeeIds?: string[]; count: number | null; detail: string; handler: string | null; to: PayrollMonthlyLink | null };

@Injectable()
export class PayrollMonthlyService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService,
    private readonly readinessService: PayrollReadinessService,
    @Optional() private readonly windows?: PayrollAttendanceWindowService) {}
  async companies({ month }: PayrollMonthlyCompaniesQueryDto, actor: AuthUser) {
    payrollMonth(month);
    const { access } = await this.currentAccess(actor);
    if (!access.enabled || !access.subjects.length) throw new ForbiddenException('没有可查看的发薪公司');
    const signature = (grants: typeof access) => payrollHash(grants.subjects.map(row =>
      [row.id, [...row.capabilities].sort()]).sort());
    const before = signature(access);
    const companies = await this.prisma.$transaction(async tx => {
      const domain = await this.access.assertDomain(tx, this.access.maintenancePurpose());
      return monthlyCompanies(tx, access.subjects, month, domain);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const after = await this.currentAccess(actor);
    if (!after.access.enabled || signature(after.access) !== before) throw new ForbiddenException('薪酬权限已变化，请重新读取公司');
    return { month, companies };
  }

  async board(query: PayrollMonthlyQueryDto, actor: AuthUser): Promise<{
    subjectId: string; month: string; domain: PayrollDomain; purpose: 'reconciliation' | 'formal' | 'validation';
    roster: { included: number | null; unassigned: number | null; conflict: number | null; excluded: number | null;
      scopeCoverage: 'all_candidates' | 'subject_only'; canRead: boolean; personnelChanges?: number; confirmation?: RosterConfirmation; suggestedCount?: number; pendingCount?: number };
    steps: PayrollMonthlyStep[]; batchProgress: PayrollBatchProgress[]; nextAction: PayrollMonthlyLink | null; blockedReasons: string[]; canReadRoster: boolean;
  }> {
    this.query(query.subjectId, query.month);
    const scope = await this.scope(query.subjectId, actor), { subjectId, month } = query;
    const domain = await this.access.assertDomain(this.prisma, this.access.maintenancePurpose());
    const has = (cap: PayrollCapability) => scope.capabilities.includes(cap);
    const full = has('payroll_edit') || has('payroll_view'), canAttendance = has('attendance_edit') || has('attendance_seal');
    const canParameters = has('payroll_edit') || has('payroll_parameter_review');
    const reviewed = scope.canReadRoster ? await readReviewedPayrollScopePolicies(this.prisma, undefined, domain) : undefined;
    const roster = scope.canReadRoster ? await this.readRoster(subjectId, month, domain, scope, this.prisma, reviewed) : null;
    const previous = previousPayrollMonth(month);
    const [prior, confirmation] = roster ? await Promise.all([
      previous ? this.readRoster(subjectId, previous, domain, { ...scope, canConfigure: false }, this.prisma, reviewed) : undefined,
      this.rosterConfirmation(this.prisma, subjectId, month, domain, roster, scope.canConfigure),
    ]) : [];
    const personnelChanges = roster ? payrollRosterReview(subjectId, roster.rows, prior?.rows ?? [], roster.employments)
      .changes.filter(row => ['included', 'removed', 'excluded'].includes(row.status)).length : undefined;
    const summary = roster ? this.summary(roster.rows) : { included: null, unassigned: null, conflict: null, excluded: null };
    const people = roster?.rows.filter(row => row.workDates.length && row.status === 'included') ?? [];
    const canBatches = full || has('payroll_review') || has('payroll_approve') || has('payroll_export') || has('payroll_settle');
    const batches = canBatches ? await this.prisma.payrollBatch.findMany({ where: { subjectId, month,
      purpose: { in: domain === 'formal' ? ['formal', 'reconciliation'] : ['trial', 'validation'] },
      ...(!full ? { purpose: domain === 'formal' ? 'formal' : { in: ['trial', 'validation'] }, versions: { some: {
        OR: [{ approvalPath: { has: scope.actor.id } }, ...((has('payroll_export') || has('payroll_settle')) ? [{ status: 'approved' }] : [])],
      } } } : {}) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, purpose: true, status: true, correctionOfId: true, versions: { orderBy: { version: 'desc' }, take: 1,
        select: { ...monthlyApprovalSelect, netSnapshot: full, issues: full, gross: full,
          _count: full ? { select: { lines: { where: { status: { notIn: ['ready', 'not_applicable'] } } } } } : false } } } }) : [];
    await hydratePayrollApprovalModes(this.prisma, batches.filter(row => row.purpose === domain && row.status === 'approved').flatMap(row => row.versions));
    const finalCapability = has('payroll_export') || has('payroll_settle');
    const visibleBatches = full ? batches : batches.filter(row => {
      const version = row.versions[0];
      return row.purpose === domain && (assignedApproval(version, scope) || finalCapability && approvedBatch(row));
    });
    const active = visibleBatches.filter(row => !['voided', 'closed'].includes(row.status));
    const batch = active.find(row => row.purpose === domain) ?? active[0] ?? visibleBatches[0];
    // Supervisors need only the actual dates to locate their assigned deduction requests, never payroll amounts or workforce discovery.
    const parameterBatches = !canParameters ? [] : full ? batches.filter(row => row.status !== 'voided')
      : await this.prisma.payrollBatch.findMany({ where: { subjectId, month, status: { not: 'voided' },
        purpose: { in: domain === 'formal' ? ['formal', 'reconciliation'] : ['trial', 'validation'] } },
        select: { versions: { orderBy: { version: 'desc' }, take: 1, select: { payDate: true } } } });
    const payDates = [...new Map(parameterBatches.flatMap(row => row.versions[0]?.payDate
      ? [[row.versions[0].payDate.getTime(), row.versions[0].payDate] as const] : [])).values()];
    const parameterDatesKnown = parameterBatches.length > 0 && parameterBatches.every(row => !!row.versions[0]?.payDate);
    const { start, end } = payrollMonth(month);
    const parameterInterval = { effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: start } }] };
    const pendingMaterials = canParameters ? await this.prisma.payrollParameterRelease.findMany({ where: { subjectId, domain, status: 'pending',
      ...(!has('payroll_edit') ? payrollParameterReviewerWhere(scope.actor.id, subjectId) : {}),
      OR: [{ rule: { is: parameterInterval } }, { standard: { is: parameterInterval } },
        // An undated batch cannot establish month attribution; keep authorized submitted deductions discoverable.
        { deduction: { is: parameterDatesKnown ? { payDate: { in: payDates } } : {} } }] },
      select: { id: true, kind: true, reviewerId: true, submittedById: true, reviewer: { select: { name: true } } } }) : [];
    const steps: PayrollMonthlyStep[] = [];
    const mineSteps = new Set<string>();
    const add = (value: PayrollMonthlyStep) => { steps.push(value); };
    const link = (path: string, label: string, extra: Record<string, string> = {}) => this.link(path, subjectId, month, label, extra);
    if (roster) {
      const pending = summary.conflict! + summary.unassigned!;
      const blocking = roster.rows.filter(row => ['conflict', 'unassigned'].includes(row.status) && row.relevantToSubject).length;
      add({ key: 'roster', label: '名单核对', status: blocking ? 'blocked' : pending ? 'pending' : summary.included ? 'complete' : 'pending', count: blocking || pending,
        detail: blocking ? `${blocking} 人需核实任职日期或发薪归属`
          : pending ? `${pending} 人归属待核` : summary.included ? `按当月档案纳入 ${summary.included} 人` : '本月无有效任职人员',
        handler: pending || !summary.included ? '工资经办人' : null,
        to: link('/payroll/monthly', '核对发薪范围', { stage: 'prepare', panel: 'roster' }) });
    }
    if (full && roster) {
      const standards = await this.prisma.payrollStandard.findMany({ where: { subjectId, domain, status: 'active', employeeId: { in: people.map(row => row.employeeId) } } });
      const standardReleases = await this.prisma.payrollParameterRelease.findMany({ where: { subjectId, domain, kind: 'standard', status: 'approved',
        standardId: { in: standards.map(row => row.id) } }, select: { standardId: true, previousParameterId: true, parameterVersion: true, snapshotHash: true } });
      const approved = standards.filter(row => {
        const matching = standardReleases.filter(release => release.standardId === row.id);
        return matching.length === 1 && matching[0].parameterVersion === row.version && matching[0].snapshotHash === payrollHash(payrollParameterDefinition('standard', row));
      });
      const standardLinks = standardReleases.flatMap(row => row.standardId ? [{ parameterId: row.standardId, previousParameterId: row.previousParameterId }] : []);
      const ruleLinks = roster.releases.flatMap(row => row.ruleId ? [{ parameterId: row.ruleId, previousParameterId: row.previousParameterId }] : []);
      const missingStandards = new Set<string>(), missingPerformance = new Set<string>();
      let missingRule = false, overlap = false, missingCalendar = false;
      for (const person of people) {
        const structures = new Set<string>();
        for (const day of person.workDates) {
          const at = new Date(`${day}T00:00:00.000Z`);
          const rules = effectivePayrollParameters(roster.policies, ruleLinks, at);
          if (!rules.length) missingRule = true;
          if (rules.length > 1) overlap = true;
          const config = rules.length === 1 ? rules[0].config as unknown as PayrollPolicyConfig : undefined;
          if (config?.fixedSalaryBasis === 'monthly_workdays' && !config.workCalendars?.[month]) missingCalendar = true;
          const own = effectivePayrollParameters(approved.filter(row => row.employeeId === person.employeeId), standardLinks, at);
          if (own.length !== 1 || own[0].fixedMonthly === null) { missingStandards.add(person.employeeId); continue; }
          const mode = own[0].performanceMode;
          if (mode) structures.add(mode);
          if (!config) continue;
          const manual = config.performance?.[month];
          const amount = manual?.sourceKind === 'manual' ? manual.manualAmounts?.[person.employeeId] : undefined;
          const valid = mode === 'none' || mode === 'included_fixed' ? amount === undefined
            : mode === 'additional' && typeof amount === 'string' && /^\d{1,12}(\.\d{1,2})?$/.test(amount) && !!manual?.evidenceRef?.trim();
          if (!valid) missingPerformance.add(person.employeeId);
        }
        if (structures.has('included_fixed') && structures.has('additional')) missingStandards.add(person.employeeId);
      }
      const ruleGap = overlap || missingRule || missingCalendar;
      const performanceGap = !missingStandards.size && missingPerformance.size > 0;
      const ruleTask = ruleGap || performanceGap;
      const waiting = ruleTask && pendingMaterials.some(row => row.kind === 'rule');
      const missing = ruleGap ? 1 : missingStandards.size || missingPerformance.size;
      const action = overlap ? '核对规则日期' : missingRule ? '补公司计薪规则' : missingCalendar ? '补本月日历'
        : performanceGap ? '核对个人绩效' : missing ? '核对工资标准' : '查看工资资料';
      const detail = !people.length ? '先核对本月名单' : overlap ? '同一计薪日有多条公司规则，请核对生效日期。'
        : missingRule ? '待补方案，本月部分计薪日缺少已审核的公司规则。' : missingCalendar ? '工资规则缺少本月应出勤日历。'
        : missingStandards.size ? `${missing} 人的工资标准或生效日期待核对。`
        : performanceGap ? `${missing} 人的绩效金额与工资标准不匹配，请核对工资规则。` : `${people.length} 人资料已按有效日期核对`;
      add({ key: 'standards', label: '公司规则、工资标准与绩效', status: waiting ? 'waiting' : missing || !people.length ? 'blocked' : 'complete',
        count: ruleGap ? null : missing, detail: waiting ? '公司规则待主管审核。通过后再核对本月资料。' : detail,
        ...(has('payroll_edit') && !ruleGap && missingStandards.size ? { standardEmployeeIds: [...missingStandards] } : {}),
        handler: waiting ? '资料主管' : missing || !people.length ? '工资经办人' : null,
        to: has('payroll_edit') ? link('/payroll/standards', waiting ? '查看审核进度' : action,
          ruleTask ? { tab: 'rules', focus: performanceGap ? 'performance' : missingCalendar && !missingRule && !overlap ? 'calendar' : 'rule' }
            : { tab: 'standards' }) : null });
    }
    if (canParameters) {
      const mine = pendingMaterials.filter(row => row.reviewerId === scope.actor.id && row.submittedById !== scope.actor.id);
      if (mine.length) mineSteps.add('parameters');
      const pendingDetail = mine.length ? `${mine.length}份资料待我审核` : pendingMaterials.length ? `${pendingMaterials.length}份资料等待经办人的直属主管审核`
        : '没有该归属月的工资、规则或已核实发放日扣缴资料待审';
      const original = mine.length === 1 ? mine[0] : pendingMaterials.length === 1 ? pendingMaterials[0] : null;
      add({ key: 'parameters', label: '资料主管审核', status: mine.length ? 'pending' : pendingMaterials.length ? 'waiting' : parameterDatesKnown ? 'complete' : 'unavailable',
        count: parameterDatesKnown ? pendingMaterials.length : null,
        detail: parameterDatesKnown ? pendingDetail : pendingMaterials.length
          ? `${pendingDetail}；发放日未核定，${pendingMaterials.some(row => row.kind === 'deduction') ? '本主体已提交扣缴待审，与本月对应关系待核对' : '扣缴资料待核对'}`
          : '实际发放日未核定，扣缴资料待核对，不能确认本月资料审核完成',
        handler: mine.length ? scope.actor.name : pendingMaterials[0]?.reviewer?.name ?? null,
        to: link('/payroll/parameter-reviews', mine.length ? '审核工资资料' : '查看资料审核', original ? { releaseId: original.id } : {}) });
    }
    if (roster && (full || canAttendance)) {
      const attendance = await this.prisma.payrollAttendanceSnapshot.findFirst({ where: { subjectId, domain, month }, orderBy: { version: 'desc' } });
      const payload = attendance?.payload as { issues?: unknown[]; days?: Array<{ employeeId: string; workDate: string }>;
        sync?: { complete?: boolean; coverage?: Array<{ employeeId: string; workDate: string; complete: boolean }> } } | undefined;
      const expected = people.flatMap(row => row.workDates.map(workDate => ({ employeeId: row.employeeId, workDate })));
      const coverage = new Set(payload?.sync?.coverage?.filter(row => row.complete).map(row => `${row.employeeId}:${row.workDate}`));
      const missing = expected.filter(day => !coverage.has(`${day.employeeId}:${day.workDate}`)).length;
      const complete = !!expected.length && !missing && payload?.sync?.complete === true && Array.isArray(payload.issues) && !payload.issues.length
        && matchesPayrollAttendanceRoster(expected, payload) && !roster.rows.some(row => row.status !== 'included');
      const sealed = complete && attendance?.status === 'sealed' && attendance.sealedHash === payrollHash({ sourceHash: attendance.sourceHash, review: attendance.review });
      const window = this.windows ? await this.windows.read(subjectId, month, scope.actor) : null;
      const cutoff = window?.sealed && !window.originSnapshotId ? '补卡与封账截止：历史时点待核实'
        : window?.cutoffAt ? `补卡与封账截止：${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(window.cutoffAt))}（北京时间）`
        : window ? `补卡与封账截止：${window.sealed ? '历史时点待核实' : '待设置具体时刻'}` : '';
      const detail = !expected.length ? '先核对当月名单、日历及身份绑定'
        : sealed ? `${expected.length}个人日已完整覆盖并封账` : complete ? '覆盖已完整，等待核对封账' : `待补覆盖${missing}个人日，待核问题${payload?.issues?.length ?? 0}项`;
      add({ key: 'attendance', label: '考勤核对与封账', status: sealed ? 'complete' : complete ? 'pending' : 'blocked',
        count: missing + (payload?.issues?.length ?? 0), detail: [detail, cutoff].filter(Boolean).join('；'),
        handler: sealed ? null : complete ? '考勤封账人员' : '考勤经办人', to: canAttendance ? link('/payroll/attendance', '办理考勤') : null });
    }
    const readiness = domain === 'formal' && (full || has('payroll_review') || has('payroll_approve'))
      ? await this.access.readiness(subjectId, scope.actor) : null;
    const purpose: 'formal' | 'reconciliation' | 'validation' = domain === 'validation' ? 'validation'
      : batch?.purpose === 'formal' || !batch && readiness?.ready && month >= readiness.firstMonth ? 'formal' : 'reconciliation';
    let netReady = false;
    if (full) {
      const version = batch?.versions[0];
      let resultPeople = 0;
      try {
        const snapshot: unknown = version?.netSnapshot;
        assertPayrollNetShape(snapshot);
        netReady = snapshot.subjectId === subjectId && snapshot.domain === domain
          && snapshot.payDate === version.payDate?.toISOString().slice(0, 10);
        resultPeople = snapshot.rows.length;
      }
      catch (error) { if (!(error instanceof ConflictException)) throw error; }
      const calculated = netReady && !!version && ['calculated', 'pending', 'approved'].includes(version.status)
        && Array.isArray(version.issues) && !version.issues.length && !!version.payDate;
      add({ key: 'calculation', label: purpose === 'reconciliation' ? '历史税后试算' : '工资核算', status: calculated ? 'complete' : 'pending', count: calculated ? 0 : null,
        ...(calculated ? { resultScope: { batchId: batch.id, versionId: version.id, people: resultPeople, status: batch.status } } : {}),
        detail: calculated ? '已有核算版本；办理时仍会重新校验来源有效性' : '核对已审资料和已封账考勤后计算税后实发',
        handler: calculated ? null : '工资经办人', to: link(batch ? `/payroll/batches/${batch.id}` : '/payroll/batches', batch ? '查看核算版本' : '建立核算批次', { purpose }) });
      if (!people.length) {
        add({ key: 'deductions', label: '扣缴与累计期初', status: 'blocked', count: null, detail: '先核对当月名单，再核对扣缴及累计期初',
          handler: '工资经办人', to: has('payroll_edit') ? link('/payroll/monthly', '核对发薪范围', { stage: 'prepare', panel: 'roster' }) : null });
      } else if (!version?.payDate) {
        add({ key: 'deductions', label: '扣缴与累计期初', status: 'pending', count: null, detail: '先核实实际发放日，再维护对应扣缴及期初资料',
          handler: '工资经办人', to: has('payroll_edit') ? link('/payroll/deductions', '查看扣缴资料') : null });
      } else {
        const profiles = await this.prisma.payrollDeductionProfile.findMany({ where: { subjectId, domain, payDate: version.payDate,
          employeeId: { in: people.map(row => row.employeeId) }, status: 'active' } });
        const approvals = await this.prisma.payrollParameterRelease.findMany({ where: { subjectId, domain, kind: 'deduction', status: 'approved',
          deductionId: { in: profiles.map(row => row.id) } }, select: { deductionId: true, parameterVersion: true, snapshotHash: true } });
        const ready = new Set(profiles.filter(row => {
          const releases = approvals.filter(release => release.deductionId === row.id);
          return releases.length === 1 && releases[0].parameterVersion === row.version
            && releases[0].snapshotHash === payrollHash(payrollParameterDefinition('deduction', row));
        }).map(row => row.employeeId));
        const missing = people.filter(row => !ready.has(row.employeeId)).length;
        add({ key: 'deductions', label: '扣缴与累计期初', status: missing || !netReady ? 'blocked' : 'complete', count: missing,
          detail: missing ? `${missing}人缺少该实际发放日的已审扣缴资料` : !netReady ? '扣缴资料已有审核，仍须完成税后实发核算以校验累计期初' : '已有已审扣缴资料和税后核算版本，办理时重新校验来源',
          handler: missing ? '工资经办人 / 资料主管' : null, to: has('payroll_edit') ? link('/payroll/deductions', '维护扣缴资料') : null });
      }
    }
    const requests = canBatches && domain === 'formal' ? await this.prisma.systemConfig.findMany({ where: {
      key: { startsWith: 'payroll_readiness_request:' }, AND: [{ value: { path: ['subjectId'], equals: subjectId } }, { value: { path: ['month'], equals: month } },
        ...(!full ? [{ value: { path: ['approvalPath'], array_contains: [scope.actor.id] } }] : [])],
    }, orderBy: { updatedAt: 'desc' } }) : [];
    const records = requests.map(row => parsePayrollReadinessRecord(row.value, row.key.slice('payroll_readiness_request:'.length)))
      .filter(row => row.subjectId === subjectId && row.month === month && (full || row.approvalPath.includes(scope.actor.id)));
    const request = records.find(row => row.status === 'pending') ?? records[0];
    if (domain === 'formal' && (purpose === 'reconciliation' && full || request)) {
      const comparison = full && batch?.purpose === 'reconciliation' && netReady
        ? await this.readinessService.comparisonSummary(batch.id, scope.actor) : null;
      const comparisonBlockedReason = comparison && !comparison.ready && 'blockedReason' in comparison && typeof comparison.blockedReason === 'string'
        ? comparison.blockedReason : null;
      const accepted = request?.status === 'approved' && [2, 3].includes(request.schema) && readiness?.ready === true && !comparisonBlockedReason;
      const unknownAcceptance = request?.status === 'approved' && readiness === null;
      const mine = request?.status === 'pending' && request.approvalPath[request.approvalStep] === scope.actor.id
        && (request.approvalStep < request.reviewerCount ? has('payroll_review') : has('payroll_approve'));
      if (mine) mineSteps.add('reconciliation');
      const handlerId = request?.status === 'pending' ? request.approvalPath[request.approvalStep] : null;
      const handler = handlerId ? await this.prisma.user.findFirst({ where: { id: handlerId, ...payrollParameterEligibleUser }, select: { name: true } }) : null;
      add({ key: 'reconciliation', label: '历史实付对账与签收', status: comparisonBlockedReason ? 'blocked' : accepted ? 'complete' : unknownAcceptance ? 'unavailable' : request?.status === 'pending' ? mine ? 'pending' : 'waiting' : comparison && !comparison.ready ? 'blocked' : 'pending',
        count: comparisonBlockedReason || unknownAcceptance ? null : accepted ? 0 : request?.status === 'pending' ? 1 : comparison ? comparison.missing + comparison.unexplained : null,
        detail: comparisonBlockedReason ?? (mine ? '当前签收节点待我办理' : request?.status === 'pending' ? '已提交，等待指定人员签收'
          : accepted ? '本次逐人对账已完成独立签收' : unknownAcceptance ? '已保留批准记录，当前正式就绪状态待有权人员核实' : request?.status === 'approved' ? '历史签收不再作为当前正式就绪凭据，请核对后重新办理'
          : comparison && !comparison.ready ? `${comparison.missing}人缺少实付或扣缴事实，${comparison.unexplained}人差异待说明`
          : comparison?.ready ? '逐人对账证据已补齐，待经办人提交独立签收' : '逐人补齐历史实付、实际扣缴及差异依据后提交独立签收'),
        handler: handler?.name ?? (request?.status === 'pending' ? '当前办理资格待核对' : '工资经办人'),
        to: link(full ? '/payroll/batches' : '/payroll/approvals',
          mine ? '办理首月签收' : '核对历史实付', { readiness: request?.id ?? 'list' }) });
    }
    let periodReady = domain === 'validation' || !!readiness?.ready && month >= readiness.firstMonth;
    if (!readiness && domain === 'formal' && has('payroll_settle') && visibleBatches.some(approvedBatch)) {
      try { await this.access.assertFormalPayrollReady(this.prisma, subjectId, month); periodReady = true; }
      catch (error) { if (!(error instanceof ConflictException)) throw error; }
    }
    const batchProgress = await monthlyBatchProgress(this.prisma, scope, subjectId, domain, visibleBatches, periodReady, link);
    const approvals = batchProgress.map(row => row.approval).filter(step => step.to);
    if (approvals.length || full && purpose === 'formal') {
      const approval = batchSummary('approval', approvals);
      if (approval.status === 'pending' && approval.to?.path.startsWith('/payroll/approvals/')) mineSteps.add('approval');
      add(approval);
    }
    const results = batchProgress.flatMap(row => [row.payslip, row.payment]).filter((step): step is PayrollMonthlyStep => !!step);
    if (results.length || full && purpose === 'formal') {
      const summary = batchSummary('results', results);
      if (summary.status === 'complete' && approvals.some(item => item.status !== 'complete')) {
        summary.status = 'waiting';
        summary.detail = '已批准批次已处理，其他批次等待审批';
      }
      if (summary.status === 'pending') mineSteps.add('results');
      add(summary);
    }
    const actionable = steps.find(row => mineSteps.has(row.key) && row.status === 'pending' && row.to)
      ?? steps.find(row => row.status === 'blocked' && row.to)
      ?? steps.find(row => row.status !== 'complete' && row.status !== 'waiting' && row.to
        && (row.status !== 'unavailable' || !['approval', 'results'].includes(row.key)));
    await this.recheck(subjectId, scope);
    return { subjectId, month, domain, purpose, roster: { ...summary, ...(confirmation ? { confirmation, personnelChanges } : {}),
      ...(roster && scope.canConfigure ? { suggestedCount: roster.suggestedCount, pendingCount: roster.pendingRows.length } : {}),
      scopeCoverage: scope.canConfigure ? 'all_candidates' : 'subject_only', canRead: scope.canReadRoster },
      steps, batchProgress, nextAction: actionable?.to ?? null, blockedReasons: steps.filter(row => row.status === 'blocked').map(row => row.detail), canReadRoster: scope.canReadRoster };
  }
  async roster(query: PayrollMonthlyRosterQueryDto, actor: AuthUser) {
    this.query(query.subjectId, query.month);
    const scope = await this.scope(query.subjectId, actor);
    if (!scope.canReadRoster) throw new ForbiddenException('当前职责仅可办理分配的审批或结果，不可查阅发薪候选名单');
    const pending = query.scope === 'pending';
    if (pending && !scope.canConfigure) throw new ForbiddenException('无权查看跨公司待核人员');
    const domain = await this.access.assertDomain(this.prisma, this.access.maintenancePurpose());
    const pageSize = query.pageSize ?? 20, requested = query.page ?? 1;
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 || !Number.isSafeInteger(requested) || requested < 1
      || query.scope !== undefined && !['company', 'pending'].includes(query.scope)
      || query.status !== undefined && !['included', 'unassigned', 'conflict', 'excluded', 'changes'].includes(query.status)) throw new BadRequestException('名单范围、分页或状态不正确');
    const reviewed = await readReviewedPayrollScopePolicies(this.prisma, undefined, domain);
    const current = await this.readRoster(query.subjectId, query.month, domain, scope, this.prisma, reviewed);
    const previousMonth = pending ? undefined : previousPayrollMonth(query.month);
    const prior = previousMonth ? await this.readRoster(query.subjectId, previousMonth, domain,
      { ...scope, canConfigure: false }, this.prisma, reviewed) : undefined;
    const rows = pending ? current.pendingRows : current.rows;
    const review = payrollRosterReview(query.subjectId, rows, prior?.rows ?? [], current.employments);
    const filtered = query.status === 'changes' ? review.changes
      : query.status ? review.rows.filter(row => row.status === query.status) : review.rows;
    const page = Math.min(requested, Math.max(1, Math.ceil(filtered.length / pageSize)));
    const confirmation = await this.rosterConfirmation(this.prisma, query.subjectId, query.month, domain, current, scope.canConfigure && !pending);
    await this.recheck(query.subjectId, scope);
    return { subjectId: query.subjectId, month: query.month, domain, sourceHash: current.sourceHash,
      scopeCoverage: scope.canConfigure ? 'all_candidates' as const : 'subject_only' as const,
      scope: pending ? 'pending' : 'company',
      ...(scope.canConfigure ? { pendingCount: current.pendingRows.length, suggestedCount: pending ? 0 : current.suggestedCount } : {}),
      summary: this.summary(rows), total: filtered.length, page, pageSize, canConfigure: scope.canConfigure,
      confirmation, changeCount: review.changes.length,
      personnelChanges: review.changes.filter(row => row.status === 'included' || row.status === 'removed' || row.status === 'excluded').length,
      rows: filtered.slice((page - 1) * pageSize, page * pageSize).map(({ relevantToSubject: _relevant, archiveSubjectId: _archive,
        handledElsewhere: _elsewhere, archiveConflict, ...row }) => ({ ...row,
        action: !scope.canConfigure || row.status === 'removed' || row.status === 'included' ? null
          : pending || archiveConflict ? this.link('/users', query.subjectId, query.month,
            archiveConflict ? '核对员工档案' : '查看员工档案', { employeeId: row.employeeId })
          : this.link('/payroll/standards', query.subjectId, query.month, '核对旧工资方案') })) };
  }

  async confirmRoster(input: PayrollMonthlyRosterConfirmDto, actor: AuthUser): Promise<RosterConfirmation> {
    const { subjectId, month, sourceHash } = input;
    this.query(subjectId, month);
    if (!/^[a-f0-9]{64}$/.test(sourceHash)) throw new BadRequestException('名单版本不正确，请刷新后重试');
    const scope = await this.scope(subjectId, actor);
    if (!scope.canConfigure) throw new ForbiddenException('当前权限不可确认本月发薪名单');
    try {
      return await this.prisma.$transaction(async tx => {
        const domain = await this.access.assertDomain(tx, this.access.maintenancePurpose());
        if (domain === 'formal' && actor.loginMode !== 'formal') throw new ForbiddenException('请使用正式账号确认发薪名单');
        if (domain === 'formal') await lockFormalPayrollScope(tx);
        await lockPayrollSubject(tx, subjectId, domain);
        await lockPayrollAuthorization(tx, subjectId);
        const currentActor = await tx.user.findFirst({ where: { id: actor.id, ...payrollParameterEligibleUser },
          select: { id: true, sysRole: true, isAssessorOnly: true, canViewAll: true, hrCapabilities: true } });
        if (!currentActor || !hasHrCapability(currentActor, 'employee_archive_edit')) throw new ForbiddenException('当前权限不可确认本月发薪名单');
        await this.access.assert(tx, currentActor, subjectId, 'payroll_edit');
        const current = await this.readRoster(subjectId, month, domain, scope, tx);
        if (current.sourceHash !== sourceHash) throw new ConflictException('名单或发薪归属已有变化，请重新核对后确认');
        const state = await this.rosterConfirmation(tx, subjectId, month, domain, current, true);
        if (state.state === 'confirmed') return state;
        if (!state.canConfirm) throw new ConflictException(state.reason ?? '当前名单不可确认');
        const event = await tx.payrollEvent.create({ data: { subjectId, actorId: currentActor.id, action: ROSTER_CONFIRMED,
          metadata: { domain, month, sourceHash, ruleIds: current.monthRuleIds, summary: this.summary(current.rows) } },
          select: { createdAt: true } });
        return { state: 'confirmed', canConfirm: false, confirmedAt: event.createdAt.toISOString(), reason: null };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException('名单或权限已有变化，请重新核对后确认');
      }
      throw error;
    }
  }

  private async rosterConfirmation(tx: Prisma.TransactionClient, subjectId: string, month: string, domain: PayrollDomain,
    roster: { sourceHash: string; rows: MonthlyRosterRow[] }, canConfigure: boolean): Promise<RosterConfirmation> {
    const record = await tx.payrollEvent.findFirst({ where: { subjectId, batchId: null, action: ROSTER_CONFIRMED,
      AND: [{ metadata: { path: ['domain'], equals: domain } }, { metadata: { path: ['month'], equals: month } }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { metadata: true, createdAt: true } });
    const confirmed = record && (record.metadata as { sourceHash?: string } | null)?.sourceHash === roster.sourceHash;
    const reason = roster.rows.some(row => row.relevantToSubject && ['unassigned', 'conflict'].includes(row.status))
      ? '请先核对本公司的人员归属或任职异常。'
      : !roster.rows.some(row => row.status === 'included') ? '本月无有效任职人员，请先核对员工档案。' : null;
    return { state: confirmed ? 'confirmed' : record ? 'changed' : 'pending', canConfirm: canConfigure && !confirmed && !reason,
      confirmedAt: record?.createdAt.toISOString() ?? null, reason };
  }

  private query(subjectId: string, month: string) {
    if (!isUUID(subjectId)) throw new BadRequestException('发薪公司标识不正确');
    payrollMonth(month);
  }
  private async currentAccess(actor: AuthUser) {
    const current = await this.prisma.user.findFirst({ where: { id: actor.id, ...payrollParameterEligibleUser },
      select: { id: true, name: true, deptId: true, sysRole: true, isAssessorOnly: true, canViewAll: true, hrCapabilities: true } });
    if (!current) throw new ForbiddenException('当前账号状态或办理资格已失效');
    return { current, access: await this.access.getAccess(current) };
  }
  private async scope(subjectId: string, actor: AuthUser): Promise<Scope> {
    const { current, access } = await this.currentAccess(actor);
    const grant = access.enabled && access.subjects.find(row => row.id === subjectId);
    if (!grant || !grant.capabilities.length) throw new ForbiddenException('没有该发薪公司的薪酬办理权限');
    const canConfigure = grant.capabilities.includes('payroll_edit') && hasHrCapability(current, 'employee_archive_edit');
    const canReadRoster = canReadMonthlyRoster(grant.capabilities);
    const configurableIds = canConfigure ? access.subjects.filter(row => row.capabilities.includes('payroll_edit')).map(row => row.id).sort() : [];
    return { actor: current, capabilities: grant.capabilities, canConfigure, canReadRoster, configurableIds,
      signature: payrollHash({ capabilities: [...grant.capabilities].sort(), canConfigure, configurableIds }) };
  }
  private async recheck(subjectId: string, prior: Scope) {
    if ((await this.scope(subjectId, prior.actor)).signature !== prior.signature) throw new ForbiddenException('薪酬或人员范围权限已变化，请重新读取');
  }
  private async readRoster(subjectId: string, month: string, domain: PayrollDomain, scope: Scope, tx: Prisma.TransactionClient = this.prisma,
    reviewed?: Awaited<ReturnType<typeof readReviewedPayrollScopePolicies>>) {
    const { rows, pendingRows, employments, policies: ownPolicies, releases } =
      await readArchivePayrollRosterSource(tx, subjectId, month, domain, scope.canConfigure, reviewed);
    const {start, end} = payrollMonth(month);
    const monthRuleIds = ownPolicies.filter(row => row.effectiveFrom <= end && (!row.effectiveTo || row.effectiveTo >= start))
      .map(row => row.id).sort();
    const ownRows = rows.filter(row => row.relevantToSubject || row.status === 'included' || row.status === 'excluded')
      .map(({ employeeId, status, assignmentSource, workDates }) => ({ employeeId, status, assignmentSource, workDates }))
      .sort((a, b) => a.employeeId.localeCompare(b.employeeId));
    const ownPeople = new Set(ownRows.map(row => row.employeeId));
    const ownEmployments = employments.filter(row => ownPeople.has(row.userId))
      .map(({ id, userId, contractSubjectId, effectiveFrom, effectiveTo, entryDate, leaveDate, employeeStatus }) =>
        ({ id, userId, contractSubjectId, effectiveFrom, effectiveTo, entryDate, leaveDate, employeeStatus }));
    return { rows, pendingRows, suggestedCount: 0,
      policies: ownPolicies, releases, employments, monthRuleIds,
      sourceHash: payrollHash({ subjectId, month, monthRuleIds, rows: ownRows, employments: ownEmployments }) };
  }
  private summary(rows: MonthlyRosterRow[]): Summary {
    return rows.reduce((summary, row) => { summary[row.status]++; return summary; }, { included: 0, unassigned: 0, conflict: 0, excluded: 0 });
  }
  private link(path: string, subjectId: string, month: string, label: string, extra: Record<string, string> = {}): PayrollMonthlyLink {
    return { path, query: { subjectId, month, ...extra }, label };
  }
}
