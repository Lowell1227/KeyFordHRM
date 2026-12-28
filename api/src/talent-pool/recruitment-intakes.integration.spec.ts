import 'reflect-metadata';
import {resumePdfFixture} from '../../test/support/resume-pdf-fixture';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { PrismaService } from '@/prisma/prisma.service';
import type { AuthUser } from '@/common/types/auth.types';
import { TalentsService } from './talents.service';
import { TalentRecruitmentService } from './talent-recruitment.service';
import { RecruitmentDemandsService } from './recruitment-demands.service';
import { RecruitmentLifecycleService } from './recruitment-lifecycle.service';
import { RecruitmentIntakesService } from './recruitment-intakes.service';
import { RecruitmentPostingsService } from './recruitment-postings.service';
import { RecruitmentIntakesController } from './recruitment-intakes.controller';
import { RecruitmentPostingsController } from './recruitment-postings.controller';
import { backfillStateId, encodeBackfillCursor } from './recruitment-mail-backfill';
import { recruitmentIntakeWorkbenchWhere } from './talent-workbench.service';
import { RecruitmentDemandApplicationsService } from './recruitment-demand-applications.service';
import { TalentFollowUpsService } from './talent-follow-ups.service';
import * as intakeStorageQuota from '@/storage/intake-storage-quota';

