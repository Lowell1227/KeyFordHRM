import { randomUUID } from 'node:crypto';
import { assertCurrentModuleCapability } from '@/auth/current-module-capability';
import { hasHrCapability } from '@/auth/hr-capabilities';
import { usesFiveStepGoalWorkflow, nextGoalStep, goalNode, getGoalReviewActorId } from './goal-workflow';
import { ApproveIndicatorsDto } from './dto/approve-indicators.dto';
import { canEmployeeViewResult, isResultPublished, ResultPublicationFact } from './result-publication';
import { buildResultEvidence, maskResultEvidence, RESULT_PERIOD_SELECT, ResultEvidence } from '@/tasks/result-evidence';
import { appealAttribution, employeeObjectionAttribution } from '@/tasks/review-history';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AssessmentPeriodStatus, AssessmentPeriodType, AssessmentTask, IndicatorInstance, IndicatorVisibilityScope, ObjectiveLevel, Prisma, SysRole, TaskStatus } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { DataScopeService } from '@/common/services/data-scope.service';
import { NotificationsService, TaskReminderNodeType } from '@/notifications/notifications.service';
import { AuthUser } from '@/common/types/auth.types';
import { ERROR_CODE } from '@/common/constants/error-codes';
import { Paginated, paginated } from '@/common/dto/pagination.dto';
import { ScoringService } from './scoring.service';
import { FlowService } from './flow.service';
import { isSelfDepartmentReviewSkipped, shouldSkipDepartmentReview } from './department-review-policy';
import { TaskQueryDto } from './dto/task-query.dto';
import { UpdateActualValueDto } from './dto/update-actual-value.dto';
import { SubmitSelfEvalDto } from './dto/submit-self-eval.dto';
import { SubmitManagerScoreDto } from './dto/submit-manager-score.dto';
import { SaveManagerEvaluationDraftDto } from './dto/save-manager-evaluation-draft.dto';
import { WithdrawManagerScoreDto } from './dto/withdraw-manager-score.dto';
import { WithdrawIndicatorsDto } from './dto/withdraw-indicators.dto';
import { DeptReviewDto } from './dto/dept-review.dto';
import { SubmitIndicatorProposalDto } from './dto/submit-indicator-proposal.dto';
import { SetIndicatorItemDto, SetIndicatorsDto } from './dto/set-indicators.dto';
import { ObjectivesService } from '@/objectives/objectives.service';
import {
  IndicatorReferenceItem,
  IndicatorVisibilityService,
} from './indicator-visibility.service';
import {
  legacyVisibilityScope,
  normalizeIndicatorVisibilityScopes,
} from './indicator-visibility.rules';
import { ReferenceIndicatorQueryDto } from './dto/reference-indicator-query.dto';
import { assertTaskVersion, claimTaskVersion, taskVersionConflict } from './task-version';
import { IndicatorVersionService } from './indicator-version.service';
import { getManagerStageState, TeamStageState } from './team-task-stage';
import { resolveCalibrationRecipient } from '@/calibration/calibration-recipient';
import { canViewTask } from './task-access-policy';
import { LegacyTaskAttachmentsService } from '@/storage/legacy-task-attachments.service';
import { ACTIVE_LIFECYCLE, assertLifecycleActive, canManageLifecycle, lifecycleProjection, lifecycleWhere } from '@/performance-lifecycle/lifecycle-policy';

type IndicatorReadback = {
  updatedAt: Date;
  ids: Set<string>;
  departments: boolean;
  users: boolean;
  objectives: boolean;
  parents: boolean;
};

type IndicatorBaselineSource = IndicatorInstance & {
  visibleDepartments: Array<{ departmentId: string }>;
  visibleUsers: Array<{ userId: string }>;
  visibilityRules?: Array<{ scope: IndicatorVisibilityScope }>;
  objectiveAlignments: Array<{ objectiveId: string }>;
  childAlignments?: Array<{ parentIndicatorId: string }>;
};

/** 任务列表项。 */
export interface TaskListItem {
  lifecycleStatus?: string;
  lifecycleVersion?: number;
  terminatedAt?: Date | null;
  terminatedById?: string | null;
  terminationReason?: string | null;
  deletedAt?: Date | null;
  deletedById?: string | null;
  deletionReason?: string | null;
  allowedActions?: string[];
  publishedAt?: Date | null;
  employeeConfirmedAt?: Date | null;
  approvedAt?: Date | null;
  id: string;
  cycleId: string;
  cycleName: string;
  employeeId: string;
  employeeName: string;
  deptId: string | null;
  deptName: string | null;
  managerId: string | null;
  status: TaskStatus;
  isExempt: boolean;
  exemptReason: string | null;
  totalScore: number | null;
  rawGrade: string | null;
  updatedAt: Date;
  goalWorkflowVersion?: number;
  goalApprovedAt?: Date | null;
  indicatorConfirmedAt?: Date | null;
  workflowVersion?: number;
  periods?: Array<{
    id: string;
    periodKey: string;
    periodType: AssessmentPeriodType;
    sequence: number;
    status: AssessmentPeriodStatus;
    selfEvalOpenAt: Date;
    selfEvalDueAt: Date;
    managerDueAt: Date;
    employeeSubmittedAt: Date | null;
    managerSubmittedAt: Date | null;
  }>;
}

/** 任务详情。 */
export interface TaskDetail extends TaskListItem {
  resultEvidence?: ResultEvidence;
  managerStageState: TeamStageState;
  workflowVersion: number;
  employeeNo: string | null;
  position: string | null;
  approvedAt: Date | null;
  managerName: string | null;
  deptHeadId: string | null;
  deptHeadName: string | null;
  approverId: string | null;
  approverName: string | null;
  periods: Array<{
    id: string;
    periodKey: string;
    periodType: AssessmentPeriodType;
    sequence: number;
    status: AssessmentPeriodStatus;
    selfEvalOpenAt: Date;
    selfEvalDueAt: Date;
    managerDueAt: Date;
    employeeSubmittedAt: Date | null;
    managerSubmittedAt: Date | null;
  }>;
  workflowContext: TaskWorkflowContext;
  managerScoredAt: Date | null;
  indicatorInstances: Array<{
    id: string;
    name: string;
    description: string | null;
    scoringStandard: string | null;
    dataSource: string | null;
    dataCaliber: string | null;
    targetValue: number | null;
    targetValueText: string | null;
    unit: string | null;
    weight: number;
    indicatorType: string;
    dimensionName: string | null;
    dimensionWeight: number;
    actualValue: string | null;
    actualNote: string | null;
    selfScore: number | null;
    selfComment: string | null;
    managerScore: number | null;
    managerComment: string | null;
    extraScores: Array<{ label: string; value: number }>;
    finalScore: number | null;
    sortOrder: number;
    visibilityScope: IndicatorVisibilityScope;
    visibilityScopes: IndicatorVisibilityScope[];
    visibleDepartmentIds: string[];
    visibleUserIds: string[];
    alignedObjectives: Array<{
      id: string;
      title: string;
      level: ObjectiveLevel;
      ownerId: string | null;
    }>;
    alignedParentIndicators: Array<{
      id: string;
      name: string;
      owner: { id: string; name: string };
    }>;
  }>;
  selfEvalSummary: {
    achievements: string | null;
    improvements: string | null;
    suggestions: string | null;
    nextGoals: string | null;
    supportNeeded: string | null;
    attachments: unknown;
    submittedAt: Date | null;
  } | null;
  managerEvalSummary: {
    strengths: string | null;
    improvements: string | null;
    developmentPlan: string | null;
    attachments: unknown;
    submittedAt: Date | null;
  } | null;
  gradeResult: {
    calculatedScore: number | null;
    rawGrade: string | null;
    calibratedGrade: string | null;
    coefficient: number | null;
    isVeto: boolean;
    vetoReason: string | null;
    vetoOperatorId: string | null;
    vetoOperatorName: string | null;
    isPublished: boolean;
    employeeConfirmedAt: Date | null;
  } | null;
  flowRecords: Array<{
    id: string;
    taskId: string;
    cycleId: string;
    nodeType: string;
    action: string;
    actorId: string | null;
    actorName: string | null;
    comment: string | null;
    extraData: Prisma.JsonValue | null;
    createdAt: Date;
  }>;
}

export interface TaskWorkflowContext {
  stage: 'goal_setting' | 'self_eval' | 'review' | 'result' | 'completed';
  statusLabel: string;
  currentHandler: {
    id: string;
    name: string;
    nodeType: TaskReminderNodeType;
  } | null;
  currentDeadline: Date | null;
  canRemind: boolean;
  reminderNodeType: TaskReminderNodeType | null;
  reminderAvailableAt: Date | null;
}

/** D18 默认可见字段（与 schema 默认值保持一致）。 */
const DEFAULT_PUBLISH_VISIBLE_FIELDS: PublishVisibleFields = {
  total_score: true,
  grade: true,
  indicator_scores: true,
  manager_comment: true,
  coefficient: false,
};

