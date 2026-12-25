import { resignationDay } from '../manual-employment-boundary';
import { PreserveInvalidCalendarDay } from './onboarding-calendar-date.transform';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsDateString,
  IsEnum,
  IsInt,
  IsIn,
  IsNotEmpty,
  IsArray,
  ArrayMaxSize,
  ArrayMinSize,
  IsObject,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength as ValidatorMaxLength,
  Min,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { CompanyCode, EmploymentType, UserStatus } from '@prisma/client';
import { PartialType } from '@nestjs/mapped-types';

const MaxLength = (length: number) => ValidatorMaxLength(length, { message: `最多填写 ${length} 个字符` });

// Forms submit blank controls; treat these as absent, not invalid dates/UUIDs.
const BlankToNull = () => Transform(({ value, obj, key }) =>
  typeof obj[key] === 'string' && !obj[key].trim() ? null : value);

export class EmployeeCreateDetailsDto {
  @IsOptional() @IsUUID('4') contractSubjectId?: string | null;
  @IsOptional() @IsString() @MaxLength(150) companyText?: string | null;
  @IsOptional() @IsString() @MaxLength(100) position?: string | null;
  @IsOptional() @IsString() @MaxLength(30) jobGrade?: string | null;
  @IsOptional() @IsUUID('4') jobGradeId?: string | null;
  @IsOptional() @IsString() @MaxLength(100) jobFamily?: string | null;
  @IsOptional() @IsUUID('4') jobFamilyId?: string | null;
  @IsOptional() @IsString() @MaxLength(100) workLocation?: string | null;
  @IsOptional() @IsUUID('4') workLocationId?: string | null;
  @BlankToNull() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(12) probationMonths?: number | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) plannedRegularDate?: string | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) actualRegularDate?: string | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) leaveDate?: string | null;
}

export class EmployeeCreateProfileDto {
  @IsOptional() @IsString() @MaxLength(20) phone?: string | null;
  @IsOptional() @IsString() @MaxLength(20) gender?: string | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) birthDate?: string | null;
  @IsOptional() @IsString() @MaxLength(50) ethnicity?: string | null;
  @IsOptional() @IsString() @MaxLength(50) education?: string | null;
  @IsOptional() @IsUUID('4') educationId?: string | null;
  @IsOptional() @IsString() @MaxLength(100) professionalTitle?: string | null;
  @IsOptional() @IsString() @MaxLength(200) school?: string | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) graduationDate?: string | null;
  @IsOptional() @IsString() @MaxLength(100) major?: string | null;
  @IsOptional() @IsString() @MaxLength(30) maritalStatus?: string | null;
  @IsOptional() @IsUUID('4') maritalStatusId?: string | null;
  @IsOptional() @IsString() @MaxLength(30) childrenStatus?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(20) childrenCount?: number | null;
  @IsOptional() @IsString() @MaxLength(50) politicalStatus?: string | null;
  @IsOptional() @IsUUID('4') politicalStatusId?: string | null;
  @IsOptional() @IsString() @MaxLength(100) nativePlace?: string | null;
  @IsOptional() @IsString() @MaxLength(50) householdType?: string | null;
  @IsOptional() @IsUUID('4') householdTypeId?: string | null;
  @IsOptional() @IsString() @MaxLength(500) idAddress?: string | null;
  @IsOptional() @IsString() @MaxLength(30) idNumber?: string | null;
  @IsOptional() @IsString() @MaxLength(500) currentAddress?: string | null;
  @IsOptional() @IsString() @MaxLength(100) emergencyContactName?: string | null;
  @IsOptional() @IsString() @MaxLength(50) emergencyContactRelation?: string | null;
  @IsOptional() @IsUUID('4') emergencyContactRelationId?: string | null;
  @IsOptional() @IsString() @MaxLength(30) emergencyContactPhone?: string | null;
  @IsOptional() @IsString() @MaxLength(50) socialSecurityStatus?: string | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) socialSecurityStartDate?: string | null;
  @IsOptional() @IsString() @MaxLength(50) housingFundStatus?: string | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) housingFundStartDate?: string | null;
  @IsOptional() @IsString() @MaxLength(100) bankName?: string | null;
  @IsOptional() @IsString() @MaxLength(200) bankBranch?: string | null;
  @IsOptional() @IsString() @MaxLength(50) bankAccount?: string | null;
}

class EmployeeContractMaterialDto {
  @IsString() @IsNotEmpty() @MaxLength(255) name!: string;
  @IsString() @IsNotEmpty() @MaxLength(2048) url!: string;
  @Type(() => Number) @IsNumber() @Min(0) size!: number;
  @IsString() @IsNotEmpty() @MaxLength(150) mimeType!: string;
}

