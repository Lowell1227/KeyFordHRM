/* Fictional data, disposable PostgreSQL only. No production/default database URL. */
require('reflect-metadata');
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{execFileSync}=require('node:child_process'),path=require('node:path');
const {PrismaClient}=require('@prisma/client'),{PrismaService}=require('../../src/prisma/prisma.service');
const {OperationSourceContextService}=require('../../src/common/operation-source/operation-source-context.service');
const {initializePilot}=require('../../scripts/initialize-account-pilot.cjs');
const name='hrm-account-pilot-'+randomUUID().slice(0,8),owner='hrm-account-pilot-test';let native,db;
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:120000,...options}).trim();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const password=randomUUID();docker(['run','--rm','-d','--name',name,'--label','hrm.owner='+owner,'--memory','256m','--cpus','1','-e','POSTGRES_PASSWORD='+password,'-e','POSTGRES_DB=pilot_test','-p','127.0.0.1::5432','postgres:14-alpine']);
 for(let i=0;i<60;i++){try{docker(['exec',name,'pg_isready','-h','127.0.0.1','-U','postgres']);break}catch{await delay(200)}}
 const port=docker(['port',name,'5432/tcp']).split(':').pop(),url=`postgresql://postgres:${password}@127.0.0.1:${port}/pilot_test?connection_limit=3`;
 execFileSync(process.execPath,[path.resolve(__dirname,'../../node_modules/prisma/build/index.js'),'migrate','deploy'],{env:{...process.env,DATABASE_URL:url},stdio:['ignore','pipe','pipe']});
 native=new PrismaClient({datasources:{db:{url}},log:[]});db=new PrismaService({datasources:{db:{url}},log:[]});
 const admin=await native.user.create({data:{employeeNo:'FICTIONAL-ADMIN',name:'虚构独立管理员',status:'active',accountType:'service',sysRole:'system_admin',passwordHash:'fictional-preserved-service-hash'}});
 const keep=[];for(let i=0;i<4;i++){const u=await native.user.create({data:{employeeNo:'FICTIONAL-HR'+i,name:'虚构试点'+i,status:'active',accountType:'employee',accountAccessState:'enabled',hrCapabilities:i===0?['employee_account_manage']:[],passwordHash:'fictional-preserved-personal-hash'}});keep.push({id:u.id,employeeNo:u.employeeNo});await native.externalIdentityBinding.create({data:{userId:u.id,provider:'dingtalk',externalUnionId:'fictional-'+randomUUID(),status:'enabled'}});}
 for(const [i,state]of ['enabled','paused','pending'].entries())await native.user.create({data:{employeeNo:'FICTIONAL-OTHER'+i,name:'虚构非试点'+i,status:i===0?'resigned':'active',accountType:'employee',accountAccessState:state,passwordHash:'fictional-preserved-other-hash'}});
 const context=new OperationSourceContextService(),run=work=>context.run(context.fromUser({id:admin.id,loginMode:'formal',authMethod:'service'}),()=>db.$transaction(work,{timeout:30000}));
 const snapshot=()=>native.user.findMany({orderBy:{id:'asc'}});const before=await snapshot(),events=await native.operationSourceEvent.count();
 await assert.rejects(run(async tx=>{await initializePilot(tx,keep,admin.id);throw Error('fictional rollback');}),/fictional rollback/);
 assert.deepEqual(await snapshot(),before);assert.equal(await native.auditLog.count(),0);assert.equal(await native.operationSourceEvent.count(),events);console.log('PASS account changes, versions, audits and source events all roll back together');
 const result=await run(tx=>initializePilot(tx,keep,admin.id));assert.equal(result.changed.length,2);assert.equal(result.retained.length,4);assert.ok(result.preservedBusinessValues);
 const after=await snapshot();assert.equal(after.find(u=>u.id===admin.id).passwordHash,admin.passwordHash);for(const old of before){const now=after.find(u=>u.id===old.id);assert.equal(now.passwordHash,old.passwordHash);assert.deepEqual(now.hrCapabilities,old.hrCapabilities);assert.equal(now.status,old.status);assert.equal(now.sysRole,old.sysRole);}
 assert.equal(await native.auditLog.count({where:{action:'initialize_employee_account_delivery'}}),2);assert.equal(await native.operationSourceRecord.count({where:{entityId:{in:result.changed.map(u=>u.id)},tableName:'users',lastLoginMode:'formal'}}),2);console.log('PASS only outside-pilot enabled/paused rows become pending; versions, audits and formal provenance agree');
 const repeated=await run(tx=>initializePilot(tx,keep,admin.id));assert.equal(repeated.changed.length,0);assert.equal(await native.auditLog.count(),2);console.log('PASS replay does not revoke more sessions or duplicate audits');
 await assert.rejects(run(tx=>initializePilot(tx,keep.slice(0,3),admin.id)));await assert.rejects(run(tx=>initializePilot(tx,[keep[0],keep[0],keep[2],keep[3]],admin.id)));console.log('PASS missing or duplicated whitelist identities fail closed');
 await assert.rejects(run(tx=>initializePilot(tx,keep,keep[0].id)));assert.equal(await native.auditLog.count(),2);console.log('PASS ordinary employee cannot act as the independent administrator');
 await native.externalIdentityBinding.updateMany({where:{userId:keep[0].id},data:{status:'disabled'}});await assert.rejects(run(tx=>initializePilot(tx,keep,admin.id)));assert.equal(await native.auditLog.count(),2);console.log('PASS retained account without current DingTalk binding rejects the complete transaction');
})().catch(e=>{console.error(e.name,e.message);process.exitCode=1}).finally(async()=>{await Promise.allSettled([native?.$disconnect(),db?.$disconnect()]);try{if(docker(['inspect','-f','{{index .Config.Labels "hrm.owner"}}',name])===owner)docker(['rm','-f',name]);}catch{}});
