import { assertCurrentModuleCapability, assertCurrentModuleSession } from '@/auth/current-module-capability';
import { hasHrCapability } from '@/auth/hr-capabilities';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ImprovementPlanStatus, Prisma, SysRole } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { DataScopeService } from '@/common/services/data-scope.service';
import { AuthUser } from '@/common/types/auth.types';
import { PaginationDto, paginated } from '@/common/dto/pagination.dto';
import { NotificationsService } from '@/notifications/notifications.service';
import { buildEffectiveApproverMap, DepartmentRelationRecord } from '@/departments/department-relations';
import { ImprovementGoal, ImprovementEvaluation, validateEvaluation, validateGoals } from './improvement-plan-rules';
import { ACTIVE_LIFECYCLE, assertLifecycleActive, canManageLifecycle, LifecycleFilter, lifecycleProjection, lifecycleWhere } from '@/performance-lifecycle/lifecycle-policy';
import { lockLifecycleRow } from '@/performance-lifecycle/lifecycle-lock';
import { resolveLifecycleEmployment } from '@/performance-lifecycle/lifecycle-employment';

const planInclude = {
  employee: { select: { id: true, name: true, employeeNo: true, deptId: true, directManagerId: true,
    dept: { select: { name: true } } } },
  cycle: { select: { id: true, name: true } },
  creator: { select: { id: true, name: true } },
} satisfies Prisma.ImprovementPlanInclude;
type Plan = Prisma.ImprovementPlanGetPayload<{ include: typeof planInclude }>;

export interface PlanDraftInput {
  employeeId: string;
  cycleId?: string | null;
  improvementNeed?: string;
  targetDate?: string | null;
  goals?: ImprovementGoal[];
}
export interface PlanDecisionInput { approve: boolean; comment?: string; expectedRevision: number }
export interface PlanGoalDecisionInput extends PlanDecisionInput {
  suggestions?: Array<{ goalId: string; comment: string }>;
}
export interface PlanEvaluationInput { items: Array<{ goalId: string; score: number; comment: string }>; overallComment: string; expectedRevision: number }
export interface PlanEvaluationDraftInput { items: Array<{ goalId: string; score: number | null; comment: string }>; overallComment: string; expectedRevision: number }
export interface PlanQuery { employeeId?: string; cycleId?: string; deptId?: string; keyword?: string; status?: ImprovementPlanStatus; lifecycleStatus?: LifecycleFilter }

interface OrgContext {
  employee: { id: string; name: string; deptId: string | null; directManagerId: string | null; status: string; deletedAt: Date | null; archivedAt: Date | null };
  headId: string | null;
  approverId: string | null;
  managerChain: string[];
  ancestorIds: string[];
  relations: DepartmentRelationRecord[];
  activeActorIds: Set<string>;
  hrReviewerIds: string[];
}

