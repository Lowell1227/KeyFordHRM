import { assertCurrentModuleCapability } from '@/auth/current-module-capability';
import { Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AccountType, CycleStatus, CycleType, Prisma, ScoringFrequency, SysRole, UserStatus } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { ERROR_CODE } from '@/common/constants/error-codes';
import { AuthUser } from '@/common/types/auth.types';
import { PaginationDto, paginated } from '@/common/dto/pagination.dto';
import { CreateCycleDto } from './dto/create-cycle.dto';
import { UpdateCycleDto } from './dto/update-cycle.dto';
import { UpdateDeadlinesDto } from './dto/update-deadlines.dto';
import { CycleQueryDto, CycleStatusGroup } from './dto/cycle-query.dto';
import type { CycleNotificationMode } from './dto/update-cycle-notification-mode.dto';
import type { ReviewCycleDto } from './dto/review-cycle.dto';
import { hasHrCapability } from '@/auth/hr-capabilities';
import { CycleScheduleService, NormalizedCycleSchedulePlan } from './cycle-schedule.service';
import { businessDateKey, canonicalDateOnly, normalizeScoringFrequency } from './cycle-scoring-plan';
import type { PerformanceCycleContext } from './tracking-context.types';
import { NotificationsService } from '@/notifications/notifications.service';
import { ParticipantCandidateQueryDto } from './dto/participant-candidate-query.dto';
import { ParticipantPreviewDto } from './dto/participant-preview.dto';
import { CURRENT_WORKER_STATUSES } from '@/common/personnel/current-worker';
import { assertCycleOperator, cycleOperatorWhere, isGlobalCycleOperator } from './cycle-operator-scope';
import { canTerminateCycle } from './cycle-termination.service';
import { canDeleteCycle } from './cycle-deletion.service';

const DEADLINE_FIELDS = [
  'deadlineIndicatorSetting',
  'deadlineIndicatorConfirm',
  'deadlineSelfEval',
  'deadlineManagerScore',
  'deadlineHrCalibration',
  'deadlineApproval',
  'deadlinePublish',
] as const;

type DeadlineField = (typeof DEADLINE_FIELDS)[number];

const CYCLE_STATUS_GROUPS: Record<CycleStatusGroup, CycleStatus[]> = {
  [CycleStatusGroup.attention]: [CycleStatus.draft, CycleStatus.scheduled, CycleStatus.launch_blocked],
  [CycleStatusGroup.active]: [
    CycleStatus.indicator_setting,
    CycleStatus.self_eval,
    CycleStatus.manager_score,
    CycleStatus.hr_calibration,
    CycleStatus.approval,
    CycleStatus.published,
    CycleStatus.appeal,
  ],
  [CycleStatusGroup.finished]: [CycleStatus.closed],
};

const CYCLE_PLAN_INCLUDE = {
  periodSchedules: { orderBy: { sequence: 'asc' as const } },
  companyFinalApprover: { select: { id: true, name: true } },
};

type ParticipantRecordDisposition = 'active' | 'cycle_exempt' | 'top_leader_exempt';

interface FrozenLaunchParticipant {
  employeeId: string;
  employeeName: string;
  deptId: string | null;
  deptName: string | null;
  managerId: string | null;
  managerName: string | null;
  deptHeadId: string | null;
  deptHeadName: string | null;
  approverId: string | null;
  approverName: string | null;
  participantDisposition: ParticipantRecordDisposition;
  isExempt: boolean;
  exemptReason: string | null;
}

