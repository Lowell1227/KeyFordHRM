import { BadRequestException, ConflictException, ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { PayrollAccessService } from './payroll-access.service';
import { PayrollMonthlyQueryDto, PayrollMonthlyRosterConfirmDto, PayrollMonthlyRosterQueryDto } from './dto/payroll-monthly.dto';
import { AuthUser } from '@/common/types/auth.types';
import { isUUID } from 'class-validator';
import { hasHrCapability } from '@/auth/hr-capabilities';
import { PayrollCapability } from './payroll-access';
import { PayrollDomain } from './payroll-contracts';
import { payrollParameterEligibleUser } from './payroll-parameter-access';
import { lockPayrollAuthorization, lockPayrollSubject, payrollHash, payrollMonth } from './payroll-transaction';
import { MonthlyRosterRow, projectPayrollMonthlyRoster } from './payroll-monthly-roster';
import { lockFormalPayrollScope, normalizePayrollEmployeeScope, payrollEmployeeWhere, payrollScopeSources, readPayrollScopeEmployments, readReviewedPayrollScopePolicies } from './payroll-employment-scope';
import { effectivePayrollParameters } from './payroll-parameter-timeline';
import { payrollParameterDefinition } from './payroll-parameter-definition';
import { payrollParameterReviewerWhere } from './payroll-parameter-access';
import { PayrollPolicyConfig } from './payroll-contracts';
import { parsePayrollReadinessRecord } from './dto/payroll-readiness.dto';
import { PayrollReadinessService } from './payroll-readiness.service';
import { assertPayrollNetShape } from './payroll-net';
import { PayrollAttendanceWindowService } from './payroll-attendance-window.service';
import { payrollRosterReview, previousPayrollMonth } from './payroll-roster-review';

export type PayrollMonthlyLink = { path: string; query: Record<string, string>; label: string };
type Scope = { actor: AuthUser; capabilities: PayrollCapability[]; canConfigure: boolean; canReadRoster: boolean; signature: string; configurableIds: string[] };
type Summary = Record<'included' | 'unassigned' | 'conflict' | 'excluded', number>;
type RosterConfirmation = { state: 'pending' | 'confirmed' | 'changed'; canConfirm: boolean; confirmedAt: string | null; reason: string | null };
const ROSTER_CONFIRMED = 'monthly_roster_confirmed';
export type PayrollMonthlyStep = { key: string; label: string; status: 'complete' | 'pending' | 'blocked' | 'waiting' | 'unavailable';
  count: number | null; detail: string; handler: string | null; to: PayrollMonthlyLink | null };

@Injectable()
export class PayrollMonthlyService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService,
    private readonly readinessService: PayrollReadinessService,
    @Optional() private readonly windows?: PayrollAttendanceWindowService) {}
  async board(query: PayrollMonthlyQueryDto, actor: AuthUser): Promise<{
    subjectId: string; month: string; domain: PayrollDomain; purpose: 'reconciliation' | 'formal' | 'validation';
    roster: { included: number | null; unassigned: number | null; conflict: number | null; excluded: number | null;
      scopeCoverage: 'all_candidates' | 'subject_only'; canRead: boolean; suggestedCount?: number; pendingCount?: number };
    steps: PayrollMonthlyStep[]; nextAction: PayrollMonthlyLink | null; blockedReasons: string[]; canReadRoster: boolean;
  }> {
    this.query(query.subjectId, query.month);
    const scope = await this.scope(query.subjectId, actor), { subjectId, month } = query;
    const domain = await this.access.assertDomain(this.prisma, this.access.maintenancePurpose());
    const has = (cap: PayrollCapability) => scope.capabilities.includes(cap);
    const full = has('payroll_edit') || has('payroll_view'), canAttendance = has('attendance_edit') || has('attendance_seal');
    const canParameters = has('payroll_edit') || has('payroll_parameter_review');
    const roster = scope.canReadRoster ? await this.readRoster(subjectId, month, domain, scope) : null;
    const summary = roster ? this.summary(roster.rows) : { included: null, unassigned: null, conflict: null, excluded: null };
    const people = roster?.rows.filter(row => row.workDates.length && row.status !== 'conflict') ?? [];
    const canBatches = full || has('payroll_review') || has('payroll_approve') || has('payroll_export') || has('payroll_settle');
    const batches = canBatches ? await this.prisma.payrollBatch.findMany({ where: { subjectId, month,
      purpose: { in: domain === 'formal' ? ['formal', 'reconciliation'] : ['trial', 'validation'] },
      ...(!full ? { purpose: domain === 'formal' ? 'formal' : { in: ['trial', 'validation'] }, versions: { some: {
        OR: [{ approvalPath: { has: scope.actor.id } }, ...((has('payroll_export') || has('payroll_settle')) ? [{ status: 'approved' }] : [])],
      } } } : {}) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, purpose: true, status: true, createdById: true, versions: { orderBy: { version: 'desc' }, take: 1,
        select: { id: true, status: true, payDate: true, netSnapshot: full, approvalPath: true, approvalStep: true, reviewerCount: true, submittedById: true, issues: full } } } }) : [];
    const visibleBatches = full ? batches : batches.filter(row => {
      const version = row.versions[0];
      return version && (version.approvalPath.includes(scope.actor.id) || version.status === 'approved' && (has('payroll_export') || has('payroll_settle')));
    });
    const batch = visibleBatches.find(row => !['voided', 'closed'].includes(row.status)) ?? visibleBatches[0];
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
          : pending ? `档案匹配 ${pending} 人，待核对发薪归属。审核通过后纳入名单。` : summary.included ? `已审范围${summary.included}人，明确排除${summary.excluded}人` : '尚无已审有效发薪人员',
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
      let missing = 0;
      for (const person of people) {
        const structures = new Set<string>();
        const complete = person.workDates.every(day => {
          const at = new Date(`${day}T00:00:00.000Z`);
          const ownStandards = effectivePayrollParameters(approved.filter(row => row.employeeId === person.employeeId), standardLinks, at);
          const rules = effectivePayrollParameters(roster.policies, ruleLinks, at);
          if (ownStandards.length !== 1 || rules.length !== 1 || ownStandards[0].fixedMonthly === null) return false;
          const standard = ownStandards[0], config = rules[0].config as unknown as PayrollPolicyConfig;
          const manual = config.performance?.[month];
          const amount = manual?.sourceKind === 'manual' ? manual.manualAmounts?.[person.employeeId] : undefined;
          if (standard.performanceMode) structures.add(standard.performanceMode);
          if (standard.performanceMode === 'none' || standard.performanceMode === 'included_fixed') return amount === undefined;
          return standard.performanceMode === 'additional' && typeof amount === 'string' && /^\d{1,12}(\.\d{1,2})?$/.test(amount)
            && Boolean(manual?.evidenceRef?.trim());
        });
        if (!complete || structures.has('included_fixed') && structures.has('additional')) missing++;
      }
      add({ key: 'standards', label: '工资与人工绩效', status: missing || !people.length ? 'blocked' : 'complete', count: missing,
        detail: !people.length ? '先确认本月人员范围' : missing ? `${missing}人工资标准或人工绩效尚未完成主管审核` : `${people.length}人资料已按有效日期核对`,
        handler: missing || !people.length ? '工资经办人 / 资料主管' : null,
        to: has('payroll_edit') ? link('/payroll/standards', '维护工资资料') : null });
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
      const expected = people.flatMap(row => row.workDates.map(day => `${row.employeeId}:${day}`));
      const coverage = new Set(payload?.sync?.coverage?.filter(row => row.complete).map(row => `${row.employeeId}:${row.workDate}`));
      const missing = expected.filter(key => !coverage.has(key)).length;
      const complete = !!expected.length && !missing && payload?.sync?.complete === true && Array.isArray(payload.issues) && !payload.issues.length
        && payload.sync.coverage?.length === expected.length && coverage.size === expected.length;
      const sealed = complete && attendance?.status === 'sealed' && attendance.sealedHash === payrollHash({ sourceHash: attendance.sourceHash, review: attendance.review });
      const window = this.windows ? await this.windows.read(subjectId, month, scope.actor) : null;
      const cutoff = window?.sealed && !window.originSnapshotId ? '补卡与封账截止：历史时点待核实'
        : window?.cutoffAt ? `补卡与封账截止：${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(window.cutoffAt))}（北京时间）`
        : window ? `补卡与封账截止：${window.sealed ? '历史时点待核实' : '待设置具体时刻'}` : '';
      const detail = !expected.length ? '先确认本月已审人员、日历及身份绑定'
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
      try { assertPayrollNetShape(version?.netSnapshot); netReady = true; }
      catch (error) { if (!(error instanceof ConflictException)) throw error; }
      const calculated = netReady && !!version && ['calculated', 'pending', 'approved'].includes(version.status)
        && Array.isArray(version.issues) && !version.issues.length && !!version.payDate;
      add({ key: 'calculation', label: purpose === 'reconciliation' ? '历史税后试算' : '工资核算', status: calculated ? 'complete' : 'pending', count: calculated ? 0 : null,
        detail: calculated ? '已有核算版本；办理时仍会重新校验来源有效性' : '核对已审资料和已封账考勤后计算税后实发',
        handler: calculated ? null : '工资经办人', to: link(batch ? `/payroll/batches/${batch.id}` : '/payroll/batches', batch ? '查看核算版本' : '建立核算批次', { purpose }) });
      if (!people.length) {
        add({ key: 'deductions', label: '扣缴与累计期初', status: 'blocked', count: null, detail: '先确认本月已审核人员范围，再核对扣缴及累计期初',
          handler: '工资经办人', to: has('payroll_edit') ? link('/payroll/monthly', '核对发薪范围', { stage: 'prepare', panel: 'roster' }) : null });
      } else if (!version?.payDate) {
        add({ key: 'deductions', label: '扣缴与累计期初', status: 'pending', count: null, detail: '先核实实际发放日，再维护对应扣缴及期初资料',
          handler: '工资经办人 / 财务', to: has('payroll_edit') ? link('/payroll/deductions', '维护扣缴资料') : null });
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
    const pendingBatch = visibleBatches.find(row => {
      const version = row.versions[0];
      return row.purpose !== 'reconciliation' && version?.status === 'pending' && version.approvalPath[version.approvalStep] === scope.actor.id
        && (version.approvalStep < version.reviewerCount ? has('payroll_review') : has('payroll_approve'));
    });
    if (pendingBatch) {
      mineSteps.add('approval');
      add({ key: 'approval', label: '工资审批', status: 'pending', count: 1, detail: '当前工资节点待我办理', handler: scope.actor.name,
        to: link(`/payroll/approvals/${pendingBatch.id}`, '办理工资审批') });
    }
    else if (full && purpose === 'formal') {
      const version = batch?.versions[0], pending = version?.status === 'pending';
      const approved = version?.status === 'approved' && ['approved', 'closed'].includes(batch?.status ?? '');
      const handlerId = pending ? version.approvalPath[version.approvalStep] : null;
      const handler = handlerId ? await this.prisma.user.findFirst({ where: { id: handlerId, ...payrollParameterEligibleUser }, select: { name: true } }) : null;
      add({ key: 'approval', label: '工资审批', status: approved ? 'complete' : pending ? 'waiting' : 'pending', count: pending ? 1 : approved ? 0 : null,
        detail: approved ? '当前工资版本已完成工资审批' : pending ? '等待当前指定的工资办理人' : '核算完成后由经办人明确提交',
        handler: handler?.name ?? (approved ? null : '工资经办人'), to: batch ? link(`/payroll/batches/${batch.id}`, '查看工资流程') : null });
    }
    const finalCapability = has('payroll_export') || has('payroll_settle');
    const approvedResults = visibleBatches.filter(row => row.purpose === (domain === 'formal' ? 'formal' : 'validation')
      && row.versions[0]?.status === 'approved' && ['approved', 'closed'].includes(row.status));
    const resultBatch = approvedResults.find(row => row.status === 'approved') ?? approvedResults[0];
    if (full && purpose === 'formal' || (full || finalCapability) && resultBatch) {
      const approved = resultBatch?.versions[0]?.status === 'approved' && ['approved', 'closed'].includes(resultBatch.status);
      const closed = approved && resultBatch?.status === 'closed';
      if (approved && !closed && finalCapability) mineSteps.add('results');
      add({ key: 'results', label: '工资结果与实发', status: closed ? 'complete' : approved ? 'pending' : 'waiting', count: null,
        detail: closed ? '本批已办结，可查发放记录' : approved ? '工资已批准，请查看工资表、付款登记和工资条状态' : '等待工资审批通过',
        handler: approved && !closed ? finalCapability ? scope.actor.name : '有结果办理权限的经办人' : null,
        to: approved && (has('payroll_view') || finalCapability) && resultBatch ? link(`/payroll/results/${resultBatch.id}`, '查看发放进度') : null });
    }
    const actionable = steps.find(row => mineSteps.has(row.key) && row.status === 'pending' && row.to)
      ?? steps.find(row => row.status === 'blocked' && row.to)
      ?? steps.find(row => row.status !== 'complete' && row.status !== 'waiting' && row.to);
    await this.recheck(subjectId, scope);
    return { subjectId, month, domain, purpose, roster: { ...summary,
      ...(roster && scope.canConfigure ? { suggestedCount: roster.suggestedCount, pendingCount: roster.pendingRows.length } : {}),
      scopeCoverage: scope.canConfigure ? 'all_candidates' : 'subject_only', canRead: scope.canReadRoster },
      steps, nextAction: actionable?.to ?? null, blockedReasons: steps.filter(row => row.status === 'blocked').map(row => row.detail), canReadRoster: scope.canReadRoster };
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
    const review = payrollRosterReview(query.month, rows, prior?.rows ?? [], current.employments, prior?.employments ?? []);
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
      rows: filtered.slice((page - 1) * pageSize, page * pageSize).map(({ relevantToSubject: _relevant, archiveSubjectId: _archive,
        handledElsewhere: _elsewhere, archiveConflict, ...row }) => ({ ...row,
        reason: row.suggestedByArchive ? '任职公司与发薪公司一致，审核通过后纳入名单。' : row.reason,
        action: !scope.canConfigure || row.status === 'removed' ? null
          : pending || archiveConflict ? this.link('/users', query.subjectId, query.month,
            archiveConflict ? '核对员工档案' : '查看员工档案', { employeeId: row.employeeId })
          : this.link('/payroll/standards', query.subjectId, query.month, '维护发薪范围') })) };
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
      : !roster.rows.some(row => row.status === 'included') ? '本月尚无已审核的发薪名单，请先维护发薪归属并送审。' : null;
    return { state: confirmed ? 'confirmed' : record ? 'changed' : 'pending', canConfirm: canConfigure && !confirmed && !reason,
      confirmedAt: record?.createdAt.toISOString() ?? null, reason };
  }

  private query(subjectId: string, month: string) {
    if (!isUUID(subjectId)) throw new BadRequestException('发薪公司标识不正确');
    payrollMonth(month);
  }
  private async scope(subjectId: string, actor: AuthUser): Promise<Scope> {
    const current = await this.prisma.user.findFirst({ where: { id: actor.id, ...payrollParameterEligibleUser },
      select: { id: true, name: true, deptId: true, sysRole: true, isAssessorOnly: true, canViewAll: true, hrCapabilities: true } });
    if (!current) throw new ForbiddenException('当前账号状态或办理资格已失效');
    const access = await this.access.getAccess(current);
    const grant = access.enabled && access.subjects.find(row => row.id === subjectId);
    if (!grant || !grant.capabilities.length) throw new ForbiddenException('没有该发薪公司的薪酬办理权限');
    const canConfigure = grant.capabilities.includes('payroll_edit') && hasHrCapability(current, 'employee_archive_edit');
    const canReadRoster = grant.capabilities.some(value => ['payroll_edit', 'payroll_view', 'attendance_edit', 'attendance_seal', 'payroll_settle'].includes(value));
    const configurableIds = canConfigure ? access.subjects.filter(row => row.capabilities.includes('payroll_edit')).map(row => row.id).sort() : [];
    return { actor: current, capabilities: grant.capabilities, canConfigure, canReadRoster, configurableIds,
      signature: payrollHash({ capabilities: [...grant.capabilities].sort(), canConfigure, configurableIds }) };
  }
  private async recheck(subjectId: string, prior: Scope) {
    if ((await this.scope(subjectId, prior.actor)).signature !== prior.signature) throw new ForbiddenException('薪酬或人员范围权限已变化，请重新读取');
  }
  private async readRoster(subjectId: string, month: string, domain: PayrollDomain, scope: Scope, tx: Prisma.TransactionClient = this.prisma,
    reviewed?: Awaited<ReturnType<typeof readReviewedPayrollScopePolicies>>) {
    const { policies, releases } = reviewed ?? await readReviewedPayrollScopePolicies(tx, undefined, domain);
    const ownScopes = policies.filter(row => row.subjectId === subjectId).flatMap(row => {
      const value = (row.config as { employeeScope?: unknown } | null)?.employeeScope;
      return value ? [normalizePayrollEmployeeScope(value)] : [];
    });
    const ids = [...new Set(ownScopes.flatMap(row => [...row.employeeIds, ...(row.excludedEmployeeIds ?? [])]))];
    let employments: Awaited<ReturnType<typeof readPayrollScopeEmployments>>;
    if (scope.canConfigure) employments = await readPayrollScopeEmployments(tx, month, undefined, undefined, domain);
    else {
      const sources = [...payrollScopeSources(ownScopes), ...(ids.length ? [{ userId: { in: ids } }] : [])];
      const candidates = sources.length ? await readPayrollScopeEmployments(tx, month, undefined, sources, domain) : [];
      const candidatesIds = [...new Set([...ids, ...candidates.map(row => row.userId)])];
      employments = candidatesIds.length ? await readPayrollScopeEmployments(tx, month, candidatesIds, undefined, domain) : [];
    }
    const people = ids.length ? await tx.user.findMany({ where: { id: { in: ids }, ...payrollEmployeeWhere(domain) }, select: { id: true, name: true, employeeNo: true } }) : [];
    const candidates = projectPayrollMonthlyRoster({ subjectId, month, includeUnassigned: scope.canConfigure, policies, releases, employments, people });
    const rows = candidates.filter(row => row.relevantToSubject || row.suggestedByArchive || row.status === 'included' || row.status === 'excluded');
    const pendingRows = scope.canConfigure ? candidates.filter(row => !row.relevantToSubject && !row.handledElsewhere
      && (row.status === 'unassigned' || row.status === 'conflict')
      && (!row.archiveSubjectId || !scope.configurableIds.includes(row.archiveSubjectId))) : [];
    const ownPolicies = policies.filter(row => row.subjectId === subjectId);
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
    return { rows, pendingRows, suggestedCount: rows.filter(row => row.suggestedByArchive).length,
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
