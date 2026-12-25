import { assertCurrentModuleCapability } from '@/auth/current-module-capability';
import { cancelledFirstHireIdentity } from './cancelled-first-hire-identity';
import { normalizeEmployeePosition } from './employee-position-reference';
import { validatePersonnelReferences } from '@/personnel-reference-data/personnel-reference-validation';
import { validateContractSubject } from '@/contract-subjects/contract-subject-reference';
import { assertValidContractChanges } from './employee-contract-validation';
import { canOmitPerformanceManager } from './employee-archive-validation';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { terminateEmploymentPerformance } from '@/performance-lifecycle/lifecycle-employment';
import {
  AccountType,
  CompanyCode,
  EmploymentType,
  ExternalIdentityStatus,
  EmployeeDataChangeRequest,
  EmployeeNumberStatus,
  OnboardingIntakeType,
  OnboardingStatus,
  Prisma,
  SysRole,
  UserStatus,
} from '@prisma/client';
import { ERROR_CODE } from '@/common/constants/error-codes';
import { AuthUser } from '@/common/types/auth.types';
import { hasHrCapability } from '@/auth/hr-capabilities';
import { PrismaService } from '@/prisma/prisma.service';
import * as bcrypt from 'bcrypt';
import { EmployeeOnboardingService } from './employee-onboarding.service';
import { RESIGNATION_BINDING_DISABLED_REASON } from './employee-effective-date.service';
import { CURRENT_WORKER_STATUSES } from '@/common/personnel/current-worker';
import { assertManualEmploymentBoundary, resignationDay } from './manual-employment-boundary';
import { lockTalentSource, resolveTalentApplicationSource } from './employee-talent-source';
import { employeeDataChangeView } from './employee-data-change-view';
import { approvedEmploymentSourceWhere, nextBusinessDate, selectEmploymentAt, shanghaiBusinessDate } from './employment-timeline';

export type EmployeeReviewScope = 'profile' | 'performance';

export interface ApproveEmployeeReviewsInput {
  requestIds: string[];
  requestVersions?: Record<string, number>;
  scopes: EmployeeReviewScope[];
}

class ReviewVersionConflictException extends ConflictException {
  constructor() {
    super({ code: ERROR_CODE.CONFLICT, message: '申请版本缺失或已变化，请刷新后重新核对再审核' });
  }
}

export interface EmployeeReviewBatchResult {
  succeeded: Array<{ requestId: string; scopes: EmployeeReviewScope[] }>;
  failed: Array<{ requestId: string; reason: string }>;
}

export interface ProposePerformanceManagerInput {
  managerId: string | null;
}

export interface EmployeeReviewQuery {
  page: number;
  pageSize: number;
  status?: 'pending' | 'approved' | 'rejected' | 'all';
  keyword?: string;
}

