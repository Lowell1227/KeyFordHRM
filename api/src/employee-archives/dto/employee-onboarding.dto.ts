import { PreserveInvalidCalendarDay } from './onboarding-calendar-date.transform';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  Matches,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { CompanyCode, EmploymentType, UserStatus } from '@prisma/client';

export class ContractReferenceDto {
  @IsString() @MaxLength(100) kind!: string;
  @IsString() @MaxLength(500) reference!: string;
}

export class EmployeeReentryFieldsDto {
  @ValidateIf((_, value) => value !== undefined) @IsIn(['auto', 'manual']) plannedRegularDateMode?: 'auto' | 'manual';
  @IsOptional() @IsUUID('4') talentCandidateId?: string;
  @IsOptional() @IsUUID('4') talentApplicationId?: string;
  @IsOptional() @IsUUID('4') contractSubjectId?: string | null;
  @IsOptional() @IsString() @MaxLength(150) companyText?: string | null;
  @IsOptional()
  @IsIn(Object.values(CompanyCode)) company?: CompanyCode | null;
  @IsOptional() @IsUUID('4') deptId?: string | null;
  @IsOptional() @IsUUID('4') positionId?: string | null;
  @IsOptional() @IsString() @MaxLength(100) position?: string | null;
  @IsOptional() @IsString() @MaxLength(100) jobFamily?: string | null;
  @IsOptional() @IsUUID('4') jobFamilyId?: string | null;
  @IsOptional()
  @IsUUID(undefined, { message: '花名册直属主管信息无效，请重新选择' })
  rosterManagerId?: string | null;
  @IsOptional()
  @IsUUID(undefined, { message: '绩效直属上级信息无效，请重新选择' })
  performanceManagerId?: string | null;
  @Type(() => Date) @PreserveInvalidCalendarDay() @IsDate() effectiveDate!: Date;
  @IsOptional() @Type(() => Date) @IsDate() effectiveTo?: Date | null;
  @IsIn([UserStatus.active, UserStatus.probation]) employeeStatus!: UserStatus;
  @IsIn(Object.values(EmploymentType)) employmentType!: EmploymentType;
  @IsOptional() @Type(() => Date) @PreserveInvalidCalendarDay() @IsDate() plannedRegularDate?: Date | null;
  @IsOptional() @IsInt() @Min(0) @Max(60) probationMonths?: number | null;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ContractReferenceDto)
  contractReferences?: ContractReferenceDto[];
}

export class CreateEmployeeReentryDto extends EmployeeReentryFieldsDto {
  @IsOptional() @IsString() @MaxLength(40) sourceSystem?: string;
  @IsOptional() @IsString() @MaxLength(100) sourceReference?: string;
}

export class ReviseEmployeeReentryDto extends EmployeeReentryFieldsDto {
  @IsOptional() @IsBoolean() performanceOnly?: boolean;
  @ValidateIf((_, value) => value !== undefined) @IsInt() @Min(1) expectedRequestVersion?: number;
  @ValidateIf((input) => input.performanceOnly !== true && input.company != null) company?: CompanyCode | null;
  @ValidateIf((input) => input.performanceOnly !== true) effectiveDate!: Date;
  @ValidateIf((input) => input.performanceOnly !== true) employeeStatus!: UserStatus;
  @ValidateIf((input) => input.performanceOnly !== true) employmentType!: EmploymentType;
}

export class CancelEmployeeReentryDto {
  @IsString() @MaxLength(500) reason!: string;
}

export class ConfirmEmployeeArrivalDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) arrivalDate!: string;
  @IsInt() @Min(1) requestVersion!: number;
}

export class ReviseEmployeeArrivalDateDto extends ConfirmEmployeeArrivalDto {
  @ValidateIf((_, value) => value !== undefined) @IsIn(['auto', 'manual']) plannedRegularDateMode?: 'auto' | 'manual';
}

export class IdentitySnapshotDto {
  @IsString() @MaxLength(50) name!: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsString() @MaxLength(100) email?: string;
  @IsOptional() @IsString() @MaxLength(30) idNumber?: string;
}

export class EmployeeIdentityLookupDto {
  @IsOptional() @IsUUID('4') excludeRequestId?: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsString() @MaxLength(30) idNumber?: string;
}

export type EmployeeIdentityCandidate = {
  requestId?: string;
  id: string;
  maskedName: string;
  currentEmployeeNo: string | null;
  matchedHistoricalEmployeeNo: string | null;
  status: 'active' | 'probation' | 'pending_entry' | 'resigned';
  archived: boolean;
  departmentName: string | null;
  matchBasis: 'id_number' | 'phone';
  nextAction: 'reentry' | 'view_profile' | 'edit_profile' | 'view_onboarding' | 'confirm_phone' | 'view_application';
};

export type EmployeeIdentityLookupResult = {
  outcome: 'none' | 'phone_candidates' | 'identity_match' | 'conflict';
  candidates: EmployeeIdentityCandidate[];
};

export class CreateOnboardingIntakeDto extends EmployeeReentryFieldsDto {
  @IsString() @MaxLength(40) sourceSystem!: string;
  @IsString() @MaxLength(100) sourceReference!: string;
  @IsIn(['new_hire', 'reentry']) intakeType!: 'new_hire' | 'reentry';
  @IsOptional() @IsUUID('4') existingEmployeeId?: string;
  @IsObject() @ValidateNested() @Type(() => IdentitySnapshotDto) identitySnapshot!: IdentitySnapshotDto;
}

export type OnboardingRequestView = {
  id: string;
  userId: string | null;
  employeeName: string;
  employeeNo: string | null;
  intakeType: 'new_hire' | 'reentry' | null;
  onboardingStatus: 'draft' | 'submitted' | 'pending_entry' | 'effective' | 'cancelled' | null;
  requestVersion: number;
  requiresArrivalConfirmation: boolean;
  arrivalDate: Date | null;
  arrivalConfirmedAt: Date | null;
  arrivalConfirmedById: string | null;
  talentCandidateId: string | null;
  talentApplicationId: string | null;
  talentCandidate: { id: string; name: string; deletedAt: Date | null } | null;
  recordStatus: string;
  proposedValue: Record<string, unknown>;
  profileReviewStatus: string;
  performanceReviewStatus: string;
  rejectedReason: string | null;
  profileReviewedAt: Date | null;
  performanceReviewedAt: Date | null;
  profileReviewedById: string | null;
  performanceReviewedById: string | null;
  appliedAt: Date | null;
  validationWarnings: Array<{ field: string; message: string }>;
  createdAt: Date;
  updatedAt: Date;
};

export type OnboardingIntakeResult = {
  intakeId: string;
  matchStatus: 'new' | 'matched_reentry' | 'needs_review' | 'conflict';
  matchedEmployeeId: string | null;
  recordStatus: string;
  nextAction: 'complete_new_hire_draft' | 'review_employee_match' | 'submit_hr_review';
};