describe('resume intake isolated PostgreSQL and HTTP',()=>{
  let container:StartedPostgreSqlContainer|undefined,db:PrismaService,other:PrismaService,app:INestApplication;
  let intakes:RecruitmentIntakesService,postings:RecruitmentPostingsService,demands:RecruitmentDemandsService;
  let editor:AuthUser,second:AuthUser,reviewer:AuthUser,reader:AuthUser,confirmer:AuthUser,deptId:string,positionId:string,demandId:string;
  const identities=new Map<string,AuthUser>(),objects=new Map<string,Buffer>();
  const mailbox={status:jest.fn(()=>({configured:false})),readPage:jest.fn()};
  const resumes={parse:jest.fn(),parseText:jest.fn()};
  const storage={
    uploadIntakeFile:jest.fn(async(file:Express.Multer.File)=>{
      const objectKey=`recruitment-intake/fictional/${randomUUID()}-${file.originalname}`;
      objects.set(objectKey,file.buffer);return {objectKey,name:file.originalname,size:file.size,mimeType:file.mimetype,url:'never-use-generic-url'};
    }),
    readIntakeFile:jest.fn(async(key:string)=>{if(!objects.has(key))throw new Error('Synthetic missing object');return objects.get(key)!;}),
    removeObject:jest.fn(async(key:string)=>{objects.delete(key);}),
  };
  let serial=0;
  const candidate=()=>({name:'Synthetic intake candidate',phone:`199${String(++serial).padStart(8,'0')}`,sourceChannel:'referral'});
  const pdf=()=>{const buffer=resumePdfFixture();return {originalname:'fictional.pdf',mimetype:'application/pdf',buffer,size:buffer.length} as Express.Multer.File;};
  beforeAll(async()=>{
    container=await new PostgreSqlContainer('postgres:15-alpine').withDatabase('hrm_resume_intake_owned_test').withStartupTimeout(60000).start();
    const databaseUrl=container.getConnectionUri(),url=new URL(databaseUrl);
    if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.pathname!=='/hrm_resume_intake_owned_test')throw new Error('Owned loopback database required');
    try{execFileSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.resolve(__dirname,'../..'),env:{...process.env,DATABASE_URL:databaseUrl},stdio:'pipe',timeout:90000});}
    catch{throw new Error('Owned intake migration failed');}
    db=new PrismaService({datasources:{db:{url:databaseUrl}}});other=new PrismaService({datasources:{db:{url:databaseUrl}}});await db.$connect();await other.$connect();
    const accounts:AuthUser[]=[];
    for(const [name,hrCapabilities]of [['Synthetic intake editor',['recruitment_edit']],['Synthetic second intake editor',['recruitment_edit']],
      ['Synthetic demand reviewer',['recruitment_demand_review']],['Synthetic intake viewer',['recruitment_view']],['Synthetic narrow confirmer',['talent_hiring_confirm']]] as const){
      const row=await db.user.create({data:{name,sysRole:'employee',status:'active',accountType:'employee',accountAccessState:'enabled',authVersion:0,hrCapabilities:[...hrCapabilities]}});
      accounts.push({id:row.id,name:row.name,sysRole:row.sysRole,hrCapabilities:row.hrCapabilities,deptId:null,isAssessorOnly:false,canViewAll:false,authVersion:row.authVersion,loginMode:'formal'} as AuthUser);
    }
    [editor,second,reviewer,reader,confirmer]=accounts;for(const actor of accounts)identities.set(actor.id,actor);
    deptId=(await db.department.create({data:{name:'Synthetic intake department'}})).id;
    positionId=(await db.position.create({data:{code:'INTAKE-SYN',name:'Synthetic intake role'}})).id;
    demands=new RecruitmentDemandsService(db,{status:()=>({configured:false,missing:['synthetic_missing'],readOnly:true}),listIds:jest.fn(),readInstance:jest.fn()});
    const draft=await demands.createLocal({requestId:randomUUID(),deptId,positionId,headcount:2,reason:'Synthetic recruitment purpose'},editor);
    const pending=await demands.actLocal(draft.id,{expectedRevision:draft.revision,action:'submit'},editor);
    demandId=(await demands.actLocal(draft.id,{expectedRevision:pending.revision,action:'approve'},reviewer)).id;
    const talents=new TalentsService(db),recruitment=new TalentRecruitmentService(db,demands);
    intakes=new RecruitmentIntakesService(db,talents,recruitment,storage as never,resumes as never,mailbox as never);
    postings=new RecruitmentPostingsService(db,demands);
    const module=await Test.createTestingModule({controllers:[RecruitmentIntakesController,RecruitmentPostingsController],providers:[
      {provide:RecruitmentIntakesService,useValue:intakes},{provide:RecruitmentPostingsService,useValue:postings}]}).compile();
    app=module.createNestApplication({logger:false});app.use((req,_res,next)=>{req.user=identities.get(req.headers['x-test-user']);next();});
    app.useGlobalPipes(new ValidationPipe({transform:true,transformOptions:{enableImplicitConversion:true},whitelist:true,forbidNonWhitelisted:true}));await app.init();
  },150000);
  it('keeps linked intake search and display current after a demand-only recruitment rename',async()=>{
    const draft=await demands.createLocal({requestId:randomUUID(),deptId,positionId,headcount:1,reason:'Synthetic rename intake purpose'},editor);
    const pending=await demands.actLocal(draft.id,{expectedRevision:draft.revision,action:'submit'},editor);
    const approved=await demands.actLocal(draft.id,{expectedRevision:pending.revision,action:'approve'},reviewer);
    const receipt=await manual({demandId:approved.id,candidateDraft:candidate()});
    const before=await db.recruitmentIntake.findUniqueOrThrow({where:{id:receipt.id}});
    const renamed=await demands.rename(approved.id,{expectedRevision:approved.revision,name:'Synthetic BADMINTON recruitment',reason:'Synthetic label only'},editor);
    await demands.rename(approved.id,{expectedRevision:renamed.revision,name:'Synthetic racket recruitment',reason:'Synthetic label second change'},editor);
    for(const keyword of ['badminton','racket']){
      const list=await intakes.list({keyword,page:1,pageSize:20} as never,editor);
      expect(list.items.find(row=>row.id===receipt.id)?.demand).toMatchObject({recruitmentName:'Synthetic racket recruitment',positionName:'Synthetic intake role'});
    }
    expect(await db.recruitmentIntake.findUniqueOrThrow({where:{id:receipt.id}})).toEqual(before);
  });
  it('safety: rejects different people even when the manual confirmation is checked',async()=>{
    const identity=candidate(),target=await new TalentsService(db).create(identity,editor);
    const a=await manual({candidateDraft:identity}),b=await manual({candidateDraft:{...identity,name:'Synthetic different person'}});
    await post(editor,'/recruitment-intakes/merge',{requestId:randomUUID(),existingCandidateId:target.id,samePersonConfirmed:true,intakes:[{id:a.id,expectedRevision:a.revision},{id:b.id,expectedRevision:b.revision}]}).expect(400);
    expect((await intakes.detail(a.id,editor)).candidateId).toBeNull();expect((await intakes.detail(b.id,editor)).candidateId).toBeNull();
  });
  it('filters pending reasons before paging, reflects corrections, and keeps processed rows outside the filter',async()=>{
    const marker='Synthetic pending reason '+randomUUID();
    const phone=await uploaded({sourceNotes:marker,candidateDraft:{name:'Synthetic name for phone check'}});
    const portfolio=await uploaded({sourceNotes:marker+'。单独收到的作品集，归属待核实；请先确认候选人和对应简历。'});
    const missing=await manual({sourceNotes:marker,state:'needs_material'});
    const identity=await uploaded({sourceNotes:marker});
    const waiting=await manual({sourceNotes:marker,state:'awaiting_resume'});
    const processed=await manual({sourceNotes:marker});
    await intakes.close(processed.id,{expectedRevision:processed.revision,reason:'Synthetic closed receipt'},editor);
    const query='/recruitment-intakes?page=1&pageSize=1&keyword='+encodeURIComponent(marker);
    for(const [reason,row] of [['missing_phone',phone],['portfolio_review',portfolio],['missing_attachment',missing],['identity_review',identity],['awaiting_resume',waiting]] as const){
      const response=await get(editor,query+'&pendingReason='+reason).expect(200);
      expect(response.body.total).toBe(1);
      expect(response.body.items).toMatchObject([{id:row.id,pendingReason:reason}]);
    }
    const corrected=await intakes.update(phone.id,{expectedRevision:phone.revision,candidateDraft:{...candidate(),name:'Synthetic name for phone check'}},editor);
    expect(corrected.pendingReason).toBe('identity_review');
    expect((await get(editor,query+'&pendingReason=missing_phone').expect(200)).body.total).toBe(0);
    expect((await get(editor,query+'&pendingReason=identity_review').expect(200)).body.total).toBe(2);
    await get(editor,query+'&pendingReason=undefined-reason').expect(400);
  });
  it('undoes a single new filing, archives only its unused talent and permits a fresh filing',async()=>{
    const identity={...candidate(),name:'Synthetic undo single filing'},row=await uploaded({candidateDraft:identity});
    const requestBody={requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate:identity};
    const filed=(await post(editor,`/recruitment-intakes/${row.id}/confirm`,requestBody).expect(201)).body;
    expect(filed.undoKind).toBe('filing');
    const list=(await get(editor,'/recruitment-intakes?processingScope=processed&keyword='+encodeURIComponent(identity.name)).expect(200)).body;
    expect(list.items).toEqual(expect.arrayContaining([expect.objectContaining({id:row.id,undoKind:'filing'})]));
    const preview=(await get(editor,`/recruitment-intakes/${row.id}/merge-undo`).expect(200)).body;
    expect(preview).toMatchObject({allowed:true,undoKind:'filing',archivesNewCandidate:true,receiptCount:1});
    const body={requestId:randomUUID(),eventId:preview.eventId,expectedRevision:filed.revision,reason:'Synthetic incorrect filing'};
    await post(reader,`/recruitment-intakes/${row.id}/undo-merge`,body).expect(403);
    expect((await get(second,`/recruitment-intakes/${row.id}/merge-undo`).expect(200)).body).toMatchObject({allowed:false,reason:expect.stringContaining('原经办人')});
    await post(second,`/recruitment-intakes/${row.id}/undo-merge`,body).expect(403);
    await post(editor,`/recruitment-intakes/${row.id}/undo-merge`,{...body,expectedRevision:filed.revision-1}).expect(409);
    const restored=(await post(editor,`/recruitment-intakes/${row.id}/undo-merge`,body).expect(201)).body;
    expect(restored).toMatchObject({state:'pending_review',candidateId:null,files:row.files});
    await post(editor,`/recruitment-intakes/${row.id}/undo-merge`,body).expect(201);
    expect(await db.auditLog.count({where:{entityId:filed.candidateId,action:'archive_talent_after_intake_undo'}})).toBe(1);
    expect(await db.talentCandidate.findUnique({where:{id:filed.candidateId}})).toMatchObject({deletedAt:expect.any(Date)});
    expect(await db.talentResumeFile.count({where:{candidateId:filed.candidateId}})).toBe(0);
    await post(editor,`/recruitment-intakes/${row.id}/confirm`,requestBody).expect(409);
    const retry=(await post(editor,`/recruitment-intakes/${row.id}/confirm`,{...requestBody,requestId:randomUUID(),expectedRevision:restored.revision}).expect(201)).body;
    expect(retry.candidateId).not.toBe(filed.candidateId);
  });
  it('undoes a single attachment filing without changing the existing talent or its older materials',async()=>{
    const identity=candidate(),target=await new TalentsService(db).create(identity,editor);
    const first=await uploaded({candidateDraft:identity});
    const filename='作品集-虚构.pdf',next=await manual({candidateDraft:identity});
    const second=await intakes.upload(next.id,next.revision,{...pdf(),originalname:filename},editor);
    for(const receipt of [first,second]){
      await post(editor,`/recruitment-intakes/${receipt.id}/confirm`,{requestId:randomUUID(),expectedRevision:receipt.revision,mode:'candidate_only',existingCandidateId:target.id}).expect(201);
    }
    const before=await db.talentCandidate.findUnique({where:{id:target.id}});
    const preview=(await get(editor,`/recruitment-intakes/${second.id}/merge-undo`).expect(200)).body;
    expect(preview).toMatchObject({allowed:true,undoKind:'filing',archivesNewCandidate:false});
    const restored=(await post(editor,`/recruitment-intakes/${second.id}/undo-merge`,{
      requestId:randomUUID(),eventId:preview.eventId,expectedRevision:preview.expectedRevision,reason:'Synthetic incorrect portfolio association',
    }).expect(201)).body;
    expect(restored).toMatchObject({state:'pending_review',candidateId:null,files:[{fileName:filename}]});
    expect(await db.talentCandidate.findUnique({where:{id:target.id}})).toEqual(before);
    expect(await db.talentResumeFile.findMany({where:{candidateId:target.id},select:{fileName:true}})).toEqual([{fileName:first.files[0].fileName}]);
  });
  it('protects a later receipt that reused an earlier promoted file by content',async()=>{
    const identity=candidate(),target=await new TalentsService(db).create(identity,editor);
    const first=await uploaded({candidateDraft:identity}),later=await uploaded({candidateDraft:identity});
    await intakes.confirm(first.id,{requestId:randomUUID(),expectedRevision:first.revision,mode:'candidate_only',existingCandidateId:target.id},editor);
    await intakes.merge({requestId:randomUUID(),existingCandidateId:target.id,samePersonConfirmed:true,intakes:[{id:later.id,expectedRevision:later.revision}]},editor);
    expect(await db.talentResumeFile.count({where:{candidateId:target.id}})).toBe(1);
    const preview=(await get(editor,`/recruitment-intakes/${first.id}/merge-undo`).expect(200)).body;
    expect(preview).toMatchObject({allowed:false,reason:expect.stringContaining('关联收件')});
    await post(editor,`/recruitment-intakes/${first.id}/undo-merge`,{requestId:randomUUID(),eventId:preview.eventId,expectedRevision:preview.expectedRevision,reason:'Synthetic unsafe detachment'}).expect(409);
    expect(await db.talentResumeFile.count({where:{candidateId:target.id}})).toBe(1);
  });
  it('blocks automatic undo when a single new filing has since gained an application',async()=>{
    const identity=candidate(),row=await uploaded({candidateDraft:identity});
    const filed=await intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate:identity},editor);
    const next=await uploaded({candidateDraft:identity});
    const application=await intakes.confirm(next.id,{requestId:randomUUID(),expectedRevision:next.revision,mode:'candidate_application',existingCandidateId:filed.candidateId!,application:{positionName:'Synthetic later role'}},editor);
    expect(application.applicationId).toBeTruthy();
    const preview=(await get(editor,`/recruitment-intakes/${row.id}/merge-undo`).expect(200)).body;
    expect(preview).toMatchObject({allowed:false,reason:expect.stringContaining('应聘')});
    await post(editor,`/recruitment-intakes/${row.id}/undo-merge`,{requestId:randomUUID(),eventId:preview.eventId,expectedRevision:filed.revision,reason:'Synthetic blocked attempt'}).expect(409);
    expect(await db.talentCandidate.count({where:{id:filed.candidateId!,deletedAt:null}})).toBe(1);
    expect(await db.talentApplication.count({where:{id:application.applicationId!}})).toBe(1);
    expect((await intakes.detail(row.id,editor)).state).toBe('completed');
  });
  it('precheck: finds an older exact talent beyond the first page without parsing or writing',async()=>{
    const identity={...candidate(),name:'Synthetic precheck older talent'},target=await new TalentsService(db).create(identity,editor);
    for(let n=0;n<22;n++)await new TalentsService(db).create({...candidate(),name:`Synthetic unrelated precheck ${n}`},editor);
    const row=await uploaded({candidateDraft:identity}),before=await db.recruitmentIntake.findUniqueOrThrow({where:{id:row.id}}),count=await db.talentCandidate.count();resumes.parse.mockClear();resumes.parseText.mockClear();
    const check=(await post(editor,'/recruitment-intakes/filing-check',{intakes:[{id:row.id,expectedRevision:row.revision}]}).expect(201)).body;
    expect(check).toMatchObject({kind:'existing',matchedCandidateId:target.id,canCreate:false});expect(check.matches).toHaveLength(1);expect(JSON.stringify(check)).not.toContain(identity.phone);
    expect(await db.recruitmentIntake.findUniqueOrThrow({where:{id:row.id}})).toEqual(before);expect(await db.talentCandidate.count()).toBe(count);expect(resumes.parse).not.toHaveBeenCalled();expect(resumes.parseText).not.toHaveBeenCalled();
  });
  it('precheck: distinguishes new, name-only review, missing identity and a real identity conflict',async()=>{
    const identity={...candidate(),name:'虚构预检丙'},fresh=await uploaded({candidateDraft:identity}),ref=(row:{id:string;revision:number})=>({intakes:[{id:row.id,expectedRevision:row.revision}]});
    expect((await post(editor,'/recruitment-intakes/filing-check',ref(fresh)).expect(201)).body).toMatchObject({kind:'new',canCreate:true});
    await new TalentsService(db).create({...candidate(),name:identity.name},editor);
    const review=(await post(editor,'/recruitment-intakes/filing-check',ref(fresh)).expect(201)).body;expect(review).toMatchObject({kind:'review',canCreate:true});expect(review.matches[0].reason).toBe('name');
    const mail=await db.recruitmentIntake.create({data:{transport:'email',state:'pending_review',ownerId:editor.id,createdById:editor.id,mailboxKey:'synthetic-precheck-hint',messageId:randomUUID(),sourcePartId:'body',receivedAt:new Date(),subject:identity.name+' | 8年，应聘设计师',bodyText:'Synthetic resume body'}});
    const unknown=(await post(editor,'/recruitment-intakes/filing-check',ref(mail)).expect(201)).body;expect(unknown).toMatchObject({kind:'unidentified',canCreate:false});expect(unknown.identities[0].name).toBe('');expect(unknown.matches).toHaveLength(1);
    const other=await uploaded({candidateDraft:{...identity,name:'虚构预检丁'}});expect((await post(editor,'/recruitment-intakes/filing-check',{intakes:[...ref(fresh).intakes,...ref(other).intakes]}).expect(201)).body).toMatchObject({kind:'conflict',canCreate:false});
    await post(reader,'/recruitment-intakes/filing-check',ref(fresh)).expect(403);await post(editor,'/recruitment-intakes/filing-check',{intakes:[{id:fresh.id,expectedRevision:fresh.revision+1}]}).expect(409);
  });
  it('precheck: rechecks the chosen decision in the final transaction and keeps old request retries idempotent',async()=>{
    const identity={...candidate(),name:'Synthetic precheck final race'},row=await uploaded({candidateDraft:identity}),requestId=randomUUID();
    expect((await post(editor,'/recruitment-intakes/filing-check',{intakes:[{id:row.id,expectedRevision:row.revision}]}).expect(201)).body.kind).toBe('new');
    const target=await new TalentsService(db).create({...candidate(),name:identity.name},editor);
    await post(editor,`/recruitment-intakes/${row.id}/confirm`,{requestId,expectedRevision:row.revision,mode:'candidate_only',candidate:identity,filingDecision:'new'}).expect(409);
    expect((await intakes.detail(row.id,editor)).candidateId).toBeNull();
    const body={requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate:identity,filingDecision:'new_after_review'};
    const created=(await post(editor,`/recruitment-intakes/${row.id}/confirm`,body).expect(201)).body;await post(editor,`/recruitment-intakes/${row.id}/confirm`,body).expect(201);expect(created.candidateId).not.toBe(target.id);
    const a=await uploaded({candidateDraft:identity});await post(editor,'/recruitment-intakes/merge',{requestId:randomUUID(),existingCandidateId:target.id,filingDecision:'existing',samePersonConfirmed:true,intakes:[{id:a.id,expectedRevision:a.revision}]}).expect(409);
  });
  it('precheck: list decisions include the original associated sources and normalized name recall',async()=>{
    const identity={...candidate(),name:'虚构关联预检甲'},target=await new TalentsService(db).create(identity,editor),root=await uploaded({candidateDraft:identity});
    const legacy=await db.recruitmentIntake.create({data:{transport:'manual',state:'closed',ownerId:editor.id,createdById:editor.id,associatedToId:root.id,closeReason:'Synthetic legacy association'}});
    const page=(await get(editor,'/recruitment-intakes?grouped=true&keyword='+encodeURIComponent(identity.name)+'&page=1&pageSize=20').expect(200)).body;
    expect(page.items.find((row:{id:string})=>row.id===root.id).filingCheck.kind).toBe('unidentified');expect(page.items.find((row:{id:string})=>row.id===root.id).filingCheck.uneditableSourceIds).toEqual([legacy.id]);expect((await post(editor,'/recruitment-intakes/filing-check',{intakes:[{id:root.id,expectedRevision:root.revision}]}).expect(201)).body.uneditableSourceIds).toEqual([legacy.id]);
    const first=await uploaded({candidateDraft:identity});expect((await post(editor,'/recruitment-intakes/filing-check',{intakes:[{id:first.id,expectedRevision:first.revision},{id:root.id,expectedRevision:root.revision}]}).expect(201)).body.uneditableSourceIds).toEqual([legacy.id]);
    const normalized={...candidate(),name:'虚构规范名乙'},fresh=await uploaded({candidateDraft:normalized});await new TalentsService(db).create({...candidate(),name:'虚构 规范名乙'},editor);
    const check=(await post(editor,'/recruitment-intakes/filing-check',{intakes:[{id:fresh.id,expectedRevision:fresh.revision}]}).expect(201)).body;expect(check).toMatchObject({kind:'review',canCreate:true});expect(check.matches[0].name).toBe('虚构 规范名乙');expect(target.id).toBeTruthy();
  });
  it('precheck: fails closed when search fails, excludes deleted talents and never bypasses an exact contact conflict',async()=>{
    const identity={...candidate(),name:'Synthetic contact conflict precheck'},row=await uploaded({candidateDraft:identity});
    const target=await new TalentsService(db).create({...identity,name:'Synthetic different verified identity'},editor);
    const ref={intakes:[{id:row.id,expectedRevision:row.revision}]};
    expect((await post(editor,'/recruitment-intakes/filing-check',ref).expect(201)).body).toMatchObject({kind:'review',canCreate:false});
    const before=await db.talentCandidate.count();await post(editor,`/recruitment-intakes/${row.id}/confirm`,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate:identity,filingDecision:'new_after_review'}).expect(409);
    expect(await db.talentCandidate.count()).toBe(before);expect((await intakes.detail(row.id,editor)).candidateId).toBeNull();
    await db.talentCandidate.update({where:{id:target.id},data:{deletedAt:new Date()}});
    expect((await post(editor,'/recruitment-intakes/filing-check',ref).expect(201)).body).toMatchObject({kind:'new',canCreate:true,matches:[]});
    const broken=jest.spyOn(db,'$transaction').mockRejectedValueOnce(new Error('Synthetic unavailable search'));
    try{await expect(intakes.filingCheck(ref,editor)).rejects.toThrow('Synthetic unavailable search');}finally{broken.mockRestore();}
    await post(editor,'/recruitment-intakes/filing-check',{intakes:[]}).expect(400);
  });
  it('precheck: final filing holds a talent identity snapshot against a concurrent ordinary writer',async()=>{
    const identity={...candidate(),name:'Synthetic serialized filing',email:'filing-'+randomUUID()+'@example.test'},row=await uploaded({candidateDraft:identity});
    let entered!:()=>void,release!:()=>void,wrote=false;
    const atCheck=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
    const service=intakes as unknown as {requireFilingDecision:(...args:any[])=>Promise<void>},original=service.requireFilingDecision.bind(intakes);
    const spy=jest.spyOn(service,'requireFilingDecision').mockImplementationOnce(async(...args:any[])=>{await original(...args);entered();await gate;});
    const filing=intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate:identity,filingDecision:'new'},editor);
    await atCheck;
    expect(await other.talentCandidate.count({where:{name:identity.name}})).toBe(0);
    const writer=new TalentsService(other).create({...candidate(),name:'Synthetic concurrent writer',email:identity.email},second).then(value=>{wrote=true;return value;});
    try{await new Promise(resolve=>setTimeout(resolve,150));expect(wrote).toBe(false);}finally{release();spy.mockRestore();await Promise.all([filing,writer]);}
  });
  it('safety: undoes a batch atomically and retains the talent, originals and audit',async()=>{
    const identity=candidate(),target=await new TalentsService(db).create(identity,editor);
    const a=await uploaded({candidateDraft:identity}),b=await uploaded({candidateDraft:identity});
    const mergeRequestId=randomUUID(),merged=await post(editor,'/recruitment-intakes/merge',{requestId:mergeRequestId,existingCandidateId:target.id,samePersonConfirmed:true,intakes:[{id:a.id,expectedRevision:a.revision},{id:b.id,expectedRevision:b.revision}]}).expect(201);
    const eventId=merged.body.events.find((event:{action:string})=>event.action==='merge_intakes').id;
    const body={requestId:randomUUID(),eventId,expectedRevision:merged.body.revision,reason:'Synthetic wrong grouping correction'};
    await expect(db.$transaction(async tx=>{await tx.$executeRaw`SELECT set_config('app.recruitment_merge_undo','on',true)`;await tx.recruitmentIntake.update({where:{id:a.id},data:{state:'pending_review',candidateId:null,confirmRequestId:null,confirmFingerprint:null,confirmedById:null,revision:{increment:1}}});})).rejects.toThrow('immutable');
    await post(editor,`/recruitment-intakes/${a.id}/undo-merge`,body).expect(201);
    await post(editor,`/recruitment-intakes/${a.id}/undo-merge`,body).expect(201);
    for(const row of [a,b]){const restored=await intakes.detail(row.id,editor);expect(restored.state).toBe(row.state);expect(restored.candidateId).toBeNull();expect(restored.associatedToId).toBeNull();expect(restored.files).toHaveLength(1);}
    expect(await db.talentCandidate.findUnique({where:{id:target.id}})).toBeTruthy();expect(await db.talentResumeFile.count({where:{candidateId:target.id}})).toBe(0);
    expect(await db.recruitmentIntakeEvent.count({where:{intakeId:a.id,action:'undo_merge'}})).toBe(1);
    await post(editor,'/recruitment-intakes/merge',{requestId:mergeRequestId,existingCandidateId:target.id,samePersonConfirmed:true,intakes:[{id:a.id,expectedRevision:a.revision}]}).expect(409);
  });
  it('safety: preflight and every entry point reject conflicting or unverified identities without filing',async()=>{
    const identity=candidate(),target=await new TalentsService(db).create(identity,editor),known=await manual({candidateDraft:identity}),different=await manual({candidateDraft:{...identity,name:'Synthetic other person'}}),unknown=await manual();
    const references=[known,different].map(row=>({id:row.id,expectedRevision:row.revision}));
    const check=await post(editor,'/recruitment-intakes/merge-check',{intakes:references}).expect(201);expect(check.body.allowed).toBe(false);expect(check.body.issues.join(' ')).toContain('姓名');
    await post(reader,'/recruitment-intakes/merge-check',{intakes:references}).expect(403);await post(editor,'/recruitment-intakes/merge-check',{intakes:[null]}).expect(400);
    const before=await db.talentCandidate.count();
    await post(editor,`/recruitment-intakes/${known.id}/confirm`,{requestId:randomUUID(),expectedRevision:known.revision,mode:'candidate_only',candidate:identity,samePersonConfirmed:true,relatedIntakes:[{id:different.id,expectedRevision:different.revision}]}).expect(400);
    await post(editor,`/recruitment-intakes/${different.id}/confirm`,{requestId:randomUUID(),expectedRevision:different.revision,mode:'candidate_only',existingCandidateId:target.id}).expect(400);
    await post(editor,`/recruitment-intakes/${unknown.id}/confirm`,{requestId:randomUUID(),expectedRevision:unknown.revision,mode:'candidate_only',existingCandidateId:target.id}).expect(400);
    expect(await db.talentCandidate.count()).toBe(before);for(const row of [known,different,unknown])expect((await intakes.detail(row.id,editor)).state).toBe('pending_review');
  });
  it('safety: blocks unauthorized, stale or later-used undo and never detaches partially',async()=>{
    const group=await safeBatch(),body={requestId:randomUUID(),eventId:group.eventId,expectedRevision:group.merged.revision,reason:'Synthetic undo review'};
    await post(reader,`/recruitment-intakes/${group.a.id}/undo-merge`,body).expect(403);await post(editor,`/recruitment-intakes/${group.a.id}/undo-merge`,{...body,reason:'  '}).expect(400);await post(editor,`/recruitment-intakes/${group.a.id}/undo-merge`,{...body,expectedRevision:body.expectedRevision+1}).expect(409);
    const file=await db.talentResumeFile.findFirstOrThrow({where:{candidateId:group.target.id}});await db.talentResumeFile.update({where:{id:file.id},data:{fileName:'Synthetic later attachment edit.pdf'}});
    const blocked=await get(editor,`/recruitment-intakes/${group.a.id}/merge-undo`).expect(200);expect(blocked.body).toMatchObject({allowed:false});expect(blocked.body.reason).toContain('附件');await post(editor,`/recruitment-intakes/${group.a.id}/undo-merge`,body).expect(409);
    expect((await intakes.detail(group.a.id,editor)).state).toBe('completed');expect((await intakes.detail(group.b.id,editor)).candidateId).toBe(group.target.id);
    const used=await safeBatch();await new TalentRecruitmentService(db,demands).create(used.target.id,{deptId,positionName:'Synthetic later application'},editor);
    await post(editor,`/recruitment-intakes/${used.a.id}/undo-merge`,{requestId:randomUUID(),eventId:used.eventId,expectedRevision:used.merged.revision,reason:'Synthetic attempted later undo'}).expect(409);
    expect(await db.talentApplication.count({where:{candidateId:used.target.id}})).toBe(1);
  });
  it('safety: undoes a legacy wrong-person merge using exact prior and file evidence',async()=>{
    const identity=candidate(),target=await new TalentsService(db).create(identity,editor),a=await uploaded({candidateDraft:identity}),b=await uploaded({candidateDraft:{...identity,name:'Synthetic legacy wrong person'}}),requestId=randomUUID();
    let eventId='';await db.$transaction(async tx=>{
      await tx.recruitmentIntake.update({where:{id:a.id},data:{state:'completed',candidateId:target.id,confirmRequestId:requestId,confirmFingerprint:'f'.repeat(64),confirmedById:editor.id,revision:{increment:1}}});
      await tx.recruitmentIntake.update({where:{id:b.id},data:{state:'closed',candidateId:target.id,associatedToId:a.id,closeReason:'已合并入人才库，投递记录保留',revision:{increment:1}}});
      const source=await tx.recruitmentIntakeFile.findFirstOrThrow({where:{intakeId:a.id}});await tx.talentResumeFile.create({data:{candidateId:target.id,objectKey:source.objectKey,fileName:source.fileName,fileSize:source.fileSize,mimeType:source.mimeType,uploadedById:editor.id}});
      await tx.recruitmentIntakeEvent.create({data:{intakeId:b.id,revision:b.revision+1,actorId:editor.id,action:'merge_intake',metadata:{state:'closed',candidateId:target.id,applicationId:null,revision:b.revision+1,primaryIntakeId:a.id}}});
      eventId=(await tx.recruitmentIntakeEvent.create({data:{intakeId:a.id,revision:a.revision+1,actorId:editor.id,action:'merge_intakes',metadata:{state:'completed',candidateId:target.id,applicationId:null,revision:a.revision+1,intakeIds:[a.id,b.id],fileCount:1,receiptCount:2}}})).id;
    });
    const info=(await get(editor,`/recruitment-intakes/${a.id}/merge-undo`).expect(200)).body;
    expect(info).toMatchObject({allowed:true,eventId,receiptCount:2});
    await post(editor,`/recruitment-intakes/${a.id}/undo-merge`,{requestId:randomUUID(),eventId,expectedRevision:a.revision+1,reason:'Synthetic legacy wrong-person correction'}).expect(201);
    expect((await intakes.detail(b.id,editor)).candidateDraft?.name).toBe('Synthetic legacy wrong person');expect((await intakes.detail(b.id,editor)).candidateId).toBeNull();expect(await db.talentResumeFile.count({where:{candidateId:target.id}})).toBe(0);expect(await db.recruitmentIntakeFile.count({where:{intakeId:{in:[a.id,b.id]}}})).toBe(2);
  });
  it('safety: retains a newly-created talent and tombstones its withdrawn confirmation',async()=>{
    const identity=candidate(),a=await uploaded({candidateDraft:identity}),b=await uploaded({candidateDraft:identity}),requestId=randomUUID();
    const original={requestId,expectedRevision:a.revision,mode:'candidate_only',candidate:identity,samePersonConfirmed:true,relatedIntakes:[{id:b.id,expectedRevision:b.revision}]};
    const merged=(await post(editor,`/recruitment-intakes/${a.id}/confirm`,original).expect(201)).body,eventId=merged.events.find((event:{action:string})=>event.action==='confirm_intake').id;
    await post(editor,`/recruitment-intakes/${a.id}/undo-merge`,{requestId:randomUUID(),eventId,expectedRevision:merged.revision,reason:'Synthetic new-talent batch correction'}).expect(201);
    expect(await db.talentCandidate.count({where:{id:merged.candidateId,deletedAt:null}})).toBe(1);await post(editor,`/recruitment-intakes/${a.id}/confirm`,original).expect(409);
    const current=await intakes.detail(a.id,editor),companion=await intakes.detail(b.id,editor);
    await post(editor,'/recruitment-intakes/merge',{requestId:randomUUID(),existingCandidateId:merged.candidateId,samePersonConfirmed:true,intakes:[{id:a.id,expectedRevision:current.revision},{id:b.id,expectedRevision:companion.revision}]}).expect(201);
  });
  it('safety: rolls back every undo mutation if a later audit write fails',async()=>{
    const group=await safeBatch(),before=await db.recruitmentIntake.findUniqueOrThrow({where:{id:group.a.id}}),child=await db.recruitmentIntake.findUniqueOrThrow({where:{id:group.b.id}});
    await db.recruitmentIntakeEvent.create({data:{intakeId:child.id,revision:child.revision+1,actorId:editor.id,action:'synthetic_reserved_revision',metadata:{fictional:true}}});
    await post(editor,`/recruitment-intakes/${group.a.id}/undo-merge`,{requestId:randomUUID(),eventId:group.eventId,expectedRevision:before.revision,reason:'Synthetic transaction failure'}).expect(500);
    expect(await db.recruitmentIntake.findUniqueOrThrow({where:{id:before.id}})).toEqual(before);expect(await db.talentResumeFile.count({where:{candidateId:group.target.id}})).toBe(1);expect(await db.recruitmentIntakeEvent.count({where:{intakeId:before.id,action:'undo_merge'}})).toBe(0);
  });
  async function safeBatch(){const identity=candidate(),target=await new TalentsService(db).create(identity,editor),a=await uploaded({candidateDraft:identity}),b=await uploaded({candidateDraft:identity});const merged=(await post(editor,'/recruitment-intakes/merge',{requestId:randomUUID(),existingCandidateId:target.id,samePersonConfirmed:true,intakes:[{id:a.id,expectedRevision:a.revision},{id:b.id,expectedRevision:b.revision}]}).expect(201)).body;return {target,a,b,merged,eventId:merged.events.find((event:{action:string})=>event.action==='merge_intakes').id};}
  it('safety: restores the original waiting-task association after ordinary filing',async()=>{
    const identity=candidate(),waiting=await manual({state:'awaiting_resume',candidateDraft:identity});
    const mail=await db.recruitmentIntake.create({data:{transport:'email',state:'pending_review',ownerId:editor.id,createdById:editor.id,mailboxKey:'synthetic-undo-association',messageId:randomUUID(),sourcePartId:'body',receivedAt:new Date(),bodyText:'Synthetic resume body',sourceChannel:'referral',candidateDraft:identity}}),source=await intakes.upload(mail.id,mail.revision,pdf(),editor);
    const linked=await intakes.associate(source.id,{expectedRevision:source.revision,targetIntakeId:waiting.id,expectedTargetRevision:waiting.revision},editor);
    const before=await intakes.detail(source.id,editor),filed=await intakes.confirm(waiting.id,{expectedRevision:linked.revision,requestId:randomUUID(),mode:'candidate_only',candidate:identity},editor);
    const info=(await get(editor,`/recruitment-intakes/${waiting.id}/merge-undo`).expect(200)).body;expect(info.allowed).toBe(true);
    await post(editor,`/recruitment-intakes/${waiting.id}/undo-merge`,{requestId:randomUUID(),eventId:info.eventId,expectedRevision:filed.revision,reason:'Synthetic associated filing correction'}).expect(201);
    expect(await intakes.detail(source.id,editor)).toMatchObject({associatedToId:waiting.id,state:before.state,candidateId:null});expect((await intakes.detail(waiting.id,editor)).candidateId).toBeNull();
  });
  for(const action of ['cancel','historical'] as const)it(`safety: refuses undo after ${action} follow-up without changing any receipt`,async()=>{
    const identity=candidate(),target=await new TalentsService(db).create(identity,editor),followUps=new TalentFollowUpsService(db,new TalentsService(db));
    const plan=await followUps.create(target.id,{occurredAt:'2037-01-05',channel:'phone',summary:'Synthetic existing plan',nextFollowUpAt:'2037-01-06'},editor);
    const a=await uploaded({candidateDraft:identity}),b=await uploaded({candidateDraft:identity});const merged=await intakes.merge({requestId:randomUUID(),existingCandidateId:target.id,samePersonConfirmed:true,intakes:[{id:a.id,expectedRevision:a.revision},{id:b.id,expectedRevision:b.revision}]},editor);
    const candidateBefore=await db.talentCandidate.findUniqueOrThrow({where:{id:target.id}}),rowBefore=await db.recruitmentIntake.findUniqueOrThrow({where:{id:a.id}});
    if(action==='cancel')await followUps.cancel(target.id,plan.id,editor);else await followUps.create(target.id,{occurredAt:'2037-01-04',channel:'phone',summary:'Synthetic historical supplement'},editor);
    expect(await db.talentCandidate.findUniqueOrThrow({where:{id:target.id}})).toEqual(candidateBefore);
    const info=(await get(editor,`/recruitment-intakes/${a.id}/merge-undo`).expect(200)).body;expect(info.allowed).toBe(false);expect(info.reason).toContain('跟进');
    await post(editor,`/recruitment-intakes/${a.id}/undo-merge`,{requestId:randomUUID(),eventId:info.eventId,expectedRevision:merged.revision,reason:'Synthetic later-business conflict'}).expect(409);
    expect(await db.recruitmentIntake.findUniqueOrThrow({where:{id:a.id}})).toEqual(rowBefore);expect(await db.talentResumeFile.count({where:{candidateId:target.id}})).toBe(1);
  });
  it('merges repeated receipts atomically, preserves sources and deduplicates renamed files',async()=>{
    const identity=candidate();const seed=await manual();
    const target=await intakes.confirm(seed.id,{requestId:randomUUID(),expectedRevision:seed.revision,mode:'candidate_only',candidate:identity},editor);
    const before=await db.talentCandidate.findUniqueOrThrow({where:{id:target.candidateId!}});
    const receipts:Array<{id:string;revision:number}>=[];
    for(let n=0;n<5;n++){
      const row=await manual({candidateDraft:identity,positionName:`Synthetic role ${n}`});
      const file=pdf();file.originalname=`renamed-${n}.pdf`;if(n>1){file.buffer=resumePdfFixture({comment:'Synthetic history '+n});file.size=file.buffer.length;}
      receipts.push(await intakes.upload(row.id,row.revision,file,editor));
    }
    const body={requestId:randomUUID(),existingCandidateId:target.candidateId,samePersonConfirmed:true,intakes:receipts.map(row=>({id:row.id,expectedRevision:row.revision}))};
    const response=await post(editor,'/recruitment-intakes/merge',body).expect(201);
    expect(response.body).toMatchObject({candidateId:target.candidateId,state:'completed'});
    await post(editor,'/recruitment-intakes/merge',body).expect(201);
    expect(await db.talentCandidate.findUniqueOrThrow({where:{id:target.candidateId!}})).toEqual(before);
    expect(await db.talentResumeFile.count({where:{candidateId:target.candidateId!}})).toBe(3);
    expect(await db.recruitmentIntake.count({where:{id:{in:receipts.map(row=>row.id)},candidateId:target.candidateId!}})).toBe(5);
    expect(await db.recruitmentIntakeFile.count({where:{intakeId:{in:receipts.map(row=>row.id)}}})).toBe(5);
    expect((await intakes.list({candidateId:target.candidateId!,page:1,pageSize:20} as never,editor)).total).toBe(6);
    const history=await get(editor,`/recruitment-intakes?candidateId=${target.candidateId}&page=1&pageSize=20`).expect(200);
    expect(history.body.total).toBe(6);
    expect(await db.talentApplication.count({where:{candidateId:target.candidateId!}})).toBe(0);
    await post(reader,'/recruitment-intakes/merge',{...body,requestId:randomUUID()}).expect(403);
    await post(second,'/recruitment-intakes/merge',body).expect(403);
  });
  it('rejects stale or unconfirmed merges without changing any receipt',async()=>{
    const identity=candidate(),seed=await manual(),target=await intakes.confirm(seed.id,{requestId:randomUUID(),expectedRevision:seed.revision,mode:'candidate_only',candidate:identity},editor);
    const a=await manual(),b=await manual();
    const body={requestId:randomUUID(),existingCandidateId:target.candidateId,samePersonConfirmed:true,intakes:[{id:a.id,expectedRevision:a.revision},{id:b.id,expectedRevision:b.revision+1}]};
    await post(editor,'/recruitment-intakes/merge',body).expect(409);
    expect((await intakes.detail(a.id,editor)).state).toBe(a.state);
    await post(editor,'/recruitment-intakes/merge',{...body,samePersonConfirmed:false}).expect(400);
    for(const samePersonConfirmed of ['true','false',1])await post(editor,'/recruitment-intakes/merge',{...body,samePersonConfirmed}).expect(400);
    await post(editor,'/recruitment-intakes/merge',{...body,intakes:[null]}).expect(400);
    await post(editor,'/recruitment-intakes/merge',{...body,intakes:[body.intakes[0],body.intakes[0]]}).expect(400);
  });
  it('files multiple receipts into one new talent with a single confirmation and rejects stale companions',async()=>{
    const identity=candidate(),first=await uploaded({candidateDraft:identity}),secondRow=await uploaded({candidateDraft:identity});
    const body={requestId:randomUUID(),expectedRevision:first.revision,mode:'candidate_only',candidate:identity,samePersonConfirmed:true,relatedIntakes:[{id:secondRow.id,expectedRevision:secondRow.revision+1}]};
    const before=await db.talentCandidate.count();
    await post(editor,`/recruitment-intakes/${first.id}/confirm`,{...body,mode:'candidate_application',application:{positionName:'Synthetic grouped job'}}).expect(400);
    await post(editor,`/recruitment-intakes/${first.id}/confirm`,{...body,followUpPlanAction:'replace'}).expect(400);
    await post(editor,`/recruitment-intakes/${first.id}/confirm`,body).expect(409);
    expect(await db.talentCandidate.count()).toBe(before);
    body.relatedIntakes[0].expectedRevision=secondRow.revision;
    const response=await post(editor,`/recruitment-intakes/${first.id}/confirm`,body).expect(201);
    const target=response.body.candidateId;
    expect(await db.talentCandidate.count()).toBe(before+1);
    expect((await intakes.detail(secondRow.id,editor)).candidateId).toBe(target);
    expect(await db.talentResumeFile.count({where:{candidateId:target}})).toBe(1);
    await post(editor,`/recruitment-intakes/${first.id}/confirm`,body).expect(201);
    await intakes.trash(secondRow.id,(await intakes.detail(secondRow.id,editor)).revision,false,editor);
    const history=await intakes.list({candidateId:target,page:1,pageSize:20} as never,editor);
    expect(history.total).toBe(2);expect(history.items.some(row=>row.deletedAt)).toBe(true);
    expect(history.items.every(row=>row.files.length===1)).toBe(true);
    expect(history.items.find(row=>row.id===first.id)?.receiptCount).toBe(2);
  });
  it('separates actionable receipts from cleared history and never matches platform addresses or names alone',async()=>{
    const prefix='SyntheticMergeMatch';
    const target=await new TalentsService(db).create({...candidate(),name:prefix+' shared name',email:'candidate-merge@example.invalid'},editor);
    const matched=await manual({candidateDraft:{name:prefix+' contact',phone:target.phone}});
    const email=await manual({candidateDraft:{name:prefix+' email',email:'CANDIDATE-MERGE@EXAMPLE.INVALID'}});
    const nameOnly=await manual({candidateDraft:{name:target.name}});
    const platform=await manual({candidateDraft:{name:prefix+' platform1',email:'cv@notice.liepin.com'}});
    await manual({candidateDraft:{name:prefix+' platform2',email:'cv@notice.liepin.com'}});
    const cleared=await db.recruitmentIntake.create({data:{ownerId:editor.id,createdById:editor.id,state:'pending_review',transport:'email',mailboxKey:'fictional-match-history',messageId:randomUUID(),sourcePartId:'body',receivedAt:new Date(),createdAt:new Date(Date.now()-40*86400000),candidateDraft:{name:prefix+' cleared'}}});
    await db.$transaction(async tx=>{await tx.$executeRaw`SELECT set_config('app.recruitment_retention','on',true)`;await tx.recruitmentIntake.update({where:{id:cleared.id},data:{materialExpiredAt:new Date(),revision:{increment:1}}});});
    const pending=await intakes.list({keyword:prefix,processingScope:'pending',page:1,pageSize:20} as never,editor);
    expect(pending.items.find(row=>row.id===matched.id)?.candidateMatches?.[0]?.id).toBe(target.id);
    expect(pending.items.find(row=>row.id===email.id)?.candidateMatches?.[0]?.id).toBe(target.id);
    expect(pending.items.find(row=>row.id===nameOnly.id)?.candidateMatches).toEqual([]);
    expect(pending.items.find(row=>row.id===platform.id)?.duplicateCount).toBe(0);
    expect(pending.items.some(row=>row.id===cleared.id)).toBe(false);
    expect((await intakes.list({keyword:prefix,processingScope:'processed',page:1,pageSize:20} as never,editor)).items.some(row=>row.id===cleared.id)).toBe(true);
  });
  afterAll(async()=>{try{intakes?.onModuleDestroy();await app?.close();await other?.$disconnect();await db?.$disconnect();}finally{await container?.stop();}},30000);
  const post=(actor:AuthUser,route:string,body:object)=>request(app.getHttpServer()).post(route).set('x-test-user',actor.id).send(body);
  const get=(actor:AuthUser,route:string)=>request(app.getHttpServer()).get(route).set('x-test-user',actor.id);
  const postingBody=(extra={})=>({requestId:randomUUID(),demandId,channel:'fictional-channel',name:'Synthetic external role',url:`https://example.invalid/${randomUUID()}`,verifiedIdentity:true,evidence:'Synthetic stable identity was checked',...extra});
  async function manual(extra={}){return intakes.create({requestId:randomUUID(),state:'pending_review',sourceChannel:'referral',...extra},editor);}
  async function uploaded(extra={}){const row=await manual(extra);return intakes.upload(row.id,row.revision,pdf(),editor);}
  const mailPage=(id:string,attachments:unknown[]=[],bodyText='Name: Synthetic applicant\nPhone: 19900009999')=>({mailboxKey:'fictional-intake-mailbox',authorizedFrom:'2037-01-01T00:00:00.000Z',
    messages:[{id,receivedAt:'2037-01-02T00:00:00Z',subject:'Synthetic resume',bodyText,attachments}],nextCursor:null});
  async function waitParse(id:string){for(let i=0;i<100;i++){const row=await intakes.detail(id,editor);if(row.parseStatus!=='processing')return row;await new Promise(r=>setTimeout(r,10));}throw new Error('Synthetic parse did not settle');}

  it('guards all new raw ledgers against readers, narrow confirmers and reviewers',async()=>{
    const row=await manual();
    for(const actor of [reader,confirmer,reviewer]){
      await get(actor,'/recruitment-intakes').expect(403);await get(actor,`/recruitment-intakes/${row.id}`).expect(403);
      await get(actor,'/recruitment-postings').expect(403);await get(actor,'/recruitment-intakes/mailbox/status').expect(403);
    }
  });

  it('keeps mail from a deleted-demand posting unassigned without dropping the message or reviving demand eligibility',async()=>{
    const draft=await demands.createLocal({requestId:randomUUID(),deptId,positionId,headcount:1,reason:'Synthetic retired mailbox demand'},editor);
    const pending=await demands.actLocal(draft.id,{expectedRevision:draft.revision,action:'submit'},editor);
    const approved=await demands.actLocal(draft.id,{expectedRevision:pending.revision,action:'approve'},reviewer);
    const externalId='synthetic-retired-'+randomUUID();
    const posting=await postings.create(postingBody({demandId:approved.id,externalId}),editor);
    const existing=await manual({postingId:posting!.id,demandId:approved.id,candidateDraft:candidate()});
    await new RecruitmentLifecycleService(db,demands).remove(approved.id,{expectedRevision:approved.revision,reason:'Synthetic recruitment is no longer needed'},editor);
    await expect(intakes.create({requestId:randomUUID(),postingId:posting!.id,demandId:null},editor)).rejects.toMatchObject({status:400});
    await expect(db.recruitmentIntake.create({data:{requestId:randomUUID(),createdById:editor.id,ownerId:editor.id,postingId:posting!.id,demandId:null,
      transport:'manual',state:'awaiting_resume'}})).rejects.toThrow('RECRUITMENT_DEMAND_DELETED');
    const edited=await intakes.update(existing.id,{expectedRevision:existing.revision,postingId:posting!.id,demandId:approved.id,sourceNotes:'Synthetic historical intake correction'},editor);
    expect(edited).toMatchObject({demandId:approved.id,sourceNotes:'Synthetic historical intake correction'});
    expect(await intakes.confirm(existing.id,{requestId:randomUUID(),expectedRevision:edited.revision,mode:'candidate_only',candidate:existing.candidateDraft!} as never,editor)).toMatchObject({state:'completed'});
    const page=mailPage('Synthetic-retired-mail-'+randomUUID());
    mailbox.status.mockReturnValue({configured:true});
    mailbox.readPage.mockResolvedValue({...page,messages:[{...page.messages[0],postingChannel:'fictional-channel',externalPostingId:externalId}]});
    expect(await intakes.syncMailbox({limit:10},editor)).toMatchObject({synced:1,failed:0,complete:true});
    const intake=await db.recruitmentIntake.findFirstOrThrow({where:{messageId:page.messages[0].id}});
    expect(intake).toMatchObject({postingId:null,demandId:null,issues:expect.arrayContaining(['posting_unverified'])});
    await expect(intakes.create({requestId:randomUUID(),demandId:approved.id},editor)).rejects.toMatchObject({status:400});
    await expect(postings.update(posting!.id,{expectedRevision:posting!.revision,active:false,reason:'Synthetic external posting manually closed'},editor)).resolves.toMatchObject({active:false});
  });
  it('rejects string verification booleans over real HTTP',async()=>{
    await post(editor,'/recruitment-postings',postingBody({verifiedIdentity:'false'})).expect(400);
    await post(editor,'/recruitment-postings',postingBody({active:'false'})).expect(400);
  });
  it('preserves verified identity uniqueness and mapping history without rewriting an intake',async()=>{
    const body=postingBody(),first=await postings.create(body,editor);
    expect((await postings.create(body,editor))!.id).toBe(first!.id);
    await expect(postings.create({...body,requestId:randomUUID()},editor)).rejects.toMatchObject({status:409});
    const source=await manual({postingId:first!.id});
    const updated=await postings.update(first!.id,{expectedRevision:first!.revision,name:'Synthetic renamed external role',reason:'Synthetic renamed listing'},editor);
    expect(updated!.events).toHaveLength(2);
    const stored=await db.recruitmentIntake.findUniqueOrThrow({where:{id:source.id}});
    expect(stored.postingSnapshot).toMatchObject({revision:1,name:body.name,demandId});
    const replacement=await postings.create(postingBody(),editor);
    const remapped=await intakes.update(source.id,{expectedRevision:source.revision,postingId:replacement!.id},editor);
    expect(remapped.events?.at(-1)?.metadata).toMatchObject({mapping:{before:{postingId:first!.id,postingRevision:1,demandId},after:{postingId:replacement!.id,postingRevision:1,demandId}}});
    await expect(postings.update(first!.id,{expectedRevision:1,active:false,reason:'Synthetic stale edit'},editor)).rejects.toMatchObject({status:409});
  });
  it('creates idempotent waiting records and rejects rolling or ambiguous follow-up dates',async()=>{
    const body={requestId:randomUUID(),sourceChannel:'referral',nextFollowUpAt:'2037-01-03T10:00:00+08:00'};
    const row=await intakes.create(body,editor);expect((await intakes.create(body,editor)).id).toBe(row.id);
    await expect(intakes.create({...body,sourceNotes:'different intent'},editor)).rejects.toMatchObject({status:409});
    await expect(intakes.create(body,second)).rejects.toMatchObject({status:403});
    for(const nextFollowUpAt of ['2037-02-30T10:00:00Z','2037-01-01T10:00:00','2037-01-01'])await expect(manual({nextFollowUpAt})).rejects.toMatchObject({status:400});
  });
  it('uploads private files, denies arbitrary object keys and only publishes candidate binding on successful completion',async()=>{
    const row=await uploaded();expect(row.files[0].url).toContain(`/recruitment-intakes/${row.id}/files/`);
    await post(editor,'/recruitment-intakes',{requestId:randomUUID(),objectKey:'talent-resume/arbitrary'}).expect(400);
    const file=await db.recruitmentIntakeFile.findUniqueOrThrow({where:{id:row.files[0].id}});
    expect(file.objectKey.startsWith('recruitment-intake/')).toBe(true);expect(await db.talentResumeFile.count({where:{objectKey:file.objectKey}})).toBe(0);
    for(const actor of [reader,confirmer])await get(actor,`/recruitment-intakes/${row.id}/files/${file.id}`).expect(403);
    await get(editor,`/recruitment-intakes/${row.id}/files/${file.id}`).expect(200);
    const result=await intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate:candidate()},editor);
    expect(await db.talentResumeFile.count({where:{candidateId:result.candidateId!,objectKey:file.objectKey}})).toBe(1);
    expect(result.candidateUrl).toBe(`/talents?candidateId=${result.candidateId}`);expect(result.applicationId).toBeNull();
  });
  it('atomically confirms both modes with idempotency and no extra hiring snapshot or seats',async()=>{
    const row=await manual(),body={requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_application' as const,candidate:candidate(),application:{deptId,positionName:'Synthetic intake role'}};
    const result=await intakes.confirm(row.id,body,editor),retry=await intakes.confirm(row.id,body,editor);
    expect(retry.candidateId).toBe(result.candidateId);expect(retry.applicationId).toBe(result.applicationId);
    expect(result.applicationUrl).toBe(`/talents?candidateId=${result.candidateId}&applicationId=${result.applicationId}`);
    const application=await db.talentApplication.findUniqueOrThrow({where:{id:result.applicationId!},include:{events:true}});
    expect(application).toMatchObject({stage:'screening',recruitmentDemandId:null,recruitmentDemandSnapshot:null});expect(application.events.map(e=>e.action)).toEqual(['create']);
    await expect(intakes.confirm(row.id,{...body,candidate:{...body.candidate,name:'Changed intent'}},editor)).rejects.toMatchObject({status:409});
    await expect(intakes.confirm(row.id,body,second)).rejects.toMatchObject({status:403});
  });
  it('keeps missing phone or unconfirmed source pending without any partial candidate',async()=>{
    const row=await manual(),count=await db.talentCandidate.count();
    await expect(intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate:{name:'Synthetic missing identity',sourceChannel:'referral'} as never},editor)).rejects.toMatchObject({status:400});
    expect(await db.talentCandidate.count()).toBe(count);expect((await intakes.detail(row.id,editor)).state).toBe('pending_review');
    const noSource=await manual({sourceChannel:null});
    await expect(intakes.confirm(noSource.id,{requestId:randomUUID(),expectedRevision:noSource.revision,mode:'candidate_only',candidate:candidate()},editor)).rejects.toMatchObject({status:400});
  });
  it('carries confirmed intake intent and application channel without a hiring snapshot',async()=>{
    const row=await manual({demandId,positionName:'Synthetic intake role'});
    const result=await intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_application',candidate:candidate(),
      application:{deptId,positionName:'Synthetic intake role'}},editor);
    expect(await db.talentApplication.findUniqueOrThrow({where:{id:result.applicationId!}})).toMatchObject({intentDemandId:demandId,sourceChannel:'referral',recruitmentDemandId:null,recruitmentDemandSnapshot:null});
  });
  it('uses the same mutually exclusive work queues for counts, pagination and deep-linked lists',async()=>{
    const tag=`Synthetic queue ${randomUUID()}`;
    const assigned=await manual({demandId,ownerId:second.id,sourceNotes:tag});
    const material=await manual({demandId,ownerId:second.id,sourceNotes:tag,state:'needs_material'});
    const unassigned=await manual({ownerId:second.id,sourceNotes:tag});
    const waiting=await manual({ownerId:second.id,sourceNotes:tag,state:'awaiting_resume'});
    const closed=await manual({ownerId:second.id,sourceNotes:tag});
    await intakes.close(closed.id,{expectedRevision:closed.revision,reason:'Synthetic closed queue item'},editor);
    const base={page:1,pageSize:1,ownerId:second.id,keyword:tag};
    const review=await intakes.list({...base,workQueue:'review'} as never,second);
    const assignment=await intakes.list({...base,workQueue:'assignment'} as never,second);
    expect(review.total).toBe(2);expect(assignment.total).toBe(2);
    const reviewAll=await intakes.list({...base,pageSize:20,workQueue:'review'} as never,second);
    const assignmentAll=await intakes.list({...base,pageSize:20,workQueue:'assignment'} as never,second);
    expect(reviewAll.items.map(row=>row.id).sort()).toEqual([assigned.id,material.id].sort());
    expect(assignmentAll.items.map(row=>row.id).sort()).toEqual([unassigned.id,waiting.id].sort());
    await get(second,'/recruitment-intakes?workQueue=unknown').expect(400);
  });
  it('pages by actual receipt time, keeps manual registration time and does not reorder after edits',async()=>{
    const tag=`Synthetic receipt order ${randomUUID()}`;
    const records:Array<{id:string;revision:number}>=[];
    for(const [transport,receivedAt,createdAt,updatedAt] of [
      ['email','2037-01-01T00:00:00Z','2037-01-10T00:00:00Z','2037-02-01T00:00:00Z'],
      ['manual',null,'2037-01-02T00:00:00Z','2037-01-02T00:00:00Z'],
      ['email','2037-01-03T00:00:00Z','2037-01-10T00:00:00Z','2037-01-03T00:00:00Z'],
      ['email','2037-01-03T00:00:00Z','2037-01-10T00:00:00Z','2037-01-04T00:00:00Z'],
    ] as const) records.push(await db.recruitmentIntake.create({data:{ownerId:editor.id,createdById:editor.id,state:'pending_review',sourceNotes:tag,transport,
      ...(transport==='email'?{mailboxKey:'synthetic-list',messageId:randomUUID(),sourcePartId:'body'}:{requestId:randomUUID()}),
      receivedAt:receivedAt?new Date(receivedAt):null,createdAt:new Date(createdAt),updatedAt:new Date(updatedAt)}}));
    const [oldMail,manualRow,newMail,tieMail]=records;
    const query={page:1,pageSize:2,keyword:tag};
    const first=await intakes.list(query as never,editor),secondPage=await intakes.list({...query,page:2} as never,editor);
    expect(first.total).toBe(4);expect(secondPage.total).toBe(4);
    expect(first.items.map(row=>row.id)).toEqual([newMail.id,tieMail.id].sort());
    expect(secondPage.items.map(row=>row.id)).toEqual([manualRow.id,oldMail.id]);
    await intakes.update(oldMail.id,{expectedRevision:oldMail.revision,sourceNotes:tag+' edited'},editor);
    expect((await intakes.list(query as never,editor)).items.map(row=>row.id)).toEqual(first.items.map(row=>row.id));
  });
  it('finds recognized names without saving a candidate draft and treats keyword symbols literally',async()=>{
    const name=`Synthetic identified ${randomUUID()}`;
    const row=await manual();await db.recruitmentIntake.update({where:{id:row.id},data:{parseStatus:'succeeded',parseResult:{fields:{name}}}});
    expect((await intakes.list({page:1,pageSize:20,keyword:name} as never,editor)).items.map(item=>item.id)).toEqual([row.id]);
    const literal=`Synthetic ${randomUUID()} %_\\'`;
    const exact=await manual({sourceNotes:literal});await manual({sourceNotes:literal.replace('%_','anything')});
    expect((await intakes.list({page:1,pageSize:20,keyword:literal} as never,editor)).items.map(item=>item.id)).toEqual([exact.id]);
  });
  it('lists readable demand context and materials received through the original manual intake',async()=>{
    const tag=`Synthetic demand summary ${randomUUID()}`;
    const identity=candidate(),target=await manual({state:'awaiting_resume',sourceNotes:tag,demandId,candidateDraft:identity});
    const raw=await db.recruitmentIntake.create({data:{ownerId:editor.id,createdById:editor.id,state:'pending_review',transport:'email',mailboxKey:'synthetic-list',messageId:randomUUID(),sourcePartId:'body',receivedAt:new Date('2037-01-02T00:00:00Z'),bodyText:'Synthetic resume body',candidateDraft:identity}});
    const source=await intakes.upload(raw.id,raw.revision,pdf(),editor);
    await intakes.associate(source.id,{expectedRevision:source.revision,targetIntakeId:target.id,expectedTargetRevision:target.revision},editor);
    const item=(await intakes.list({page:1,pageSize:20,keyword:tag,demandId,sourceChannel:'referral',state:'pending_review',ownerId:editor.id} as never,editor)).items[0];
    expect(item).toMatchObject({id:target.id,transport:'manual',demand:{positionName:'Synthetic intake role',departmentName:'Synthetic intake department',deleted:false}});
    expect(item.files).toHaveLength(1);expect(item.associatedFromIds).toEqual([source.id]);
  });
  it('soft deletes and restores only the intake, protects completed content and keeps its talent and files',async()=>{
    const tag=`Synthetic trash ${randomUUID()}`,draft=await uploaded({sourceNotes:tag});
    const completed=await intakes.confirm(draft.id,{requestId:randomUUID(),expectedRevision:draft.revision,mode:'candidate_only',candidate:candidate()},editor);
    const talent=await db.talentCandidate.findUniqueOrThrow({where:{id:completed.candidateId!}}),fileCount=await db.recruitmentIntakeFile.count();
    const deleted=(await post(editor,`/recruitment-intakes/${completed.id}/delete`,{expectedRevision:completed.revision}).expect(200)).body;
    expect(deleted).toMatchObject({id:completed.id,state:'completed',deletedAt:expect.any(String),revision:completed.revision+1,candidateId:talent.id});
    expect((await intakes.list({page:1,pageSize:20,keyword:tag} as never,editor)).total).toBe(0);
    expect((await intakes.list({page:1,pageSize:20,keyword:tag,recordScope:'deleted'} as never,editor)).items.map(row=>row.id)).toEqual([completed.id]);
    await expect(db.recruitmentIntake.update({where:{id:completed.id},data:{sourceNotes:'forbidden terminal edit'}})).rejects.toThrow('immutable');
    await get(editor,`/recruitment-intakes/${completed.id}/files/${completed.files[0].id}`).expect(200);
    await post(editor,`/recruitment-intakes/${completed.id}/delete`,{expectedRevision:completed.revision}).expect(200);
    const restored=(await post(editor,`/recruitment-intakes/${completed.id}/restore`,{expectedRevision:deleted.revision}).expect(200)).body;
    expect(restored).toMatchObject({deletedAt:null,revision:deleted.revision+1,state:'completed',candidateId:talent.id});
    expect(await db.talentCandidate.findUniqueOrThrow({where:{id:talent.id}})).toEqual(talent);expect(await db.recruitmentIntakeFile.count()).toBe(fileCount);
    expect((await intakes.list({page:1,pageSize:20,keyword:tag} as never,editor)).total).toBe(1);
    expect((await intakes.detail(completed.id,editor)).events?.map(event=>event.action)).toEqual(expect.arrayContaining(['delete_intake','restore_intake']));
  });
  it('denies unauthorized trash actions, stale versions and edits to deleted or processing records',async()=>{
    const row=await manual();
    for(const actor of [reader,confirmer,reviewer])for(const action of ['delete','restore'])await post(actor,`/recruitment-intakes/${row.id}/${action}`,{expectedRevision:row.revision}).expect(403);
    await post(editor,`/recruitment-intakes/${row.id}/delete`,{expectedRevision:99}).expect(409);
    await db.recruitmentIntake.update({where:{id:row.id},data:{parseStatus:'processing',parseToken:randomUUID(),parseDeadlineAt:new Date(Date.now()+60000)}});
    await post(editor,`/recruitment-intakes/${row.id}/delete`,{expectedRevision:row.revision}).expect(409);
    await db.recruitmentIntake.update({where:{id:row.id},data:{parseStatus:'idle',parseToken:null}});
    const deleted=(await post(editor,`/recruitment-intakes/${row.id}/delete`,{expectedRevision:row.revision}).expect(200)).body;
    await expect(intakes.update(row.id,{expectedRevision:deleted.revision,sourceNotes:'not allowed'},editor)).rejects.toMatchObject({status:409});
    await expect(intakes.parse(row.id,{expectedRevision:deleted.revision},editor)).rejects.toMatchObject({status:409});
    expect(await db.recruitmentIntake.count({where:{...recruitmentIntakeWorkbenchWhere('intake_assignment',editor.id),id:row.id}})).toBe(0);
    await post(editor,`/recruitment-intakes/${row.id}/restore`,{expectedRevision:row.revision}).expect(409);
    await get(editor,'/recruitment-intakes?recordScope=invalid').expect(400);
  });
  it('keeps deleted email sources as deduplication tombstones on retries',async()=>{
    mailbox.status.mockReturnValue({configured:true});await db.recruitmentMailboxState.deleteMany();
    const page=mailPage(`Synthetic-deleted-source-${randomUUID()}`);mailbox.readPage.mockResolvedValue(page);
    await intakes.syncMailbox({limit:10},editor);const row=await db.recruitmentIntake.findFirstOrThrow({where:{messageId:page.messages[0].id}});
    await post(editor,`/recruitment-intakes/${row.id}/delete`,{expectedRevision:row.revision}).expect(200);
    expect(await intakes.syncMailbox({limit:10},editor)).toMatchObject({synced:0,skipped:1,failed:0});
    expect(await db.recruitmentIntake.count({where:{messageId:page.messages[0].id}})).toBe(1);
    expect((await intakes.list({page:1,pageSize:20,recordScope:'deleted',keyword:row.subject!} as never,editor)).items.map(item=>item.id)).toContain(row.id);
  });
  it('exposes real reading and finished counts without advancing a failed-page checkpoint',async()=>{
    mailbox.status.mockReturnValue({configured:true});await db.recruitmentMailboxState.deleteMany();
    let release!:(value:ReturnType<typeof mailPage>)=>void;mailbox.readPage.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    const running=intakes.syncMailbox({limit:10},editor);for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,5));expect(release).toBeDefined();
    const status=await intakes.mailboxStatus(editor);release(mailPage(`Synthetic-progress-${randomUUID()}`));await running;
    expect(status).toMatchObject({progress:{status:'running',phase:'reading',processed:0,total:null,limit:10}});
    const done=await intakes.mailboxStatus(editor);expect(done).toMatchObject({progress:{status:'completed',processed:1,total:1,synced:1,failed:0,hasMore:false,finishedAt:expect.any(String)}});
    mailbox.readPage.mockRejectedValueOnce(new Error('Synthetic mailbox interruption'));await expect(intakes.syncMailbox({limit:10},editor)).rejects.toThrow();
    expect(await intakes.mailboxStatus(editor)).toMatchObject({progress:{status:'failed',processed:0,finishedAt:expect.any(String)}});
  });
  it('returns its own finished progress even when the next actor has acquired the mailbox',async()=>{
    mailbox.status.mockReturnValue({configured:true});await db.recruitmentMailboxState.deleteMany();mailbox.readPage.mockResolvedValue(mailPage(`Synthetic-own-result-${randomUUID()}`));
    const requestId=randomUUID(),nextId=randomUUID(),original=db.recruitmentMailboxState.findUnique.bind(db.recruitmentMailboxState);
    const spy=jest.spyOn(db.recruitmentMailboxState,'findUnique').mockImplementationOnce((async(args:unknown)=>{
      const state=await original(args as never);const prior=state!.readProgress as Record<string,unknown>;
      await db.recruitmentMailboxState.update({where:{id:'primary'},data:{leaseToken:randomUUID(),leaseUntil:new Date(Date.now()+60000),readProgress:{...prior,requestId:nextId,status:'running',finishedAt:null,processed:0}}});
      return original(args as never);
    }) as never);
    try{expect(await intakes.syncMailbox({limit:10,requestId},editor)).toMatchObject({progress:{requestId,status:'completed',processed:1}});}
    finally{spy.mockRestore();await db.recruitmentMailboxState.update({where:{id:'primary'},data:{leaseToken:null,leaseUntil:null}});}
  });
  it('removes deleted receipts from demand progress and restores their counts consistently',async()=>{
    const progress=new RecruitmentDemandApplicationsService(db),before=(await progress.progress(demandId,editor)).intakes!.pending_review;
    const row=await manual({demandId});expect((await progress.progress(demandId,editor)).intakes!.pending_review).toBe(before+1);
    const deleted=(await post(editor,`/recruitment-intakes/${row.id}/delete`,{expectedRevision:row.revision}).expect(200)).body;
    expect((await progress.progress(demandId,editor)).intakes!.pending_review).toBe(before);
    await post(editor,`/recruitment-intakes/${row.id}/restore`,{expectedRevision:deleted.revision}).expect(200);
    expect((await progress.progress(demandId,editor)).intakes!.pending_review).toBe(before+1);
  });
  it('binds a previously unassigned reused application only at its displayed revision',async()=>{
    const original=await new TalentsService(db).create(candidate(),editor);
    const existing=await new TalentRecruitmentService(db,demands).create(original.id,{deptId,positionName:'Synthetic intake role'},editor);
    const row=await manual({demandId,positionName:'Synthetic intake role',candidateDraft:{name:original.name,phone:original.phone}});
    const body={requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_application' as const,existingCandidateId:original.id,
      existingApplicationId:existing.id,expectedExistingApplicationRevision:existing.revision+1,application:{deptId,positionName:'Synthetic intake role'}};
    await expect(intakes.confirm(row.id,body as never,editor)).rejects.toMatchObject({status:409});
    expect((await intakes.detail(row.id,editor)).state).toBe('pending_review');
    const result=await intakes.confirm(row.id,{...body,expectedExistingApplicationRevision:existing.revision} as never,editor);
    expect(await db.talentApplication.findUniqueOrThrow({where:{id:result.applicationId!}})).toMatchObject({intentDemandId:demandId,sourceChannel:null,revision:existing.revision+1});
  });
  it('does not silently reassign an existing application from another intended demand',async()=>{
    const draft=await demands.createLocal({requestId:randomUUID(),deptId,positionId,headcount:1,reason:'Synthetic second demand'},editor);
    const pending=await demands.actLocal(draft.id,{expectedRevision:draft.revision,action:'submit'},editor);
    const otherDemand=await demands.actLocal(draft.id,{expectedRevision:pending.revision,action:'approve'},reviewer);
    const original=await new TalentsService(db).create(candidate(),editor);
    const existing=await new TalentRecruitmentService(db,demands).create(original.id,{deptId,positionName:'Synthetic intake role',intentDemandId:otherDemand.id} as never,editor);
    const row=await manual({demandId,positionName:'Synthetic intake role',candidateDraft:{name:original.name,phone:original.phone}});
    await expect(intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_application',existingCandidateId:original.id,
      existingApplicationId:existing.id,expectedExistingApplicationRevision:existing.revision,application:{deptId,positionName:'Synthetic intake role'}} as never,editor)).rejects.toMatchObject({status:409});
    expect((await intakes.detail(row.id,editor)).state).toBe('pending_review');
    expect((await db.talentApplication.findUniqueOrThrow({where:{id:existing.id}})).intentDemandId).toBe(otherDemand.id);
  });
  it('reuses one candidate without replacing fields or follow-ups, requires explicit same-job reuse and permits another job',async()=>{
    const original=await new TalentsService(db).create(candidate(),editor);
    const follow=await db.talentFollowUp.create({data:{candidateId:original.id,occurredAt:new Date('2037-01-01'),channel:'phone',summary:'Synthetic existing follow-up',nextFollowUpAt:new Date('2037-02-01'),planStatus:'pending',createdById:editor.id}});
    const identity={name:original.name,phone:original.phone},first=await manual({nextFollowUpAt:'2037-01-04T00:00:00Z',candidateDraft:identity}),fields={deptId,positionName:'Synthetic first job'};
    const result=await intakes.confirm(first.id,{requestId:randomUUID(),expectedRevision:first.revision,mode:'candidate_application',existingCandidateId:original.id,application:fields},editor);
    const secondRow=await manual({candidateDraft:identity});
    await expect(intakes.confirm(secondRow.id,{requestId:randomUUID(),expectedRevision:secondRow.revision,mode:'candidate_application',existingCandidateId:original.id,application:fields},editor)).rejects.toMatchObject({status:409});
    const reused=await intakes.confirm(secondRow.id,{requestId:randomUUID(),expectedRevision:secondRow.revision,mode:'candidate_application',existingCandidateId:original.id,existingApplicationId:result.applicationId!,application:fields},editor);
    expect(reused.applicationId).toBe(result.applicationId);
    const third=await manual({candidateDraft:identity});await intakes.confirm(third.id,{requestId:randomUUID(),expectedRevision:third.revision,mode:'candidate_application',existingCandidateId:original.id,application:{deptId,positionName:'Synthetic second job'}},editor);
    expect(await db.talentApplication.count({where:{candidateId:original.id}})).toBe(2);
    expect(await db.talentFollowUp.findUnique({where:{id:follow.id}})).toEqual(follow);
    expect((await db.talentCandidate.findUniqueOrThrow({where:{id:original.id}})).name).toBe(original.name);
  });
  it('rolls back candidate and application creation when the existing candidate file cap fails',async()=>{
    const original=await new TalentsService(db).create(candidate(),editor),row=await uploaded({candidateDraft:{name:original.name,phone:original.phone}});
    for(let i=0;i<3;i++)await db.talentResumeFile.create({data:{candidateId:original.id,objectKey:`talent-resume/fictional/${randomUUID()}`,fileName:'Synthetic.pdf',mimeType:'application/pdf',fileSize:10,uploadedById:editor.id}});
    await expect(intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_application',existingCandidateId:original.id,application:{positionName:'Synthetic capped job'}},editor)).rejects.toMatchObject({status:409});
    expect(await db.talentApplication.count({where:{candidateId:original.id}})).toBe(0);expect((await intakes.detail(row.id,editor)).state).toBe('pending_review');
  });
  it('returns a phone-specific 409 when original candidate creation wins after intake precheck',async()=>{
    const row=await manual(),fields=candidate();
    const talents=(intakes as unknown as {talents:TalentsService}).talents;
    const original=talents.createInTransaction.bind(talents);
    const spy=jest.spyOn(talents,'createInTransaction').mockImplementationOnce(async(tx,input,user)=>{
      await new TalentsService(other).create(input,user);
      return original(tx,input,user);
    });
    try {
      await expect(intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate:fields},editor))
        .rejects.toMatchObject({status:409,response:{data:{reason:'TALENT_PHONE_EXISTS',candidateId:expect.any(String)}}});
      expect((await intakes.detail(row.id,editor)).state).toBe('pending_review');
      expect(await db.talentCandidate.count({where:{phone:fields.phone}})).toBe(1);
    }finally{spy.mockRestore();}
  });
  it('retains a private bound object when upload commit succeeds but its acknowledgement is lost',async()=>{
    const row=await manual(),original=db.$transaction.bind(db);let acknowledgementLost=false;
    const spy=jest.spyOn(db,'$transaction').mockImplementation((async(...args:unknown[])=>{
      const result=await (original as (...values:unknown[])=>Promise<unknown>)(...args);
      // Authorization now has its own read-only transaction: lose only the file-binding commit acknowledgement.
      if(!acknowledgementLost&&await other.recruitmentIntakeFile.findFirst({where:{intakeId:row.id}})){acknowledgementLost=true;throw new Error('Synthetic commit acknowledgement lost');}
      return result;
    }) as never);
    try{await expect(intakes.upload(row.id,row.revision,pdf(),editor)).rejects.toThrow('Synthetic commit acknowledgement lost');}
    finally{spy.mockRestore();}
    const file=await db.recruitmentIntakeFile.findFirstOrThrow({where:{intakeId:row.id}});
    expect(objects.has(file.objectKey)).toBe(true);
    expect((await intakes.detail(row.id,editor)).files).toHaveLength(1);
  });
  it('requires a close reason and rejects stale versions without losing source follow-up',async()=>{
    const row=await manual({nextFollowUpAt:'2037-01-05T00:00:00Z'});
    await expect(intakes.close(row.id,{expectedRevision:row.revision,reason:' '},editor)).rejects.toMatchObject({status:400});
    const closed=await intakes.close(row.id,{expectedRevision:row.revision,reason:'Synthetic candidate ended communication'},editor);
    expect(closed.nextFollowUpAt).toBe(row.nextFollowUpAt);
    await expect(intakes.update(row.id,{expectedRevision:row.revision,sourceNotes:'stale'},editor)).rejects.toMatchObject({status:409});
  });
  it('returns 503 without a configured mailbox and writes no intake',async()=>{
    mailbox.readPage.mockClear();
    mailbox.status.mockReturnValue({configured:false});const count=await db.recruitmentIntake.count();
    await post(editor,'/recruitment-intakes/mailbox/sync',{}).expect(503);expect(await db.recruitmentIntake.count()).toBe(count);expect(mailbox.readPage).not.toHaveBeenCalled();
  });
  it('requires admin approval for an independent seven-day job and allows bounded historical review recovery',async()=>{
    const requestId=randomUUID(),key='recruitment-mail|alimail:'+'a'.repeat(64),normalBefore=await db.recruitmentMailboxState.findUnique({where:{id:'primary'}});
    const adminRow=await db.user.create({data:{name:'Synthetic historical intake administrator',sysRole:'system_admin',status:'active',accountType:'employee',accountAccessState:'enabled',authVersion:0,hrCapabilities:['recruitment_edit']}}),admin={...editor,id:adminRow.id,sysRole:'system_admin',hrCapabilities:adminRow.hrCapabilities,authVersion:adminRow.authVersion,loginMode:'formal'} as AuthUser;
    const source={id:'recruitment-mail',name:'Synthetic inbox',stateId:'primary',sourceKey:key,planBackfill:jest.fn(async(f:string,u:string)=>({from:f,until:u,after:1,maxUid:20,validity:'2'}))};
    (mailbox as any).select=jest.fn(()=>source);(mailbox as any).selectBackfill=jest.fn(scope=>({...source,stateId:backfillStateId(scope.j),readPage:jest.fn(async()=>({mailboxKey:key,authorizedFrom:scope.f,messages:[{...mailPage('alimail:'+'a'.repeat(64)+':2:2').messages[0],receivedAt:new Date(Date.now()-86400000).toISOString(),classification:'uncertain',classificationReason:'Synthetic uncertain history',sender:'fixture@example.invalid',attachmentNames:[]}],nextCursor:null,checkpointCursor:encodeBackfillCursor(scope,'done')})),readMessage:jest.fn(async()=>({mailboxKey:key,authorizedFrom:scope.f,messages:[{...mailPage('alimail:'+'a'.repeat(64)+':2:2').messages[0],receivedAt:new Date(Date.now()-86400000).toISOString()}],nextCursor:null}))}));
    mailbox.status.mockReturnValue({configured:true});
    try{
      await expect(intakes.startBackfill({requestId,mailboxId:'recruitment-mail'},editor)).rejects.toMatchObject({status:403});
      const job=await intakes.startBackfill({requestId,mailboxId:'recruitment-mail'},admin);
      expect(job.id).toMatch(/^h[a-f0-9]{19}$/);expect(Date.parse(job.until)-Date.parse(job.from)).toBe(7*86400000);
      expect((await intakes.startBackfill({requestId,mailboxId:'recruitment-mail'},admin)).id).toBe(job.id);expect(source.planBackfill).toHaveBeenCalledTimes(1);
      await intakes.syncMailbox({backfillId:job.id,limit:10},editor);await intakes.syncMailbox({backfillId:job.id,limit:10},editor);
      const review=await db.recruitmentMailReview.findUniqueOrThrow({where:{mailboxKey_messageId:{mailboxKey:key,messageId:'alimail:'+'a'.repeat(64)+':2:2'}}});
      const result=await intakes.classifyMail(review.id,{expectedRevision:review.revision,classification:'resume'},editor);expect(result.intakeId).toBeTruthy();
      expect(await db.recruitmentMailboxState.findUnique({where:{id:'primary'}})).toEqual(normalBefore);
      expect(await db.auditLog.count({where:{entityType:'recruitment_mail_backfill',entityId:requestId}})).toBe(1);
    }finally{delete(mailbox as any).select;delete(mailbox as any).selectBackfill;}
  });
  it('quarantines ambiguous/other metadata, corrects once and never creates a talent automatically',async()=>{
    mailbox.status.mockReturnValue({configured:true});await db.recruitmentMailboxState.deleteMany();
    const original=mailPage(`Synthetic-triage-${randomUUID()}`);
    const page={...original,messages:[{...original.messages[0],classification:'other',classificationReason:'Synthetic invoice classification',sender:'fictional@example.invalid',attachmentNames:['fictional.pdf'],bodyText:'',attachments:[]}]};
    mailbox.readPage.mockResolvedValue(page);
    const before=await db.recruitmentIntake.count(),candidates=await db.talentCandidate.count();
    await intakes.syncMailbox({limit:10},editor);await intakes.syncMailbox({limit:10},editor);
    expect(await db.recruitmentIntake.count()).toBe(before);
    const reviews=await intakes.mailReviews({page:1,pageSize:20,classification:'other'} as never,editor);
    const row=reviews.items.find(r=>r.messageId===original.messages[0].id)!;expect(row).toBeDefined();
    expect((row as any).bodyText).toBeUndefined();
    const select=jest.fn(()=>({id:'recruitment-mail',name:'Synthetic mailbox',stateId:'primary',readMessage:jest.fn().mockResolvedValue(original)}));
    (mailbox as any).select=select;
    try {
      await expect(intakes.classifyMail(row.id,{expectedRevision:row.revision,classification:'resume'},reader)).rejects.toMatchObject({status:403});
      const result=await intakes.classifyMail(row.id,{expectedRevision:row.revision,classification:'resume'},editor);
      expect(result.intakeId).toBeTruthy();expect(await db.recruitmentIntake.count()).toBe(before+1);
      await expect(intakes.classifyMail(row.id,{expectedRevision:row.revision,classification:'other'},editor)).rejects.toMatchObject({status:409});
      expect(await db.talentCandidate.count()).toBe(candidates);
      expect(await db.auditLog.count({where:{entityType:'recruitment_mail_review',entityId:row.id}})).toBeGreaterThan(0);
    }finally{delete (mailbox as any).select;}
  });
  it('keeps whole-page cursor on a failed unit, replays without duplicates and quarantines unsupported/link-only material',async()=>{
    mailbox.status.mockReturnValue({configured:true});await db.recruitmentMailboxState.deleteMany();
    const id=`Synthetic-${randomUUID()}`,file=pdf(),page=mailPage(id,[{id:'one',fileName:'one.pdf',mimeType:file.mimetype,bytes:file.buffer},{id:'two',fileName:'two.pdf',mimeType:file.mimetype,bytes:file.buffer}]);page.nextCursor='synthetic-next' as never;
    mailbox.readPage.mockResolvedValue(page);storage.uploadIntakeFile.mockRejectedValueOnce(new Error('Synthetic transient storage failure'));
    const partial=await intakes.syncMailbox({limit:10},editor);expect(partial).toMatchObject({synced:1,failed:1,complete:false});
    expect(await intakes.mailboxStatus(editor)).toMatchObject({progress:{status:'partial',processed:1,total:1,synced:1,failed:1}});
    expect((await db.recruitmentMailboxState.findUniqueOrThrow({where:{id:'primary'}})).cursor).toBeNull();
    const recovered=await intakes.syncMailbox({limit:10},editor);expect(recovered).toMatchObject({synced:1,skipped:1,failed:0,complete:true});
    expect(await db.recruitmentIntake.count({where:{messageId:id}})).toBe(2);
    const next=mailPage(`Synthetic-${randomUUID()}`,[{id:'unsupported',fileName:'sample.exe',mimeType:'application/octet-stream',bytes:Buffer.from('Synthetic unsupported')}]);
    mailbox.readPage.mockResolvedValue(next);await intakes.syncMailbox({limit:10},editor);
    expect(mailbox.readPage).toHaveBeenLastCalledWith({cursor:'synthetic-next',limit:10});
    expect(await db.recruitmentIntake.findFirst({where:{messageId:next.messages[0].id}})).toMatchObject({state:'needs_material',sourceChannel:null,issues:expect.arrayContaining(['unsupported_attachment','posting_unverified','source_unverified'])});
    mailbox.readPage.mockResolvedValue(mailPage(`Synthetic-${randomUUID()}`,[],'https://example.invalid/notification'));await intakes.syncMailbox({limit:10},editor);
    expect(await db.recruitmentIntake.count({where:{state:'needs_material',issues:{has:'link_only'}}})).toBe(1);
  });
  it('associates a mail source to the original waiting task without replacing owner, job or follow-up',async()=>{
    const identity=candidate(),waiting=await intakes.create({requestId:randomUUID(),state:'awaiting_resume',sourceChannel:'referral',ownerId:second.id,positionName:'Synthetic original intent',nextFollowUpAt:'2037-01-06T00:00:00Z',candidateDraft:identity},editor);
    const messageId=`Synthetic-${randomUUID()}`;mailbox.readPage.mockResolvedValue(mailPage(messageId));await intakes.syncMailbox({limit:10},editor);
    const raw=await db.recruitmentIntake.findFirstOrThrow({where:{messageId}}),source=await intakes.update(raw.id,{expectedRevision:raw.revision,candidateDraft:identity},editor);
    const merged=await intakes.associate(source.id,{expectedRevision:source.revision,targetIntakeId:waiting.id,expectedTargetRevision:waiting.revision},editor);
    expect(merged).toMatchObject({ownerId:second.id,positionName:'Synthetic original intent',nextFollowUpAt:waiting.nextFollowUpAt,associatedFromIds:[source.id],mail:{messageId}});
    expect((await intakes.detail(source.id,editor)).associatedToId).toBe(waiting.id);
  });

  it('persists a terminal checkpoint, reuses it on an empty poll and does not report endless pages',async()=>{
    mailbox.status.mockReturnValue({configured:true});await db.recruitmentMailboxState.deleteMany();
    const count=await db.recruitmentIntake.count();
    mailbox.readPage.mockResolvedValue({...mailPage('unused'),messages:[],checkpointCursor:'terminal-uid-10'});
    expect(await intakes.syncMailbox({limit:10},editor)).toMatchObject({synced:0,failed:0,complete:true,hasMore:false});
    expect((await db.recruitmentMailboxState.findUniqueOrThrow({where:{id:'primary'}})).cursor).toBe('terminal-uid-10');
    await intakes.syncMailbox({limit:10},editor);
    expect(mailbox.readPage).toHaveBeenLastCalledWith({cursor:'terminal-uid-10',limit:10});
    expect(await db.recruitmentIntake.count()).toBe(count);
  });

  it('does not advance a terminal checkpoint until every source unit persists, and quarantines without file writes',async()=>{
    mailbox.status.mockReturnValue({configured:true});
    const checkpoint={mailboxKey:'fictional-intake-mailbox',authorizedFrom:new Date('2037-01-01T00:00:00.000Z'),cursor:'terminal-uid-10',leaseToken:null,leaseUntil:null};
    await db.recruitmentMailboxState.upsert({where:{id:'primary'},create:{id:'primary',...checkpoint},update:checkpoint});
    const file=pdf(),id=`Synthetic-checkpoint-${randomUUID()}`;
    const next={...mailPage(id,[{id:'one',fileName:'one.pdf',mimeType:file.mimetype,bytes:file.buffer}]),checkpointCursor:'terminal-uid-11'};
    mailbox.readPage.mockResolvedValue(next);storage.uploadIntakeFile.mockRejectedValueOnce(new Error('Synthetic bounded storage failure'));
    expect(await intakes.syncMailbox({limit:10},editor)).toMatchObject({failed:1,complete:false});
    expect((await db.recruitmentMailboxState.findUniqueOrThrow({where:{id:'primary'}})).cursor).toBe('terminal-uid-10');
    expect(await intakes.syncMailbox({limit:10},editor)).toMatchObject({synced:1,failed:0,hasMore:false});
    expect((await db.recruitmentMailboxState.findUniqueOrThrow({where:{id:'primary'}})).cursor).toBe('terminal-uid-11');
    const calls=storage.uploadIntakeFile.mock.calls.length,largeId=`Synthetic-oversize-${randomUUID()}`;
    const large=mailPage(largeId,[],'');mailbox.readPage.mockResolvedValue({...large,checkpointCursor:'terminal-uid-12',messages:[{...large.messages[0],materialIssue:'file_too_large'}]});
    await intakes.syncMailbox({limit:10},editor);
    expect(storage.uploadIntakeFile.mock.calls.length).toBe(calls);
    expect(await db.recruitmentIntake.findFirst({where:{messageId:largeId}})).toMatchObject({state:'needs_material',issues:expect.arrayContaining(['file_too_large'])});
  });
  it('stores parse suggestions separately from manual fields, recovers expired work and retries failures',async()=>{
    const row=await uploaded({candidateDraft:{name:'Synthetic manual name'}});
    let finish:(value:unknown)=>void=()=>undefined;
    resumes.parse.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const started=await intakes.parse(row.id,{expectedRevision:row.revision},editor);
    for(let i=0;i<100&&!resumes.parse.mock.calls.length;i++)await new Promise(r=>setTimeout(r,5));
    const manualEdit=await intakes.update(row.id,{expectedRevision:started.revision,candidateDraft:{name:'Synthetic edited during parse'}},editor);
    finish({fields:{name:'Synthetic suggestion'},reviewItems:[]});const done=await waitParse(row.id);
    expect(done.candidateDraft).toEqual({name:'Synthetic edited during parse'});expect(done.parseResult).toMatchObject({fields:{name:'Synthetic suggestion'}});expect(done.revision).toBeGreaterThan(manualEdit.revision);
    await db.recruitmentIntake.update({where:{id:row.id},data:{parseStatus:'processing',parseToken:randomUUID(),parseDeadlineAt:new Date(Date.now()-1000)}});
    const expired=await intakes.detail(row.id,editor);expect(expired.parseStatus).toBe('failed');
    resumes.parse.mockRejectedValueOnce(new Error('Synthetic parse failure'));await intakes.parse(row.id,{expectedRevision:expired.revision},editor);
    const failed=await waitParse(row.id);expect(failed).toMatchObject({parseStatus:'failed',state:'needs_material'});
    resumes.parse.mockResolvedValueOnce({fields:{name:'Synthetic retry result'},reviewItems:[]});await intakes.parse(row.id,{expectedRevision:failed.revision},editor);
    expect(await waitParse(row.id)).toMatchObject({parseStatus:'succeeded',state:'pending_review',candidateDraft:{name:'Synthetic edited during parse'}});
  });
  it('never places phone, draft, parse fields or raw mail in audit/event metadata',async()=>{
    const row=await manual({candidateDraft:{name:'Synthetic protected draft',phone:'19999999999'}});
    await intakes.update(row.id,{expectedRevision:row.revision,candidateDraft:{name:'Synthetic updated protected draft',phone:'19999999999'}},editor);
    const events=await db.recruitmentIntakeEvent.findMany({where:{intakeId:row.id}}),audits=await db.auditLog.findMany({where:{entityType:'recruitment_intake',entityId:row.id}});
    const output=JSON.stringify([...events.map(e=>e.metadata),...audits.map(e=>e.newValue)]);
    expect(output).not.toContain('19999999999');expect(output).not.toContain('Synthetic protected');expect(output).not.toContain('Synthetic updated');
  });
  it('orders editor revocation ahead of a queued confirmation and commits no new candidate',async()=>{
    const row=await manual(),count=await db.talentCandidate.count();let release:()=>void=()=>undefined,ready:()=>void=()=>undefined;
    const held=new Promise<void>(r=>{release=r;}),locked=new Promise<void>(r=>{ready=r;});
    const revocation=other.$transaction(async tx=>{await tx.$executeRaw`UPDATE users SET hr_capabilities=ARRAY[]::varchar[] WHERE id=${second.id}::uuid`;ready();await held;},{timeout:15000});
    await locked;
    const pending=intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate:candidate()},second);
    await new Promise(r=>setTimeout(r,30));release();await revocation;
    await expect(pending).rejects.toMatchObject({status:403});expect(await db.talentCandidate.count()).toBe(count);
    await db.user.update({where:{id:second.id},data:{hrCapabilities:['recruitment_edit']}});
  });
  it('takes the demand ledger before a candidate lock when confirmation competes with an application writer',async()=>{
    const original=await new TalentsService(db).create(candidate(),editor),row=await manual({demandId,candidateDraft:{name:original.name,phone:original.phone}});
    let unlock:()=>void=()=>undefined,ready:()=>void=()=>undefined;
    const held=new Promise<void>(resolve=>{unlock=resolve;}),locked=new Promise<void>(resolve=>{ready=resolve;});
    const writer=other.$transaction(async tx=>{
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('recruitment-demand-ledger',0))`;
      ready();await held;
      await tx.$executeRaw`SET LOCAL lock_timeout='750ms'`;
      await tx.$queryRaw`SELECT id FROM talent_candidates WHERE id=${original.id}::uuid FOR UPDATE`;
    },{timeout:15000}).then(()=>({okay:true}),()=>({okay:false}));
    await locked;
    const confirmation=intakes.confirm(row.id,{requestId:randomUUID(),expectedRevision:row.revision,mode:'candidate_application',
      existingCandidateId:original.id,application:{deptId,positionName:'Synthetic intake role'}},editor).then(()=>({okay:true}),()=>({okay:false}));
    let observed=false;
    try{
      for(let attempt=0;attempt<100;attempt++){
        const [active]=await db.$queryRaw<Array<{count:bigint}>>`SELECT COUNT(*)::bigint AS count FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%recruitment-demand-ledger%'`;
        if(Number(active.count)>0){observed=true;break;}
        await new Promise(resolve=>setTimeout(resolve,10));
      }
    }finally{unlock();}
    const [writerResult,confirmResult]=await Promise.all([writer,confirmation]);
    expect(observed).toBe(true);expect(writerResult.okay).toBe(true);expect(confirmResult.okay).toBe(true);
  });
  it('allows a13MiB manual resume to preview and enter talent records but rejects over20MiB and keeps batch10MiB',async()=>{
    const make=(size:number)=>{const buffer=resumePdfFixture({size});return{originalname:'fictional-large.pdf',mimetype:'application/pdf',buffer,size} as Express.Multer.File;};
    const row=await manual(),large=make(13*1024*1024),saved=await intakes.upload(row.id,row.revision,large,editor);expect(saved.files[0].fileSize).toBe(large.size);
    expect((await intakes.file(row.id,saved.files[0].id,editor)).getStream()).toBeDefined();const entered=await intakes.confirm(row.id,{expectedRevision:saved.revision,requestId:randomUUID(),mode:'candidate_only',candidate:candidate()},editor);expect(await db.talentResumeFile.count({where:{candidateId:entered.candidateId!,fileSize:large.size}})).toBe(1);
    const pending=await manual();await expect(intakes.upload(pending.id,pending.revision,make(20*1024*1024+1),editor)).rejects.toMatchObject({status:400});
    mailbox.status.mockReturnValue({configured:true});mailbox.readPage.mockResolvedValue(mailPage('fictional-large-batch',[{id:'large',fileName:large.originalname,mimeType:large.mimetype,bytes:large.buffer}]));await intakes.syncMailbox({limit:10},editor);const batch=await db.recruitmentIntake.findFirstOrThrow({where:{messageId:'fictional-large-batch'}});expect(batch.state).toBe('needs_material');expect(await db.recruitmentIntakeFile.count({where:{intakeId:batch.id}})).toBe(0);
  });
  it('bounds directory and extraction connections together and releases failed directory work',async()=>{
    const gateway=mailbox as any,key='manual20-directory',seed=()=>db.recruitmentIntake.create({data:{transport:'email',state:'needs_material',createdById:editor.id,ownerId:editor.id,mailboxKey:key,messageId:randomUUID(),sourcePartId:'body',receivedAt:new Date('2037-01-02T00:00:00Z')}}),a=await seed(),b=await seed();
    let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(resolve=>release=resolve),ready=new Promise<void>(resolve=>entered=resolve);const list=jest.fn(async()=>[] as Array<{id:string;fileName:string;mimeType:string}>).mockImplementationOnce(async()=>{entered();await gate;throw new Error('fictional IMAP unavailable');});
    gateway.sourceForKey=()=>({mailboxId:'recruitment-mail'});gateway.select=()=>({sourceKey:key,listAttachments:list});const first=intakes.mailAttachments(a.id,editor),outcome=first.catch(error=>error);
    try{await ready;await expect(intakes.mailAttachments(b.id,editor)).rejects.toMatchObject({status:409});}
    finally{release();await outcome;}
    try{list.mockImplementation(async()=>[] as never);await expect(intakes.mailAttachments(b.id,editor)).resolves.toMatchObject({items:[]});await db.recruitmentIntake.update({where:{id:b.id},data:{parseStatus:'processing'}});await expect(intakes.mailAttachments(b.id,editor)).rejects.toMatchObject({status:409});expect(list).toHaveBeenCalledTimes(2);}
    finally{delete gateway.select;delete gateway.sourceForKey;}
  });
  it('reserves extraction admission before awaiting the capacity check',async()=>{
    const gateway=mailbox as any,key='manual20-admission',date=new Date('2037-01-02T00:00:00Z');
    const row=await db.recruitmentIntake.create({data:{transport:'email',state:'needs_material',createdById:editor.id,ownerId:editor.id,mailboxKey:key,messageId:randomUUID(),sourcePartId:'body',receivedAt:date}});
    const bytes=resumePdfFixture();
    gateway.sourceForKey=()=>({mailboxId:'recruitment-mail'});gateway.select=()=>({sourceKey:key,readAttachment:async()=>({id:'2',fileName:'fictional.pdf',mimeType:'application/pdf',bytes})});
    let release!:()=>void,entered!:()=>void;const ready=new Promise<void>(resolve=>entered=resolve),gate=new Promise<void>(resolve=>release=resolve),usage=intakeStorageQuota.materialUsage;
    const spy=jest.spyOn(intakeStorageQuota,'materialUsage').mockImplementationOnce(async client=>{entered();await gate;return usage(client);});
    const first=intakes.extractAttachment(row.id,{expectedRevision:row.revision,partId:'2'},editor);const outcome=first.then(value=>({value}),error=>({error}));
    try{await ready;await expect(intakes.extractAttachment(row.id,{expectedRevision:row.revision,partId:'2'},editor)).rejects.toMatchObject({status:409});}
    finally{release();await outcome;spy.mockRestore();delete gateway.select;delete gateway.sourceForKey;}
  });
  it('extracts a selected part onto the same intake with source/revision/role guards and idempotent binding',async()=>{
    const original={key:'manual20-source',id:'manual20-message',receivedAt:new Date('2037-01-02T00:00:00Z')},gateway=mailbox as any;let scope=original.key;
    const bytes=resumePdfFixture({size:13*1024*1024});
    const selected={id:'recruitment-mail',sourceKey:scope,stateId:'manual20',listAttachments:jest.fn(async()=>[{id:'2',fileName:'portfolio.pdf',mimeType:'application/pdf'}]),readAttachment:jest.fn(async()=>({id:'2',fileName:'portfolio.pdf',mimeType:'application/pdf',bytes}))};
    gateway.sourceForKey=()=>({mailboxId:'recruitment-mail'});gateway.select=()=>({...selected,sourceKey:scope});
    const seed=()=>db.recruitmentIntake.create({data:{transport:'email',state:'needs_material',createdById:editor.id,ownerId:editor.id,mailboxKey:original.key,messageId:randomUUID(),sourcePartId:'body',receivedAt:original.receivedAt,issues:['file_too_large']}});
    try{const row=await seed();await get(reviewer,`/recruitment-intakes/${row.id}/mail-attachments`).expect(403);await get(editor,`/recruitment-intakes/${row.id}/mail-attachments`).expect(200);expect(selected.readAttachment).not.toHaveBeenCalled();
      const result=await post(editor,`/recruitment-intakes/${row.id}/extract`,{expectedRevision:row.revision,partId:'2'}).expect(201);const value=result.body.data??result.body;expect(value.id).toBe(row.id);expect(value.files[0].fileSize).toBe(bytes.length);expect(await db.recruitmentIntakeEvent.count({where:{intakeId:row.id,action:'extract_mail_attachment'}})).toBe(1);
      await post(editor,`/recruitment-intakes/${row.id}/extract`,{expectedRevision:value.revision,partId:'2'}).expect(201);expect(await db.recruitmentIntakeFile.count({where:{intakeId:row.id}})).toBe(1);
      const changed=await seed();selected.readAttachment.mockImplementationOnce(async()=>{scope='changed-account';return{id:'2',fileName:'portfolio.pdf',mimeType:'application/pdf',bytes};});await post(editor,`/recruitment-intakes/${changed.id}/extract`,{expectedRevision:changed.revision,partId:'2'}).expect(409);expect(await db.recruitmentIntakeFile.count({where:{intakeId:changed.id}})).toBe(0);
    }finally{delete gateway.select;delete gateway.sourceForKey;}
  });
});