@Injectable()
export class EmployeeDataReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly onboarding?: EmployeeOnboardingService,
  ) {}

  async findAll(query: EmployeeReviewQuery) {
    const where: Prisma.EmployeeDataChangeRequestWhereInput = {
      recordStatus: 'submitted',
      archivedAt: null,
    };
    const filters: Prisma.EmployeeDataChangeRequestWhereInput[] = [];
    if (query.keyword?.trim()) {
      const keyword = query.keyword.trim();
      filters.push({
        OR: [
          { employeeName: { contains: keyword, mode: 'insensitive' } },
          { employeeNo: { contains: keyword, mode: 'insensitive' } },
        ],
      });
    }
    if (!query.status || query.status === 'pending') {
      filters.push({
        OR: [
          { profileReviewStatus: 'pending' },
          { performanceReviewStatus: 'pending' },
        ],
      });
    } else if (query.status === 'rejected') {
      filters.push({
        OR: [
          { profileReviewStatus: 'rejected' },
          { performanceReviewStatus: 'rejected' },
        ],
      });
    } else if (query.status === 'approved') {
      filters.push({ AND: [
        { profileReviewStatus: { in: ['approved', 'not_required'] } },
        { performanceReviewStatus: { in: ['approved', 'not_required'] } },
      ] });
    }
    if (filters.length > 0) where.AND = filters;
    const [items, total] = await Promise.all([
      this.prisma.employeeDataChangeRequest.findMany({
        where,
        include: {
          createdBy: { select: { id: true, name: true, sysRole: true } },
          profileReviewedBy: { select: { id: true, name: true } },
          performanceReviewedBy: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.employeeDataChangeRequest.count({ where }),
    ]);
    return {
      total,
      page: query.page,
      pageSize: query.pageSize,
      items: items.map((item) => employeeDataChangeView(item)),
    };
  }

  async proposePerformanceManager(
    userId: string,
    input: ProposePerformanceManagerInput,
    operator: AuthUser,
  ) {
    if (!hasHrCapability(operator, 'employee_archive_edit')) throw new ForbiddenException('无权限编辑员工档案');
    return this.prisma.$transaction(async tx => {
    const user = await tx.user.findUnique({
      where: {
        id: userId,
        deletedAt: null,
        archivedAt: null,
        accountType: AccountType.employee,
        status: { in: CURRENT_WORKER_STATUSES },
      },
      select: {
        id: true,
        employeeNo: true,
        name: true,
        directManagerId: true,
        deletedAt: true,
        dept: { select: { parentId: true, leaderId: true } },
      },
    });
    if (!user) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '员工不存在' });
    }
    if (input.managerId === userId) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '绩效直属上级不能是员工本人' });
    }
    if ((input.managerId ?? null) === (user.directManagerId ?? null)) {
      throw new BadRequestException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '未检测到实际变更，无需提交',
      });
    }
    if (input.managerId) {
      const manager = await tx.user.findUnique({
        where: {
          id: input.managerId,
          deletedAt: null,
          accountType: AccountType.employee,
          status: { in: CURRENT_WORKER_STATUSES },
        },
        select: { id: true, name: true },
      });
      if (!manager) {
        throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '绩效直属上级不存在或已停用' });
      }
    } else if (!canOmitPerformanceManager(userId, user.dept)) {
      throw new BadRequestException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '只有组织最高负责人可以不设置绩效直属上级',
      });
    }

      const pending = await tx.employeeDataChangeRequest.findFirst({ where: {
        userId, sourceType: 'manual_performance_relation', recordStatus: 'submitted', archivedAt: null,
        performanceReviewStatus: { in: ['pending', 'applying', 'rejected'] },
      }, orderBy: { createdAt: 'desc' } });
      if (pending?.performanceReviewStatus === 'applying') throw new ConflictException('绩效关系正在处理，请刷新后重试');
      const data = {
        baseValue: { performance: { managerId: user.directManagerId } },
        proposedValue: { performance: { managerId: input.managerId } },
        validationErrors: [], createdById: operator.id, rejectedReason: null,
        recordStatus: 'submitted', profileReviewStatus: 'not_required', performanceReviewStatus: 'applying',
      };
      const request = pending ? await tx.employeeDataChangeRequest.update({
        where: { id: pending.id, requestVersion: pending.requestVersion, updatedAt: pending.updatedAt }, data: {
          ...data, requestVersion: { increment: 1 },
          revisionHistory: [...(Array.isArray(pending.revisionHistory) ? pending.revisionHistory : []), {
            version: pending.requestVersion, baseValue: pending.baseValue, proposedValue: pending.proposedValue,
            performanceReviewStatus: pending.performanceReviewStatus,
            performanceReviewedById: pending.performanceReviewedById,
            performanceReviewedAt: pending.performanceReviewedAt?.toISOString() ?? null,
          }] as Prisma.InputJsonValue,
        },
      }) : await tx.employeeDataChangeRequest.create({ data: {
        userId, employeeNo: user.employeeNo, employeeName: user.name, sourceType: 'manual_performance_relation', ...data,
      } });
      await this.applyPerformanceRelation(tx, request);
      const applied = await tx.employeeDataChangeRequest.update({ where: { id: request.id }, data: {
        performanceReviewStatus: 'approved', performanceReviewedAt: null, performanceReviewedById: null, appliedAt: new Date(),
      } });
      await tx.auditLog.create({ data: { userId: operator.id, action: 'apply_employee_archive_change',
        entityType: 'employee_data_change_request', entityId: request.id, newValue: { scopes: ['performance'] },
      } });
      return employeeDataChangeView(applied);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async setPendingPerformanceManager(
    requestId: string,
    managerId: string,
    operator: AuthUser,
  ) {
    const [request, manager] = await Promise.all([
      this.prisma.employeeDataChangeRequest.findUnique({ where: { id: requestId } }),
      this.prisma.user.findUnique({
        where: {
          id: managerId,
          deletedAt: null,
          accountType: AccountType.employee,
          status: { in: CURRENT_WORKER_STATUSES },
        },
        select: { id: true, name: true, deletedAt: true },
      }),
    ]);
    if (!request) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '审核记录不存在' });
    }
    if (request.recordStatus === 'draft') {
      throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '草稿尚未提交审核' });
    }
    if (request.recordStatus === 'archived' || request.archivedAt) {
      throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '该记录已归档' });
    }
    if (request.performanceReviewStatus !== 'pending') {
      throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '绩效关系审核已处理' });
    }
    if (!manager || manager.deletedAt) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '绩效直属上级不存在或已停用' });
    }
    if (request.userId === managerId) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '绩效直属上级不能是员工本人' });
    }
    const proposed = this.record(request.proposedValue);
    const updatedProposed = {
      ...proposed,
      performance: { managerName: manager.name, managerId },
    };
    return employeeDataChangeView(await this.updatePendingPerformanceRequest(request, {
        proposedValue: updatedProposed as Prisma.InputJsonValue,
        validationErrors: this.stringArray(request.validationErrors)
          .filter((error) => !error.includes('绩效直属上级')),
        rejectedReason: null,
        createdById: operator.id,
    }, operator.id));
  }

  private async updatePendingPerformanceRequest(
    request: EmployeeDataChangeRequest,
    data: Prisma.EmployeeDataChangeRequestUncheckedUpdateInput,
    operatorId: string,
  ) {
    try {
      return await this.prisma.$transaction(async tx => {
        await lockTalentSource(tx, request.talentCandidateId);
        return tx.employeeDataChangeRequest.update({ where: { id: request.id, requestVersion: request.requestVersion,
          updatedAt: request.updatedAt, performanceReviewStatus: 'pending', cancelledAt: null, archivedAt: null },
        data: { ...data, requestVersion: { increment: 1 },
          revisionHistory: [...(Array.isArray(request.revisionHistory) ? request.revisionHistory : []), {
            version: request.requestVersion, baseValue: request.baseValue, proposedValue: request.proposedValue,
            validationErrors: request.validationErrors, validationWarnings: request.validationWarnings,
            profileReviewStatus: request.profileReviewStatus, performanceReviewStatus: request.performanceReviewStatus,
            rejectedReason: request.rejectedReason,
            profileReviewedById: request.profileReviewedById, profileReviewedAt: request.profileReviewedAt?.toISOString() ?? null,
            performanceReviewedById: request.performanceReviewedById, performanceReviewedAt: request.performanceReviewedAt?.toISOString() ?? null,
            appliedAt: request.appliedAt?.toISOString() ?? null, updatedAt: request.updatedAt.toISOString(),
            revisedById: operatorId, revisedAt: new Date().toISOString(),
          }] as Prisma.InputJsonValue,
        } });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (['P2025', 'P2034'].includes(String(this.record(error).code))) {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '申请已被其他操作更新，请刷新后重试' });
      }
      throw error;
    }
  }

  async approveBatch(
    input: ApproveEmployeeReviewsInput,
    operator: AuthUser,
  ): Promise<EmployeeReviewBatchResult> {
    if (!hasHrCapability(operator, 'employee_archive_review')) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权限审核人事变更' });
    }
    const requestIds = [...new Set(input.requestIds)];
    const scopes = [...new Set(input.scopes)];
    if (scopes.length === 0) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '请选择审核范围' });
    }

    const succeededByRequest = new Map<string, EmployeeReviewScope[]>();
    const failedByRequest = new Map<string, string>();
    const addSucceeded = (requestId: string, scope: EmployeeReviewScope) => {
      const applied = succeededByRequest.get(requestId) ?? [];
      if (!applied.includes(scope)) applied.push(scope);
      succeededByRequest.set(requestId, applied);
    };

    const approveScope = async (tx: Prisma.TransactionClient, requestId: string, scope: EmployeeReviewScope): Promise<boolean> => {
        await assertCurrentModuleCapability(tx, operator, 'employee_archive_review');
        const requestVersion = input.requestVersions?.[requestId];
        if (!Number.isSafeInteger(requestVersion) || requestVersion! < 1) throw new ReviewVersionConflictException();
        const request = await tx.employeeDataChangeRequest.findUnique({ where: { id: requestId } });
        if (!request) {
          throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '审核记录不存在' });
        }
        if (request.requestVersion !== requestVersion) throw new ReviewVersionConflictException();
        if (request.sourceSystem === 'archive_assistant_pilot') throw new BadRequestException('测试资料仅可保存待核草稿');
        if (request.recordStatus === 'draft') {
          throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '草稿尚未提交审核' });
        }
        if (request.recordStatus === 'archived' || request.archivedAt) {
          throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '该记录已归档' });
        }
        if (request.cancelledAt || request.recordStatus === 'cancelled' || request.onboardingStatus === OnboardingStatus.cancelled) {
          throw new ConflictException('入职申请已取消');
        }
        const status = scope === 'profile'
          ? request.profileReviewStatus
          : request.performanceReviewStatus;
        if (status !== 'pending') return false;
        if (scope === 'performance' && await EmployeeOnboardingService.supersededFirstHire(tx, request)) {
          throw new ConflictException('员工已有后续生效的入职记录，请核对当前任职，不能审核旧绩效关系。');
        }
        await lockTalentSource(tx, request.talentCandidateId);

        const errors = this.stringArray(request.validationErrors);
        const relevantError = scope === 'performance'
          ? errors.find((error) => error.includes('绩效直属上级'))
          : errors.find((error) => !error.includes('绩效直属上级'));
        if (relevantError) {
          throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: relevantError });
        }

        const claimed = scope === 'profile'
          ? await tx.employeeDataChangeRequest.updateMany({
            where: { id: requestId, requestVersion, recordStatus: 'submitted', archivedAt: null, cancelledAt: null, profileReviewStatus: 'pending' },
            data: { profileReviewStatus: 'applying' },
          })
          : await tx.employeeDataChangeRequest.updateMany({
            where: { id: requestId, requestVersion, recordStatus: 'submitted', archivedAt: null, cancelledAt: null, performanceReviewStatus: 'pending' },
            data: { performanceReviewStatus: 'applying' },
          });
        if (claimed.count !== 1) throw new ReviewVersionConflictException();

        const now = new Date();

        let subjectUserId = request.userId;
        if (scope === 'profile') {
          if (request.intakeType === OnboardingIntakeType.reentry) {
            if (!this.onboarding || !request.userId) {
              throw new BadRequestException({ code: ERROR_CODE.INTERNAL, message: '再入职审核服务未就绪' });
            }
            await tx.employeeDataChangeRequest.update({ where: { id: requestId }, data: {
              profileReviewStatus: 'approved', profileReviewedAt: now, profileReviewedById: operator.id,
            } });
            await this.onboarding.applyApprovedReentry(tx, request.id, operator, new Date());
            subjectUserId = request.userId;
          } else {
            subjectUserId = await this.applyProfile(tx, request, operator);
            if (request.intakeType === OnboardingIntakeType.new_hire && request.employeeNo) {
              const employee = this.record(this.record(request.proposedValue).employee);
              const effectiveFrom = this.requiredDate(employee.effectiveFrom, '入职生效日期不能为空');
              const historicalOnly = !request.requiresArrivalConfirmation && Boolean(this.nullableDate(employee.effectiveTo)
                && this.nullableDate(employee.effectiveTo)! < shanghaiBusinessDate());
              const pendingEntry = !historicalOnly && (effectiveFrom > shanghaiBusinessDate()
                || (request.requiresArrivalConfirmation && !request.arrivalConfirmedAt));
              await tx.employeeNumberAssignment.updateMany({
                where: {
                  sourceRequestId: request.id,
                  employeeNo: request.employeeNo,
                  status: EmployeeNumberStatus.reserved,
                },
                data: {
                  userId: subjectUserId,
                  status: historicalOnly ? EmployeeNumberStatus.historical : pendingEntry ? EmployeeNumberStatus.reserved : EmployeeNumberStatus.current,
                  effectiveFrom,
                },
              });
              await tx.employeeDataChangeRequest.update({
                where: { id: request.id },
                data: { onboardingStatus: pendingEntry ? OnboardingStatus.pending_entry : OnboardingStatus.effective },
              });
              if (pendingEntry) {
                await tx.user.update({ where: { id: subjectUserId }, data: {
                  employeeNo: request.employeeNo,
                  status: UserStatus.pending_entry,
                  sysRole: SysRole.employee,
                  hrCapabilities: { set: [] },
                  canViewAll: false,
                  isAssessorOnly: false,
                } });
              }
            }
          }
        } else {
          await this.applyPerformanceRelation(tx, request);
          await tx.employeeDataChangeRequest.update({ where: { id: requestId }, data: {
            performanceReviewStatus: 'approved', performanceReviewedAt: now, performanceReviewedById: operator.id,
          } });
          if (request.intakeType && request.profileReviewStatus === 'approved' && this.onboarding) {
            await this.onboarding.finalizeApprovedOnboarding(tx, request.id, new Date());
          }
        }

        const updateData: Prisma.EmployeeDataChangeRequestUncheckedUpdateInput = {};
        if (scope === 'profile') {
          updateData.profileReviewStatus = 'approved';
          updateData.profileReviewedAt = now;
          updateData.profileReviewedById = operator.id;
          updateData.userId = subjectUserId;
          if (request.performanceReviewStatus !== 'pending') updateData.appliedAt = now;
        } else {
          updateData.performanceReviewStatus = 'approved';
          updateData.performanceReviewedAt = now;
          updateData.performanceReviewedById = operator.id;
          if (request.profileReviewStatus !== 'pending') updateData.appliedAt = now;
        }
        const proposedEmployee = this.record(this.record(request.proposedValue).employee);
        const leaveDate = resignationDay(proposedEmployee.leaveDate);
        const effectiveDate = proposedEmployee.changeType === 'resignation' && leaveDate
          ? nextBusinessDate(leaveDate)
          : this.nullableDate(proposedEmployee.effectiveDate ?? proposedEmployee.effectiveFrom);
        if (effectiveDate && effectiveDate > shanghaiBusinessDate(now)) updateData.appliedAt = null;
        if (request.requiresArrivalConfirmation && !request.arrivalConfirmedAt) updateData.appliedAt = null;
        await tx.employeeDataChangeRequest.update({ where: { id: requestId }, data: updateData });
        if (request.sourceType === 'employee_roster_import' && request.sourceBatchId) {
          await this.completeImportBatchIfReady(tx, request.sourceBatchId);
        }
        await tx.auditLog.create({
          data: {
            userId: operator.id,
            action: 'approve_employee_data_change',
            entityType: 'employee_data_change_request',
            entityId: requestId,
            newValue: { scopes: [scope], requestVersion: request.requestVersion },
          },
        });
        return true;
    };

    // One request is atomic; independent employees can succeed separately.
    // Retry unresolved same-batch managers only after another request made progress.
    {
      let queue = [...requestIds];
      while (queue.length > 0) {
        const deferred: string[] = [];
        let progressed = false;
        for (const requestId of queue) {
          try {
            let applied: EmployeeReviewScope[];
            for (let attempt = 1; ; attempt++) {
              try {
                applied = await this.prisma.$transaction(async (tx) => {
                  if (!hasHrCapability(operator, 'employee_archive_review')) {
                    throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '无权限审核人事变更' });
                  }
                  const appliedScopes: EmployeeReviewScope[] = [];
                  for (const scope of ['profile', 'performance'] as EmployeeReviewScope[]) {
                    if (scopes.includes(scope) && await approveScope(tx, requestId, scope)) appliedScopes.push(scope);
                  }
                  return appliedScopes;
                }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
                break;
              } catch (error) {
                // P2034 guarantees rollback; replay all scopes and guards, never an uncertain commit.
                if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034') throw error;
                if (attempt >= 3) throw new ConflictException('资料正在被其他操作更新，请刷新后重试审核');
              }
            }
            for (const scope of applied) addSucceeded(requestId, scope);
            if (applied.length) progressed = true;
          } catch (error) {
            if (requestIds.length === 1 && error instanceof ReviewVersionConflictException) throw error;
            const message = this.errorMessage(error);
            if (message.includes('花名册直属主管') && message.includes('无法唯一匹配')) {
              deferred.push(requestId);
              continue;
            }
            if (!failedByRequest.has(requestId)) failedByRequest.set(requestId, message);
          }
        }
        if (deferred.length === 0) break;
        if (!progressed) {
          for (const requestId of deferred) {
            if (!failedByRequest.has(requestId)) {
              failedByRequest.set(requestId, '花名册直属主管无法唯一匹配');
            }
          }
          break;
        }
        queue = deferred;
      }
    }

    const result: EmployeeReviewBatchResult = { succeeded: [], failed: [] };
    for (const requestId of requestIds) {
      const appliedScopes = succeededByRequest.get(requestId);
      if (appliedScopes?.length) result.succeeded.push({ requestId, scopes: appliedScopes });
      const reason = failedByRequest.get(requestId);
      if (reason) result.failed.push({ requestId, reason });
      if (!appliedScopes?.length && !reason) {
        result.failed.push({ requestId, reason: '该记录已处理' });
      }
    }
    return result;
  }

  /** Apply a submitted archive edit in its caller's transaction, without granting review authority. */
  async applyArchiveChange(tx: Prisma.TransactionClient, requestId: string, operator: AuthUser) {
    if (!hasHrCapability(operator, 'employee_archive_edit') && !hasHrCapability(operator, 'employee_contract_manage')) throw new ForbiddenException('无权限编辑员工档案');
    await assertCurrentModuleCapability(tx, operator, 'employee_archive_edit', 'employee_contract_manage');
    const request = await tx.employeeDataChangeRequest.findUnique({ where: { id: requestId } });
    if (!request || request.sourceType !== 'manual_archive_change' || request.intakeType || !request.userId
      || request.sourceSystem === 'archive_assistant_pilot' || request.archivedAt || request.cancelledAt
      || request.recordStatus !== 'submitted' || [request.profileReviewStatus, request.performanceReviewStatus].includes('applying')) {
      throw new ConflictException('该记录不能作为员工档案修改直接生效');
    }
    const profileChanged = request.profileReviewStatus === 'pending';
    const performanceChanged = request.performanceReviewStatus === 'pending';
    if (!profileChanged && !performanceChanged) throw new ConflictException('档案变更已处理，请重新加载');
    const employee = this.record(this.record(request.proposedValue).employee);
    const current = await tx.user.findUnique({ where: { id: request.userId }, select: { status: true, accountType: true, archivedAt: true, deletedAt: true } });
    if (!current || current.accountType !== AccountType.employee || current.archivedAt || current.deletedAt) throw new ConflictException('该员工档案不可编辑');
    if (employee.employeeStatus !== current.status
      && ([UserStatus.resigned, UserStatus.pending_entry] as UserStatus[]).some(status => status === current.status || status === employee.employeeStatus)) {
      throw new ConflictException('入职、再入职和离职请通过入离职办理入口处理');
    }
    await tx.employeeDataChangeRequest.update({
      where: { id: requestId, requestVersion: request.requestVersion, updatedAt: request.updatedAt },
      data: { ...(profileChanged ? { profileReviewStatus: 'applying' } : {}),
        ...(performanceChanged ? { performanceReviewStatus: 'applying' } : {}) },
    });
    if (profileChanged) await this.applyProfile(tx, request, operator, true);
    if (performanceChanged) await this.applyPerformanceRelation(tx, request);
    if (current.status === UserStatus.pending_entry) await this.syncPendingArrivalArchive(tx, request, operator, profileChanged, performanceChanged);
    const applied = await tx.employeeDataChangeRequest.update({ where: { id: requestId }, data: {
      profileReviewStatus: profileChanged ? 'approved' : 'not_required',
      performanceReviewStatus: performanceChanged ? 'approved' : 'not_required',
      profileReviewedAt: null, profileReviewedById: null, performanceReviewedAt: null, performanceReviewedById: null,
      appliedAt: new Date(),
    } });
    await tx.auditLog.create({ data: { userId: operator.id, action: 'apply_employee_archive_change',
      entityType: 'employee_data_change_request', entityId: requestId,
      newValue: { scopes: [...(profileChanged ? ['profile'] : []), ...(performanceChanged ? ['performance'] : [])],
        requestVersion: request.requestVersion },
    } });
    return employeeDataChangeView(applied);
  }

  private async syncPendingArrivalArchive(tx: Prisma.TransactionClient, archiveRequest: { id: string; userId: string | null; proposedValue: Prisma.JsonValue }, operator: AuthUser, profileChanged: boolean, performanceChanged: boolean) {
    const request = await tx.employeeDataChangeRequest.findFirst({ where: {
      userId: archiveRequest.userId, intakeType: { not: null }, requiresArrivalConfirmation: true,
      onboardingStatus: OnboardingStatus.pending_entry, profileReviewStatus: 'approved',
      archivedAt: null, cancelledAt: null, arrivalConfirmedAt: null,
    } });
    // Legacy pending-entry archives without a live onboarding carrier may still
    // correct personal/contract data. Employment changes are guarded separately.
    if (!request) return;
    const proposed = this.record(request.proposedValue);
    const archive = this.record(archiveRequest.proposedValue);
    const protectedFields = ['employeeNo', 'employeeStatus', 'entryDate', 'effectiveFrom', 'effectiveTo', 'effectiveDate', 'leaveDate', 'lastWorkingDate', 'changeType'];
    const employee = { ...this.record(proposed.employee), ...Object.fromEntries(Object.entries(this.record(archive.employee))
      .filter(([key]) => !protectedFields.includes(key))) };
    const performance = this.record(archive.performance);
    await tx.employeeDataChangeRequest.update({ where: { id: request.id, requestVersion: request.requestVersion, updatedAt: request.updatedAt }, data: {
      proposedValue: { ...proposed, ...(profileChanged ? { employee } : {}), ...(performanceChanged ? { performance } : {}) } as Prisma.InputJsonValue,
      ...(performanceChanged ? { performanceReviewStatus: 'approved', performanceReviewedAt: null, performanceReviewedById: null } : {}),
      requestVersion: { increment: 1 },
      revisionHistory: [...(Array.isArray(request.revisionHistory) ? request.revisionHistory : []), {
        action: 'apply_employee_archive_change', sourceRequestId: archiveRequest.id, version: request.requestVersion,
        proposedValue: request.proposedValue, performanceReviewStatus: request.performanceReviewStatus,
        performanceReviewedById: request.performanceReviewedById, performanceReviewedAt: request.performanceReviewedAt?.toISOString() ?? null,
        profileReviewedById: request.profileReviewedById, profileReviewedAt: request.profileReviewedAt?.toISOString() ?? null,
        revisedById: operator.id,
      }] as Prisma.InputJsonValue,
    } });
  }

  async rejectBatch(
    requestIds: string[],
    reason: string,
    operator: AuthUser,
    requestVersions?: Record<string, number>,
  ): Promise<EmployeeReviewBatchResult> {
    if (!hasHrCapability(operator, 'employee_archive_review')) {
      throw new BadRequestException({ code: ERROR_CODE.FORBIDDEN, message: '无权限退回人事变更' });
    }
    const result: EmployeeReviewBatchResult = { succeeded: [], failed: [] };
    for (const requestId of [...new Set(requestIds)]) {
      try {
        await this.prisma.$transaction(async (tx) => {
          await assertCurrentModuleCapability(tx, operator, 'employee_archive_review');
          const requestVersion = requestVersions?.[requestId];
          if (!Number.isSafeInteger(requestVersion) || requestVersion! < 1) throw new ReviewVersionConflictException();
          const request = await tx.employeeDataChangeRequest.findUnique({ where: { id: requestId } });
          if (!request) throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '审核记录不存在' });
          if (request.requestVersion !== requestVersion) throw new ReviewVersionConflictException();
          if (request.recordStatus === 'draft') {
            throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '草稿尚未提交审核' });
          }
          if (request.recordStatus === 'archived' || request.archivedAt) {
            throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '该记录已归档' });
          }
          const profilePending = request.profileReviewStatus === 'pending';
          const performancePending = request.performanceReviewStatus === 'pending';
          if (!profilePending && !performancePending) {
            throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '该记录已处理' });
          }
          await lockTalentSource(tx, request.talentCandidateId);
          const now = new Date();
          const claimed = await tx.employeeDataChangeRequest.updateMany({
            where: { id: requestId, requestVersion, recordStatus: 'submitted', archivedAt: null,
              profileReviewStatus: request.profileReviewStatus, performanceReviewStatus: request.performanceReviewStatus },
            data: {
              ...(profilePending ? {
                profileReviewStatus: 'rejected',
                profileReviewedById: operator.id,
                profileReviewedAt: now,
              } : {}),
              ...(performancePending ? {
                performanceReviewStatus: 'rejected',
                performanceReviewedById: operator.id,
                performanceReviewedAt: now,
              } : {}),
              rejectedReason: reason.trim(),
            },
          });
          if (claimed.count !== 1) throw new ReviewVersionConflictException();
          await tx.auditLog.create({
            data: {
              userId: operator.id,
              action: 'reject_employee_data_change',
              entityType: 'employee_data_change_request',
              entityId: requestId,
              newValue: { reason: reason.trim(), requestVersion: request.requestVersion },
            },
          });
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        result.succeeded.push({ requestId, scopes: ['profile', 'performance'] });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
          error = new ReviewVersionConflictException();
        }
        if (new Set(requestIds).size === 1 && error instanceof ReviewVersionConflictException) throw error;
        result.failed.push({ requestId, reason: this.errorMessage(error) });
      }
    }
    return result;
  }

  private async applyProfile(
    tx: Prisma.TransactionClient,
    request: {
      id: string;
      userId: string | null;
      employeeNo: string | null;
      intakeType: OnboardingIntakeType | null;
      talentCandidateId?: string | null;
      talentApplicationId?: string | null;
      requiresArrivalConfirmation?: boolean;
      arrivalConfirmedAt?: Date | null;
      revisionHistory?: Prisma.JsonValue;
      sourceBatchId: string | null;
      sourceType: string;
      baseValue: Prisma.JsonValue;
      proposedValue: Prisma.JsonValue;
    },
    operator: AuthUser,
    directArchiveEdit = false,
  ): Promise<string> {
    const proposed = this.record(request.proposedValue);
    const employee = this.record(proposed.employee);
    const firstHireIdentity = this.record(this.record(request.baseValue).firstHireIdentity);
    const replacementFirstHire = !request.userId && request.intakeType === 'new_hire' && request.requiresArrivalConfirmation
      && typeof firstHireIdentity.userId === 'string';
    if (replacementFirstHire) {
      await resolveTalentApplicationSource(tx, request.talentCandidateId ?? null, undefined, request);
      const source = await cancelledFirstHireIdentity(tx, request.talentCandidateId ?? null, request.talentApplicationId ?? null, request.id,
        employee, this.record(proposed.profile));
      if (!source || source.issue || source.userId !== firstHireIdentity.userId) {
        throw new ConflictException(source?.issue || '原待入职身份已变化，请核对原档案');
      }
      // Establish the archive link only when the original profile review gate succeeds.
      request = { ...request, userId: source.userId };
    }
    const baseEmployee = this.record(this.record(request.baseValue).employee);
    const referenceSnapshot = proposed.referenceSnapshotVersion === 1 ? structuredClone(proposed) : {};
    const referenceBase = await normalizeEmployeePosition(tx, employee, baseEmployee, !request.userId, this.record(referenceSnapshot.employee));
    await validatePersonnelReferences(tx, { employee, profile: this.record(proposed.profile) },
      { employee: referenceBase, profile: this.record(this.record(request.baseValue).profile) }, referenceSnapshot);
    const rosterManagerName = this.nullableString(employee.managerName);
    const rosterManagerId = this.nullableString(employee.managerId);
    if (!rosterManagerId && rosterManagerName) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '请维护者明确选择花名册直属主管并重新提交',
        data: { fieldErrors: { 'employee.managerId': '请选择花名册直属主管，不能仅凭姓名自动匹配' } } });
    }

    const canKeepHistoricalMissing = Boolean(request.userId)
      && request.sourceType === 'manual_archive_change' && !request.intakeType;
    const name = this.requiredString(employee.name, '姓名不能为空');
    const employeeNo = directArchiveEdit && employee.employeeStatus === UserStatus.pending_entry
      ? this.nullableString(employee.employeeNo) : this.requiredString(employee.employeeNo, '工号不能为空');
    let companyValue = employee.company;
    if (companyValue === undefined) {
      companyValue = baseEmployee.company;
      if (companyValue === undefined && request.userId) {
        companyValue = (await tx.employmentRecord.findFirst({ where: { userId: request.userId },
          orderBy: { effectiveFrom: 'desc' }, select: { company: true } }))?.company;
      }
      employee.company = companyValue ?? null;
    }
    if (companyValue != null && !Object.values(CompanyCode).includes(companyValue as CompanyCode)) {
      throw new BadRequestException('所属公司资料无效，请重新选择');
    }
    const company = companyValue == null ? null : companyValue as CompanyCode;
    const deptId = this.nullableString(employee.deptId);
    if ((!deptId && this.stringArrayValue(employee.organizationPath).length)
      || (Array.isArray(employee.organizationEnsurePaths) && employee.organizationEnsurePaths.length)
      || (Array.isArray(employee.organizationLeaderPaths) && employee.organizationLeaderPaths.length)) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '旧申请含未确认的组织路径，请维护者明确选择部门并重新提交',
        data: { fieldErrors: { 'employee.deptId': '请明确选择部门；组织路径不能自动创建或匹配部门' } } });
    }
    if (!deptId && !(canKeepHistoricalMissing && baseEmployee.deptId === null && employee.deptId === null)) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '所属部门不能为空' });
    }
    const entryDate = canKeepHistoricalMissing && baseEmployee.entryDate === null && employee.entryDate === null
      ? null : this.requiredDate(employee.entryDate, '入职日期不能为空');
    const employmentType = this.enumValue(employee.employmentType, Object.values(EmploymentType), EmploymentType.full_time);
    const employeeStatus = this.enumValue(employee.employeeStatus, Object.values(UserStatus), UserStatus.active);
    const phone = this.nullableString(employee.phone);
    const positionId = this.nullableString(employee.positionId);
    const position = this.nullableString(employee.position);
    const jobFamily = this.nullableString(employee.jobFamily);
    const plannedRegularDate = this.nullableDate(employee.plannedRegularDate);
    const actualRegularDate = this.nullableDate(employee.actualRegularDate);
    const isResignation = request.sourceType === 'manual_employment_change' && employee.changeType === 'resignation';
    const leaveDate = isResignation ? resignationDay(employee.leaveDate) : this.nullableDate(employee.leaveDate);
    const lastWorkingDate = isResignation ? resignationDay(employee.lastWorkingDate) : null;
    const isManualEmployment = request.sourceType === 'manual_employment_change'
      || request.sourceType === 'manual_employee_create';
    const today = shanghaiBusinessDate();
    if (request.sourceType === 'manual_employment_change') {
      const current = request.userId ? await tx.user.findUnique({ where: { id: request.userId, deletedAt: null, archivedAt: null },
        select: { status: true, accountType: true, employeeNo: true } }) : null;
      const submittedEnd = this.nullableDate(employee.effectiveTo);
      assertManualEmploymentBoundary({ employeeStatus, currentStatus: current?.status, changeType: employee.changeType, leaveDate, lastWorkingDate: isResignation ? lastWorkingDate : this.nullableDate(employee.lastWorkingDate),
        effectiveTo: submittedEnd });
      if (isResignation && (!submittedEnd || submittedEnd >= today)
        && (current?.accountType !== AccountType.employee || !current.employeeNo || current.employeeNo !== employeeNo)) {
        throw new ConflictException('员工或当前工号已变化，请核对后重新办理离职');
      }
    }
    const effectiveFrom = isResignation && leaveDate ? nextBusinessDate(leaveDate) : isManualEmployment
      ? this.requiredDate(employee.effectiveFrom, '任职生效日期不能为空')
      : request.userId ? today : entryDate!;
    const effectiveTo = isManualEmployment
      ? this.nullableDate(employee.effectiveTo)
      : employeeStatus === UserStatus.resigned ? today : null;
    const awaitingArrival = request.requiresArrivalConfirmation && !request.arrivalConfirmedAt;
    const canCloseEmployment = isResignation && (!effectiveTo || effectiveTo >= today);
    if (request.userId && canCloseEmployment && lastWorkingDate) {
      const overlapping = await tx.employmentRecord.findFirst({ where: {
        userId: request.userId, ...approvedEmploymentSourceWhere,
        effectiveFrom: { gte: nextBusinessDate(lastWorkingDate), ...(effectiveTo ? { lte: effectiveTo } : {}) },
      }, select: { id: true } });
      if (overlapping) throw new ConflictException('离职日期与已审核任职冲突，请先核对员工任职记录');
    }
    const shouldUpdateUserProjection = !awaitingArrival && (!isManualEmployment
      || (effectiveFrom <= today && (!effectiveTo || effectiveTo >= today)));
    let reopenedNewHire = false;
    if (request.userId && request.intakeType === OnboardingIntakeType.new_hire && awaitingArrival) {
      const user = await tx.user.findUnique({ where: { id: request.userId, deletedAt: null, archivedAt: null,
        accountType: AccountType.employee }, select: { status: true, employeeNo: true } });
      const employment = await tx.employmentRecord.findUnique({ where: { sourceRequestId: request.id } });
      if (user?.status !== UserStatus.pending_entry || (employment && employment.userId !== request.userId)) {
        throw new ConflictException('待到岗档案或任职已变化，请核对后重审');
      }
      // Date-only correction reuses the already reviewed identity and employment.
      if (employment) {
        await tx.employmentRecord.update({ where: { id: employment.id }, data: { effectiveFrom, effectiveTo, entryDate,
          ...(employee.plannedRegularDate !== undefined ? { plannedRegularDate } : {}),
        } });
        return request.userId;
      }
      const reopened = Array.isArray(request.revisionHistory) && request.revisionHistory
        .some(item => this.record(item).action === 'reopen_cancelled_employee_arrival');
      if ((!reopened && !replacementFirstHire) || user.employeeNo !== null
        || await tx.employmentRecord.findFirst({ where: { userId: request.userId }, select: { id: true } })) {
        throw new ConflictException('待到岗任职不存在或历史已变化，请核对恢复申请');
      }
      reopenedNewHire = reopened;
    }
    await validateContractSubject(tx, employee, baseEmployee, 'companyText');
    if (request.userId && !reopenedNewHire && !replacementFirstHire) {
      await this.assertProfileBaseStillCurrent(tx, request.userId, request.baseValue, request.proposedValue, directArchiveEdit);
      if (shouldUpdateUserProjection && employeeStatus !== UserStatus.resigned && request.intakeType !== OnboardingIntakeType.new_hire) {
        const current = await tx.user.findUnique({ where: { id: request.userId }, select: { status: true } });
        if (current?.status === UserStatus.pending_entry && !(directArchiveEdit && employeeStatus === UserStatus.pending_entry)) {
          throw new ConflictException('待到岗员工请先完成人事入职申请，不能通过普通任职变更启用');
        }
        if (current?.status === UserStatus.resigned) {
          throw new BadRequestException('已离职员工请办理再入职，不能通过普通档案修改恢复历史工号');
        }
      }
    }

    const projection = {
      employeeNo,
      name,
      phone,
      deptId,
      positionId,
      position,
      entryDate,
      plannedRegularDate,
      actualRegularDate,
      employmentType,
      status: employeeStatus,
      accountType: AccountType.employee,
      leaveDate,
    };
    const initialPasswordHash = request.userId ? null : await bcrypt.hash('0000', 10);
    const userId = request.userId
      ? request.userId
      : (await tx.user.create({
        data: {
          ...projection,
          entryDate: awaitingArrival && request.intakeType === OnboardingIntakeType.new_hire ? null : entryDate,
          status: awaitingArrival ? UserStatus.pending_entry
            : shouldUpdateUserProjection ? employeeStatus : effectiveTo && effectiveTo < today ? UserStatus.resigned : UserStatus.pending_entry,
          directManagerId: null,
          passwordHash: initialPasswordHash,
          mustChangePassword: true,
        },
        select: { id: true },
      })).id;
    if (request.userId && shouldUpdateUserProjection) {
      await tx.user.update({ where: { id: request.userId }, data: projection });
    }

    const incomingProfile = this.profileUpdate(this.record(proposed.profile));
    const profile = replacementFirstHire ? Object.fromEntries(Object.entries(incomingProfile)
      .filter(([, value]) => value != null && value !== '')) : incomingProfile;
    if (!reopenedNewHire && Object.keys(profile).length > 0) {
      await tx.employeeProfile.upsert({
        where: { userId },
        create: { userId, ...profile } as Prisma.EmployeeProfileUncheckedCreateInput,
        update: profile as Prisma.EmployeeProfileUncheckedUpdateInput,
      });
    }

    const shouldWriteEmployment = !request.userId
      || isManualEmployment
      || this.hasEmploymentChange(baseEmployee, employee);
    if (request.userId && request.sourceType === 'manual_archive_change' && shouldWriteEmployment) {
      const scheduledResignation = await tx.employmentRecord.findFirst({ where: {
        userId, changeType: 'resignation', employeeStatus: UserStatus.resigned, effectiveFrom: { gt: today },
        sourceRequest: { profileReviewStatus: 'approved', appliedAt: null, cancelledAt: null, archivedAt: null },
      }, select: { id: true } });
      if (scheduledResignation) throw new ConflictException('已有审核通过的待生效离职，请先撤回原离职申请再修改任职资料');
    }
    const pendingArchiveEdit = directArchiveEdit && employeeStatus === UserStatus.pending_entry;
    if (pendingArchiveEdit && this.nullableDate(baseEmployee.entryDate)?.getTime() !== entryDate?.getTime()) {
      throw new ConflictException('待到岗员工的入职日期请在原入职申请中修订');
    }
    const pendingEmployment = pendingArchiveEdit && shouldWriteEmployment ? await tx.employmentRecord.findFirst({ where: {
      userId, sourceRequest: { intakeType: { not: null }, requiresArrivalConfirmation: true,
        onboardingStatus: OnboardingStatus.pending_entry, profileReviewStatus: 'approved',
        archivedAt: null, cancelledAt: null, arrivalConfirmedAt: null },
    }, orderBy: { effectiveFrom: 'desc' } }) : null;
    if (pendingArchiveEdit && shouldWriteEmployment && !pendingEmployment) {
      throw new ConflictException('待到岗任职已变化，请重新打开原入职申请核对');
    }
    const priorCompany = request.userId && shouldWriteEmployment && (employee.companyText === undefined || employee.contractSubjectId === undefined)
      ? await tx.employmentRecord.findFirst({
        where: { userId }, orderBy: { effectiveFrom: 'desc' }, select: { company: true, companyText: true, contractSubjectId: true },
      }) : null;
    const employmentData = {
      userId,
      employeeNo,
      company: employee.contractSubjectId === undefined && priorCompany?.contractSubjectId ? priorCompany.company : company,
      companyText: this.nullableString(employee.companyText === undefined || (employee.contractSubjectId === undefined && priorCompany?.contractSubjectId) ? priorCompany?.companyText : employee.companyText),
      contractSubjectId: this.nullableString(employee.contractSubjectId === undefined ? priorCompany?.contractSubjectId : employee.contractSubjectId),
      deptId,
      positionId,
      position,
      jobGrade: this.nullableString(employee.jobGrade),
      jobGradeId: this.nullableString(employee.jobGradeId),
      jobFamily,
      jobFamilyId: this.nullableString(employee.jobFamilyId),
      directManagerId: rosterManagerId,
      workLocation: this.nullableString(employee.workLocation),
      workLocationId: this.nullableString(employee.workLocationId),
      employmentType,
      employeeStatus,
      entryDate,
      plannedRegularDate,
      actualRegularDate,
      leaveDate,
      ...(isResignation ? { lastWorkingDate } : {}),
      probationMonths: typeof employee.probationMonths === 'number' ? employee.probationMonths : null,
      changeType: request.intakeType === OnboardingIntakeType.new_hire ? 'hire' : request.userId ? 'data_correction' : 'hire',
      reason: isManualEmployment ? this.nullableString(employee.reason) : directArchiveEdit ? '员工档案提交生效' : '员工档案审核通过',
      sourceType: 'employee_data_review',
      sourceBatchId: request.sourceBatchId,
      sourceRequestId: request.id,
      createdById: operator.id,
    };
    const changeType = this.nullableString(employee.changeType);
    const closesCurrentEmployment = !isManualEmployment || canCloseEmployment;
    const employmentReferenceDate = isResignation && leaveDate ? leaveDate : isManualEmployment ? effectiveFrom : today;
    const currentEmployment = request.userId && shouldWriteEmployment && closesCurrentEmployment && !pendingArchiveEdit
      ? await tx.employmentRecord.findFirst({
        where: {
          userId,
          effectiveFrom: { lte: employmentReferenceDate },
          OR: [{ effectiveTo: null }, { effectiveTo: { gte: employmentReferenceDate } }],
          ...(isResignation ? { AND: [approvedEmploymentSourceWhere] } : {}),
          employeeStatus: { in: [UserStatus.active, UserStatus.probation] },
        },
        orderBy: { effectiveFrom: 'desc' },
        select: { id: true, effectiveFrom: true, effectiveTo: true, leaveDate: true },
      })
      : null;
    if (canCloseEmployment && currentEmployment?.leaveDate && leaveDate && currentEmployment.leaveDate < leaveDate) {
      throw new ConflictException('原任职离职日期早于本次约定离职日期，请先核对原档案以免提前截断计薪');
    }
    if (canCloseEmployment && effectiveFrom > today && !currentEmployment) {
      throw new ConflictException('约定离职日期超出当前有效任职，请先核对任职结束日期');
    }
    let updatedSameDayEmployment = false;
    if (pendingEmployment) {
      const { employeeStatus: _status, employeeNo: _number, sourceRequestId: _source, sourceType: _type,
        sourceBatchId: _batch, createdById: _creator, changeType: _change, entryDate: _entry,
        leaveDate: _leave, reason: _reason, ...correction } = employmentData;
      await tx.employmentRecord.update({ where: { id: pendingEmployment.id }, data: correction });
      updatedSameDayEmployment = true;
    }
    if (currentEmployment?.effectiveFrom.getTime() === effectiveFrom.getTime()) {
      await tx.employmentRecord.update({
        where: { id: currentEmployment.id },
        data: {
          ...employmentData,
          effectiveFrom,
          effectiveTo,
          changeType: this.nullableString(employee.changeType) ?? employmentData.changeType,
        },
      });
      updatedSameDayEmployment = true;
    } else if (currentEmployment) {
      const previousEnd = isResignation && leaveDate ? leaveDate : new Date(employmentReferenceDate.getTime() - 86_400_000);
      if (effectiveFrom > today) {
        await tx.auditLog.create({ data: { userId: operator.id,
          action: 'schedule_employment_interval', entityType: 'employee_data_change_request', entityId: request.id,
          oldValue: { employmentId: currentEmployment.id, effectiveTo: currentEmployment.effectiveTo?.toISOString() ?? null },
          newValue: { effectiveTo: previousEnd.toISOString() },
        } });
      }
      await tx.employmentRecord.update({
        where: { id: currentEmployment.id },
        data: { effectiveTo: previousEnd },
      });
    }
    if (shouldWriteEmployment && !updatedSameDayEmployment) {
      await tx.employmentRecord.create({
        data: {
          ...employmentData,
          effectiveFrom,
          effectiveTo,
          changeType: changeType ?? employmentData.changeType,
        },
      });
    }

    if (employeeStatus === UserStatus.resigned && shouldUpdateUserProjection) {
      if (isResignation && currentEmployment) {
        await terminateEmploymentPerformance(tx, userId, currentEmployment.id, new Date(), operator.id);
      }
      await tx.externalIdentityBinding.updateMany({
        where: {
          userId,
          status: ExternalIdentityStatus.enabled,
          endedAt: null,
        },
        data: {
          status: ExternalIdentityStatus.disabled,
          disabledAt: new Date(),
          disabledById: operator.id,
          disabledReason: RESIGNATION_BINDING_DISABLED_REASON,
        },
      });
    }

    if (!reopenedNewHire && ['employee_roster_import', 'manual_archive_change', 'manual_employee_create'].includes(request.sourceType)) {
      const contracts = Array.isArray(proposed.contracts)
        ? proposed.contracts.map((item) => this.record(item))
        : [];
      // The first-hire drawer contains only the new contract rows. Keep previously approved rows.
      if (replacementFirstHire && !contracts.length) return userId;
      let proposedContracts = contracts;
      if (replacementFirstHire) {
        const previous = await tx.employeeContract.findMany({ where: { userId, isActive: true } });
        const nextSequence = previous.reduce((max, contract) => Math.max(max, contract.sequence + 1), 0);
        proposedContracts = [...previous, ...contracts.map((contract, index) => ({ ...contract, sequence: nextSequence + index }))];
      }
      await this.reconcileRosterContracts(
        tx,
        userId,
        employee,
        proposedContracts,
        request.sourceBatchId,
        operator,
        request.sourceType,
      );
    }
    return userId;
  }

  private async applyPerformanceRelation(
    tx: Prisma.TransactionClient,
    request: {
      userId: string | null;
      baseValue: Prisma.JsonValue;
      proposedValue: Prisma.JsonValue;
      intakeType?: OnboardingIntakeType | null;
      onboardingStatus?: OnboardingStatus | null;
    },
  ): Promise<void> {
    if (!request.userId) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '请先通过基础档案审核' });
    }
    const proposed = this.record(request.proposedValue);
    const performance = this.record(proposed.performance);
    const historicalEnd = this.nullableDate(this.record(proposed.employee).effectiveTo);
    if (request.intakeType && historicalEnd && historicalEnd < shanghaiBusinessDate()) {
      throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '历史任职不改变当前绩效关系，请在当前档案中另行提交' });
    }
    const basePerformance = this.record(this.record(request.baseValue).performance);
    let managerId = typeof performance.managerId === 'string' ? performance.managerId : null;
    const managerName = this.nullableString(performance.managerName);
    if (!managerId && managerName) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '请维护者明确选择绩效直属上级并重新提交',
        data: { fieldErrors: { 'performance.managerId': '请选择绩效直属上级，不能仅凭姓名自动匹配' } } });
    }
    const subject = await tx.user.findUnique({
      where: { id: request.userId },
      select: {
        directManagerId: true,
        dept: { select: { parentId: true, leaderId: true } },
      },
    });
    const baseManagerId = this.nullableString(basePerformance.managerId);
    if ((subject?.directManagerId ?? null) !== baseManagerId
      && !(request.intakeType && subject?.directManagerId == null)) {
      throw new BadRequestException({
        code: ERROR_CODE.CONFLICT,
        message: '正式绩效直属上级已发生变化，请重新提交审核',
      });
    }
    if (!managerId) {
      if (!canOmitPerformanceManager(request.userId, subject?.dept)) {
        throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '绩效直属上级待设置' });
      }
      await tx.user.update({
        where: { id: request.userId },
        data: { directManagerId: null },
      });
      return;
    }
    if (managerId === request.userId) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '绩效直属上级不能是员工本人' });
    }
    const manager = await tx.user.findUnique({
      where: {
        id: managerId,
        deletedAt: null,
        accountType: AccountType.employee,
        status: { in: CURRENT_WORKER_STATUSES },
      },
      select: { id: true, deletedAt: true, directManagerId: true },
    });
    if (!manager || manager.deletedAt) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '绩效直属上级不存在或已停用' });
    }

    let ancestorId: string | null = managerId;
    const visited = new Set<string>();
    while (ancestorId) {
      if (ancestorId === request.userId) {
        throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '绩效直属上级关系不能形成循环' });
      }
      if (visited.has(ancestorId)) break;
      visited.add(ancestorId);
      const ancestor: { directManagerId: string | null } | null = await tx.user.findUnique({
        where: { id: ancestorId },
        select: { directManagerId: true },
      });
      ancestorId = ancestor?.directManagerId ?? null;
    }

    if (request.intakeType && request.onboardingStatus === OnboardingStatus.pending_entry) return;
    await tx.user.update({
      where: { id: request.userId },
      data: { directManagerId: managerId },
    });
  }

  private record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
  }

  private profileUpdate(value: Record<string, unknown>): Record<string, unknown> {
    const allowedFields = new Set([
      'phone', 'gender', 'birthDate', 'ethnicity', 'education', 'educationId', 'professionalTitle', 'school',
      'graduationDate', 'major', 'maritalStatus', 'maritalStatusId', 'childrenStatus', 'childrenCount', 'politicalStatus', 'politicalStatusId',
      'nativePlace', 'householdType', 'householdTypeId', 'idAddress', 'idNumberEncrypted', 'idNumberFingerprint',
      'currentAddress', 'emergencyContactName', 'emergencyContactRelation', 'emergencyContactRelationId', 'emergencyContactPhone',
      'socialSecurityStatus', 'socialSecurityStartDate', 'housingFundStatus', 'housingFundStartDate',
      'bankName', 'bankBranch', 'bankAccountEncrypted', 'bankAccountFingerprint',
    ]);
    const dateFields = new Set([
      'birthDate',
      'graduationDate',
      'socialSecurityStartDate',
      'housingFundStartDate',
    ]);
    const byteFields = new Set(['idNumberEncrypted', 'bankAccountEncrypted']);
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || !allowedFields.has(key)) continue;
      if (dateFields.has(key)) result[key] = this.nullableDate(item);
      else if (byteFields.has(key)) result[key] = this.bufferValue(item);
      else result[key] = item;
    }
    return result;
  }

  private hasEmploymentChange(
    base: Record<string, unknown>,
    proposed: Record<string, unknown>,
  ): boolean {
    const keys = [
      'company', 'companyText', 'contractSubjectId', 'deptId', 'positionId', 'position', 'jobGrade', 'jobGradeId', 'jobFamily', 'jobFamilyId', 'managerId', 'managerName',
      'workLocation', 'workLocationId', 'employmentType', 'employeeStatus', 'entryDate', 'plannedRegularDate',
      'actualRegularDate', 'leaveDate', 'probationMonths',
    ];
    return keys.some((key) => this.comparableValue(base[key]) !== this.comparableValue(proposed[key]));
  }

  private comparableValue(value: unknown): string {
    if (value === undefined || value === null || value === '') return 'null';
    if (value instanceof Date) return value.toISOString();
    return String(value);
  }

  private stringArrayValue(value: unknown): string[] {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      : [];
  }

  private async assertProfileBaseStillCurrent(
    tx: Prisma.TransactionClient,
    userId: string,
    baseValue: Prisma.JsonValue,
    proposedValue: Prisma.JsonValue,
    directArchiveEdit = false,
  ): Promise<void> {
    const base = this.record(baseValue);
    const baseEmployee = this.record(base.employee);
    const baseProfile = this.record(base.profile);
    const baseProfileExists = typeof base.profileExists === 'boolean' ? base.profileExists : null;
    const baseContracts = Array.isArray(base.contracts)
      ? base.contracts.map((item) => this.record(item))
      : null;
    if (
      Object.keys(baseEmployee).length === 0
      && Object.keys(baseProfile).length === 0
      && baseProfileExists === null
      && baseContracts === null
    ) return;
    const current = await tx.user.findUnique({
      where: { id: userId },
      select: {
        employeeNo: true,
        name: true,
        phone: true,
        deptId: true,
        positionId: true,
        position: true,
        entryDate: true,
        plannedRegularDate: true,
        actualRegularDate: true,
        leaveDate: true,
        employmentType: true,
        status: true,
        employeeProfile: true,
        employeeContracts: {
          where: { isActive: true },
          select: {
            id: true,
            contractType: true,
            sequence: true,
            name: true,
            signingCompany: true,
            contractSubjectId: true,
            signedAt: true,
            effectiveFrom: true,
            expiresAt: true,
            termType: true,
            originalCompany: true,
            newCompany: true,
            confidentialityAgreement: true,
            nonCompeteAgreement: true,
            portraitAgreement: true,
            images: true,
            attachments: true,
          },
        },
        employmentHistory: {
          ...(directArchiveEdit ? { where: { OR: [approvedEmploymentSourceWhere, { sourceRequest: { intakeType: { not: null },
            requiresArrivalConfirmation: true, onboardingStatus: OnboardingStatus.pending_entry, profileReviewStatus: 'approved',
            archivedAt: null, cancelledAt: null, arrivalConfirmedAt: null } }] } } : {}),
          orderBy: { effectiveFrom: 'desc' },
          take: directArchiveEdit ? 2 : 1,
          include: { directManager: { select: { name: true } } },
        },
      },
    });
    if (!current) {
      throw new BadRequestException({ code: ERROR_CODE.NOT_FOUND, message: '员工不存在或已停用' });
    }
    const newestEmployment = current.employmentHistory[0];
    const today = shanghaiBusinessDate();
    const employment = directArchiveEdit && newestEmployment?.changeType === 'resignation' && newestEmployment.effectiveFrom > today
      ? selectEmploymentAt(current.employmentHistory, today).current : newestEmployment;
    const currentEmployee: Record<string, unknown> = {
      employeeNo: current.employeeNo,
      name: current.name,
      phone: current.phone,
      company: employment?.company ?? null,
      companyText: employment?.companyText ?? null,
      contractSubjectId: employment?.contractSubjectId ?? null,
      deptId: directArchiveEdit ? current.deptId ?? employment?.deptId ?? null : current.deptId,
      positionId: current.positionId ?? employment?.positionId ?? null,
      position: directArchiveEdit ? current.position ?? employment?.position ?? null : current.position,
      jobGrade: employment?.jobGrade ?? null,
      jobGradeId: employment?.jobGradeId ?? null,
      jobFamily: employment?.jobFamily ?? null,
      jobFamilyId: employment?.jobFamilyId ?? null,
      managerId: employment?.directManagerId ?? null,
      managerName: employment?.directManager?.name ?? null,
      workLocation: employment?.workLocation ?? null,
      workLocationId: employment?.workLocationId ?? null,
      entryDate: directArchiveEdit ? current.entryDate ?? employment?.entryDate ?? null : current.entryDate,
      plannedRegularDate: directArchiveEdit ? current.plannedRegularDate ?? employment?.plannedRegularDate ?? null : current.plannedRegularDate,
      actualRegularDate: directArchiveEdit ? current.actualRegularDate ?? employment?.actualRegularDate ?? null : current.actualRegularDate,
      leaveDate: directArchiveEdit ? current.leaveDate ?? employment?.leaveDate ?? null : current.leaveDate,
      lastWorkingDate: employment?.lastWorkingDate ?? null,
      probationMonths: employment?.probationMonths ?? null,
      employmentType: directArchiveEdit ? current.employmentType ?? employment?.employmentType ?? EmploymentType.full_time : current.employmentType,
      employeeStatus: directArchiveEdit ? current.status ?? employment?.employeeStatus ?? UserStatus.active : current.status,
    };
    const employeeKeys = Object.keys(baseEmployee)
      .filter((key) => ![
        'organizationPath', 'organizationLeaderPaths', 'organizationNodes', 'organizationEnsurePaths',
      ].includes(key));
    const staleEmployeeField = employeeKeys.some((key) => (
      this.comparableValue(currentEmployee[key]) !== this.comparableValue(baseEmployee[key])
    ));
    const currentProfile = this.record(current.employeeProfile);
    const profileKeys = Object.keys(baseProfile)
      .filter((key) => !['id', 'userId', 'createdAt', 'updatedAt', 'idNumberEncrypted', 'bankAccountEncrypted'].includes(key));
    const staleProfileField = profileKeys.some((key) => (
      this.comparableValue(currentProfile[key]) !== this.comparableValue(baseProfile[key])
    ));
    const staleProfileExistence = baseProfileExists !== null
      && Boolean(current.employeeProfile) !== baseProfileExists;
    const staleContracts = baseContracts !== null
      && !this.sameContractSet(current.employeeContracts, baseContracts);
    if (staleEmployeeField || staleProfileField || staleProfileExistence || staleContracts) {
      throw new BadRequestException({
        code: ERROR_CODE.CONFLICT,
        message: '正式基础档案已发生变化，请重新提交审核',
      });
    }
  }

  private async reconcileRosterContracts(
    tx: Prisma.TransactionClient,
    userId: string,
    employee: Record<string, unknown>,
    contracts: Record<string, unknown>[],
    sourceBatchId: string | null,
    operator: AuthUser,
    sourceType = 'employee_roster_import',
  ): Promise<void> {
    const currentActive = await tx.employeeContract.findMany({
      where: { userId, isActive: true },
    });
    // 同一不可变 ID 仍以后一次提案为准，先确定最终业务键再执行写入。
    const lastIdIndex = new Map(contracts.map((contract, index) => [this.nullableString(contract.id), index]));
    const retainedIds = new Set<string>();
    const businessKeys = new Set<string>();
    const plans = contracts.flatMap((contract, index) => {
      const contractId = this.nullableString(contract.id);
      if (contractId && lastIdIndex.get(contractId) !== index) return [];
      const contractType = this.nullableString(contract.kind ?? contract.contractType) ?? 'contract';
      const sequence = typeof contract.sequence === 'number' ? contract.sequence : index;
      const activeContract = contractId
        ? currentActive.find((item) => item.id === contractId)
        : sourceType === 'employee_roster_import' ? currentActive.find((item) => (
          !retainedIds.has(item.id) && item.contractType === contractType && item.sequence === sequence
        )) : undefined;
      if (contractId && !activeContract) {
        throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '合同记录已发生变化，请重新加载后提交' });
      }
      const businessKey = this.contractKey(contractType, sequence);
      if (businessKeys.has(businessKey)) {
        throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '合同类型和顺序重复，请核对合同记录后重新提交' });
      }
      businessKeys.add(businessKey);
      if (activeContract) retainedIds.add(activeContract.id);
      return [{ contract, contractType, sequence, activeContract, index }];
    });
    if (['manual_archive_change', 'manual_employee_create'].includes(sourceType)) {
      assertValidContractChanges(contracts, currentActive);
    }
    const releasedIds = new Set<string>();
    const endedAt = new Date();
    for (const current of currentActive) {
      const plan = plans.find((item) => item.activeContract?.id === current.id);
      if (!plan) {
        await tx.employeeContract.update({ where: { id: current.id }, data: { isActive: false, endedAt } });
      } else if (plan.contractType !== current.contractType || plan.sequence !== current.sequence) {
        // 部分唯一索引立即校验；在同一事务中释放待换位的键，再恢复原合同 ID。
        await tx.employeeContract.update({ where: { id: current.id }, data: { isActive: false } });
        releasedIds.add(current.id);
      }
    }
    for (const { contract, contractType, sequence, activeContract, index } of plans) {
      const contractData = {
        contractType,
        sequence,
        name: this.nullableString(contract.name),
        signingCompany: this.nullableString(contract.signingCompany),
        ...(contract.contractSubjectId !== undefined ? { contractSubjectId: this.nullableString(contract.contractSubjectId) } : {}),
        signedAt: this.nullableDate(contract.signedAt),
        effectiveFrom: this.nullableDate(activeContract && contract.effectiveFrom !== undefined
          ? contract.effectiveFrom : contract.effectiveFrom ?? contract.signedAt),
        expiresAt: this.nullableDate(contract.expiresAt),
        termType: this.nullableString(contract.termText ?? contract.termType),
        originalCompany: this.nullableString(contract.originalCompany),
        newCompany: this.nullableString(contract.newCompany),
        confidentialityAgreement: this.nullableString(contract.confidentialityAgreement),
        nonCompeteAgreement: this.nullableString(contract.nonCompeteAgreement),
        portraitAgreement: this.nullableString(contract.portraitAgreement),
        ...(['manual_archive_change', 'manual_employee_create'].includes(sourceType) ? {
          images: this.materials(contract.images),
          attachments: this.materials(contract.attachments),
        } : {}),
      };
      await validateContractSubject(tx, contract, activeContract ?? {}, 'signingCompany', `contracts.${index}.contractSubjectId`);
      if (activeContract?.contractSubjectId && (contract.contractSubjectId === undefined || contract.contractSubjectId === activeContract.contractSubjectId)) {
        contractData.signingCompany = activeContract.signingCompany;
      }
      if (activeContract) {
        const current = this.contractComparable(activeContract);
        const proposed = this.contractComparable({ ...activeContract, ...contractData });
        const changes = Object.fromEntries(Object.entries(contractData).filter(([key]) => (
          JSON.stringify(current[key as keyof typeof current]) !== JSON.stringify(proposed[key as keyof typeof proposed])
        )));
        if (releasedIds.has(activeContract.id)) changes.isActive = true;
        if (Object.keys(changes).length > 0) {
          await tx.employeeContract.update({ where: { id: activeContract.id }, data: changes });
          Object.assign(activeContract, changes);
        }
      } else {
        await tx.employeeContract.create({
          data: { userId, ...contractData, sourceBatchId, createdById: operator.id, isActive: true, endedAt: null },
        });
      }
    }
  }

  private contractComparable(contract: Record<string, unknown>, compareSubject = true) {
    return {
      contractType: this.nullableString(contract.contractType ?? contract.kind) ?? 'contract',
      sequence: typeof contract.sequence === 'number' ? contract.sequence : 0,
      name: this.nullableString(contract.name),
      signingCompany: this.nullableString(contract.signingCompany),
      ...(compareSubject ? { contractSubjectId: this.nullableString(contract.contractSubjectId) } : {}),
      signedAt: this.comparableValue(contract.signedAt),
      effectiveFrom: this.comparableValue(contract.effectiveFrom),
      expiresAt: this.comparableValue(contract.expiresAt),
      termType: this.nullableString(contract.termType ?? contract.termText),
      originalCompany: this.nullableString(contract.originalCompany),
      newCompany: this.nullableString(contract.newCompany),
      confidentialityAgreement: this.nullableString(contract.confidentialityAgreement),
      nonCompeteAgreement: this.nullableString(contract.nonCompeteAgreement),
      portraitAgreement: this.nullableString(contract.portraitAgreement),
      images: this.materials(contract.images),
      attachments: this.materials(contract.attachments),
    };
  }

  private sameContractSet(
    left: Record<string, unknown>[],
    right: Record<string, unknown>[],
  ): boolean {
    const compareById = right.length > 0 && right.every((contract) => Boolean(this.nullableString(contract.id)));
    const compareSubject = right.some((contract) => contract.contractSubjectId !== undefined);
    const normalize = (contract: Record<string, unknown>) => ({
      id: compareById ? this.nullableString(contract.id) : null,
      ...this.contractComparable(contract, compareSubject),
    });
    const sort = (items: Record<string, unknown>[]) => items
      .map(normalize)
      .sort((a, b) => (
        (a.id ?? this.contractKey(a.contractType, a.sequence))
          .localeCompare(b.id ?? this.contractKey(b.contractType, b.sequence))
      ));
    return JSON.stringify(sort(left)) === JSON.stringify(sort(right));
  }

  private contractKey(contractType: string, sequence: number): string {
    return `${contractType}:${sequence}`;
  }

  private materials(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(Array.isArray(value) ? value : [])) as Prisma.InputJsonValue;
  }

  private async completeImportBatchIfReady(
    tx: Prisma.TransactionClient,
    batchId: string,
  ): Promise<void> {
    const remaining = await tx.employeeDataChangeRequest.count({
      where: {
        sourceBatchId: batchId,
        recordStatus: 'submitted',
        archivedAt: null,
        OR: [
          { profileReviewStatus: { in: ['pending', 'applying'] } },
          { performanceReviewStatus: { in: ['pending', 'applying'] } },
        ],
      },
    });
    if (remaining === 0) {
      await tx.employeeImportBatch.update({
        where: { id: batchId },
        data: { status: 'completed' },
      });
    }
  }

  private bufferValue(value: unknown): Buffer | null {
    if (value == null) return null;
    if (typeof value === 'string') return Buffer.from(value, 'base64');
    const record = this.record(value);
    return record.type === 'Buffer' && Array.isArray(record.data)
      ? Buffer.from(record.data.filter((item): item is number => typeof item === 'number'))
      : null;
  }

  private requiredString(value: unknown, message: string): string {
    if (typeof value === 'string' && value.trim()) return value.trim();
    throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message });
  }

  private nullableString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private requiredDate(value: unknown, message: string): Date {
    const date = this.nullableDate(value);
    if (date) return date;
    throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message });
  }

  private nullableDate(value: unknown): Date | null {
    if (value == null || value === '') return null;
    const date = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  private enumValue<T extends string>(value: unknown, options: T[], fallback: T): T {
    return typeof value === 'string' && options.includes(value as T) ? value as T : fallback;
  }

  private stringArray(value: Prisma.JsonValue): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  }

  private errorMessage(error: unknown): string {
    if (error instanceof BadRequestException || error instanceof ConflictException
      || error instanceof ForbiddenException || error instanceof NotFoundException) {
      const response = error.getResponse();
      if (response && typeof response === 'object' && 'message' in response) {
        const message = (response as { message?: unknown }).message;
        if (typeof message === 'string') return message;
      }
    }
    return '审核失败，请稍后重试或联系管理员';
  }
}
