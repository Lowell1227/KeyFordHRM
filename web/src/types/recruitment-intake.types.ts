import type { TalentCandidateInput, TalentSourceChannel } from './talent.types';
import type { ResumeParseResult } from '@/api/talent-resume.api';
export type IntakeState = 'awaiting_resume' | 'pending_review' | 'needs_material' | 'completed' | 'closed';
export type IntakePendingReason = 'missing_phone' | 'portfolio_review' | 'missing_attachment' | 'identity_review' | 'awaiting_resume';
export type IntakeUndoKind = 'filing' | 'merge';
export interface IntakeFile { id: string; fileName: string; mimeType: string; fileSize: number; url: string; createdAt: string }
export interface IntakeEvent { id: string; action: string; revision: number; createdAt: string; actorName?: string | null; reason?: string | null; metadata?: Record<string, unknown>; snapshot?: Record<string, unknown> }
export interface RecruitmentIntake {
  filingCheck?:IntakeFilingCheck;
  mergeRecord?:boolean;
  pendingReason?: IntakePendingReason | null;
  undoKind?: IntakeUndoKind | null;
  candidateName?:string|null;receiptCount?:number;duplicateCount?:number;
  candidateMatches?:Array<{id:string;name:string;reason:'phone'|'email'}>;
  deletedAt?:string|null;
  materialExpiredAt?:string|null;materialRemovedAt?:string|null;materialRetainUntil?:string|null;materialProtected?:boolean;
  followUpSources?: Array<{ intakeId: string; nextFollowUpAt: string; primary: boolean }>;
  id: string; revision: number; state: IntakeState; transport: 'manual' | 'email'; sourceChannel: TalentSourceChannel | null;
  ownerId: string; ownerName?: string | null; postingId: string | null; demandId: string | null;
  positionName: string | null; nextFollowUpAt: string | null; sourceNotes: string | null;
  demand?: { positionName: string | null; recruitmentName?: string | null; departmentName: string | null; deleted: boolean } | null;
  candidateDraft: TalentCandidateInput | null; applicationDraft: IntakeApplication | null; files: IntakeFile[];
  parseStatus: 'idle' | 'processing' | 'succeeded' | 'failed'; parseResult: ResumeParseResult | null; parseMessage: string | null; issues: string[];
  candidateId: string | null; applicationId: string | null; candidateUrl: string | null; applicationUrl: string | null;
  associatedToId: string | null; associatedFromIds: string[]; closeReason: string | null; events?: IntakeEvent[];
  mail: { messageId: string; receivedAt: string; subject: string; bodyText: string; sourcePartId: string; mailboxId?: string | null; mailboxName?: string | null; mailboxAccount?:string|null } | null;
  createdAt: string; updatedAt: string;
}
export interface IntakeFields {
  state?: IntakeState; ownerId: string; sourceChannel: TalentSourceChannel | null;
  postingId?: string | null; demandId?: string | null; positionName?: string | null;
  nextFollowUpAt?: string | null; sourceNotes?: string | null; candidateDraft?: TalentCandidateInput; applicationDraft?: IntakeApplication;
}
export interface IntakeCreate extends IntakeFields { requestId: string }
export interface IntakeUpdate extends IntakeFields { expectedRevision: number }
export interface IntakeQuery { candidateId?:string;processingScope?:'pending'|'processed'|'all';grouped?:boolean;recordScope?:'current'|'deleted';state?: IntakeState; pendingReason?: IntakePendingReason; ownerId?: string; workQueue?: 'review' | 'assignment'; sourceChannel?: string; demandId?: string; postingId?: string; keyword?: string; page?: number; pageSize?: number }
export interface IntakeMergeReference{id:string;expectedRevision:number}
export interface IntakeMergeRequest{requestId:string;existingCandidateId:string;samePersonConfirmed:true;intakes:IntakeMergeReference[];filingDecision?:'existing'}
export interface IntakeFilingCheck {
  uneditableSourceIds?:string[];
  kind:'existing'|'new'|'review'|'unidentified'|'conflict';message:string;canCreate:boolean;matchedCandidateId:string|null;limited:boolean;
  identities:Array<{id:string;name:string;phoneMasked:string;emailMasked:string}>;
  matches:Array<{id:string;name:string;phoneMasked:string;emailMasked:string;reason:'phone'|'email'|'name';compatible:boolean}>;
}
export interface IntakeMergeCheck{allowed:boolean;issues:string[];identities:Array<{id:string;name:string;phoneMasked:string;emailMasked:string}>}
export interface IntakeMergeUndoInfo{allowed:boolean;reason:string;eventId:string|null;rootIntakeId:string;receiptCount:number;expectedRevision:number;undoKind?:IntakeUndoKind|null;archivesNewCandidate?:boolean}
export interface IntakeUndoMergeRequest{requestId:string;eventId:string;expectedRevision:number;reason:string}
export interface IntakeApplication { deptId?: string | null; positionName?: string; ownerId?: string; recruitmentBatch?: string | null; expectedEntryDate?: string | null; intentDemandId?: string | null; sourceChannel?: TalentSourceChannel | null }
export interface IntakeConfirm {
  filingDecision?:'new'|'new_after_review';
  relatedIntakes?:IntakeMergeReference[];samePersonConfirmed?:true;
  followUpPlanAction?: 'keep' | 'replace'; expectedFollowUpPlanId?: string | null;
  followUpSourceIntakeId?: string; expectedFollowUpSourceAt?: string;
  requestId: string; expectedRevision: number; mode: 'candidate_only' | 'candidate_application';
  candidate?: TalentCandidateInput; existingCandidateId?: string;
  application?: IntakeApplication; existingApplicationId?: string; expectedExistingApplicationRevision?: number;
}
export interface RecruitmentPosting {
  id: string; revision: number; demandId: string; channel: string; name: string; url: string; externalId: string | null;
  verifiedIdentity: boolean; evidence: string | null; ownerId: string; ownerName?: string | null; active: boolean;
  departmentName?: string | null; positionName?: string | null; events?: IntakeEvent[];
}
export interface PostingFields { demandId: string; channel: string; name: string; url: string; externalId?: string | null; verifiedIdentity: boolean; evidence?: string | null; ownerId?: string; active?: boolean }
export interface PostingQuery { demandId?: string; keyword?: string; page?: number; pageSize?: number }
export interface MailboxReadProgress {
  requestId?:string;status:'running'|'completed'|'partial'|'failed'|'interrupted';phase:'reading'|'importing'|'done';
  startedAt:string;finishedAt:string|null;limit:number;processed:number;total:number|null;
  synced:number;skipped:number;failed:number;pendingConfirmation:number;ignored:number;hasMore:boolean;
}
export interface MailboxStatus { configured: boolean; issue?: string | null;lastSyncedAt?:string|null;progress?:MailboxReadProgress|null }
export interface MailboxChoice { id: string; name: string; enabled: boolean; configured: boolean; lastSyncedAt: string | null }
export interface MailboxSyncResult { progress?:MailboxReadProgress;configured: boolean; synced: number; skipped: number; failed: number; complete: boolean; hasMore: boolean; lastSyncedAt: string | null; pendingConfirmation?:number;ignored?:number }
export interface RecruitmentMailReview { id:string;revision:number;mailboxId:string;mailboxName:string|null;messageId:string;subject:string;sender:string;attachmentNames:string[];receivedAt:string;classification:'uncertain'|'other';classificationReason:string }
