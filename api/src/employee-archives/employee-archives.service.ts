import { applyPlannedRegularDate } from './planned-regular-date';
import { assertCurrentModuleCapability } from '@/auth/current-module-capability';
import { cancelledOnboardingIds, firstHireArrivalCount, firstHireArrivalUnconfirmed } from './cancelled-onboarding-directory';
import { cancelledFirstHireIdentity } from './cancelled-first-hire-identity';
import { normalizeEmployeePosition, requireEmployeePosition } from './employee-position-reference';
import { assertSubmittedEmployeeCompany, normalizeContractSubject, validateContractSubject } from '@/contract-subjects/contract-subject-reference';
import { validatePersonnelReferences } from '@/personnel-reference-data/personnel-reference-validation';
import { companyTenure } from '@/common/personnel/company-tenure';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createHash, createHmac, randomBytes } from 'crypto';
import {
  AccountType,
  CompanyCode,
  EmploymentRecord,
  EmploymentType,
  ExternalIdentityProvider,
  ExternalIdentityStatus,
  Prisma,
  UserStatus,
} from '@prisma/client';
import { ERROR_CODE } from '@/common/constants/error-codes';
import { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import type {
  CreateEmployeeDto,
  ReviseEmployeeResignationDatesDto,
  SaveEmployeeCreateDraftDto,
  SubmitEmployeeArchiveDraftDto,
} from './dto/employee-archive.dto';
import { approvedEmploymentSourceWhere, employmentWarnings, nextBusinessDate, selectEmploymentAt, shanghaiBusinessDate } from './employment-timeline';
import { assertManualEmploymentBoundary, resignationDay } from './manual-employment-boundary';
import { normalizeArchiveSubmission } from './employee-archive-validation';
import { EmployeeIdentityMatchService } from './employee-identity-match.service';
import { EmployeeNumberService } from './employee-number.service';
import { EmployeeOnboardingService } from './employee-onboarding.service';
import { EmployeeDataReviewsService } from './employee-data-reviews.service';
import { lockTalentSource, resolveTalentSource, resolveTalentApplicationSource, syncTalentApplicationOnboarding, talentSourceSelect } from './employee-talent-source';
import { employeeArchiveView, employeeDataChangeView, activeApplicationWhere, canReadEmployeeApplication } from './employee-data-change-view';
import { archiveIssueStates } from './employee-archive-issues';
import { assertValidContractChanges } from './employee-contract-validation';
import {
  DIRECT_APPLY_PROFILE_FIELDS,
  DIRECT_APPLY_PROFILE_FIELD_LABELS,
  type DirectApplyProfileField,
} from './direct-apply-profile-fields';
import { hasHrCapability } from '@/auth/hr-capabilities';
import { canManageEmployeeAccounts } from '@/auth/account-access';
import { CURRENT_WORKER_STATUSES } from '@/common/personnel/current-worker';

export interface UpsertEmployeeProfileInput {
  phone?: string | null;
  gender?: string | null;
}

export interface CreateEmploymentRecordInput {
  contractSubjectId?: string | null;
  effectiveFrom: Date;
  effectiveTo?: Date | null;
  company?: CompanyCode | null;
  deptId?: string | null;
  position?: string | null;
  positionId?: string | null;
  jobGrade?: string | null;
  jobGradeId?: string | null;
  jobFamily?: string | null;
  jobFamilyId?: string | null;
  directManagerId?: string | null;
  workLocation?: string | null;
  workLocationId?: string | null;
  employmentType: EmploymentType;
  employeeStatus: UserStatus;
  entryDate?: Date | null;
  plannedRegularDate?: Date | null;
  actualRegularDate?: Date | null;
  leaveDate?: Date | null;
  lastWorkingDate?: Date | null;
  probationMonths?: number | null;
  changeType: string;
  reason?: string | null;
  sourceType?: string | null;
  sourceBatchId?: string | null;
}

export interface BindDingtalkIdentityInput {
  externalUserId?: string | null;
  externalUnionId: string;
}

const CONTRACT_IMAGE_MAX_COUNT = 5;
const CONTRACT_ATTACHMENT_MAX_COUNT = 10;
const CONTRACT_IMAGE_MAX_SIZE = 2 * 1024 * 1024;
const CONTRACT_ATTACHMENT_MAX_SIZE = 10 * 1024 * 1024;
const CONTRACT_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const CONTRACT_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const CONTRACT_ATTACHMENT_MIME_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const CONTRACT_ATTACHMENT_EXTENSIONS = new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx']);

@Injectable()
export class EmployeeArchivesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config?: ConfigService,
    private readonly employeeNumbers?: EmployeeNumberService,
    private readonly identityMatcher?: EmployeeIdentityMatchService,
    private readonly onboarding?: EmployeeOnboardingService,
    private readonly reviews?: EmployeeDataReviewsService,
  ) {}

  async createEmployee(input: CreateEmployeeDto, operator: AuthUser) {
    const phone = (input.phone || input.profile?.phone)?.replace(/[\s-]/g, '').replace(/^\+86/, '');
    const idNumber = (input.idNumber || input.profile?.idNumber)?.trim().toUpperCase();
    if (phone && !/^1\d{10}$/.test(phone)) throw new BadRequestException('请填写完整的手机号，或清空后补充');
    if (idNumber && !/^(?:\d{15}|\d{17}[\dX])$/.test(idNumber)) throw new BadRequestException('请填写完整的身份证号，或清空后补充');
    const view = await this.withDraftTransaction(async (tx) => {
      const sourceDraft = input.draftId ? await tx.employeeDataChangeRequest.findFirst({
        where: { id: input.draftId, sourceType: 'manual_employee_create',
          OR: [{ recordStatus: 'draft' }, { profileReviewStatus: 'rejected' }], archivedAt: null },
        select: { id: true, proposedValue: true, requestVersion: true, userId: true, employeeNo: true,
          profileReviewStatus: true, recordStatus: true, revisionHistory: true, rejectedReason: true, baseValue: true, updatedAt: true,
          sourceSystem: true, validationWarnings: true, talentCandidateId: true, talentApplicationId: true, requiresArrivalConfirmation: true },
      }) : null;
      if (sourceDraft?.sourceSystem === 'archive_assistant_pilot') throw new BadRequestException('测试资料仅可保存待核草稿');
      await assertCurrentModuleCapability(tx, operator, 'employee_lifecycle_manage');
      if (input.draftId) this.assertDraftVersion(sourceDraft, input.expectedVersion);
      requireEmployeePosition(input.positionId);
      const name = input.name.trim();
      const department = await tx.department.findUnique({
        where: { id: input.deptId },
        select: { id: true, isActive: true },
      });
      if (!department?.isActive) {
        throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '所属部门不存在或已停用' });
      }
      const position = input.positionId
        ? await tx.position.findUnique({
          where: { id: input.positionId },
          select: { id: true, name: true, jobFamily: true, jobFamilyId: true, isActive: true },
        })
        : null;
      if (input.positionId && !position) {
        throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '岗位不存在' });
      }
      const warnings: string[] = [];
      if (position && !position.isActive) throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '岗位已停用，请重新选择', data: { fieldErrors: { 'employee.positionId': '岗位已停用，请重新选择' } } });
      if (input.effectiveTo && input.effectiveTo < input.effectiveFrom) {
        warnings.push('任职结束日期早于生效日期');
      }
      let proposedValue = this.employeeCreateProposedValue(input, position ? {
        id: position.id,
        name: position.name,
        jobFamily: position.jobFamily, jobFamilyId: position.jobFamilyId,
      } : null);
      let draftVersion: number | null = null;
      let savedDraft: Record<string, any> | null = null;
      if (input.draftId) {
        const draft = sourceDraft;
        if (!draft) {
          throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '草稿已提交或已归档，请刷新后重试' });
        }
        if (draft.userId || draft.profileReviewStatus === 'approved') throw new ConflictException('员工主档已经建立，请在原档案中继续维护');
        savedDraft = draft;
        proposedValue = this.preserveSensitiveProfile(proposedValue, draft.proposedValue);
        draftVersion = draft.requestVersion;
      }
      await this.normalizeSubjectPayload(tx, proposedValue, {}, this.record(savedDraft?.proposedValue));
      const talentCandidateId = await resolveTalentSource(tx, input.talentCandidateId, savedDraft as any, undefined, input.talentApplicationId);
      const talentApplicationId = await resolveTalentApplicationSource(tx, talentCandidateId, input.talentApplicationId, savedDraft as any);
      await this.validateSubjectPayload(tx, proposedValue, {});
      assertSubmittedEmployeeCompany(this.record(proposedValue.employee));
      const referenceBase = await normalizeEmployeePosition(tx, this.record(proposedValue.employee), {}, true);
      await validatePersonnelReferences(tx, proposedValue, { employee: referenceBase });
      proposedValue.referenceSnapshotVersion = 1;
      assertValidContractChanges(proposedValue.contracts as Record<string, unknown>[]);
      const firstHireIdentity = await cancelledFirstHireIdentity(tx, talentCandidateId, talentApplicationId, input.draftId,
        this.record(proposedValue.employee), this.record(proposedValue.profile));
      if (firstHireIdentity?.sameApplication && !savedDraft) await this.redirectToCancelledFirstHire(tx, firstHireIdentity, talentApplicationId!);
      const previousIdentity = this.record(this.record(savedDraft?.baseValue).firstHireIdentity);
      if (previousIdentity.userId && previousIdentity.userId !== firstHireIdentity?.userId) throw new ConflictException('原待入职身份已变化，请核对原档案');
      if (firstHireIdentity?.issue) throw new ConflictException(firstHireIdentity.issue);
      const requiresArrivalConfirmation = !(input.employeeStatus === UserStatus.resigned || (input.effectiveTo && input.effectiveTo < shanghaiBusinessDate()));
      applyPlannedRegularDate(proposedValue, input.plannedRegularDateMode, savedDraft ? this.record(savedDraft.proposedValue) : undefined, !requiresArrivalConfirmation);
      if (requiresArrivalConfirmation && input.entryDate.getTime() !== input.effectiveFrom.getTime()) {
        const message = '首次入职日期不一致，请核对并选择本次拟到岗日期';
        throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message, data: { fieldErrors: { 'employee.entryDate': message } } });
      }
      if (firstHireIdentity && (!requiresArrivalConfirmation || !(['active', 'probation'] as UserStatus[]).includes(input.employeeStatus))) {
        throw new ConflictException('此待入职身份须按本次录用办理首次入职并确认到岗');
      }
      await this.assertEmployeeCreateIdentity(
        tx,
        proposedValue,
        input.phoneDuplicateAcknowledged,
        input.draftId,
        firstHireIdentity?.userId,
      );
      const performanceManagerId = this.nullableString(
        this.record(proposedValue.performance).managerId,
      );
      const requestData = {
          userId: null,
          employeeNo: null,
          employeeName: name,
          sourceType: 'manual_employee_create',
          intakeType: 'new_hire',
          onboardingStatus: 'submitted',
          requiresArrivalConfirmation,
          talentCandidateId,
          talentApplicationId,
          baseValue: this.toJson({
            ...(firstHireIdentity ? { firstHireIdentity } : {}),
            employee: {},
            profile: {},
            profileExists: false,
            contracts: [],
            performance: { managerId: null },
          }),
          proposedValue: this.toJson(proposedValue),
          profileReviewStatus: 'pending',
          performanceReviewStatus: performanceManagerId ? 'pending' : 'not_required',
          validationErrors: this.toJson([]),
          validationWarnings: this.toJson(this.sourceDraftWarnings(savedDraft, warnings)),
          createdById: operator.id,
          recordStatus: 'submitted',
          archivedAt: null,
          rejectedReason: null,
          profileReviewedAt: null,
          profileReviewedById: null,
          performanceReviewedAt: null,
          performanceReviewedById: null,
      } satisfies Prisma.EmployeeDataChangeRequestUncheckedCreateInput;
      let request;
      if (input.draftId && draftVersion !== null) {
        request = await this.updateEmployeeCreateDraft(tx, input.draftId, draftVersion, savedDraft!.updatedAt, {
          ...requestData,
          requestVersion: { increment: 1 },
          revisionHistory: this.revisionSnapshot(savedDraft!),
        });
      } else {
        request = await tx.employeeDataChangeRequest.create({ data: requestData });
      }
      if (!this.employeeNumbers) {
        throw new BadRequestException({ code: ERROR_CODE.INTERNAL, message: '员工工号服务未就绪' });
      }
      await syncTalentApplicationOnboarding(tx, request, 'onboarding', operator.id);
      const employeeNo = savedDraft?.employeeNo ?? await this.employeeNumbers.reserveNext(tx, request.id);
      const proposed = requestData.proposedValue as unknown as Record<string, unknown>;
      const employee = proposed.employee as Record<string, unknown>;
      const updated = await tx.employeeDataChangeRequest.update({
        where: { id: request.id },
        data: {
          employeeNo,
          proposedValue: this.toJson({ ...proposed, employee: { ...employee, employeeNo } }),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: operator.id,
          action: 'submit_employee_create',
          entityType: 'employee_data_change_request',
          entityId: request.id,
          newValue: this.toJson({ employeeNo, name, effectiveFrom: input.effectiveFrom, warnings, requestVersion: request.requestVersion }),
        },
      });
      return employeeDataChangeView(updated);
    });
    return { ...view, reviewOutcome: 'pending' as const };
  }

  async saveEmployeeCreateDraft(input: SaveEmployeeCreateDraftDto, operator: AuthUser) {
    return this.withDraftTransaction(tx => this.saveEmployeeCreateDraftWithClient(tx, input, operator));
  }

  private async redirectToCancelledFirstHire(tx: Prisma.TransactionClient, history: { userId: string; sourceRequestId: string; issue: string }, applicationId: string): Promise<never> {
    // Viewing the original application must remain possible while another draft blocks reopening it.
    const original = await tx.employeeDataChangeRequest.findFirst({ where: {
      id: history.sourceRequestId, userId: history.userId, talentApplicationId: applicationId,
      sourceType: 'manual_employee_create', intakeType: 'new_hire', requiresArrivalConfirmation: true,
      recordStatus: 'cancelled', onboardingStatus: 'cancelled', cancelledAt: { not: null },
    }, select: { id: true } });
    if (!original) throw new ConflictException('原入职申请已变化，请从办理记录中核对');
    throw new ConflictException({ message: history.issue, data: { applicationId: original.id } });
  }

  private async withDraftTransaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const { code, meta } = this.record(error);
      if (['P2025', 'P2034'].includes(String(code)) || (code === 'P2010' && ['40001', '40P01'].includes(String(this.record(meta).code)))) {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '资料已变化，请保留当前输入并重新打开最新草稿核对' });
      }
      throw error;
    }
  }

  private assertDraftVersion(draft: { requestVersion: number } | null, expectedVersion?: number): void {
    if (!draft || !Number.isInteger(expectedVersion) || expectedVersion !== draft.requestVersion) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '草稿已变化或已提交，请保留当前输入并重新打开最新草稿核对' });
    }
  }

  /** Internal trusted reception only; source metadata is never accepted by public draft DTOs. */
  async saveEmployeeCreateDraftWithClient(tx: Prisma.TransactionClient, input: SaveEmployeeCreateDraftDto, operator: AuthUser,
    source?: { sourceSystem: string; sourceReference: string; validationWarnings: Prisma.InputJsonValue[] }) {
    let employeeNo: string | null = null;
    const employeeName = input.name?.trim() || '未命名员工草稿';
    let proposed = this.employeeCreateProposedValue(input, null);
    proposed.draftMeta = {
      layoutVersion: input.draftLayoutVersion ?? 1,
      currentStep: input.draftStep ?? 0,
      completedSteps: [...new Set(input.completedSteps ?? [])].sort((a, b) => a - b),
    };
      let draftVersion: number | null = null;
      let savedDraft: Record<string, any> | null = null;
      if (input.draftId) {
        const draft = await tx.employeeDataChangeRequest.findFirst({
          where: {
            id: input.draftId,
            sourceType: 'manual_employee_create',
            OR: [{ recordStatus: 'draft' }, { profileReviewStatus: 'rejected' }],
            archivedAt: null,
          },
          select: { id: true, proposedValue: true, requestVersion: true, userId: true, employeeNo: true,
            profileReviewStatus: true, recordStatus: true, revisionHistory: true, rejectedReason: true, updatedAt: true,
            sourceSystem: true, validationWarnings: true, baseValue: true, talentCandidateId: true, talentApplicationId: true, requiresArrivalConfirmation: true },
        });
        if (!draft) {
          throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '草稿已提交或已归档，请刷新后重试' });
        }
        if (draft.userId || draft.profileReviewStatus === 'approved') throw new ConflictException('员工主档已经建立，请在原档案中继续维护');
        if (draft.sourceSystem === 'archive_assistant_pilot') {
          const owner = await tx.employeeDataChangeRequest.findUnique({ where: { id: draft.id }, select: { createdById: true } });
          if (owner?.createdById !== operator.id) throw new ConflictException('请由原接收人维护测试草稿');
        }
        this.assertDraftVersion(draft, input.expectedVersion);
        savedDraft = draft;
        employeeNo = draft.employeeNo ?? null;
        proposed = this.preserveSensitiveProfile(proposed, draft.proposedValue);
        draftVersion = draft.requestVersion;
      }
      await assertCurrentModuleCapability(tx, operator, source || savedDraft?.sourceSystem === 'archive_assistant_pilot' ? 'employee_archive_edit' : 'employee_lifecycle_manage');
      applyPlannedRegularDate(proposed, input.plannedRegularDateMode, savedDraft ? this.record(savedDraft.proposedValue) : undefined, Boolean(source || savedDraft?.sourceSystem === 'archive_assistant_pilot' || input.employeeStatus === UserStatus.resigned || (input.effectiveTo && input.effectiveTo < shanghaiBusinessDate())));
      await this.normalizeSubjectPayload(tx, proposed, {}, this.record(savedDraft?.proposedValue));
      const talentCandidateId = await resolveTalentSource(tx, input.talentCandidateId, savedDraft as any, undefined, input.talentApplicationId);
      const talentApplicationId = await resolveTalentApplicationSource(tx, talentCandidateId, input.talentApplicationId, savedDraft as any);
      const firstHireIdentity = await cancelledFirstHireIdentity(tx, talentCandidateId, talentApplicationId, input.draftId,
        this.record(proposed.employee), this.record(proposed.profile));
      if (firstHireIdentity?.sameApplication && !savedDraft) await this.redirectToCancelledFirstHire(tx, firstHireIdentity, talentApplicationId!);
      const previousIdentity = this.record(this.record(savedDraft?.baseValue).firstHireIdentity);
      if (previousIdentity.userId && previousIdentity.userId !== firstHireIdentity?.userId) throw new ConflictException('原待入职身份已变化，请核对原档案');
      const proposedValue = this.toJson(proposed);
      const performanceManagerId = this.nullableString(
        this.record(proposed.performance).managerId,
      );
      const data = {
        userId: null,
        employeeNo,
        employeeName,
        sourceType: 'manual_employee_create',
        ...(source?.sourceSystem === 'archive_assistant_pilot' || savedDraft?.sourceSystem === 'archive_assistant_pilot' ? {} : {
          intakeType: 'new_hire' as const, onboardingStatus: 'draft' as const,
          requiresArrivalConfirmation: savedDraft?.requiresArrivalConfirmation ?? true,
        }),
        talentCandidateId,
        talentApplicationId,
        ...(savedDraft?.sourceSystem === 'archive_assistant_pilot' ? {} : {
          baseValue: this.toJson({ ...(firstHireIdentity ? { firstHireIdentity } : {}), employee: {}, profile: {}, contracts: [], performance: { managerId: null } }),
        }),
        proposedValue,
        profileReviewStatus: 'pending',
        performanceReviewStatus: performanceManagerId ? 'pending' : 'not_required',
        validationErrors: this.toJson([]),
        validationWarnings: this.toJson(this.sourceDraftWarnings(savedDraft, source?.validationWarnings ?? [])),
        ...(source ? { sourceSystem: source.sourceSystem, sourceReference: source.sourceReference } : {}),
        createdById: operator.id,
        recordStatus: 'draft',
        archivedAt: null,
        rejectedReason: null,
      } satisfies Prisma.EmployeeDataChangeRequestUncheckedCreateInput;
      let request;
      if (input.draftId && draftVersion !== null) {
        request = await this.updateEmployeeCreateDraft(tx, input.draftId, draftVersion, savedDraft!.updatedAt, {
          ...data,
          requestVersion: { increment: 1 },
          revisionHistory: this.revisionSnapshot(savedDraft!),
        });
      } else {
        request = await tx.employeeDataChangeRequest.create({ data });
      }
      if (!input.draftId || input.saveMode !== 'auto') {
        await syncTalentApplicationOnboarding(tx, request, 'onboarding', operator.id);
        await tx.auditLog.create({
          data: {
            userId: operator.id,
            action: input.draftId ? 'save_employee_create_draft' : 'create_employee_create_draft',
            entityType: 'employee_data_change_request',
            entityId: request.id,
            newValue: this.toJson({ employeeNo, employeeName, currentStep: input.draftStep ?? 0 }),
          },
        });
      }
      return employeeDataChangeView(request);
  }

  private employeeCreateProposedValue(
    input: Partial<CreateEmployeeDto>,
    resolvedPosition: { id: string; name: string; jobFamily: string | null; jobFamilyId?: string | null } | null,
  ): Record<string, unknown> {
    const phone = input.phone?.trim()
      .replace(/[\s-]/g, '')
      .replace(/^\+86/, '') || null;
    const inputEmployee = this.pickFields(this.record(input.employee), [
      'position', 'jobGrade', 'jobGradeId', 'jobFamily', 'jobFamilyId', 'workLocation', 'workLocationId', 'probationMonths',
      'plannedRegularDate', 'actualRegularDate', 'leaveDate', 'contractSubjectId', 'companyText',
    ]);
    const employee: Record<string, unknown> = {
      ...inputEmployee,
      employeeNo: null,
      name: input.name?.trim() || null,
      phone,
      company: input.company ?? null,
      deptId: input.deptId ?? null,
      positionId: resolvedPosition?.id ?? input.positionId ?? null,
      position: resolvedPosition?.name ?? inputEmployee.position ?? null,
      jobFamily: resolvedPosition ? resolvedPosition.jobFamily : inputEmployee.jobFamily ?? null,
      jobFamilyId: resolvedPosition ? resolvedPosition.jobFamilyId ?? null : inputEmployee.jobFamilyId ?? null,
      jobGradeId: inputEmployee.jobGradeId ?? null,
      workLocationId: inputEmployee.workLocationId ?? null,
      jobGrade: inputEmployee.jobGrade ?? null,
      workLocation: inputEmployee.workLocation ?? null,
      probationMonths: inputEmployee.probationMonths ?? null,
      plannedRegularDate: inputEmployee.plannedRegularDate ?? null,
      actualRegularDate: inputEmployee.actualRegularDate ?? null,
      leaveDate: inputEmployee.leaveDate ?? null,
      managerId: input.rosterManagerId ?? null,
      entryDate: input.entryDate ?? null,
      effectiveFrom: input.effectiveFrom ?? null,
      effectiveTo: input.effectiveTo ?? null,
      employmentType: input.employmentType ?? null,
      employeeStatus: input.employeeStatus ?? null,
      changeType: 'hire',
    };
    const inputProfile = this.pickFields(this.record(input.profile), [
      'phone', 'gender', 'birthDate', 'ethnicity', 'education', 'educationId', 'professionalTitle', 'school',
      'graduationDate', 'major', 'maritalStatus', 'maritalStatusId', 'childrenStatus', 'childrenCount', 'politicalStatus', 'politicalStatusId',
      'nativePlace', 'householdType', 'householdTypeId', 'idAddress', 'idNumber', 'currentAddress',
      'emergencyContactName', 'emergencyContactRelation', 'emergencyContactRelationId', 'emergencyContactPhone',
      'socialSecurityStatus', 'socialSecurityStartDate', 'housingFundStatus', 'housingFundStartDate',
      'bankName', 'bankBranch', 'bankAccount',
    ]);
    const profilePhone = this.nullableString(inputProfile.phone)
      ?.replace(/[\s-]/g, '')
      .replace(/^\+86/, '') ?? null;
    const profile: Record<string, unknown> = {
      ...inputProfile,
      phone: phone ?? profilePhone,
    };
    delete profile.idNumberEncrypted;
    delete profile.idNumberFingerprint;
    delete profile.bankAccountEncrypted;
    delete profile.bankAccountFingerprint;
    const idNumber = input.idNumber?.trim() || this.nullableString(profile.idNumber);
    if (idNumber) {
      const secured = this.encryptAndFingerprint(idNumber.toUpperCase());
      profile.idNumberEncrypted = secured.encrypted;
      profile.idNumberFingerprint = secured.fingerprint;
    }
    this.applySensitiveReplacement(profile, profile, 'bankAccount', 'bankAccountEncrypted', 'bankAccountFingerprint');
    delete profile.idNumber;
    delete profile.bankAccount;
    const contracts = (input.contracts ?? []).map((contract, index) => {
      const safeContract = this.pickFields(this.record(contract), [
        'contractType', 'name', 'signingCompany', 'contractSubjectId', 'signedAt', 'effectiveFrom', 'expiresAt',
        'termType', 'originalCompany', 'newCompany', 'confidentialityAgreement',
        'nonCompeteAgreement', 'portraitAgreement', 'sequence',
      ]);
      safeContract.images = this.contractMaterials(this.record(contract).images);
      safeContract.attachments = this.contractMaterials(this.record(contract).attachments);
      this.assertContractMaterials(safeContract);
      return {
        ...safeContract,
        sequence: typeof safeContract.sequence === 'number' ? safeContract.sequence : index,
      };
    });
    const inputPerformance = this.pickFields(this.record(input.performance), ['managerId']);
    const performance = {
      ...inputPerformance,
      managerId: input.performanceManagerId ?? inputPerformance.managerId ?? null,
    };
    return { employee, profile, contracts, performance };
  }

  private async normalizeSubjectPayload(
    tx: Prisma.TransactionClient, value: Record<string, unknown>, base: Record<string, unknown>, saved: Record<string, unknown> = {},
  ) {
    const employee = this.record(value.employee);
    const baseEmployee = this.record(base.employee);
    const savedEmployee = this.record(saved.employee);
    const previous = (employee.contractSubjectId === undefined && !baseEmployee.contractSubjectId)
      || (employee.contractSubjectId && employee.contractSubjectId === savedEmployee.contractSubjectId)
      ? savedEmployee : baseEmployee;
    await normalizeContractSubject(tx, employee, previous, 'companyText', baseEmployee);
    if (value.contracts === base.contracts) return;
    const baseContracts = Array.isArray(base.contracts) ? base.contracts.map((item) => this.record(item)) : [];
    const savedContracts = Array.isArray(saved.contracts) ? saved.contracts.map((item) => this.record(item)) : [];
    for (const [index, item] of (Array.isArray(value.contracts) ? value.contracts : []).entries()) {
      const contract = this.record(item);
      const old = contract.id ? baseContracts.find((c) => c.id === contract.id) : baseContracts.every((c) => !c.id) ? baseContracts[index] : undefined;
      const stored = contract.id ? savedContracts.find((c) => c.id === contract.id) : savedContracts[index];
      await normalizeContractSubject(tx, contract,
        contract.contractSubjectId && contract.contractSubjectId === stored?.contractSubjectId ? stored : old ?? {},
        'signingCompany', undefined, `contracts.${index}.contractSubjectId`);
    }
  }

  private async validateSubjectPayload(tx: Prisma.TransactionClient, value: Record<string, unknown>, base: Record<string, unknown>) {
    await validateContractSubject(tx, this.record(value.employee), this.record(base.employee), 'companyText');
    const contracts = Array.isArray(base.contracts) ? base.contracts.map((item) => this.record(item)) : [];
    for (const [index, item] of (Array.isArray(value.contracts) ? value.contracts : []).entries()) {
      const contract = this.record(item);
      await validateContractSubject(tx, contract, contracts.find((c) => c.id && c.id === contract.id) ?? {},
        'signingCompany', `contracts.${index}.contractSubjectId`);
    }
  }

  private preserveSensitiveProfile(
    proposed: Record<string, unknown>,
    previousValue: Prisma.JsonValue,
  ): Record<string, unknown> {
    const profile = { ...this.record(proposed.profile) };
    const previousProfile = this.record(this.record(previousValue).profile);
    for (const key of [
      'idNumberEncrypted',
      'idNumberFingerprint',
      'bankAccountEncrypted',
      'bankAccountFingerprint',
    ]) {
      if (profile[key] == null && previousProfile[key] != null) profile[key] = previousProfile[key];
    }
    // Source provenance is server-owned and must survive editing a collected draft.
    return { ...proposed, ...this.pickFields(this.record(previousValue), [
      'source', 'sourceFileHash', 'sourceEmployeeNo', 'identityCandidateUserId', 'sourceEvidenceEncrypted',
    ]), profile };
  }

  private sourceDraftWarnings(previous: Record<string, any> | null, next: unknown[]): unknown[] {
    if (!previous || !(previous.sourceSystem || this.record(previous.proposedValue).sourceFileHash) || !Array.isArray(previous.validationWarnings)) return next;
    const combined = [...previous.validationWarnings, ...next];
    return combined.filter((warning, index) => combined.findIndex(item => JSON.stringify(item) === JSON.stringify(warning)) === index);
  }

  private async assertEmployeeCreateIdentity(
    tx: Prisma.TransactionClient,
    proposedValue: Record<string, unknown>,
    phoneDuplicateAcknowledged = false,
    excludedRequestId?: string,
    reusableUserId?: string,
  ): Promise<void> {
    const employee = this.record(proposedValue.employee);
    const profile = this.record(proposedValue.profile);
    const phone = (this.nullableString(employee.phone) ?? this.nullableString(profile.phone))
      ?.replace(/[\s-]/g, '')
      .replace(/^\+86/, '') ?? null;
    const idNumberFingerprint = this.nullableString(profile.idNumberFingerprint)?.toLowerCase() ?? null;
    if (!phone && !idNumberFingerprint) return;

    await this.lockEmployeeCreateIdentities(tx, phone, idNumberFingerprint);

    if (this.identityMatcher) {
      const identity = await this.identityMatcher.lookupStoredIdentity({
        phone: phone ?? undefined,
        idNumberFingerprint: idNumberFingerprint ?? undefined,
        excludeRequestId: excludedRequestId,
      });
      const matchesOnlyOriginal = reusableUserId && identity.candidates.length === 1 && identity.candidates[0].id === reusableUserId;
      if ((identity.outcome === 'identity_match' && !matchesOnlyOriginal) || identity.outcome === 'conflict') {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '发现已存在员工，请进入原档案处理再入职或资料维护' });
      }
      if (identity.outcome === 'phone_candidates' && !matchesOnlyOriginal && (reusableUserId || !phoneDuplicateAcknowledged)) {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '该手机号与已有员工相同，请确认不是同一人后再继续' });
      }
    }

    const pendingBaseWhere: Prisma.EmployeeDataChangeRequestWhereInput = {
      ...(excludedRequestId ? { id: { not: excludedRequestId } } : {}),
      sourceType: 'manual_employee_create',
      recordStatus: 'submitted',
      archivedAt: null,
      cancelledAt: null,
    };
    if (idNumberFingerprint && await tx.employeeDataChangeRequest.findFirst({
      where: {
        ...pendingBaseWhere,
        proposedValue: { path: ['profile', 'idNumberFingerprint'], equals: idNumberFingerprint },
      },
      select: { id: true },
    })) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '相同身份证号已有待审核的新增员工申请，请先处理该申请' });
    }
    if (phone && !phoneDuplicateAcknowledged && await tx.employeeDataChangeRequest.findFirst({
      where: {
        ...pendingBaseWhere,
        OR: [
          { proposedValue: { path: ['employee', 'phone'], equals: phone } },
          { proposedValue: { path: ['profile', 'phone'], equals: phone } },
        ],
      },
      select: { id: true },
    })) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '该手机号与已有员工相同，请确认不是同一人后再继续' });
    }
  }

  private async lockEmployeeCreateIdentities(
    tx: Prisma.TransactionClient,
    phone: string | null,
    idNumberFingerprint: string | null,
  ): Promise<void> {
    const keys = [
      ...(phone ? [`employee-create:phone:${phone}`] : []),
      ...(idNumberFingerprint ? [`employee-create:id:${idNumberFingerprint}`] : []),
    ].sort();
    for (const key of keys) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    }
  }

  private async updateEmployeeCreateDraft(
    tx: Prisma.TransactionClient,
    draftId: string,
    requestVersion: number,
    updatedAt: Date,
    data: Prisma.EmployeeDataChangeRequestUncheckedUpdateInput,
  ) {
    try {
      return await tx.employeeDataChangeRequest.update({
        where: {
          id: draftId,
          sourceType: 'manual_employee_create',
          OR: [{ recordStatus: 'draft' }, { profileReviewStatus: 'rejected' }],
          archivedAt: null,
          requestVersion,
          updatedAt,
        },
        data,
      });
    } catch (error) {
      if (this.record(error).code === 'P2025') {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '草稿已变化或已提交，请刷新后重试' });
      }
      throw error;
    }
  }

  private pickFields(source: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
    return Object.fromEntries(fields
      .filter((field) => source[field] !== undefined)
      .map((field) => [field, source[field]]));
  }

  private revisionSnapshot(request: Record<string, any>): Prisma.InputJsonValue {
    const history = Array.isArray(request.revisionHistory) ? request.revisionHistory : [];
    // Autosave updates a working draft; submitted/returned versions remain in history.
    if (request.recordStatus === 'draft' && !request.rejectedReason
      && ![request.profileReviewStatus, request.performanceReviewStatus].includes('approved')) return this.toJson(history);
    return this.toJson([...history, {
      version: request.requestVersion, baseValue: request.baseValue, proposedValue: request.proposedValue,
      profileReviewStatus: request.profileReviewStatus, performanceReviewStatus: request.performanceReviewStatus,
      rejectedReason: request.rejectedReason, profileReviewedAt: request.profileReviewedAt,
      profileReviewedById: request.profileReviewedById, performanceReviewedAt: request.performanceReviewedAt,
      performanceReviewedById: request.performanceReviewedById, appliedAt: request.appliedAt, updatedAt: request.updatedAt,
    }]);
  }

  private contractMaterials(value: unknown): Record<string, unknown>[] {
    if (!Array.isArray(value)) return [];
    return value.map((item) => this.pickFields(this.record(item), ['name', 'url', 'size', 'mimeType']));
  }

  async listDrafts(query: { page: number; pageSize: number }, operator?: AuthUser) {
    const where: Prisma.EmployeeDataChangeRequestWhereInput = {
      recordStatus: 'draft',
      archivedAt: null,
      OR: [{ sourceSystem: null }, { sourceSystem: { not: 'archive_assistant_pilot' } },
        ...(operator ? [{ sourceSystem: 'archive_assistant_pilot', createdById: operator.id }] : [])],
    };
    const [items, total] = await Promise.all([
      this.prisma.employeeDataChangeRequest.findMany({
        where,
        include: { createdBy: { select: { id: true, name: true, sysRole: true } } },
        orderBy: { updatedAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.employeeDataChangeRequest.count({ where }),
    ]);
    const canReadIssues = operator && hasHrCapability(operator, 'employee_archive_view');
    const issueUsers = canReadIssues ? [...new Set(items.filter(item => item.userId && Array.isArray(item.validationWarnings) && item.validationWarnings.length).map(item => item.userId!))] : [];
    const facts = issueUsers.length ? await this.prisma.user.findMany({ where: { id: { in: issueUsers }, deletedAt: null },
      select: { id: true, name: true, employeeNo: true, phone: true, status: true, deptId: true, position: true, entryDate: true, employmentType: true,
        employeeProfile: true, employeeContracts: true,
        employmentHistory: { where: approvedEmploymentSourceWhere, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] } },
    }) : [];
    const factsByUser = new Map(facts.map(user => [user.id, user] as const));
    return {
      items: items.map((item) => employeeDataChangeView({ ...item,
        ...(canReadIssues ? { archiveIssueCount: item.userId && !factsByUser.has(item.userId) ? 0 : archiveIssueStates(item, factsByUser.get(item.userId!) ?? null).length } : {}),
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async archiveEmployees(userIds: string[], operator: AuthUser): Promise<{ archived: number }> {
    const ids = [...new Set(userIds)];
    return this.prisma.$transaction(async (tx) => {
      const users = await tx.user.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true, name: true, status: true, archivedAt: true },
      });
      if (users.length !== ids.length) {
        throw new BadRequestException({ code: ERROR_CODE.NOT_FOUND, message: '部分员工不存在，请刷新后重试' });
      }
      const ineligible = users.filter((user) => user.status !== UserStatus.resigned || user.archivedAt);
      if (ineligible.length > 0) {
        throw new BadRequestException({
          code: ERROR_CODE.PARAM_INVALID,
          message: `只能归档已离职员工：${ineligible.map((user) => user.name).join('、')}`,
        });
      }
      const pendingReviews = await tx.employeeDataChangeRequest.findMany({
        where: {
          userId: { in: ids },
          recordStatus: 'submitted',
          archivedAt: null,
          OR: [
            { profileReviewStatus: { in: ['pending', 'applying'] } },
            { performanceReviewStatus: { in: ['pending', 'applying'] } },
          ],
        },
        select: { userId: true, employeeName: true },
      });
      if (pendingReviews.length > 0) {
        const names = [...new Set(pendingReviews.map((item) => item.employeeName).filter(Boolean))].join('、');
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: `${names || '所选员工'}还有待审核变更，请先处理后再归档`,
        });
      }
      const archivedAt = new Date();
      const result = await tx.user.updateMany({
        where: { id: { in: ids }, archivedAt: null },
        data: { archivedAt },
      });
      for (const user of users) {
        await tx.auditLog.create({
          data: {
            userId: operator.id,
            action: 'archive_resigned_employee',
            entityType: 'user',
            entityId: user.id,
            newValue: this.toJson({ archivedAt, status: user.status }),
          },
        });
      }
      return { archived: result.count };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async archiveDrafts(requestIds: string[], operator: AuthUser): Promise<{ archived: number }> {
    const ids = [...new Set(requestIds)];
    return this.prisma.$transaction(async (tx) => {
      const drafts = await tx.employeeDataChangeRequest.findMany({
        where: { id: { in: ids }, recordStatus: 'draft', archivedAt: null },
        select: { id: true, employeeName: true, sourceSystem: true, createdById: true, talentCandidateId: true, talentApplicationId: true },
      });
      if (drafts.some(draft => draft.sourceSystem === 'archive_assistant_pilot' && draft.createdById !== operator.id)) {
        throw new NotFoundException('草稿不存在');
      }
      if (drafts.length !== ids.length) {
        throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '部分草稿已提交或已归档，请刷新后重试' });
      }
      for (const candidateId of [...new Set(drafts.map(draft => draft.talentCandidateId).filter(Boolean))].sort()) {
        await lockTalentSource(tx, candidateId);
      }
      const archivedAt = new Date();
      const result = await tx.employeeDataChangeRequest.updateMany({
        where: { id: { in: ids }, recordStatus: 'draft', archivedAt: null },
        data: { recordStatus: 'archived', archivedAt },
      });
      if (result.count !== drafts.length) {
        throw new ConflictException('部分草稿已提交或已归档，请刷新后重试');
      }
      for (const draft of drafts) {
        await syncTalentApplicationOnboarding(tx, draft, 'accepted', operator.id);
        await tx.auditLog.create({
          data: {
            userId: operator.id,
            action: 'archive_employee_draft',
            entityType: 'employee_data_change_request',
            entityId: draft.id,
            newValue: this.toJson({ archivedAt, employeeName: draft.employeeName }),
          },
        });
      }
      return { archived: result.count };
    });
  }

  async batchArchive(ids: string[], operator: AuthUser, kind: 'employee' | 'draft') {
    const succeeded: Array<{ id: string }> = [];
    const failed: Array<{ id: string; reason: string }> = [];
    for (const id of new Set(ids)) {
      try {
        if (kind === 'employee') await this.archiveEmployees([id], operator);
        else await this.archiveDrafts([id], operator);
        succeeded.push({ id });
      } catch (error) {
        failed.push({ id, reason: error instanceof Error ? error.message : '归档失败，请刷新后重试' });
      }
    }
    return { archived: succeeded.length, succeeded, failed };
  }

  async restoreRecords(ids: string[], operator: AuthUser, kind: 'employee' | 'draft') {
    const succeeded: Array<{ id: string }> = [];
    const failed: Array<{ id: string; reason: string }> = [];
    for (const id of new Set(ids)) {
      try {
        await this.prisma.$transaction(async (tx) => {
          if (kind === 'draft') {
            const draft = await tx.employeeDataChangeRequest.findUnique({ where: { id }, select: { id: true, sourceSystem: true, createdById: true, talentCandidateId: true, talentApplicationId: true } });
            if (draft?.talentCandidateId) await resolveTalentSource(tx, undefined, draft);
            if (draft?.talentApplicationId) {
              await resolveTalentApplicationSource(tx, draft.talentCandidateId, undefined, draft);
              await syncTalentApplicationOnboarding(tx, draft, 'onboarding', operator.id);
            }
            if (draft?.sourceSystem === 'archive_assistant_pilot') {
              if (draft.createdById !== operator.id) throw new NotFoundException('草稿不存在');
              throw new ConflictException('测试草稿请从机器人重新发起');
            }
          }
          const result = kind === 'employee'
            ? await tx.user.updateMany({ where: { id, deletedAt: null, archivedAt: { not: null } }, data: { archivedAt: null } })
            : await tx.employeeDataChangeRequest.updateMany({
              where: { id, recordStatus: 'archived', archivedAt: { not: null } },
              data: { archivedAt: null, recordStatus: 'draft' },
            });
          if (!result.count) throw new ConflictException('记录已变化或不在归档中，请刷新后重试');
          await tx.auditLog.create({ data: { userId: operator.id,
            action: kind === 'employee' ? 'restore_employee_archive' : 'restore_employee_draft',
            entityType: kind === 'employee' ? 'user' : 'employee_data_change_request', entityId: id,
            newValue: { archivedAt: null },
          } });
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        succeeded.push({ id });
      } catch (error) {
        failed.push({ id, reason: error instanceof Error ? error.message : '取消归档失败，请刷新后重试' });
      }
    }
    return { restored: succeeded.length, succeeded, failed };
  }

  async listApplications(query: { page: number; pageSize: number; keyword?: string; departmentId?: string }) {
    const where: Prisma.EmployeeDataChangeRequestWhereInput = {
      ...activeApplicationWhere(),
      AND: [
        { OR: [{ userId: null }, { user: { deletedAt: null } }] },
        ...(query.keyword ? [{ OR: [
          { employeeName: { contains: query.keyword, mode: 'insensitive' as const } },
          { employeeNo: { contains: query.keyword, mode: 'insensitive' as const } },
        ] }] : []),
        ...(query.departmentId ? [{ OR: [
          { user: { deptId: query.departmentId } },
          { proposedValue: { path: ['employee', 'deptId'], equals: query.departmentId } },
        ] }] : []),
      ],
    };
    const [items, total] = await Promise.all([
      this.prisma.employeeDataChangeRequest.findMany({ where,
        include: { talentCandidate: { select: talentSourceSelect }, createdBy: { select: { id: true, name: true, sysRole: true } },
          user: { select: { id: true, name: true, employeeNo: true, status: true, archivedAt: true, position: true, dept: { select: { id: true, name: true } } } } },
        orderBy: { updatedAt: 'desc' }, skip: (query.page - 1) * query.pageSize, take: query.pageSize,
      }), this.prisma.employeeDataChangeRequest.count({ where }),
    ]);
    return { items: items.map((item) => ({ ...employeeDataChangeView(item), canResume: this.canResumeApplication(item) })),
      total, page: query.page, pageSize: query.pageSize };
  }

  async cancelApplication(id: string, reason: string, operator: AuthUser) {
    const request = await this.prisma.employeeDataChangeRequest.findUnique({ where: { id } });
    if (!request || request.archivedAt) throw new NotFoundException('申请不存在或已归档');
    if (request.sourceSystem === 'archive_assistant_pilot' && request.createdById !== operator.id) throw new NotFoundException('申请不存在');
    if (request.intakeType && request.onboardingStatus !== 'effective') {
      if (!this.onboarding) throw new BadRequestException('入职服务未就绪');
      return this.onboarding.cancelReentry(id, { reason }, operator);
    }
    return this.prisma.$transaction(async (tx) => {
      await lockTalentSource(tx, request.talentCandidateId);
      await assertCurrentModuleCapability(tx, operator, request.sourceSystem === 'archive_assistant_pilot' ? 'employee_archive_edit' : 'employee_lifecycle_manage');
      if (request.sourceSystem === 'archive_assistant_pilot') {
        const current = await tx.employeeDataChangeRequest.findUnique({ where: { id }, select: { createdById: true } });
        if (current?.createdById !== operator.id) throw new NotFoundException('申请不存在');
      }
      const today = shanghaiBusinessDate();
      const scheduled = request.sourceType === 'manual_employment_change'
        && request.profileReviewStatus === 'approved' && !request.appliedAt
        ? await tx.employmentRecord.findFirst({ where: { sourceRequestId: id, effectiveFrom: { gt: today } } }) : null;
      if (scheduled) {
        const delta = await tx.auditLog.findFirst({ where: { entityType: 'employee_data_change_request', entityId: id,
          action: 'schedule_employment_interval' }, orderBy: { createdAt: 'desc' } });
        if (delta) {
          const before = this.record(delta.oldValue);
          const after = this.record(delta.newValue);
          const restored = await tx.employmentRecord.updateMany({
            where: { id: String(before.employmentId), userId: scheduled.userId, effectiveTo: new Date(String(after.effectiveTo)) },
            data: { effectiveTo: before.effectiveTo ? new Date(String(before.effectiveTo)) : null },
          });
          if (restored.count !== 1) throw new ConflictException('此前任职已发生其他变更，请先核对任职记录再撤回');
        } else if (scheduled.changeType === 'resignation') {
          throw new ConflictException('这条历史离职申请缺少撤回快照，请核对原任职结束日期后再处理');
        }
        const deleted = await tx.employmentRecord.deleteMany({ where: { id: scheduled.id, sourceRequestId: id, effectiveFrom: { gt: today } } });
        if (deleted.count !== 1) throw new ConflictException('离职记录已变化，请刷新后重试');
        const cancelledAt = new Date();
        const cancelledDay = shanghaiBusinessDate(cancelledAt);
        if (scheduled.effectiveFrom <= cancelledDay) throw new ConflictException('离职日期已生效，请刷新后核对，不能继续撤回');
        if (scheduled.changeType === 'resignation' && scheduled.lastWorkingDate && scheduled.lastWorkingDate < cancelledDay) {
          await tx.user.update({ where: { id: scheduled.userId }, data: { authVersion: { increment: 1 } } });
        }
        const updated = await tx.employeeDataChangeRequest.update({
          where: { id, requestVersion: request.requestVersion, updatedAt: request.updatedAt, appliedAt: null },
          data: { profileReviewStatus: 'cancelled', performanceReviewStatus: request.performanceReviewStatus === 'approved' ? 'approved' : 'cancelled',
            cancelledAt, cancelledById: operator.id, cancelledReason: reason, requestVersion: { increment: 1 } },
        });
        await tx.auditLog.create({ data: { userId: operator.id, action: 'cancel_employee_change',
          entityType: 'employee_data_change_request', entityId: id, newValue: { reason, scheduledEmploymentId: scheduled.id } } });
        if (shanghaiBusinessDate().getTime() !== cancelledDay.getTime()) throw new ConflictException('日期已变化，请刷新后重试撤回');
        return employeeDataChangeView(updated);
      }
      const scopes = ['profile', 'performance'].filter((scope) =>
        ['pending', 'rejected'].includes(scope === 'profile' ? request.profileReviewStatus : request.performanceReviewStatus));
      if (!scopes.length) throw new ConflictException('申请已处理，已生效内容不能撤回');
      const partial = request.profileReviewStatus === 'approved' || request.performanceReviewStatus === 'approved';
      const updated = await tx.employeeDataChangeRequest.update({
        where: { id, requestVersion: request.requestVersion, updatedAt: request.updatedAt },
        data: { ...(scopes.includes('profile') ? { profileReviewStatus: 'cancelled' } : {}),
          ...(scopes.includes('performance') ? { performanceReviewStatus: 'cancelled' } : {}),
          ...(partial ? {} : { cancelledAt: new Date(), cancelledById: operator.id, cancelledReason: reason }),
          requestVersion: { increment: 1 },
        },
      });
      await tx.auditLog.create({ data: { userId: operator.id, action: 'cancel_employee_change',
        entityType: 'employee_data_change_request', entityId: id, newValue: { scopes, reason, partial },
      } });
      return employeeDataChangeView(updated);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async getApplication(id: string, operator?: AuthUser) {
    const request = await this.prisma.employeeDataChangeRequest.findUnique({ where: { id },
        include: { talentCandidate: { select: talentSourceSelect }, createdBy: { select: { id: true, name: true, sysRole: true } },
          profileReviewedBy: { select: { id: true, name: true } }, performanceReviewedBy: { select: { id: true, name: true } } },
      });
    if (!request) throw new NotFoundException('申请不存在');
    if (!canReadEmployeeApplication(request, operator?.id)) throw new NotFoundException('申请不存在');
    const events = await this.prisma.auditLog.findMany({
        where: { OR: [
          { entityType: 'employee_data_change_request', entityId: id },
          ...(request.userId ? [{ entityType: 'user', entityId: request.userId, action: 'employee_profile_direct_update',
            newValue: { path: ['requestId'], equals: id } }] : []),
        ] },
        orderBy: { createdAt: 'asc' },
        select: { id: true, entityId: true, action: true, createdAt: true,
          user: { select: { id: true, name: true } }, oldValue: true, newValue: true },
      });
    const [enriched] = await this.enrichChangeNames([request]);
    const reopenBlock = request.intakeType === 'new_hire' && request.onboardingStatus === 'cancelled'
      && operator && hasHrCapability(operator, 'employee_lifecycle_manage')
      ? await this.onboarding?.cancelledReopenBlock(request, operator.id) : undefined;
    return { ...employeeDataChangeView(enriched), reopenBlock, events: employeeDataChangeView(events), canResume: this.canResumeApplication(request),
      canCancel: !request.cancelledAt && (request.profileReviewStatus === 'pending' || request.performanceReviewStatus === 'pending'
        || request.profileReviewStatus === 'rejected' || request.performanceReviewStatus === 'rejected'
        || request.onboardingStatus === 'pending_entry' || (request.sourceType === 'manual_employment_change'
          && request.profileReviewStatus === 'approved' && !request.appliedAt)) };
  }

  private canResumeApplication(request: { sourceType?: string; recordStatus: string; archivedAt: Date | null; profileReviewStatus: string; performanceReviewStatus: string }) {
    if (request.profileReviewStatus === 'applying' || request.performanceReviewStatus === 'applying') return false;
    return !request.archivedAt && (request.recordStatus === 'draft'
      || (request.sourceType === 'manual_archive_change' && request.recordStatus === 'submitted'
        && [request.profileReviewStatus, request.performanceReviewStatus].includes('pending'))
      || request.profileReviewStatus === 'rejected' || request.performanceReviewStatus === 'rejected');
  }

  async history(userId: string) {
    const requests = await this.prisma.employeeDataChangeRequest.findMany({
      where: { userId }, orderBy: { createdAt: 'desc' },
      include: { createdBy: { select: { id: true, name: true } },
        profileReviewedBy: { select: { id: true, name: true } }, performanceReviewedBy: { select: { id: true, name: true } } },
    });
    const events = await this.prisma.auditLog.findMany({
      where: { OR: [
        { entityType: 'employee_data_change_request', entityId: { in: requests.map((request) => request.id) } },
          { entityType: 'user', entityId: userId, action: { in: ['archive_resigned_employee', 'restore_employee_archive', 'employee_profile_direct_update', 'resolve_employee_archive_current_issue'] } },
      ] }, orderBy: { createdAt: 'asc' },
      select: { id: true, entityId: true, action: true, createdAt: true, user: { select: { id: true, name: true } }, oldValue: true, newValue: true },
    });
    const enriched = await this.enrichChangeNames(requests);
    const requestIds = new Set(requests.map(request => request.id));
    const associatedRequestId = (event: typeof events[number]) => {
      if (event.entityId && requestIds.has(event.entityId)) return event.entityId;
      const id = this.record(event.newValue).requestId;
      return event.action === 'employee_profile_direct_update' && typeof id === 'string' && requestIds.has(id) ? id : null;
    };
    return employeeArchiveView({
      changeHistory: enriched.map((request) => ({ ...request, canResume: this.canResumeApplication(request),
        events: events.filter((event) => associatedRequestId(event) === request.id) })),
      archiveEvents: events.filter((event) => event.entityId === userId && !associatedRequestId(event)),
    });
  }

  private async enrichChangeNames<T extends { baseValue: unknown; proposedValue: unknown }>(requests: T[]): Promise<T[]> {
    const userIds = new Set<string>();
    const departmentIds = new Set<string>();
    for (const request of requests) for (const value of [request.baseValue, request.proposedValue]) {
      const snapshot = this.record(value);
      const employee = this.record(snapshot.employee);
      const managerId = this.nullableString(this.record(snapshot.performance).managerId);
      if (managerId) userIds.add(managerId);
      if (typeof employee.managerId === 'string') userIds.add(employee.managerId);
      if (typeof employee.deptId === 'string') departmentIds.add(employee.deptId);
    }
    const [users, departments] = await Promise.all([
      userIds.size ? this.prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true } }) : [],
      departmentIds.size ? this.prisma.department.findMany({ where: { id: { in: [...departmentIds] } }, select: { id: true, name: true } }) : [],
    ]);
    const userNames = new Map<string, string>(users.map((user) => [user.id, user.name] as const));
    const departmentNames = new Map<string, string>(departments.map((department) => [department.id, department.name] as const));
    const enrich = (value: unknown) => {
      const snapshot = this.record(value);
      const employee = this.record(snapshot.employee);
      const performance = this.record(snapshot.performance);
      return { ...snapshot, employee: { ...employee,
        departmentName: employee.departmentName ?? departmentNames.get(String(employee.deptId)) ?? null,
        managerName: employee.managerName ?? userNames.get(String(employee.managerId)) ?? null },
        performance: { ...performance, managerName: performance.managerName ?? userNames.get(String(performance.managerId)) ?? null } };
    };
    return requests.map((request) => ({ ...request, baseValue: enrich(request.baseValue), proposedValue: enrich(request.proposedValue) }));
  }

  private currentResignationReviewWhere(userId: string, employeeNo: string | null): Prisma.EmployeeDataChangeRequestWhereInput {
    return {
      userId, employeeNo, sourceType: 'manual_employment_change', recordStatus: 'submitted',
      archivedAt: null, cancelledAt: null, profileReviewStatus: { not: 'cancelled' },
      proposedValue: { path: ['employee', 'changeType'], equals: 'resignation' },
      OR: [
        { proposedValue: { path: ['employee', 'effectiveTo'], equals: Prisma.AnyNull } },
        { proposedValue: { path: ['employee', 'effectiveTo'], gte: shanghaiBusinessDate().toISOString().slice(0, 10) } },
      ],
    };
  }

  async lifecycleProfile(userId: string) {
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null, accountType: AccountType.employee },
      select: { id: true, name: true, employeeNo: true, status: true, archivedAt: true, deptId: true, position: true, positionId: true,
        dept: { select: { id: true, name: true, fullPath: true } },
        entryDate: true, plannedRegularDate: true, actualRegularDate: true, leaveDate: true, employmentType: true,
        employmentHistory: { where: approvedEmploymentSourceWhere, orderBy: { effectiveFrom: 'desc' },
          select: { id: true, company: true, companyText: true, contractSubjectId: true, deptId: true, positionId: true, position: true,
            jobFamily: true, jobFamilyId: true, jobGrade: true, jobGradeId: true, workLocation: true, workLocationId: true,
            directManagerId: true, directManager: { select: { id: true, name: true } },
            plannedRegularDate: true, actualRegularDate: true, probationMonths: true,
            employmentType: true, employeeStatus: true, effectiveFrom: true, effectiveTo: true, entryDate: true, leaveDate: true, lastWorkingDate: true } } } });
    if (!user) throw new NotFoundException('员工不存在');
    const currentEmployment = selectEmploymentAt(user.employmentHistory, shanghaiBusinessDate()).current
      ?? user.employmentHistory[0] ?? null;
    const resignation = await this.prisma.employeeDataChangeRequest.findFirst({ where: this.currentResignationReviewWhere(userId, user.employeeNo),
      orderBy: { createdAt: 'desc' }, select: { id: true, requestVersion: true, recordStatus: true, profileReviewStatus: true,
        performanceReviewStatus: true, proposedValue: true, rejectedReason: true, appliedAt: true, updatedAt: true } });
    const employee = this.record(this.record(resignation?.proposedValue).employee);
    return { ...user, currentEmployment, rosterManager: currentEmployment?.directManager ?? null,
      employeeProfile: null, employeeContracts: [], changeHistory: [], archiveEvents: [],
      latestResignationReview: resignation ? { ...resignation, proposedValue: { employee: this.pickFields(employee,
        ['effectiveFrom', 'leaveDate', 'lastWorkingDate', 'changeType', 'reason', 'employeeStatus']) } } : null };
  }

  async findOne(userId: string) {
    const archive = await this.prisma.user.findUnique({
      where: { id: userId, deletedAt: null },
      select: {
        _count: firstHireArrivalCount,
        id: true, name: true, employeeNo: true, status: true, position: true, positionId: true,
        phone: true, email: true, avatarUrl: true, deptId: true, entryDate: true,
        plannedRegularDate: true, actualRegularDate: true, leaveDate: true,
        employmentType: true, sysRole: true, hrCapabilities: true, archivedAt: true, directManagerId: true,
        createdAt: true, updatedAt: true,
        employeeNumberAssignments: { orderBy: { createdAt: 'desc' } },
        dept: { select: { id: true, name: true, fullPath: true, company: true } },
        directManager: { select: { id: true, name: true, employeeNo: true } },
        employeeProfile: {
          select: {
            id: true,
            userId: true,
            phone: true,
            gender: true,
            birthDate: true,
            ethnicity: true,
            education: true, educationId: true,
            professionalTitle: true,
            school: true,
            graduationDate: true,
            major: true,
            maritalStatus: true, maritalStatusId: true,
            childrenStatus: true,
            childrenCount: true,
            politicalStatus: true, politicalStatusId: true,
            nativePlace: true,
            householdType: true, householdTypeId: true,
            idAddress: true,
            idNumberFingerprint: true,
            currentAddress: true,
            emergencyContactName: true,
            emergencyContactRelation: true, emergencyContactRelationId: true,
            emergencyContactPhone: true,
            socialSecurityStatus: true,
            socialSecurityStartDate: true,
            housingFundStatus: true,
            housingFundStartDate: true,
            bankName: true,
            bankBranch: true,
            bankAccountFingerprint: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        employmentHistory: {
          where: approvedEmploymentSourceWhere,
          orderBy: { effectiveFrom: 'desc' },
          include: {
            dept: { select: { id: true, name: true, fullPath: true } },
            directManager: { select: { id: true, name: true, employeeNo: true } },
          },
        },
        externalIdentityBindings: {
          where: { provider: ExternalIdentityProvider.dingtalk, endedAt: null },
          select: {
            id: true,
            provider: true,
            status: true,
            externalUserId: true,
            boundAt: true,
            disabledAt: true,
            disabledReason: true,
            lastLoginAt: true,
          },
          take: 1,
        },
        employeeContracts: {
          orderBy: [{ signedAt: 'desc' }, { sequence: 'desc' }],
        },
      },
    });
    if (!archive) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '员工不存在' });
    }
    const latestResignationReview = await this.prisma.employeeDataChangeRequest.findFirst({
      where: this.currentResignationReviewWhere(userId, archive.employeeNo),
      include: {
        createdBy: { select: { id: true, name: true, sysRole: true } },
        profileReviewedBy: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    const [dingtalkBinding] = archive.externalIdentityBindings;
    const pendingEmployment = archive.status === UserStatus.pending_entry
      ? await this.prisma.employmentRecord.findFirst({ where: { userId,
        sourceRequest: { intakeType: { not: null }, requiresArrivalConfirmation: true,
          onboardingStatus: 'pending_entry', profileReviewStatus: 'approved', archivedAt: null,
          cancelledAt: null, arrivalConfirmedAt: null } }, orderBy: { effectiveFrom: 'desc' },
        include: { directManager: { select: { id: true, name: true, employeeNo: true } } },
      }) : null;
    const now = shanghaiBusinessDate();
    const employmentSelection = selectEmploymentAt(archive.employmentHistory, now);
    const currentEmployment = employmentSelection.current;
    const unconfirmed = firstHireArrivalUnconfirmed(archive);
    return employeeArchiveView({
      ...archive,
      _count: undefined,
      firstHireArrivalUnconfirmed: unconfirmed,
      cancelledOnboardingId: archive.status === UserStatus.pending_entry
        ? (await cancelledOnboardingIds(this.prisma, [userId])).get(userId) : undefined,
      companyTenure: unconfirmed ? '' : companyTenure(archive),
      archiveVersion: this.archiveVersion({ ...archive, employmentHistory: pendingEmployment
        ? [pendingEmployment, ...archive.employmentHistory] : archive.employmentHistory }),
      employeeProfile: archive.employeeProfile ? {
        ...archive.employeeProfile,
        idNumberConfigured: Boolean(archive.employeeProfile.idNumberFingerprint),
        bankAccountConfigured: Boolean(archive.employeeProfile.bankAccountFingerprint),
        idNumberFingerprint: undefined,
        bankAccountFingerprint: undefined,
      } : null,
      currentEmployment,
      pendingEmployment,
      employmentWarnings: employmentSelection.warnings,
      performanceManager: archive.directManager,
      rosterManager: currentEmployment?.directManager ?? null,
      directManager: undefined,
      dingtalkBindingState: !dingtalkBinding ? 'unbound' : dingtalkBinding.status,
      dingtalkBinding: dingtalkBinding ?? null,
      latestResignationReview,
      externalIdentityBindings: undefined,
    });
  }

  async upsertProfile(userId: string, input: UpsertEmployeeProfileInput, operator: AuthUser) {
    // Legacy clients provide only partial phone/gender data and no archive version.
    // Read the formal baseline inside the same serializable submission transaction;
    // an existing editable request is still rejected instead of silently overwritten.
    return this.submitArchiveChange(userId, {
      employee: input.phone !== undefined ? { phone: input.phone } : {},
      profile: {
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.gender !== undefined ? { gender: input.gender } : {}),
      },
    }, operator, false);
  }
  async submitDraft(userId: string, input: SubmitEmployeeArchiveDraftDto, operator: AuthUser) {
    return this.submitArchiveChange(userId, input, operator);
  }

  private async submitArchiveChange(userId: string, input: SubmitEmployeeArchiveDraftDto,
    operator: AuthUser, requireBaseVersion = true) {
    if (!hasHrCapability(operator, 'employee_archive_edit') && !hasHrCapability(operator, 'employee_contract_manage')) throw new ForbiddenException('无权限编辑员工档案');
    return this.withDraftTransaction(async tx => {
      const persisted = await this.persistArchiveChangeWithClient(tx, userId, input, operator, 'submitted', requireBaseVersion);
      if (persisted.request) {
        const service = this.reviews ?? new EmployeeDataReviewsService(this.prisma, this.onboarding);
        persisted.request = await service.applyArchiveChange(tx, persisted.request.id, operator);
        if (persisted.request.profileReviewStatus === 'approved') persisted.directApplied.push('档案信息');
        if (persisted.request.performanceReviewStatus === 'approved') persisted.directApplied.push('绩效直属上级');
      }
      // Every formal archive change shares one metadata clock and write conflict
      // inside this serializable transaction, including existing profile/contract rows.
      // Drafts and no-op submissions never reach this point.
      const current = await tx.user.findUnique({ where: { id: userId }, select: { updatedAt: true } });
      await tx.user.update({ where: { id: userId }, data: {
        updatedAt: new Date(Math.max(Date.now(), (current?.updatedAt?.getTime() ?? 0) + 1)),
      } });
      return { ...persisted, reviewOutcome: 'not_required' as const };
    });
  }

  async saveArchiveDraft(userId: string, input: SubmitEmployeeArchiveDraftDto, operator: AuthUser) {
    if (!hasHrCapability(operator, 'employee_archive_edit') && !hasHrCapability(operator, 'employee_contract_manage')) throw new ForbiddenException('无权限编辑员工档案');
    return this.withDraftTransaction(async tx => {
      const { request } = await this.persistArchiveChangeWithClient(tx, userId, input, operator, 'draft');
      if (!request) {
        // 自动保存可能携带与当前档案归一化后完全一致的值（如清空操作把 null 写成 ''），
        // 此时视为幂等成功的空保存，不产生草稿、不记审计，由前端保持当前编辑状态。
        return null;
      }
      await tx.auditLog.create({
        data: {
          userId: operator.id,
          action: 'save_employee_archive_draft',
          entityType: 'employee_data_change_request',
          entityId: request.id,
          newValue: this.toJson({ userId }),
        },
      });
      return request;
    });
  }

  private async persistArchiveChangeWithClient(
    client: Pick<Prisma.TransactionClient, 'user' | 'employeeDataChangeRequest' | 'employeeProfile' | 'auditLog'>
      & Partial<Pick<Prisma.TransactionClient, 'contractSubject'>>,
    userId: string,
    input: SubmitEmployeeArchiveDraftDto,
    operator: AuthUser,
    recordStatus: 'draft' | 'submitted',
    requireBaseVersion = true,
  ): Promise<{ request: ReturnType<typeof employeeDataChangeView> | null; directApplied: string[] }> {
    const currentActor = await assertCurrentModuleCapability(client, operator, 'employee_archive_edit', 'employee_contract_manage');
    operator = { ...operator, hrCapabilities: currentActor.hrCapabilities };
    if (input.employee.companyText != null && (typeof input.employee.companyText !== 'string'
      || input.employee.companyText.length > 150)) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '所属公司须为不超过150字的文字',
        data: { fieldErrors: { 'employee.companyText': typeof input.employee.companyText === 'string'
          ? '最多填写 150 个字符' : '所属公司须为文字' } } });
    }
    const user = await client.user.findUnique({
      where: { id: userId, deletedAt: null, accountType: AccountType.employee },
      include: {
        employeeProfile: true,
        employmentHistory: {
          where: { OR: [approvedEmploymentSourceWhere, { sourceRequest: { intakeType: { not: null },
            requiresArrivalConfirmation: true, onboardingStatus: 'pending_entry', profileReviewStatus: 'approved',
            archivedAt: null, cancelledAt: null, arrivalConfirmedAt: null } }] },
          orderBy: { effectiveFrom: 'desc' },
          include: { directManager: { select: { name: true } },
            sourceRequest: { select: { requiresArrivalConfirmation: true, arrivalConfirmedAt: true } } },
        },
        employeeContracts: { where: { isActive: true }, orderBy: { sequence: 'asc' } },
      },
    });
    if (!user) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '员工不存在' });
    }
    this.assertEmployeeEditable(user);

    let existing = await client.employeeDataChangeRequest.findFirst({
      where: input.draftId
        ? {
          id: input.draftId,
          userId,
          sourceType: 'manual_archive_change',
          OR: [{ recordStatus: 'draft' }, { profileReviewStatus: { in: ['pending', 'rejected'] } },
            { performanceReviewStatus: { in: ['pending', 'rejected'] } }],
          archivedAt: null,
        }
        : {
          userId,
          sourceType: 'manual_archive_change',
          recordStatus: { in: ['draft', 'submitted'] },
          archivedAt: null,
          OR: [
            { recordStatus: 'draft' },
            { profileReviewStatus: { in: ['pending', 'applying', 'rejected'] } },
            { performanceReviewStatus: { in: ['pending', 'applying', 'rejected'] } },
          ],
        },
      orderBy: { createdAt: 'desc' },
    });
    if (input.draftId) {
      this.assertDraftVersion(existing, input.expectedVersion);
      if (existing && (!this.canResumeApplication(existing) || existing.sourceType !== 'manual_archive_change')) {
        throw new ConflictException('档案变更正在处理或已完成，请重新加载最新资料');
      }
    } else if (existing) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '员工已有待核草稿或待审申请，请打开原单继续维护' });
    }
    if (!input.draftId && requireBaseVersion && input.baseVersion !== this.archiveVersion(user)) {
      throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '正式档案已发生变化，请保留当前输入并重新核对最新档案' });
    }

    // 复用个人信息字段的规范化与审计；其余档案变更随后在同一事务中直接生效。
    // 自动保存草稿不会调用任何生效逻辑。
    const directApplied: string[] = [];
    const directChanges: Record<string, unknown> = {};
    const newestEmployment = user.employmentHistory[0] ?? null;
    const isApprovedResignation = user.employmentHistory.some(record =>
      record.changeType === 'resignation' && record.employeeNo === user.employeeNo && record.employeeStatus === UserStatus.resigned);
    const employment = newestEmployment?.changeType === 'resignation' && newestEmployment.effectiveFrom > shanghaiBusinessDate()
      ? selectEmploymentAt(user.employmentHistory, shanghaiBusinessDate()).current : newestEmployment;
    let baseEmployee = this.employeeReviewData(user, employment);
    const protectedResignationFields = isApprovedResignation ? ['lastWorkingDate', 'leaveDate'] : ['lastWorkingDate'];
    if (protectedResignationFields.some(key => key in input.employee && !this.sameReviewRecord(baseEmployee, input.employee, [key]))) {
      throw new ConflictException('最后工作日和已审核的约定离职日期请在离职申请中处理');
    }
    let baseProfile = this.profileReviewData(user.employeeProfile);
    const baseContracts = user.employeeContracts.map((contract) => this.contractReviewData(contract));
    if (!hasHrCapability(operator, 'employee_archive_edit') && (
      !this.sameReviewRecord(baseEmployee, input.employee, Object.keys(input.employee))
      || !this.sameReviewRecord(baseProfile, input.profile, Object.keys(input.profile))
      || (input.performance && !this.sameReviewRecord({ managerId: user.directManagerId }, input.performance, Object.keys(input.performance)))
    )) throw new ForbiddenException('合同维护权限不能修改员工档案或绩效关系');
    if (input.contracts) {
      for (const [index, contract] of input.contracts.entries()) {
        if (!contract || typeof contract !== 'object' || Array.isArray(contract)) {
          throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '合同记录格式不正确',
            data: { fieldErrors: { [`contracts.${index}`]: '合同记录格式不正确' } } });
        }
      }
    }
    if (input.contracts && !this.sameContractSet(baseContracts, input.contracts)
      && !hasHrCapability(operator, 'employee_contract_manage')) throw new ForbiddenException('无权限维护员工合同');
    const directBefore = { ...baseProfile, phone: baseProfile.phone ?? user.phone };
    const finish = async (request: ReturnType<typeof employeeDataChangeView> | null, association = request) => {
      const keys = Object.keys(directChanges);
      if (keys.length) await client.auditLog.create({ data: {
        userId: operator.id, action: 'employee_profile_direct_update', entityType: 'user', entityId: userId,
        oldValue: this.toJson(Object.fromEntries(keys.map(key => [key, this.auditDisplayValue(directBefore[key], key)]))),
        newValue: this.toJson({ ...Object.fromEntries(keys.map(key => [key, this.auditDisplayValue(directChanges[key], key)])),
          ...(association ? { requestId: association.id, requestVersion: association.requestVersion } : {}) }),
      } });
      return { request, directApplied };
    };
    const profileApproved = existing?.profileReviewStatus === 'approved';
    const performanceApproved = existing?.performanceReviewStatus === 'approved';
    const savedProposal = this.record(existing?.proposedValue);
    const savedBase = this.record(existing?.baseValue);
    const originalContracts = Array.isArray(savedBase.contracts) ? savedBase.contracts.map(item => this.record(item)) : [];
    if (existing) {
      const profileBase = profileApproved ? savedProposal : savedBase;
      const appliedEmployment = user.employmentHistory.find(item => item.userId === userId && item.sourceRequestId === existing!.id);
      const savedEmployee = profileApproved
        ? await this.appliedEmployeeReviewData(client as Prisma.TransactionClient, this.record(profileBase.employee), this.record(savedBase.employee), this.record(savedProposal.performance), appliedEmployment)
        : this.record(profileBase.employee);
      const sourceEmployment = profileApproved ? user.employmentHistory.find(item => item.sourceRequestId === existing!.id) : undefined;
      if (sourceEmployment && sourceEmployment.positionId === savedEmployee.positionId) {
        for (const field of ['position', 'jobFamily', 'jobFamilyId'] as const) savedEmployee[field] = sourceEmployment[field] ?? null;
      }
      const savedProfile = profileApproved ? this.appliedProfileReviewData(this.record(profileBase.profile)) : this.record(profileBase.profile);
      const profileKeys = [...new Set([...Object.keys(savedProfile), ...Object.keys(baseProfile)])]
        .filter(key => !['idNumberEncrypted', 'bankAccountEncrypted'].includes(key));
      const savedPerformance = { ...this.record((performanceApproved ? savedProposal : savedBase).performance) };
      if (performanceApproved) savedPerformance.managerId = await this.appliedPerformanceManagerId(client as Prisma.TransactionClient, savedPerformance);
      const profileExists = profileApproved && typeof savedBase.profileExists === 'boolean'
        ? savedBase.profileExists || Object.keys(savedProfile).length > 0 : savedBase.profileExists;
      if (!this.sameReviewRecord(savedEmployee, baseEmployee, Object.keys(savedEmployee).filter(key => key in baseEmployee))
        || ('profile' in profileBase && !this.sameReviewRecord(savedProfile, baseProfile, profileKeys))
        || (typeof profileExists === 'boolean' && profileExists !== (user.employeeProfile !== null))
        || (Array.isArray(profileBase.contracts) && !(profileApproved
          ? this.sameAppliedContractSet(profileBase.contracts.map(item => this.record(item)), baseContracts, originalContracts)
          : this.sameContractSet(profileBase.contracts.map(item => this.record(item)), baseContracts)))
        || !this.sameReviewRecord(savedPerformance, { managerId: user.directManagerId }, Object.keys(savedPerformance).filter(key => key === 'managerId'))) {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '正式档案已发生变化，请保留当前输入并重新核对最新档案' });
      }
    }
    if (recordStatus === 'submitted') {
      input = normalizeArchiveSubmission(input, { employee: baseEmployee, profile: baseProfile, contracts: baseContracts });
      const hasReferenceInput = ['jobGrade', 'jobGradeId', 'jobFamily', 'jobFamilyId', 'workLocation', 'workLocationId']
        .some(key => input.employee[key] != null && input.employee[key] !== '');
      const pending = user.employmentHistory.filter(item => item.sourceRequest?.requiresArrivalConfirmation && !item.sourceRequest.arrivalConfirmedAt);
      const formal = user.employmentHistory.filter(item => !pending.includes(item));
      const referenceEmployment = hasReferenceInput
        ? (user.status === UserStatus.pending_entry ? pending[0] : null) ?? selectEmploymentAt(formal, shanghaiBusinessDate()).current ?? formal[0]
        : employment;
      const formalReference = this.employeeReviewData(user, referenceEmployment);
      const referenceEmployee = { ...baseEmployee, ...input.employee };
      const referenceBase = await normalizeEmployeePosition(client as Prisma.TransactionClient, referenceEmployee, formalReference);
      await validatePersonnelReferences(client as Prisma.TransactionClient,
        { employee: referenceEmployee, profile: input.profile }, { employee: referenceBase, profile: baseProfile });
      for (const key of Object.keys(referenceEmployee)) {
        if (key in input.employee || ['positionId', 'position', 'jobFamily', 'jobFamilyId', 'jobGrade', 'jobGradeId', 'workLocation', 'workLocationId'].includes(key)) {
          input.employee[key] = referenceEmployee[key];
        }
      }
      assertValidContractChanges(input.contracts ?? baseContracts, baseContracts);
    }
    // An applied employment continues to reference the original request. Keep its
    // approved scope intact while a new revision becomes an editable draft.
    let priorRevision: Prisma.InputJsonValue | undefined;
    if (existing && (profileApproved || performanceApproved)) {
      const previous = existing;
      priorRevision = this.toJson([{ action: 'revise_applied_archive_change', sourceRequestId: previous.id,
        baseValue: previous.baseValue, ...this.record((this.revisionSnapshot(previous) as unknown[]).at(-1)) }]);
      await client.employeeDataChangeRequest.update({
        where: { id: previous.id, requestVersion: previous.requestVersion, updatedAt: previous.updatedAt },
        data: { archivedAt: new Date(), requestVersion: { increment: 1 }, revisionHistory: this.revisionSnapshot(previous),
          profileReviewStatus: profileApproved ? 'approved' : 'cancelled',
          performanceReviewStatus: performanceApproved ? 'approved' : 'cancelled' },
      });
      existing = null;
    }
    // Check the untouched formal baseline before applying this submission's direct changes.
    if (recordStatus === 'submitted') {
      await this.applyDirectProfileChanges(client, user, input, directApplied, directChanges);
      baseEmployee = this.employeeReviewData(user, employment);
      baseProfile = this.profileReviewData(user.employeeProfile);
    }
    const proposedEmployee: Record<string, unknown> = {
      ...baseEmployee,
      ...Object.fromEntries(Object.entries(input.employee).filter(([key]) => key in baseEmployee)),
      // 工号由入职/再入职流程生成，档案编辑不得改写当前或历史工号。
      employeeNo: baseEmployee.employeeNo,
    };
    // A legacy partially applied proposal may retain pre-normalization labels.
    // Preserve the formal value only for fields that were not edited again.
    if (profileApproved) {
      const previousEmployee = this.record(savedProposal.employee);
      for (const key of Object.keys(input.employee)) {
        if (key in baseEmployee && key in previousEmployee
          && this.sameReviewRecord(input.employee, previousEmployee, [key])) proposedEmployee[key] = baseEmployee[key];
      }
    }
    if (recordStatus === 'draft' && input.employee.positionId === null && baseEmployee.positionId != null) {
      proposedEmployee.position = null; proposedEmployee.jobFamily = null; proposedEmployee.jobFamilyId = null;
    }
    if (user.status === UserStatus.resigned && proposedEmployee.employeeStatus !== UserStatus.resigned) {
      throw new ConflictException('已离职员工请通过“办理再入职”生成新工号，不能直接修改为在职');
    }
    if (proposedEmployee.employeeStatus !== user.status
      && ([UserStatus.resigned, UserStatus.pending_entry] as UserStatus[]).some(status => status === user.status || status === proposedEmployee.employeeStatus)) {
      throw new ConflictException('入职、再入职和离职请通过入离职办理入口处理');
    }
    const safeInputProfile = { ...input.profile };
    for (const key of ['idNumberEncrypted', 'idNumberFingerprint', 'bankAccountEncrypted', 'bankAccountFingerprint',
      'idNumberConfigured', 'bankAccountConfigured']) delete safeInputProfile[key];
    const storedProfile = this.record(savedProposal.profile);
    const proposedProfile: Record<string, unknown> = { ...baseProfile, ...safeInputProfile };
    for (const key of ['idNumberEncrypted', 'idNumberFingerprint', 'bankAccountEncrypted', 'bankAccountFingerprint']) {
      if (storedProfile[key] != null) proposedProfile[key] = storedProfile[key];
    }
    this.applySensitiveReplacement(proposedProfile, input.profile, 'idNumber', 'idNumberEncrypted', 'idNumberFingerprint');
    this.applySensitiveReplacement(proposedProfile, input.profile, 'bankAccount', 'bankAccountEncrypted', 'bankAccountFingerprint');
    delete proposedProfile.idNumber;
    delete proposedProfile.bankAccount;
    let proposedContracts = input.contracts?.map((contract, index) => {
      this.assertContractMaterials(contract);
      return {
        ...contract,
        sequence: typeof contract.sequence === 'number' ? contract.sequence : index,
      };
    }) ?? baseContracts;
    if (profileApproved && this.sameAppliedContractSet(proposedContracts, baseContracts, originalContracts)) proposedContracts = baseContracts;
    if (input.employee.contractSubjectId === undefined) delete proposedEmployee.contractSubjectId;
    await this.normalizeSubjectPayload(client as Prisma.TransactionClient, { employee: proposedEmployee, contracts: proposedContracts },
      { employee: baseEmployee, contracts: baseContracts }, this.record(existing?.proposedValue));
    if (recordStatus === 'submitted') await this.validateSubjectPayload(client as Prisma.TransactionClient,
      { employee: proposedEmployee, contracts: proposedContracts }, { employee: baseEmployee, contracts: baseContracts });
    const proposedPerformance = {
      managerId: user.directManagerId,
      ...(input.performance && 'managerId' in input.performance ? { managerId: input.performance.managerId } : {}),
    };
    if (performanceApproved && this.sameReviewRecord(this.record(input.performance), this.record(savedProposal.performance))) {
      proposedPerformance.managerId = user.directManagerId;
    }
    const comparableEmployee = proposedEmployee;
    const comparableProfile = proposedProfile;
    const profileChanged = !this.sameReviewRecord(baseEmployee, comparableEmployee, [
      'employeeNo', 'name', 'phone', 'company', 'companyText', 'contractSubjectId', 'deptId', 'positionId', 'position', 'jobGrade', 'jobGradeId',
      'jobFamily', 'jobFamilyId', 'managerId', 'workLocation', 'workLocationId', 'employmentType', 'employeeStatus', 'entryDate',
      'plannedRegularDate', 'actualRegularDate', 'leaveDate', 'probationMonths',
    ])
      || !this.sameReviewRecord(baseProfile, comparableProfile, [...new Set([...Object.keys(baseProfile), ...Object.keys(comparableProfile)])]
        .filter(key => !['idNumberEncrypted', 'bankAccountEncrypted'].includes(key)))
      || !(profileApproved ? this.sameAppliedContractSet(proposedContracts, baseContracts, originalContracts) : this.sameContractSet(baseContracts, proposedContracts));
    const performanceManagerId = performanceApproved
      ? await this.appliedPerformanceManagerId(client as Prisma.TransactionClient, proposedPerformance) : proposedPerformance.managerId ?? null;
    const performanceChanged = performanceManagerId !== (user.directManagerId ?? null);
    const retainedBase = this.record(existing?.baseValue);
    if (existing && this.record(retainedBase.employee).contractSubjectId === undefined) {
      // The saved fields already passed the formal-baseline check above. An old
      // omitted reference must keep the current company through apply validation.
      retainedBase.employee = { ...this.record(retainedBase.employee), contractSubjectId: baseEmployee.contractSubjectId };
    }
    const data = {
      baseValue: existing
        ? this.toJson(this.baseValueWithDirectChanges(retainedBase, directChanges))
        : this.toJson({
        employee: baseEmployee,
        profile: baseProfile,
        profileExists: user.employeeProfile !== null,
        contracts: baseContracts,
        performance: { managerId: user.directManagerId },
      }),
      proposedValue: this.toJson(this.baseValueWithDirectChanges({
        ...(recordStatus === 'submitted' ? { referenceSnapshotVersion: 1 } : {}),
        employee: proposedEmployee,
        profile: proposedProfile,
        contracts: proposedContracts,
        performance: proposedPerformance,
      }, directChanges)),
      validationErrors: this.toJson([]),
      createdById: operator.id,
      rejectedReason: null,
    };
    if (!profileChanged && !performanceChanged) {
      if (directApplied.length === 0) {
        if (recordStatus !== 'draft') {
          throw new BadRequestException({
            code: ERROR_CODE.PARAM_INVALID,
            message: '未检测到实际变更，无需提交',
          });
        }
        if (!existing) return { request: null, directApplied };
        // Reverting a saved draft still needs to replace its previous proposal below.
      } else {
        // Complete the consumed draft so the next edit starts from the new formal baseline.
        let completed: { id: string; requestVersion: number } | null = null;
        if (existing) {
          completed = await client.employeeDataChangeRequest.update({
            where: { id: existing.id, requestVersion: existing.requestVersion, updatedAt: existing.updatedAt },
            data: {
              ...data,
              recordStatus: 'submitted',
              archivedAt: new Date(),
              profileReviewStatus: existing.profileReviewStatus === 'approved' ? 'approved' : 'not_required',
              performanceReviewStatus: existing.performanceReviewStatus === 'approved' ? 'approved' : 'not_required',
              requestVersion: { increment: 1 },
              revisionHistory: this.revisionSnapshot(existing),
            },
          });
        }
        return finish(null, completed);
      }
    }
    if (existing) {
      return finish(employeeDataChangeView(await client.employeeDataChangeRequest.update({
        where: { id: existing.id, requestVersion: existing.requestVersion, updatedAt: existing.updatedAt },
        data: {
          ...data,
          recordStatus,
          archivedAt: null,
          profileReviewStatus: existing.profileReviewStatus === 'approved' ? 'approved' : profileChanged ? 'pending' : 'not_required',
          performanceReviewStatus: existing.performanceReviewStatus === 'approved' ? 'approved' : performanceChanged ? 'pending' : 'not_required',
          requestVersion: { increment: 1 },
          revisionHistory: this.revisionSnapshot(existing),
        },
      })));
    }
    return finish(employeeDataChangeView(await client.employeeDataChangeRequest.create({
      data: {
        userId,
        employeeNo: user.employeeNo,
        employeeName: user.name,
        sourceType: 'manual_archive_change',
        recordStatus,
        ...(priorRevision ? { revisionHistory: priorRevision } : {}),
        ...data,
        profileReviewStatus: profileChanged ? 'pending' : 'not_required',
        performanceReviewStatus: performanceChanged ? 'pending' : 'not_required',
      },
    })));
  }

  async submitDepartmentAssignments(
    userIds: string[],
    departmentId: string,
    operator: AuthUser,
    expectUnassigned = false,
  ): Promise<{ submitted: number }> {
    if (!hasHrCapability(operator, 'employee_archive_edit')) throw new ForbiddenException('无权限编辑员工档案');
    const uniqueUserIds = [...new Set(userIds)];
    if (uniqueUserIds.length === 0 || uniqueUserIds.length > 100) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '每次请选择 1 至 100 名员工' });
    }
    return this.prisma.$transaction(async (tx) => {
      const department = await tx.department.findUnique({
        where: { id: departmentId },
        select: { id: true, isActive: true },
      });
      if (!department?.isActive) {
        throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '目标部门不存在或已停用' });
      }
      const users = await tx.user.findMany({
        where: { id: { in: uniqueUserIds }, deletedAt: null },
        select: { id: true, deptId: true },
      });
      if (users.length !== uniqueUserIds.length) {
        throw new BadRequestException({ code: ERROR_CODE.CONFLICT, message: '部分员工不存在或已停用，请刷新后重试' });
      }
      if (expectUnassigned && users.some(user => user.deptId !== null && user.deptId !== departmentId)) {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '有员工已归属其他部门，请刷新名单重新核对。' });
      }
      const changedUserIds = users.filter((user) => user.deptId !== departmentId).map((user) => user.id);
      if (changedUserIds.length === 0) return { submitted: 0, submittedRequestIds: [] as string[] };

      const pendingReviews = await tx.employeeDataChangeRequest.findMany({
        where: {
          userId: { in: changedUserIds },
          recordStatus: 'submitted',
          archivedAt: null,
          profileReviewStatus: 'pending',
        },
        select: { userId: true, employeeName: true },
      });
      if (pendingReviews.length > 0) {
        const names = pendingReviews.map((item) => item.employeeName).filter(Boolean).join('、');
        throw new ConflictException({
          code: ERROR_CODE.CONFLICT,
          message: `${names || '所选员工'}已有档案变更待审，请先处理后再批量调整`,
        });
      }

      const submittedRequestIds: string[] = [];
      for (const userId of changedUserIds) {
        const { request } = await this.persistArchiveChangeWithClient(tx, userId, {
          employee: { deptId: departmentId },
          profile: {},
        }, operator, 'submitted', false);
        if (request?.id) {
          await (this.reviews ?? new EmployeeDataReviewsService(this.prisma, this.onboarding)).applyArchiveChange(tx, request.id, operator);
          submittedRequestIds.push(request.id);
        }
      }
      return { submitted: changedUserIds.length, submittedRequestIds };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).then((result) => {
      const reviewOutcome = 'not_required' as const;
      return { submitted: result.submitted, reviewOutcome };
    }).catch(error => {
      if (this.record(error).code === 'P2034') {
        throw new ConflictException({ code: ERROR_CODE.CONFLICT, message: '归属更新冲突，整批未保存，请刷新名单重新核对。' });
      }
      throw error;
    });
  }

  async createEmploymentRecord(userId: string, input: CreateEmploymentRecordInput, operator: AuthUser) {
    if (!hasHrCapability(operator, 'employee_lifecycle_manage')) throw new ForbiddenException('无权限办理员工任职变更');
    return this.prisma.$transaction(async tx => {
    await assertCurrentModuleCapability(tx, operator, 'employee_lifecycle_manage');
    const user = await tx.user.findUnique({
      where: { id: userId, deletedAt: null, accountType: AccountType.employee },
      include: {
        employeeProfile: true,
        employmentHistory: {
          orderBy: { effectiveFrom: 'desc' },
          take: 1,
        },
      },
    });

    if (!user) {
      throw new NotFoundException({
        code: ERROR_CODE.NOT_FOUND,
        message: '员工不存在',
      });
    }
    this.assertEmployeeEditable(user);
    if (user.status === UserStatus.resigned && input.employeeStatus !== UserStatus.resigned
      && (!input.effectiveTo || input.effectiveTo >= shanghaiBusinessDate())) {
      throw new ConflictException('已离职员工请通过“办理再入职”建立新的任职');
    }

    assertManualEmploymentBoundary({ ...input, currentStatus: user.status });
    const effectiveFrom = input.changeType === 'resignation' && input.leaveDate ? nextBusinessDate(input.leaveDate) : input.effectiveFrom;
    const pendingEmploymentChange = await tx.employeeDataChangeRequest.findFirst({
      where: {
        userId,
        sourceType: 'manual_employment_change',
        recordStatus: 'submitted',
        archivedAt: null,
        cancelledAt: null,
        OR: [{ profileReviewStatus: { in: ['pending', 'applying'] } },
          { profileReviewStatus: 'approved', appliedAt: null, employmentRecords: { some: { effectiveFrom: { gt: shanghaiBusinessDate() } } } }],
      },
      select: { id: true },
    });
    if (pendingEmploymentChange) {
      throw new ConflictException({
        code: ERROR_CODE.CONFLICT,
        message: '该员工已有任职变更审核中，请先处理现有申请',
      });
    }

    const overlappingRecords = await tx.employmentRecord.findMany({
      where: {
        userId,
        effectiveFrom: { lte: input.effectiveTo ?? new Date('9999-12-31T00:00:00.000Z') },
        OR: [
          { effectiveTo: null },
          { effectiveTo: { gte: effectiveFrom } },
        ],
      },
      select: { id: true, effectiveFrom: true, effectiveTo: true },
    });
    const warnings = employmentWarnings(overlappingRecords, {
      id: 'pending',
      effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
    });

    const currentEmployment = user.employmentHistory[0] ?? null;
    const baseEmployee = this.employeeReviewData(user, currentEmployment);
    const proposedEmployee = {
      ...baseEmployee,
      company: input.company === undefined ? baseEmployee.company : input.company,
      ...(input.contractSubjectId !== undefined ? { contractSubjectId: input.contractSubjectId } : {}),
      deptId: input.deptId ?? null,
      positionId: input.positionId === undefined ? baseEmployee.positionId : input.positionId,
      position: input.position !== undefined ? input.position : baseEmployee.position,
      jobGrade: input.jobGrade !== undefined ? input.jobGrade : baseEmployee.jobGrade,
      jobFamily: input.jobFamily === undefined ? baseEmployee.jobFamily : input.jobFamily,
      jobFamilyId: input.jobFamilyId === undefined ? baseEmployee.jobFamilyId : input.jobFamilyId,
      jobGradeId: input.jobGradeId === undefined ? baseEmployee.jobGradeId : input.jobGradeId,
      workLocationId: input.workLocationId === undefined ? baseEmployee.workLocationId : input.workLocationId,
      managerId: input.directManagerId ?? null,
      workLocation: input.workLocation === undefined ? baseEmployee.workLocation : input.workLocation,
      employmentType: input.employmentType,
      employeeStatus: input.employeeStatus,
      entryDate: input.entryDate ?? user.entryDate ?? null,
      plannedRegularDate: input.plannedRegularDate ?? null,
      actualRegularDate: input.actualRegularDate ?? null,
      leaveDate: input.leaveDate ?? null,
      ...(input.changeType === 'resignation' ? { lastWorkingDate: input.lastWorkingDate } : {}),
      probationMonths: input.probationMonths ?? null,
      effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
      changeType: input.changeType,
      reason: input.reason ?? null,
    };
    if (input.contractSubjectId === undefined) delete proposedEmployee.contractSubjectId;
    await normalizeContractSubject(tx, proposedEmployee as Record<string, unknown>, baseEmployee, 'companyText');
    await validateContractSubject(tx, proposedEmployee as Record<string, unknown>, baseEmployee, 'companyText');
    const referenceBase = await normalizeEmployeePosition(tx, proposedEmployee, baseEmployee);
    await validatePersonnelReferences(tx, { employee: proposedEmployee }, { employee: referenceBase });
    const profile = this.profileReviewData(user.employeeProfile);
    const view = employeeDataChangeView(await tx.employeeDataChangeRequest.create({
      data: {
        userId,
        employeeNo: user.employeeNo,
        employeeName: user.name,
        sourceType: 'manual_employment_change',
        recordStatus: 'submitted',
        sourceBatchId: input.sourceBatchId ?? null,
        baseValue: this.toJson({
          employee: baseEmployee,
          profile,
          profileExists: user.employeeProfile !== null,
          performance: { managerId: user.directManagerId },
        }),
        proposedValue: this.toJson({
          referenceSnapshotVersion: 1,
          employee: proposedEmployee,
          profile,
          contracts: [],
          performance: { managerId: user.directManagerId },
        }),
        profileReviewStatus: 'pending',
        performanceReviewStatus: 'not_required',
        validationErrors: this.toJson([]),
        validationWarnings: this.toJson(warnings),
        createdById: operator.id,
      },
      include: {
        createdBy: { select: { id: true, name: true, sysRole: true } },
        profileReviewedBy: { select: { id: true, name: true } },
      },
    }));
    return { ...view, reviewOutcome: 'pending' as const };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async reviseResignationDates(id: string, input: ReviseEmployeeResignationDatesDto, operator: AuthUser) {
    if (!hasHrCapability(operator, 'employee_lifecycle_manage')) throw new ForbiddenException('无权限办理员工离职');
    try {
      return await this.prisma.$transaction(async tx => {
        await assertCurrentModuleCapability(tx, operator, 'employee_lifecycle_manage');
        const request = await tx.employeeDataChangeRequest.findUnique({ where: { id } });
        const proposed = this.record(request?.proposedValue);
        const employee = this.record(proposed.employee);
        if (!request?.userId || request.sourceType !== 'manual_employment_change' || employee.changeType !== 'resignation') {
          throw new NotFoundException('离职申请不存在');
        }
        if (request.requestVersion !== input.requestVersion || request.recordStatus !== 'submitted' || request.archivedAt
          || request.cancelledAt || request.appliedAt || request.profileReviewStatus !== 'pending') {
          throw new ConflictException('离职申请已处理或版本有变化，请刷新后核对');
        }
        if (resignationDay(employee.lastWorkingDate)) {
          throw new ConflictException('离职申请已在审核中，请先撤回或由审核人退回后再修改日期');
        }
        const user = await tx.user.findFirst({ where: { id: request.userId, accountType: AccountType.employee, deletedAt: null, archivedAt: null },
          select: { employeeNo: true, status: true } });
        if (!user || user.employeeNo !== request.employeeNo || !CURRENT_WORKER_STATUSES.some(status => status === user.status)) {
          throw new ConflictException('当前任职已变化，请核对后重新办理离职');
        }
        const effectiveTo = resignationDay(employee.effectiveTo);
        const today = shanghaiBusinessDate();
        if (effectiveTo && effectiveTo < today) throw new ConflictException('历史离职资料不能通过当前任期补录');
        assertManualEmploymentBoundary({ employeeStatus: employee.employeeStatus as UserStatus, currentStatus: user.status,
          changeType: 'resignation', lastWorkingDate: input.lastWorkingDate, leaveDate: input.leaveDate, effectiveTo });
        const other = await tx.employeeDataChangeRequest.findFirst({ where: {
          ...this.currentResignationReviewWhere(request.userId, request.employeeNo), id: { not: id },
          profileReviewStatus: { in: ['pending', 'applying', 'approved'] },
        }, select: { id: true } });
        if (other) throw new ConflictException('当前任期已有其他离职申请，请先处理原单');
        const effectiveFrom = nextBusinessDate(input.leaveDate);
        const dates = { lastWorkingDate: input.lastWorkingDate, leaveDate: input.leaveDate, effectiveFrom };
        const revised = await tx.employeeDataChangeRequest.update({
          where: { id, requestVersion: request.requestVersion, updatedAt: request.updatedAt,
            profileReviewStatus: request.profileReviewStatus, cancelledAt: null, archivedAt: null, appliedAt: null },
          data: { proposedValue: this.toJson({ ...proposed, employee: { ...employee, ...dates } }),
            profileReviewStatus: 'pending', profileReviewedById: null, profileReviewedAt: null, rejectedReason: null,
            requestVersion: { increment: 1 }, revisionHistory: this.revisionSnapshot(request) },
        });
        await tx.auditLog.create({ data: { userId: operator.id, action: 'revise_employee_resignation_dates',
          entityType: 'employee_data_change_request', entityId: id,
          oldValue: this.toJson(this.pickFields(employee, ['lastWorkingDate', 'leaveDate', 'effectiveFrom'])),
          newValue: this.toJson({ ...dates, requestVersion: revised.requestVersion }),
        } });
        return { ...employeeDataChangeView(revised), reviewOutcome: 'pending' as const };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (['P2025', 'P2034'].includes(String(this.record(error).code))) {
        throw new ConflictException('离职申请已由其他人修改，请刷新后核对');
      }
      throw error;
    }
  }

  async bindDingtalkIdentity(_userId: string, _input: BindDingtalkIdentityInput, _operator: AuthUser) {
    throw new BadRequestException('请在人员设置的员工账号中查找钉钉成员，核验后关联并开通；不再接受原始身份编号');
  }

  async setDingtalkIdentityEnabled(_userId: string, _enabled: boolean, _reason: string | null, _operator: AuthUser) {
    throw new BadRequestException('请在人员设置的账号使用管理中办理开通或暂停，钉钉关联本身保持不变');
  }
  private assertEmployeeEditable(user: { archivedAt?: Date | null }) {
    if (user.archivedAt) {
      throw new BadRequestException({
        code: ERROR_CODE.CONFLICT,
        message: '员工档案已归档，只能查看',
      });
    }
  }

  private archiveVersion(user: Record<string, any>): string {
    // Version only persisted record identities and timestamps; never hash personal field values.
    const version = (record: Record<string, any> | null | undefined) => record
      ? [record.id ?? null, record.updatedAt ?? null] : null;
    const versions = (records: Record<string, any>[]) => records.map(version)
      .sort((a, b) => String(a![0]).localeCompare(String(b![0])));
    return createHash('sha256').update(JSON.stringify({ user: version(user), profile: version(user.employeeProfile),
      employments: versions(user.employmentHistory ?? []),
      contracts: versions((user.employeeContracts ?? []).filter(contract => contract.isActive !== false)),
      managerId: user.directManagerId ?? user.directManager?.id ?? null,
    })).digest('hex');
  }

  private employeeReviewData(
    user: Record<string, any>,
    employment: Record<string, any> | null,
    phoneOverride?: string | null,
  ): Record<string, unknown> {
    return {
      employeeNo: user.employeeNo,
      name: user.name,
      phone: phoneOverride !== undefined ? phoneOverride : user.phone,
      company: employment?.company ?? null,
      companyText: employment?.companyText ?? null,
      contractSubjectId: employment?.contractSubjectId ?? null,
      deptId: user.deptId ?? employment?.deptId ?? null,
      positionId: user.positionId ?? employment?.positionId ?? null,
      position: user.position ?? employment?.position ?? null,
      jobGrade: employment?.jobGrade ?? null,
      jobGradeId: employment?.jobGradeId ?? null,
      jobFamily: employment?.jobFamily ?? null,
      jobFamilyId: employment?.jobFamilyId ?? null,
      managerId: employment?.directManagerId ?? null,
      workLocation: employment?.workLocation ?? null,
      workLocationId: employment?.workLocationId ?? null,
      employmentType: user.employmentType ?? employment?.employmentType ?? EmploymentType.full_time,
      employeeStatus: user.status ?? employment?.employeeStatus ?? UserStatus.active,
      entryDate: user.entryDate ?? employment?.entryDate ?? null,
      plannedRegularDate: user.plannedRegularDate ?? employment?.plannedRegularDate ?? null,
      actualRegularDate: user.actualRegularDate ?? employment?.actualRegularDate ?? null,
      leaveDate: user.leaveDate ?? employment?.leaveDate ?? null,
      lastWorkingDate: employment?.lastWorkingDate ?? null,
      probationMonths: employment?.probationMonths ?? null,
    };
  }

  private profileReviewData(profile: Record<string, unknown> | null | undefined): Record<string, unknown> {
    if (!profile) return {};
    return Object.fromEntries(
      Object.entries(profile).filter(([key]) => !['id', 'userId', 'createdAt', 'updatedAt'].includes(key)),
    );
  }

  /**
   * 免审个人信息字段直改：写入正式档案、记审计日志，并同步刷新该员工其他在审申请的
   * base 快照中被直改的字段，避免审批时把本次直改误判为“正式档案已发生变化”。
   * 仅提交（recordStatus='submitted'）时执行；保存草稿不触碰正式数据。
   */
  private async applyDirectProfileChanges(
    client: Pick<Prisma.TransactionClient, 'user' | 'employeeProfile' | 'auditLog' | 'employeeDataChangeRequest'>,
    user: { id: string; phone: string | null; employeeProfile: Record<string, unknown> | null },
    input: SubmitEmployeeArchiveDraftDto,
    directApplied: string[],
    directChanges: Record<string, unknown>,
  ): Promise<void> {
    const profile = (user.employeeProfile ?? {}) as Record<string, unknown>;
    const dateFields = new Set(['birthDate', 'graduationDate']);
    const normalizedInput: Record<string, unknown> = {};
    for (const key of DIRECT_APPLY_PROFILE_FIELDS) {
      if (!(key in input.profile)) continue;
      let next = (input.profile as Record<string, unknown>)[key];
      // 与审核生效路径（profileUpdate/nullableString/nullableDate）保持一致的归一化。
      if (key === 'phone') next = this.directApplyString(next);
      if (dateFields.has(key)) {
        const parsed = this.directApplyDate(next);
        if (next != null && next !== '' && !parsed) {
          throw new BadRequestException({
            code: ERROR_CODE.PARAM_INVALID,
            message: `${DIRECT_APPLY_PROFILE_FIELD_LABELS[key as DirectApplyProfileField]}格式无效，请按 YYYY-MM-DD 填写或清空`,
          });
        }
        next = parsed;
      }
      normalizedInput[key] = next ?? null;
      if (this.comparableReviewValue(profile[key] ?? null, key) === this.comparableReviewValue(next ?? null, key)) continue;
      directChanges[key] = next ?? null;
    }
    // 无论是否产生实际直改，都把免审字段的归一化值写回输入，避免原始值（如带空格手机号）进入审核差异。
    for (const [key, value] of Object.entries(normalizedInput)) {
      (input.profile as Record<string, unknown>)[key] = value;
      if (key === 'phone' && input.employee) input.employee.phone = value;
    }
    // 兼容仅通过 employee 段提交手机号的调用方：前端两个段都会带手机号，此处兜底合并。
    if (!('phone' in directChanges) && input.employee && 'phone' in input.employee) {
      const next = this.directApplyString(input.employee.phone);
      if (this.comparableReviewValue(user.phone, 'phone') !== this.comparableReviewValue(next, 'phone')) {
        directChanges.phone = next;
      }
    }
    if (Object.keys(directChanges).length === 0) return;

    if ('phone' in directChanges) {
      const phone = directChanges.phone as string | null;
      await client.user.update({ where: { id: user.id }, data: { phone } });
      user.phone = phone;
    }
    await client.employeeProfile.upsert({
      where: { userId: user.id },
      create: { userId: user.id, ...directChanges } as Prisma.EmployeeProfileUncheckedCreateInput,
      update: directChanges,
    });
    user.employeeProfile = { ...profile, ...directChanges };

    const pendingRequests = await client.employeeDataChangeRequest.findMany({
      where: {
        userId: user.id,
        recordStatus: 'submitted',
        archivedAt: null,
        OR: [
          { profileReviewStatus: { in: ['pending', 'applying'] } },
          { performanceReviewStatus: { in: ['pending', 'applying'] } },
        ],
      },
    });
    for (const pending of pendingRequests) {
      if (pending.id === input.draftId) continue;
      const base = this.record(pending.baseValue);
      const proposed = this.record(pending.proposedValue);
      for (const [key, value] of Object.entries(directChanges)) {
        for (const section of key === 'phone' ? ['employee', 'profile'] : ['profile']) {
          const before = this.record(base[section]);
          const after = this.record(proposed[section]);
          if (key in after && this.comparableReviewValue(after[key], key) !== this.comparableReviewValue(before[key], key)
            && this.comparableReviewValue(after[key], key) !== this.comparableReviewValue(value, key)) {
            throw new ConflictException('已有待审申请修改了相同个人信息，请先处理原申请后重试');
          }
        }
      }
      await client.employeeDataChangeRequest.update({
        where: { id: pending.id, requestVersion: pending.requestVersion, updatedAt: pending.updatedAt },
        data: {
          baseValue: this.toJson(this.baseValueWithDirectChanges(pending.baseValue, directChanges)),
          proposedValue: this.toJson(this.baseValueWithDirectChanges(pending.proposedValue, directChanges)),
          requestVersion: { increment: 1 },
          revisionHistory: this.toJson([...(Array.isArray(pending.revisionHistory) ? pending.revisionHistory : []), {
            version: pending.requestVersion, baseValue: pending.baseValue, proposedValue: pending.proposedValue,
            rejectedReason: pending.rejectedReason,
            reason: 'personal_info_direct_update', updatedAt: pending.updatedAt,
          }]),
        },
      });
    }

    const changedKeys = Object.keys(directChanges);
    directApplied.push(...new Set(changedKeys.map(key => DIRECT_APPLY_PROFILE_FIELD_LABELS[key as DirectApplyProfileField] ?? key)));
  }

  /** 把免审直改后的字段值回填进审核单 base 快照，保持审批基准与正式档案一致。 */
  private baseValueWithDirectChanges(baseValue: unknown, changes: Record<string, unknown>): Record<string, unknown> {
    const base = { ...this.record(baseValue) };
    if (Object.keys(changes).length === 0) return base;
    if ('profileExists' in base) base.profileExists = true;
    if (Object.keys(this.record(base.profile)).length > 0 || base.profile !== undefined) {
      base.profile = { ...this.record(base.profile), ...changes };
    }
    if ('phone' in changes) {
      const employee = this.record(base.employee);
      if (Object.keys(employee).length > 0 || base.employee !== undefined) {
        employee.phone = changes.phone;
        base.employee = employee;
      }
    }
    return base;
  }

  private auditDisplayValue(value: unknown, key: string): unknown {
    if (value == null || value === '') return null;
    if (['phone', 'emergencyContactPhone'].includes(key)) {
      const text = String(value);
      return /^\d{11}$/.test(text) ? `${text.slice(0, 3)}****${text.slice(-4)}` : '[redacted]';
    }
    if (['idAddress', 'currentAddress', 'emergencyContactName'].includes(key)) return '[redacted]';
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    return JSON.stringify(value);
  }

  private directApplyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private directApplyDate(value: unknown): Date | null {
    if (value == null || value === '') return null;
    if (value instanceof Date && Number.isNaN(value.getTime())) return null;
    const text = value instanceof Date ? value.toISOString() : String(value);
    if (!/^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.000)?Z)?$/.test(text)) return null;
    const day = text.slice(0, 10);
    const date = new Date(`${day}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day ? date : null;
  }

  private contractReviewData(contract: object): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(contract).filter(([key]) => ![
        'userId', 'createdAt', 'updatedAt', 'sourceBatchId', 'createdById', 'isActive', 'endedAt', 'attachmentRef',
      ].includes(key)),
    );
  }

  private sameReviewRecord(
    left: Record<string, unknown>,
    right: Record<string, unknown>,
    selectedKeys?: string[],
  ): boolean {
    const ignoredKeys = new Set(['idNumber', 'bankAccount']);
    const keys = selectedKeys ?? [...new Set([...Object.keys(left), ...Object.keys(right)])];
    return keys
      .filter((key) => !ignoredKeys.has(key))
      .every((key) => this.comparableReviewValue(left[key], key) === this.comparableReviewValue(right[key], key));
  }

  private nullableAppliedDate(value: unknown): Date | null {
    if (value == null || value === '') return null;
    const date = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  private appliedProfileReviewData(profile: Record<string, unknown>): Record<string, unknown> {
    const applied = { ...profile };
    for (const key of ['birthDate', 'graduationDate', 'socialSecurityStartDate', 'housingFundStartDate']) {
      if (key in applied) applied[key] = this.nullableAppliedDate(applied[key]);
    }
    return applied;
  }

  private async appliedPerformanceManagerId(_client: Prisma.TransactionClient, performance: Record<string, unknown>): Promise<string | null> {
    return typeof performance.managerId === 'string' ? performance.managerId : null;
  }

  private async appliedEmployeeReviewData(client: Prisma.TransactionClient, employee: Record<string, unknown>,
    previous: Record<string, unknown>, performance: Record<string, unknown>,
    appliedEmployment?: Pick<EmploymentRecord, 'positionId' | 'position' | 'jobFamily' | 'jobFamilyId'>): Promise<Record<string, unknown>> {
    const comparable = (value: unknown) => value == null || value === '' ? 'null' : value instanceof Date ? value.toISOString() : String(value);
    const writesEmployment = ['company', 'companyText', 'contractSubjectId', 'deptId', 'positionId', 'position', 'jobGrade', 'jobGradeId', 'jobFamily', 'jobFamilyId',
      'managerId', 'managerName', 'workLocation', 'workLocationId', 'employmentType', 'employeeStatus', 'entryDate', 'plannedRegularDate', 'actualRegularDate', 'leaveDate', 'probationMonths']
      .some(key => comparable(previous[key]) !== comparable(employee[key]));
    const employmentOnly = new Set(['company', 'companyText', 'contractSubjectId', 'jobGrade', 'jobGradeId', 'jobFamily', 'jobFamilyId', 'managerId', 'workLocation', 'workLocationId', 'probationMonths']);
    const applied = { ...employee };
    for (const key of ['name', 'employeeNo', 'phone', 'deptId', 'positionId', 'position', 'jobGrade', 'jobGradeId', 'jobFamily', 'jobFamilyId', 'managerId', 'workLocation', 'workLocationId', 'companyText', 'contractSubjectId']) {
      if (key in applied && (writesEmployment || !employmentOnly.has(key))) applied[key] = this.nullableString(applied[key]);
    }
    for (const [key, options, fallback] of [
      ['employmentType', Object.values(EmploymentType), EmploymentType.full_time],
      ['employeeStatus', Object.values(UserStatus), UserStatus.active],
    ] as const) {
      if (key in applied && (writesEmployment || !employmentOnly.has(key)) && !options.includes(applied[key] as never)) applied[key] = fallback;
    }
    for (const key of ['entryDate', 'plannedRegularDate', 'actualRegularDate', 'leaveDate']) {
      if (key in applied) applied[key] = this.nullableAppliedDate(applied[key]);
    }
    if (writesEmployment && 'probationMonths' in applied && typeof applied.probationMonths !== 'number') applied.probationMonths = null;
    if (applied.positionId) {
      // Only this request's persisted employment proves what approval actually applied.
      const changedPosition = ['positionId', 'position', 'jobFamily', 'jobFamilyId']
        .some(key => this.nullableString(employee[key]) !== this.nullableString(previous[key]));
      if ((writesEmployment && changedPosition && !appliedEmployment)
        || (appliedEmployment && appliedEmployment.positionId !== applied.positionId)) {
        throw new ConflictException('已通过档案的岗位已变化，请重新核对最新档案');
      }
      if (appliedEmployment) {
        applied.position = appliedEmployment.position;
        if (writesEmployment) {
          applied.jobFamily = appliedEmployment.jobFamily;
          applied.jobFamilyId = appliedEmployment.jobFamilyId ?? null;
        }
      }
    }
    if (writesEmployment && employee.contractSubjectId === undefined && 'contractSubjectId' in previous) applied.contractSubjectId = previous.contractSubjectId;
    if (writesEmployment && (employee.companyText === undefined || (employee.contractSubjectId === undefined && previous.contractSubjectId))) {
      applied.companyText = this.nullableString(previous.companyText);
    }
    return applied;
  }

  private sameAppliedContractSet(proposed: Record<string, unknown>[], current: Record<string, unknown>[], previous: Record<string, unknown>[]): boolean {
    if (proposed.length !== current.length) return false;
    const remaining = [...current];
    return proposed.every((contract, index) => {
      const id = this.nullableString(contract.id);
      const contractType = this.nullableString(contract.kind ?? contract.contractType) ?? 'contract';
      const sequence = typeof contract.sequence === 'number' ? contract.sequence : index;
      const matches = remaining.filter(item => id ? item.id === id : item.contractType === contractType && item.sequence === sequence);
      if (matches.length !== 1) return false;
      const applied = matches[0];
      const prior = id ? previous.find(item => item.id === id) : undefined;
      remaining.splice(remaining.indexOf(applied), 1);
      const normalized = { ...contract, id: applied.id, contractType, sequence,
        effectiveFrom: id && contract.effectiveFrom !== undefined ? contract.effectiveFrom : contract.effectiveFrom ?? contract.signedAt,
        termType: this.nullableString(contract.termText ?? contract.termType),
      };
      for (const key of ['name', 'signingCompany', 'originalCompany', 'newCompany', 'confidentialityAgreement', 'nonCompeteAgreement', 'portraitAgreement']) {
        normalized[key] = this.nullableString(contract[key]);
      }
      if (contract.contractSubjectId === undefined && prior) normalized['contractSubjectId'] = prior.contractSubjectId;
      if (prior?.contractSubjectId && (contract.contractSubjectId === undefined || contract.contractSubjectId === prior.contractSubjectId)) {
        normalized['signingCompany'] = prior.signingCompany ?? null;
      }
      return this.sameContractSet([normalized], [applied]);
    });
  }

  private sameContractSet(
    left: Record<string, unknown>[],
    right: Record<string, unknown>[],
  ): boolean {
    const normalize = (contract: Record<string, unknown>) => ({
      id: contract.id ?? null,
      contractType: contract.contractType ?? contract.kind ?? 'contract',
      sequence: contract.sequence ?? 0,
      name: contract.name ?? null,
      signingCompany: contract.signingCompany ?? null,
      contractSubjectId: contract.contractSubjectId ?? null,
      signedAt: this.comparableReviewValue(contract.signedAt, 'signedAt'),
      effectiveFrom: this.comparableReviewValue(contract.effectiveFrom, 'effectiveFrom'),
      expiresAt: this.comparableReviewValue(contract.expiresAt, 'expiresAt'),
      termType: contract.termType ?? contract.termText ?? null,
      originalCompany: contract.originalCompany ?? null,
      newCompany: contract.newCompany ?? null,
      confidentialityAgreement: contract.confidentialityAgreement ?? null,
      nonCompeteAgreement: contract.nonCompeteAgreement ?? null,
      portraitAgreement: contract.portraitAgreement ?? null,
      images: Array.isArray(contract.images) ? contract.images : [],
      attachments: Array.isArray(contract.attachments) ? contract.attachments : [],
    });
    const sortKey = (contract: ReturnType<typeof normalize>) => String(
      contract.id ?? `${contract.contractType}:${contract.sequence}`,
    );
    const normalizedLeft = left.map(normalize).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const normalizedRight = right.map(normalize).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    return JSON.stringify(normalizedLeft) === JSON.stringify(normalizedRight);
  }

  private comparableReviewValue(value: unknown, key: string): string {
    if (value === undefined || value === null || value === '') return 'null';
    if ([
      'entryDate', 'plannedRegularDate', 'actualRegularDate', 'leaveDate', 'lastWorkingDate', 'birthDate', 'graduationDate',
      'socialSecurityStartDate', 'housingFundStartDate', 'signedAt', 'effectiveFrom', 'expiresAt',
    ].includes(key)) {
      const date = value instanceof Date ? value : new Date(String(value));
      return Number.isNaN(date.getTime()) ? String(value) : date.toISOString().slice(0, 10);
    }
    if (Buffer.isBuffer(value)) return value.toString('base64');
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }

  private assertContractMaterials(contract: Record<string, unknown>): void {
    const images = this.materialList(contract.images, '合同图片');
    const attachments = this.materialList(contract.attachments, '合同附件');
    if (images.length > CONTRACT_IMAGE_MAX_COUNT) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '每份合同最多上传 5 张图片' });
    }
    if (attachments.length > CONTRACT_ATTACHMENT_MAX_COUNT) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '每份合同最多上传 10 个附件' });
    }
    images.forEach((material) => this.assertContractMaterial(
      material,
      CONTRACT_IMAGE_MAX_SIZE,
      CONTRACT_IMAGE_MIME_TYPES,
      CONTRACT_IMAGE_EXTENSIONS,
      'employee-contracts/images/',
      '合同图片单张不能超过 2MB',
      '合同图片仅支持 JPG、PNG、WEBP',
    ));
    attachments.forEach((material) => this.assertContractMaterial(
      material,
      CONTRACT_ATTACHMENT_MAX_SIZE,
      CONTRACT_ATTACHMENT_MIME_TYPES,
      CONTRACT_ATTACHMENT_EXTENSIONS,
      'employee-contracts/attachments/',
      '合同附件单个不能超过 10MB',
      '合同附件仅支持 PDF、DOC、DOCX、XLS、XLSX',
    ));
  }

  private materialList(value: unknown, label: string): Record<string, unknown>[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: `${label}格式不正确` });
    }
    return value as Record<string, unknown>[];
  }

  private assertContractMaterial(
    material: Record<string, unknown>,
    maxSize: number,
    allowedMimeTypes: Set<string>,
    allowedExtensions: Set<string>,
    requiredObjectPrefix: string,
    sizeMessage: string,
    typeMessage: string,
  ): void {
    if (!material || typeof material !== 'object'
      || typeof material.name !== 'string'
      || typeof material.url !== 'string'
      || typeof material.size !== 'number'
      || typeof material.mimeType !== 'string') {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '合同材料信息不完整' });
    }
    if (material.size > maxSize) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: sizeMessage });
    }
    const name = material.name.toLowerCase();
    const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
    if (!allowedMimeTypes.has(material.mimeType) || !allowedExtensions.has(extension)) {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: typeMessage });
    }
    try {
      const parsed = new URL(material.url, 'https://hrm.internal');
      const key = parsed.searchParams.get('key') ?? '';
      if (!material.url.startsWith('/storage/download?key=')
        || parsed.pathname !== '/storage/download'
        || !key.startsWith(requiredObjectPrefix)
        || key.includes('..')
        || key.includes('\\')) {
        throw new Error('invalid contract object key');
      }
    } catch {
      throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: '合同材料必须通过系统合同专用入口安全上传' });
    }
  }

  private applySensitiveReplacement(
    target: Record<string, unknown>,
    input: Record<string, unknown>,
    inputKey: string,
    encryptedKey: string,
    fingerprintKey: string,
  ) {
    if (typeof input[inputKey] !== 'string' || !input[inputKey].trim()) return;
    const secured = this.encryptAndFingerprint(input[inputKey].trim());
    target[encryptedKey] = secured.encrypted;
    target[fingerprintKey] = secured.fingerprint;
  }

  private encryptAndFingerprint(value: string): { encrypted: Buffer; fingerprint: string } {
    const secret = this.config?.get<string>('EMPLOYEE_ARCHIVE_ENCRYPTION_KEY')
      ?? this.config?.get<string>('JWT_SECRET');
    if (!secret) {
      throw new BadRequestException({ code: ERROR_CODE.INTERNAL, message: '员工档案加密配置缺失' });
    }
    const key = createHash('sha256').update(`employee-archive:${secret}`).digest();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      encrypted: Buffer.concat([Buffer.from([1]), iv, tag, ciphertext]),
      fingerprint: createHmac('sha256', key).update(value.toUpperCase()).digest('hex'),
    };
  }

  private record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
  }

  private nullableString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private toJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }
}
