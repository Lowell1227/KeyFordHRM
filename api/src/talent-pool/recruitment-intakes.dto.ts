import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, Equals, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { PaginationDto } from '@/common/dto/pagination.dto';
import { CreateTalentDto } from './dto/create-talent.dto';
import { CreateTalentApplicationDto } from './dto/talent-recruitment.dto';
import { TALENT_SOURCE_CHANNELS } from './talent.constants';
import { RECRUITMENT_INTAKE_PENDING_REASONS, RECRUITMENT_INTAKE_STATES, type RecruitmentIntakePendingReason } from './recruitment-intakes.types';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;
export class RecruitmentIntakeCandidateDraftDto extends PartialType(CreateTalentDto) {}
export class ExtractRecruitmentAttachmentDto {
  @Type(()=>Number) @IsInt() @Min(1) expectedRevision!:number;
  @IsString() @Matches(/^\d+(?:\.\d+)*$/) @MaxLength(60) partId!:string;
}
export class RecruitmentIntakeApplicationDraftDto extends PartialType(CreateTalentApplicationDto) {}
export class RecruitmentIntakeQueryDto extends PaginationDto {
  @IsOptional() @IsUUID() candidateId?:string;
  @IsOptional() @IsIn(['pending','processed','all']) processingScope?:'pending'|'processed'|'all';
  @IsOptional() @Transform(({obj})=>obj.grouped==='true'?true:obj.grouped==='false'?false:obj.grouped) @IsBoolean() grouped?:boolean;
  @IsOptional() @IsIn(['current','deleted']) recordScope?: 'current'|'deleted';
  @IsOptional() @IsString() @MaxLength(100) keyword?: string;
  @IsOptional() @IsIn(RECRUITMENT_INTAKE_STATES) state?: string;
  @IsOptional() @IsIn(RECRUITMENT_INTAKE_PENDING_REASONS) pendingReason?: RecruitmentIntakePendingReason;
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() demandId?: string;
  @IsOptional() @IsUUID() postingId?: string;
  @IsOptional() @IsIn(TALENT_SOURCE_CHANNELS) sourceChannel?: string;
  @IsOptional() @IsIn(['review', 'assignment']) workQueue?: 'review' | 'assignment';
}
export class CreateRecruitmentIntakeDto {
  @IsUUID() requestId!: string;
  @IsOptional() @IsIn(['awaiting_resume', 'pending_review', 'needs_material']) state?: string;
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsIn(TALENT_SOURCE_CHANNELS) sourceChannel?: string | null;
  @IsOptional() @IsUUID() postingId?: string | null;
  @IsOptional() @IsUUID() demandId?: string | null;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100) positionName?: string | null;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) sourceNotes?: string | null;
  @IsOptional() @IsISO8601({ strict: true, strictSeparator: true }) nextFollowUpAt?: string | null;
  @IsOptional() @ValidateNested() @Type(() => RecruitmentIntakeCandidateDraftDto) candidateDraft?: RecruitmentIntakeCandidateDraftDto | null;
  @IsOptional() @ValidateNested() @Type(() => RecruitmentIntakeApplicationDraftDto) applicationDraft?: RecruitmentIntakeApplicationDraftDto | null;
}
export class UpdateRecruitmentIntakeDto extends PartialType(OmitType(CreateRecruitmentIntakeDto, ['requestId'] as const)) {
  @IsInt() @Min(1) @Max(2147483646) expectedRevision!: number;
}
export class RecruitmentIntakeVersionDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(2147483646) expectedRevision!: number;
}
export class RecruitmentMailReviewQueryDto extends PaginationDto {
  @IsOptional() @IsIn(['uncertain','other']) classification: 'uncertain' | 'other' = 'uncertain';
  @IsOptional() @IsString() @MaxLength(80) mailboxId?: string;
}
export class ClassifyRecruitmentMailDto extends RecruitmentIntakeVersionDto {
  @IsIn(['resume','other']) classification!: 'resume'|'other';
}
export class ParseRecruitmentIntakeDto extends RecruitmentIntakeVersionDto {
  @IsOptional() @IsUUID() fileId?: string;
}
export class ConfirmRecruitmentIntakeDto extends RecruitmentIntakeVersionDto {
  @IsOptional() @IsIn(['new','new_after_review']) filingDecision?:'new'|'new_after_review';
  @IsOptional() @Transform(({obj})=>obj.samePersonConfirmed) @Equals(true) samePersonConfirmed?:boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(19) @ArrayUnique((item:IntakeMergeReferenceDto)=>item?.id) @ValidateNested({each:true}) @Type(()=>IntakeMergeReferenceDto) relatedIntakes?:IntakeMergeReferenceDto[];
  @IsUUID() requestId!: string;
  @IsIn(['candidate_only', 'candidate_application']) mode!: 'candidate_only' | 'candidate_application';
  @IsOptional() @IsUUID() existingCandidateId?: string;
  @IsOptional() @ValidateNested() @Type(() => CreateTalentDto) candidate?: CreateTalentDto;
  @IsOptional() @ValidateNested() @Type(() => CreateTalentApplicationDto) application?: CreateTalentApplicationDto;
  @IsOptional() @IsUUID() existingApplicationId?: string;
  @IsOptional() @IsInt() @Min(0) @Max(2147483646) expectedExistingApplicationRevision?: number;
  @IsOptional() @IsIn(['keep', 'replace']) followUpPlanAction?: 'keep' | 'replace';
  @IsOptional() @IsUUID() expectedFollowUpPlanId?: string | null;
  @IsOptional() @IsUUID() followUpSourceIntakeId?: string;
  @IsOptional() @IsISO8601({ strict: true, strictSeparator: true }) expectedFollowUpSourceAt?: string;
}
export class CloseRecruitmentIntakeDto extends RecruitmentIntakeVersionDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}
export class AssociateRecruitmentIntakeDto extends RecruitmentIntakeVersionDto {
  @IsUUID() targetIntakeId!: string;
  @IsInt() @Min(1) @Max(2147483646) expectedTargetRevision!: number;
}
export class IntakeMergeReferenceDto extends RecruitmentIntakeVersionDto {
  @IsUUID() id!:string;
}
export class MergeRecruitmentIntakesDto {
  @IsOptional() @Equals('existing') filingDecision?:'existing';
  @IsUUID() requestId!:string;
  @IsUUID() existingCandidateId!:string;
  @Transform(({obj})=>obj.samePersonConfirmed) @Equals(true) samePersonConfirmed!:boolean;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ArrayUnique((item:IntakeMergeReferenceDto)=>item?.id)
  @ValidateNested({each:true}) @Type(()=>IntakeMergeReferenceDto) intakes!:IntakeMergeReferenceDto[];
}
export class CheckRecruitmentIntakesMergeDto {
  @IsOptional() @IsUUID() existingCandidateId?:string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ArrayUnique((item:IntakeMergeReferenceDto)=>item?.id)
  @ValidateNested({each:true}) @Type(()=>IntakeMergeReferenceDto) intakes!:IntakeMergeReferenceDto[];
}
export class UndoRecruitmentIntakesMergeDto extends RecruitmentIntakeVersionDto {
  @IsUUID() requestId!:string;
  @IsUUID() eventId!:string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(500) reason!:string;
}
export class SyncRecruitmentMailboxDto {
  @IsOptional() @IsUUID() requestId?:string;
  @IsOptional() @IsString() @Matches(/^h[a-f0-9]{19}$/) backfillId?:string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit = 10;
  @IsOptional() @IsString() @MaxLength(80) mailboxId?: string;
}
export class StartRecruitmentBackfillDto {
  @IsUUID() requestId!:string;
  @IsString() @MaxLength(80) mailboxId!:string;
}
