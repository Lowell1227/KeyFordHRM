import { ConflictException } from '@nestjs/common';
import { Prisma, RecruitmentIntake, RecruitmentIntakeEvent } from '@prisma/client';
import { sourceFingerprint } from './recruitment-postings.service';

type Tx=Prisma.TransactionClient;
const linkKeys=['state','candidateId','applicationId','associatedToId','closeReason','confirmRequestId','confirmFingerprint','confirmedById'] as const;
type Before=Pick<RecruitmentIntake,typeof linkKeys[number]|'id'|'revision'>;
export interface MergeUndoSnapshot {version:1;before:Before[];after:Before[];candidateId:string;candidateFingerprint:string;businessFingerprint:string;files:Array<{id:string;fingerprint:string}>;addedFileIds:string[];mergeRequestId:string;archivesNewCandidate?:boolean;receiptFingerprint?:string}
export interface MergeUndoPlan {event:RecruitmentIntakeEvent;snapshot:MergeUndoSnapshot;rows:RecruitmentIntake[]}
export const intakeLinkBefore=(row:RecruitmentIntake):Before=>({id:row.id,revision:row.revision,...Object.fromEntries(linkKeys.map(key=>[key,row[key]]))} as Before);
async function relatedBusiness(tx:Tx,candidateId:string){
  const [followUps,shares,interviews,onboarding]=await Promise.all([
    tx.talentFollowUp.findMany({where:{candidateId},orderBy:{id:'asc'}}),
    tx.talentShare.findMany({where:{candidateId},orderBy:{id:'asc'}}),
    tx.talentInterview.findMany({where:{candidateId},orderBy:{id:'asc'},include:{participants:{orderBy:{userId:'asc'}},feedback:{orderBy:{userId:'asc'}},feedbackEvents:{orderBy:{id:'asc'}}}}),
    tx.employeeDataChangeRequest.findMany({where:{talentCandidateId:candidateId},orderBy:{id:'asc'}}),
  ]);return {followUps,shares,interviews,onboarding};
}
async function candidateReceipts(tx:Tx,candidateId:string){
  return tx.recruitmentIntake.findMany({where:{candidateId},select:{id:true},orderBy:{id:'asc'}});
}
export async function captureMergeUndo(tx:Tx,rows:RecruitmentIntake[],candidateId:string,requestId:string,fileIdsBefore:string[],archivesNewCandidate=false):Promise<MergeUndoSnapshot>{
  const candidate=await tx.talentCandidate.findUniqueOrThrow({where:{id:candidateId}}),files=await tx.talentResumeFile.findMany({where:{candidateId},orderBy:{id:'asc'}});
  const current=await tx.recruitmentIntake.findMany({where:{id:{in:rows.map(row=>row.id)}}});
  return {version:1,before:rows.map(intakeLinkBefore),after:current.map(intakeLinkBefore),candidateId,candidateFingerprint:sourceFingerprint(candidate),businessFingerprint:sourceFingerprint(await relatedBusiness(tx,candidateId)),files:files.map(row=>({id:row.id,fingerprint:sourceFingerprint(row)})),addedFileIds:files.filter(row=>!fileIdsBefore.includes(row.id)).map(row=>row.id),mergeRequestId:requestId,
    receiptFingerprint:sourceFingerprint(await candidateReceipts(tx,candidateId)),...(archivesNewCandidate?{archivesNewCandidate:true}:{})};
}
const data=(value:Prisma.JsonValue)=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,Prisma.JsonValue>:{};
export function hasUndoSnapshot(metadata:Prisma.JsonValue):boolean {
  const snapshot=data(data(metadata).mergeUndo);
  return snapshot.version===1;
}
async function legacySnapshot(tx:Tx,event:RecruitmentIntakeEvent,root:RecruitmentIntake):Promise<MergeUndoSnapshot|null>{
  const meta=data(event.metadata);
  if(!root.candidateId||!root.confirmRequestId||meta.followUpSourceIntakeId||meta.mode==='candidate_application')return null;
  // Prisma supplies per-insert timestamps; same transaction plus bounded time proves legacy provenance.
  const children=await tx.$queryRaw<Array<{id:string;revision:number}>>`SELECT c.intake_id AS id,c.revision FROM recruitment_intake_events c JOIN recruitment_intake_events e ON c.xmin=e.xmin AND c.created_at BETWEEN e.created_at-interval '2 minutes' AND e.created_at WHERE e.id=${event.id}::uuid AND c.action='merge_intake' AND c.metadata->>'primaryIntakeId'=${root.id}`;
  if(event.action!=='merge_intakes'&&!children.length)return null;
  const after=[{id:root.id,revision:event.revision},...children];
  const before:Before[]=[];
  for(const ref of after){
    const prior=await tx.recruitmentIntakeEvent.findFirst({where:{intakeId:ref.id,revision:{lt:ref.revision}},orderBy:{revision:'desc'}});
    const old=prior?data(prior.metadata):{};
    if(!prior||typeof old.state!=='string'||old.candidateId||old.applicationId)return null;
    const association=old.state==='closed'&&prior.action==='associate_intake'&&typeof old.targetIntakeId==='string'?old.targetIntakeId:null;
    if(!['awaiting_resume','pending_review','needs_material'].includes(old.state)&&!association)return null;
    before.push({id:ref.id,revision:ref.revision-1,state:old.state,candidateId:null,applicationId:null,associatedToId:association,closeReason:association?'已关联到原待收简历待办':null,confirmRequestId:null,confirmFingerprint:null,confirmedById:null});
  }
  const candidate=await tx.talentCandidate.findUnique({where:{id:root.candidateId}});if(!candidate||candidate.deletedAt)return null;
  const edited=await tx.$queryRaw<Array<{id:string}>>`SELECT t.id FROM talent_candidates t JOIN recruitment_intake_events e ON e.id=${event.id}::uuid WHERE t.id=${candidate.id}::uuid AND t.updated_at>e.created_at`;
  if(edited.length)return null;
  const files=await tx.talentResumeFile.findMany({where:{candidateId:candidate.id},orderBy:{id:'asc'}});
  const added=await tx.$queryRaw<Array<{id:string}>>`SELECT f.id FROM talent_resume_files f JOIN recruitment_intake_events e ON f.xmin=e.xmin AND f.created_at BETWEEN e.created_at-interval '2 minutes' AND e.created_at WHERE e.id=${event.id}::uuid AND f.candidate_id=${candidate.id}::uuid AND f.object_key IN (SELECT object_key FROM recruitment_intake_files WHERE intake_id IN (${Prisma.join(after.map(row=>Prisma.sql`${row.id}::uuid`))}))`;
  if(typeof meta.fileCount!=='number'||added.length!==meta.fileCount||files.some(row=>row.createdAt.getTime()>event.createdAt.getTime()))return null;
  const business=await relatedBusiness(tx,candidate.id);if(Object.values(business).some(rows=>rows.length))return null;
  const current=await tx.recruitmentIntake.findMany({where:{id:{in:after.map(row=>row.id)}}});if(current.length!==after.length||current.some(row=>row.revision!==after.find(ref=>ref.id===row.id)?.revision))return null;
  return {version:1,before,after:current.map(intakeLinkBefore),candidateId:candidate.id,candidateFingerprint:sourceFingerprint(candidate),businessFingerprint:sourceFingerprint(business),files:files.map(row=>({id:row.id,fingerprint:sourceFingerprint(row)})),addedFileIds:added.map(row=>row.id),mergeRequestId:root.confirmRequestId};
}
export async function resolveMergeUndo(tx:Tx,id:string):Promise<MergeUndoPlan|null>{
  let root=await tx.recruitmentIntake.findUnique({where:{id}});if(!root)return null;
  if(root.associatedToId)root=await tx.recruitmentIntake.findUnique({where:{id:root.associatedToId}});if(!root)return null;
  if(!root.candidateId||root.state!=='completed')return null;
  const event=await tx.recruitmentIntakeEvent.findFirst({where:{intakeId:root.id,action:{in:['merge_intakes','confirm_intake']}},orderBy:{revision:'desc'}});if(!event)return null;
  const raw=data(event.metadata).mergeUndo;
  const snapshot=raw&&typeof raw==='object'&&!Array.isArray(raw)&&raw.version===1?raw as unknown as MergeUndoSnapshot:await legacySnapshot(tx,event,root);
  if(!snapshot)return null;
  const rows=await tx.recruitmentIntake.findMany({where:{id:{in:snapshot.after.map(row=>row.id)}}});return {event,snapshot,rows};
}
export async function assertMergeUndoSafe(tx:Tx,plan:MergeUndoPlan){
  const {event,snapshot,rows}=plan;
  if(rows.length!==snapshot.after.length||rows.some(row=>row.deletedAt||row.materialExpiredAt||row.parseStatus==='processing'||row.applicationId||sourceFingerprint(intakeLinkBefore(row))!==sourceFingerprint(snapshot.after.find(ref=>ref.id===row.id))))throw new ConflictException('合并后投递已变更、删除或清理，不能自动撤销；请核对当前记录。');
  const linked=await tx.recruitmentIntake.count({where:{associatedToId:{in:rows.map(row=>row.id)},id:{notIn:rows.map(row=>row.id)}}});
  if(linked)throw new ConflictException('合并后又有关联投递，不能自动撤销；请先核对后续关联。');
  const candidate=await tx.talentCandidate.findUnique({where:{id:snapshot.candidateId}});
  if(!candidate||candidate.deletedAt||candidate.convertedUserId||sourceFingerprint(candidate)!==snapshot.candidateFingerprint)throw new ConflictException('合并后人才资料已变更或转入员工档案，不能自动撤销；人才资料保持不变。');
  if(data(event.metadata).followUpSourceIntakeId)throw new ConflictException('本次入库已承接跟进安排，不能自动撤销；请先核对跟进。');
  const business=await relatedBusiness(tx,snapshot.candidateId);
  if(sourceFingerprint(business)!==snapshot.businessFingerprint || (snapshot.archivesNewCandidate&&Object.values(business).some(items=>items.length)))throw new ConflictException('入库后已有跟进、分享、面试或入职记录，不能自动撤销。请先核对后续业务。');
  const downstream=await tx.talentApplication.count({where:{candidateId:snapshot.candidateId,...(snapshot.archivesNewCandidate?{}:{OR:[{createdAt:{gte:event.createdAt}},{updatedAt:{gte:event.createdAt}}]})}});
  const onboard=await tx.employeeDataChangeRequest.count({where:{talentCandidateId:snapshot.candidateId,createdAt:{gte:event.createdAt}}});
  if(downstream||onboard)throw new ConflictException('合并后已办理应聘或入职，不能自动撤销；请先核对后续业务。');
  const files=await tx.talentResumeFile.findMany({where:{candidateId:snapshot.candidateId},orderBy:{id:'asc'}});
  if(sourceFingerprint(files.map(row=>({id:row.id,fingerprint:sourceFingerprint(row)})))!==sourceFingerprint(snapshot.files))throw new ConflictException('合并后人才附件已变化，不能自动撤销；请先核对附件。');
  const receipts=await candidateReceipts(tx,snapshot.candidateId);
  const moved= snapshot.receiptFingerprint ? sourceFingerprint(receipts)!==snapshot.receiptFingerprint
    : !!(snapshot.addedFileIds.length && await tx.recruitmentIntakeEvent.findFirst({where:{id:{not:event.id},createdAt:{gte:event.createdAt},
      action:{in:['merge_intakes','confirm_intake']},metadata:{path:['candidateId'],equals:snapshot.candidateId}},select:{id:true}}));
  if(moved)throw new ConflictException('入库后该人才的关联收件已变化，不能自动撤销。请先核对后续资料。');
  if(snapshot.archivesNewCandidate&&(receipts.some(receipt=>!rows.some(row=>row.id===receipt.id))||files.length!==snapshot.addedFileIds.length))
    throw new ConflictException('该人才已有其他收件或附件，不能自动撤销。请先核对后续资料。');
}