export class EmployeeCreateContractDto {
  @IsOptional() @IsUUID('4') contractSubjectId?: string | null;
  @IsOptional() @IsString() @MaxLength(30) contractType?: string | null;
  @IsOptional() @IsString() @MaxLength(150) name?: string | null;
  @IsOptional() @IsString() @MaxLength(150) signingCompany?: string | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) signedAt?: string | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) effectiveFrom?: string | null;
  @BlankToNull() @IsOptional() @IsDateString({ strict: true, strictSeparator: true }) @MaxLength(10) expiresAt?: string | null;
  @IsOptional() @IsString() @MaxLength(100) termType?: string | null;
  @IsOptional() @IsString() @MaxLength(150) originalCompany?: string | null;
  @IsOptional() @IsString() @MaxLength(150) newCompany?: string | null;
  @IsOptional() @IsString() @MaxLength(50) confidentialityAgreement?: string | null;
  @IsOptional() @IsString() @MaxLength(50) nonCompeteAgreement?: string | null;
  @IsOptional() @IsString() @MaxLength(50) portraitAgreement?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) sequence?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => EmployeeContractMaterialDto)
  images?: EmployeeContractMaterialDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => EmployeeContractMaterialDto)
  attachments?: EmployeeContractMaterialDto[];
}

class EmployeeCreatePerformanceDto {
  @IsOptional()
  @BlankToNull()
  @IsUUID(undefined, { message: '绩效直属上级信息无效，请重新选择' })
  managerId?: string | null;
}

export class CreateEmployeeDto {
  @ValidateIf((_, value) => value !== undefined) @IsIn(['auto', 'manual']) plannedRegularDateMode?: 'auto' | 'manual';
  @IsOptional() @IsUUID('4') talentCandidateId?: string;
  @IsOptional() @IsUUID('4') talentApplicationId?: string;
  @IsOptional()
  @BlankToNull()
  @IsUUID('4')
  draftId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  idNumber?: string | null;

  @IsOptional()
  @IsBoolean()
  phoneDuplicateAcknowledged?: boolean = false;

  @IsOptional()
  @IsEnum(CompanyCode)
  company?: CompanyCode | null;

  @BlankToNull()
  @IsUUID('4')
  deptId!: string;

  @IsOptional()
  @BlankToNull()
  @IsUUID('4')
  positionId?: string | null;

  @BlankToNull()
  @Type(() => Date)
  @PreserveInvalidCalendarDay()
  @IsDate()
  entryDate!: Date;

  @BlankToNull()
  @Type(() => Date)
  @PreserveInvalidCalendarDay()
  @IsDate()
  effectiveFrom!: Date;

  @IsOptional()
  @BlankToNull()
  @Type(() => Date)
  @IsDate()
  effectiveTo?: Date | null;

  @IsEnum(EmploymentType)
  employmentType!: EmploymentType;

  @IsEnum(UserStatus)
  employeeStatus!: UserStatus;

  @IsOptional()
  @BlankToNull()
  @IsUUID(undefined, { message: '花名册直属主管信息无效，请重新选择' })
  rosterManagerId?: string | null;

  @IsOptional()
  @BlankToNull()
  @IsUUID(undefined, { message: '绩效直属上级信息无效，请重新选择' })
  performanceManagerId?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => EmployeeCreateDetailsDto)
  employee?: EmployeeCreateDetailsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => EmployeeCreateProfileDto)
  profile?: EmployeeCreateProfileDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => EmployeeCreateContractDto)
  contracts?: EmployeeCreateContractDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => EmployeeCreatePerformanceDto)
  performance?: EmployeeCreatePerformanceDto;
}

export class UpdateEmployeeProfileDto {
  @IsOptional()
  @IsString()
  phone?: string | null;

  @IsOptional()
  @IsString()
  gender?: string | null;
}

export class SubmitEmployeeArchiveDraftDto {
  @IsOptional()
  @BlankToNull()
  @IsUUID('4')
  draftId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  baseVersion?: string;

  @IsObject()
  employee!: Record<string, unknown>;

  @IsObject()
  profile!: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  // Record[] reflects as Array; keep each row an object under implicit conversion.
  @Type(() => Object)
  contracts?: Record<string, unknown>[];

  @IsOptional()
  @IsObject()
  performance?: Record<string, unknown>;
}

export class SaveEmployeeCreateDraftDto extends PartialType(CreateEmployeeDto) {
  @IsOptional() @IsInt() @IsIn([2]) draftLayoutVersion?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  draftStep?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  completedSteps?: number[];

