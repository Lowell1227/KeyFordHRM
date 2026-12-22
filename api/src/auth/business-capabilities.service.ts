import { hasHrCapability } from './hr-capabilities';
import { PUBLISHED_RESULT_WHERE } from '@/tasks/result-publication';
import { Injectable } from '@nestjs/common';
import { CURRENT_WORKER_STATUSES } from '@/common/personnel/current-worker';
import { Prisma, SysRole, TaskStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { findDepartmentsByEffectiveApprover } from '../departments/department-relations';

export type BusinessIdentityType =
  | 'performance_manager'
  | 'department_leader'
  | 'performance_approver'
  | 'cycle_hr_owner';

export interface BusinessIdentity {
  type: BusinessIdentityType;
  label: string;
  count: number;
}

export interface BusinessCapabilities {
  canManageTeam: boolean;
  canReviewDepartment: boolean;
  canViewDepartmentReview: boolean;
  canViewPerformanceCalibration: boolean;
  canViewPerformanceApproval: boolean;
  canOperatePerformanceApproval: boolean;
  canHandleHrCycle: boolean;
  canHandleInterviews: boolean;
  canHandleProbationReviews: boolean;
  canHandleConfirmationApprovals: boolean;
  canViewReports: boolean;
  canManageObjectives: boolean;
  identities: BusinessIdentity[];
}

export interface BusinessCapabilitySubject {
  id: string;
  sysRole: SysRole | string;
  canViewAll: boolean;
  hrCapabilities?: readonly string[];
  isAssessorOnly?: boolean;
}

const TERMINAL_TASK_STATUSES: TaskStatus[] = ['closed', 'exempted'];

@Injectable()
export class BusinessCapabilitiesService {
  constructor(private readonly prisma: PrismaService) {}

  async getForUser(user: BusinessCapabilitySubject): Promise<BusinessCapabilities> {
    const activeTaskWhere: Prisma.AssessmentTaskWhereInput = {
      status: { notIn: TERMINAL_TASK_STATUSES },
      NOT: { status: 'confirmed', AND: [PUBLISHED_RESULT_WHERE] },
      isExempt: false,
    };
    // Historical access follows frozen task ownership, independently of current duties.
    const historicalTaskWhere: Prisma.AssessmentTaskWhereInput = {
      lifecycleStatus: 'active',
      employeeId: { not: user.id },
      status: { in: ['confirmed', 'closed'] },
      AND: [PUBLISHED_RESULT_WHERE],
      isExempt: false,
    };
    const [
      current,
      departments,
      historical,
      confirmationApprovalCount,
    ] =
      await Promise.all([
        // Avoid findUnique batching across users with different nested count filters.
        this.prisma.user.findFirst({
          where: { id: user.id },
          select: {
            _count: { select: {
              // Keep explicit owner predicates so relation-count aggregates can filter by user.
              subordinates: { where: {
                directManagerId: user.id,
                deletedAt: null,
                status: { in: CURRENT_WORKER_STATUSES },
              } },
              managedTasks: { where: { managerId: user.id, ...activeTaskWhere } },
              deptHeadTasks: { where: { deptHeadId: user.id, ...activeTaskWhere } },
              approverTasks: { where: { approverId: user.id, ...activeTaskWhere } },
              hrOwnedCycles: { where: { hrOwnerId: user.id, status: { not: 'closed' } } },
              probationReviewsAsManager: { where: { managerId: user.id, status: { not: 'closed' } } },
            } },
          },
        }),
        this.prisma.department.findMany({
          where: { isActive: true },
          select: {
            id: true,
            parentId: true,
            leaderId: true,
            approverId: true,
            leader: { select: { directManagerId: true } },
          },
        }),
        this.prisma.user.findFirst({
          where: { id: user.id },
          select: {
            _count: { select: {
              deptHeadTasks: { where: { deptHeadId: user.id, ...historicalTaskWhere } },
              approverTasks: { where: { approverId: user.id, ...historicalTaskWhere } },
              hrOwnedCycles: { where: { hrOwnerId: user.id, status: 'closed' } },
            } },
          },
        }),
        // One application can match multiple roles; count the original OR only once.
        this.prisma.confirmationApplication.count({
          where: {
            workflowVersion: 2,
            submissionVersion: { gt: 0 },
            OR: [
              { managerId: user.id },
              { hrId: user.id },
              { companyApproverId: user.id },
            ],
          },
        }),
      ]);

    const directReportCount = current?._count.subordinates ?? 0;
    const managerTaskCount = current?._count.managedTasks ?? 0;
    const deptHeadTaskCount = current?._count.deptHeadTasks ?? 0;
    const approverTaskCount = current?._count.approverTasks ?? 0;
    const hrCycleCount = current?._count.hrOwnedCycles ?? 0;
    const probationReviewCount = current?._count.probationReviewsAsManager ?? 0;
    const historicalDepartmentTaskCount = historical?._count.deptHeadTasks ?? 0;
    const historicalApprovalTaskCount = historical?._count.approverTasks ?? 0;
    const closedHrCycleCount = historical?._count.hrOwnedCycles ?? 0;

    const relationRecords = departments.map((department) => ({
      id: department.id,
      parentId: department.parentId,
      leaderId: department.leaderId,
      leaderDirectManagerId: department.leader?.directManagerId ?? null,
      approverId: department.approverId,
    }));
    const ledDepartmentCount = relationRecords.filter((department) => department.leaderId === user.id).length;
    const approvalDepartmentCount = findDepartmentsByEffectiveApprover(relationRecords, user.id).length;

    const managerScopeCount = directReportCount + managerTaskCount;
    const departmentScopeCount = ledDepartmentCount + deptHeadTaskCount;
    const approvalScopeCount = approvalDepartmentCount + approverTaskCount;
    const canOperatePerformanceApproval = approvalScopeCount > 0;
    const isSystemManager = hasHrCapability(user, 'cycle_plan_edit') || hasHrCapability(user, 'cycle_plan_review');

    const identities: BusinessIdentity[] = [];
    this.addIdentity(identities, 'performance_manager', '绩效直属上级', managerScopeCount);
    this.addIdentity(identities, 'department_leader', '部门负责人', departmentScopeCount);
    this.addIdentity(identities, 'performance_approver', '分管领导', approvalScopeCount);
    this.addIdentity(identities, 'cycle_hr_owner', '本周期 HR 负责人', hrCycleCount);

    return {
      canManageTeam: managerScopeCount > 0,
      canReviewDepartment: departmentScopeCount > 0,
      canViewDepartmentReview: departmentScopeCount > 0 || historicalDepartmentTaskCount > 0,
      canViewPerformanceCalibration: hasHrCapability(user, 'performance_calibration') || hrCycleCount > 0 || closedHrCycleCount > 0,
      canViewPerformanceApproval:
        canOperatePerformanceApproval || historicalApprovalTaskCount > 0 || user.canViewAll || hasHrCapability(user, 'performance_lifecycle_view'),
      canOperatePerformanceApproval,
      canHandleHrCycle: hrCycleCount > 0,
      canHandleInterviews: hasHrCapability(user, 'cycle_plan_edit'),
      canHandleProbationReviews: probationReviewCount > 0,
      canHandleConfirmationApprovals: confirmationApprovalCount > 0,
      canViewReports:
        hasHrCapability(user, 'performance_lifecycle_view')
        || user.canViewAll
        || managerScopeCount > 0
        || departmentScopeCount > 0
        || approvalScopeCount > 0,
      canManageObjectives: hasHrCapability(user, 'performance_global_manage') || managerScopeCount > 0 || departmentScopeCount > 0,
      identities,
    };
  }

  /**
   * 批量计算员工列表中的业务身份。列表接口必须一次投影，避免逐人执行能力查询。
   */
  async getIdentitySummariesForUsers(userIds: string[]): Promise<Map<string, BusinessIdentity[]>> {
    const uniqueUserIds = [...new Set(userIds)].filter(Boolean);
    const result = new Map(uniqueUserIds.map((userId) => [userId, [] as BusinessIdentity[]]));
    if (uniqueUserIds.length === 0) return result;

    const [directReports, departments, managerTasks, deptHeadTasks, approverTasks, hrCycles] = await Promise.all([
      this.prisma.user.groupBy({
        by: ['directManagerId'],
        where: {
          directManagerId: { in: uniqueUserIds },
          deletedAt: null,
          status: { in: CURRENT_WORKER_STATUSES },
        },
        _count: { _all: true },
      }),
      this.prisma.department.findMany({
        where: { isActive: true },
        select: {
          id: true,
          name: true,
          parentId: true,
          leaderId: true,
          approverId: true,
          leader: {
            select: {
              name: true,
              directManagerId: true,
              directManager: { select: { name: true } },
            },
          },
          approver: { select: { name: true } },
        },
      }),
      this.groupActiveTasks('managerId', uniqueUserIds),
      this.groupActiveTasks('deptHeadId', uniqueUserIds),
      this.groupActiveTasks('approverId', uniqueUserIds),
      this.prisma.assessmentCycle.groupBy({
        by: ['hrOwnerId'],
        where: { hrOwnerId: { in: uniqueUserIds }, status: { not: 'closed' } },
        _count: { _all: true },
      }),
    ]);

    const relations = departments.map((department) => ({
      id: department.id,
      name: department.name,
      parentId: department.parentId,
      leaderId: department.leaderId,
      leaderName: department.leader?.name ?? null,
      leaderDirectManagerId: department.leader?.directManagerId ?? null,
      leaderDirectManagerName: department.leader?.directManager?.name ?? null,
      approverId: department.approverId,
      approverName: department.approver?.name ?? null,
    }));

    const directReportCounts = this.groupCounts(directReports, 'directManagerId');
    const managerTaskCounts = this.groupCounts(managerTasks, 'managerId');
    const deptHeadTaskCounts = this.groupCounts(deptHeadTasks, 'deptHeadId');
    const approverTaskCounts = this.groupCounts(approverTasks, 'approverId');
    const hrCycleCounts = this.groupCounts(hrCycles, 'hrOwnerId');

    for (const userId of uniqueUserIds) {
      const identities = result.get(userId)!;
      const ledDepartmentCount = relations.filter((department) => department.leaderId === userId).length;
      const approvalDepartmentCount = findDepartmentsByEffectiveApprover(relations, userId).length;
      this.addIdentity(
        identities,
        'performance_manager',
        '绩效直属上级',
        (directReportCounts.get(userId) ?? 0) + (managerTaskCounts.get(userId) ?? 0),
      );
      this.addIdentity(
        identities,
        'department_leader',
        '部门负责人',
        ledDepartmentCount + (deptHeadTaskCounts.get(userId) ?? 0),
      );
      this.addIdentity(
        identities,
        'performance_approver',
        '分管领导',
        approvalDepartmentCount + (approverTaskCounts.get(userId) ?? 0),
      );
      this.addIdentity(
        identities,
        'cycle_hr_owner',
        '本周期 HR 负责人',
        hrCycleCounts.get(userId) ?? 0,
      );
    }

    return result;
  }

  private groupActiveTasks(
    relation: 'managerId' | 'deptHeadId' | 'approverId',
    userIds: string[],
  ) {
    return this.prisma.assessmentTask.groupBy({
      by: [relation],
      where: {
        [relation]: { in: userIds },
        lifecycleStatus: 'active',
        status: { notIn: TERMINAL_TASK_STATUSES },
        NOT: { status: 'confirmed', AND: [PUBLISHED_RESULT_WHERE] },
        isExempt: false,
      },
      _count: { _all: true },
    } as never);
  }

  private groupCounts<T extends Record<string, unknown>>(
    rows: T[],
    key: keyof T,
  ): Map<string, number> {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const value = row[key];
      if (typeof value !== 'string') continue;
      const count = (row._count as { _all?: number } | undefined)?._all ?? 0;
      counts.set(value, count);
    }
    return counts;
  }

  private addIdentity(
    identities: BusinessIdentity[],
    type: BusinessIdentityType,
    label: string,
    count: number,
  ): void {
    if (count > 0) identities.push({ type, label, count });
  }
}
