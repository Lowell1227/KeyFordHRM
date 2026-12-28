import { BadRequestException, ConflictException, ForbiddenException, GoneException, HttpException, Injectable, NotFoundException, OnModuleDestroy, ServiceUnavailableException, StreamableFile } from '@nestjs/common';
import { Prisma, RecruitmentIntake } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { isISO8601, validate } from 'class-validator';
import type { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { StorageService, StoredFileMeta } from '@/storage/storage.service';
import { TalentsService } from './talents.service';
import { TalentRecruitmentService } from './talent-recruitment.service';
import { TalentResumeService, validateResumeFile } from './talent-resume.service';
import { assertRecruitmentEditor,canWriteRecruitment,isCurrentRecruitmentActor,recruitmentActorSelect,type RecruitmentActor } from './talent-recruitment-policy';
import { TALENT_SOURCE_CHANNELS } from './talent.constants';
import { CreateTalentDto } from './dto/create-talent.dto';
import { RecruitmentMailboxGateway, normalizeRecruitmentMailboxPage, recruitmentMailUnits } from './recruitment-mail-gateway';
import { ClassifyRecruitmentMailDto, RecruitmentMailReviewQueryDto } from './recruitment-intakes.dto';
import { StartRecruitmentBackfillDto } from './recruitment-intakes.dto';
import { ApprovedMailBackfill, backfillStateId, decodeBackfillCursor, encodeBackfillCursor } from './recruitment-mail-backfill';
import { lockRecruitmentSources, recruitmentSourceTx, sourceFingerprint, sourceOwner } from './recruitment-postings.service';
import { AssociateRecruitmentIntakeDto, CloseRecruitmentIntakeDto, ConfirmRecruitmentIntakeDto, CreateRecruitmentIntakeDto, ParseRecruitmentIntakeDto, RecruitmentIntakeQueryDto, SyncRecruitmentMailboxDto, UpdateRecruitmentIntakeDto } from './recruitment-intakes.dto';
import type { RecruitmentIntakePendingReason, RecruitmentIntakeView, RecruitmentMailboxSyncView, RecruitmentMailboxReadProgress } from './recruitment-intakes.types';
import { intakeFollowUpSources, selectIntakeFollowUpSource, transferIntakeFollowUpPlan } from './talent-follow-up-transfer';
import {INTAKE_BATCH_RESERVE,INTAKE_MATERIAL_LIMIT,materialUsage,requireMaterialSpace} from '@/storage/intake-storage-quota';
import { IntakeMergeReferenceDto, MergeRecruitmentIntakesDto } from './recruitment-intakes.dto';
import {CheckRecruitmentIntakesMergeDto,UndoRecruitmentIntakesMergeDto} from './recruitment-intakes.dto';
import {checkIntakeIdentity,IntakeIdentitySource} from './recruitment-intake-identity';
import {captureMergeUndo,resolveMergeUndo,assertMergeUndoSafe,hasUndoSnapshot,type MergeUndoPlan} from './recruitment-intake-merge-undo';
import {classifyFiling,searchFilingCandidates} from './recruitment-intake-matching';
import { inRecruitmentDemandScope } from './recruitment-progress-sql';

const include = { files: { orderBy: { createdAt: 'asc' } } } satisfies Prisma.RecruitmentIntakeInclude;
type Intake = Prisma.RecruitmentIntakeGetPayload<{ include: typeof include }>;
const OPEN = ['awaiting_resume','pending_review','needs_material'];
const PARSE_MS = 150000;
const LEASE_MS = 120000;
const MATERIAL_ISSUES = ['link_only','missing_material','body_too_large','notification_only','unsupported_attachment','file_too_large'];
const pendingContact = (field: 'name' | 'phone') => Prisma.sql`
  COALESCE(NULLIF(BTRIM(i.candidate_draft->>${field}), ''),
    CASE WHEN i.parse_status='succeeded' THEN NULLIF(BTRIM(i.parse_result->'fields'->>${field}), '') END)`;
const receiptFiles = Prisma.sql`
  FROM recruitment_intake_files f JOIN recruitment_intakes origin ON origin.id=f.intake_id
  WHERE (origin.id=i.id OR origin.associated_to_id=i.id) AND origin.deleted_at IS NULL AND origin.material_expired_at IS NULL`;
const pendingReasonSql = Prisma.sql`CASE
  WHEN i.deleted_at IS NOT NULL OR i.material_expired_at IS NOT NULL OR i.associated_to_id IS NOT NULL
    OR i.candidate_id IS NOT NULL OR i.state NOT IN (${Prisma.join(OPEN)}) THEN NULL
  WHEN i.state='awaiting_resume' THEN 'awaiting_resume'
  WHEN NOT EXISTS (SELECT 1 ${receiptFiles})
    AND NOT EXISTS (
      SELECT 1 FROM recruitment_intakes origin WHERE (origin.id=i.id OR origin.associated_to_id=i.id)
        AND origin.deleted_at IS NULL AND origin.material_expired_at IS NULL AND NULLIF(BTRIM(origin.body_text),'') IS NOT NULL
        AND NOT (origin.issues && ARRAY[${Prisma.join(MATERIAL_ISSUES)}]::varchar[])
    ) THEN 'missing_attachment'
  WHEN i.source_notes LIKE '%单独收到的作品集，归属待核实%'
    OR EXISTS (SELECT 1 ${receiptFiles}
      HAVING count(*)>0 AND bool_and(BTRIM(f.file_name) ~* '^(作品集|portfolio)')) THEN 'portfolio_review'
  WHEN ${pendingContact('name')} IS NOT NULL AND COALESCE(${pendingContact('phone')}, '') !~ '^1[0-9]{10}$'
    THEN 'missing_phone'
  ELSE 'identity_review'
END`;
const undoActions = ['merge_intakes', 'confirm_intake'];
function undoKind(row: Pick<RecruitmentIntakeView,'candidateId'|'applicationId'|'deletedAt'|'associatedFromIds'>,
  event: {action:string;metadata:Prisma.JsonValue}|undefined): RecruitmentIntakeView['undoKind'] {
  if(!event||!row.candidateId||row.applicationId||row.deletedAt)return undefined;
  if(row.associatedFromIds.length)return 'merge';
  if(event.action==='merge_intakes')return hasUndoSnapshot(event.metadata)?'filing':'merge';
  if(hasUndoSnapshot(event.metadata))return 'filing';
}
function assertUndoActor(actor:RecruitmentActor,plan:MergeUndoPlan){
  if(plan.snapshot.archivesNewCandidate&&actor.id!==plan.event.actorId&&!canWriteRecruitment(actor))
    throw new ForbiddenException('撤销会归档本次新建的人才。请由原经办人或有招聘管理权限的人员办理。');
}
function json(value: unknown): Prisma.InputJsonValue { return JSON.parse(JSON.stringify(value)); }
function text(value: unknown, max: number): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new BadRequestException('资料文本格式或长度无效');
  return value.trim() || null;
}
export function recruitmentFollowUpDate(value: unknown): Date | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !isISO8601(value,{ strict:true,strictSeparator:true }) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new BadRequestException('下次跟进时间须为有效且包含时区的完整日期时间');
  }
  return new Date(value);
}

@Injectable()
export class RecruitmentIntakesService implements OnModuleDestroy {
  private readonly extracting=new Map<string,string>();
  private readonly parsing = new Map<string, AbortController>();
  constructor(private readonly db: PrismaService, private readonly talents: TalentsService,
    private readonly recruitment: TalentRecruitmentService, private readonly storage: StorageService,
    private readonly resumes: TalentResumeService, private readonly mailbox: RecruitmentMailboxGateway) {}
  onModuleDestroy() { for (const controller of this.parsing.values()) controller.abort(); }