@Injectable()
export class CyclesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly cycleScheduleService: CycleScheduleService = new CycleScheduleService(),
  ) {}

  /** Cycle editors may identify participants without gaining employee archive access. */
  async findParticipantCandidates(dto: ParticipantCandidateQueryDto) {
    const keyword = dto.keyword?.trim();
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      accountType: AccountType.employee,
      isAssessorOnly: false,
      status: { in: [UserStatus.active, UserStatus.probation] },
      ...(dto.ids && { id: { in: dto.ids } }),
      ...(keyword && { OR: [
        { name: { contains: keyword, mode: 'insensitive' as const } },
        { employeeNo: { contains: keyword, mode: 'insensitive' as const } },
      ] }),
    };
    const [total, users] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip: dto.skip,
        take: dto.take,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, employeeNo: true, deptId: true, position: true, dept: { select: { name: true } } },
      }),
    ]);
    return paginated(users.map((user) => ({
      id: user.id, name: user.name, employeeNo: user.employeeNo,
      deptId: user.deptId, deptName: user.dept?.name ?? null, position: user.position,
    })), total, dto);
  }

  /** Resolve the active/probation employees represented by the current scope draft. */
  async previewParticipants(dto: ParticipantPreviewDto) {
    const departmentIds = this.normalizeIdSet(dto.departmentIds);
    const userIds = this.normalizeIdSet(dto.userIds);
    const excludedDepartmentIds = this.normalizeIdSet(dto.excludedDepartmentIds);
    const excludedUserIds = this.normalizeIdSet(dto.excludedUserIds);
    const keyword = dto.keyword?.trim();

    if (dto.scope === 'custom' && departmentIds.length === 0 && userIds.length === 0) {
      return { ...paginated([], 0, dto), departmentCount: 0 };
    }

    const excludedClauses: Prisma.UserWhereInput[] = [
      ...(excludedDepartmentIds.length > 0 ? [{ deptId: { in: excludedDepartmentIds } }] : []),
      ...(excludedUserIds.length > 0 ? [{ id: { in: excludedUserIds } }] : []),
    ];
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      accountType: AccountType.employee,
      isAssessorOnly: false,
      status: { in: [UserStatus.active, UserStatus.probation] },
      ...(dto.scope === 'custom' ? { OR: [
        ...(departmentIds.length > 0 ? [{ deptId: { in: departmentIds } }] : []),
        ...(userIds.length > 0 ? [{ id: { in: userIds } }] : []),
      ] } : {}),
      ...(excludedClauses.length === 1 ? { NOT: excludedClauses[0] } : {}),
      ...(excludedClauses.length > 1 ? { NOT: { OR: excludedClauses } } : {}),
      ...(keyword ? { AND: [{ OR: [
        { name: { contains: keyword, mode: 'insensitive' as const } },
        { employeeNo: { contains: keyword, mode: 'insensitive' as const } },
      ] }] } : {}),
    };

    const [total, users, representedDepartments] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip: dto.skip,
        take: dto.take,
        orderBy: [{ dept: { sortOrder: 'asc' } }, { name: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          name: true,
          employeeNo: true,
          deptId: true,
          position: true,
          dept: { select: { name: true } },
        },
      }),
      this.prisma.user.findMany({
        where,
        distinct: ['deptId'],
        select: { deptId: true },
      }),
    ]);
    const items = users.map((user) => ({
      id: user.id,
      name: user.name,
      employeeNo: user.employeeNo,
      deptId: user.deptId,
      deptName: user.dept?.name ?? null,
      position: user.position,
    }));
    return {
      ...paginated(items, total, dto),
      departmentCount: representedDepartments.filter((item) => item.deptId).length,
    };
  }

  /** POST /cycles — 创建考核周期。 */
  async create(dto: CreateCycleDto, user: AuthUser) {
    const startDate = canonicalDateOnly(dto.startDate);
    const endDate = canonicalDateOnly(dto.endDate);
    const goalSettingOpenAt = dto.goalSettingOpenAt ?? this.addDays(startDate, -10);
    const selfEvalOpenAt = dto.selfEvalOpenAt ?? this.addDays(endDate, 1);
    this.validateCyclePeriod(startDate, endDate);
    const hrOwnerId = await this.resolveHrOwnerId(dto.hrOwnerId, user);
    const workflowVersion = dto.workflowVersion ?? 1;
    const reviewerId = workflowVersion === 1
      ? await this.resolveReviewerId(dto.reviewerId)
      : null;
    const schedulePlan = workflowVersion === 2
      ? this.normalizeSchedulePlan({
          type: dto.type,
          startDate,
          endDate,
          scoringFrequency: dto.scoringFrequency,
          goalSettingOpenAt,
          deadlineIndicatorSetting: dto.deadlineIndicatorSetting,
          deadlineIndicatorConfirm: dto.deadlineIndicatorConfirm,
          deadlineHrCalibration: dto.deadlineHrCalibration,
          deadlineApproval: dto.deadlineApproval,
          deadlinePublish: dto.deadlinePublish,
          schedules: dto.periodSchedules,
        })
      : null;
    const scoringFrequency = schedulePlan?.scoringFrequency ?? ScoringFrequency.cycle;

    return this.prisma.$transaction(async (tx) => {
      const currentActor = await assertCurrentModuleCapability(tx, user, 'cycle_plan_edit');
      user = { ...user, ...currentActor };
      const companyFinalApproverId = workflowVersion === 2
        ? await this.resolveCompanyFinalApproverId(tx)
        : null;
      const data: Prisma.AssessmentCycleCreateInput = {
        name: dto.name,
        type: dto.type,
        startDate,
        endDate,
        goalSettingOpenAt,
        selfEvalOpenAt,
        workflowVersion,
        goalWorkflowVersion: 2,
        scoringFrequency,
        ...(companyFinalApproverId && {
          companyFinalApprover: { connect: { id: companyFinalApproverId } },
        }),
        ...(schedulePlan && {
          periodSchedules: { create: schedulePlan.schedules.map((schedule) => this.scheduleCreateData(schedule)) },
        }),
        ...(reviewerId && { reviewer: { connect: { id: reviewerId } } }),
        reviewStatus: 'pending',
        monthlyFollowUpRequired: workflowVersion === 2
          ? this.monthlyReviewEnabled(dto.type, scoringFrequency)
          : ['quarterly', 'semiannual', 'annual'].includes(dto.type)
            ? Boolean(dto.monthlyFollowUpRequired)
            : false,
        participantDeptIds: dto.participantDeptIds ?? [],
        participantUserIds: dto.participantUserIds ?? [],
        explicitExemptDeptIds: dto.explicitExemptDeptIds ?? [],
        explicitExemptUserIds: dto.explicitExemptUserIds ?? [],
        notificationMode: dto.notificationMode ?? 'off',
        status: 'draft',
        creator: { connect: { id: user.id } },
        hrOwner: { connect: { id: hrOwnerId } },
        ...(dto.deadlineIndicatorSetting && { deadlineIndicatorSetting: dto.deadlineIndicatorSetting }),
        ...(dto.deadlineIndicatorConfirm && { deadlineIndicatorConfirm: dto.deadlineIndicatorConfirm }),
        ...(dto.deadlineSelfEval && { deadlineSelfEval: dto.deadlineSelfEval }),
        ...(dto.deadlineManagerScore && { deadlineManagerScore: dto.deadlineManagerScore }),
        ...(dto.deadlineHrCalibration && { deadlineHrCalibration: dto.deadlineHrCalibration }),
        ...(dto.deadlineApproval && { deadlineApproval: dto.deadlineApproval }),
        ...(dto.deadlinePublish && { deadlinePublish: dto.deadlinePublish }),
        ...(dto.publishVisibleFields && { publishVisibleFields: dto.publishVisibleFields }),
        gradeAMaxRatio: new Prisma.Decimal(dto.gradeAMaxRatio ?? 0.2),
        gradeBMaxRatio: new Prisma.Decimal(dto.gradeBMaxRatio ?? 0.4),
        gradeCMaxRatio: new Prisma.Decimal(dto.gradeCMaxRatio ?? 0.3),
        gradeDMaxRatio: new Prisma.Decimal(dto.gradeDMaxRatio ?? 0.1),
      };
      const cycle = await tx.assessmentCycle.create({ data, include: CYCLE_PLAN_INCLUDE });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'cycle_created',
          entityType: 'assessment_cycle',
          entityId: cycle.id,
          newValue: { name: dto.name, type: dto.type, status: 'draft' },
        },
      });
      return this.withPlanFields(cycle, schedulePlan?.warnings ?? []);
    });
  }

  /** PATCH /cycles/:id/notification-mode — 开放前可调整钉钉通知策略。 */
  async updateNotificationMode(id: string, notificationMode: CycleNotificationMode, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM assessment_cycles WHERE id=${id}::uuid FOR UPDATE`;
      const currentActor = await assertCurrentModuleCapability(tx, user, 'cycle_plan_edit');
      user = { ...user, ...currentActor };
      const cycle = await tx.assessmentCycle.findUnique({ where: { id } });
      if (!cycle) {
        throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核周期不存在' });
      }
      assertCycleOperator(user, cycle);
      const editableStatuses: CycleStatus[] = [CycleStatus.draft, CycleStatus.scheduled, CycleStatus.launch_blocked];
      if (!editableStatuses.includes(cycle.status)) {
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: '周期正式开放后不能修改通知策略',
        });
      }

      const write = await tx.assessmentCycle.updateMany({
        where: { id, status: cycle.status },
        data: { notificationMode },
      });
      if (write.count !== 1) {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '周期状态已变化，请刷新后重试' });
      }
      const updated = await tx.assessmentCycle.findUniqueOrThrow({ where: { id } });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'cycle_notification_mode_updated',
          entityType: 'assessment_cycle',
          entityId: id,
          oldValue: { notificationMode: cycle.notificationMode },
          newValue: { notificationMode },
        },
      });
      return updated;
    });
  }

  /** DELETE /cycles/:id — 仅允许删除尚未预约或开放的草稿周期。 */
  async remove(id: string, user: AuthUser): Promise<{ id: string }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM assessment_cycles WHERE id=${id}::uuid FOR UPDATE`;
      const cycle = await tx.assessmentCycle.findUnique({ where: { id } });
      if (!cycle) {
        throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核周期不存在' });
      }
      const actor = await assertCurrentModuleCapability(tx, user, 'cycle_plan_edit');
      assertCycleOperator({ ...user, ...actor }, cycle);
      if (cycle.deletedAt) throw new ConflictException('本周期已删除，历史记录保留');
      if (cycle.status !== CycleStatus.draft) {
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: '仅草稿状态的周期可以删除',
        });
      }
      if (cycle.openedAt || await tx.assessmentTask.count({ where: { cycleId: id } })) {
        throw new ConflictException('草稿存在实际任务或已发起，请核查后再处理');
      }
      const deleted = await tx.assessmentCycle.updateMany({
        where: { id, status: CycleStatus.draft, deletedAt: null },
        data: { deletedAt: new Date(), deletedById: actor.id, deletionReason: '删除草稿周期', deletionVersion: 1 },
      });
      if (deleted.count !== 1) {
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: '周期状态已变化，请刷新后重试',
        });
      }

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'cycle_draft_deleted',
          entityType: 'assessment_cycle',
          entityId: cycle.id,
          oldValue: {
            name: cycle.name,
            type: cycle.type,
            status: cycle.status,
          },
        },
      });
      return { id: cycle.id };
    });
  }

  /** PATCH /cycles/:id — 仅允许修改草稿周期的完整计划。 */
  async updateDraft(id: string, dto: UpdateCycleDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM assessment_cycles WHERE id=${id}::uuid FOR UPDATE`;
      const currentActor = await assertCurrentModuleCapability(tx, user, 'cycle_plan_edit');
      user = { ...user, ...currentActor };
      const cycle = await tx.assessmentCycle.findUnique({
        where: { id },
        include: CYCLE_PLAN_INCLUDE,
      });
      if (!cycle) {
        throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核周期不存在' });
      }
      assertCycleOperator(user, cycle);
      if (cycle.status !== CycleStatus.draft) {
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: '仅草稿状态的周期可以编辑完整计划',
        });
      }
      if (dto.expectedPlanVersion !== cycle.planVersion) {
        throw this.stalePlanConflict();
      }

      const goalSettingOpenAt = dto.goalSettingOpenAt ?? cycle.goalSettingOpenAt;
      const selfEvalOpenAt = dto.selfEvalOpenAt ?? cycle.selfEvalOpenAt;
      const startDate = canonicalDateOnly(dto.startDate ?? cycle.startDate);
      const endDate = canonicalDateOnly(dto.endDate ?? cycle.endDate);
      this.validateCyclePeriod(startDate, endDate);

      const hrOwnerId = dto.hrOwnerId !== undefined
        ? await this.resolveHrOwnerId(dto.hrOwnerId, user)
        : cycle.hrOwnerId;
      const workflowVersion = dto.workflowVersion ?? cycle.workflowVersion ?? 1;
      const reviewerId = dto.reviewerId !== undefined && workflowVersion === 1
        ? await this.resolveReviewerId(dto.reviewerId)
        : cycle.reviewerId;
      const nextType = dto.type ?? cycle.type;
      const requestedScoringFrequency = normalizeScoringFrequency(
        nextType,
        dto.scoringFrequency ?? cycle.scoringFrequency,
      );
      const scheduleStructureChanged = workflowVersion !== (cycle.workflowVersion ?? 1)
        || nextType !== cycle.type
        || businessDateKey(startDate) !== businessDateKey(cycle.startDate)
        || businessDateKey(endDate) !== businessDateKey(cycle.endDate)
        || requestedScoringFrequency !== (cycle.scoringFrequency ?? ScoringFrequency.cycle);
      const storedSchedules = cycle.periodSchedules ?? [];
      const schedulePlan = workflowVersion === 2
        ? this.normalizeSchedulePlan({
            type: nextType,
            startDate,
            endDate,
            scoringFrequency: dto.scoringFrequency ?? cycle.scoringFrequency,
            goalSettingOpenAt: goalSettingOpenAt ?? undefined,
            deadlineIndicatorSetting: dto.deadlineIndicatorSetting ?? cycle.deadlineIndicatorSetting ?? undefined,
            deadlineIndicatorConfirm: dto.deadlineIndicatorConfirm ?? cycle.deadlineIndicatorConfirm ?? undefined,
            deadlineHrCalibration: dto.deadlineHrCalibration ?? cycle.deadlineHrCalibration ?? undefined,
            deadlineApproval: dto.deadlineApproval ?? cycle.deadlineApproval ?? undefined,
            deadlinePublish: dto.deadlinePublish ?? cycle.deadlinePublish ?? undefined,
            schedules: dto.periodSchedules ?? (scheduleStructureChanged
              ? undefined
              : storedSchedules.map((schedule) => ({
                  periodKey: schedule.periodKey,
                  selfEvalOpenAt: schedule.selfEvalOpenAt,
                  selfEvalDueAt: schedule.selfEvalDueAt,
                  managerDueAt: schedule.managerDueAt,
                  isException: schedule.isException,
                }))),
          })
        : null;
      const nextScoringFrequency = schedulePlan?.scoringFrequency ?? ScoringFrequency.cycle;
      const changedPeriodKeys = this.changedPeriodKeys(storedSchedules, schedulePlan?.schedules ?? []);
      const scheduleChanged = changedPeriodKeys.length > 0;
      const coreTimingChanged = workflowVersion !== (cycle.workflowVersion ?? 1)
        || nextScoringFrequency !== (cycle.scoringFrequency ?? ScoringFrequency.cycle)
        || scheduleChanged;

      const scoringModeChanged = workflowVersion !== (cycle.workflowVersion ?? 1)
        || nextType !== cycle.type
        || nextScoringFrequency !== (cycle.scoringFrequency ?? ScoringFrequency.cycle);
      const preserveApprovedHistoricalCompatibility = workflowVersion === 2
        && cycle.workflowVersion === 2
        && cycle.reviewStatus === 'approved'
        && !scoringModeChanged;
      const nextMonthlyFollowUpRequired = workflowVersion === 2
        ? preserveApprovedHistoricalCompatibility
          ? cycle.monthlyFollowUpRequired
          : this.monthlyReviewEnabled(nextType, nextScoringFrequency)
        : ['quarterly', 'semiannual', 'annual'].includes(nextType)
          ? dto.monthlyFollowUpRequired ?? cycle.monthlyFollowUpRequired
          : false;
      const nextParticipantDeptIds = dto.participantDeptIds !== undefined
        ? this.normalizeIdSet(dto.participantDeptIds)
        : this.normalizeIdSet(cycle.participantDeptIds);
      const nextParticipantUserIds = dto.participantUserIds !== undefined
        ? this.normalizeIdSet(dto.participantUserIds)
        : this.normalizeIdSet(cycle.participantUserIds);
      const nextExplicitExemptDeptIds = dto.explicitExemptDeptIds !== undefined
        ? this.normalizeIdSet(dto.explicitExemptDeptIds)
        : this.normalizeIdSet(cycle.explicitExemptDeptIds);
      const nextExplicitExemptUserIds = dto.explicitExemptUserIds !== undefined
        ? this.normalizeIdSet(dto.explicitExemptUserIds)
        : this.normalizeIdSet(cycle.explicitExemptUserIds);

      const data: Prisma.AssessmentCycleUncheckedUpdateManyInput = {};
      if (dto.name !== undefined && dto.name !== cycle.name) data.name = dto.name;
      if (dto.type !== undefined && dto.type !== cycle.type) data.type = dto.type;
      if (dto.startDate !== undefined && businessDateKey(startDate) !== businessDateKey(cycle.startDate)) {
        data.startDate = startDate;
      }
      if (dto.endDate !== undefined && businessDateKey(endDate) !== businessDateKey(cycle.endDate)) {
        data.endDate = endDate;
      }
      if (dto.goalSettingOpenAt !== undefined && !this.sameInstant(dto.goalSettingOpenAt, cycle.goalSettingOpenAt)) {
        data.goalSettingOpenAt = dto.goalSettingOpenAt;
      }
      if (dto.selfEvalOpenAt !== undefined && !this.sameInstant(dto.selfEvalOpenAt, cycle.selfEvalOpenAt)) {
        data.selfEvalOpenAt = dto.selfEvalOpenAt;
      }
      if (workflowVersion !== (cycle.workflowVersion ?? 1)) data.workflowVersion = workflowVersion;
      if (nextScoringFrequency !== (cycle.scoringFrequency ?? ScoringFrequency.cycle)) {
        data.scoringFrequency = nextScoringFrequency;
      }
      if (dto.notificationMode !== undefined && dto.notificationMode !== cycle.notificationMode) {
        data.notificationMode = dto.notificationMode;
      }
      if (hrOwnerId !== cycle.hrOwnerId) data.hrOwnerId = hrOwnerId;
      if (reviewerId !== cycle.reviewerId) data.reviewerId = reviewerId;
      if (nextMonthlyFollowUpRequired !== cycle.monthlyFollowUpRequired) {
        data.monthlyFollowUpRequired = nextMonthlyFollowUpRequired;
      }
      if (!this.sameIdSet(nextParticipantDeptIds, cycle.participantDeptIds)) data.participantDeptIds = nextParticipantDeptIds;
      if (!this.sameIdSet(nextParticipantUserIds, cycle.participantUserIds)) data.participantUserIds = nextParticipantUserIds;
      if (!this.sameIdSet(nextExplicitExemptDeptIds, cycle.explicitExemptDeptIds)) {
        data.explicitExemptDeptIds = nextExplicitExemptDeptIds;
      }
      if (!this.sameIdSet(nextExplicitExemptUserIds, cycle.explicitExemptUserIds)) {
        data.explicitExemptUserIds = nextExplicitExemptUserIds;
      }
      if (dto.publishVisibleFields !== undefined && !this.sameJson(dto.publishVisibleFields, cycle.publishVisibleFields)) {
        data.publishVisibleFields = dto.publishVisibleFields;
      }
      if (dto.gradeAMaxRatio !== undefined && !this.sameDecimal(dto.gradeAMaxRatio, cycle.gradeAMaxRatio)) {
        data.gradeAMaxRatio = new Prisma.Decimal(dto.gradeAMaxRatio);
      }
      if (dto.gradeBMaxRatio !== undefined && !this.sameDecimal(dto.gradeBMaxRatio, cycle.gradeBMaxRatio)) {
        data.gradeBMaxRatio = new Prisma.Decimal(dto.gradeBMaxRatio);
      }
      if (dto.gradeCMaxRatio !== undefined && !this.sameDecimal(dto.gradeCMaxRatio, cycle.gradeCMaxRatio)) {
        data.gradeCMaxRatio = new Prisma.Decimal(dto.gradeCMaxRatio);
      }
      if (dto.gradeDMaxRatio !== undefined && !this.sameDecimal(dto.gradeDMaxRatio, cycle.gradeDMaxRatio)) {
        data.gradeDMaxRatio = new Prisma.Decimal(dto.gradeDMaxRatio);
      }
      if (dto.deadlineIndicatorSetting !== undefined
        && !this.sameInstant(dto.deadlineIndicatorSetting, cycle.deadlineIndicatorSetting)) {
        data.deadlineIndicatorSetting = dto.deadlineIndicatorSetting;
      }
      if (dto.deadlineIndicatorConfirm !== undefined
        && !this.sameInstant(dto.deadlineIndicatorConfirm, cycle.deadlineIndicatorConfirm)) {
        data.deadlineIndicatorConfirm = dto.deadlineIndicatorConfirm;
      }
      if (dto.deadlineSelfEval !== undefined && !this.sameInstant(dto.deadlineSelfEval, cycle.deadlineSelfEval)) {
        data.deadlineSelfEval = dto.deadlineSelfEval;
      }
      if (dto.deadlineManagerScore !== undefined
        && !this.sameInstant(dto.deadlineManagerScore, cycle.deadlineManagerScore)) {
        data.deadlineManagerScore = dto.deadlineManagerScore;
      }
      if (dto.deadlineHrCalibration !== undefined
        && !this.sameInstant(dto.deadlineHrCalibration, cycle.deadlineHrCalibration)) {
        data.deadlineHrCalibration = dto.deadlineHrCalibration;
      }
      if (dto.deadlineApproval !== undefined && !this.sameInstant(dto.deadlineApproval, cycle.deadlineApproval)) {
        data.deadlineApproval = dto.deadlineApproval;
      }
      if (dto.deadlinePublish !== undefined && !this.sameInstant(dto.deadlinePublish, cycle.deadlinePublish)) {
        data.deadlinePublish = dto.deadlinePublish;
      }

      const businessChanged = Object.keys(data).length > 0 || scheduleChanged;
      if (!businessChanged) {
        const claim = await tx.assessmentCycle.updateMany({
          where: { id, status: CycleStatus.draft, planVersion: dto.expectedPlanVersion },
          data: { planVersion: { increment: 0 } },
        });
        if (claim.count !== 1) throw this.stalePlanConflict();
        const unchanged = await tx.assessmentCycle.findUnique({ where: { id }, include: CYCLE_PLAN_INCLUDE });
        if (!unchanged) throw this.stalePlanConflict();
        return this.withPlanFields(unchanged, schedulePlan?.warnings ?? []);
      }

      data.planVersion = { increment: 1 };
      data.reviewStatus = 'pending';
      data.reviewedAt = null;
      data.reviewComment = null;
      const claim = await tx.assessmentCycle.updateMany({
        where: { id, status: CycleStatus.draft, planVersion: dto.expectedPlanVersion },
        data,
      });
      if (claim.count !== 1) throw this.stalePlanConflict();

      if (scheduleChanged) {
        await tx.cyclePeriodSchedule.deleteMany({ where: { cycleId: id } });
        if (schedulePlan?.schedules.length) {
          await tx.cyclePeriodSchedule.createMany({
            data: schedulePlan.schedules.map((schedule) => ({
              cycleId: id,
              ...this.scheduleCreateData(schedule),
            })),
          });
        }
      }
      if (coreTimingChanged) {
        await tx.auditLog.create({
          data: {
            userId: user.id,
            action: 'cycle_scoring_plan_updated',
            entityType: 'assessment_cycle',
            entityId: id,
            oldValue: {
              scoringFrequency: cycle.scoringFrequency ?? ScoringFrequency.cycle,
              changedPeriodKeys,
            },
            newValue: {
              scoringFrequency: nextScoringFrequency,
              changedPeriodKeys,
            },
          },
        });
      }
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'cycle_draft_updated',
          entityType: 'assessment_cycle',
          entityId: id,
          newValue: { name: dto.name ?? cycle.name, type: nextType, status: cycle.status },
        },
      });
      const updated = await tx.assessmentCycle.findUnique({ where: { id }, include: CYCLE_PLAN_INCLUDE });
      if (!updated) throw this.stalePlanConflict();
      return this.withPlanFields(updated, schedulePlan?.warnings ?? []);
    });
  }

  /** GET /cycles — 查询周期列表。 */
  async findAll(query: CycleQueryDto, viewer: AuthUser) {
    const forPublication = query.purpose === 'publish';
    if (forPublication && !hasHrCapability(viewer, 'performance_publish')) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权管理结果公示' });
    }
    const canManageCycles = hasHrCapability(viewer, 'performance_global_manage') || hasHrCapability(viewer, 'performance_lifecycle_view') || hasHrCapability(viewer, 'cycle_plan_edit')
      || hasHrCapability(viewer, 'cycle_plan_review')
      || hasHrCapability(viewer, 'cycle_terminate')
      || hasHrCapability(viewer, 'cycle_delete')
      || forPublication;
    const visibleTaskWhere = this.visibleTaskWhere(viewer);
    const operatorScope: Prisma.AssessmentCycleWhereInput = isGlobalCycleOperator(viewer) || hasHrCapability(viewer, 'performance_lifecycle_view') ? {}
      : forPublication ? cycleOperatorWhere(viewer)
      : canManageCycles ? { OR: [
        ...(hasHrCapability(viewer, 'cycle_plan_edit') || hasHrCapability(viewer, 'cycle_terminate') || hasHrCapability(viewer, 'cycle_delete') ? [{ hrOwnerId: viewer.id }] : []),
        ...(hasHrCapability(viewer, 'cycle_plan_review') ? [{ reviewerId: viewer.id }] : []),
        ...(query.purpose !== 'manage' ? [{ tasks: { some: visibleTaskWhere } }] : []),
      ] } : {};
    const where: Prisma.AssessmentCycleWhereInput = {
      ...(query.recordScope === 'deleted' ? { deletedAt: { not: null } } : query.recordScope === 'all' ? {} : { deletedAt: null }),
      ...operatorScope,
      ...(forPublication && { tasks: { some: { OR: [
        { status: { in: ['approval', 'published', 'confirmed', 'appealing', 'closed'] } },
        { flowRecords: { some: { nodeType: 'approval' } } },
      ] } } }),
      ...(query.status && { status: query.status }),
      ...(!query.status && query.group && (query.group === CycleStatusGroup.finished
        ? { AND: [{ OR: [{ status: { in: CYCLE_STATUS_GROUPS[query.group] } }, { terminatedAt: { not: null } }] }] }
        : { status: { in: CYCLE_STATUS_GROUPS[query.group] }, terminatedAt: null })),
      ...(!canManageCycles && { status: { notIn: ['draft', 'scheduled', 'launch_blocked'] } }),
      ...(!canManageCycles && { tasks: { some: visibleTaskWhere } }),
      ...(query.type && { type: query.type }),
      ...(query.keyword
        ? { name: { contains: query.keyword, mode: 'insensitive' } }
        : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.assessmentCycle.count({ where }),
      this.prisma.assessmentCycle.findMany({
        where,
        skip: query.skip,
        take: query.take,
        include: CYCLE_PLAN_INCLUDE,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const taskStatusRows = canManageCycles && items.length > 0
      ? await this.prisma.assessmentTask.groupBy({
          by: ['cycleId', 'status'],
          where: { cycleId: { in: items.map((cycle) => cycle.id) }, lifecycleStatus: 'active' },
          _count: { _all: true, approvedAt: true },
        })
      : [];
    const statusCountsByCycle = new Map<string, Record<string, number>>();
    const approvedCountsByCycle = new Map<string, number>();
    for (const row of taskStatusRows) {
      const byStatus = statusCountsByCycle.get(row.cycleId) ?? {};
      byStatus[row.status] = row._count._all;
      statusCountsByCycle.set(row.cycleId, byStatus);
      approvedCountsByCycle.set(
        row.cycleId,
        (approvedCountsByCycle.get(row.cycleId) ?? 0) + row._count.approvedAt,
      );
    }

    return paginated(items.map((cycle) => {
      const publicCycle = { ...this.withPlanFields(cycle), canTerminate: canTerminateCycle(viewer, cycle), canDelete: canDeleteCycle(viewer, cycle),
        canManagePlan: !cycle.terminatedAt && !cycle.deletedAt && (isGlobalCycleOperator(viewer)
        || (hasHrCapability(viewer, 'cycle_plan_edit') && cycle.hrOwnerId === viewer.id)) };
      const byStatus = statusCountsByCycle.get(cycle.id);
      return byStatus
        ? { ...publicCycle, taskStats: this.buildTaskStats(cycle, byStatus, undefined, approvedCountsByCycle.get(cycle.id)) }
        : publicCycle;
    }), total, query);
  }

  /** GET /cycles/mine — 查看已开放且与本人或直属团队任务相关的周期。 */
  async findMine(viewer: AuthUser) {
    const visibleTaskWhere = this.visibleTaskWhere(viewer);
    const cycles = await this.prisma.assessmentCycle.findMany({
      where: {
        deletedAt: null,
        status: { notIn: ['draft', 'scheduled', 'launch_blocked'] },
        tasks: { some: visibleTaskWhere },
      },
      include: {
        tasks: {
          where: visibleTaskWhere,
          select: { id: true, employeeId: true, status: true, isExempt: true },
        },
      },
      orderBy: { startDate: 'desc' },
    });
    return cycles.map(({ tasks, ...cycle }) => ({
      ...cycle,
      personalTask: tasks.find((task) => task.employeeId === viewer.id) ?? null,
      visibleTasks: tasks,
    }));
  }

  /** GET /cycles/tracking-contexts — 按冻结任务返回某人的正式目标跟进周期。 */
  async findTrackingContexts(ownerId: string, viewer: AuthUser): Promise<PerformanceCycleContext[]> {
    const restrictedCycleIds = await this.resolveTrackingCycleScope(ownerId, viewer);
    const cycles = await this.prisma.assessmentCycle.findMany({
      where: {
        ...(restrictedCycleIds ? { id: { in: restrictedCycleIds } } : {}),
        deletedAt: null,
        openedAt: { not: null },
        status: { notIn: ['draft', 'scheduled', 'launch_blocked'] },
        tasks: { some: { employeeId: ownerId } },
      },
      select: {
        id: true,
        name: true,
        type: true,
        startDate: true,
        endDate: true,
        openedAt: true,
        scoringFrequency: true,
        tasks: {
          where: { employeeId: ownerId },
          take: 1,
          select: {
            id: true,
            status: true,
            isExempt: true,
            exemptReason: true,
            participantDisposition: true,
            manager: { select: { id: true, name: true } },
            periods: {
              orderBy: { sequence: 'asc' },
              select: {
                id: true,
                periodKey: true,
                periodType: true,
                sequence: true,
                status: true,
                selfEvalOpenAt: true,
                selfEvalDueAt: true,
                managerDueAt: true,
                employeeSubmittedAt: true,
                managerSubmittedAt: true,
                selfScoreTotal: true,
                managerScoreTotal: true,
              },
            },
          },
        },
      },
    });

    const contexts = cycles.flatMap((cycle): PerformanceCycleContext[] => {
      const task = cycle.tasks[0];
      if (!task || !cycle.openedAt) return [];
      return [{
        id: cycle.id,
        name: cycle.name,
        type: cycle.type,
        startDate: cycle.startDate,
        endDate: cycle.endDate,
        openedAt: cycle.openedAt,
        scoringFrequency: cycle.scoringFrequency,
        task: {
          id: task.id,
          status: task.status,
          isExempt: task.isExempt,
          exemptReason: task.exemptReason,
          participantDisposition: task.participantDisposition,
          manager: task.manager ?? null,
        },
        periods: task.periods.map((period) => ({
          ...period,
          selfScoreTotal: period.selfScoreTotal?.toNumber() ?? null,
          managerScoreTotal: period.managerScoreTotal?.toNumber() ?? null,
        })),
      }];
    });

    const today = businessDateKey(new Date());
    return contexts.sort((left, right) => {
      const priorityDifference = this.trackingContextPriority(left, today)
        - this.trackingContextPriority(right, today);
      if (priorityDifference !== 0) return priorityDifference;
      return right.startDate.getTime() - left.startDate.getTime()
        || right.endDate.getTime() - left.endDate.getTime()
        || right.openedAt.getTime() - left.openedAt.getTime()
        || left.id.localeCompare(right.id);
    });
  }

  /** GET /cycles/:id — 周期详情。 */
  async findOne(id: string, viewer?: AuthUser) {
    const cycle = await this.prisma.assessmentCycle.findUnique({
      where: { id },
      include: {
        creator: { select: { id: true, name: true } },
        reviewer: { select: { id: true, name: true } },
        ...CYCLE_PLAN_INCLUDE,
      },
    });
    if (!cycle) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核周期不存在' });
    }
    const canManageCycles = !viewer
      || hasHrCapability(viewer, 'performance_global_manage') || hasHrCapability(viewer, 'performance_lifecycle_view')
      || (hasHrCapability(viewer, 'cycle_plan_edit') && cycle.hrOwnerId === viewer.id)
      || (hasHrCapability(viewer, 'cycle_terminate') && cycle.hrOwnerId === viewer.id)
      || (hasHrCapability(viewer, 'cycle_delete') && cycle.hrOwnerId === viewer.id)
      || (hasHrCapability(viewer, 'cycle_plan_review') && cycle.reviewerId === viewer.id);
    if (!canManageCycles && ['draft', 'scheduled', 'launch_blocked'].includes(cycle.status)) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权查看尚未发起的周期' });
    }

    if (!canManageCycles) {
      const visibleTaskWhere = this.visibleTaskWhere(viewer!);
      const hasVisibleTask = await this.prisma.assessmentTask.count({
        where: { cycleId: id, ...visibleTaskWhere },
      });
      if (hasVisibleTask === 0) {
        throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权查看该周期' });
      }
    }

    const taskWhere: Prisma.AssessmentTaskWhereInput = canManageCycles
      ? { cycleId: id, lifecycleStatus: 'active' }
      : { cycleId: id, lifecycleStatus: 'active', ...this.visibleTaskWhere(viewer!) };

    const [snapshotCount, totalTasks, taskStatusCounts] = await Promise.all([
      this.prisma.assessmentTemplateSnapshot.count({ where: { cycleId: id } }),
      this.prisma.assessmentTask.count({ where: taskWhere }),
      this.prisma.assessmentTask.groupBy({
        by: ['status'],
        where: taskWhere,
        _count: { _all: true, approvedAt: true },
      }),
    ]);

    const byStatus = Object.fromEntries(taskStatusCounts.map((item) => [item.status, item._count._all]));
    const approved = taskStatusCounts.reduce((sum, item) => sum + item._count.approvedAt, 0);
    const publicCycle = Object.fromEntries(
      Object.entries(cycle).filter(([key]) => key !== 'launchPlan' && key !== 'launchPlanHash'),
    );
    publicCycle.canManagePlan = !cycle.terminatedAt && !cycle.deletedAt && (!viewer || isGlobalCycleOperator(viewer)
      || (hasHrCapability(viewer, 'cycle_plan_edit') && cycle.hrOwnerId === viewer.id));
    publicCycle.canTerminate = !!viewer && canTerminateCycle(viewer, cycle);
    publicCycle.canDelete = !!viewer && canDeleteCycle(viewer, cycle);

    return {
      ...publicCycle,
      reviewFrequency: 'cycle' as const,
      snapshotCount,
      taskStats: this.buildTaskStats(cycle, byStatus, totalTasks, approved),
    };
  }

  /** GET /cycles/:id/participant-record — 读取发起时锁定的人员范围，并叠加实际任务结果。 */
  async findParticipantRecord(id: string) {
    const cycle = await this.prisma.assessmentCycle.findUnique({
      where: { id },
      select: {
        id: true,
        openedAt: true,
        openedById: true,
        openSource: true,
        launchPlan: true,
      },
    });
    if (!cycle) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核周期不存在' });
    }
    if (!cycle.openedAt) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '周期尚未发起，请查看发起前检查结果',
      });
    }

    const frozenParticipants = this.frozenLaunchParticipants(cycle.launchPlan)
      .filter((participant) => participant.participantDisposition !== 'top_leader_exempt');
    const [tasks, operator] = await Promise.all([
      this.prisma.assessmentTask.findMany({
        where: { cycleId: id },
        select: {
          employeeId: true,
          status: true,
          isExempt: true,
          participantDisposition: true,
          exemptReason: true,
        },
      }),
      cycle.openedById
        ? this.prisma.user.findUnique({
            where: { id: cycle.openedById },
            select: { id: true, name: true },
          })
        : Promise.resolve(null),
    ]);
    const taskByEmployee = new Map(tasks.map((task) => [task.employeeId, task]));
    const participants = frozenParticipants.map((participant) => {
      const task = taskByEmployee.get(participant.employeeId);
      return {
        ...participant,
        participantDisposition: (task?.participantDisposition ?? participant.participantDisposition) as ParticipantRecordDisposition,
        isExempt: task?.isExempt ?? participant.isExempt,
        exemptReason: task ? task.exemptReason : participant.exemptReason,
        status: task?.status ?? null,
      };
    });
    const exempted = participants.filter((participant) => participant.isExempt).length;

    return {
      cycleId: cycle.id,
      recordedAt: cycle.openedAt,
      source: cycle.openSource === 'scheduled' ? 'scheduled' as const : 'manual' as const,
      operator,
      summary: {
        total: participants.length,
        active: participants.length - exempted,
        exempted,
      },
      participants,
    };
  }

  private frozenLaunchParticipants(value: Prisma.JsonValue | null): FrozenLaunchParticipant[] {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const rawParticipants = (value as Prisma.JsonObject).participants;
    if (!Array.isArray(rawParticipants)) return [];

    return rawParticipants.flatMap((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
      const participant = entry as Prisma.JsonObject;
      if (typeof participant.employeeId !== 'string' || typeof participant.employeeName !== 'string') return [];
      const isExempt = participant.isExempt === true;
      const disposition = participant.participantDisposition;
      const participantDisposition: ParticipantRecordDisposition = disposition === 'top_leader_exempt'
        ? 'top_leader_exempt'
        : disposition === 'cycle_exempt' || isExempt
          ? 'cycle_exempt'
          : 'active';
      return [{
        employeeId: participant.employeeId,
        employeeName: participant.employeeName,
        deptId: typeof participant.deptId === 'string' ? participant.deptId : null,
        deptName: typeof participant.deptName === 'string' ? participant.deptName : null,
        managerId: typeof participant.managerId === 'string' ? participant.managerId : null,
        managerName: typeof participant.managerName === 'string' ? participant.managerName : null,
        deptHeadId: typeof participant.deptHeadId === 'string' ? participant.deptHeadId : null,
        deptHeadName: typeof participant.deptHeadName === 'string' ? participant.deptHeadName : null,
        approverId: typeof participant.approverId === 'string' ? participant.approverId : null,
        approverName: typeof participant.approverName === 'string' ? participant.approverName : null,
        participantDisposition,
        isExempt,
        exemptReason: typeof participant.exemptReason === 'string' ? participant.exemptReason : null,
      }];
    });
  }

  /** PATCH /cycles/:id/deadlines — 已执行节点只能延期；节点间顺序由发起检查提醒。 */
  async updateDeadlines(id: string, dto: UpdateDeadlinesDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM assessment_cycles WHERE id=${id}::uuid FOR UPDATE`;
      const currentActor = await assertCurrentModuleCapability(tx, user, 'cycle_plan_edit');
      user = { ...user, ...currentActor };
      const cycle = await tx.assessmentCycle.findUnique({ where: { id }, include: CYCLE_PLAN_INCLUDE });
      if (!cycle) {
        throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核周期不存在' });
      }
      assertCycleOperator(user, cycle);
      if (cycle.terminatedAt) throw new ConflictException('本周期已终止，不能修改截止时间');
      if (['scheduled', 'launch_blocked'].includes(cycle.status)) {
        throw new ConflictException({
          code: ERROR_CODE.PARAM_INVALID,
          message: '周期已预约发起，修改截止时间前请先取消预约',
        });
      }
      if (cycle.planVersion !== dto.expectedPlanVersion) throw this.stalePlanConflict();

      this.validateDeadlinePostponement(cycle, dto);
      const data: Prisma.AssessmentCycleUpdateManyMutationInput = {};
      for (const field of DEADLINE_FIELDS) {
        if (dto[field] !== undefined && !this.sameInstant(dto[field], cycle[field])) data[field] = dto[field];
      }
      if (Object.keys(data).length === 0) {
        const unchanged = await tx.assessmentCycle.updateMany({
          where: { id, status: cycle.status, planVersion: dto.expectedPlanVersion, terminatedAt: null },
          data: { planVersion: { increment: 0 } },
        });
        if (unchanged.count !== 1) throw this.stalePlanConflict();
        const current = await tx.assessmentCycle.findUnique({ where: { id }, include: CYCLE_PLAN_INCLUDE });
        if (!current) throw this.stalePlanConflict();
        return this.withPlanFields(current);
      }
      data.planVersion = { increment: 1 };
      if (cycle.status === CycleStatus.draft) {
        data.reviewStatus = 'pending';
        data.reviewedAt = null;
        data.reviewComment = null;
      }
      const write = await tx.assessmentCycle.updateMany({
        where: { id, status: cycle.status, planVersion: dto.expectedPlanVersion, terminatedAt: null },
        data,
      });
      if (write.count !== 1) throw this.stalePlanConflict();
      const updated = await tx.assessmentCycle.findUnique({ where: { id }, include: CYCLE_PLAN_INCLUDE });
      if (!updated) throw this.stalePlanConflict();
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'cycle_deadlines_updated',
          entityType: 'assessment_cycle',
          entityId: id,
          oldValue: Object.fromEntries(DEADLINE_FIELDS.map((field) => [field, cycle[field]])) as Prisma.InputJsonValue,
          newValue: Object.fromEntries(DEADLINE_FIELDS.map((field) => [field, updated[field]])) as Prisma.InputJsonValue,
        },
      });
      return this.withPlanFields(updated);
    });
  }

  private normalizeSchedulePlan(
    input: Parameters<CycleScheduleService['normalizeAndValidate']>[0],
  ): NormalizedCycleSchedulePlan {
    const plan = this.cycleScheduleService.normalizeAndValidate(input);
    if (plan.blockers.length > 0) {
      throw new BadRequestException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '评分排期存在阻断项，请调整后重试',
        blockers: plan.blockers,
      });
    }
    return plan;
  }

  private monthlyReviewEnabled(type: CycleType, scoringFrequency: ScoringFrequency): boolean {
    if (type === CycleType.monthly) return true;
    if (type === CycleType.custom) return false;
    return scoringFrequency === ScoringFrequency.monthly;
  }

  private scheduleCreateData(schedule: NormalizedCycleSchedulePlan['schedules'][number]) {
    return {
      periodKey: schedule.periodKey,
      periodType: schedule.periodType,
      sequence: schedule.sequence,
      periodStart: schedule.periodStart,
      periodEnd: schedule.periodEnd,
      selfEvalOpenAt: schedule.selfEvalOpenAt,
      selfEvalDueAt: schedule.selfEvalDueAt,
      managerDueAt: schedule.managerDueAt,
      isException: schedule.isException,
    };
  }

  private changedPeriodKeys(
    stored: Array<{
      periodKey: string;
      periodType: string;
      sequence: number;
      periodStart: Date;
      periodEnd: Date;
      selfEvalOpenAt: Date;
      selfEvalDueAt: Date;
      managerDueAt: Date;
      isException: boolean;
    }>,
    next: NormalizedCycleSchedulePlan['schedules'],
  ): string[] {
    const storedByKey = new Map(stored.map((schedule) => [schedule.periodKey, this.scheduleSignature(schedule)]));
    const nextByKey = new Map(next.map((schedule) => [schedule.periodKey, this.scheduleSignature(schedule)]));
    return [...new Set([...storedByKey.keys(), ...nextByKey.keys()])]
      .filter((periodKey) => storedByKey.get(periodKey) !== nextByKey.get(periodKey))
      .sort();
  }

  private scheduleSignature(schedule: {
    periodType: string;
    sequence: number;
    periodStart: Date;
    periodEnd: Date;
    selfEvalOpenAt: Date;
    selfEvalDueAt: Date;
    managerDueAt: Date;
    isException: boolean;
  }): string {
    return JSON.stringify([
      schedule.periodType,
      schedule.sequence,
      businessDateKey(schedule.periodStart),
      businessDateKey(schedule.periodEnd),
      schedule.selfEvalOpenAt.toISOString(),
      schedule.selfEvalDueAt.toISOString(),
      schedule.managerDueAt.toISOString(),
      schedule.isException,
    ]);
  }

  private normalizeIdSet(values: readonly string[] | null | undefined): string[] {
    return [...new Set(values ?? [])].sort();
  }

  private sameIdSet(left: readonly string[] | null | undefined, right: readonly string[] | null | undefined): boolean {
    return JSON.stringify(this.normalizeIdSet(left)) === JSON.stringify(this.normalizeIdSet(right));
  }

  private sameInstant(left: Date | null | undefined, right: Date | null | undefined): boolean {
    if (left == null || right == null) return left == null && right == null;
    return left.getTime() === right.getTime();
  }

  private sameDecimal(left: number | Prisma.Decimal, right: number | Prisma.Decimal): boolean {
    return new Prisma.Decimal(left).equals(new Prisma.Decimal(right));
  }

  private sameJson(left: unknown, right: unknown): boolean {
    return JSON.stringify(this.canonicalJson(left)) === JSON.stringify(this.canonicalJson(right));
  }

  private canonicalJson(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((item) => this.canonicalJson(item));
    if (value && typeof value === 'object' && !(value instanceof Date) && !(value instanceof Prisma.Decimal)) {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, item]) => [key, this.canonicalJson(item)]),
      );
    }
    return value;
  }

  private stalePlanConflict(): ConflictException {
    return new ConflictException({
      code: ERROR_CODE.CONFLICT,
      message: '考核周期已被其他人修改、审核或发起，请刷新后重试',
    });
  }

  private withPlanFields<T extends object>(
    cycle: T,
    scheduleWarnings?: NormalizedCycleSchedulePlan['warnings'],
  ): T & { reviewFrequency: 'cycle'; scheduleWarnings?: NormalizedCycleSchedulePlan['warnings'] } {
    return {
      ...cycle,
      reviewFrequency: 'cycle',
      ...(scheduleWarnings !== undefined && { scheduleWarnings }),
    };
  }

  private async resolveCompanyFinalApproverId(
    tx: Prisma.TransactionClient,
  ): Promise<string | null> {
    const config = await tx.systemConfig.findUnique({
      where: { key: 'performance_company_final_approver' },
    });
    const value = config?.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const userId = (value as Prisma.JsonObject).userId;
    if (typeof userId !== 'string' || !userId.trim()) return null;

    const user = await tx.user.findFirst({
      where: { id: userId, deletedAt: null, status: 'active' },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  private async resolveReviewerId(requestedId?: string): Promise<string> {
    const reviewer = requestedId
      ? await this.prisma.user.findFirst({
        where: { id: requestedId, hrCapabilities: { has: 'cycle_plan_review' }, isAssessorOnly: false, archivedAt: null, deletedAt: null, status: { in: CURRENT_WORKER_STATUSES } },
        select: { id: true },
      })
      : await this.prisma.user.findFirst({
        where: { hrCapabilities: { has: 'cycle_plan_review' }, isAssessorOnly: false, archivedAt: null, deletedAt: null, status: { in: CURRENT_WORKER_STATUSES } },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
    if (!reviewer) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '请选择一名在职 HR 管理员作为审核人' });
    }
    return reviewer.id;
  }

  async review(id: string, dto: ReviewCycleDto, user: AuthUser) {
    if (dto.action === 'reject' && !dto.comment?.trim()) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '退回周期计划时请填写原因' });
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM assessment_cycles WHERE id=${id}::uuid FOR UPDATE`;
      const currentActor = await assertCurrentModuleCapability(tx, user, 'cycle_plan_review');
      user = { ...user, ...currentActor };
      const cycle = await tx.assessmentCycle.findUnique({ where: { id }, include: CYCLE_PLAN_INCLUDE });
      if (!cycle) throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核周期不存在' });
      if (cycle.status !== CycleStatus.draft) {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '只有草稿周期可以审核' });
      }
      if (cycle.reviewerId && cycle.reviewerId !== user.id) {
        throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '仅本周期审核人可以审核' });
      }
      if (!cycle.reviewerId && !hasHrCapability(user, 'cycle_plan_review')) {
        throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '仅 HR 管理员可以审核待分配的考核周期' });
      }
      if (cycle.planVersion !== dto.expectedPlanVersion) throw this.stalePlanConflict();
      const reviewStatus = dto.action === 'approve' ? 'approved' : 'rejected';
      const claim = await tx.assessmentCycle.updateMany({
        where: {
          id,
          status: CycleStatus.draft,
          planVersion: dto.expectedPlanVersion,
          reviewerId: cycle.reviewerId,
          reviewStatus: cycle.reviewStatus,
          reviewedAt: cycle.reviewedAt,
        },
        data: {
          planVersion: { increment: 1 },
          reviewerId: user.id,
          reviewStatus,
          reviewedAt: new Date(),
          reviewComment: dto.comment?.trim() || null,
        },
      });
      if (claim.count !== 1) throw this.stalePlanConflict();
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: `cycle_review_${dto.action}`,
          entityType: 'assessment_cycle',
          entityId: id,
          newValue: { reviewStatus, comment: dto.comment?.trim() || null },
        },
      });
      const updated = await tx.assessmentCycle.findUnique({ where: { id }, include: CYCLE_PLAN_INCLUDE });
      if (!updated) throw this.stalePlanConflict();
      return this.withPlanFields(updated);
    });
  }

  private async resolveHrOwnerId(requestedId: string | undefined, operator: AuthUser): Promise<string> {
    if (!hasHrCapability(operator, 'cycle_plan_review') && requestedId && requestedId !== operator.id) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '请由 HR 管理员分配周期负责人' });
    }
    const operatorIsEligibleOwner = hasHrCapability(operator, 'cycle_plan_edit');
    if (!requestedId && operatorIsEligibleOwner) {
      return operator.id;
    }
    const eligibleOwnerWhere: Prisma.UserWhereInput = {
      hrCapabilities: { has: 'cycle_plan_edit' }, isAssessorOnly: false, archivedAt: null,
      deletedAt: null,
      status: { in: CURRENT_WORKER_STATUSES },
    };
    const owner = requestedId
      ? await this.prisma.user.findFirst({
          where: { id: requestedId, ...eligibleOwnerWhere },
          select: { id: true },
        })
      : await this.prisma.user.findFirst({
          where: eligibleOwnerWhere,
          select: { id: true },
          orderBy: { createdAt: 'asc' },
        });
    if (!owner) {
      throw new BadRequestException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '请选择一名在职 HR 作为本周期负责人',
      });
    }
    return owner.id;
  }

  /** 周期可见性按任务中保存的实际业务身份判断，不依赖单一系统角色。 */
  private visibleTaskWhere(viewer: AuthUser): Prisma.AssessmentTaskWhereInput {
    return {
      OR: [
        { employeeId: viewer.id },
        { managerId: viewer.id },
        { deptHeadId: viewer.id },
        { approverId: viewer.id },
      ],
    };
  }

  private async resolveTrackingCycleScope(ownerId: string, viewer: AuthUser): Promise<string[] | null> {
    if (ownerId === viewer.id) return null;
    const viewerTasks = await this.prisma.assessmentTask.findMany({
      where: {
        employeeId: viewer.id,
        managerId: ownerId,
        cycle: {
          openedAt: { not: null },
          status: { notIn: ['draft', 'scheduled', 'launch_blocked'] },
        },
      },
      select: { cycleId: true },
    });
    const cycleIds = [...new Set(viewerTasks.map((task) => task.cycleId))];
    if (cycleIds.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODE.FORBIDDEN,
        message: '你没有权限查看该员工在本考核周期的目标',
      });
    }
    return cycleIds;
  }

  private buildTaskStats(
    cycle: {
      deadlineIndicatorSetting?: Date | null;
      deadlineIndicatorConfirm?: Date | null;
    },
    byStatus: Record<string, number>,
    total = Object.values(byStatus).reduce((sum, value) => sum + value, 0),
    approved = 0,
  ) {
    const count = (...statuses: string[]) => statuses.reduce((sum, status) => sum + (byStatus[status] ?? 0), 0);
    const unsubmitted = count('pending', 'indicator_drafting');
    const pendingManagerReview = count('indicator_reviewing', 'indicator_setting');
    const pendingEmployeeConfirmation = count('indicator_confirming');
    const pendingDepartmentReview = count('indicator_dept_reviewing');
    const pendingLeaderReview = count('indicator_approving');
    const exempted = count('exempted');
    const goalCompleted = Math.max(0, total - exempted - unsubmitted - pendingManagerReview - pendingEmployeeConfirmation - pendingDepartmentReview - pendingLeaderReview);
    const overdue = (
      cycle.deadlineIndicatorSetting && cycle.deadlineIndicatorSetting < new Date()
        ? unsubmitted + pendingManagerReview
        : 0
    ) + (
      cycle.deadlineIndicatorConfirm && cycle.deadlineIndicatorConfirm < new Date()
        ? pendingEmployeeConfirmation
        : 0
    );
    return {
      total,
      approved,
      unsubmitted,
      pendingManagerReview,
      pendingEmployeeConfirmation,
      pendingDepartmentReview,
      pendingLeaderReview,
      goalCompleted,
      exempted,
      overdue,
      byStatus,
    };
  }

  async remindCycleReview(id: string, user: AuthUser) {
    if (!hasHrCapability(user, 'cycle_plan_edit')) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '仅普通 HR 可催办周期审核' });
    }

    const cycle = await this.prisma.assessmentCycle.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        status: true,
        reviewStatus: true,
        reviewerId: true,
      },
    });
    if (!cycle) throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核周期不存在' });
    if (cycle.status !== CycleStatus.draft || cycle.reviewStatus === 'approved') {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '当前周期无需催办审核' });
    }

    let recipientIds: string[];
    if (cycle.reviewerId) {
      const reviewer = await this.prisma.user.findFirst({
        where: {
          id: cycle.reviewerId,
          hrCapabilities: { has: 'cycle_plan_review' }, isAssessorOnly: false, archivedAt: null,
          deletedAt: null,
          status: 'active',
        },
        select: { id: true },
      });
      recipientIds = reviewer ? [reviewer.id] : [];
    } else {
      const reviewers = await this.prisma.user.findMany({
        where: {
          hrCapabilities: { has: 'cycle_plan_review' }, isAssessorOnly: false, archivedAt: null,
          deletedAt: null,
          status: 'active',
        },
        select: { id: true },
      });
      recipientIds = reviewers.map(({ id: reviewerId }) => reviewerId);
    }

    if (recipientIds.length === 0) {
      throw new BadRequestException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '当前没有可接收审核提醒的 HR 管理员',
      });
    }

    return this.notificationsService.sendCycleReviewReminder({
      cycleId: cycle.id,
      cycleName: cycle.name,
      senderId: user.id,
      recipientIds,
    });
  }

  private trackingContextPriority(context: PerformanceCycleContext, today: string): number {
    const startDate = businessDateKey(context.startDate);
    const endDate = businessDateKey(context.endDate);
    const current = startDate <= today && endDate >= today;
    const actionableStatuses: string[] = [
      'indicator_drafting',
      'indicator_reviewing',
      'indicator_dept_reviewing',
      'indicator_approving',
      'indicator_confirming',
      'self_eval',
      'manager_scoring',
    ];
    if (current && !context.task.isExempt && actionableStatuses.includes(context.task.status)) return 0;
    if (current && !context.task.isExempt) return 1;
    if (current && context.task.isExempt) return 2;
    if (endDate < today) return 3;
    return 4;
  }

  /** 草稿需能生成评分期；时间节点业务顺序统一留到发起检查。 */
  private validateCyclePeriod(startDate: Date, endDate: Date): void {
    if (endDate < startDate) {
      throw new BadRequestException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '结束日期不能早于开始日期',
      });
    }
  }

  /** 校验延期：每个新截止日 ≥ 原值；节点间先后异常只提醒，不在这里阻断。 */
  private validateDeadlinePostponement(cycle: any, dto: UpdateDeadlinesDto): void {
    for (const field of DEADLINE_FIELDS) {
      const newValue = dto[field];
      const oldValue = cycle[field] as Date | null;
      if (newValue == null) continue;

      if (oldValue != null && newValue < oldValue) {
        throw new BadRequestException({
          code: ERROR_CODE.PARAM_INVALID,
          message: '节点截止日只能延期，不能提前',
        });
      }
    }

  }

  private addDays(date: Date, days: number): Date {
    const result = new Date(date);
    result.setUTCDate(result.getUTCDate() + days);
    return result;
  }
}
