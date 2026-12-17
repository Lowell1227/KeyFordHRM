import { hasHrCapability } from '@/auth/hr-capabilities';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AssessmentTask, Prisma, TaskStatus } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { ERROR_CODE } from '@/common/constants/error-codes';
import { AuthUser } from '@/common/types/auth.types';
import { FlowService } from '@/tasks/flow.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { buildGradeDistribution } from '@/calibration/calibration.service';
import { resolveCalibrationRecipient } from '@/calibration/calibration-recipient';
import { BulkApprovalDto } from './dto/bulk-approval.dto';
import { ApprovalRejectDto } from './dto/approval-reject.dto';
import { ApprovalQueryDto } from './dto/approval-query.dto';

/** 审批列表项。 */
export interface ApprovalListItem {
  id: string;
  cycleId: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string | null;
  position: string | null;
  deptId: string | null;
  deptName: string | null;
  status: TaskStatus;
  totalScore: number | null;
  rawGrade: string | null;
  calibratedGrade: string | null;
  isVeto: boolean;
  approverId: string | null;
  approvedAt: Date | null;
  publishedAt: Date | null;
}

/** 批量审批结果。 */
export interface BulkApprovalResult {
  approved: number;
}

@Injectable()
export class ApprovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flowService: FlowService,
    private readonly notificationsService: NotificationsService,
  ) {}

  /** GET /cycles/:id/approval — 按冻结审批人保留待办及已办理记录。 */
  async getApprovalList(
    cycleId: string,
    viewer: AuthUser,
    query: ApprovalQueryDto = {},
  ): Promise<ApprovalListItem[]> {
    await this.getCycleOrThrow(cycleId);
    const keyword = query.keyword?.trim();

    const where: Prisma.AssessmentTaskWhereInput = {
      cycleId,
      lifecycleStatus: 'active',
      isExempt: false,
      ...(query.deptId ? { deptId: query.deptId } : {}),
      ...(keyword ? { employee: { OR: [
        { name: { contains: keyword, mode: 'insensitive' as const } },
        { employeeNo: { contains: keyword, mode: 'insensitive' as const } },
      ] } } : {}),
      OR: [
        { status: { in: ['approval', 'published', 'confirmed', 'appealing', 'closed'] } },
        { flowRecords: { some: { nodeType: 'approval' } } },
      ],
    };

    if (!this.canViewAll(viewer)) {
      where.approverId = viewer.id;
    }

    const tasks = await this.prisma.assessmentTask.findMany({
      where,
      include: {
        employee: { select: { name: true, employeeNo: true, position: true } },
        dept: { select: { name: true } },
        gradeResult: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    return tasks.map((task) => this.mapToListItem(task, viewer));
  }

  /**
   * GET /cycles/:id/approval/overview — 审批概览（全校准分布只读 + 名下进度）。
   *
   * 有冻结审批关系或全局读取能力的用户可查看排除本人后的周期参照。
   */
  async getOverview(cycleId: string, viewer: AuthUser) {
    const cycle = await this.getCycleOrThrow(cycleId);
    const allTasks = await this.prisma.assessmentTask.findMany({
      where: { cycleId, isExempt: false, lifecycleStatus: 'active' },
      include: { gradeResult: { select: { calibratedGrade: true, rawGrade: true } } },
    });
    if (!this.canViewAll(viewer) && !allTasks.some(task => task.approverId === viewer.id && task.employeeId !== viewer.id)) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权查看该周期的审批概览' });
    }

    const ownPending = allTasks.filter(
      (t) => t.status === 'approval' && !t.approvedAt && t.approverId === viewer.id,
    ).length;
    const ownTotal = allTasks.filter((t) => t.approverId === viewer.id).length;
    const cyclePending = allTasks.filter((t) => t.status === 'approval' && !t.approvedAt).length;

    // 校准环节退回记录（HR 驳回 + 部门复核退回），供审批人了解重评背景
    const rejectRecords = await this.prisma.flowRecord.findMany({
      where: {
        cycleId,
        action: 'reject',
        nodeType: { in: ['hr_calibration', 'dept_review'] },
        task: { employeeId: { not: viewer.id } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        actor: { select: { name: true } },
        task: { select: { employee: { select: { name: true } } } },
      },
    });

    return {
      gradeDistribution: buildGradeDistribution(allTasks.filter(task => task.employeeId !== viewer.id), cycle),
      ownPending,
      ownTotal,
      /** 周期内仍处审批中的任务数；为 0 表示已全部通过或退回。 */
      cyclePending,
      rejects: rejectRecords.map((r) => ({
        employeeName: r.task?.employee?.name ?? '',
        nodeType: r.nodeType,
        comment: r.comment,
        createdAt: r.createdAt,
        actorName: r.actor?.name ?? null,
      })),
    };
  }

  /** POST /cycles/:id/approval — 批量审批，保留 approval 状态等待员工确认。 */
  async approveTasks(
    cycleId: string,
    dto: BulkApprovalDto,
    viewer: AuthUser,
  ): Promise<BulkApprovalResult> {
    await this.getCycleOrThrow(cycleId);

    const tasks = await this.findApprovalTasksByIds(cycleId, dto.taskIds, viewer);
    if (tasks.length !== dto.taskIds.length) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '存在非本周期、已审批、非审批状态或无权审批的任务',
      });
    }

    const now = new Date();

    await this.prisma.$transaction(
      async (tx) => {
        for (const task of [...tasks].sort((a, b) => a.id.localeCompare(b.id))) {
          await this.claimPendingTask(tx, task, viewer, { approvedAt: now });

          await tx.gradeResult.upsert({
            where: { taskId: task.id },
            create: {
              taskId: task.id,
              approverId: viewer.id,
              approvedAt: now,
            },
            update: {
              approverId: viewer.id,
              approvedAt: now,
            },
          });

          await tx.notificationLog.create({ data: {
            userId: task.employeeId, senderId: viewer.id, taskId: task.id, cycleId: task.cycleId,
            type: 'result_confirmation_required', title: '请确认绩效结果',
            content: '绩效结果已审批通过，请查看并确认结果。如不同意，可填写异议原因，提交后将由绩效直属上级重新评定，并再次审核。确认结果后由 HR 公示。',
            channel: 'system', status: 'sent', sentAt: now,
          } });

          await tx.flowRecord.create({
            data: {
              taskId: task.id,
              cycleId: task.cycleId,
              nodeType: 'approval',
              actorId: viewer.id,
              action: 'approve',
              comment: dto.comment,
            },
          });
        }
      },
      { timeout: 60000, maxWait: 10000 },
    );

    return { approved: tasks.length };
  }

  /** POST /tasks/:id/approval/reject — 审批人退回绩效校准。 */
  async rejectTask(
    taskId: string,
    dto: ApprovalRejectDto,
    viewer: AuthUser,
  ): Promise<{ id: string; status: TaskStatus }> {
    const task = await this.prisma.assessmentTask.findUnique({
      where: { id: taskId },
      include: {
        employee: { select: { name: true } },
        gradeResult: { select: { approvedAt: true } },
      },
    });

    if (!task) {
      throw new NotFoundException({
        code: ERROR_CODE.NOT_FOUND,
        message: '考核任务不存在',
      });
    }

    this.assertApprover(task, viewer);

    if (task.status !== 'approval') {
      throw new BadRequestException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '仅审批中的任务可退回',
      });
    }

    if (task.approvedAt || task.isExempt) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '任务已审批或已免考，请刷新后重试' });
    }

    await this.prisma.$transaction(
      async (tx) => {
        await this.claimPendingTask(tx, task, viewer);
        await this.flowService.transitionTx(tx, {
          task,
          action: 'reject',
          targetStatus: 'hr_calibration',
          actorId: viewer.id,
          comment: dto.comment,
          taskUpdate: { approvedAt: null },
        });

        await tx.gradeResult.updateMany({
          where: { taskId: task.id },
          data: {
            approverId: null,
            approvedAt: null,
          },
        });
      },
      { timeout: 60000, maxWait: 10000 },
    );

    // 通知 HR（优先通知执行确认的 HR，否则通知周期 HR 负责人）
    const gradeResult = await this.prisma.gradeResult.findUnique({
      where: { taskId: task.id },
      select: { hrCalibratorId: true },
    });
    const cycle = await this.prisma.assessmentCycle.findUnique({
      where: { id: task.cycleId },
      select: { hrOwnerId: true, name: true },
    });
    const notifyUserId = gradeResult?.hrCalibratorId && gradeResult.hrCalibratorId !== task.employeeId
      ? gradeResult.hrCalibratorId
      : await resolveCalibrationRecipient(this.prisma, task, cycle?.hrOwnerId ?? null);
    if (notifyUserId) {
      await this.notificationsService.create({
        userId: notifyUserId,
        senderId: viewer.id,
        cycleId: task.cycleId,
        taskId: task.id,
        type: 'approval_rejected',
        title: '绩效结果审批被退回',
        content: `${cycle?.name ?? ''}：${task.employee?.name ?? '员工'} 的绩效结果被审批退回：${dto.comment}。请在校准环节重新处理。`,
      }).catch(() => {
        // 推送失败不阻断业务
      });
    }

    return { id: task.id, status: 'hr_calibration' };
  }

  // ---------------------------------------------------------------------------
  // 内部辅助
  // ---------------------------------------------------------------------------

  /** 同一待审批版本只允许一次通过或退回；事务持有行锁直到留痕完成。 */
  private async claimPendingTask(
    tx: Prisma.TransactionClient,
    task: AssessmentTask,
    viewer: AuthUser,
    data: Prisma.AssessmentTaskUpdateManyMutationInput = {},
  ): Promise<void> {
    const claimed = await tx.assessmentTask.updateMany({
      where: {
        id: task.id,
        lifecycleStatus: 'active',
        cycleId: task.cycleId,
        status: 'approval',
        approvedAt: null,
        isExempt: false,
        approverId: viewer.id,
        updatedAt: task.updatedAt,
      },
      data: { ...data, updatedAt: new Date(Math.max(Date.now(), task.updatedAt.getTime() + 1)) },
    });
    if (claimed.count !== 1) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '任务已被其他操作更新，请刷新后重试' });
    }
  }

  private async getCycleOrThrow(cycleId: string) {
    const cycle = await this.prisma.assessmentCycle.findUnique({ where: { id: cycleId } });
    if (!cycle) {
      throw new NotFoundException({
        code: ERROR_CODE.NOT_FOUND,
        message: '考核周期不存在',
      });
    }
    return cycle;
  }

  private async findApprovalTasksByIds(cycleId: string, taskIds: string[], viewer: AuthUser) {
    const where: Prisma.AssessmentTaskWhereInput = {
      id: { in: taskIds },
      lifecycleStatus: 'active',
      cycleId,
      status: 'approval',
      approvedAt: null,
      isExempt: false,
    };

    where.approverId = viewer.id;

    return this.prisma.assessmentTask.findMany({ where });
  }

  private canViewAll(viewer: AuthUser): boolean {
    return hasHrCapability(viewer, 'performance_lifecycle_view') || viewer.canViewAll;
  }

  private assertApprover(task: AssessmentTask, viewer: AuthUser): void {
    if (task.approverId !== viewer.id) {
      throw new ForbiddenException({
        code: ERROR_CODE.FORBIDDEN,
        message: '仅审批人可操作',
      });
    }
  }

  private mapToListItem(
    task: AssessmentTask & {
      employee: { name: string; employeeNo: string | null; position: string | null } | null;
      dept: { name: string } | null;
      gradeResult: {
        calculatedScore: Prisma.Decimal | null;
        rawGrade: string | null;
        calibratedGrade: string | null;
        isVeto: boolean;
        approverId: string | null;
        approvedAt: Date | null;
      } | null;
    },
    viewer: AuthUser,
  ): ApprovalListItem {
    // 待审批列表中的本人结果尚未公示，仅保留办理状态和责任人。
    const hideOwnResult = task.employeeId === viewer.id;
    return {
      id: task.id,
      cycleId: task.cycleId,
      employeeId: task.employeeId,
      employeeName: task.employee?.name ?? '',
      employeeNo: task.employee?.employeeNo ?? null,
      position: task.employee?.position ?? null,
      deptId: task.deptId,
      deptName: task.dept?.name ?? null,
      status: task.status,
      totalScore: hideOwnResult ? null : task.gradeResult?.calculatedScore?.toNumber() ?? null,
      rawGrade: hideOwnResult ? null : task.gradeResult?.rawGrade ?? null,
      calibratedGrade: hideOwnResult ? null : task.gradeResult?.calibratedGrade ?? null,
      isVeto: hideOwnResult ? false : task.gradeResult?.isVeto ?? false,
      approverId: task.approverId ?? null,
      approvedAt: task.approvedAt,
      publishedAt: task.publishedAt ?? null,
    };
  }
}