  private async lock(tx: Prisma.TransactionClient, user: AuthUser) {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('recruitment-intake-ledger',0))`;
    await tx.$queryRaw`SELECT id FROM users WHERE id=${user.id}::uuid FOR SHARE`;
    return assertRecruitmentEditor(tx,user);
  }
  private revision(row: RecruitmentIntake, expected: number) {
    if (!Number.isInteger(expected) || row.revision !== expected) throw new ConflictException('收件资料已更新，请保留输入并刷新后重试');
  }
  private open(row: RecruitmentIntake) {
    if(row.materialExpiredAt)throw new ConflictException('原收件材料已按30天规则清理，记录保留；新材料请重新登记收件');
    if(row.deletedAt)throw new ConflictException('收件已删除，请先恢复后办理');
    if (!OPEN.includes(row.state) || row.associatedToId) throw new ConflictException('该来源待办已办结或关闭，不能继续修改');
  }
  private async row(tx: Prisma.TransactionClient, id: string) {
    const row = await tx.recruitmentIntake.findUnique({ where:{id},include });
    if (!row) throw new NotFoundException('简历收件不存在');
    return row;
  }
  private async event(tx: Prisma.TransactionClient, row: RecruitmentIntake, user: AuthUser, action: string,
    reason: string | null = null, extra: Record<string,unknown> = {}) {
    const metadata = json({ state:row.state,revision:row.revision,candidateId:row.candidateId,applicationId:row.applicationId,...extra });
    await tx.recruitmentIntakeEvent.create({ data:{intakeId:row.id,revision:row.revision,actorId:user.id,action,reason,metadata} });
    await tx.auditLog.create({ data:{userId:user.id,action,entityType:'recruitment_intake',entityId:row.id,newValue:metadata} });
  }
  private mapping(row:RecruitmentIntake) {
    const snapshot=row.postingSnapshot as Record<string,unknown>|null;
    return {postingId:row.postingId,postingRevision:typeof snapshot?.revision==='number'?snapshot.revision:null,demandId:row.demandId};
  }
  private async context(tx: Prisma.TransactionClient, input: Partial<CreateRecruitmentIntakeDto>, old?: RecruitmentIntake) {
    if (input.ownerId !== undefined && (typeof input.ownerId !== 'string' || !input.ownerId)) {
      throw new BadRequestException('请选择当前具备招聘经办权限的负责人');
    }
    const ownerId = input.ownerId ?? old?.ownerId;
    if (ownerId) await sourceOwner(tx,ownerId);
    const data: Prisma.RecruitmentIntakeUncheckedUpdateInput = {};
    if (input.ownerId !== undefined) data.ownerId=input.ownerId;
    if (input.sourceChannel !== undefined) {
      if (input.sourceChannel !== null && !(TALENT_SOURCE_CHANNELS as readonly string[]).includes(input.sourceChannel)) throw new BadRequestException('请核对实际来源渠道');
      data.sourceChannel=input.sourceChannel;
    }
    if (input.state !== undefined) {
      if (!OPEN.includes(input.state)) throw new BadRequestException('请通过对应办理动作完成或关闭待办');
      data.state=input.state;
    }
    if (input.positionName !== undefined) data.positionName=text(input.positionName,100);
    if (input.sourceNotes !== undefined) data.sourceNotes=text(input.sourceNotes,2000);
    if (input.nextFollowUpAt !== undefined) data.nextFollowUpAt=recruitmentFollowUpDate(input.nextFollowUpAt);
    if (input.candidateDraft !== undefined) data.candidateDraft=input.candidateDraft == null ? Prisma.DbNull : json(input.candidateDraft);
    if (input.applicationDraft !== undefined) data.applicationDraft=input.applicationDraft == null ? Prisma.DbNull : json(input.applicationDraft);
    const mappingChanged = !old || (input.postingId !== undefined && input.postingId !== old.postingId)
      || (input.demandId !== undefined && input.demandId !== old.demandId);
    if ((input.postingId !== undefined || input.demandId !== undefined) && mappingChanged) {
      const postingId=input.postingId !== undefined ? input.postingId : old?.postingId ?? null;
      const posting=postingId ? await tx.recruitmentPosting.findUnique({where:{id:postingId}}) : null;
      if (postingId && !posting?.active) throw new BadRequestException('请选择当前有效的外部职位登记');
      const demandId=input.demandId !== undefined ? input.demandId : posting?.verifiedIdentity ? posting.demandId : old?.demandId ?? null;
      if (posting?.verifiedIdentity && demandId && posting.demandId!==demandId) throw new ConflictException('所选需求与已核对职位的当前归属不一致');
      for (const associatedDemandId of new Set([demandId,posting?.demandId].filter((id):id is string=>!!id))) {
        const demand=await tx.recruitmentDemand.findUnique({where:{id:associatedDemandId},select:{id:true,deletedAt:true,mergedIntoId:true}});
        if (!demand || demand.deletedAt) throw new BadRequestException('需求不存在或已删除，请选择当前招聘需求');
        if (demand.mergedIntoId && posting?.verifiedIdentity !== true) throw new BadRequestException('需求已归并，请选择主需求');
      }
      data.postingId=postingId; data.demandId=demandId;
      data.postingSnapshot=posting ? json({postingId:posting.id,revision:posting.revision,demandId:posting.verifiedIdentity ? posting.demandId : null,
        verifiedIdentity:posting.verifiedIdentity,channel:posting.channel,name:posting.name,url:posting.url,externalId:posting.externalId}) : Prisma.DbNull;
    }
    return data;
  }
  private async related(tx: Prisma.TransactionClient,id: string) {
    return tx.recruitmentIntake.findMany({where:{associatedToId:id},include,orderBy:{createdAt:'asc'}});
  }
  private async mergeSources(tx:Prisma.TransactionClient,primaryId:string,references:IntakeMergeReferenceDto[]=[]){
    if(references.length>19||new Set([primaryId,...references.map(row=>row.id)]).size!==references.length+1)throw new BadRequestException('请选择不同的收件记录，单次最多20条');
    const sources:Intake[]=[];
    for(const reference of references){
      const source=await this.row(tx,reference.id);this.revision(source,reference.expectedRevision);this.open(source);
      if(source.parseStatus==='processing')throw new ConflictException('请等待所有简历解析结束后再合并');
      sources.push(source,...await this.related(tx,source.id));
    }
    for(const source of sources)if(source.deletedAt||source.materialExpiredAt||source.parseStatus==='processing')throw new ConflictException('关联收件已删除、已清理或正在解析，请重新核对');
    return sources;
  }
  private async attachMergedFiles(tx:Prisma.TransactionClient,candidateId:string,files:Intake['files']){
    const existing=await tx.talentResumeFile.findMany({where:{candidateId},orderBy:{sortOrder:'asc'}});
    if(existing.length>=3)return 0;
    const hashes=new Set<string>(),keys=new Set(existing.map(file=>file.objectKey));
    const digest=async(file:{objectKey:string;fileSize:number})=>{
      const bytes=file.objectKey.startsWith('recruitment-intake/')?await this.storage.readIntakeFile(file.objectKey):await this.storage.readTalentResumeFile(file.objectKey);
      if(bytes.length!==file.fileSize)throw new ConflictException('简历文件已变化，请重新核对后合并');
      return createHash('sha256').update(bytes).digest('hex');
    };
    for(const file of existing)hashes.add(await digest(file));
    let added=0;
    // Keep original receipt files as history; only the three primary talent references are capped.
    for(const file of [...files].sort((a,b)=>b.createdAt.getTime()-a.createdAt.getTime())){
      if(existing.length+added>=3)break;
      if(!file.objectKey.startsWith('recruitment-intake/'))throw new BadRequestException('附件归属校验失败');
      if(keys.has(file.objectKey))continue;
      const hash=await digest(file);if(hashes.has(hash))continue;hashes.add(hash);
      await tx.talentResumeFile.create({data:{candidateId,objectKey:file.objectKey,fileName:file.fileName,mimeType:file.mimeType,fileSize:file.fileSize,sortOrder:existing.length+added,uploadedById:file.uploadedById}});
      keys.add(file.objectKey);added++;
    }
    return added;
  }
  private async bindMergedSources(tx:Prisma.TransactionClient,sources:Intake[],primaryId:string,candidateId:string,user:AuthUser){
    for(const source of sources){
      const row=await tx.recruitmentIntake.update({where:{id:source.id},data:{candidateId,associatedToId:primaryId,state:'closed',closeReason:'已合并入人才库，投递记录保留',revision:{increment:1},updatedAt:new Date()}});
      await this.event(tx,row,user,'merge_intake',null,{primaryIntakeId:primaryId});
    }
  }
  private requireSameIdentity(rows:IntakeIdentitySource[],target?:unknown){const check=checkIntakeIdentity(rows,target);if(!check.allowed)throw new BadRequestException(check.issues.join('；'));return check;}
  private async requireFilingDecision(tx:Prisma.TransactionClient,rows:Intake[],decision:'existing'|'new'|'new_after_review',candidateId?:string){
    const found=await searchFilingCandidates(tx,rows),check=classifyFiling(rows,found.items,found.limited);
    const allowed=decision==='existing'?check.kind==='existing'&&check.matchedCandidateId===candidateId
      :decision==='new'?check.kind==='new'&&check.canCreate:check.kind==='review'&&check.canCreate;
    if(!allowed)throw new ConflictException('入库判断已变化，请重新检查后办理；尚未改动任何人才档案。');
  }
  private async notUndone(tx:Prisma.TransactionClient,requestId:string){
    if(await tx.recruitmentIntakeEvent.findFirst({where:{action:'undo_merge',metadata:{path:['mergeRequestId'],equals:requestId}}}))throw new ConflictException('该入库请求已撤销，请重新核对并发起新的办理。');
  }
  async checkMerge(input:CheckRecruitmentIntakesMergeDto,user:AuthUser){
    return this.db.$transaction(async tx=>{await lockRecruitmentSources(tx,user);await this.lock(tx,user);const primary=await this.row(tx,input.intakes[0].id);this.revision(primary,input.intakes[0].expectedRevision);this.open(primary);
      if(primary.parseStatus==='processing')throw new ConflictException('请等待所有简历解析结束后再合并');
      const rows=[primary,...await this.related(tx,primary.id),...await this.mergeSources(tx,primary.id,input.intakes.slice(1))];
      if(rows.some(row=>row.deletedAt||row.materialExpiredAt||row.parseStatus==='processing'))throw new ConflictException('投递已变化、清理或正在解析，请刷新后核对');
      const target=input.existingCandidateId?await tx.talentCandidate.findFirst({where:{id:input.existingCandidateId,deletedAt:null}}):undefined;
      if(input.existingCandidateId&&!target)throw new NotFoundException('所选人才不存在或已删除，请重新选择');
      return checkIntakeIdentity(rows,target);
    },recruitmentSourceTx);
  }
  async filingCheck(input:CheckRecruitmentIntakesMergeDto,user:AuthUser){
    return this.db.$transaction(async tx=>{
      await lockRecruitmentSources(tx,user);await this.lock(tx,user);
      const primary=await this.row(tx,input.intakes[0].id);this.revision(primary,input.intakes[0].expectedRevision);this.open(primary);
      const rows=[primary,...await this.related(tx,primary.id),...await this.mergeSources(tx,primary.id,input.intakes.slice(1))];
      if(rows.some(row=>row.deletedAt||row.materialExpiredAt||row.parseStatus==='processing'))throw new ConflictException('投递已变化、清理或正在解析，请刷新后重新检查');
      const candidates=await searchFilingCandidates(tx,rows);return classifyFiling(rows,candidates.items,candidates.limited,rows.filter(row=>!input.intakes.some(selected=>selected.id===row.id)).map(row=>row.id));
    },recruitmentSourceTx);
  }
  async mergeUndo(id:string,user:AuthUser){
    return this.db.$transaction(async tx=>{await this.lock(tx,user);const actor=await assertRecruitmentEditor(tx,user),plan=await resolveMergeUndo(tx,id);
      if(!plan)return {allowed:false,reason:'没有可安全恢复的入库记录。请核对原收件和人才档案。',eventId:null,rootIntakeId:id,receiptCount:0,expectedRevision:0};
      let reason='';try{assertUndoActor(actor,plan);await assertMergeUndoSafe(tx,plan);}catch(error){if(!(error instanceof ConflictException)&&!(error instanceof ForbiddenException))throw error;reason=error.message;}
      const receiptCount=plan.snapshot.before.length;
      return {allowed:!reason,reason,eventId:plan.event.id,rootIntakeId:plan.event.intakeId,receiptCount,expectedRevision:plan.rows.find(row=>row.id===plan.event.intakeId)?.revision??0,
        undoKind:receiptCount===1?'filing':'merge',archivesNewCandidate:plan.snapshot.archivesNewCandidate===true};
    },recruitmentSourceTx);
  }
  async undoMerge(id:string,input:UndoRecruitmentIntakesMergeDto,user:AuthUser){
    const reason=text(input.reason,500);if(!reason)throw new BadRequestException('请填写撤销原因');let rootId=id;
    await this.db.$transaction(async tx=>{const actor=await lockRecruitmentSources(tx,user);await this.lock(tx,user);
      const repeated=await tx.recruitmentIntakeEvent.findFirst({where:{action:'undo_merge',metadata:{path:['requestId'],equals:input.requestId}}});
      if(repeated){const meta=repeated.metadata as Record<string,unknown>;if(repeated.actorId!==user.id)throw new ForbiddenException('该撤销请求不属于当前经办人');if(repeated.intakeId!==id||meta.mergeEventId!==input.eventId||repeated.reason!==reason)throw new ConflictException('该撤销请求已用于其他内容');rootId=repeated.intakeId;return;}
      const plan=await resolveMergeUndo(tx,id);if(!plan||plan.event.intakeId!==id||plan.event.id!==input.eventId)throw new ConflictException('入库记录已变化或缺少恢复证据，请刷新后核对');
      rootId=plan.event.intakeId;const primary=plan.rows.find(row=>row.id===rootId)!;this.revision(primary,input.expectedRevision);
      assertUndoActor(actor,plan);
      await tx.$queryRaw`SELECT id FROM talent_candidates WHERE id=${plan.snapshot.candidateId}::uuid FOR UPDATE`;await assertMergeUndoSafe(tx,plan);
      await tx.talentResumeFile.deleteMany({where:{candidateId:plan.snapshot.candidateId,id:{in:plan.snapshot.addedFileIds}}});
      if(plan.snapshot.archivesNewCandidate){
        await tx.talentCandidate.update({where:{id:plan.snapshot.candidateId},data:{deletedAt:new Date(),updatedById:user.id}});
        await tx.auditLog.create({data:{userId:user.id,action:'archive_talent_after_intake_undo',entityType:'talent_candidate',entityId:plan.snapshot.candidateId,
          newValue:{intakeId:rootId,filingEventId:plan.event.id,archived:true}}});
      }
      await tx.$executeRaw`SELECT set_config('app.recruitment_merge_undo','on',true)`;
      for(const before of plan.snapshot.before){const {id:sourceId,revision:_revision,...fields}=before;const current=plan.rows.find(row=>row.id===sourceId)!;if(current.revision===before.revision)continue;const restored={...current,...fields,revision:current.revision+1,updatedAt:new Date()};
        await this.event(tx,restored,user,sourceId===rootId?'undo_merge':'undo_merge_source',reason,{mergeEventId:plan.event.id,mergeRequestId:plan.snapshot.mergeRequestId,requestId:input.requestId,rootIntakeId:rootId,previousRevision:current.revision,restore:fields,receiptCount:plan.snapshot.before.length,removedFileReferences:sourceId===rootId?plan.snapshot.addedFileIds.length:0});
        await tx.recruitmentIntake.update({where:{id:sourceId},data:{...fields,revision:{increment:1},updatedAt:restored.updatedAt}});}
      await tx.$executeRaw`SELECT set_config('app.recruitment_merge_undo','off',true)`;
    },recruitmentSourceTx);return this.detail(rootId,user);
  }
  async merge(input:MergeRecruitmentIntakesDto,user:AuthUser){
    await assertRecruitmentEditor(this.db,user);
    if(input.samePersonConfirmed!==true||!input.intakes?.length||input.intakes.length>20||new Set(input.intakes.map(row=>row.id)).size!==input.intakes.length)throw new BadRequestException('请勾选不同收件并核实为同一人，单次最多20条');
    const fingerprint=sourceFingerprint({kind:'merge_intakes',...input});
    const primaryId=input.intakes[0].id;
    await this.db.$transaction(async tx=>{
      await lockRecruitmentSources(tx,user);await this.lock(tx,user);
      await this.notUndone(tx,input.requestId);
      const previous=await tx.recruitmentIntake.findUnique({where:{confirmRequestId:input.requestId}});
      if(previous){
        if(previous.confirmedById!==user.id)throw new ForbiddenException('该办理请求不属于当前经办人');
        if(previous.id!==primaryId||previous.confirmFingerprint!==fingerprint)throw new ConflictException('该办理请求已用于其他内容');
        return;
      }
      if(input.filingDecision)await tx.$executeRaw`LOCK TABLE talent_candidates IN EXCLUSIVE MODE`;
      const primary=await this.row(tx,primaryId);this.revision(primary,input.intakes[0].expectedRevision);this.open(primary);
      if(primary.parseStatus==='processing')throw new ConflictException('请等待所有简历解析结束后再合并');
      const related=await this.related(tx,primary.id),additional=await this.mergeSources(tx,primary.id,input.intakes.slice(1));
      const sources=[...related,...additional];
      for(const row of sources)if(row.deletedAt||row.materialExpiredAt||row.parseStatus==='processing')throw new ConflictException('关联收件已变化，请重新核对');
      await tx.$queryRaw`SELECT id FROM talent_candidates WHERE id=${input.existingCandidateId}::uuid FOR UPDATE`;
      const target=await tx.talentCandidate.findFirst({where:{id:input.existingCandidateId,deletedAt:null}});
      if(!target)throw new NotFoundException('所选人才不存在或已删除，请重新选择');
      if(input.filingDecision)await this.requireFilingDecision(tx,[primary,...sources],input.filingDecision,target.id);
      this.requireSameIdentity([primary,...sources],target);
      const fileIdsBefore=(await tx.talentResumeFile.findMany({where:{candidateId:target.id},select:{id:true}})).map(row=>row.id);
      const added=await this.attachMergedFiles(tx,target.id,[...primary.files,...sources.flatMap(row=>row.files)]);
      await this.bindMergedSources(tx,sources,primary.id,target.id,user);
      const row=await tx.recruitmentIntake.update({where:{id:primary.id},data:{state:'completed',candidateId:target.id,confirmRequestId:input.requestId,confirmFingerprint:fingerprint,confirmedById:user.id,revision:{increment:1},updatedAt:new Date()}});
      const mergeUndo=await captureMergeUndo(tx,[primary,...sources],target.id,input.requestId,fileIdsBefore);
      await this.event(tx,row,user,'merge_intakes',null,{intakeIds:input.intakes.map(item=>item.id),fileCount:added,receiptCount:sources.length+1,mergeUndo,...(input.filingDecision?{filingDecision:input.filingDecision}:{})});
    },recruitmentSourceTx);
    return this.detail(primaryId,user);
  }
  private async enrichMatches(items:RecruitmentIntakeView[]){
    if(!items.length)return;
    const pending=items.filter(row=>!row.deletedAt&&!row.materialExpiredAt&&!row.associatedToId&&!row.candidateId&&row.parseStatus!=='processing'&&OPEN.includes(row.state));
    if(pending.length){
      const children=await this.db.recruitmentIntake.findMany({where:{associatedToId:{in:pending.map(row=>row.id)}},select:{id:true,associatedToId:true,candidateDraft:true,parseStatus:true,parseResult:true,subject:true,deletedAt:true,materialExpiredAt:true}});
      const sources=pending.map(row=>({...row,subject:row.mail?.subject})),found=await searchFilingCandidates(this.db,[...sources,...children]);
      for(const row of pending){const related=children.filter(child=>child.associatedToId===row.id);const check=classifyFiling([{...row,subject:row.mail?.subject},...related],found.items,found.limited,related.map(child=>child.id));
        row.filingCheck=related.some(child=>child.deletedAt||child.materialExpiredAt||child.parseStatus==='processing')?{...check,kind:'review',canCreate:false,matchedCandidateId:null,uneditableSourceIds:related.map(child=>child.id),message:'原关联投递已变化，请核对原记录后办理。'}:check;
      }
    }
    const identity=(row:RecruitmentIntakeView,field:'phone'|'email')=>{
      const parsed=row.parseStatus==='succeeded'?(row.parseResult as {fields?:Record<string,unknown>}|null)?.fields:null;
      const raw=row.candidateDraft?.[field]??parsed?.[field];
      if(typeof raw!=='string')return '';
      const value=raw.trim();
      if(field==='phone')return /^1\d{10}$/.test(value)?value:'';
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)||/@(?:[^@]+\.)?(?:zhipin|51job|liepin|zhaopin)\.com$/i.test(value))return '';
      return value.toLowerCase();
    };
    const phones=[...new Set(items.map(row=>identity(row,'phone')).filter(Boolean))],emails=[...new Set(items.map(row=>identity(row,'email')).filter(Boolean))];
    const ids=[...new Set(items.flatMap(row=>row.candidateId?[row.candidateId]:[]))];
    const filingEvents=ids.length?await this.db.recruitmentIntakeEvent.findMany({
      where:{intakeId:{in:items.filter(row=>row.candidateId).map(row=>row.id)},action:{in:undoActions}},
      orderBy:{revision:'desc'},distinct:['intakeId'],select:{intakeId:true,action:true,metadata:true},
    }):[];
    const filingByIntake=new Map(filingEvents.map(event=>[event.intakeId,event]));
    const candidates=await this.db.talentCandidate.findMany({where:{deletedAt:null,OR:[...(ids.length?[{id:{in:ids}}]:[]),...(phones.length?[{phone:{in:phones}}]:[]),...emails.map(email=>({email:{equals:email,mode:Prisma.QueryMode.insensitive}}))]},select:{id:true,name:true,phone:true,email:true}});
    const counts=ids.length?await this.db.$queryRaw<Array<{id:string;total:bigint}>>(Prisma.sql`
      SELECT COALESCE(i.candidate_id,p.candidate_id) AS id,count(*) AS total
      FROM recruitment_intakes i LEFT JOIN recruitment_intakes p ON p.id=i.associated_to_id
      WHERE COALESCE(i.candidate_id,p.candidate_id) IN (${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))})
      GROUP BY COALESCE(i.candidate_id,p.candidate_id)`):[];
    const contact=(alias:'i'|'o',field:'phone'|'email')=>Prisma.raw(`COALESCE(NULLIF(BTRIM(${alias}.candidate_draft->>'${field}'),''),CASE WHEN ${alias}.parse_status='succeeded' THEN NULLIF(BTRIM(${alias}.parse_result->'fields'->>'${field}'),'') END)`);
    const ip=contact('i','phone'),op=contact('o','phone'),ie=contact('i','email'),oe=contact('o','email');
    const duplicateRows=await this.db.$queryRaw<Array<{id:string;total:bigint}>>(Prisma.sql`SELECT i.id,(SELECT count(*) FROM recruitment_intakes o WHERE o.id<>i.id AND o.deleted_at IS NULL AND o.associated_to_id IS NULL AND o.state IN (${Prisma.join(OPEN)}) AND (
      (${ip} IS NOT NULL AND ${op}=${ip}) OR (${ie} IS NOT NULL AND LOWER(${ie}) !~ '@([^@]+[.])?(zhipin|51job|liepin|zhaopin)[.]com$' AND LOWER(${oe})=LOWER(${ie}))
      OR EXISTS(SELECT 1 FROM recruitment_intake_files a JOIN recruitment_intake_files b ON a.fingerprint=b.fingerprint WHERE a.intake_id=i.id AND b.intake_id=o.id))) AS total
      FROM recruitment_intakes i WHERE i.id IN (${Prisma.join(items.map(row=>Prisma.sql`${row.id}::uuid`))})`);
    for(const row of items){
      const filing=filingByIntake.get(row.id);
      row.mergeRecord=!!row.candidateId&&(row.associatedFromIds.length>0||filing?.action==='merge_intakes');
      row.undoKind=undoKind(row,filing);
      row.candidateName=candidates.find(candidate=>candidate.id===row.candidateId)?.name??null;
      row.receiptCount=row.candidateId?Number(counts.find(count=>count.id===row.candidateId)?.total??1):row.associatedFromIds.length+1;
      row.duplicateCount=Number(duplicateRows.find(item=>item.id===row.id)?.total??0);
      row.candidateMatches=!row.candidateId?candidates.filter(candidate=>candidate.phone===identity(row,'phone')||!!candidate.email&&candidate.email.toLowerCase()===identity(row,'email')).slice(0,3).map(candidate=>({id:candidate.id,name:candidate.name,reason:candidate.phone===identity(row,'phone')?'phone' as const:'email' as const})):[];
    }
  }
  private async view(row: Intake, detail=false, summary?: { related: Intake[]; ownerName: string|null; demand: RecruitmentIntakeView['demand'] }): Promise<RecruitmentIntakeView> {
    const related=summary?.related ?? (detail ? await this.related(this.db,row.id) : []);
    const files=[...(row.materialExpiredAt?[]:row.files),...related.filter(source=>!source.materialExpiredAt).flatMap(source=>source.files)];
    const ownerName=summary ? summary.ownerName : (await this.db.user.findUnique({where:{id:row.ownerId},select:{name:true}}))?.name ?? null;
    const mailRow=row.transport==='email' ? row : related.find(source=>source.transport==='email');
    const protectedMaterial=!!(row.candidateId||row.applicationId||row.associatedToId||related.length||detail&&await this.db.talentResumeFile.count({where:{objectKey:{in:files.map(file=>file.objectKey)}}}));
    let retentionActive=false;
    if(detail&&row.transport==='email'&&row.mailboxKey&&!protectedMaterial){const policy=await this.db.recruitmentMailboxAutomation.findFirst({where:{scopeKey:row.mailboxKey,cleanupEnabled:true}});if(policy){try{const actor=await this.db.user.findUnique({where:{id:policy.authorizedById},select:recruitmentActorSelect});retentionActive=!!actor&&isCurrentRecruitmentActor(actor)&&actor.sysRole==='system_admin'&&this.mailbox.select(policy.mailboxId).sourceKey===row.mailboxKey;}catch{/* Unknown source does not promise a deletion deadline. */}}}
    const lastUndo=detail&&retentionActive?await this.db.recruitmentIntakeEvent.findFirst({where:{intakeId:row.id,action:{in:['undo_merge','undo_merge_source']}},orderBy:{createdAt:'desc'},select:{createdAt:true}}):null;
    const retentionStart=Math.max(row.createdAt.getTime(),lastUndo?.createdAt.getTime()??0);
    const mergeRecord=!!row.candidateId&&related.length>0;
    const result: RecruitmentIntakeView={mergeRecord,id:row.id,revision:row.revision,deletedAt:row.deletedAt?.toISOString()??null,materialExpiredAt:row.materialExpiredAt?.toISOString()??null,materialRemovedAt:row.materialRemovedAt?.toISOString()??null,
      materialRetainUntil:retentionActive?new Date(retentionStart+30*86400000).toISOString():null,materialProtected:protectedMaterial,state:row.state as RecruitmentIntakeView['state'],transport:row.transport as 'manual'|'email',
      ownerId:row.ownerId,ownerName,sourceChannel:row.sourceChannel,postingId:row.postingId,demandId:row.demandId,
      ...(summary ? {demand:summary.demand} : {}),
      positionName:row.positionName,sourceNotes:row.sourceNotes,nextFollowUpAt:row.nextFollowUpAt?.toISOString() ?? null,
      candidateDraft:row.candidateDraft as Record<string,unknown>|null,applicationDraft:row.applicationDraft as Record<string,unknown>|null,
      parseStatus:row.parseStatus as RecruitmentIntakeView['parseStatus'],parseResult:row.parseResult as Record<string,unknown>|null,parseMessage:row.parseMessage,
      issues:[...new Set([...row.issues.filter(issue=>issue!=='source_unverified'&&!(files.length&&MATERIAL_ISSUES.includes(issue))),...(!row.sourceChannel?['source_unverified']:[])])],files:files.map(file=>({id:file.id,fileName:file.fileName,mimeType:file.mimeType,fileSize:file.fileSize,
        url:`/recruitment-intakes/${row.id}/files/${file.id}`,createdAt:file.createdAt.toISOString()})),candidateId:row.candidateId,applicationId:row.applicationId,
      candidateUrl:row.candidateId ? `/talents?candidateId=${row.candidateId}` : null,
      applicationUrl:row.applicationId ? `/talents?candidateId=${row.candidateId}&applicationId=${row.applicationId}` : null,
      associatedToId:row.associatedToId,associatedFromIds:related.map(source=>source.id),closeReason:row.closeReason,
      mail:mailRow ? {messageId:mailRow.messageId!,receivedAt:mailRow.receivedAt!.toISOString(),subject:mailRow.subject ?? '',bodyText:mailRow.bodyText ?? '',sourcePartId:mailRow.sourcePartId!,...(typeof this.mailbox.sourceForKey==='function'?this.mailbox.sourceForKey(mailRow.mailboxKey):{mailboxId:null,mailboxName:null})} : null,
      createdAt:row.createdAt.toISOString(),updatedAt:row.updatedAt.toISOString()};
    if(detail) {
      result.followUpSources=intakeFollowUpSources(row,related);
      const events=await this.db.recruitmentIntakeEvent.findMany({where:{intakeId:row.id},orderBy:{revision:'asc'}});
      const filing=events.filter(event=>undoActions.includes(event.action)).slice(-1)[0];
      result.mergeRecord=mergeRecord||!!row.candidateId&&filing?.action==='merge_intakes';
      result.undoKind=undoKind(result,filing);
      const [reason]=await this.db.$queryRaw<Array<{pending_reason:RecruitmentIntakePendingReason|null}>>`
        SELECT ${pendingReasonSql} AS pending_reason FROM recruitment_intakes i WHERE i.id=${row.id}::uuid`;
      result.pendingReason=reason?.pending_reason??null;
      const names=new Map((await this.db.user.findMany({where:{id:{in:events.map(e=>e.actorId)}},select:{id:true,name:true}})).map(actor=>[actor.id,actor.name]));
      result.events=events.map(e=>({id:e.id,action:e.action,revision:e.revision,actorName:names.get(e.actorId) ?? null,reason:e.reason,createdAt:e.createdAt.toISOString(),metadata:e.metadata as Record<string,unknown>}));
    }
    return result;
  }
  private async expireParsing(user:AuthUser,id?:string) {
    await this.db.$transaction(async tx=>{
      await this.lock(tx,user);
      const rows=await tx.recruitmentIntake.findMany({where:{deletedAt:null,...(id?{id}:{}),state:{in:OPEN},parseStatus:'processing',parseDeadlineAt:{lte:new Date()}}});
      for(const old of rows) {
        const row=await tx.recruitmentIntake.update({where:{id:old.id},data:{state:'needs_material',parseStatus:'failed',parseToken:null,parseMessage:'解析超时或服务已中断，可重试或手工填写',revision:{increment:1},updatedAt:new Date()}});
        await this.event(tx,row,user,'parse_expired');
      }
    },recruitmentSourceTx);
  }
  async list(query:RecruitmentIntakeQueryDto,user:AuthUser) {
    await assertRecruitmentEditor(this.db,user); await this.expireParsing(user);
    const keyword=query.keyword?.trim();
    const clauses:Prisma.Sql[]=[query.candidateId?Prisma.sql`TRUE`:query.recordScope==='deleted'?Prisma.sql`i.deleted_at IS NOT NULL`:Prisma.sql`i.deleted_at IS NULL`];
    if(query.candidateId)clauses.push(Prisma.sql`(i.candidate_id=${query.candidateId}::uuid OR EXISTS(SELECT 1 FROM recruitment_intakes parent WHERE parent.id=i.associated_to_id AND parent.candidate_id=${query.candidateId}::uuid))`);
    if(query.grouped)clauses.push(Prisma.sql`i.associated_to_id IS NULL`);
    if(query.processingScope==='pending')clauses.push(Prisma.sql`i.state IN (${Prisma.join(OPEN)}) AND i.associated_to_id IS NULL AND i.material_expired_at IS NULL`);
    if(query.processingScope==='processed')clauses.push(Prisma.sql`(i.state IN ('completed','closed') OR i.material_expired_at IS NOT NULL)`);
    if(query.state)clauses.push(Prisma.sql`i.state=${query.state}`);
    if(query.pendingReason)clauses.push(Prisma.sql`(${pendingReasonSql})=${query.pendingReason}`);
    if(query.ownerId)clauses.push(Prisma.sql`i.owner_id=${query.ownerId}::uuid`);
    if(query.demandId)clauses.push(inRecruitmentDemandScope(Prisma.sql`i.demand_id`, query.demandId));
    if(query.postingId)clauses.push(Prisma.sql`i.posting_id=${query.postingId}::uuid`);
    if(query.sourceChannel)clauses.push(Prisma.sql`i.source_channel=${query.sourceChannel}`);
    if(keyword){
      const pattern=`%${keyword.replace(/[\\%_]/g,'\\$&')}%`;
      clauses.push(Prisma.sql`(i.position_name ILIKE ${pattern} OR i.source_notes ILIKE ${pattern} OR i.subject ILIKE ${pattern}
        OR i.candidate_draft->>'name' ILIKE ${pattern} OR i.candidate_draft->>'phone' ILIKE ${pattern}
        OR (i.parse_status='succeeded' AND (i.parse_result->'fields'->>'name' ILIKE ${pattern} OR i.parse_result->'fields'->>'phone' ILIKE ${pattern}))
        OR EXISTS (SELECT 1 FROM talent_candidates c WHERE c.id=i.candidate_id AND c.deleted_at IS NULL AND (c.name ILIKE ${pattern} OR c.phone ILIKE ${pattern}))
        OR EXISTS (SELECT 1 FROM recruitment_demands d LEFT JOIN positions p ON p.id=d.position_id LEFT JOIN departments dep ON dep.id=d.dept_id
          WHERE d.id=i.demand_id AND (COALESCE(p.name,d.raw_position) ILIKE ${pattern} OR d.recruitment_name ILIKE ${pattern}
            OR EXISTS (SELECT 1 FROM recruitment_demand_names n WHERE n.demand_id=d.id AND n.name ILIKE ${pattern})
            OR COALESCE(dep.name,d.raw_department) ILIKE ${pattern})))`);
    }
    if(query.workQueue)clauses.push(Prisma.sql`i.material_expired_at IS NULL`,Prisma.sql`i.associated_to_id IS NULL`,query.workQueue==='assignment'
      ? Prisma.sql`i.demand_id IS NULL AND i.state IN (${Prisma.join(OPEN)})`
      : Prisma.sql`i.demand_id IS NOT NULL AND i.state IN ('pending_review','needs_material')`);
    const where=Prisma.join(clauses,' AND ');
    // Order before LIMIT/OFFSET so later parsing/saving never moves an old receipt between pages.
    const {rows,total,related,owners,demands,reasons}=await this.db.$transaction(async tx=>{
      const ids=await tx.$queryRaw<Array<{id:string;pending_reason:RecruitmentIntakePendingReason|null}>>(Prisma.sql`
        SELECT i.id,${pendingReasonSql} AS pending_reason FROM recruitment_intakes i WHERE ${where}
        ORDER BY CASE WHEN i.transport='email' THEN i.received_at ELSE i.created_at END DESC,i.id ASC
        LIMIT ${query.pageSize} OFFSET ${(query.page-1)*query.pageSize}`);
      const [count]=await tx.$queryRaw<Array<{total:bigint}>>(Prisma.sql`SELECT count(*) AS total FROM recruitment_intakes i WHERE ${where}`);
      const hydrated=await tx.recruitmentIntake.findMany({where:{id:{in:ids.map(row=>row.id)}},include});
      const indexed=new Map(hydrated.map(row=>[row.id,row])),rows=ids.map(row=>indexed.get(row.id)!);
      const [related,owners,demands]=await Promise.all([
        tx.recruitmentIntake.findMany({where:{associatedToId:{in:ids.map(row=>row.id)}},include,orderBy:{createdAt:'asc'}}),
        tx.user.findMany({where:{id:{in:[...new Set(rows.map(row=>row.ownerId))]}},select:{id:true,name:true}}),
        tx.recruitmentDemand.findMany({where:{id:{in:[...new Set(rows.flatMap(row=>row.demandId?[row.demandId]:[]))]}},
          select:{id:true,recruitmentName:true,rawPosition:true,rawDepartment:true,deletedAt:true,position:{select:{name:true}},department:{select:{name:true}}}}),
      ]);
      return {rows,total:Number(count.total),related,owners,demands,reasons:new Map(ids.map(row=>[row.id,row.pending_reason]))};
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    const names=new Map(owners.map(row=>[row.id,row.name]));
    const demandMap=new Map(demands.map(row=>[row.id,{positionName:row.position?.name ?? row.rawPosition,recruitmentName:row.recruitmentName,departmentName:row.department?.name ?? row.rawDepartment,deleted:!!row.deletedAt}]));
    const items=await Promise.all(rows.map(row=>this.view(row,false,{ownerName:names.get(row.ownerId)??null,demand:row.demandId?demandMap.get(row.demandId)??null:null,
      related:query.candidateId?[]:related.filter(source=>source.associatedToId===row.id)})));
    for(const item of items)item.pendingReason=reasons.get(item.id)??null;
    await this.enrichMatches(items);
    return {items,total,page:query.page,pageSize:query.pageSize};
  }
  async detail(id:string,user:AuthUser) {
    await assertRecruitmentEditor(this.db,user); await this.expireParsing(user,id);
    return this.view(await this.row(this.db,id),true);
  }
  async create(input:CreateRecruitmentIntakeDto,user:AuthUser) {
    const id=await this.db.$transaction(async tx=>{
      await lockRecruitmentSources(tx,user);
      await this.lock(tx,user);
      const fingerprint=sourceFingerprint(input),old=await tx.recruitmentIntake.findUnique({where:{requestId:input.requestId}});
      if(old) {
        if(old.createdById!==user.id) throw new ForbiddenException('该登记请求不属于当前经办人');
        if(old.creationFingerprint!==fingerprint) throw new ConflictException('该登记请求已用于其他内容');
        return old.id;
      }
      const fields=await this.context(tx,{...input,ownerId:input.ownerId ?? user.id});
      const row=await tx.recruitmentIntake.create({data:{...fields as Prisma.RecruitmentIntakeUncheckedCreateInput,requestId:input.requestId,creationFingerprint:fingerprint,
        ownerId:input.ownerId ?? user.id,createdById:user.id,state:input.state ?? 'awaiting_resume',transport:'manual'}});
      await this.event(tx,row,user,'create_intake',null,{mapping:{before:null,after:this.mapping(row)}});return row.id;
    },recruitmentSourceTx);
    return this.detail(id,user);
  }
  async update(id:string,input:UpdateRecruitmentIntakeDto,user:AuthUser) {
    await this.db.$transaction(async tx=>{
      await lockRecruitmentSources(tx,user);
      await this.lock(tx,user);const old=await this.row(tx,id);this.revision(old,input.expectedRevision);this.open(old);
      const fields=await this.context(tx,input,old);
      const issues=old.issues.filter(issue=>!(issue==='source_unverified'&&input.sourceChannel)&&!(issue==='posting_unverified'&&(input.demandId||input.postingId)));
      const row=await tx.recruitmentIntake.update({where:{id},data:{...fields,issues,revision:{increment:1},updatedAt:new Date()}});
      await this.event(tx,row,user,'update_intake',null,{changedFields:Object.keys(fields),mapping:{before:this.mapping(old),after:this.mapping(row)}});
    },recruitmentSourceTx);
    return this.detail(id,user);
  }
  async close(id:string,input:CloseRecruitmentIntakeDto,user:AuthUser) {
    const reason=text(input.reason,2000);if(!reason)throw new BadRequestException('请填写关闭原因');
    await this.db.$transaction(async tx=>{
      await this.lock(tx,user);const old=await this.row(tx,id);this.revision(old,input.expectedRevision);this.open(old);
      const row=await tx.recruitmentIntake.update({where:{id},data:{state:'closed',closeReason:reason,parseToken:null,parseStatus:old.parseStatus==='processing'?'failed':old.parseStatus,revision:{increment:1},updatedAt:new Date()}});
      await this.event(tx,row,user,'close_intake',reason);
    },recruitmentSourceTx);
    this.parsing.get(id)?.abort();return this.detail(id,user);
  }
  async trash(id:string,expectedRevision:number,restore:boolean,user:AuthUser){
    await this.db.$transaction(async tx=>{
      await this.lock(tx,user);const old=await this.row(tx,id);
      if(restore?!old.deletedAt:!!old.deletedAt)return;
      this.revision(old,expectedRevision);
      if(old.parseStatus==='processing')throw new ConflictException('简历正在解析，请结束后再删除');
      const row=await tx.recruitmentIntake.update({where:{id},data:{deletedAt:restore?null:new Date(),deletedById:restore?null:user.id,revision:{increment:1},updatedAt:new Date()}});
      await this.event(tx,row,user,restore?'restore_intake':'delete_intake',restore?'恢复收件记录':'删除收件记录，保留原邮件、人才及去重标记');
    },recruitmentSourceTx);
    return this.detail(id,user);
  }
  async associate(id:string,input:AssociateRecruitmentIntakeDto,user:AuthUser) {
    if(id===input.targetIntakeId)throw new BadRequestException('不能关联到自身');
    await this.db.$transaction(async tx=>{
      await this.lock(tx,user);const source=await this.row(tx,id),target=await this.row(tx,input.targetIntakeId);
      this.revision(source,input.expectedRevision);this.revision(target,input.expectedTargetRevision);this.open(source);this.open(target);
      if(source.transport!=='email'||target.transport!=='manual'||target.state!=='awaiting_resume') throw new BadRequestException('请选择尚未办结的邮件及原待收简历待办');
      if(source.parseStatus==='processing'||target.parseStatus==='processing')throw new ConflictException('请等待解析结束后再关联');
      const related=await this.related(tx,target.id);
      this.requireSameIdentity([source,target,...related]);
      if(source.files.length+target.files.length+related.flatMap(r=>r.files).length>3)throw new ConflictException('合并后的简历文件超过3个，请先核对资料');
      const closed=await tx.recruitmentIntake.update({where:{id},data:{associatedToId:target.id,state:'closed',closeReason:'已关联到原待收简历待办',revision:{increment:1},updatedAt:new Date()}});
      const updated=await tx.recruitmentIntake.update({where:{id:target.id},data:{state:source.state==='needs_material'?'needs_material':'pending_review',revision:{increment:1},updatedAt:new Date()}});
      await this.event(tx,closed,user,'associate_intake',null,{targetIntakeId:target.id});
      await this.event(tx,updated,user,'receive_associated_intake',null,{sourceIntakeId:id});
    },recruitmentSourceTx);
    return this.detail(input.targetIntakeId,user);
  }

  private multer(file:{fileName:string;mimeType:string;bytes:Buffer}):Express.Multer.File {
    return {originalname:file.fileName,mimetype:file.mimeType,buffer:file.bytes,size:file.bytes.length} as Express.Multer.File;
  }
  private sourceForIntake(row:Intake){
    if(row.transport!=='email'||!row.mailboxKey||!row.messageId||!row.receivedAt)throw new BadRequestException('该收件没有可提取的原邮件，请上传附件');
    const source=this.mailbox.sourceForKey(row.mailboxKey);if(!source.mailboxId)throw this.mailReadRejected('原邮箱来源无法核实，请上传附件');
    const selected=this.mailbox.select(source.mailboxId);if(selected.sourceKey!==row.mailboxKey)throw this.mailReadRejected('邮箱账号或范围已变化，不能提取原附件；请上传附件');return selected;
  }
  private mailReadRejected(message:string,status=409){
    // This response is only used when attachment binding has not happened.
    return new HttpException({message,data:{reason:'INTAKE_EXTRACTION_REJECTED'}},status);
  }
  private admitMailRead(row:Intake,user:AuthUser){
    if(row.parseStatus==='processing')throw this.mailReadRejected('请等待解析结束后提取附件');
    if(this.extracting.has(row.id)||[...this.extracting.values()].includes(user.id))throw this.mailReadRejected('已有附件正在读取，请等待结果后再操作');
    if(this.extracting.size>=2)throw this.mailReadRejected('当前读取任务较多，请稍后重试',503);
    this.extracting.set(row.id,user.id);return()=>this.extracting.delete(row.id);
  }
  async mailAttachments(id:string,user:AuthUser){
    await assertRecruitmentEditor(this.db,user);const row=await this.row(this.db,id);this.open(row);
    const selected=this.sourceForIntake(row),release=this.admitMailRead(row,user);
    try{let items:Awaited<ReturnType<typeof selected.listAttachments>>;
      try{items=await selected.listAttachments(row.messageId!,row.receivedAt!.toISOString());}catch{throw this.mailReadRejected('原邮件附件目录暂不可读取，邮件可能已删除；可重试或上传附件',503);}
      await assertRecruitmentEditor(this.db,user);const current=await this.row(this.db,id);this.open(current);this.revision(current,row.revision);this.sourceForIntake(current);
      return{revision:current.revision,items};
    }finally{release();}
  }
  async extractAttachment(id:string,input:{expectedRevision:number;partId:string},user:AuthUser){
    await assertRecruitmentEditor(this.db,user);const row=await this.row(this.db,id);this.open(row);this.revision(row,input.expectedRevision);
    const selected=this.sourceForIntake(row),release=this.admitMailRead(row,user);
    try{if((await materialUsage(this.db)).bytes+20*1024*1024>INTAKE_MATERIAL_LIMIT)throw this.mailReadRejected('收件材料容量不足，请核对清理后重试',503);
      let file:Awaited<ReturnType<typeof selected.readAttachment>>;try{file=await selected.readAttachment(row.messageId!,row.receivedAt!.toISOString(),input.partId);}catch(cause){if((cause as {code?:string})?.code==='attachment_too_large')throw new BadRequestException('单份附件不能超过20MB，请压缩或拆分后上传');throw this.mailReadRejected('原邮件附件暂不可提取，可重试或从邮箱下载后上传',503);}
      if(file.id!==input.partId)throw this.mailReadRejected('返回附件与选定项目不一致，未保存');
      await assertRecruitmentEditor(this.db,user);const current=await this.row(this.db,id);this.open(current);this.revision(current,input.expectedRevision);this.sourceForIntake(current);
      return await this.upload(id,input.expectedRevision,this.multer(file),user,{mailboxKey:row.mailboxKey!,messageId:row.messageId!,partId:input.partId});
    }finally{release();}
  }
  async upload(id:string,expectedRevision:number,file:Express.Multer.File|undefined,user:AuthUser,origin?:{mailboxKey:string;messageId:string;partId:string}) {
    await assertRecruitmentEditor(this.db,user);
    const before=await this.row(this.db,id);this.open(before);this.revision(before,expectedRevision);
    await validateResumeFile(file);
    const fingerprint=createHash('sha256').update(file!.buffer).update(file!.originalname).digest('hex');
    const stored=await this.storage.uploadIntakeFile(file!,before.mailboxKey);
    let used=false;
    try {
      await this.db.$transaction(async tx=>{
        await this.lock(tx,user);const old=await this.row(tx,id);this.open(old);this.revision(old,expectedRevision);
        if(origin){if(old.mailboxKey!==origin.mailboxKey||old.messageId!==origin.messageId)throw new ConflictException('原邮件来源已变化，附件未绑定');this.sourceForIntake(old);}
        if(old.parseStatus==='processing')throw new ConflictException('请等待解析结束后补充附件');
        if(old.files.some(f=>f.fingerprint===fingerprint))return;
        const related=await this.related(tx,id);
        if(old.files.length+related.flatMap(r=>r.files).length>=3)throw new ConflictException('简历文件最多3个');
        await this.storeFile(tx,id,stored,fingerprint,user);used=true;
        const row=await tx.recruitmentIntake.update({where:{id},data:{state:'pending_review',issues:old.issues.filter(issue=>!MATERIAL_ISSUES.includes(issue)),revision:{increment:1},updatedAt:new Date()}});
        await this.event(tx,row,user,origin?'extract_mail_attachment':'upload_intake_file',null,origin?{partId:origin.partId,transport:'email'}:{});
      },recruitmentSourceTx);
    } catch(error) { used=false;throw error; }
    finally {if(!used)await this.discardIfUnbound(stored.objectKey);}
    return this.detail(id,user);
  }
  private async storeFile(tx:Prisma.TransactionClient,intakeId:string,stored:StoredFileMeta,fingerprint:string,user:AuthUser) {
    if(!stored.objectKey.startsWith('recruitment-intake/'))throw new BadRequestException('收件附件必须保存在专用私有区域');
    return tx.recruitmentIntakeFile.create({data:{intakeId,objectKey:stored.objectKey,fileName:stored.name,mimeType:stored.mimeType,fileSize:stored.size,fingerprint,uploadedById:user.id}});
  }
  private async discardIfUnbound(objectKey:string) {
    if(!objectKey.startsWith('recruitment-intake/'))return;
    try {
      // Wait out a possibly committed transaction before deciding an object is orphaned.
      const bound=await this.db.$transaction(async tx=>{
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('recruitment-intake-ledger',0))`;
        return tx.recruitmentIntakeFile.findUnique({where:{objectKey},select:{id:true}});
      },recruitmentSourceTx);
      if(!bound)await this.storage.removeObject(objectKey);
    }catch{ /* Unknown outcome: retain the private object rather than delete committed material. */ }
  }
  private async accessibleFile(tx:Prisma.TransactionClient,id:string,fileId:string) {
    const row=await this.row(tx,id);
    if(row.materialExpiredAt)throw new GoneException('原收件材料已按保留规则清理，原邮箱邮件不受影响');
    const file=await tx.recruitmentIntakeFile.findUnique({where:{id:fileId}});
    if(!file)throw new NotFoundException('收件附件不存在');
    if(file.intakeId!==id&&(await this.row(tx,file.intakeId)).materialExpiredAt)throw new GoneException('原收件材料已按保留规则清理');
    if(file.intakeId!==id&&!await tx.recruitmentIntake.findFirst({where:{id:file.intakeId,associatedToId:id},select:{id:true}}))throw new NotFoundException('收件附件不属于此待办');
    const resultRow=row.associatedToId ? await this.row(tx,row.associatedToId) : row;
    if(resultRow.candidateId&&!await tx.talentCandidate.findFirst({where:{id:resultRow.candidateId,deletedAt:null},select:{id:true}}))throw new NotFoundException('关联人才已删除，不能读取附件');
    return file;
  }
  async file(id:string,fileId:string,user:AuthUser) {
    const file=await this.db.$transaction(async tx=>{await this.lock(tx,user);return this.accessibleFile(tx,id,fileId);},recruitmentSourceTx);
    const buffer=await this.storage.readIntakeFile(file.objectKey);
    await this.db.$transaction(async tx=>{await this.lock(tx,user);await this.accessibleFile(tx,id,fileId);},recruitmentSourceTx);
    return new StreamableFile(buffer,{type:file.mimeType,disposition:`attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,length:buffer.length});
  }

  async parse(id:string,input:ParseRecruitmentIntakeDto,user:AuthUser) {
    await assertRecruitmentEditor(this.db,user);await this.expireParsing(user,id);
    const token=randomUUID();
    const source=await this.db.$transaction(async tx=>{
      await this.lock(tx,user);const old=await this.row(tx,id);this.open(old);this.revision(old,input.expectedRevision);
      if(old.parseStatus==='processing')throw new ConflictException('此收件正在解析，请稍候查看结果');
      const related=await this.related(tx,id),files=[...old.files,...related.flatMap(r=>r.files)];
      const file=input.fileId ? files.find(f=>f.id===input.fileId) : files[0];
      if(input.fileId&&!file)throw new BadRequestException('解析附件不属于当前待办');
      const body=old.bodyText || related.find(r=>r.bodyText)?.bodyText;
      if(!file&&!body)throw new BadRequestException('请先补充可解析的原简历资料');
      const row=await tx.recruitmentIntake.update({where:{id},data:{parseStatus:'processing',parseToken:token,parseDeadlineAt:new Date(Date.now()+PARSE_MS),parseMessage:null,revision:{increment:1},updatedAt:new Date()}});
      await this.event(tx,row,user,'start_intake_parse');return {file,body};
    },recruitmentSourceTx);
    const controller=new AbortController();this.parsing.set(id,controller);
    void this.runParse(id,token,source,user,controller).catch(()=>undefined);
    return this.detail(id,user);
  }
  private async runParse(id:string,token:string,source:{file?:Intake['files'][number];body?:string|null},user:AuthUser,controller:AbortController) {
    const timer=setTimeout(()=>controller.abort(),PARSE_MS);timer.unref?.();
    let result:unknown,failed=false;
    try {
      if(source.file) {
        const bytes=await this.storage.readIntakeFile(source.file.objectKey);
        await assertRecruitmentEditor(this.db,user);
        result=await this.resumes.parse(this.multer({fileName:source.file.fileName,mimeType:source.file.mimeType,bytes}),user,{signal:controller.signal});
      } else {
        await assertRecruitmentEditor(this.db,user);
        result=await this.resumes.parseText(source.body!,user,{signal:controller.signal});
      }
    } catch {failed=true;}
    finally {clearTimeout(timer);if(this.parsing.get(id)===controller)this.parsing.delete(id);}
    await this.db.$transaction(async tx=>{
      await this.lock(tx,user);const old=await this.row(tx,id);
      if(!OPEN.includes(old.state)||old.parseToken!==token||old.parseStatus!=='processing')return;
      if(!old.parseDeadlineAt||old.parseDeadlineAt.getTime()<=Date.now()||controller.signal.aborted)failed=true;
      const row=await tx.recruitmentIntake.update({where:{id},data:{state:failed?'needs_material':'pending_review',parseStatus:failed?'failed':'succeeded',parseToken:null,
        parseResult:failed?Prisma.DbNull:json(result),parseMessage:failed?'解析未完成，可重试或手工核对填写':null,revision:{increment:1},updatedAt:new Date()}});
      // Suggestions are separate from both manually maintained drafts.
      await this.event(tx,row,user,failed?'fail_intake_parse':'finish_intake_parse');
    },recruitmentSourceTx);
  }

  async confirm(id:string,input:ConfirmRecruitmentIntakeDto,user:AuthUser) {
    await assertRecruitmentEditor(this.db,user);
    if(input.relatedIntakes?.length&&input.samePersonConfirmed!==true)throw new BadRequestException('请先核实所选投递为同一人');
    if(input.relatedIntakes?.length&&input.mode!=='candidate_only')throw new BadRequestException('多次投递合并仅归入人才；应聘请到人才详情单独办理');
    if(input.relatedIntakes?.length&&(input.followUpPlanAction==='replace'||input.followUpSourceIntakeId||input.expectedFollowUpSourceAt||input.expectedFollowUpPlanId))throw new BadRequestException('合并投递不自动承接或替换跟进，请入库后单独安排');
    const baseIntent={mode:input.mode,existingCandidateId:input.existingCandidateId,candidate:input.candidate,...(input.filingDecision?{filingDecision:input.filingDecision}:{}),
      application:input.application,existingApplicationId:input.existingApplicationId,expectedExistingApplicationRevision:input.expectedExistingApplicationRevision,
      ...(input.relatedIntakes?.length?{relatedIntakes:input.relatedIntakes,samePersonConfirmed:input.samePersonConfirmed}:{})};
    const fingerprint=sourceFingerprint({...baseIntent,followUpPlanAction:input.followUpPlanAction ?? 'keep',
      expectedFollowUpPlanId:input.expectedFollowUpPlanId ?? null,followUpSourceIntakeId:input.followUpSourceIntakeId ?? null,
      expectedFollowUpSourceAt:input.expectedFollowUpSourceAt ? recruitmentFollowUpDate(input.expectedFollowUpSourceAt)!.toISOString() : null});
    // Old in-flight confirmations had no source/plan choice. Recover them without replaying a transfer.
    const legacyFingerprint=!input.followUpSourceIntakeId&&!input.expectedFollowUpSourceAt&&!input.expectedFollowUpPlanId
      &&input.followUpPlanAction!=='replace' ? sourceFingerprint(baseIntent) : null;
    try { await this.db.$transaction(async tx=>{
      await lockRecruitmentSources(tx,user);
      await this.lock(tx,user);const old=await this.row(tx,id);
      await this.notUndone(tx,input.requestId);
      const previous=await tx.recruitmentIntake.findUnique({where:{confirmRequestId:input.requestId}});
      if(previous) {
        if(previous.confirmedById!==user.id)throw new ForbiddenException('该办理请求不属于当前经办人');
        if(previous.id!==id||(previous.confirmFingerprint!==fingerprint&&!(legacyFingerprint&&previous.confirmFingerprint===legacyFingerprint)))throw new ConflictException('该办理请求已用于其他内容');
        return;
      }
      // Freeze the full match set only during final filing. Plain talent reads stay available.
      // Acquire before any talent row lock so ordinary talent editors cannot invert lock order.
      if(input.filingDecision)await tx.$executeRaw`LOCK TABLE talent_candidates IN EXCLUSIVE MODE`;
      this.revision(old,input.expectedRevision);this.open(old);
      if(old.state!=='pending_review')throw new BadRequestException('请先补齐原简历资料并核对后办理入库');
      if(!old.sourceChannel||!(TALENT_SOURCE_CHANNELS as readonly string[]).includes(old.sourceChannel))throw new BadRequestException('请先核对本次收件的实际来源渠道，邮件只是收件方式');
      if(Boolean(input.existingCandidateId)===Boolean(input.candidate))throw new BadRequestException('请明确选择复用人才或创建人才，不能同时选择');
      if(input.mode==='candidate_only'&&(input.application||input.existingApplicationId))throw new BadRequestException('仅入库不能同时建立应聘');
      if(!['candidate_only','candidate_application'].includes(input.mode))throw new BadRequestException('请选择入库方式');
      const related=[...await this.related(tx,id),...await this.mergeSources(tx,id,input.relatedIntakes)];
      if(input.filingDecision){if(!input.candidate||input.existingCandidateId||input.mode!=='candidate_only')throw new BadRequestException('预检新建仅支持创建人才，其他办理请使用原详情流程');await this.requireFilingDecision(tx,[old,...related],input.filingDecision);this.requireSameIdentity([old,...related],input.candidate);}
      if(input.relatedIntakes?.length&&(old.parseStatus==='processing'||related.some(row=>row.deletedAt||row.materialExpiredAt||row.parseStatus==='processing')))throw new ConflictException('收件已变化，请重新核对后合并');
      const followUpSource=input.relatedIntakes?.length?null:selectIntakeFollowUpSource(old,related,input);
      if(!followUpSource&&input.followUpPlanAction==='replace')throw new BadRequestException('本次收件没有需要承接的跟进安排');
      let candidateId:string;
      if(input.existingCandidateId) {
        await tx.$queryRaw`SELECT id FROM talent_candidates WHERE id=${input.existingCandidateId}::uuid FOR UPDATE`;
        const candidate=await tx.talentCandidate.findFirst({where:{id:input.existingCandidateId,deletedAt:null}});
        if(!candidate)throw new NotFoundException('复用人才不存在或已删除');this.requireSameIdentity([old,...related],candidate);candidateId=candidate.id;
      } else {
        const candidate=plainToInstance(CreateTalentDto,input.candidate!);
        if(related.length)this.requireSameIdentity([old,...related],candidate);
        if((await validate(candidate,{whitelist:true,forbidNonWhitelisted:true})).length)throw new BadRequestException('请补齐并核对姓名、手机号、实际来源及人才字段');
        if(candidate.sourceChannel!==old.sourceChannel)throw new ConflictException('新人才来源与本次已核对收件来源不一致，请核对后再提交');
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`recruitment-intake-phone:${candidate.phone}`},0))`;
        const duplicate=await tx.talentCandidate.findFirst({where:{phone:candidate.phone,deletedAt:null},select:{id:true}});
        if(duplicate)throw new ConflictException({message:'该手机号已有人才档案，请核对后明确选择复用',data:{reason:'TALENT_PHONE_EXISTS',candidateId:duplicate.id}});
        candidateId=(await this.talents.createInTransaction(tx,candidate,user)).id;
      }
      let applicationId:string|null=null;
      if(input.mode==='candidate_application') {
        if(!input.application?.positionName?.trim())throw new BadRequestException('入库并创建应聘须明确确认应聘岗位');
        if(input.application.sourceChannel!=null&&input.application.sourceChannel!==old.sourceChannel)throw new ConflictException('本次应聘来源与已核对收件来源不一致，请先核对来源');
        if(old.demandId&&input.application.intentDemandId!==undefined&&input.application.intentDemandId!==old.demandId)throw new ConflictException('本次应聘意向与收件关联需求不一致，请先核对收件归属');
        const fields={...input.application,sourceChannel:old.sourceChannel,intentDemandId:input.application.intentDemandId??old.demandId};
        const same=await tx.talentApplication.findMany({where:{candidateId,positionName:fields.positionName.trim(),deptId:fields.deptId??null},select:{id:true}});
        if(input.existingApplicationId) {
          if(!same.some(app=>app.id===input.existingApplicationId))throw new ConflictException('选择复用的应聘与本人才、部门或岗位不一致');
          await this.recruitment.reuseForIntake(tx,input.existingApplicationId,candidateId,fields,input.expectedExistingApplicationRevision,user,old.demandId);
          applicationId=input.existingApplicationId;
        } else {
          if(same.length)throw new ConflictException({message:'该人才已有同部门同岗位应聘，请明确选择原应聘办理',data:{reason:'TALENT_APPLICATION_EXISTS',applicationIds:same.map(app=>app.id)}});
          applicationId=(await this.recruitment.createInTransaction(tx,candidateId,{...fields,requestId:undefined},user,old.demandId)).id;
        }
      }
      const fileIdsBefore=(await tx.talentResumeFile.findMany({where:{candidateId},select:{id:true}})).map(file=>file.id);
      const files=[...old.files,...related.flatMap(row=>row.files)];
      let addedCount=0;
      if(input.relatedIntakes?.length){
        addedCount=await this.attachMergedFiles(tx,candidateId,files);
        await this.bindMergedSources(tx,related,id,candidateId,user);
      }else{
        const existingFiles=await tx.talentResumeFile.findMany({where:{candidateId},select:{objectKey:true}});
        const additions=files.filter(file=>!existingFiles.some(existing=>existing.objectKey===file.objectKey));
        if(existingFiles.length+additions.length>3)throw new ConflictException('目标人才简历文件最多3个，请使用“合并入库”保留投递历史');
        for(const [index,file]of additions.entries()) {
          if(!file.objectKey.startsWith('recruitment-intake/'))throw new BadRequestException('附件归属校验失败');
          await tx.talentResumeFile.create({data:{candidateId,objectKey:file.objectKey,fileName:file.fileName,mimeType:file.mimeType,fileSize:file.fileSize,
            sortOrder:existingFiles.length+index,uploadedById:user.id}});
        }
        addedCount=additions.length;
      }
      if(followUpSource)await transferIntakeFollowUpPlan(tx,followUpSource,candidateId,input,user.id);
      const row=await tx.recruitmentIntake.update({where:{id},data:{state:'completed',candidateId,applicationId,confirmRequestId:input.requestId,
        confirmFingerprint:fingerprint,confirmedById:user.id,parseToken:null,parseStatus:old.parseStatus==='processing'?'failed':old.parseStatus,revision:{increment:1},updatedAt:new Date()}});
      const mergeUndo=related.length||input.mode==='candidate_only'
        ?await captureMergeUndo(tx,[old,...related],candidateId,input.requestId,fileIdsBefore,!!input.candidate&&!related.length)
        :undefined;
      await this.event(tx,row,user,'confirm_intake',null,{mode:input.mode,fileCount:addedCount,...(mergeUndo?{mergeUndo}:{}),...(input.filingDecision?{filingDecision:input.filingDecision}:{}),
        followUpSourceIntakeId:followUpSource?.id ?? null,followUpPlanAction:input.followUpPlanAction ?? 'keep',
        followUpSources:intakeFollowUpSources(old,related)});
    },recruitmentSourceTx); } catch(error) {
      const unique=error as {code?:string;meta?:{target?:unknown;modelName?:string}};
      const target=unique.meta?.target;
      const phoneTarget=Array.isArray(target)?target.length===1&&target[0]==='phone':target==='uq_talent_phone_active';
      if(input.candidate&&unique.code==='P2002'&&phoneTarget&&(!unique.meta?.modelName||unique.meta.modelName==='TalentCandidate')) {
        await assertRecruitmentEditor(this.db,user);
        const duplicate=await this.db.talentCandidate.findFirst({where:{phone:input.candidate.phone,deletedAt:null},select:{id:true}});
        if(duplicate)throw new ConflictException({message:'该手机号已有人才档案，请核对后明确选择复用',data:{reason:'TALENT_PHONE_EXISTS',candidateId:duplicate.id}});
      }
      throw error;
    }
    this.parsing.get(id)?.abort();return this.detail(id,user);
  }

  async mailboxes(user:AuthUser) {
    await assertRecruitmentEditor(this.db,user);
    const choices=this.mailbox.choices();
    return Promise.all(choices.map(async item=>{
      const stateId=this.mailbox.stateId(item.id);
      const state=stateId?await this.db.recruitmentMailboxState.findUnique({where:{id:stateId}}):null;
      return {...item,lastSyncedAt:state?.lastSyncedAt?.toISOString()??null};
    }));
  }
  private mailboxProgress(state:{readProgress:Prisma.JsonValue|null;leaseToken:string|null;leaseUntil:Date|null}|null):RecruitmentMailboxReadProgress|null {
    const progress=state?.readProgress as unknown as RecruitmentMailboxReadProgress|null;
    if(!progress||!['running','completed','partial','failed','interrupted'].includes(progress.status))return null;
    return progress.status==='running'&&(!state?.leaseToken||!state.leaseUntil||state.leaseUntil.getTime()<=Date.now())
      ? {...progress,status:'interrupted'} : progress;
  }
  async mailboxStatus(user:AuthUser,mailboxId?:string) {
    await assertRecruitmentEditor(this.db,user);
    const selected=mailboxId&&typeof this.mailbox.select==='function'?this.mailbox.select(mailboxId):null;
    const state=await this.db.recruitmentMailboxState.findUnique({where:{id:selected?.stateId??'primary'}});
    return {configured:this.mailbox.status().configured,lastSyncedAt:state?.lastSyncedAt?.toISOString()??null,progress:this.mailboxProgress(state)};
  }
  async syncMailbox(input:SyncRecruitmentMailboxDto,user:AuthUser,execution?:{trigger:'scheduled';scopeKey:string;policyRevision:number;policyLeaseToken:string}):Promise<RecruitmentMailboxSyncView> {
    await assertRecruitmentEditor(this.db,user);
    if(!this.mailbox.status().configured)throw new ServiceUnavailableException('招聘邮箱未配置，请先手工上传');
    const selected=input.backfillId?await this.approvedBackfill(input.backfillId,input.mailboxId):typeof this.mailbox.select==='function'?this.mailbox.select(input.mailboxId):{id:'recruitment-mail',name:'招聘邮箱',stateId:'primary',readPage:(request:{cursor?:string;limit:number})=>this.mailbox.readPage(request)};
    const stateId=selected.stateId;
    const selectedScope='sourceKey' in selected?selected.sourceKey:undefined;
    const assertScope=async(client:Prisma.TransactionClient|PrismaService=this.db)=>{if(typeof this.mailbox.select==='function'&&!input.backfillId){const active=this.mailbox.select(selected.id);if(active.sourceKey!==selectedScope||active.stateId!==selected.stateId||execution&&execution.scopeKey!==active.sourceKey)throw new ConflictException('邮箱范围已变化，本批已停止；请管理员核对');}
      if(execution){await client.$queryRaw`SELECT mailbox_id FROM recruitment_mailbox_automations WHERE mailbox_id=${selected.id} FOR SHARE`;const policy=await client.recruitmentMailboxAutomation.findUnique({where:{mailboxId:selected.id}}),actor=await client.user.findUnique({where:{id:user.id},select:recruitmentActorSelect});if(!policy?.readEnabled||policy.revision!==execution.policyRevision||policy.leaseToken!==execution.policyLeaseToken||!policy.leaseUntil||policy.leaseUntil<=new Date()||policy.authorizedById!==user.id||policy.scopeKey!==execution.scopeKey||!actor||!isCurrentRecruitmentActor(actor)||actor.sysRole!=='system_admin')throw new ConflictException('自动收信规则或授权已变化，本批停止');}
    };
    await assertScope();
    const limit=input.limit??10;if(!Number.isInteger(limit)||limit<1||limit>20)throw new BadRequestException('每次最多读取20封邮件');
    const token=randomUUID(),runId=randomUUID();
    const progress:RecruitmentMailboxReadProgress={requestId:input.requestId??randomUUID(),status:'running',phase:'reading',startedAt:new Date().toISOString(),finishedAt:null,limit,processed:0,total:null,synced:0,skipped:0,failed:0,pendingConfirmation:0,ignored:0,hasMore:false};
    const before=await this.db.$transaction(async tx=>{
      await this.lock(tx,user);
      await assertScope(tx);
      const old=await tx.recruitmentMailboxState.upsert({where:{id:stateId},create:{id:stateId},update:{}});
      if(old.leaseToken&&old.leaseUntil&&old.leaseUntil.getTime()>Date.now())throw new ConflictException('已有邮箱同步正在进行，请稍后查看或重试');
      if((await materialUsage(tx)).bytes+INTAKE_BATCH_RESERVE>INTAKE_MATERIAL_LIMIT)throw new ServiceUnavailableException('收件材料已达2GB保护上限，请核对清理或联系管理员');
      await tx.recruitmentMailboxRun.create({data:{id:runId,mailboxId:selected.id??input.mailboxId??'recruitment-mail',kind:'read',trigger:execution?.trigger??'manual',status:'running',actorId:user.id}});
      await tx.recruitmentMailboxState.update({where:{id:stateId},data:{leaseToken:token,leaseUntil:new Date(Date.now()+LEASE_MS),readProgress:json(progress)}});return old;
    },recruitmentSourceTx);
    let synced=0,skipped=0,failed=0,hasMore=false,pendingConfirmation=0,ignored=0;
    const snapshot=()=>({...progress,synced,skipped,failed,pendingConfirmation,ignored,hasMore});
    const saveProgress=()=>this.db.recruitmentMailboxState.updateMany({where:{id:stateId,leaseToken:token},data:{readProgress:json(snapshot())}});
    try {
      const page=normalizeRecruitmentMailboxPage(await selected.readPage({...(before.cursor?{cursor:before.cursor}:{}),limit}));
      await assertScope();
      if(page.messages.length>limit||page.nextCursor!==null&&page.nextCursor===before.cursor)throw new ServiceUnavailableException('邮箱分页返回无效，本页未完成');
      if(before.mailboxKey&&(before.mailboxKey!==page.mailboxKey||before.authorizedFrom?.toISOString()!==page.authorizedFrom))throw new ConflictException('邮箱或授权范围已变化，须由受控接入流程核对同步位置');
      hasMore=page.nextCursor!==null;progress.total=page.messages.length;progress.phase='importing';await saveProgress();
      await this.db.$transaction(async tx=>{await this.lease(tx,user,token,stateId);await tx.recruitmentMailboxState.update({where:{id:stateId},data:{mailboxKey:page.mailboxKey,authorizedFrom:new Date(page.authorizedFrom)}});},recruitmentSourceTx);
      for(const message of page.messages) {
        await assertScope();
        if(message.classification&&message.classification!=='resume') {
          try {
            const created=await this.db.$transaction(async tx=>{
              await assertScope(tx);
              await this.lease(tx,user,token,stateId);
              const old=await tx.recruitmentMailReview.findUnique({where:{mailboxKey_messageId:{mailboxKey:page.mailboxKey,messageId:message.id}}});
              if(old)return false;
              await tx.recruitmentMailReview.create({data:{mailboxId:selected.id,mailboxKey:page.mailboxKey,messageId:message.id,authorizedFrom:new Date(page.authorizedFrom),receivedAt:new Date(message.receivedAt),subject:message.subject,sender:message.sender??'',attachmentNames:message.attachmentNames??[],classification:message.classification!,classificationReason:message.classificationReason??'待人工核对'}});
              return true;
            },recruitmentSourceTx);
            if(!created)skipped++;else if(message.classification==='other')ignored++;else pendingConfirmation++;
          }catch{failed++;}
          progress.processed++;await saveProgress();continue;
        }
        for(const unit of recruitmentMailUnits(message)) {
        let stored:StoredFileMeta|undefined,used=false;
        try {
          const prior=await this.db.recruitmentIntake.findUnique({where:{mailboxKey_messageId_sourcePartId:{mailboxKey:page.mailboxKey,messageId:message.id,sourcePartId:unit.sourcePartId}},select:{id:true}});
          if(prior){skipped++;continue;}
          let issue=unit.issue;
          if(unit.attachment&&!issue) {
            const file=this.multer(unit.attachment);
            try {await validateResumeFile(file);}catch(error){
              if(error instanceof ServiceUnavailableException)throw error;
              issue='unsupported_attachment';
            }
            if(!issue)stored=await this.storage.uploadIntakeFile(file,page.mailboxKey);
          }
          const outcome=await this.db.$transaction(async tx=>{
            await assertScope(tx);
            await this.lease(tx,user,token,stateId);
            const prior=await tx.recruitmentIntake.findUnique({where:{mailboxKey_messageId_sourcePartId:{mailboxKey:page.mailboxKey,messageId:message.id,sourcePartId:unit.sourcePartId}}});
            if(prior)return 'skipped';
            const matches=message.postingChannel&&(message.externalPostingId||message.externalPostingUrl) ? await tx.recruitmentPosting.findMany({where:{channel:message.postingChannel.trim().toLowerCase(),active:true,verifiedIdentity:true,
              OR:[...(message.externalPostingId?[{externalId:message.externalPostingId}]:[]),...(message.externalPostingUrl?[{url:message.externalPostingUrl}]:[])]},take:2}) : [];
            let posting=matches.length===1?matches[0]:null;
            if (posting) {
              const activeDemand=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM recruitment_demands WHERE id=${posting.demandId}::uuid AND deleted_at IS NULL FOR SHARE`;
              if (!activeDemand.length) posting=null;
            }
            // An email hint never verifies a platform identity or guesses by a job name.
            const issues=[...message.issues,...(issue?[issue]:[]),...(!posting?['posting_unverified']:[]),...(!message.sourceChannel?['source_unverified']:[])];
            await requireMaterialSpace(tx,Buffer.byteLength(unit.bodyText));
            const row=await tx.recruitmentIntake.create({data:{transport:'email',state:issue?'needs_material':unit.state,createdById:user.id,ownerId:user.id,
              mailboxKey:page.mailboxKey,messageId:message.id,sourcePartId:unit.sourcePartId,receivedAt:new Date(message.receivedAt),subject:message.subject,bodyText:unit.bodyText,
              sourceChannel:message.sourceChannel,postingId:posting?.id??null,demandId:posting?.demandId??null,positionName:posting?.name.slice(0,100)??null,
              postingSnapshot:posting?json({postingId:posting.id,revision:posting.revision,demandId:posting.demandId,channel:posting.channel,name:posting.name,url:posting.url}):Prisma.DbNull,issues}});
            if(stored&&unit.attachment)await this.storeFile(tx,row.id,stored,createHash('sha256').update(unit.attachment.bytes).update(unit.attachment.fileName).digest('hex'),user);
            await this.event(tx,row,user,'receive_mail_intake',null,{trigger:execution?.trigger??'manual',mapping:{before:null,after:this.mapping(row)},mailbox:{id:selected.id,name:selected.name}});
            return 'created';
          },recruitmentSourceTx);
          if(outcome==='created'){used=Boolean(stored);synced++;}else skipped++;
        }catch{used=false;failed++;}
        finally{if(stored&&!used)await this.discardIfUnbound(stored.objectKey);}
      }
      progress.processed++;await saveProgress();
      }
      progress.status=failed?'partial':'completed';progress.phase='done';progress.finishedAt=new Date().toISOString();
      if(!failed)await this.db.$transaction(async tx=>{await this.lease(tx,user,token,stateId);await tx.recruitmentMailboxState.update({where:{id:stateId},data:{cursor:page.nextCursor??page.checkpointCursor??null,lastSyncedAt:new Date(),leaseToken:null,leaseUntil:null,readProgress:json(snapshot())}});},recruitmentSourceTx);
      else await saveProgress();
    }catch(cause){
      progress.status='failed';progress.phase='done';progress.finishedAt=new Date().toISOString();
      // Best-effort status must not replace the original read error or advance its checkpoint.
      await saveProgress().catch(()=>{});throw cause;
    }finally{
      await this.db.recruitmentMailboxState.updateMany({where:{id:stateId,leaseToken:token},data:{leaseToken:null,leaseUntil:null}});
      await this.db.recruitmentMailboxRun.update({where:{id:runId},data:{status:progress.status==='running'?'failed':progress.status,finishedAt:new Date(),counts:{synced,skipped,failed,pendingConfirmation,ignored,hasMore},message:progress.status==='failed'?'读取未完成，断点及已收资料保留':null}});
    }
    const state=await this.db.recruitmentMailboxState.findUnique({where:{id:stateId}});
    return {configured:true,synced,skipped,failed,pendingConfirmation,ignored,complete:failed===0,hasMore,progress:snapshot(),lastSyncedAt:state?.lastSyncedAt?.toISOString()??null};
  }
  async mailReviews(query:RecruitmentMailReviewQueryDto,user:AuthUser) {
    await assertRecruitmentEditor(this.db,user);
    const where={classification:query.classification??'uncertain',...(query.mailboxId?{mailboxId:query.mailboxId}:{})};
    const [rows,total]=await this.db.$transaction([this.db.recruitmentMailReview.findMany({where,orderBy:[{receivedAt:'desc'},{id:'asc'}],skip:(query.page-1)*query.pageSize,take:query.pageSize}),this.db.recruitmentMailReview.count({where})]);
    return {items:rows.map(row=>({...row,mailboxKey:undefined,authorizedFrom:undefined,classifiedById:undefined,receivedAt:row.receivedAt.toISOString(),createdAt:row.createdAt.toISOString(),updatedAt:row.updatedAt.toISOString(),mailboxName:typeof this.mailbox.sourceForKey==='function'?this.mailbox.sourceForKey(row.mailboxKey).mailboxName:null})),total,page:query.page,pageSize:query.pageSize};
  }
  private async approvedBackfill(id:string,mailboxId?:string){
    if(!/^h[a-f0-9]{19}$/.test(id))throw new BadRequestException('请选择已批准的历史补读任务');
    const state=await this.db.recruitmentMailboxState.findUnique({where:{id}});
    if(!state?.cursor||!state.authorizedFrom)throw new NotFoundException('历史补读任务不存在');
    const {scope}=decodeBackfillCursor(state.cursor);
    if(backfillStateId(scope.j)!==id||scope.k!==state.mailboxKey||scope.f!==state.authorizedFrom.toISOString()||mailboxId&&mailboxId!==scope.m)throw new ConflictException('历史补读来源已变化，请核对任务');
    return this.mailbox.selectBackfill(scope);
  }
  async startBackfill(input:StartRecruitmentBackfillDto,user:AuthUser){
    const assertAdmin=async(tx:Prisma.TransactionClient)=>{
      const current=await tx.user.findUnique({where:{id:user.id},select:{sysRole:true,status:true,deletedAt:true,archivedAt:true}});
      if(current?.sysRole!=='system_admin'||current.status!=='active'||current.deletedAt||current.archivedAt)throw new ForbiddenException('仅系统管理员可批准最近七天的历史补读');
    };
    await assertAdmin(this.db);
    const id=backfillStateId(input.requestId),existing=await this.db.recruitmentMailboxState.findUnique({where:{id}});
    const view=(scope:ApprovedMailBackfill)=>{if(scope.m!==input.mailboxId)throw new ConflictException('该请求已用于另一邮箱');return {id,mailboxId:scope.m,from:scope.f,until:scope.u,maxUid:scope.z};};
    if(existing?.cursor){const {scope}=decodeBackfillCursor(existing.cursor);if(scope.m!==input.mailboxId)throw new ConflictException('该请求已用于另一邮箱');return view(scope);}
    const selected=this.mailbox.select(input.mailboxId),until=new Date().toISOString(),from=new Date(Date.parse(until)-7*86400000).toISOString();
    const range=await selected.planBackfill(from,until);
    const scope:ApprovedMailBackfill={v:1,j:input.requestId,m:input.mailboxId,k:selected.sourceKey,f:from,u:until,valid:range.validity,a:range.after,z:range.maxUid};
    const cursor=encodeBackfillCursor(scope);
    return this.db.$transaction(async tx=>{
      await this.lock(tx,user);await assertAdmin(tx);
      if(this.mailbox.select(input.mailboxId).sourceKey!==scope.k)throw new ConflictException('邮箱配置已变化，请重新核对');
      const prior=await tx.recruitmentMailboxState.findUnique({where:{id}});if(prior?.cursor)return view(decodeBackfillCursor(prior.cursor).scope);
      await tx.recruitmentMailboxState.create({data:{id,mailboxKey:scope.k,authorizedFrom:new Date(from),cursor}});
      await tx.auditLog.create({data:{userId:user.id,entityType:'recruitment_mail_backfill',entityId:input.requestId,action:'authorize_week_mail_backfill',newValue:json({mailboxId:scope.m,from,until,uidValidity:scope.valid,afterUid:scope.a,maxUid:scope.z,readOnly:true})}});
      return view(scope);
    },recruitmentSourceTx);
  }
  async classifyMail(id:string,input:ClassifyRecruitmentMailDto,user:AuthUser) {
    await assertRecruitmentEditor(this.db,user);
    const old=await this.db.recruitmentMailReview.findUnique({where:{id}});
    if(!old)throw new NotFoundException('邮件分类记录不存在');
    const previousIntake=()=>this.db.recruitmentIntake.findFirst({where:{mailboxKey:old.mailboxKey,messageId:old.messageId},select:{id:true},orderBy:{sourcePartId:'asc'}});
    if(old.classification==='resume'&&input.classification==='resume')return {intakeId:(await previousIntake())?.id??null};
    if(old.revision!==input.expectedRevision||old.classification==='resume')throw new ConflictException('邮件分类已更新，请刷新后核对');
    if(input.classification==='other') {
      await this.db.$transaction(async tx=>{
        await this.lock(tx,user);
        const changed=await tx.recruitmentMailReview.updateMany({where:{id,revision:input.expectedRevision,classification:{not:'resume'}},data:{classification:'other',classificationReason:'经办人已忽略，可在其他邮件中纠正',classifiedById:user.id,revision:{increment:1},updatedAt:new Date()}});
        if(changed.count!==1)throw new ConflictException('邮件分类已更新，请刷新后核对');
        await tx.auditLog.create({data:{userId:user.id,action:'recruitment_mail_classified',entityType:'recruitment_mail_review',entityId:id,newValue:{classification:'other',previous:old.classification}}});
      },recruitmentSourceTx);
      return {intakeId:null};
    }
    const historical=await this.db.recruitmentMailboxState.findMany({where:{id:{startsWith:'h'},mailboxKey:old.mailboxKey,authorizedFrom:old.authorizedFrom},orderBy:{id:'asc'},take:100});
    let selected:ReturnType<RecruitmentMailboxGateway['select']>|ReturnType<RecruitmentMailboxGateway['selectBackfill']>=this.mailbox.select(old.mailboxId);
    for(const state of historical){if(!state.cursor)continue;const {scope}=decodeBackfillCursor(state.cursor);const uid=Number(old.messageId.split(':').at(-1));if(scope.m===old.mailboxId&&backfillStateId(scope.j)===state.id&&uid>scope.a&&uid<=scope.z&&old.receivedAt.toISOString()>=scope.f&&old.receivedAt.toISOString()<=scope.u){selected=this.mailbox.selectBackfill(scope);break;}}
    const page=normalizeRecruitmentMailboxPage(await selected.readMessage(old.messageId));
    if(page.mailboxKey!==old.mailboxKey||page.authorizedFrom!==old.authorizedFrom.toISOString()||page.messages.length!==1||page.messages[0].id!==old.messageId)throw new ConflictException('邮箱读取范围已变化，请核对原邮箱配置；可手工收简历');
    const message=page.messages[0],prepared:Array<{unit:ReturnType<typeof recruitmentMailUnits>[number];stored?:StoredFileMeta}>=[];
    try {
      for(const unit of recruitmentMailUnits(message)) {
        const item:{unit:typeof unit;stored?:StoredFileMeta}={unit};prepared.push(item);
        if(unit.attachment&&!unit.issue) {
          const file=this.multer(unit.attachment);
          try{await validateResumeFile(file);}catch(error){
            if(error instanceof ServiceUnavailableException)throw error;
            unit.issue='unsupported_attachment';unit.state='needs_material';
          }
          if(!unit.issue)item.stored=await this.storage.uploadIntakeFile(file,page.mailboxKey);
        }
      }
      return await this.db.$transaction(async tx=>{
        await this.lock(tx,user);
        const current=await tx.recruitmentMailReview.findUnique({where:{id}});
        if(!current||current.revision!==input.expectedRevision||current.classification==='resume')throw new ConflictException('邮件分类已更新，请刷新后核对');
        let intakeId:string|null=null;
        for(const {unit,stored} of prepared) {
          const prior=await tx.recruitmentIntake.findUnique({where:{mailboxKey_messageId_sourcePartId:{mailboxKey:page.mailboxKey,messageId:message.id,sourcePartId:unit.sourcePartId}}});
          if(prior){intakeId??=prior.id;continue;}
          await requireMaterialSpace(tx,Buffer.byteLength(unit.bodyText));
          const row=await tx.recruitmentIntake.create({data:{transport:'email',state:unit.issue?'needs_material':unit.state,createdById:user.id,ownerId:user.id,mailboxKey:page.mailboxKey,messageId:message.id,sourcePartId:unit.sourcePartId,receivedAt:new Date(message.receivedAt),subject:message.subject,bodyText:unit.bodyText,sourceChannel:message.sourceChannel,issues:[...message.issues,...(unit.issue?[unit.issue]:[]),'posting_unverified',...(!message.sourceChannel?['source_unverified']:[])]}});
          if(stored&&unit.attachment)await this.storeFile(tx,row.id,stored,createHash('sha256').update(unit.attachment.bytes).update(unit.attachment.fileName).digest('hex'),user);
          await this.event(tx,row,user,'receive_mail_intake',null,{mailbox:{id:selected.id,name:selected.name},classification:'manual_resume'});intakeId??=row.id;
        }
        await tx.recruitmentMailReview.update({where:{id},data:{classification:'resume',classificationReason:'经办人确认为简历，进入收件核对',classifiedById:user.id,revision:{increment:1},updatedAt:new Date()}});
        await tx.auditLog.create({data:{userId:user.id,action:'recruitment_mail_classified',entityType:'recruitment_mail_review',entityId:id,newValue:{classification:'resume',previous:old.classification}}});
        return {intakeId};
      },recruitmentSourceTx);
    }finally{for(const item of prepared)if(item.stored)await this.discardIfUnbound(item.stored.objectKey);}
  }
  private async lease(tx:Prisma.TransactionClient,user:AuthUser,token:string,stateId='primary') {
    await this.lock(tx,user);
    const state=await tx.recruitmentMailboxState.findUnique({where:{id:stateId}});
    if(state?.leaseToken!==token||!state.leaseUntil||state.leaseUntil.getTime()<=Date.now())throw new ConflictException('邮箱同步已中断，请重试本页');
  }
}