interface PublishVisibleFields {
  total_score?: boolean;
  grade?: boolean;
  indicator_scores?: boolean;
  manager_comment?: boolean;
  coefficient?: boolean;
}

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
    private readonly scoringService: ScoringService,
    private readonly flowService: FlowService,
    private readonly notificationsService: NotificationsService,
    private readonly indicatorVisibility: IndicatorVisibilityService,
    private readonly objectivesService: ObjectivesService,
    private readonly indicatorVersionService: IndicatorVersionService,
    private readonly taskAttachments: LegacyTaskAttachmentsService,
  ) {}

  /** GET /tasks — 角色过滤 + 分页。 */
  async findAll(dto: TaskQueryDto, viewer: AuthUser): Promise<Paginated<TaskListItem>> {
    const scopeFilter = canManageLifecycle(viewer, 'view') ? {} : await this.dataScope.getVisibleEmployeeFilter(viewer, 'performance');

    const where: Prisma.AssessmentTaskWhereInput = lifecycleWhere(dto.lifecycleStatus, viewer);
    const employeeConditions: Prisma.UserWhereInput[] = [];

    if (Object.keys(scopeFilter).length > 0) {
      employeeConditions.push(scopeFilter);
    }

    if (dto.keyword) {
      employeeConditions.push({
        name: { contains: dto.keyword, mode: 'insensitive' },
      });
    }

    if (employeeConditions.length > 0) {
      where.employee = employeeConditions.length === 1 ? employeeConditions[0] : { AND: employeeConditions };
    }

    if (dto.cycleId) {
      where.cycleId = dto.cycleId;
    }

    if (dto.employeeId) {
      where.employeeId = dto.employeeId;
    }

    if (dto.status) {
      where.status = dto.status;
    }

    if (dto.deptId) {
      const subDeptIds = await this.dataScope.getSubDeptIds(dto.deptId);
      where.deptId = { in: subDeptIds };
    }

    const [total, tasks] = await Promise.all([
      this.prisma.assessmentTask.count({ where }),
      this.prisma.assessmentTask.findMany({
        where,
        skip: dto.skip,
        take: dto.take,
        include: {
          employee: { select: { name: true } },
          cycle: { select: { name: true, publishVisibleFields: true } },
          dept: { select: { name: true } },
          gradeResult: { select: { calculatedScore: true, rawGrade: true, approvedAt: true, publishedAt: true, isPublished: true } },
        },
        orderBy: [{ cycle: { startDate: 'desc' } }, { updatedAt: 'desc' }],
      }),
    ]);

    const items: TaskListItem[] = tasks.map((t) => ({
      ...lifecycleProjection('task', t, viewer),
      id: t.id,
      cycleId: t.cycleId,
      cycleName: t.cycle?.name ?? '',
      employeeId: t.employeeId,
      employeeName: t.employee?.name ?? '',
      deptId: t.deptId,
      deptName: t.dept?.name ?? null,
      managerId: t.managerId,
      status: t.status,
      approvedAt: t.approvedAt ?? null,
      isExempt: t.isExempt,
      exemptReason: t.exemptReason,
      totalScore: this.isOwnUnpublishedResult(t, viewer) || (t.employeeId === viewer.id && !this.parsePublishVisibleFields(t.cycle?.publishVisibleFields).total_score) ? null : t.gradeResult?.calculatedScore?.toNumber() ?? null,
      rawGrade: this.isOwnUnpublishedResult(t, viewer) || (t.employeeId === viewer.id && !this.parsePublishVisibleFields(t.cycle?.publishVisibleFields).grade) ? null : t.gradeResult?.rawGrade ?? null,
      publishedAt: t.publishedAt ?? null,
      employeeConfirmedAt: t.employeeConfirmedAt ?? null,
      updatedAt: t.updatedAt,
    }));

    return paginated(items, total, dto);
  }

  /** GET /tasks/department-review — 周期快照中本人负责的全部复核记录。 */
  async findDepartmentReviews(dto: TaskQueryDto, viewer: AuthUser) {
    const keyword = dto.keyword?.trim();
    const scopeWhere: Prisma.AssessmentTaskWhereInput = {
      ...ACTIVE_LIFECYCLE,
      deptHeadId: viewer.id, employeeId: { not: viewer.id }, isExempt: false,
      ...(dto.cycleId ? { cycleId: dto.cycleId } : {}),
      ...(dto.deptId ? { deptId: dto.deptId } : {}),
      ...(keyword ? {
        employee: {
          OR: [
            { name: { contains: keyword, mode: 'insensitive' as const } },
            { employeeNo: { contains: keyword, mode: 'insensitive' as const } },
          ],
        },
      } : {}),
    };
    const where: Prisma.AssessmentTaskWhereInput = { ...scopeWhere, ...(dto.status ? { status: dto.status } : {}) };
    const [total, pendingTotal, tasks] = await Promise.all([
      this.prisma.assessmentTask.count({ where }),
      this.prisma.assessmentTask.count({ where: { ...scopeWhere, status: 'dept_review' } }),
      this.prisma.assessmentTask.findMany({
        where, skip: dto.skip, take: dto.take,
        include: {
          employee: { select: { name: true, employeeNo: true, position: true } }, cycle: { select: { name: true, publishVisibleFields: true } }, dept: { select: { name: true } },
          gradeResult: { select: { calculatedScore: true, rawGrade: true, calibratedGrade: true } },
          flowRecords: {
            where: { nodeType: 'dept_review', action: { in: ['approve', 'reject'] } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1,
            select: { action: true, createdAt: true, extraData: true },
          },
        },
        orderBy: [{ cycle: { startDate: 'desc' } }, { updatedAt: 'desc' }, { id: 'asc' }],
      }),
    ]);
    const items = tasks.map(t => {
      const latest = t.flowRecords[0];
      return {
        id: t.id, cycleId: t.cycleId, cycleName: t.cycle.name,
        employeeId: t.employeeId, employeeName: t.employee.name,
        employeeNo: t.employee.employeeNo ?? null, position: t.employee.position ?? null,
        deptId: t.deptId, deptName: t.dept?.name ?? null, managerId: t.managerId,
        status: t.status, isExempt: t.isExempt, exemptReason: t.exemptReason,
        totalScore: t.gradeResult?.calculatedScore?.toNumber() ?? null,
        rawGrade: t.gradeResult?.rawGrade ?? null,
        calibratedGrade: t.gradeResult?.calibratedGrade ?? null,
        approvedAt: t.approvedAt ?? null,
        publishedAt: t.publishedAt ?? null,
        employeeConfirmedAt: t.employeeConfirmedAt ?? null,
        updatedAt: t.updatedAt,
        departmentReview: {
          canReview: t.status === TaskStatus.dept_review,
          latest: latest ? {
            action: latest.action as 'approve' | 'reject', createdAt: latest.createdAt,
            combined: latest.action === 'approve' && (latest.extraData as Prisma.JsonObject | null)?.type === 'combined_department_review',
          } : null,
        },
      };
    });
    return { ...paginated(items, total, dto), pendingTotal };
  }

  /** GET /tasks/mine — 仅查看当前用户自己的考核任务。 */
  async findMine(dto: TaskQueryDto, viewer: AuthUser): Promise<Paginated<TaskListItem>> {
    const where: Prisma.AssessmentTaskWhereInput = { employeeId: viewer.id, ...lifecycleWhere(dto.lifecycleStatus, viewer) };

    if (dto.cycleId) {
      where.cycleId = dto.cycleId;
    }
    if (dto.status) {
      where.status = dto.status;
    }

    const [total, tasks] = await Promise.all([
      this.prisma.assessmentTask.count({ where }),
      this.prisma.assessmentTask.findMany({
        where,
        skip: dto.skip,
        take: dto.take,
        include: {
          employee: { select: { name: true } },
          cycle: { select: { name: true, workflowVersion: true, publishVisibleFields: true } },
          dept: { select: { name: true } },
          gradeResult: { select: { calculatedScore: true, rawGrade: true, approvedAt: true, publishedAt: true, isPublished: true } },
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
            },
          },
        },
        orderBy: [{ cycle: { startDate: 'desc' } }, { updatedAt: 'desc' }],
      }),
    ]);

    const items: TaskListItem[] = tasks.map((t) => ({
      id: t.id,
      cycleId: t.cycleId,
      cycleName: t.cycle?.name ?? '',
      employeeId: t.employeeId,
      employeeName: t.employee?.name ?? '',
      deptId: t.deptId,
      deptName: t.dept?.name ?? null,
      managerId: t.managerId,
      status: t.status,
      approvedAt: t.approvedAt ?? null,
      isExempt: t.isExempt,
      exemptReason: t.exemptReason,
      totalScore: this.isOwnUnpublishedResult(t, viewer) || (t.employeeId === viewer.id && !this.parsePublishVisibleFields(t.cycle?.publishVisibleFields).total_score) ? null : t.gradeResult?.calculatedScore?.toNumber() ?? null,
      rawGrade: this.isOwnUnpublishedResult(t, viewer) || (t.employeeId === viewer.id && !this.parsePublishVisibleFields(t.cycle?.publishVisibleFields).grade) ? null : t.gradeResult?.rawGrade ?? null,
      publishedAt: t.publishedAt ?? null,
      employeeConfirmedAt: t.employeeConfirmedAt ?? null,
      workflowVersion: t.cycle?.workflowVersion ?? 1,
      periods: t.periods,
      ...lifecycleProjection('task', t, viewer),
    }));

    return paginated(items, total, dto);
  }

  findReferenceIndicators(
    dto: ReferenceIndicatorQueryDto,
    viewer: AuthUser,
  ): Promise<Paginated<IndicatorReferenceItem>> {
    return this.indicatorVisibility.findVisibleReferences(dto, viewer);
  }

  /** GET /tasks/:id — 权限校验 + D18 遮蔽。 */
  async findOne(id: string, viewer: AuthUser): Promise<TaskDetail> {
    return this.projectTaskDetail(await this.readDetail(id), viewer);
  }

  private taskDetailSelection(written?: IndicatorReadback) {
    return {
      include: {
        employee: { select: { name: true, employeeNo: true, position: true } },
        dept: { select: { name: true } },
        indicatorInstances: {
          where: { retiredAt: null },
          orderBy: { sortOrder: 'asc' },
          include: {
            visibleDepartments: written?.departments === false ? false : { select: { departmentId: true } },
            visibleUsers: written?.users === false ? false : { select: { userId: true } },
            visibilityRules: {
              orderBy: { scope: 'asc' },
              select: { scope: true },
            },
            objectiveAlignments: written?.objectives === false ? false : { select: { objectiveId: true } },
            childAlignments: written?.parents === false ? false : {
              select: { parentIndicatorId: true },
            },
          },
        },
        selfEvalSummary: true,
        managerEvalSummary: true,
        gradeResult: true,
        periods: {
          orderBy: { sequence: 'asc' },
          select: {
            id: true,
            ...RESULT_PERIOD_SELECT,
            periodKey: true,
            periodType: true,
            sequence: true,
            status: true,
            selfEvalOpenAt: true,
            selfEvalDueAt: true,
            managerDueAt: true,
            employeeSubmittedAt: true,
            managerSubmittedAt: true,
            lockedAt: true,
            managerScoreTotal: true,
          },
        },
        flowRecords: {
          orderBy: { createdAt: 'desc' },
        },
        cycle: {
          select: {
            name: true,
            workflowVersion: true,
            goalWorkflowVersion: true,
            hrOwnerId: true,
            publishVisibleFields: true,
            selfEvalOpenAt: true,
            deadlineIndicatorSetting: true,
            deadlineIndicatorConfirm: true,
            deadlineSelfEval: true,
            deadlineManagerScore: true,
            deadlineHrCalibration: true,
            deadlineApproval: true,
            deadlinePublish: true,
            deadlineAppeal: true,
          },
        },
      },
    } satisfies Prisma.AssessmentTaskDefaultArgs;
  }

  private queryTaskDetailRow(id: string, written?: IndicatorReadback) {
    return this.prisma.assessmentTask.findUnique({
      where: written ? { id, updatedAt: written.updatedAt } : { id },
      ...this.taskDetailSelection(written),
    });
  }

  private detailBatch?: {
    requests: string[];
    rows: Promise<Map<string, Awaited<ReturnType<TasksService['queryTaskDetailRow']>>>>;
  };

  // Coalesce only reads waiting to start. Never cache rows, caller permissions or masked responses.
  private startDetailBatch() {
    const requests: string[] = [];
    const rows = new Promise<void>(resolve => setTimeout(resolve, 4)).then(async () => {
      if (this.detailBatch?.requests === requests) this.detailBatch = undefined;
      if (requests.length === 1) {
        const row = await this.queryTaskDetailRow(requests[0]);
        return new Map([[requests[0], row]]);
      }
      const found = await this.prisma.assessmentTask.findMany({
        where: { id: { in: [...new Set(requests)] } },
        ...this.taskDetailSelection(),
      });
      return new Map(found.map(row => [row.id, row]));
    });
    return { requests, rows };
  }

  private async readDetail(id: string) {
    // Keep malformed or noncanonical UUIDs from affecting unrelated reads in a shared query.
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) return this.loadTaskDetailRow(id);
    const batch = this.detailBatch ??= this.startDetailBatch();
    batch.requests.push(id);
    if (batch.requests.length >= 16) this.detailBatch = undefined;
    const row = (await batch.rows).get(id);
    if (!row) throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核任务不存在' });
    return row;
  }

  private async loadTaskDetailRow(id: string, written?: IndicatorReadback) {
    // Keep the post-commit read (and subsequent notification) independent of any GET batch.
    let row = await this.queryTaskDetailRow(id, written);
    // Prisma can fetch relations after the root row. A concurrent replacement can change
    // the indicator IDs even if the version matched when the root was read.
    if (written && (!row || row.updatedAt.getTime() !== written.updatedAt.getTime()
      || row.indicatorInstances.length !== written.ids.size
      || row.indicatorInstances.some(item => !written.ids.has(item.id)))) {
      row = await this.queryTaskDetailRow(id);
    }
    if (!row) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核任务不存在' });
    }
    return row;
  }

  private async projectTaskDetail(
    row: Awaited<ReturnType<TasksService['loadTaskDetailRow']>>,
    viewer: AuthUser,
  ): Promise<TaskDetail> {
    this.assertCanView(row, viewer);

    // Resolve name-only relations together, using the frozen IDs rather than today's reporting line.
    const ids = new Set([
      row.managerId, row.deptHeadId, row.approverId, row.cycle.hrOwnerId,
      row.gradeResult?.vetoOperatorId, ...row.flowRecords.map(record => record.actorId),
    ].filter((id): id is string => Boolean(id)));
    const users = ids.size ? await this.prisma.user.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true },
    }) : [];
    const byId = new Map(users.map(user => [user.id, user]));
    const person = (id: string | null) => id ? byId.get(id) ?? null : null;
    const task = {
      ...row,
      manager: person(row.managerId),
      deptHead: person(row.deptHeadId),
      approver: person(row.approverId),
      cycle: { ...row.cycle, hrOwner: person(row.cycle.hrOwnerId) },
      gradeResult: row.gradeResult && { ...row.gradeResult, vetoOperator: person(row.gradeResult.vetoOperatorId) },
      flowRecords: row.flowRecords.map(record => ({ ...record, actor: person(record.actorId) })),
    };

    const alignedObjectiveIds = [
      ...new Set(
        task.indicatorInstances.flatMap((indicator) =>
          (indicator.objectiveAlignments ?? []).map((alignment) => alignment.objectiveId),
        ),
      ),
    ];
    const canMaintainAlignment = viewer.id === task.employeeId
      || viewer.id === task.managerId
      || hasHrCapability(viewer, 'performance_global_manage');
    const parentIds = canMaintainAlignment ? [...new Set(task.indicatorInstances.flatMap(indicator =>
      (indicator.childAlignments ?? []).map(link => link.parentIndicatorId),
    ))] : [];
    const objectives = alignedObjectiveIds.length
      ? await this.objectivesService.findAlignedObjectives(alignedObjectiveIds, viewer) : [];
    const parents = parentIds.length
      ? await this.objectivesService.findAlignedParentIndicators(task, parentIds, viewer) : [];
    const detail = this.buildTaskDetail(
      task,
      new Map(objectives.map(objective => [objective.id, objective])),
      new Map(parents.map(parent => [parent.id, parent])),
    );
    detail.resultEvidence = buildResultEvidence(task.periods);
    detail.workflowContext = await this.buildWorkflowContext(task, viewer);
    Object.assign(detail, lifecycleProjection('task', task, viewer));
    if (task.lifecycleStatus && task.lifecycleStatus !== 'active') {
      detail.workflowContext = { ...detail.workflowContext, currentHandler: null, canRemind: false, reminderNodeType: null };
    }

    // 员工本人在批准后可查看结果，仍遵守周期字段可见配置。
    const isEmployee = viewer.id === task.employeeId;
    const isPublished = canEmployeeViewResult(task);
    if (isEmployee && !isPublished) {
      // 批准前：隐藏所有主管评估结果、总分、等级
      return this.applyPrePublishMask(detail);
    }
    if (isEmployee && isPublished) {
      // 批准后：按 cycle.publishVisibleFields 遮蔽
      const visibleFields = this.parsePublishVisibleFields(task.cycle.publishVisibleFields);
      return this.applyMask(detail, visibleFields);
    }

    return detail;
  }

  /** 催办当前非本人处理的环节，节点与收件人由后端根据任务状态唯一确定。 */
  async remindCurrentHandler(
    id: string,
    viewer: AuthUser,
  ): Promise<{ sent: true; nodeType: TaskReminderNodeType }> {
    const task = await this.getTaskOrThrow(id, {
      cycle: { select: { hrOwnerId: true, hrOwner: { select: { id: true, name: true } } } },
    }) as AssessmentTask & { cycle: { hrOwnerId: string | null; hrOwner: { id: string; name: string } | null } };
    this.assertCanView(task, viewer);

    const target = await this.resolveReminderTarget(task);
    if (!target) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '当前状态无可催办处理人',
      });
    }
    if (!this.canViewerRemind(task, viewer, target.nodeType, target.handlerId)) {
      throw new ForbiddenException({
        code: ERROR_CODE.FORBIDDEN,
        message: '无权催办该环节或不能催办自己',
      });
    }

    if (hasHrCapability(viewer, 'performance_global_manage')) {
      await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM assessment_tasks WHERE id=${id}::uuid FOR UPDATE`;
        await assertCurrentModuleCapability(tx, viewer, 'performance_global_manage');
        await this.notificationsService.sendTaskReminder(id, target.nodeType, viewer.id);
      });
    } else await this.notificationsService.sendTaskReminder(id, target.nodeType, viewer.id);
    return { sent: true, nodeType: target.nodeType };
  }

  private async isNewGoalWorkflow(cycleId: string): Promise<boolean> {
    const cycle = await this.prisma.assessmentCycle.findUnique({
      where: { id: cycleId },
      select: { goalWorkflowVersion: true },
    });
    return usesFiveStepGoalWorkflow(cycle?.goalWorkflowVersion);
  }

  async approveIndicators(
    id: string,
    dto: ApproveIndicatorsDto,
    viewer: AuthUser,
    batchId?: string,
  ): Promise<{ id: string; status: TaskStatus }> {
    const task = await this.getTaskOrThrow(id);
    if (!(await this.isNewGoalWorkflow(task.cycleId)))
      throw new ConflictException('此计划请使用原目标审核操作');
    return this.performGoalAction(
      task,
      viewer,
      'approve',
      dto.expectedUpdatedAt,
      dto.comment,
      batchId,
    );
  }

  private async performGoalAction(
    task: AssessmentTask,
    viewer: AuthUser,
    action: 'approve' | 'confirm' | 'reject',
    expectedUpdatedAt: string,
    comment?: string,
    batchId?: string,
  ): Promise<{ id: string; status: TaskStatus }> {
    const employeeConfirmation = task.status === 'indicator_confirming';
    const actorId = employeeConfirmation
      ? task.employeeId
      : getGoalReviewActorId(task);
    if (
      !actorId ||
      actorId !== viewer.id ||
      (!employeeConfirmation && actorId === task.employeeId)
    )
      throw new ForbiddenException('仅当前冻结办理人可操作此目标');
    if (
      (action === 'confirm' && !employeeConfirmation) ||
      (action === 'approve' && employeeConfirmation)
    )
      throw new ConflictException('当前节点不允许此操作');
    if (action === 'reject' && !comment?.trim())
      throw new BadRequestException('请填写退回原因');
    if (task.status === 'indicator_approving' && !task.indicatorConfirmedAt && action !== 'reject') {
      throw new ConflictException('员工尚未确认当前目标，请重新走目标确认流程');
    }
    assertTaskVersion(task.updatedAt, expectedUpdatedAt);
    const status = await this.prisma.$transaction(async (tx) => {
      const claimed = await claimTaskVersion(
        tx,
        task.id,
        expectedUpdatedAt,
        task.status,
      );
      if (action !== 'reject') {
        const indicators = await tx.indicatorInstance.findMany({
          where: { taskId: task.id, retiredAt: null },
          select: { weight: true },
        });
        if (
          !indicators.length ||
          Math.abs(
            indicators.reduce((sum, item) => sum + Number(item.weight), 0) - 1,
          ) > 0.0001
        )
          throw new ConflictException('提交目标前权重合计必须为 100%');
        return this.advanceGoalTx(tx, task, viewer, claimed, comment, batchId);
      }
      const status: TaskStatus =
        task.status === 'indicator_reviewing' || task.managerId === task.employeeId
          ? 'indicator_drafting'
          : 'indicator_reviewing';
      await tx.assessmentTask.update({
        where: { id: task.id },
        data: {
          status,
          indicatorConfirmedAt: null,
          goalApprovedAt: null,
          updatedAt: claimed,
        },
      });
      await tx.flowRecord.create({
        data: {
          taskId: task.id,
          cycleId: task.cycleId,
          nodeType: goalNode(task.status),
          actorId: viewer.id,
          action: 'reject',
          comment: comment!.trim(),
          extraData: {
            type: 'goal_returned',
            ...(batchId ? {batchId} : {}),
            targetStatus: status,
            invalidatesEmployeeConfirmation: true,
          },
        },
      });
      await this.flowService.syncCycleStage(tx, task.cycleId);
      return status;
    });
    await this.notifyGoalHandler({ ...task, status }, viewer);
    return { id: task.id, status };
  }

  private async advanceGoalTx(
    tx: Prisma.TransactionClient,
    task: AssessmentTask,
    viewer: AuthUser,
    updatedAt: Date,
    comment?: string,
    batchId?: string,
  ): Promise<TaskStatus> {
    let next: ReturnType<typeof nextGoalStep>;
    try {
      next = nextGoalStep(task, task.status);
    } catch (error) {
      throw new ConflictException(
        error instanceof Error ? error.message : '目标节点异常',
      );
    }
    const final = next.status === 'goal_confirmed';
    const cycle = final ? await tx.assessmentCycle.findUnique({
      where: { id: task.cycleId },
      select: { selfEvalOpenAt: true, workflowVersion: true },
    }) : null;
    const now = new Date();
    const status: TaskStatus =
      final && (!cycle?.selfEvalOpenAt || cycle.selfEvalOpenAt <= now)
        ? 'self_eval'
        : next.status;
    const updated = await tx.assessmentTask.update({
      where: { id: task.id },
      select: { cycleId: true, status: true, lifecycleStatus: true, isExempt: true },
      data: {
        status,
        updatedAt,
        ...(task.status === 'indicator_confirming'
          ? { indicatorConfirmedAt: now }
          : {}),
        ...(['indicator_reviewing', 'indicator_setting'].includes(task.status)
          ? {
              indicatorSetAt: now,
              indicatorConfirmedAt: null,
              goalApprovedAt: null,
            }
          : {}),
        ...(final ? { goalApprovedAt: now } : {}),
      },
    });
    await tx.flowRecord.create({
      select: { id: true },
      data: {
        taskId: task.id,
        cycleId: task.cycleId,
        nodeType: goalNode(task.status),
        actorId: viewer.id,
        action:
          task.status === 'indicator_drafting' ||
          task.status === 'indicator_confirming'
            ? 'submit'
            : 'approve',
        comment,
        extraData: {
          type:
            task.status === 'indicator_drafting'
              ? 'indicator_employee_submitted'
              : 'goal_step_approved',
          goalWorkflowVersion: 2,
          ...(batchId ? {batchId} : {}),
          targetStatus: status,
        },
      },
    });
    for (const skipped of next.skipped)
      await tx.flowRecord.create({
        select: { id: true },
        data: {
          taskId: task.id,
          cycleId: task.cycleId,
          nodeType: goalNode(skipped.status),
          actorId: viewer.id,
          action: 'approve',
          extraData: {
            type: 'goal_node_skipped',
            ...(batchId ? {batchId} : {}),
            reason: skipped.reason,
            assignedActorId: getGoalReviewActorId({
              ...task,
              status: skipped.status,
            }),
          },
        },
      });
    if (final) {
      const indicators = await tx.indicatorInstance.findMany({
        where: { taskId: task.id, retiredAt: null },
        include: {
          visibleDepartments: { select: { departmentId: true } },
          visibleUsers: { select: { userId: true } },
          visibilityRules: { select: { scope: true } },
          objectiveAlignments: { select: { objectiveId: true } },
          childAlignments: { select: { parentIndicatorId: true } },
        },
      });
      if (indicators.length)
        await tx.auditLog.createMany({
          data: indicators.map((indicator) => ({
            userId: viewer.id,
            action: 'indicator_baseline_confirmed',
            entityType: 'indicator_instance',
            entityId: indicator.id,
            oldValue: Prisma.JsonNull,
            newValue: this.buildIndicatorBaseline(indicator),
          })),
        });
      if (cycle?.workflowVersion === 2)
        await this.indicatorVersionService.activateConfirmedV1(
          tx,
          task.id,
          viewer.id,
        );
    }
    await this.flowService.syncCycleStage(tx, task.cycleId, updated);
    return status;
  }

  private async notifyGoalHandler(
    task: AssessmentTask,
    viewer: AuthUser,
  ): Promise<void> {
    const userId = [
      'indicator_drafting',
      'indicator_confirming',
      'goal_confirmed',
      'self_eval',
    ].includes(task.status)
      ? task.employeeId
      : getGoalReviewActorId(task);
    if (!userId) return;
    try {
      await this.notificationsService.create({
        userId,
        senderId: viewer.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'indicator_setting_notice',
        extraData: { action: userId === task.employeeId ? 'employee_goal' : 'manager_goal_review' },
        title:
          task.status === 'goal_confirmed' || task.status === 'self_eval'
            ? '目标已生效'
            : '目标计划待办理',
        content: '目标计划状态已更新，请进入目标计划查看并办理。',
      });
    } catch (error) {
      this.logger.warn(
        `目标状态已更新，通知发送失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** POST /tasks/:id/indicators/confirm */
  async confirmIndicators(id: string, viewer: AuthUser, expectedUpdatedAt?: string): Promise<{ id: string; status: TaskStatus }> {
    const task = await this.getTaskOrThrow(id);
    this.assertEmployee(task, viewer);
    if (task.status !== 'indicator_confirming') {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '只有待员工确认指标时才能确认指标',
      });
    }

    const cycle = await this.prisma.assessmentCycle.findUnique({
      where: { id: task.cycleId },
      select: { selfEvalOpenAt: true, workflowVersion: true, goalWorkflowVersion: true },
    });
    if (usesFiveStepGoalWorkflow(cycle?.goalWorkflowVersion)) {
      if (!expectedUpdatedAt) throw new BadRequestException('请刷新目标计划后重新确认');
      return this.performGoalAction(task, viewer, 'confirm', expectedUpdatedAt);
    }
    const now = new Date();
    const targetStatus: TaskStatus = !cycle?.selfEvalOpenAt || cycle.selfEvalOpenAt <= now
      ? 'self_eval'
      : 'goal_confirmed';
    const result = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.assessmentTask.updateMany({
        where: { id: task.id, status: TaskStatus.indicator_confirming, ...ACTIVE_LIFECYCLE },
        data: { indicatorConfirmedAt: now },
      });
      if (claimed.count !== 1) {
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: '目标已确认或状态已变化，请刷新后重试',
        });
      }

      const indicators = await tx.indicatorInstance.findMany({
        where: { taskId: task.id, retiredAt: null },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        include: {
          visibleDepartments: {
            orderBy: { departmentId: 'asc' },
            select: { departmentId: true },
          },
          visibleUsers: {
            orderBy: { userId: 'asc' },
            select: { userId: true },
          },
          visibilityRules: {
            orderBy: { scope: 'asc' },
            select: { scope: true },
          },
          objectiveAlignments: {
            orderBy: { objectiveId: 'asc' },
            select: { objectiveId: true },
          },
          childAlignments: {
            orderBy: { parentIndicatorId: 'asc' },
            select: { parentIndicatorId: true },
          },
        },
      });
      if (indicators.length > 0) {
        await tx.auditLog.createMany({
          data: indicators.map((indicator) => ({
            userId: viewer.id,
            action: 'indicator_baseline_confirmed',
            entityType: 'indicator_instance',
            entityId: indicator.id,
            oldValue: Prisma.JsonNull,
            newValue: this.buildIndicatorBaseline(indicator),
          })),
        });
      }
      if (cycle?.workflowVersion === 2) {
        await this.indicatorVersionService.activateConfirmedV1(tx, task.id, viewer.id);
      }
      return this.flowService.transitionTx(tx, {
        task,
        action: 'submit',
        targetStatus,
        actorId: viewer.id,
        extraData: {
          type: 'indicator_baseline_confirmed',
          version: 1,
          count: indicators.length,
        },
        taskUpdate: { indicatorConfirmedAt: now },
      });
    });

    await this.notificationsService.create({
      userId: task.employeeId,
      senderId: viewer.id,
      cycleId: task.cycleId,
      taskId: task.id,
      type: 'indicator_confirmed',
      title: targetStatus === 'self_eval' ? '指标已确认，请进行自评' : '指标已确认',
      content: targetStatus === 'self_eval'
        ? '您的考核指标已确认，请及时完成自评。'
        : '您的考核指标已确认，自评将在规定时间开放。',
    });

    return { id: task.id, status: result.newStatus };
  }

  /** POST /tasks/:id/indicators/reject */
  async rejectIndicators(
    id: string,
    comment: string | undefined,
    viewer: AuthUser,
    expectedUpdatedAt?: string,
    batchId?: string,
  ): Promise<{ id: string; status: TaskStatus }> {
    const task = await this.getTaskOrThrow(id);
    if (await this.isNewGoalWorkflow(task.cycleId)) return this.performGoalAction(task, viewer, 'reject', expectedUpdatedAt ?? task.updatedAt.toISOString(), comment, batchId);
    const isEmployee = task.employeeId === viewer.id;
    const isReviewer = task.managerId === viewer.id || hasHrCapability(viewer, 'performance_global_manage');
    if (!isEmployee && !isReviewer) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权退回该任务指标' });
    }

    let targetStatus: TaskStatus;
    if (task.status === 'indicator_confirming' && isEmployee) {
      targetStatus = 'indicator_reviewing';
    } else if (task.status === 'indicator_reviewing' && isReviewer) {
      targetStatus = 'indicator_drafting';
    } else {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '当前状态不允许退回指标',
      });
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const claimedUpdatedAt = await claimTaskVersion(
        tx,
        task.id,
        task.updatedAt.toISOString(),
        task.status,
      );
      if (hasHrCapability(viewer, 'performance_global_manage')) await assertCurrentModuleCapability(tx, viewer, 'performance_global_manage');
      return this.flowService.transitionTx(tx, {
        task,
        action: 'reject',
        targetStatus,
        actorId: viewer.id,
        comment,
        extraData: { reason: comment },
        taskUpdate: {
          indicatorConfirmedAt: null,
          updatedAt: claimedUpdatedAt,
        },
      });
    });

    if (isEmployee && task.managerId) {
      await this.notificationsService.create({
        userId: task.managerId,
        senderId: viewer.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'indicator_rejected',
        title: '指标已退回',
        content: `员工退回了考核指标${comment ? `：${comment}` : ''}，请重新调整。`,
      });
    }

    if (isEmployee) {
      await this.notifyHr(task, viewer, '指标已退回', `员工退回了考核指标${comment ? `：${comment}` : ''}，请重新调整。`);
    } else {
      await this.notificationsService.create({
        userId: task.employeeId,
        senderId: viewer.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'indicator_rejected',
        title: '指标退回修改',
        content: `主管退回了本周期绩效指标${comment ? `：${comment}` : ''}，请修改后重新提交。`,
      });
    }

    return { id: task.id, status: result.newStatus };
  }

  /** POST /tasks/:id/indicators/withdraw */
  async withdrawIndicators(
    id: string,
    dto: WithdrawIndicatorsDto,
    viewer: AuthUser,
  ): Promise<{ id: string; status: TaskStatus; updatedAt: string }> {
    const task = await this.getTaskOrThrow(id);
    this.assertEmployee(task, viewer);
    if (task.status !== 'indicator_reviewing') {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '当前状态不允许撤回目标',
      });
    }
    const newGoalWorkflow = await this.isNewGoalWorkflow(task.cycleId);
    assertTaskVersion(task.updatedAt, dto.expectedUpdatedAt);

    const claimedUpdatedAt = await this.prisma.$transaction(async (tx) => {
      const claimedUpdatedAt = await claimTaskVersion(
        tx,
        task.id,
        dto.expectedUpdatedAt,
        'indicator_reviewing',
      );
      const submission = await tx.flowRecord.findFirst({
        where: {
          taskId: task.id,
          nodeType: 'indicator_setting',
          action: 'submit',
          actorId: viewer.id,
          extraData: { path: ['type'], equals: 'indicator_employee_submitted' },
        },
        select: { id: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      });
      if (!submission) {
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: '未找到可撤回的目标提交记录',
        });
      }
      if (newGoalWorkflow) {
        const returned = await tx.flowRecord.findFirst({where: {taskId: task.id, createdAt: {gt: submission.createdAt}, extraData: {path: ['type'], equals: 'goal_returned'}}, select: {id: true}});
        if (returned) throw new ConflictException('目标已进入主管调整，请联系主管办理');
      }
      const reviewSaved = await tx.flowRecord.findFirst({
        where: {
          taskId: task.id,
          nodeType: 'indicator_setting',
          createdAt: { gt: submission.createdAt },
          extraData: { path: ['type'], equals: 'indicator_review_saved' },
        },
        select: { id: true },
      });
      if (reviewSaved) {
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: '主管已开始审核，请联系主管退回修改',
        });
      }

      const withdrawn = await tx.assessmentTask.update({
        where: { id: task.id },
        data: {
          status: 'indicator_drafting',
          indicatorSetAt: null,
          indicatorConfirmedAt: null,
          updatedAt: claimedUpdatedAt,
        },
      });
      await tx.flowRecord.create({
        data: {
          taskId: task.id,
          cycleId: task.cycleId,
          nodeType: 'indicator_setting',
          actorId: viewer.id,
          action: 'withdraw',
          extraData: { type: 'indicator_employee_withdrawn' },
        },
      });
      return new Date(Math.max(withdrawn.updatedAt.getTime(), claimedUpdatedAt.getTime()));
    });

    if (task.managerId) {
      try {
        await this.notificationsService.create({
          userId: task.managerId,
          senderId: viewer.id,
          cycleId: task.cycleId,
          taskId: task.id,
          type: 'indicator_setting_notice',
          title: '员工已撤回目标',
          content: `${viewer.name ?? '员工'}撤回了本周期目标，将修改后重新提交。`,
        });
      } catch (error) {
        this.logger.warn(`目标撤回已完成，但通知主管失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    return { id: task.id, status: 'indicator_drafting', updatedAt: claimedUpdatedAt.toISOString() };
  }

  /** POST /tasks/:id/indicator-proposal */
  async submitIndicatorProposal(
    id: string,
    dto: SubmitIndicatorProposalDto,
    viewer: AuthUser,
  ): Promise<{ id: string; submittedAt: Date }> {
    const task = await this.getTaskOrThrow(id);
    this.assertEmployee(task, viewer);
    const newGoalWorkflow = await this.isNewGoalWorkflow(task.cycleId);
    if (newGoalWorkflow && task.status !== 'indicator_drafting') throw new ConflictException('当前状态不允许保存员工目标草稿');

    if (task.status !== 'indicator_drafting' && task.status !== 'indicator_setting') {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '只有目标制定中才允许维护本周期考核指标',
      });
    }

    const validItems = this.normalizeIndicatorItems(dto.items ?? []);
    const note = dto.note?.trim() || null;
    if (!validItems.length) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '请至少填写一条指标草稿',
      });
    }

    await this.validateIndicatorItems(validItems, task, viewer);

    const record = await this.prisma.$transaction(async (tx) => {
      await claimTaskVersion(tx, task.id, task.updatedAt.toISOString(), task.status);
      await this.replaceIndicatorInstances(tx, task.id, validItems);
      await tx.assessmentTask.update({
        where: { id: task.id },
        data: { updatedAt: new Date() },
      });
      return tx.flowRecord.create({
        data: {
          taskId: task.id,
          cycleId: task.cycleId,
          nodeType: 'indicator_setting',
          action: 'comment',
          actorId: viewer.id,
          comment: note,
          extraData: {
            type: 'indicator_draft_saved',
            source: 'employee',
            count: validItems.length,
            note,
          },
        },
      });
    });

    const content = `${viewer.name ?? '员工'}提交了本周期指标草稿，请在定稿时参考。`;
    if (task.managerId) {
      await this.notificationsService.create({
        userId: task.managerId,
        senderId: viewer.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'indicator_setting_notice',
        title: '员工提交了指标草稿',
        content,
      });
    }
    await this.notifyHr(task, viewer, '员工提交了指标草稿', content);

    return { id: task.id, submittedAt: record.createdAt };
  }

  /** PUT /tasks/:id/indicators */
  async setIndicators(id: string, dto: SetIndicatorsDto, viewer: AuthUser): Promise<TaskDetail> {
    const task = this.requireActiveTask(await this.prisma.assessmentTask.findUnique({
      where: { id },
      include: { cycle: { select: { goalWorkflowVersion: true } } },
    }));
    const newGoalWorkflow = usesFiveStepGoalWorkflow(task.cycle.goalWorkflowVersion);
    assertTaskVersion(task.updatedAt, dto.expectedUpdatedAt);
    const isEmployee = task.employeeId === viewer.id;
    const isManager = task.managerId === viewer.id;
    const isAdmin = hasHrCapability(viewer, 'performance_global_manage');
    const action = dto.action ?? 'submit';
    const isDraftStatus = task.status === 'indicator_drafting' || task.status === 'indicator_setting';
    const isReviewStatus = task.status === 'indicator_reviewing' || task.status === 'indicator_setting';
    const actsAsEmployee = isEmployee && isDraftStatus;
    const actsAsReviewer = ((isManager && (!newGoalWorkflow || !isEmployee)) || (!newGoalWorkflow && isAdmin)) && isReviewStatus;
    if (newGoalWorkflow && isEmployee && isManager && isReviewStatus && !isDraftStatus) {
      throw new ForbiddenException('不能审核自己的目标，请退回员工填写环节办理');
    }

    if (!isEmployee && !isManager && (newGoalWorkflow || !isAdmin)) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权限维护该任务指标' });
    }
    if (!actsAsEmployee && !actsAsReviewer) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '只有目标制定中才允许维护本周期考核指标',
      });
    }

    const validItems = this.normalizeIndicatorItems(dto.instances ?? []);
    if (!validItems.length) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '请至少保留一条指标' });
    }
    const normalizedNames = validItems.map((item) => item.name.trim().toLocaleLowerCase());
    if (new Set(normalizedNames).size !== normalizedNames.length) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '目标名称不能重复' });
    }
    const totalWeight = validItems.reduce((sum, item) => sum + Number(item.weight ?? 0), 0);
    if (totalWeight > 1.000001) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '目标权重合计不能超过 100%' });
    }
    if (action === 'submit' && Math.abs(totalWeight - 1) > 0.000001) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '提交目标前权重合计必须为 100%' });
    }

    await this.validateIndicatorItems(validItems, task, viewer);

    const note = dto.note?.trim() || undefined;
    let submittedToReview = false;
    let approvedForEmployeeConfirm = false;
    let written: IndicatorReadback | undefined;
    await this.prisma.$transaction(async (tx) => {
      const claimedUpdatedAt = await claimTaskVersion(tx, task.id, dto.expectedUpdatedAt);
      if (hasHrCapability(viewer, 'performance_global_manage')) await assertCurrentModuleCapability(tx, viewer, 'performance_global_manage');
      written = await this.replaceIndicatorInstances(tx, task.id, validItems, claimedUpdatedAt);

      if (action === 'save') {
        // claimTaskVersion already persisted the new timestamp in this transaction.
        await tx.flowRecord.create({
          select: { id: true },
          data: {
            taskId: task.id,
            cycleId: task.cycleId,
            nodeType: 'indicator_setting',
            action: 'comment',
            actorId: viewer.id,
            comment: note,
            extraData: {
              type: actsAsEmployee ? 'indicator_draft_saved' : 'indicator_review_saved',
              source: actsAsEmployee ? 'employee' : isAdmin ? 'admin' : 'manager',
              count: validItems.length,
            },
          },
        });
        return;
      }

      if (newGoalWorkflow) {
        await this.advanceGoalTx(tx, task, viewer, claimedUpdatedAt, note);
        return;
      }

      if (actsAsEmployee) {
        await this.flowService.transitionTx(tx, {
          task,
          action: 'submit',
          targetStatus: 'indicator_reviewing',
          actorId: viewer.id,
          comment: note,
          extraData: {
            type: 'indicator_employee_submitted',
            source: 'employee',
            count: validItems.length,
          },
          taskUpdate: {
            updatedAt: claimedUpdatedAt,
          },
        });
        submittedToReview = true;
        return;
      }

      if (actsAsReviewer) {
        await this.flowService.transitionTx(tx, {
          task,
          action: 'submit',
          targetStatus: 'indicator_confirming',
          actorId: viewer.id,
          comment: note,
          extraData: {
            type: 'indicator_review_approved',
            source: isAdmin ? 'admin' : 'manager',
            count: validItems.length,
          },
          taskUpdate: {
            indicatorSetAt: new Date(),
            indicatorConfirmedAt: null,
            updatedAt: claimedUpdatedAt,
          },
        });
        approvedForEmployeeConfirm = true;
        return;
      }
    });

    if (newGoalWorkflow && action === 'submit') {
      // Use one post-commit read for the current handler and the authorized detail response.
      const fresh = await this.loadTaskDetailRow(id, written);
      assertLifecycleActive(fresh);
      await this.notifyGoalHandler(fresh, viewer);
      return this.projectTaskDetail(fresh, viewer);
    }
    if (approvedForEmployeeConfirm) {
      await this.notificationsService.create({
        userId: task.employeeId,
        senderId: viewer.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'indicator_setting_notice',
        title: '考核指标待确认',
        content: '主管已审核本周期正式考核指标，请进入“我的绩效”确认。',
        extraData: { action: 'employee_goal' },
      });
    }

    if (submittedToReview && task.managerId) {
      await this.notificationsService.create({
        userId: task.managerId,
        senderId: viewer.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'indicator_setting_notice',
        title: '员工提交了指标',
        content: `${viewer.name ?? '员工'}提交了本周期绩效指标，请主管审核。`,
      });
    }

    return this.projectTaskDetail(await this.loadTaskDetailRow(id, written), viewer);
  }
  /** PUT /tasks/:id/actual-value */
  async updateActualValues(
    id: string,
    dto: UpdateActualValueDto,
    viewer: AuthUser,
  ): Promise<{ id: string; updatedCount: number; updatedAt: string }> {
    const task = (await this.getTaskOrThrow(id, {
      goalChangeRequests: { where: { status: 'active' }, select: { id: true }, take: 1 },
    })) as AssessmentTask & { goalChangeRequests: Array<{ id: string }> };
    this.assertCanEditActualValue(task, viewer);
    if (await this.isNewGoalWorkflow(task.cycleId) && !task.goalApprovedAt) throw new ConflictException('目标尚未终审生效');

    if (!(['self_eval', 'manager_scoring'] as TaskStatus[]).includes(task.status)) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '当前状态不允许更新实际完成值',
      });
    }

    if (task.goalChangeRequests?.length && !dto.expectedUpdatedAt) throw taskVersionConflict();
    const expectedUpdatedAt = dto.expectedUpdatedAt ?? task.updatedAt.toISOString();
    assertTaskVersion(task.updatedAt, expectedUpdatedAt);

    const claimedUpdatedAt = await this.prisma.$transaction(async (tx) => {
      const claimedUpdatedAt = await claimTaskVersion(tx, task.id, expectedUpdatedAt, task.status);
      if (hasHrCapability(viewer, 'performance_global_manage')) await assertCurrentModuleCapability(tx, viewer, 'performance_global_manage');
      for (const item of dto.indicators) {
        await tx.indicatorInstance.update({
          where: { id: item.id, taskId: id, retiredAt: null },
          data: {
            actualValue: item.actualValue ?? null,
            actualNote: item.actualNote ?? null,
          },
        });
      }
      return claimedUpdatedAt;
    });

    return { id: task.id, updatedCount: dto.indicators.length, updatedAt: claimedUpdatedAt.toISOString() };
  }

  /** POST /tasks/:id/self-eval */
  async submitSelfEval(id: string, dto: SubmitSelfEvalDto, viewer: AuthUser): Promise<{ id: string; status: TaskStatus }> {
    const task = (await this.getTaskOrThrow(id, {
      snapshot: { select: { snapshotData: true } },
      indicatorInstances: { where: { retiredAt: null }, select: { id: true } },
      goalChangeRequests: { where: { status: 'active' }, select: { id: true }, take: 1 },
    })) as AssessmentTask & {
      snapshot?: { snapshotData: Prisma.JsonValue };
      indicatorInstances: Array<{ id: string }>;
      goalChangeRequests: Array<{ id: string }>;
    };
    this.assertEmployee(task, viewer);
    if (await this.isNewGoalWorkflow(task.cycleId) && !task.goalApprovedAt) throw new ConflictException('目标尚未终审生效');
    if (task.status !== 'self_eval') {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: task.status === 'goal_confirmed'
          ? '自评尚未开放，请在开放时间后操作'
          : '当前状态不允许提交自评',
      });
    }

    if (task.goalChangeRequests?.length && !dto.expectedUpdatedAt) throw taskVersionConflict();
    const expectedUpdatedAt = dto.expectedUpdatedAt ?? task.updatedAt.toISOString();
    assertTaskVersion(task.updatedAt, expectedUpdatedAt);

    await this.taskAttachments.assertCanAttach(id, 'self', dto.summary.attachments, viewer);
    const submittedIds = (dto.indicators ?? []).map(item => item.id);
    const submittedIdSet = new Set(submittedIds);
    if (submittedIds.length !== submittedIdSet.size
      || submittedIds.length !== task.indicatorInstances.length
      || !task.indicatorInstances.every(item => submittedIdSet.has(item.id))) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '请刷新目标后，为每一项当前考核指标填写自评' });
    }
    const snapshotData = (task.snapshot?.snapshotData ?? {}) as { maxScore?: number };
    const maxScore = typeof snapshotData.maxScore === 'number' ? snapshotData.maxScore : 100;

    // 校验分数范围
    for (const item of dto.indicators) {
      this.scoringService.validateScore(item.selfScore, maxScore);
    }

    await this.prisma.$transaction(async (tx) => {
      const claimedUpdatedAt = await claimTaskVersion(tx, task.id, expectedUpdatedAt, task.status);
      for (const item of dto.indicators) {
        await tx.indicatorInstance.update({
          where: { id: item.id, taskId: id, retiredAt: null },
          data: {
            selfScore: item.selfScore,
            selfComment: item.selfComment ?? null,
          },
        });
      }

      await tx.selfEvalSummary.upsert({
        where: { taskId: id },
        create: {
          taskId: id,
          achievements: dto.summary.achievements ?? null,
          improvements: dto.summary.improvements ?? null,
          suggestions: dto.summary.suggestions ?? null,
          nextGoals: dto.summary.nextGoals ?? null,
          supportNeeded: dto.summary.supportNeeded ?? null,
          attachments: (dto.summary.attachments as Prisma.InputJsonValue) ?? [],
          submittedAt: new Date(),
        },
        update: {
          achievements: dto.summary.achievements ?? null,
          improvements: dto.summary.improvements ?? null,
          suggestions: dto.summary.suggestions ?? null,
          nextGoals: dto.summary.nextGoals ?? null,
          supportNeeded: dto.summary.supportNeeded ?? null,
          attachments: (dto.summary.attachments as Prisma.InputJsonValue) ?? [],
          submittedAt: new Date(),
        },
      });

      const targetStatus = task.managerId ? 'manager_scoring' : 'hr_calibration';
      await this.flowService.transitionTx(tx, {
        task,
        action: 'submit',
        targetStatus,
        actorId: viewer.id,
        taskUpdate: { selfEvalSubmittedAt: new Date(), updatedAt: claimedUpdatedAt },
      });
    });

    if (task.managerId) {
      await this.notificationsService.create({
        userId: task.managerId,
        senderId: viewer.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'self_eval_submitted',
        title: '员工已提交自评',
        content: '您的下属已完成自评，请及时进行主管评分。',
      });
    }

    return { id: task.id, status: task.managerId ? 'manager_scoring' : 'hr_calibration' };
  }

  /** PUT /tasks/:id/manager-evaluation-draft */
  async saveManagerEvaluationDraft(
    id: string,
    dto: SaveManagerEvaluationDraftDto,
    viewer: AuthUser,
  ): Promise<{ id: string; status: TaskStatus; updatedAt: string }> {
    const task = (await this.getTaskOrThrow(id, {
      snapshot: { select: { snapshotData: true } },
      cycle: { select: { workflowVersion: true } },
      periods: { select: { id: true, status: true }, take: 1 },
    })) as AssessmentTask & {
      snapshot?: { snapshotData: Prisma.JsonValue };
      cycle: { workflowVersion: number };
      periods: Array<{ id: string; status: AssessmentPeriodStatus }>;
    };
    this.assertManager(task, viewer);
    this.assertLegacyManagerEvaluationAllowed(task);
    this.assertManagerScoring(task);
    assertTaskVersion(task.updatedAt, dto.expectedUpdatedAt);

    await this.taskAttachments.assertCanAttach(id, 'manager', dto.evalSummary.attachments, viewer);

    const snapshotData = (task.snapshot?.snapshotData ?? {}) as { maxScore?: number };
    const maxScore = typeof snapshotData.maxScore === 'number' ? snapshotData.maxScore : 100;
    for (const item of dto.indicators ?? []) {
      if (item.managerScore != null) {
        this.scoringService.validateScore(item.managerScore, maxScore);
      }
    }

    const claimedUpdatedAt = await this.prisma.$transaction(async (tx) => {
      const claimedUpdatedAt = await claimTaskVersion(tx, task.id, dto.expectedUpdatedAt);

      for (const item of dto.indicators ?? []) {
        const data: Prisma.IndicatorInstanceUpdateInput = {};
        if (item.managerScore !== undefined) data.managerScore = item.managerScore;
        if (item.managerComment !== undefined) data.managerComment = item.managerComment;
        if (item.extraScores !== undefined) {
          data.extraScores = item.extraScores as unknown as Prisma.InputJsonValue;
        }
        if (Object.keys(data).length > 0) {
          await tx.indicatorInstance.update({
            where: { id: item.id, taskId: task.id, retiredAt: null },
            data,
          });
        }
      }

      const summaryData: Prisma.ManagerEvalSummaryUncheckedUpdateInput = {};
      if (dto.evalSummary.strengths !== undefined) {
        summaryData.strengths = dto.evalSummary.strengths || null;
      }
      if (dto.evalSummary.improvements !== undefined) {
        summaryData.improvements = dto.evalSummary.improvements || null;
      }
      if (dto.evalSummary.developmentPlan !== undefined) {
        summaryData.developmentPlan = dto.evalSummary.developmentPlan || null;
      }
      if (dto.evalSummary.attachments !== undefined) {
        summaryData.attachments = dto.evalSummary.attachments as Prisma.InputJsonValue;
      }

      await tx.managerEvalSummary.upsert({
        where: { taskId: task.id },
        create: {
          taskId: task.id,
          strengths: dto.evalSummary.strengths ?? null,
          improvements: dto.evalSummary.improvements ?? null,
          developmentPlan: dto.evalSummary.developmentPlan ?? null,
          attachments: (dto.evalSummary.attachments as Prisma.InputJsonValue) ?? [],
          submittedAt: null,
        },
        update: { ...summaryData, submittedAt: null },
      });

      await tx.assessmentTask.update({
        where: { id: task.id },
        data: { updatedAt: claimedUpdatedAt },
      });
      await tx.flowRecord.create({
        data: {
          taskId: task.id,
          cycleId: task.cycleId,
          nodeType: 'manager_score',
          actorId: viewer.id,
          action: 'comment',
          extraData: { type: 'manager_evaluation_draft_saved' },
        },
      });
      return claimedUpdatedAt;
    });

    return { id: task.id, status: 'manager_scoring', updatedAt: claimedUpdatedAt.toISOString() };
  }

  /** POST /tasks/:id/manager-score */
  async submitManagerScore(
    id: string,
    dto: SubmitManagerScoreDto,
    viewer: AuthUser,
  ): Promise<{ id: string; status: TaskStatus }> {
    const task = (await this.getTaskOrThrow(id, {
      snapshot: { select: { snapshotData: true } },
      indicatorInstances: { where: { retiredAt: null }, select: { id: true, indicatorType: true } },
      cycle: { select: { workflowVersion: true } },
      periods: { select: { id: true, status: true }, take: 1 },
    })) as AssessmentTask & {
      snapshot?: { snapshotData: Prisma.JsonValue };
      indicatorInstances: Array<{ id: string; indicatorType: string }>;
      cycle: { workflowVersion: number };
      periods: Array<{ id: string; status: AssessmentPeriodStatus }>;
    };
    this.assertManager(task, viewer);
    this.assertLegacyManagerEvaluationAllowed(task);
    this.assertManagerScoring(task);
    assertTaskVersion(task.updatedAt, dto.expectedUpdatedAt);
    this.assertCompleteManagerScores(task.indicatorInstances, dto);

    await this.taskAttachments.assertCanAttach(id, 'manager', dto.evalSummary.attachments, viewer);

    const snapshotData = (task.snapshot?.snapshotData ?? {}) as { maxScore?: number };
    const maxScore = typeof snapshotData.maxScore === 'number' ? snapshotData.maxScore : 100;

    if (dto.veto?.isVeto && (!dto.veto.vetoReason || dto.veto.vetoReason.trim() === '')) {
      throw new ConflictException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '一票否决必须填写原因',
      });
    }
    if (dto.veto?.isVeto && !task.indicatorInstances.some((indicator) => indicator.indicatorType === 'veto')) {
      throw new ConflictException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '当前考核任务不包含一票否决指标',
      });
    }

    // 直属上级即部门负责人时合并办理；被考核员工本人即部门负责人时禁止本人复核，均直接到绩效校准。
    const targetStatus = shouldSkipDepartmentReview(task) ? 'hr_calibration' : 'dept_review';
    const selfDeptReviewSkipped = isSelfDepartmentReviewSkipped(task);
    const submittedAt = new Date();

    await this.prisma.$transaction(async (tx) => {
      const claimedUpdatedAt = await claimTaskVersion(tx, task.id, dto.expectedUpdatedAt);

      for (const item of dto.indicators) {
        this.scoringService.validateScore(item.managerScore, maxScore);
        const extraSum = item.extraScores?.reduce((sum, e) => sum + e.value, 0) ?? 0;
        const finalScore = Math.max(0, Math.min(maxScore, item.managerScore + extraSum));
        await tx.indicatorInstance.update({
          where: { id: item.id, taskId: id, retiredAt: null },
          data: {
            managerScore: item.managerScore,
            managerComment: item.managerComment ?? null,
            extraScores: (item.extraScores ?? []) as unknown as Prisma.InputJsonValue,
            finalScore,
          },
        });
      }

      await tx.managerEvalSummary.upsert({
        where: { taskId: id },
        create: {
          taskId: id,
          strengths: dto.evalSummary.strengths ?? null,
          improvements: dto.evalSummary.improvements ?? null,
          developmentPlan: dto.evalSummary.developmentPlan ?? null,
          attachments: (dto.evalSummary.attachments as Prisma.InputJsonValue) ?? [],
          submittedAt,
        },
        update: {
          strengths: dto.evalSummary.strengths ?? null,
          improvements: dto.evalSummary.improvements ?? null,
          developmentPlan: dto.evalSummary.developmentPlan ?? null,
          attachments: (dto.evalSummary.attachments as Prisma.InputJsonValue) ?? [],
          submittedAt,
        },
      });

      const [instances, gradeConfig] = await Promise.all([
        tx.indicatorInstance.findMany({ where: { taskId: id, retiredAt: null } }),
        tx.systemConfig.findUnique({ where: { key: 'grade_score_mapping' } }),
      ]);
      const scorable = instances.map((ind) => this.scoringService.toScorableIndicator(ind));
      const scoreResult = this.scoringService.calcTaskTotal(scorable);
      const mapping = (gradeConfig?.value as Record<string, number> | undefined) ?? { A: 90, B: 75, C: 60 };
      scoreResult.rawGrade = this.scoringService.calcRawGrade(scoreResult.totalScore, mapping);

      if (dto.veto?.isVeto) {
        scoreResult.rawGrade = 'D';
      }

      const vetoReason = dto.veto?.isVeto ? dto.veto.vetoReason!.trim() : null;
      const resetCalibration = {
        calibratedGrade: dto.veto?.isVeto ? ('D' as const) : null,
        calibrationNote: null,
        coefficient: null,
        hrCalibratorId: null,
        hrCalibratedAt: null,
      };
      await tx.gradeResult.upsert({
        where: { taskId: id },
        create: {
          taskId: id,
          calculatedScore: scoreResult.totalScore,
          rawGrade: scoreResult.rawGrade,
          isVeto: dto.veto?.isVeto ?? false,
          vetoReason,
          vetoOperatorId: dto.veto?.isVeto ? viewer.id : null,
          ...resetCalibration,
        },
        update: {
          calculatedScore: scoreResult.totalScore,
          rawGrade: scoreResult.rawGrade,
          isVeto: dto.veto?.isVeto ?? false,
          vetoReason,
          vetoOperatorId: dto.veto?.isVeto ? viewer.id : null,
          ...resetCalibration,
        },
      });

      await this.flowService.transitionTx(tx, {
        task,
        action: 'submit',
        targetStatus,
        actorId: viewer.id,
        extraData: selfDeptReviewSkipped
          ? { type: 'manager_score_submitted', departmentReviewSkipped: 'employee_is_dept_head' }
          : undefined,
        taskUpdate: { managerScoredAt: submittedAt, updatedAt: claimedUpdatedAt },
      });
    });

    try {
      const notifyUserId = targetStatus === 'hr_calibration' ? null : task.deptHeadId;
      if (notifyUserId) {
        await this.notificationsService.create({
          userId: notifyUserId,
          senderId: viewer.id,
          cycleId: task.cycleId,
          taskId: task.id,
          type: 'manager_score_submitted',
          title: '主管评分待复核',
          content: '主管已完成评分，请进行部门负责人复核。',
        });
      } else {
        await this.notifyHr(task, viewer, '主管评分待绩效校准', '主管已完成评分，请进行绩效校准。', true);
      }
    } catch (error) {
      this.logger.error(
        `manager score notification failed for task ${task.id}`,
        error instanceof Error ? error.stack ?? error.message : String(error),
      );
    }

    return { id: task.id, status: targetStatus };
  }

  /** POST /tasks/:id/manager-score/withdraw */
  async withdrawManagerScore(
    id: string,
    dto: WithdrawManagerScoreDto,
    viewer: AuthUser,
  ): Promise<{ id: string; status: TaskStatus; updatedAt: string }> {
    const task = await this.getTaskOrThrow(id);
    this.assertManager(task, viewer);

    const directNextStatus = shouldSkipDepartmentReview(task) ? 'hr_calibration' : 'dept_review';
    if (task.status !== directNextStatus || !task.managerScoredAt) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '当前状态不允许撤回主管评分',
      });
    }
    if (task.deptReviewedAt || task.hrCalibratedAt) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '下一节点已处理，不能撤回主管评分',
      });
    }
    assertTaskVersion(task.updatedAt, dto.expectedUpdatedAt);

    const claimedUpdatedAt = await this.prisma.$transaction(async (tx) => {
      const claimedUpdatedAt = await claimTaskVersion(tx, task.id, dto.expectedUpdatedAt, directNextStatus);
      const downstreamRecord = await tx.flowRecord.findFirst({
        where: {
          taskId: task.id,
          createdAt: { gt: task.managerScoredAt! },
          nodeType: {
            in: ['dept_review', 'hr_calibration', 'approval', 'publish', 'employee_confirm', 'appeal'],
          },
        },
        select: { id: true },
      });
      if (downstreamRecord) {
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: '下一节点已处理，不能撤回主管评分',
        });
      }

      const gradeResult = await tx.gradeResult.findUnique({
        where: { taskId: task.id },
        select: {
          calibratedGrade: true,
          calibrationNote: true,
          coefficient: true,
          hrCalibratorId: true,
          hrCalibratedAt: true,
          isVeto: true,
          vetoOperatorId: true,
        },
      });
      const managerOwnedVeto =
        gradeResult?.isVeto === true &&
        gradeResult.vetoOperatorId === task.managerId &&
        gradeResult.calibratedGrade === 'D';
      const hasHrCalibrationActivity =
        gradeResult != null &&
        (gradeResult.hrCalibratedAt != null ||
          gradeResult.hrCalibratorId != null ||
          gradeResult.coefficient != null ||
          gradeResult.calibrationNote != null ||
          (gradeResult.calibratedGrade != null && !managerOwnedVeto) ||
          (gradeResult.isVeto && !managerOwnedVeto) ||
          (!gradeResult.isVeto && gradeResult.vetoOperatorId != null));
      if (hasHrCalibrationActivity) {
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: 'HR 已开始校准，不能撤回主管评分',
        });
      }

      const withdrawn = await tx.assessmentTask.update({
        where: { id: task.id },
        data: {
          status: 'manager_scoring',
          managerScoredAt: null,
          updatedAt: claimedUpdatedAt,
        },
      });
      await tx.managerEvalSummary.update({
        where: { taskId: task.id },
        data: { submittedAt: null },
      });
      await tx.flowRecord.create({
        data: {
          taskId: task.id,
          cycleId: task.cycleId,
          nodeType: 'manager_score',
          actorId: viewer.id,
          action: 'withdraw',
          extraData: { type: 'manager_score_withdrawn' },
        },
      });
      return new Date(Math.max(withdrawn.updatedAt.getTime(), claimedUpdatedAt.getTime()));
    });

    return { id: task.id, status: 'manager_scoring', updatedAt: claimedUpdatedAt.toISOString() };
  }

  /** POST /tasks/:id/dept-review */
  async deptReview(id: string, dto: DeptReviewDto, viewer: AuthUser): Promise<{ id: string; status: TaskStatus }> {
    const task = await this.getTaskOrThrow(id);
    this.assertDeptHead(task, viewer);

    if (dto.action === 'approve') {
      await this.prisma.$transaction(async (tx) => {
        const claimedUpdatedAt = await claimTaskVersion(
          tx,
          task.id,
          task.updatedAt.toISOString(),
          'dept_review',
        );
        await this.flowService.transitionTx(tx, {
          task,
          action: 'approve',
          targetStatus: 'hr_calibration',
          actorId: viewer.id,
          comment: dto.comment,
          taskUpdate: { deptReviewedAt: new Date(), updatedAt: claimedUpdatedAt },
        });
      });

      await this.notifyHr(task, viewer, '部门复核通过，待绩效校准', '部门负责人已复核通过，请进行绩效校准。', true);
      return { id: task.id, status: 'hr_calibration' };
    }

    // reject
    const claimedUpdatedAt = await this.prisma.$transaction(async (tx) => {
      const claimedUpdatedAt = await claimTaskVersion(
        tx,
        task.id,
        task.updatedAt.toISOString(),
        'dept_review',
      );
      await this.flowService.transitionTx(tx, {
        task,
        action: 'reject',
        targetStatus: 'manager_scoring',
        actorId: viewer.id,
        comment: dto.comment,
        taskUpdate: { deptReviewedAt: null, updatedAt: claimedUpdatedAt },
      });
    });

    if (task.managerId) {
      await this.notificationsService.create({
        userId: task.managerId,
        senderId: viewer.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'dept_review_rejected',
        title: '部门复核未通过',
        content: `部门负责人驳回了评分${dto.comment ? `：${dto.comment}` : ''}，请重新评分。`,
      });
    }

    return { id: task.id, status: 'manager_scoring' };
  }

  /** POST /tasks/:id/employee-confirm */
  async employeeConfirm(id: string, viewer: AuthUser): Promise<{ id: string; status: TaskStatus }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "assessment_tasks" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
      const task = await tx.assessmentTask.findUnique({ where: { id }, include: { gradeResult: true } });
      if (!task) throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核任务不存在' });
      assertLifecycleActive(task);
      this.assertEmployee(task, viewer);
      const legacy = task.status === 'published' && isResultPublished(task);
      if (task.isExempt || task.employeeConfirmedAt || task.gradeResult?.employeeConfirmedAt || (!legacy && (
        task.status !== 'approval' || !task.approvedAt || !task.gradeResult?.approvedAt || isResultPublished(task)
      ))) throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '结果尚未审批通过、已经确认或状态已变化，请刷新后重试' });
      const now = new Date();
      await this.flowService.transitionTx(tx, {
        task, action: 'approve', targetStatus: 'confirmed', actorId: viewer.id,
        comment: '员工确认绩效结果', taskUpdate: { employeeConfirmedAt: now },
      });
      await tx.gradeResult.updateMany({ where: { taskId: id }, data: { employeeConfirmedAt: now } });
      const pending = await tx.appeal.findMany({ where: { taskId: id, status: 'pending' } });
      for (const appeal of pending) {
        const record = await tx.flowRecord.findFirst({ where: {
          taskId: id, nodeType: 'appeal',
          AND: [{ extraData: { path: ['type'], equals: 'prepublication_appeal' } }, { extraData: { path: ['appealId'], equals: appeal.id } }],
        }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        if (!record) continue;
        const original = (record.extraData as Prisma.JsonObject)?.originalResult as Prisma.JsonObject | undefined;
        const previousGrade = original?.calibratedGrade ?? original?.rawGrade;
        const currentGrade = task.gradeResult?.calibratedGrade ?? task.gradeResult?.rawGrade;
        await tx.appeal.update({ where: { id: appeal.id }, data: {
          status: 'resolved', hrResolvedAt: now, finalResult: previousGrade === currentGrade ? 'maintained' : 'modified',
          hrResolution: '已沿原评定审批流程重新办理，员工已再次确认结果',
        } });
      }
      await tx.auditLog.create({ data: { userId: viewer.id, action: 'employee_confirm_result', entityType: 'assessment_task', entityId: id,
        newValue: { employeeConfirmedAt: now.toISOString(), status: 'confirmed' } } });
      return { id: task.id, status: 'confirmed' as TaskStatus };
    });
  }

  /** 员工对待确认结果提出异议；仅记录任务流转，不写入 HR 申诉台账。 */
  async employeeDisagree(id: string, reason: string, viewer: AuthUser): Promise<{ id: string; status: TaskStatus }> {
    const normalizedReason = reason.trim();
    if (!normalizedReason) throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '请填写异议原因' });
    if (reason.length > 2000) throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '异议原因不能超过2000字' });
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "assessment_tasks" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
      const task = await tx.assessmentTask.findUnique({ where: { id }, include: { gradeResult: true } });
      if (!task) throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核任务不存在' });
      assertLifecycleActive(task);
      if (task.employeeId !== viewer.id || viewer.isAssessorOnly) {
        throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '只能对本人的绩效结果提出异议' });
      }
      if (task.isExempt || task.status !== 'approval' || !task.approvedAt || !task.gradeResult?.approvedAt
        || task.employeeConfirmedAt || task.gradeResult.employeeConfirmedAt || isResultPublished(task) || !task.managerId) {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '结果不在待确认环节，请刷新后重试' });
      }
      await this.flowService.transitionTx(tx, {
        task, action: 'reject', targetStatus: 'manager_scoring',
        actorId: viewer.id, comment: normalizedReason, extraData: { type: 'employee_result_objection' },
        taskUpdate: { approvedAt: null, employeeConfirmedAt: null, managerScoredAt: null, deptReviewedAt: null, hrCalibratedAt: null },
      });
      await tx.gradeResult.update({ where: { taskId: id }, data: {
        approvedAt: null, approverId: null, employeeConfirmedAt: null, hrCalibratedAt: null, hrCalibratorId: null,
        calibratedGrade: null, calibrationNote: null, coefficient: null,
        isVeto: false, vetoReason: null, vetoOperatorId: null,
      } });
      await tx.auditLog.create({ data: {
        userId: viewer.id, action: 'employee_disagree_result', entityType: 'assessment_task', entityId: id,
        newValue: { reason: normalizedReason, status: 'manager_scoring' },
      } });
      await tx.notificationLog.create({ data: {
        userId: task.managerId, senderId: viewer.id, taskId: id, cycleId: task.cycleId,
        type: 'employee_result_objection', title: '绩效结果需要重新评定',
        content: '员工对绩效结果提出异议，请查看异议原因并重新评定周期结果。',
        channel: 'system', status: 'sent', sentAt: new Date(),
      } });
      return { id, status: 'manager_scoring' as TaskStatus };
    });
  }

  // ---------------------------------------------------------------------------
  // 权限与辅助
  // ---------------------------------------------------------------------------

  private async getTaskOrThrow(
    id: string,
    include?: Prisma.AssessmentTaskInclude,
  ): Promise<AssessmentTask & { snapshot?: { snapshotData: Prisma.JsonValue } }> {
    const task = await this.prisma.assessmentTask.findUnique({
      where: { id },
      include,
    });
    return this.requireActiveTask<AssessmentTask>(task);
  }

  private requireActiveTask<T extends AssessmentTask>(task: T | null): T {
    if (!task) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '考核任务不存在' });
    }
    assertLifecycleActive(task);
    return task;
  }

  private assertEmployee(task: AssessmentTask, viewer: AuthUser): void {
    if (task.employeeId !== viewer.id) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '仅员工本人可操作' });
    }
  }

  private assertManager(task: AssessmentTask, viewer: AuthUser): void {
    if (task.managerId !== viewer.id) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '仅主管本人可操作' });
    }
  }

  private assertLegacyManagerEvaluationAllowed(task: AssessmentTask & {
    cycle?: { workflowVersion: number };
    periods?: Array<{ id: string }>;
  }): void {
    if (task.cycle?.workflowVersion === 2 && task.periods?.length) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '本周期使用月度自评，请在对应月份完成主管月度评分',
      });
    }
  }

  private assertManagerScoring(task: AssessmentTask): void {
    if (task.status !== 'manager_scoring') {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '当前状态不允许保存或提交主管评分',
      });
    }
  }

  private assertCompleteManagerScores(
    indicators: Array<{ id: string; indicatorType: string }>,
    dto: SubmitManagerScoreDto,
  ): void {
    const expectedIds = indicators
      .filter((indicator) => indicator.indicatorType !== 'veto')
      .map((indicator) => indicator.id);
    const submittedIds = (dto.indicators ?? []).map((indicator) => indicator.id);
    const submittedIdSet = new Set(submittedIds);
    const isComplete =
      submittedIds.length === submittedIdSet.size &&
      submittedIds.length === expectedIds.length &&
      expectedIds.every((indicatorId) => submittedIdSet.has(indicatorId)) &&
      dto.indicators.every(
        (indicator) =>
          typeof indicator.managerScore === 'number' && Number.isFinite(indicator.managerScore),
      );

    if (!isComplete) {
      throw new ConflictException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '请为每一项考核指标填写主管评分',
      });
    }
  }

  private assertDeptHead(task: AssessmentTask, viewer: AuthUser): void {
    if (task.employeeId === viewer.id) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '被考核员工本人不能进行部门复核' });
    }
    if (task.deptHeadId !== viewer.id) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '仅部门负责人可操作' });
    }
  }

  private assertCanEditActualValue(task: AssessmentTask, viewer: AuthUser): void {
    const allowed =
      task.employeeId === viewer.id ||
      task.managerId === viewer.id ||
      hasHrCapability(viewer, 'performance_global_manage');
    if (!allowed) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权限更新实际完成值' });
    }
  }

  private assertCanView(task: AssessmentTask, viewer: AuthUser): void {
    if (!canViewTask(task, viewer)) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权限查看该考核任务' });
    }
  }

  private async hasEmployeeIndicatorConfirmation(taskId: string, employeeId: string): Promise<boolean> {
    const records = await this.prisma.flowRecord.findMany({
      where: {
        taskId,
        actorId: employeeId,
        nodeType: 'indicator_setting',
      },
      select: { extraData: true },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    return records.some((record) => {
      const extraData = record.extraData;
      if (!extraData || typeof extraData !== 'object' || Array.isArray(extraData)) return false;
      const data = extraData as { type?: unknown; source?: unknown };
      return data.source === 'employee' && String(data.type) === 'indicator_employee_confirmed';
    });
  }

  private async notifyHr(
    task: AssessmentTask,
    sender: AuthUser,
    title: string,
    content: string,
    calibration = false,
  ): Promise<void> {
    // 通知周期明确指定的 HR 负责人。
    const cycle = await this.prisma.assessmentCycle.findUnique({
      where: { id: task.cycleId },
      select: { hrOwnerId: true },
    });
    const userId = calibration
      ? await resolveCalibrationRecipient(this.prisma, task, cycle?.hrOwnerId ?? null)
      : cycle?.hrOwnerId;
    if (userId) {
      await this.notificationsService.create({
        userId,
        senderId: sender.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'hr_calibration_notice',
        title,
        content,
      });
    }
  }

  private normalizeIndicatorItems(items: SetIndicatorItemDto[]): SetIndicatorItemDto[] {
    const valid: SetIndicatorItemDto[] = [];

    for (const [index, item] of (items ?? []).entries()) {
      const name = item.name?.trim();
      if (!name) continue;
      const legacyTarget = (item as SetIndicatorItemDto & { target?: string }).target?.trim();
      const legacyStandard = (item as SetIndicatorItemDto & { standard?: string }).standard?.trim();
      const visibilityScopes = normalizeIndicatorVisibilityScopes(item);
      valid.push({
        templateIndicatorId: item.templateIndicatorId,
        name,
        description: item.description?.trim() || legacyTarget || undefined,
        scoringStandard: item.scoringStandard?.trim() || legacyStandard || undefined,
        dataSource: item.dataSource?.trim() || undefined,
        dataCaliber: item.dataCaliber?.trim() || undefined,
        targetValue: item.targetValue,
        targetValueText: item.targetValueText?.trim() || undefined,
        unit: item.unit?.trim() || undefined,
        weight: item.weight,
        indicatorType: item.indicatorType ?? 'kpi',
        dimensionName: item.dimensionName?.trim() || 'KPI维度',
        dimensionWeight: item.dimensionWeight ?? 1,
        sortOrder: item.sortOrder ?? index,
        visibilityScope: legacyVisibilityScope(visibilityScopes),
        visibilityScopes,
        visibleDepartmentIds: [...new Set(item.visibleDepartmentIds ?? [])],
        visibleUserIds: [...new Set(item.visibleUserIds ?? [])],
        alignedObjectiveIds: [...new Set(item.alignedObjectiveIds ?? [])],
        alignedParentIndicatorIds: [...new Set(item.alignedParentIndicatorIds ?? [])],
      });
    }

    const defaultWeight = valid.length ? 1 / valid.length : 0;
    return valid.map((item, index) => ({
      ...item,
      weight: item.weight ?? defaultWeight,
      sortOrder: item.sortOrder ?? index,
    }));
  }

  private async validateIndicatorItems(items: SetIndicatorItemDto[], task: AssessmentTask, viewer: AuthUser) {
    await this.indicatorVisibility.validateSelection(items, task, viewer);
    await this.objectivesService.assertIndicatorAlignmentCandidateIds(
      task,
      [...new Set(items.flatMap(item => item.alignedParentIndicatorIds ?? []))],
      viewer,
    );
  }

  private async replaceIndicatorInstances(
    tx: Prisma.TransactionClient,
    taskId: string,
    items: SetIndicatorItemDto[],
    readbackVersion?: Date,
  ): Promise<IndicatorReadback | undefined> {
    await tx.indicatorInstance.deleteMany({ where: { taskId, retiredAt: null } });
    if (!items.length) return;
    // Allocate IDs before inserting so every relation stays tied to its own row, regardless of sort order.
    const rows = items.map((item, index) => ({
      id: randomUUID(),
      taskId,
      templateIndicatorId: item.templateIndicatorId || null,
      name: item.name.trim(),
      description: item.description || null,
      scoringStandard: item.scoringStandard || null,
      dataSource: item.dataSource || null,
      dataCaliber: item.dataCaliber || null,
      targetValue: item.targetValue != null ? new Prisma.Decimal(item.targetValue.toString()) : null,
      targetValueText: item.targetValueText || null,
      unit: item.unit || null,
      weight: new Prisma.Decimal((item.weight ?? 0).toString()),
      indicatorType: item.indicatorType ?? 'kpi',
      dimensionName: item.dimensionName || null,
      dimensionWeight: new Prisma.Decimal((item.dimensionWeight ?? 1).toString()),
      sortOrder: item.sortOrder ?? index,
      visibilityScope: item.visibilityScope,
    }));
    await tx.indicatorInstance.createMany({ data: rows });

    const rules: Prisma.IndicatorVisibilityRuleCreateManyInput[] = [];
    const departments: Prisma.IndicatorVisibilityDepartmentCreateManyInput[] = [];
    const users: Prisma.IndicatorVisibilityUserCreateManyInput[] = [];
    const objectives: Prisma.IndicatorObjectiveAlignmentCreateManyInput[] = [];
    const parents: Prisma.IndicatorInstanceAlignmentCreateManyInput[] = [];
    for (const [index, item] of items.entries()) {
      const indicatorInstanceId = rows[index].id;
      for (const scope of item.visibilityScopes ?? [IndicatorVisibilityScope.supervisors]) {
        rules.push({ indicatorInstanceId, scope });
      }
      for (const departmentId of item.visibleDepartmentIds) departments.push({ indicatorInstanceId, departmentId });
      for (const userId of item.visibleUserIds) users.push({ indicatorInstanceId, userId });
      for (const objectiveId of item.alignedObjectiveIds) objectives.push({ indicatorInstanceId, objectiveId });
      for (const parentIndicatorId of item.alignedParentIndicatorIds ?? []) {
        parents.push({ childIndicatorId: indicatorInstanceId, parentIndicatorId });
      }
    }
    if (rules.length) await tx.indicatorVisibilityRule.createMany({ data: rules });
    if (departments.length) await tx.indicatorVisibilityDepartment.createMany({ data: departments });
    if (users.length) await tx.indicatorVisibilityUser.createMany({ data: users });
    if (objectives.length) await tx.indicatorObjectiveAlignment.createMany({ data: objectives });
    if (parents.length) await tx.indicatorInstanceAlignment.createMany({ data: parents });

    // Links are created only with fresh instance IDs. Never reuse their contents or
    // authorization decisions: nonempty relations may have changed through FK cascades.
    if (!readbackVersion || (departments.length && users.length && objectives.length && parents.length)) return;
    return {
      updatedAt: readbackVersion,
      ids: new Set<string>(rows.map(row => row.id)),
      departments: departments.length > 0,
      users: users.length > 0,
      objectives: objectives.length > 0,
      parents: parents.length > 0,
    };
  }

  private buildTaskDetail(
    task: any,
    visibleObjectives = new Map<string, TaskDetail['indicatorInstances'][number]['alignedObjectives'][number]>(),
    visibleParentIndicators = new Map<string, {
      id: string;
      name: string;
      owner: { id: string; name: string };
    }>(),
  ): TaskDetail {
    return {
      id: task.id,
      cycleId: task.cycleId,
      cycleName: task.cycle?.name ?? '',
      employeeId: task.employeeId,
      employeeName: task.employee?.name ?? '',
      employeeNo: task.employee?.employeeNo ?? null,
      position: task.employee?.position ?? null,
      deptId: task.deptId,
      deptName: task.dept?.name ?? null,
      managerId: task.managerId,
      managerName: task.manager?.name ?? null,
      deptHeadId: task.deptHeadId ?? null,
      deptHeadName: task.deptHead?.name ?? null,
      approverId: task.approverId ?? null,
      approverName: task.approver?.name ?? null,
      workflowVersion: task.cycle?.workflowVersion ?? 1,
      goalWorkflowVersion: task.cycle?.goalWorkflowVersion ?? 1,
      goalApprovedAt: task.goalApprovedAt ?? null,
      indicatorConfirmedAt: task.indicatorConfirmedAt ?? null,
      managerStageState: getManagerStageState(task),
      periods: (task.periods ?? []).map((period: any) => ({
        id: period.id,
        periodKey: period.periodKey,
        periodType: period.periodType,
        sequence: period.sequence,
        status: period.status,
        selfEvalOpenAt: period.selfEvalOpenAt,
        selfEvalDueAt: period.selfEvalDueAt,
        managerDueAt: period.managerDueAt,
        employeeSubmittedAt: period.employeeSubmittedAt,
        managerSubmittedAt: period.managerSubmittedAt,
      })),
      status: task.status,
      isExempt: task.isExempt,
      exemptReason: task.exemptReason,
      managerScoredAt: task.managerScoredAt,
      approvedAt: task.approvedAt,
      publishedAt: task.publishedAt ?? null,
      employeeConfirmedAt: task.employeeConfirmedAt ?? null,
      totalScore: task.gradeResult?.calculatedScore?.toNumber() ?? null,
      rawGrade: task.gradeResult?.rawGrade ?? null,
      updatedAt: task.updatedAt,
      workflowContext: {
        stage: 'goal_setting',
        statusLabel: '',
        currentHandler: null,
        currentDeadline: null,
        canRemind: false,
        reminderNodeType: null,
        reminderAvailableAt: null,
      },
      indicatorInstances: task.indicatorInstances.map((ind: any) => ({
        id: ind.id,
        name: ind.name,
        description: ind.description,
        scoringStandard: ind.scoringStandard,
        dataSource: ind.dataSource,
        dataCaliber: ind.dataCaliber,
        targetValue: ind.targetValue?.toNumber() ?? null,
        targetValueText: ind.targetValueText,
        unit: ind.unit,
        weight: ind.weight.toNumber(),
        indicatorType: ind.indicatorType,
        dimensionName: ind.dimensionName,
        dimensionWeight: ind.dimensionWeight.toNumber(),
        actualValue: ind.actualValue?.toString() ?? null,
        actualNote: ind.actualNote,
        selfScore: ind.selfScore?.toNumber() ?? null,
        selfComment: ind.selfComment,
        managerScore: ind.managerScore?.toNumber() ?? null,
        managerComment: ind.managerComment,
        extraScores: Array.isArray(ind.extraScores) ? ind.extraScores : [],
        finalScore: ind.finalScore?.toNumber() ?? null,
        sortOrder: ind.sortOrder,
        visibilityScope: ind.visibilityScope ?? IndicatorVisibilityScope.supervisors,
        visibilityScopes: ind.visibilityRules?.length
          ? ind.visibilityRules.map((rule: { scope: IndicatorVisibilityScope }) => rule.scope)
          : [ind.visibilityScope ?? IndicatorVisibilityScope.supervisors],
        visibleDepartmentIds: (ind.visibleDepartments ?? []).map((row: { departmentId: string }) => row.departmentId),
        visibleUserIds: (ind.visibleUsers ?? []).map((row: { userId: string }) => row.userId),
        alignedObjectives: (ind.objectiveAlignments ?? [])
          .flatMap(({ objectiveId }: { objectiveId: string }) => {
            const objective = visibleObjectives.get(objectiveId);
            return objective ? [objective] : [];
          }),
        alignedParentIndicators: (ind.childAlignments ?? [])
          .flatMap((alignment: { parentIndicatorId: string }) => {
            const parent = visibleParentIndicators.get(alignment.parentIndicatorId);
            return parent ? [parent] : [];
          }),
      })),
      selfEvalSummary: task.selfEvalSummary
        ? {
            achievements: task.selfEvalSummary.achievements,
            improvements: task.selfEvalSummary.improvements,
            suggestions: task.selfEvalSummary.suggestions,
            nextGoals: task.selfEvalSummary.nextGoals,
            supportNeeded: task.selfEvalSummary.supportNeeded,
            attachments: task.selfEvalSummary.attachments,
            submittedAt: task.selfEvalSummary.submittedAt,
          }
        : null,
      managerEvalSummary: task.managerEvalSummary
        ? {
            strengths: task.managerEvalSummary.strengths,
            improvements: task.managerEvalSummary.improvements,
            developmentPlan: task.managerEvalSummary.developmentPlan,
            attachments: task.managerEvalSummary.attachments,
            submittedAt: task.managerEvalSummary.submittedAt,
          }
        : null,
      gradeResult: task.gradeResult
        ? {
            calculatedScore: task.gradeResult.calculatedScore?.toNumber() ?? null,
            rawGrade: task.gradeResult.rawGrade,
            calibratedGrade: task.gradeResult.calibratedGrade,
            coefficient: task.gradeResult.coefficient?.toNumber() ?? null,
            isVeto: task.gradeResult.isVeto,
            vetoReason: task.gradeResult.vetoReason,
            vetoOperatorId: task.gradeResult.vetoOperatorId,
            vetoOperatorName: task.gradeResult.vetoOperator?.name ?? null,
            isPublished: task.gradeResult.isPublished,
            employeeConfirmedAt: task.gradeResult.employeeConfirmedAt,
          }
        : null,
      flowRecords: task.flowRecords.map((fr: any) => ({
        id: fr.id,
        taskId: fr.taskId,
        cycleId: fr.cycleId,
        nodeType: fr.nodeType,
        action: fr.action,
        actorId: fr.actorId,
        actorName: fr.actor?.name ?? null,
        comment: fr.comment,
        extraData: fr.extraData,
        createdAt: fr.createdAt,
      })),
    };
  }

  /**
   * 员工最终确认时形成正式基线。这里只保存指标结构字段，执行进展、评分和草稿
   * 继续走各自记录，避免把一次确认放大成整张考核表的冗余快照。
   */
  private buildIndicatorBaseline(indicator: IndicatorBaselineSource): Prisma.InputJsonObject {
    return {
      version: 1,
      taskId: indicator.taskId,
      templateIndicatorId: indicator.templateIndicatorId,
      name: indicator.name,
      description: indicator.description ?? null,
      scoringStandard: indicator.scoringStandard ?? null,
      dataSource: indicator.dataSource ?? null,
      dataCaliber: indicator.dataCaliber ?? null,
      targetValue: indicator.targetValue?.toNumber?.() ?? null,
      targetValueText: indicator.targetValueText ?? null,
      unit: indicator.unit ?? null,
      weight: indicator.weight?.toNumber?.() ?? Number(indicator.weight ?? 0),
      indicatorType: indicator.indicatorType,
      dimensionName: indicator.dimensionName ?? null,
      dimensionWeight: indicator.dimensionWeight?.toNumber?.() ?? Number(indicator.dimensionWeight ?? 0),
      visibilityScope: indicator.visibilityScope ?? IndicatorVisibilityScope.supervisors,
      visibilityScopes: indicator.visibilityRules?.length
        ? indicator.visibilityRules.map((item) => item.scope).sort()
        : [indicator.visibilityScope ?? IndicatorVisibilityScope.supervisors],
      visibleDepartmentIds: indicator.visibleDepartments
        .map((item) => item.departmentId)
        .sort(),
      visibleUserIds: indicator.visibleUsers
        .map((item) => item.userId)
        .sort(),
      alignedObjectiveIds: indicator.objectiveAlignments
        .map((item) => item.objectiveId)
        .sort(),
      alignedParentIndicatorIds: (indicator.childAlignments ?? [])
        .map((item) => item.parentIndicatorId)
        .sort(),
      sortOrder: indicator.sortOrder,
    };
  }

  private async buildWorkflowContext(task: any, viewer: AuthUser): Promise<TaskWorkflowContext> {
    const target = await this.resolveReminderTarget(task);
    const handlerName = target?.nodeType === 'hr' && target.handlerId !== task.cycle?.hrOwnerId
      ? (await this.prisma.user.findUnique({ where: { id: target.handlerId }, select: { name: true } }))?.name ?? '校准处理人'
      : target ? this.resolveHandlerName(task, target.nodeType) : null;
    const canRemind = Boolean(
      target && this.canViewerRemind(task, viewer, target.nodeType, target.handlerId),
    );
    const reminderAvailableAt = canRemind && target
      ? await this.notificationsService.getReminderCooldownUntil(
          task.id,
          target.nodeType,
          target.handlerId,
        )
      : null;

    const statusLabels: Partial<Record<TaskStatus, string>> = {
      pending: '待开始',
      indicator_drafting: '待制定目标',
      indicator_reviewing: '待主管审核目标',
      indicator_dept_reviewing: '待部门负责人审核目标',
      indicator_approving: '待分管领导审核目标',
      indicator_setting: '目标制定中',
      indicator_confirming: '待员工确认目标',
      goal_confirmed: '目标已确认，待自评开放',
      self_eval: '待员工自评',
      manager_scoring: '待主管评估',
      dept_review: '待部门复核',
      hr_calibration: '待绩效校准',
      approval: '待结果审批',
      published: '已公示',
      confirmed: '已确认，待公示',
      appealing: '申诉处理中',
      closed: '已完成',
      exempted: '已豁免',
    };

    return {
      stage: (task.status === 'approval' && task.approvedAt) || (task.status === 'confirmed' && !isResultPublished(task))
        ? 'result' : this.resolveBusinessStage(task.status),
      statusLabel: task.status === 'approval' && task.approvedAt
        ? '待确认结果'
        : task.status === 'confirmed' && isResultPublished(task) ? '员工已确认' : statusLabels[task.status as TaskStatus] ?? task.status,
      currentHandler: target
        ? {
            id: target.handlerId,
            name: handlerName!,
            nodeType: target.nodeType,
          }
        : null,
      currentDeadline: this.resolveCurrentDeadline(task),
      canRemind,
      reminderNodeType: target?.nodeType ?? null,
      reminderAvailableAt,
    };
  }

  private async resolveReminderTarget(
    task: Pick<AssessmentTask, 'status' | 'employeeId' | 'managerId' | 'deptHeadId' | 'approverId'> & {
      cycle?: { hrOwnerId?: string | null };
      approvedAt?: Date | null;
      employeeConfirmedAt?: Date | null;
    },
  ): Promise<{ nodeType: TaskReminderNodeType; handlerId: string } | null> {
    if (task.status === 'published' && task.employeeConfirmedAt) return null;
    if (task.status === 'approval' && task.approvedAt) return { nodeType: 'employee', handlerId: task.employeeId };
    const mapping: Partial<Record<TaskStatus, TaskReminderNodeType>> = {
      indicator_drafting: 'employee',
      indicator_reviewing: 'manager',
      indicator_dept_reviewing: 'deptHead',
      indicator_approving: 'approver',
      indicator_setting: 'manager',
      indicator_confirming: 'employee',
      self_eval: 'employee',
      manager_scoring: 'manager',
      dept_review: 'deptHead',
      hr_calibration: 'hr',
      approval: 'approver',
      published: 'employee',
      appealing: 'deptHead',
    };
    const nodeType = mapping[task.status];
    if (!nodeType) return null;
    const handlerId = nodeType === 'employee'
      ? task.employeeId
      : nodeType === 'manager'
        ? task.managerId
        : nodeType === 'deptHead'
          ? task.deptHeadId
          : nodeType === 'hr'
            ? await resolveCalibrationRecipient(this.prisma, task, task.cycle?.hrOwnerId ?? null)
            : task.approverId;
    return handlerId ? { nodeType, handlerId } : null;
  }

  private canViewerRemind(
    task: Pick<AssessmentTask, 'employeeId' | 'managerId' | 'deptHeadId'>,
    viewer: AuthUser,
    nodeType: TaskReminderNodeType,
    handlerId: string,
  ): boolean {
    if (handlerId === viewer.id) return false;
    if (hasHrCapability(viewer, 'performance_global_manage')) return true;
    if (viewer.id === task.employeeId) return true;
    if (viewer.id === task.managerId) return nodeType === 'employee';
    return viewer.id === task.deptHeadId;
  }

  private resolveHandlerName(task: any, nodeType: TaskReminderNodeType): string {
    if (nodeType === 'employee') return task.employee?.name ?? '员工';
    if (nodeType === 'manager') return task.manager?.name ?? '绩效直属上级';
    if (nodeType === 'deptHead') return task.deptHead?.name ?? '部门负责人';
    if (nodeType === 'hr') return task.cycle?.hrOwner?.name ?? 'HR 负责人';
    return task.approver?.name ?? '审批人';
  }

  private resolveBusinessStage(status: TaskStatus): TaskWorkflowContext['stage'] {
    if (['pending', 'indicator_drafting', 'indicator_reviewing', 'indicator_setting', 'indicator_confirming', 'indicator_dept_reviewing', 'indicator_approving', 'goal_confirmed'].includes(status)) return 'goal_setting';
    if (status === 'self_eval') return 'self_eval';
    if (['manager_scoring', 'dept_review', 'hr_calibration', 'approval'].includes(status)) return 'review';
    if (['published', 'appealing'].includes(status)) return 'result';
    return 'completed';
  }

  private resolveCurrentDeadline(task: any): Date | null {
    const cycle = task.cycle ?? {};
    if (task.status === 'approval' && task.approvedAt) return cycle.deadlinePublish ?? null;
    const deadlines: Partial<Record<TaskStatus, Date | null | undefined>> = {
      indicator_drafting: cycle.deadlineIndicatorSetting,
      indicator_reviewing: cycle.deadlineIndicatorSetting,
      indicator_dept_reviewing: cycle.deadlineIndicatorSetting,
      indicator_approving: cycle.deadlineIndicatorConfirm,
      indicator_setting: cycle.deadlineIndicatorSetting,
      indicator_confirming: cycle.deadlineIndicatorConfirm,
      goal_confirmed: cycle.selfEvalOpenAt,
      self_eval: cycle.deadlineSelfEval,
      manager_scoring: cycle.deadlineManagerScore,
      dept_review: cycle.deadlineHrCalibration,
      hr_calibration: cycle.deadlineHrCalibration,
      approval: cycle.deadlineApproval,
      published: cycle.deadlinePublish,
      appealing: cycle.deadlineAppeal,
    };
    return deadlines[task.status as TaskStatus] ?? null;
  }

  private parsePublishVisibleFields(value: Prisma.JsonValue): PublishVisibleFields {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return DEFAULT_PUBLISH_VISIBLE_FIELDS;
    }
    return { ...DEFAULT_PUBLISH_VISIBLE_FIELDS, ...(value as PublishVisibleFields) };
  }

  private applyMask(detail: TaskDetail, visible: PublishVisibleFields): TaskDetail {
    const masked = { ...detail };
    if (!visible.grade) masked.rawGrade = null;
    // Appeal original snapshots are HR audit data, never employee detail payloads.
    masked.flowRecords = detail.flowRecords.map(record => record.nodeType === 'appeal' ? { ...record, extraData: appealAttribution(record.extraData) } : record);
    if (detail.resultEvidence) masked.resultEvidence = maskResultEvidence(detail.resultEvidence, visible);

    if (!visible.total_score) {
      masked.totalScore = null;
      if (masked.gradeResult) {
        masked.gradeResult.calculatedScore = null;
      }
    }

    if (!visible.grade && masked.gradeResult) {
      masked.gradeResult.rawGrade = null;
      masked.gradeResult.calibratedGrade = null;
    }

    if (!visible.coefficient && masked.gradeResult) {
      masked.gradeResult.coefficient = null;
    }

    masked.indicatorInstances = detail.indicatorInstances.map((ind) => {
      const maskedInd = { ...ind };
      if (!visible.indicator_scores) {
        maskedInd.managerScore = null;
        maskedInd.extraScores = [];
        maskedInd.finalScore = null;
      }
      if (!visible.manager_comment) {
        maskedInd.managerComment = null;
      }
      return maskedInd;
    });

    if (!visible.manager_comment) {
      masked.managerEvalSummary = null;
      masked.flowRecords = this.maskCycleComments(masked.flowRecords);
      if (masked.gradeResult) {
        masked.gradeResult.isVeto = false;
        masked.gradeResult.vetoReason = null;
        masked.gradeResult.vetoOperatorId = null;
        masked.gradeResult.vetoOperatorName = null;
      }
    }

    if (!visible.total_score || !visible.grade) {
      masked.flowRecords = masked.flowRecords.map(record =>
        ['manager_score', 'dept_review', 'hr_calibration', 'approval', 'appeal', 'employee_confirm'].includes(record.nodeType)
          ? { ...record, comment: null, extraData: record.nodeType === 'appeal' ? appealAttribution(record.extraData)
            : record.nodeType === 'employee_confirm' ? employeeObjectionAttribution(record.extraData) : null } : record);
    }
    return masked;
  }

  /** 员工本人在审批通过前隐藏评定结果。 */
  private isOwnUnpublishedResult(task: ResultPublicationFact & { employeeId: string }, viewer: AuthUser): boolean {
    return task.employeeId === viewer.id && !canEmployeeViewResult(task);
  }

  private applyPrePublishMask(detail: TaskDetail): TaskDetail {
    const masked = { ...detail };
    if (detail.resultEvidence) masked.resultEvidence = maskResultEvidence(detail.resultEvidence, { total_score: false, grade: false, indicator_scores: false });

    masked.totalScore = null;
    masked.rawGrade = null;
    masked.gradeResult = null;
    masked.managerEvalSummary = null;
    masked.flowRecords = detail.flowRecords.map(record =>
      ['manager_score', 'dept_review', 'hr_calibration', 'approval', 'appeal', 'employee_confirm'].includes(record.nodeType)
        ? { ...record, comment: null, extraData: record.nodeType === 'appeal' ? appealAttribution(record.extraData)
          : record.nodeType === 'employee_confirm' ? employeeObjectionAttribution(record.extraData) : null }
        : record);

    masked.indicatorInstances = detail.indicatorInstances.map((ind) => ({
      ...ind,
      managerScore: null,
      managerComment: null,
      extraScores: [],
      finalScore: null,
    }));

    return masked;
  }

  private maskCycleComments(records: TaskDetail['flowRecords']): TaskDetail['flowRecords'] {
    return records.map(record => {
      const data = record.extraData;
      if (!data || typeof data !== 'object' || Array.isArray(data) || data.type !== 'final_grade_submitted') return record;
      return { ...record, extraData: { ...data, comment: null } };
    });
  }
}
