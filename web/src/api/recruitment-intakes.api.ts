import http from './http';
import { RECRUITMENT_FILE_TRANSFER_TIMEOUT_MS } from './upload.api';
import type {MailboxAutomationStatus,MailboxAutomationUpdate,MailboxCleanupPreview,MailboxRun} from '@/types/mailbox-automation.types';
import type { RecruitmentMailReview } from '@/types/recruitment-intake.types';
import type { Paginated } from '@/types/api.types';
import type { IntakeConfirm, IntakeCreate, IntakeQuery, IntakeUpdate, MailboxChoice, MailboxStatus, MailboxSyncResult, RecruitmentIntake } from '@/types/recruitment-intake.types';
const base = '/recruitment-intakes', silent = { skipErrorMessage: true };
export const recruitmentIntakesApi = {
  filingCheck(intakes:import('@/types/recruitment-intake.types').IntakeMergeReference[]):Promise<import('@/types/recruitment-intake.types').IntakeFilingCheck>{return http.post(`${base}/filing-check`,{intakes},silent) as unknown as Promise<import('@/types/recruitment-intake.types').IntakeFilingCheck>;},
  checkMerge(body:{intakes:import('@/types/recruitment-intake.types').IntakeMergeReference[];existingCandidateId?:string}):Promise<import('@/types/recruitment-intake.types').IntakeMergeCheck>{return http.post(`${base}/merge-check`,body,silent) as unknown as Promise<import('@/types/recruitment-intake.types').IntakeMergeCheck>;},
  mergeUndo(id:string):Promise<import('@/types/recruitment-intake.types').IntakeMergeUndoInfo>{return http.get(`${base}/${encodeURIComponent(id)}/merge-undo`,silent) as unknown as Promise<import('@/types/recruitment-intake.types').IntakeMergeUndoInfo>;},
  undoMerge(id:string,body:import('@/types/recruitment-intake.types').IntakeUndoMergeRequest):Promise<RecruitmentIntake>{return http.post(`${base}/${encodeURIComponent(id)}/undo-merge`,body,{...silent,timeout:60000}) as unknown as Promise<RecruitmentIntake>;},
  merge(body:import('@/types/recruitment-intake.types').IntakeMergeRequest):Promise<RecruitmentIntake>{return http.post(`${base}/merge`,body,{...silent,timeout:90000}) as unknown as Promise<RecruitmentIntake>;},
  mailAttachments(id:string):Promise<{revision:number;items:Array<{id:string;fileName:string;mimeType:string}>}>{return http.get(`${base}/${encodeURIComponent(id)}/mail-attachments`,{...silent,timeout:60000}) as unknown as Promise<{revision:number;items:Array<{id:string;fileName:string;mimeType:string}>}>;},
  extractAttachment(id:string,expectedRevision:number,partId:string):Promise<RecruitmentIntake>{return http.post(`${base}/${encodeURIComponent(id)}/extract`,{expectedRevision,partId},{...silent,timeout:60000}) as unknown as Promise<RecruitmentIntake>;},
  automationStatus(id:string):Promise<MailboxAutomationStatus>{return http.get(`/recruitment-mailboxes/${encodeURIComponent(id)}/automation`,silent) as unknown as Promise<MailboxAutomationStatus>;},
  automationPreview(id:string):Promise<MailboxCleanupPreview>{return http.post(`/recruitment-mailboxes/${encodeURIComponent(id)}/automation/preview`,{},silent) as unknown as Promise<MailboxCleanupPreview>;},
  saveAutomation(id:string,body:MailboxAutomationUpdate):Promise<MailboxAutomationStatus>{return http.put(`/recruitment-mailboxes/${encodeURIComponent(id)}/automation`,body,silent) as unknown as Promise<MailboxAutomationStatus>;},
  automationRuns(id:string,page:number):Promise<Paginated<MailboxRun>>{return http.get(`/recruitment-mailboxes/${encodeURIComponent(id)}/automation/runs`,{...silent,params:{page}}) as unknown as Promise<Paginated<MailboxRun>>;},
  mailReviews(query:{page:number;pageSize:number;classification:'uncertain'|'other'}):Promise<Paginated<RecruitmentMailReview>> { return http.get(`${base}/mail-reviews`,{params:query,...silent}) as unknown as Promise<Paginated<RecruitmentMailReview>>; },
  classifyMail(id:string,expectedRevision:number,classification:'resume'|'other'):Promise<{intakeId:string|null}> { return http.post(`${base}/mail-reviews/${encodeURIComponent(id)}/classify`,{expectedRevision,classification},{...silent,timeout:60000}) as unknown as Promise<{intakeId:string|null}>; },
  list(query: IntakeQuery): Promise<Paginated<RecruitmentIntake>> { return http.get(base, { params: query, ...silent }) as unknown as Promise<Paginated<RecruitmentIntake>>; },
  detail(id: string): Promise<RecruitmentIntake> { return http.get(`${base}/${encodeURIComponent(id)}`, silent) as unknown as Promise<RecruitmentIntake>; },
  remove(id:string,expectedRevision:number):Promise<RecruitmentIntake>{return http.post(`${base}/${encodeURIComponent(id)}/delete`,{expectedRevision},silent) as unknown as Promise<RecruitmentIntake>;},
  restore(id:string,expectedRevision:number):Promise<RecruitmentIntake>{return http.post(`${base}/${encodeURIComponent(id)}/restore`,{expectedRevision},silent) as unknown as Promise<RecruitmentIntake>;},
  create(body: IntakeCreate): Promise<RecruitmentIntake> { return http.post(base, body, silent) as unknown as Promise<RecruitmentIntake>; },
  update(id: string, body: IntakeUpdate): Promise<RecruitmentIntake> { return http.patch(`${base}/${encodeURIComponent(id)}`, body, silent) as unknown as Promise<RecruitmentIntake>; },
  upload(id: string, expectedRevision: number, file: File): Promise<RecruitmentIntake> {
    const body = new FormData(); body.append('file', file); body.append('expectedRevision', String(expectedRevision));
    return http.post(`${base}/${encodeURIComponent(id)}/files`, body, { ...silent, timeout: RECRUITMENT_FILE_TRANSFER_TIMEOUT_MS }) as unknown as Promise<RecruitmentIntake>;
  },
  async file(id: string, fileId: string): Promise<Blob> {
    const result = await http.get(`${base}/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`, { ...silent, responseType: 'blob', timeout: RECRUITMENT_FILE_TRANSFER_TIMEOUT_MS }) as unknown as { data: Blob };
    return result.data;
  },
  parse(id: string, expectedRevision: number, fileId?: string): Promise<RecruitmentIntake> { return http.post(`${base}/${encodeURIComponent(id)}/parse`, { expectedRevision, ...(fileId ? { fileId } : {}) }, silent) as unknown as Promise<RecruitmentIntake>; },
  confirm(id: string, body: IntakeConfirm): Promise<RecruitmentIntake> { return http.post(`${base}/${encodeURIComponent(id)}/confirm`, body, silent) as unknown as Promise<RecruitmentIntake>; },
  close(id: string, body: { expectedRevision: number; reason: string }): Promise<RecruitmentIntake> { return http.post(`${base}/${encodeURIComponent(id)}/close`, body, silent) as unknown as Promise<RecruitmentIntake>; },
  associate(id: string, body: { expectedRevision: number; targetIntakeId: string; expectedTargetRevision: number }): Promise<RecruitmentIntake> { return http.post(`${base}/${encodeURIComponent(id)}/associate`, body, silent) as unknown as Promise<RecruitmentIntake>; },
  mailboxes(): Promise<MailboxChoice[]> { return http.get(`${base}/mailboxes`, silent) as unknown as Promise<MailboxChoice[]>; },
  mailStatus(mailboxId?: string): Promise<MailboxStatus> { return http.get(`${base}/mailbox/status`, { ...silent, ...(mailboxId ? { params: { mailboxId } } : {}) }) as unknown as Promise<MailboxStatus>; },
  syncMail(limit = 10, mailboxId?: string,requestId?:string): Promise<MailboxSyncResult> { return http.post(`${base}/mailbox/sync`, { limit, ...(mailboxId ? { mailboxId } : {}),...(requestId?{requestId}:{}) }, { ...silent, timeout: 60000 }) as unknown as Promise<MailboxSyncResult>; },
};