@Injectable()
export class ImprovementWorkflowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
    private readonly notifications: NotificationsService,
  ) {}

  private hasHrReviewRole(viewer: Pick<AuthUser, 'sysRole' | 'hrCapabilities'>): boolean {
    return hasHrCapability(viewer, 'cycle_plan_edit') && hasHrCapability(viewer, 'performance_publish');
  }

  private isGlobalViewer(viewer: AuthUser): boolean {
    return this.hasHrReviewRole(viewer) || viewer.canViewAll || canManageLifecycle(viewer, 'view');
  }

  private async org(employeeId: string, creatorId?: string | null, db: Prisma.TransactionClient = this.prisma): Promise<OrgContext> {
    const employee = await db.user.findUnique({ where: { id: employeeId }, select: {
      id: true, name: true, deptId: true, directManagerId: true, status: true, deletedAt: true, archivedAt: true,
    } });
    if (!employee) throw new NotFoundException('员工不存在');
    const departments = await db.department.findMany({ select: {
      id: true, name: true, parentId: true, leaderId: true, approverId: true,
      leader: { select: { name: true, directManagerId: true, directManager: { select: { name: true } } } },
      approver: { select: { name: true } },
    } });
    const relations: DepartmentRelationRecord[] = departments.map((dept) => ({
      id: dept.id, name: dept.name, parentId: dept.parentId, leaderId: dept.leaderId,
      leaderName: dept.leader?.name ?? null, leaderDirectManagerId: dept.leader?.directManagerId ?? null,
      leaderDirectManagerName: dept.leader?.directManager?.name ?? null,
      approverId: dept.approverId, approverName: dept.approver?.name ?? null,
    }));
    const byId = new Map(relations.map((dept) => [dept.id, dept]));
    const ancestorIds: string[] = [];
    const visited = new Set<string>();
    let current = employee.deptId;
    while (current && !visited.has(current)) {
      visited.add(current);
      ancestorIds.push(current);
      current = byId.get(current)?.parentId ?? null;
    }
    const headId = ancestorIds.map((id) => byId.get(id)?.leaderId)
      .find((id) => Boolean(id && id !== employee.id)) ?? null;
    const approverId = employee.deptId
      ? buildEffectiveApproverMap(relations).get(employee.deptId)?.effectiveApproverId ?? null : null;
    const managerChain = await this.dataScope.getManagerChainIds(employeeId);
    const actors = await db.user.findMany({ where: { OR: [
      { id: { in: [employee.directManagerId, headId, approverId, creatorId].filter((id): id is string => Boolean(id)) } },
      { isAssessorOnly: false, hrCapabilities: { hasEvery: ['cycle_plan_edit', 'performance_publish'] } },
    ] }, select: { id: true, status: true, deletedAt: true, archivedAt: true, sysRole: true, hrCapabilities: true, isAssessorOnly: true } });
    const active = actors.filter((actor) => actor.status === 'active' && !actor.deletedAt && !actor.archivedAt);
    return { employee, headId, approverId, managerChain, ancestorIds, relations,
      activeActorIds: new Set(active.map((actor) => actor.id)),
      hrReviewerIds: active.filter((actor) => actor.id !== employeeId && !actor.isAssessorOnly
        && this.hasHrReviewRole(actor)).map((actor) => actor.id) };
  }

  private canInitiate(org: OrgContext, viewer: AuthUser): boolean {
    return !viewer.isAssessorOnly && viewer.id !== org.employee.id && (org.managerChain.includes(viewer.id)
      || org.ancestorIds.some((id) => org.relations.find((dept) => dept.id === id)?.leaderId === viewer.id));
  }

  private canView(plan: Plan, org: OrgContext, viewer: AuthUser): boolean {
    return this.isGlobalViewer(viewer) || viewer.id === plan.employeeId || viewer.id === plan.creatorId
      || this.canInitiate(org, viewer) || viewer.id === org.approverId;
  }

  private assertNew(plan: Plan): void {
    if (![2, 3].includes(plan.workflowVersion)) throw new ConflictException('历史改进计划仅供查看');
  }

  private assertRevision(expectedRevision: number, revision: number): void {
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw new BadRequestException('请提供有效的计划版本');
    if (expectedRevision !== revision) throw new ConflictException('计划已变化，请刷新后重试');
  }

  private workflowIssue(plan: Pick<Plan, 'status' | 'workflowVersion' | 'creatorId'>, org: OrgContext): string | null {
    if (plan.status === 'completed' || ![2, 3].includes(plan.workflowVersion)) return null;
    if (org.employee.status === 'resigned' || org.employee.deletedAt || org.employee.archivedAt) {
      return '员工已离职或归档，改进计划暂停办理，请联系 HR';
    }
    if (!org.employee.directManagerId || org.employee.directManagerId === org.employee.id
      || !org.activeActorIds.has(org.employee.directManagerId)) return '员工未配置有效直属上级，请联系 HR';
    if (!org.headId || !org.activeActorIds.has(org.headId)) return '员工所属组织未配置有效部门负责人，请联系 HR';
    if (!org.approverId || org.approverId === org.employee.id || !org.activeActorIds.has(org.approverId)) {
      return '员工所属组织未配置有效上级审批人，请联系 HR';
    }
    if (!plan.creatorId || !org.activeActorIds.has(plan.creatorId)) {
      return '改进计划发起人已失效，请联系 HR';
    }
    if (plan.workflowVersion === 3 && !org.hrReviewerIds.length) return '未配置可办理的 HR 确认人员，请联系 HR';
    return null;
  }

  private assertWorkflow(plan: Pick<Plan, 'status' | 'workflowVersion' | 'creatorId'>, org: OrgContext): void {
    const issue = this.workflowIssue(plan, org);
    if (issue) throw new ConflictException(issue);
  }

  private async load(id: string): Promise<Plan> {
    const plan = await this.prisma.improvementPlan.findUnique({ where: { id }, include: planInclude });
    if (!plan) throw new NotFoundException('改进计划不存在');
    return plan;
  }

  private goals(plan: Plan): ImprovementGoal[] {
    return Array.isArray(plan.goals) ? plan.goals as unknown as ImprovementGoal[] : [];
  }

  private evaluation(value: Prisma.JsonValue | null): ImprovementEvaluation | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as unknown as ImprovementEvaluation : null;
  }

  private owner(plan: Plan, org: OrgContext): string | null {
    switch (plan.status) {
      case 'draft': case 'goal_revision': return [2, 3].includes(plan.workflowVersion) ? plan.creatorId : null;
      case 'goal_dept_review': case 'dept_review': return org.headId;
      case 'goal_employee_confirm': case 'self_eval': return plan.employeeId;
      case 'manager_review': return org.employee.directManagerId;
      case 'goal_vp_review': case 'vp_review': return org.approverId;
      default: return null;
    }
  }

  private actions(plan: Plan, org: OrgContext, viewer: AuthUser): string[] {
    if (plan.lifecycleStatus && plan.lifecycleStatus !== 'active') return [];
    if (![2, 3].includes(plan.workflowVersion) || this.workflowIssue(plan, org)) return [];
    if (plan.workflowVersion === 3 && plan.status === 'goal_hr_review') {
      return !viewer.isAssessorOnly && this.hasHrReviewRole(viewer) && org.hrReviewerIds.includes(viewer.id) ? ['decide_goals'] : [];
    }
    if (viewer.id !== this.owner(plan, org)) return [];
    if (plan.status === 'draft' || plan.status === 'goal_revision') return ['edit', 'submit_goals'];
    if (plan.status === 'goal_dept_review' || plan.status === 'goal_employee_confirm'
      || (plan.workflowVersion === 3 && plan.status === 'goal_vp_review')) return ['decide_goals'];
    if (plan.status === 'self_eval' || plan.status === 'manager_review' || plan.status === 'dept_review') return ['evaluate'];
    if (plan.status === 'vp_review') return ['decide_final'];
    return [];
  }

  private map(plan: Plan, org: OrgContext, viewer: AuthUser) {
    const hidePendingResult = viewer.id === plan.employeeId && plan.status !== 'completed';
    return {
      id: plan.id, employeeId: plan.employeeId, employeeName: plan.employee.name,
      employeeNo: plan.employee.employeeNo, deptName: plan.employee.dept?.name ?? null,
      cycleId: plan.cycleId, cycleName: plan.cycle?.name ?? null, taskId: plan.taskId,
      creatorId: plan.creatorId, creatorName: plan.creator?.name ?? null,
      improvementNeed: plan.improvementNeed, importance: plan.importance,
      improvementGoal: plan.improvementGoal, targetDate: plan.targetDate,
      measures: plan.measures, goals: this.goals(plan),
      selfEvaluation: this.evaluation(plan.selfEvaluation),
      managerEvaluation: hidePendingResult ? null : this.evaluation(plan.managerEvaluation),
      departmentEvaluation: hidePendingResult ? null : this.evaluation(plan.departmentEvaluation),
      finalScore: hidePendingResult ? null : plan.finalScore, status: plan.status,
      workflowVersion: plan.workflowVersion, revision: plan.revision, workflowIssue: this.workflowIssue(plan, org),
      startedAt: plan.startedAt, completedAt: plan.completedAt,
      createdAt: plan.createdAt,
      ...lifecycleProjection('improvement_plan', plan, viewer),
      currentOwnerId: !plan.lifecycleStatus || plan.lifecycleStatus === 'active' ? this.owner(plan, org) : null,
      allowedActions: [...this.actions(plan, org, viewer), ...lifecycleProjection('improvement_plan', plan, viewer).allowedActions],
    };
  }

  async findAll(query: PlanQuery, pagination: PaginationDto, viewer: AuthUser) {
    const keyword = query.keyword?.trim();
    const where: Prisma.ImprovementPlanWhereInput = {
      ...lifecycleWhere(query.lifecycleStatus, viewer),
      ...(query.employeeId ? { employeeId: query.employeeId } : {}),
      ...(query.cycleId ? { cycleId: query.cycleId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.deptId || keyword ? { employee: { AND: [
        ...(query.deptId ? [{ deptId: query.deptId }] : []),
        ...(keyword ? [{ OR: [
          { name: { contains: keyword, mode: 'insensitive' as const } },
          { employeeNo: { contains: keyword, mode: 'insensitive' as const } },
        ] }] : []),
      ] } } : {}),
    };
    // ponytail: the roster is small; filter by live organization relationships before paginating.
    const plans = await this.prisma.improvementPlan.findMany({ where, include: planInclude, orderBy: { createdAt: 'desc' } });
    const contexts = new Map<string, OrgContext>();
    const visible: Array<ReturnType<typeof this.map>> = [];
    for (const plan of plans) {
      const contextKey = `${plan.employeeId}:${plan.creatorId ?? ''}`;
      let org = contexts.get(contextKey);
      if (!org) { org = await this.org(plan.employeeId, plan.creatorId); contexts.set(contextKey, org); }
      if (this.canView(plan, org, viewer)) visible.push(this.map(plan, org, viewer));
    }
    return paginated(visible.slice(pagination.skip, pagination.skip + pagination.take), visible.length, pagination);
  }

  async findOne(id: string, viewer: AuthUser) {
    const plan = await this.load(id);
    const org = await this.org(plan.employeeId, plan.creatorId);
    if (!this.canView(plan, org, viewer)) throw new ForbiddenException('无权查看该改进计划');
    const records = await this.prisma.auditLog.findMany({
      where: { entityType: 'improvement_plan', entityId: id }, include: { user: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const employeeActions = new Set(['create', 'save_draft', 'submit_goals', 'confirm_goals', 'reject_goals', 'submit_selfEvaluation']);
    const visibleRecords = viewer.id === plan.employeeId && plan.status !== 'completed'
      ? records.filter((record) => employeeActions.has(record.action)
        || (record.action === 'save_evaluation_draft' && (record.oldValue as { status?: string } | null)?.status === 'self_eval'))
      : records;
    return { ...this.map(plan, org, viewer), records: visibleRecords.map((record) => ({
      id: record.id, action: record.action, actorName: record.user?.name ?? '系统',
      createdAt: record.createdAt, oldValue: viewer.id === plan.employeeId ? null : record.oldValue,
      newValue: record.newValue,
    })) };
  }

  async myPending(viewer: AuthUser) {
    const plans = await this.prisma.improvementPlan.findMany({
      where: { ...ACTIVE_LIFECYCLE, workflowVersion: { in: [2, 3] }, status: { not: 'completed' } }, include: planInclude,
      orderBy: { updatedAt: 'desc' },
    });
    const result: Array<ReturnType<typeof this.map>> = [];
    for (const plan of plans) {
      const org = await this.org(plan.employeeId, plan.creatorId);
      if ((!plan.lifecycleStatus || plan.lifecycleStatus === 'active') && this.actions(plan, org, viewer).length) result.push(this.map(plan, org, viewer));
    }
    return result;
  }

  async eligibleEmployees(viewer: AuthUser) {
    if (viewer.isAssessorOnly) return [];
    const users = await this.prisma.user.findMany({
      select: { id: true, name: true, employeeNo: true, deptId: true, directManagerId: true,
        status: true, deletedAt: true, archivedAt: true, dept: { select: { name: true } } },
      orderBy: { name: 'asc' },
    });
    const result: Array<{ id: string; name: string; employeeNo: string | null; deptName: string | null }> = [];
    for (const employee of users) {
      if (employee.status !== 'active' || employee.deletedAt || employee.archivedAt || employee.id === viewer.id) continue;
      if (employee.directManagerId === viewer.id) result.push({ id: employee.id, name: employee.name,
        employeeNo: employee.employeeNo, deptName: employee.dept?.name ?? null });
    }
    return result;
  }

  async cycleOptions() {
    return this.prisma.assessmentCycle.findMany({ select: { id: true, name: true }, orderBy: { createdAt: 'desc' } });
  }

  async create(input: PlanDraftInput, viewer: AuthUser) {
    const org = await this.org(input.employeeId, viewer.id);
    const assertCreation = (context: OrgContext) => {
      if (context.employee.status !== 'active' || context.employee.deletedAt || context.employee.archivedAt) {
        throw new BadRequestException('只能为在职员工创建改进计划');
      }
      if (viewer.isAssessorOnly || viewer.id === context.employee.id || context.employee.directManagerId !== viewer.id) {
        throw new ForbiddenException('只能为直属员工发起改进计划');
      }
      this.assertWorkflow({ workflowVersion: 3, status: 'draft', creatorId: viewer.id }, context);
    };
    assertCreation(org);
    if (input.cycleId && !await this.prisma.assessmentCycle.findUnique({ where: { id: input.cycleId }, select: { id: true } })) {
      throw new BadRequestException('所选绩效周期不存在');
    }
    const plan = await this.prisma.$transaction(async (tx) => {
      const employmentRecordId = await resolveLifecycleEmployment(tx, input.employeeId);
      assertCreation(await this.org(input.employeeId, viewer.id, tx));
      const created = await tx.improvementPlan.create({ data: {
        employeeId: input.employeeId, cycleId: input.cycleId || null, taskId: null, creatorId: viewer.id,
        employmentRecordId,
        workflowVersion: 3, revision: 0, status: 'draft', improvementNeed: input.improvementNeed?.trim() || null,
        targetDate: input.targetDate ? new Date(input.targetDate) : null,
        goals: (input.goals ?? []) as unknown as Prisma.InputJsonValue,
      }, include: planInclude });
      await tx.auditLog.create({ data: { userId: viewer.id, action: 'create', entityType: 'improvement_plan',
        entityId: created.id, newValue: { goals: input.goals ?? [], background: input.improvementNeed ?? '' } as unknown as Prisma.InputJsonValue } });
      return created;
    });
    return this.map(plan, org, viewer);
  }

  async updateDraft(id: string, input: Omit<PlanDraftInput, 'employeeId'> & { expectedRevision: number }, viewer: AuthUser) {
    const plan = await this.load(id);
    this.assertNew(plan);
    if (plan.creatorId !== viewer.id) throw new ForbiddenException('仅发起人可修改目标');
    if (!['draft', 'goal_revision'].includes(plan.status)) throw new ConflictException('目标已锁定，不能修改');
    if (input.cycleId && !await this.prisma.assessmentCycle.findUnique({ where: { id: input.cycleId }, select: { id: true } })) {
      throw new BadRequestException('所选绩效周期不存在');
    }
    await this.change(plan, viewer, 'save_draft', {
      improvementNeed: input.improvementNeed?.trim() ?? plan.improvementNeed,
      cycleId: input.cycleId === undefined ? plan.cycleId : input.cycleId || null,
      targetDate: input.targetDate === undefined ? plan.targetDate : input.targetDate ? new Date(input.targetDate) : null,
      goals: (input.goals ?? this.goals(plan)) as unknown as Prisma.InputJsonValue,
    }, { goals: input.goals ?? this.goals(plan), background: input.improvementNeed ?? plan.improvementNeed }, input.expectedRevision);
    return this.findOne(id, viewer);
  }

  async submitGoals(id: string, viewer: AuthUser, expectedRevision: number) {
    const plan = await this.load(id);
    this.assertNew(plan);
    if (plan.creatorId !== viewer.id) throw new ForbiddenException('仅发起人可提交目标');
    if (!['draft', 'goal_revision'].includes(plan.status)) throw new ConflictException('当前不能提交目标');
    if (!plan.improvementNeed?.trim()) throw new BadRequestException('请填写改进背景');
    const goals = validateGoals(this.goals(plan));
    const org = await this.org(plan.employeeId, plan.creatorId);
    if (!org.headId) throw new BadRequestException('员工所属组织未配置部门负责人');
    if (!org.approverId || org.approverId === plan.employeeId) throw new BadRequestException('员工所属组织未配置有效上级审批人');
    const bypass = plan.workflowVersion === 2 && org.headId === viewer.id;
    const status = plan.workflowVersion === 3 || bypass ? 'goal_employee_confirm' : 'goal_dept_review';
    await this.change(plan, viewer, 'submit_goals', { status, goals: goals as unknown as Prisma.InputJsonValue },
      { status, goals, autoDepartmentConfirm: bypass }, expectedRevision, org);
    await this.notifyNext({ ...plan, status }, org, viewer.id, '改进计划目标待确认');
    if (plan.status === 'draft') {
      const specialists = await this.prisma.user.findMany({ where: { isAssessorOnly: false,
        hrCapabilities: { hasEvery: ['cycle_plan_edit', 'performance_publish'] }, deletedAt: null }, select: { id: true } });
      await Promise.allSettled(specialists.map((specialist) => this.notify(specialist.id, viewer.id, id, '绩效改进计划已发起')));
    }
    return this.findOne(id, viewer);
  }

  async decideGoals(id: string, input: PlanGoalDecisionInput, viewer: AuthUser) {
    const plan = await this.load(id);
    this.assertNew(plan);
    const statuses = plan.workflowVersion === 3
      ? ['goal_employee_confirm', 'goal_dept_review', 'goal_hr_review', 'goal_vp_review'] : ['goal_dept_review', 'goal_employee_confirm'];
    if (!statuses.includes(plan.status)) throw new ConflictException('当前无需确认目标');
    const org = await this.org(plan.employeeId, plan.creatorId);
    this.assertWorkflow(plan, org);
    if (!this.actions(plan, org, viewer).includes('decide_goals')) throw new ForbiddenException('当前不是你的目标确认待办');
    const requested = input.suggestions ?? [];
    if (!Array.isArray(requested)) throw new BadRequestException('逐项目标建议格式不正确');
    if (requested.length && (input.approve || plan.status !== 'goal_employee_confirm')) {
      throw new BadRequestException('逐项目标建议仅可由员工退回目标时填写');
    }
    const goals = new Map(this.goals(plan).map((goal) => [goal.id, goal]));
    const seen = new Set<string>();
    const suggestions = requested.map((item) => {
      const goal = goals.get(item.goalId);
      const comment = item.comment?.trim();
      if (!goal || !comment || seen.has(item.goalId)) throw new BadRequestException('请为当前目标逐项填写不重复的建议');
      seen.add(item.goalId);
      return { goalId: goal.id, goalName: goal.name, comment };
    });
    if (!input.approve && !input.comment?.trim() && !suggestions.length) {
      throw new BadRequestException('退回目标时，请填写具体目标建议或整体意见');
    }
    const bypass = plan.workflowVersion === 3 && plan.status === 'goal_employee_confirm'
      && org.headId === org.employee.directManagerId && org.headId === plan.creatorId;
    const next: ImprovementPlanStatus = plan.workflowVersion === 2
      ? plan.status === 'goal_dept_review' ? 'goal_employee_confirm' : 'self_eval'
      : plan.status === 'goal_employee_confirm' ? bypass ? 'goal_hr_review' : 'goal_dept_review'
        : plan.status === 'goal_dept_review' ? 'goal_hr_review' : plan.status === 'goal_hr_review' ? 'goal_vp_review' : 'self_eval';
    const status = input.approve ? next : 'goal_revision';
    await this.change(plan, viewer, input.approve ? 'confirm_goals' : 'reject_goals', {
      status, ...(status === 'self_eval' ? { startedAt: new Date() } : {}),
    }, { status, comment: input.comment?.trim() ?? '', ...(suggestions.length ? { suggestions } : {}),
      ...(input.approve && bypass ? { autoDepartmentConfirm: true, skippedActorId: org.headId } : {}) }, input.expectedRevision, org);
    await this.notifyNext({ ...plan, status }, org, viewer.id,
      status === 'goal_revision' ? '改进计划目标被退回' : status === 'self_eval' ? '请填写改进计划自评' : '改进计划目标待确认');
    return this.findOne(id, viewer);
  }

  async evaluate(id: string, input: PlanEvaluationInput, viewer: AuthUser) {
    const plan = await this.load(id);
    this.assertNew(plan);
    if (!['self_eval', 'manager_review', 'dept_review'].includes(plan.status)) throw new ConflictException('当前无需评价');
    const org = await this.org(plan.employeeId, plan.creatorId);
    if (this.owner(plan, org) !== viewer.id) throw new ForbiddenException('当前不是你的评价待办');
    const evaluation = validateEvaluation(validateGoals(this.goals(plan)), input);
    let status: ImprovementPlanStatus;
    let field: 'selfEvaluation' | 'managerEvaluation' | 'departmentEvaluation';
    const data: Prisma.ImprovementPlanUncheckedUpdateManyInput = {};
    if (plan.status === 'self_eval') {
      field = 'selfEvaluation'; status = 'manager_review';
      if (!org.employee.directManagerId) throw new BadRequestException('员工未配置直属上级');
    } else if (plan.status === 'manager_review') {
      field = 'managerEvaluation'; status = org.headId === viewer.id ? 'vp_review' : 'dept_review';
      if (!org.headId) throw new BadRequestException('员工所属组织未配置部门负责人');
      if (status === 'vp_review') data.departmentEvaluation = evaluation as unknown as Prisma.InputJsonValue;
    } else {
      field = 'departmentEvaluation'; status = 'vp_review';
    }
    if (status === 'vp_review' && !org.approverId) throw new BadRequestException('员工所属组织未配置上级审批人');
    data[field] = evaluation as unknown as Prisma.InputJsonValue;
    data.status = status;
    await this.change(plan, viewer, `submit_${field}`, data,
      { status, evaluation, autoDepartmentEvaluation: plan.status === 'manager_review' && org.headId === viewer.id }, input.expectedRevision, org);
    await this.notifyNext({ ...plan, status }, org, viewer.id, '改进计划评价待处理');
    return this.findOne(id, viewer);
  }

  async saveEvaluation(id: string, input: PlanEvaluationDraftInput, viewer: AuthUser) {
    const plan = await this.load(id);
    this.assertNew(plan);
    if (!['self_eval', 'manager_review', 'dept_review'].includes(plan.status)) throw new ConflictException('当前无需评价');
    const org = await this.org(plan.employeeId, plan.creatorId);
    if (this.owner(plan, org) !== viewer.id) throw new ForbiddenException('当前不是你的评价待办');
    const goals = validateGoals(this.goals(plan));
    if (!Array.isArray(input.items) || input.items.length !== goals.length) throw new BadRequestException('草稿目标与已确认目标不一致');
    const byId = new Map(input.items.map((item) => [item.goalId, item]));
    if (byId.size !== goals.length || goals.some((goal) => !byId.has(goal.id))) throw new BadRequestException('草稿目标与已确认目标不一致');
    const items = goals.map((goal) => {
      const item = byId.get(goal.id)!;
      if (item.score != null && (!Number.isFinite(item.score) || item.score < 0 || item.score > 100)) {
        throw new BadRequestException('目标评分必须在 0 至 100 之间');
      }
      return { goalId: goal.id, score: item.score, comment: item.comment?.trim() ?? '' };
    });
    const evaluation = { items, overallComment: input.overallComment?.trim() ?? '', weightedScore: null, draft: true };
    const field = plan.status === 'self_eval' ? 'selfEvaluation'
      : plan.status === 'manager_review' ? 'managerEvaluation' : 'departmentEvaluation';
    await this.change(plan, viewer, 'save_evaluation_draft', { status: plan.status,
      [field]: evaluation as unknown as Prisma.InputJsonValue }, { status: plan.status, evaluation }, input.expectedRevision, org);
    return this.findOne(id, viewer);
  }

  async decideFinal(id: string, input: PlanDecisionInput, viewer: AuthUser) {
    const plan = await this.load(id);
    this.assertNew(plan);
    if (plan.status !== 'vp_review') throw new ConflictException('当前无需最终审核');
    const org = await this.org(plan.employeeId, plan.creatorId);
    if (org.approverId !== viewer.id) throw new ForbiddenException('当前不是你的最终审核待办');
    if (!input.approve && !input.comment?.trim()) throw new BadRequestException('驳回必须填写理由');
    const evaluation = this.evaluation(plan.departmentEvaluation);
    if (!evaluation) throw new ConflictException('部门评价不存在');
    const status = input.approve ? 'completed' : 'manager_review';
    await this.change(plan, viewer, input.approve ? 'approve_final' : 'reject_final', {
      status, finalScore: input.approve ? evaluation.weightedScore : null,
      ...(input.approve ? { completedAt: new Date() } : { managerEvaluation: Prisma.DbNull, departmentEvaluation: Prisma.DbNull }),
    }, { status, comment: input.comment?.trim() ?? '', finalScore: input.approve ? evaluation.weightedScore : null }, input.expectedRevision, org);
    await this.notify(input.approve ? plan.employeeId : org.employee.directManagerId, viewer.id, id,
      input.approve ? '绩效改进计划已完成' : '绩效改进计划审核退回');
    return this.findOne(id, viewer);
  }

  private async change(plan: Plan, viewer: AuthUser, action: string,
    data: Prisma.ImprovementPlanUncheckedUpdateManyInput, value: Record<string, unknown>, expectedRevision: number,
    previousOrg?: OrgContext) {
    this.assertRevision(expectedRevision, plan.revision);
    await this.prisma.$transaction(async (tx) => {
      const current = await lockLifecycleRow(tx, 'improvement_plan', plan.id);
      viewer = { ...viewer, ...await assertCurrentModuleSession(tx, viewer) };
      if (!current) throw new NotFoundException('改进计划不存在');
      assertLifecycleActive(current);
      const org = await this.org(plan.employeeId, plan.creatorId, tx);
      this.assertWorkflow(plan, org);
      if (previousOrg && (previousOrg.headId !== org.headId || previousOrg.approverId !== org.approverId
        || previousOrg.employee.directManagerId !== org.employee.directManagerId)) {
        throw new ConflictException('组织关系已变化，请刷新后重试');
      }
      const allowed = this.actions(plan, org, viewer);
      const required = action === 'save_draft' ? 'edit' : action === 'submit_goals' ? 'submit_goals'
        : action.endsWith('_goals') ? 'decide_goals' : action.endsWith('_final') ? 'decide_final' : 'evaluate';
      if (!allowed.includes(required)) throw new ForbiddenException('当前不是你的改进计划待办');
      const updated = await tx.improvementPlan.updateMany({
        where: { id: plan.id, ...ACTIVE_LIFECYCLE, status: plan.status, workflowVersion: plan.workflowVersion, revision: expectedRevision },
        data: { ...data, revision: { increment: 1 } },
      });
      if (updated.count !== 1) throw new ConflictException('计划状态已变化，请刷新后重试');
      await tx.auditLog.create({ data: {
        userId: viewer.id, action, entityType: 'improvement_plan', entityId: plan.id,
        oldValue: { status: plan.status, revision: plan.revision, goals: plan.goals, managerEvaluation: plan.managerEvaluation,
          departmentEvaluation: plan.departmentEvaluation } as Prisma.InputJsonValue,
        newValue: { ...value, revision: expectedRevision + 1 } as Prisma.InputJsonValue,
      } });
    });
  }

  private async notifyNext(plan: Plan, org: OrgContext, senderId: string, title: string) {
    const recipients = plan.workflowVersion === 3 && plan.status === 'goal_hr_review'
      ? org.hrReviewerIds : [this.owner(plan, org)];
    await Promise.allSettled(recipients.map((id) => this.notify(id, senderId, plan.id, title)));
  }

  private async notify(userId: string | null, senderId: string, planId: string, title: string) {
    if (!userId || userId === senderId) return;
    try {
      await this.notifications.create({ userId, senderId, type: 'improvement_plan', title,
        content: '请在绩效改进计划中查看详情。', extraData: { improvementPlanId: planId, path: `/improvement-plans/${planId}` } });
    } catch { /* 通知失败不回滚业务流转；工作台待办仍可见。 */ }
  }
}
