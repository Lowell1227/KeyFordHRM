import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ModuleActor = { id: string; name: string; employeeNo: string; token: string };
export type ModuleFixture = { prefix: string; departmentId: string; subjectIds: string[]; actors: Record<string, ModuleActor> };
const apiContainer = 'hrm-module-permissions-preview-api';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// Refuse the shared stack until its owner deliberately mounts this exact checkout.
export function assertModulePreviewOwnership() {
  const normalize = (s: string) => s.replace(/\\/g, '/').replace(/^\/run\/desktop\/mnt\/host\/([a-z])\//i, '$1:/').replace(/\/$/, '').toLowerCase();
  for (const service of ['api', 'web']) {
    const inspected = JSON.parse(execFileSync('docker', ['inspect', `hrm-module-permissions-preview-${service}`], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }))[0];
    if (inspected.Config.Labels['com.docker.compose.project'] !== 'hrm-module-permissions-preview'
      || !inspected.Mounts.some((m: any) => m.Destination === '/app' && normalize(m.Source) === normalize(path.join(root, service)))) {
      throw Error('Module-permissions preview is not owned by this checkout; its owner must prepare it first');
    }
    if (service === 'web') {
      const bindings = inspected.NetworkSettings.Ports['5173/tcp'] ?? [];
      if (!bindings.length || bindings.some((p: any) => p.HostIp !== '127.0.0.1' || p.HostPort !== '5174')) throw Error('Module-permissions preview must use local port 5174');
    } else if (Object.keys(inspected.NetworkSettings.Networks).some(name => name !== 'hrm_internal')) {
      throw Error('Module-permissions API must remain on the internal-only network');
    }
  }
}

function database(body: string): any {
  assertModulePreviewOwnership();
  const source = `require('./prisma/preview-guard.cjs').assertPreviewEnvironment(process.env);
    if(process.env.HRM_PREVIEW_NAMESPACE!=='modules20261217')throw Error('Wrong module-permissions namespace');
    const {PrismaClient}=require('@prisma/client'),{JwtService}=require('@nestjs/jwt'),db=new PrismaClient();
    (async()=>{if((await db.systemConfig.findUnique({where:{key:'local_preview_fixture_v1'}}))?.value?.fictional!==true)throw Error('Not fictional');
    if(process.env.AI_RESUME_PARSING_ENABLED==='true')throw Error('External parsing must be disabled');
    ${body}})().finally(()=>db.$disconnect()).catch(()=>{process.exitCode=1});`;
  try { return JSON.parse(execFileSync('docker', ['exec', '-i', apiContainer, 'node'], {
    input: source, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 45000,
  })); } catch { throw Error('Module-permissions isolated fixture operation failed; subprocess details withheld'); }
}

// Task-specific acceptance helpers share the same exact-container and fictional-data fence.
export function modulePreviewDatabase(body: string): any { return database(body); }

