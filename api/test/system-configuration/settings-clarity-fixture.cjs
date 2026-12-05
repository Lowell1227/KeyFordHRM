'use strict';
// Seeds only a new, explicitly owned fictional validation database. Never accepts production containers.
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const container = process.argv[2];
assert.equal(container, 'hrm-settings-20261205-api');
const inspect = JSON.parse(execFileSync('docker', ['inspect', container], { encoding: 'utf8' }))[0];
assert.equal(inspect.Config.Labels['hrm.owner'], 'system-settings-clarity-20261205');
const script = `
require('./prisma/preview-guard.cjs').assertPreviewEnvironment(process.env);
const {PrismaClient}=require('@prisma/client'); const db=new PrismaClient({log:[]});
(async()=>{
 const existing=await db.systemConfig.findUnique({where:{key:'local_preview_fixture_v1'}});
 const manifest=require('./dist/src/auth/test-accounts').TEST_ACCOUNT_MANIFEST;
 const passwordHash=await require('bcrypt').hash('FictionalSettingsOnly',4);
 if(existing?.value?.purpose==='system-settings-clarity') {
  for(const no of ['ADMIN','HR001','EMP001']) { const expected=manifest.find(row=>row.employeeNo===no);await db.user.update({where:{employeeNo:no},data:{name:expected.name,passwordHash}}); }
  console.log(JSON.stringify({fictional:true,alreadyPrepared:true}));return;
 }
 const initialKeys=await db.systemConfig.findMany({select:{key:true}});
 const migrationDefaults=new Set(['dingtalk_notification_enabled','performance_company_final_approver']);
 if(await db.user.count()!==0||initialKeys.some(row=>!migrationDefaults.has(row.key)))throw Error('Refusing nonempty database');
 await db.systemConfig.create({data:{key:'local_preview_fixture_v1',value:{fictional:true,purpose:'system-settings-clarity'}}});
 for(const [employeeNo,sysRole,name] of [['ADMIN','system_admin','虚构配置管理员'],['HR001','hr','虚构人事'],['EMP001','employee','虚构员工']]){
  const user=await db.user.create({data:{employeeNo,sysRole,name:manifest.find(row=>row.employeeNo===employeeNo).name,passwordHash,status:'active',accountType:'test',hrCapabilities:[]}});
  await db.employmentRecord.create({data:{userId:user.id,employeeNo,company:'fuede',effectiveFrom:new Date('2026-01-01'),entryDate:new Date('2026-01-01'),employeeStatus:'active',changeType:'onboarding',sourceType:'preview_fixture'}});
 }
 console.log(JSON.stringify({fictional:true,users:3,realData:0}));
})().catch(error=>{console.error('Owned fixture failed: '+error.name+' '+(error.code||error.message));process.exitCode=1;}).finally(()=>db.$disconnect());`;
const out = execFileSync('docker', ['exec', '-i', '-w', '/app', container, 'node'], { input: script, encoding: 'utf8', stdio: ['pipe','pipe','pipe'] });
process.stdout.write(out);