  @IsOptional()
  @IsIn(['auto', 'manual'])
  saveMode?: 'auto' | 'manual';
}

export class EmployeeDraftQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;
}

export class ArchivePersonnelRecordsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @BlankToNull()
  @IsUUID('4', { each: true })
  ids!: string[];
}

export class EmployeeApplicationQueryDto extends EmployeeDraftQueryDto {
  @IsOptional() @IsString() @MaxLength(100) keyword?: string;
  @IsOptional() @IsUUID('4') departmentId?: string;
}

export class SubmitDepartmentAssignmentsDto {
  @IsOptional() @IsBoolean() expectUnassigned?: boolean;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @BlankToNull()
  @IsUUID('4', { each: true })
  userIds!: string[];

  @BlankToNull()
  @IsUUID('4')
  departmentId!: string;
}

export class ReviseEmployeeResignationDatesDto {
  @IsInt()
  @Min(1)
  requestVersion!: number;

  @Type(() => Date)
  @Transform(({ obj }) => resignationDay(obj.lastWorkingDate) ?? new Date(NaN))
  @IsDate()
  lastWorkingDate!: Date;

  @Type(() => Date)
  @Transform(({ obj }) => resignationDay(obj.leaveDate) ?? new Date(NaN))
  @IsDate()
  leaveDate!: Date;
}

export class CreateEmploymentRecordDto {
  @IsOptional() @IsUUID('4') contractSubjectId?: string | null;
  @BlankToNull()
  @Type(() => Date)
  @IsDate()
  effectiveFrom!: Date;

  @IsOptional()
  @BlankToNull()
  @Type(() => Date)
  @IsDate()
  effectiveTo?: Date | null;

  @IsOptional()
  @IsEnum(CompanyCode)
  company?: CompanyCode | null;

  @IsOptional()
  @BlankToNull()
  @IsUUID()
  deptId?: string | null;

  @IsOptional()
  @IsString()
  position?: string | null;

  @IsOptional()
  @BlankToNull()
  @IsUUID('4')
  positionId?: string | null;

  @IsOptional()
  @IsString()
  jobGrade?: string | null;
  @IsOptional() @IsUUID('4') jobGradeId?: string | null;

  @IsOptional()
  @IsString()
  jobFamily?: string | null;
  @IsOptional() @IsUUID('4') jobFamilyId?: string | null;

  @IsOptional()
  @BlankToNull()
  @IsUUID()
  directManagerId?: string | null;

  @IsOptional()
  @IsString()
  workLocation?: string | null;
  @IsOptional() @IsUUID('4') workLocationId?: string | null;

  @IsEnum(EmploymentType)
  employmentType!: EmploymentType;

  @IsEnum(UserStatus)
  employeeStatus!: UserStatus;

  @IsOptional()
  @BlankToNull()
  @Type(() => Date)
  @IsDate()
  entryDate?: Date | null;

  @IsOptional()
  @BlankToNull()
  @Type(() => Date)
  @IsDate()
  plannedRegularDate?: Date | null;

  @IsOptional()
  @BlankToNull()
  @Type(() => Date)
  @IsDate()
  actualRegularDate?: Date | null;

  @IsOptional()
  @BlankToNull()
  @Type(() => Date)
  @IsDate()
  @Transform(({ value, obj }) => obj.changeType === 'resignation' && value != null ? resignationDay(obj.leaveDate) ?? new Date(NaN) : value)
  leaveDate?: Date | null;

  @IsOptional()
  @BlankToNull()
  @Type(() => Date)
  @Transform(({ obj }) => obj.lastWorkingDate == null ? null : resignationDay(obj.lastWorkingDate) ?? new Date(NaN))
  @IsDate()
  lastWorkingDate?: Date | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  probationMonths?: number | null;

  @IsString()
  @IsNotEmpty()
  changeType!: string;

  @IsOptional()
  @IsString()
  reason?: string | null;

  @IsOptional()
  @IsString()
  sourceType?: string | null;

  @IsOptional()
  @BlankToNull()
  @IsUUID()
  sourceBatchId?: string | null;
}

export class BindDingtalkIdentityDto {
  @IsOptional()
  @IsString()
  externalUserId?: string | null;

  @IsString()
  @IsNotEmpty()
  externalUnionId!: string;
}

export class SetDingtalkIdentityStateDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsString()
  reason?: string | null;
}

export class PreviewEmployeeRosterDto {
  @IsEnum(['full', 'incremental'])
  mode!: 'full' | 'incremental';
}