export function createModuleFixture(): ModuleFixture {
  const prefix = `MPA_${randomUUID().slice(0, 8)}`;
  return database(`const fixture=await db.$transaction(async tx=>{
    const dept=await tx.department.create({data:{name:'虚构${prefix}验收部',company:'fuede'}});
    const subjects=[];for(const suffix of ['甲','乙'])subjects.push(await tx.contractSubject.create({data:{name:'虚构${prefix}'+suffix+'公司'}}));
    const actors={};
    for(const kind of ['admin','manager','employee','probationBound','probationUnbound','outsider']){
      const probation=kind.startsWith('probation');
      const user=await tx.user.create({data:{name:'虚构${prefix}_'+kind,employeeNo:'${prefix}_'+kind,
        sysRole:kind==='admin'?'system_admin':'employee',hrCapabilities:kind==='manager'?['employee_account_manage']:[],
        accountType:kind==='admin'?'service':'employee',accountAccessState:probation?'pending':'enabled',
        status:probation?'probation':'active',deptId:dept.id,entryDate:new Date('2026-01-01')}});
      await tx.employmentRecord.create({data:{userId:user.id,employeeNo:user.employeeNo,deptId:dept.id,
        contractSubjectId:subjects[0].id,companyText:subjects[0].name,company:'fuede',effectiveFrom:new Date('2026-01-01'),entryDate:new Date('2026-01-01'),
        employeeStatus:user.status,changeType:'onboarding',sourceType:'preview_fixture'}});
      if(kind==='probationBound')await tx.externalIdentityBinding.create({data:{userId:user.id,externalUnionId:'FICTIONAL_${prefix}_bound',status:'enabled'}});
      actors[kind]={id:user.id,name:user.name,employeeNo:user.employeeNo};
    }
    return {prefix:'${prefix}',departmentId:dept.id,subjectIds:subjects.map(s=>s.id),actors};
  });
  for(const actor of Object.values(fixture.actors)){
    const u=await db.user.findUniqueOrThrow({where:{id:actor.id}});
    actor.token=new JwtService({secret:process.env.JWT_SECRET}).sign({sub:u.id,employeeNo:u.employeeNo,authVersion:u.authVersion,
      loginMode:u.accountAccessState==='enabled'?'formal':'test',authMethod:u.accountType==='service'?'service':u.accountAccessState==='enabled'?'password':'preview',authenticatedAt:Date.now()},{expiresIn:'30m'});
  }
  console.log(JSON.stringify(fixture));`);
}

export function moduleSession(f: ModuleFixture, kind: string): string {
  return database(`const u=await db.user.findUniqueOrThrow({where:{id:${JSON.stringify(f.actors[kind]!.id)}}});
    if(!u.employeeNo?.startsWith(${JSON.stringify(f.prefix + '_')})||u.deptId!==${JSON.stringify(f.departmentId)}||u.deletedAt||u.archivedAt)throw Error('Foreign fixture');
    console.log(JSON.stringify(new JwtService({secret:process.env.JWT_SECRET}).sign({sub:u.id,employeeNo:u.employeeNo,authVersion:u.authVersion,
    loginMode:u.accountAccessState==='enabled'?'formal':'test',authMethod:u.accountType==='service'?'service':u.accountAccessState==='enabled'?'password':'preview',authenticatedAt:Date.now()},{expiresIn:'30m'})));`);
}

export function closeModuleFixture(f: ModuleFixture): { active: number } {
  const ids = JSON.stringify(Object.values(f.actors).map(a => a.id));
  return database(`const users=await db.user.findMany({where:{id:{in:${ids}}}});
    if(users.length!==${Object.keys(f.actors).length}||users.some(u=>!u.employeeNo?.startsWith(${JSON.stringify(f.prefix + '_')})||u.deptId!==${JSON.stringify(f.departmentId)}))throw Error('Foreign fixture');
    await db.$transaction(async tx=>{
      await tx.externalIdentityBinding.updateMany({where:{userId:{in:${ids}},endedAt:null},data:{endedAt:new Date(),status:'disabled',endedReason:'隔离模块权限验收结束'}});
      await tx.payrollGrant.updateMany({where:{userId:{in:${ids}}},data:{revokedAt:new Date()}});
      await tx.user.updateMany({where:{id:{in:${ids}}},data:{archivedAt:new Date(),accountAccessState:'paused',authVersion:{increment:1}}});
      await tx.department.updateMany({where:{id:${JSON.stringify(f.departmentId)},name:{startsWith:${JSON.stringify('虚构' + f.prefix)}}},data:{isActive:false}});
      await tx.contractSubject.updateMany({where:{id:{in:${JSON.stringify(f.subjectIds)}},name:{startsWith:${JSON.stringify('虚构' + f.prefix)}}},data:{isActive:false}});
    });
    console.log(JSON.stringify({active:await db.user.count({where:{id:{in:${ids}},archivedAt:null}})}));`);
}
