'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('../../../web/node_modules/playwright');
const base = process.env.CONFIGURATION_ACCEPTANCE_URL || 'http://127.0.0.1:18706';
assert.equal(new URL(base).hostname, '127.0.0.1');
assert.equal(new URL(base).port, '18706');
const output = path.resolve(__dirname, '../../../test-results/system-settings-clarity');
fs.mkdirSync(output, { recursive: true });
const results = [];
let activePage;
async function scenario(name, body) {
  try { console.log('CHECK '+name); await body(); results.push({ name, passed: true }); }
  catch(error) {
    if(activePage){await activePage.screenshot({path:path.join(output,'failure-'+name+'.png'),fullPage:true}).catch(()=>{});console.error(JSON.stringify({path:new URL(activePage.url()).pathname,screen:(await activePage.locator('body').innerText()).slice(0,1000)}));}
    results.push({ name, passed: false, error: error.message }); throw error;
  }
}
async function login(page, employeeNo = 'ADMIN') {
  const response = await page.request.post(base + '/api/v1/auth/test-login', { data: { employeeNo } });
  assert.equal(response.status(), 200, 'controlled preview login');
  const token = (await response.json()).data.token;
  await page.goto(base + '/login');
  await page.evaluate(value => { localStorage.setItem('token', value); localStorage.setItem('expiresAt', String(Date.now() + 3600000)); }, token);
  return { authorization: 'Bearer ' + token };
}
async function visible(page, text) { await page.getByText(text, { exact: true }).first().waitFor({ state: 'visible' }); }
async function noOverflow(page) { assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'page must not overflow'); }
async function data(response, status = 200) { assert.equal(response.status(), status); return (await response.json()).data; }
(async () => {
 for(let attempt=0;attempt<30;attempt++) {
  try {const response=await fetch(base+'/api/v1/health',{signal:AbortSignal.timeout(2000)});const value=await response.json();if(value.data?.status==='ok'&&value.data?.db==='ok')break;}catch{}
  if(attempt===29)throw Error('Owned validation API not ready');
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 const browser = await chromium.launch({headless:true});
 try {
  for(const width of [1440,1024,390]) {
   const context=await browser.newContext({viewport:{width,height:900}});
   await context.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
   const page=await context.newPage();activePage=page;page.on('pageerror',error=>console.error('Browser error: '+error.message));const headers=await login(page);
   await scenario('overview-'+width,async()=>{
    await page.goto(base+'/system'); await visible(page,'配置总览');
    await page.locator('#config-ai-resume').waitFor();
    assert.ok(!(await page.getByTestId('system-overview').innerText()).includes('待建设'));
    await noOverflow(page);await page.screenshot({path:path.join(output,'overview-'+width+'.png'),fullPage:true});
   });
   await scenario('draft-runtime-apply-history-'+width,async()=>{
    const id='payroll-access',url=base+'/api/v1/system/configurations/'+id;
    const initial=await data(await page.request.get(url,{headers}));
    await page.goto(base+'/system/configurations/'+id);
    await page.getByRole('region',{name:'当前生效配置'}).waitFor();
    const flag=page.getByRole('switch',{name:'启用薪酬功能',exact:true});
    const before=initial.fields.find(f=>f.key==='PAYROLL_ENABLED').value===true;
    await flag.locator('..').click();
    assert.equal(await flag.getAttribute('aria-checked'), String(!before));
    await visible(page,'有未保存的修改');
    const running=await page.getByRole('region',{name:'当前生效配置'}).innerText();
    assert.ok(running.includes('已关闭'),'formal remains closed in fixture');
    await page.getByTestId('configuration-save').click(); await visible(page,'已保存，尚未应用');
    await page.getByTestId('configuration-test').click();
    await page.getByTestId('configuration-apply').waitFor({state:'visible'});
    await page.getByTestId('configuration-apply').click();
    await page.getByText('配置已应用。',{exact:false}).waitFor();
    await page.getByRole('button',{name:'配置变更记录',exact:true}).click();
    await page.getByRole('region',{name:'配置变更记录'}).getByText('应用配置',{exact:true}).first().waitFor();
    const history=await data(await page.request.get(url+'/history',{headers}));
    assert.ok(history.items.length>=3);
    for(const row of history.items)assert.deepEqual(Object.keys(row).sort(),['action','actorName','appliedRevision','createdAt','fields','id','revision'].sort());
    await noOverflow(page);await page.screenshot({path:path.join(output,'editor-'+width+'.png'),fullPage:true});
   });
   await scenario('mailbox-stop-'+width,async()=>{
    const box=await data(await page.request.post(base+'/api/v1/system/configuration-mailboxes',{headers,data:{}}),201);
    const url=base+'/api/v1/system/configurations/'+encodeURIComponent(box.id);
    let saved=await data(await page.request.put(url,{headers,data:{expectedRevision:box.revision,values:{RECRUITMENT_MAIL_NAME:'虚构验收邮箱'+width,RECRUITMENT_MAIL_PROVIDER:'alimail',RECRUITMENT_MAIL_ENABLED:false,RECRUITMENT_MAIL_ACCOUNT:'fixture'+width+'@example.invalid',RECRUITMENT_MAIL_PASSWORD:'FictionalClientOnly',RECRUITMENT_MAIL_FOLDER:'招聘简历',RECRUITMENT_MAIL_AUTHORIZED_FROM:'2037-01-01T00:00:00.000Z'}}}));
    await page.goto(base+'/system/configurations/'+encodeURIComponent(box.id));
    await page.getByTestId('mailbox-enable').click();
    await page.getByRole('dialog',{name:'停用招聘邮箱'}).getByRole('button',{name:'保存并停用',exact:true}).click();
    await page.getByText('邮箱已停用。',{exact:false}).waitFor();
    await page.getByRole('dialog',{name:'停用招聘邮箱'}).waitFor({state:'hidden'});
    saved=await data(await page.request.get(url,{headers}));
    assert.equal(saved.fields.find(f=>f.key==='RECRUITMENT_MAIL_ENABLED').value,false);
    assert.equal(saved.runtime.enabled,false);
    assert.equal(saved.testKind,'configuration');
    assert.ok(!JSON.stringify(saved).includes('FictionalClientOnly'));
    await noOverflow(page);await page.screenshot({path:path.join(output,'mailbox-'+width+'.png'),fullPage:true});
   });
   await scenario('ai-unsaved-leave-'+width,async()=>{
    await page.goto(base+'/system/ai-services?provider=deepseek&feature=resume');
    await page.getByLabel('模型标识',{exact:true}).fill('fictional-model-unsaved');
    await page.getByRole('link',{name:'维护简历解析开关',exact:true}).click();
    const dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'继续编辑',exact:true}).click();
    assert.equal(await page.getByLabel('模型标识',{exact:true}).inputValue(),'fictional-model-unsaved');
    await page.getByRole('link',{name:'维护简历解析开关',exact:true}).click();
    await dialog.getByRole('button',{name:/放弃.*离开/}).click();
    await page.waitForURL('**/system/configurations/ai-resume');
    await noOverflow(page);
   });
   await context.close();
  }
  const recoveryContext=await browser.newContext({viewport:{width:390,height:900}});
  await recoveryContext.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  const recovery=await recoveryContext.newPage();activePage=recovery;
  const adminHeaders=await login(recovery);
  const payrollUrl=base+'/api/v1/system/configurations/payroll-access';
  await scenario('real-conflict-retains-input',async()=>{
   const before=await data(await recovery.request.get(payrollUrl,{headers:adminHeaders}));
   await recovery.goto(base+'/system/configurations/payroll-access');
   const flag=recovery.getByRole('switch',{name:'启用薪酬功能',exact:true});
   await flag.locator('..').click();const localValue=await flag.getAttribute('aria-checked');
   const values=Object.fromEntries(before.fields.map(f=>[f.key,f.value]));
   values.PAYROLL_FORMAL_ENABLED=!values.PAYROLL_FORMAL_ENABLED;
   await data(await recovery.request.put(payrollUrl,{headers:adminHeaders,data:{expectedRevision:before.revision,values}}));
   const rejected=recovery.waitForResponse(r=>r.url()===payrollUrl&&r.request().method()==='PUT');
   await recovery.getByTestId('configuration-save').click();assert.equal((await rejected).status(),409);
   assert.equal(await flag.getAttribute('aria-checked'),localValue);
   await recovery.getByRole('button',{name:'读取最新版本并保留输入',exact:true}).click();
   await recovery.getByTestId('configuration-differences').waitFor();
   assert.equal(await flag.getAttribute('aria-checked'),localValue);
   await recovery.getByTestId('configuration-save').click();
   await visible(recovery,'已保存，尚未应用');
  });
  await scenario('committed-apply-lost-response-readback',async()=>{
   await recovery.getByTestId('configuration-test').click();
   const applyUrl=payrollUrl+'/apply';let applied=0;
   await recovery.route(applyUrl,async route=>{
    const response=await route.fetch();assert.equal(response.status(),201);applied++;
    await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'Injected transport failure after real commit'})});
   });
   await recovery.getByTestId('configuration-apply').click();
   await visible(recovery,'当前运行配置待重新读取');
   assert.equal(await recovery.getByTestId('configuration-apply').isDisabled(),true);
   assert.equal(applied,1);
   await recovery.getByRole('button',{name:'读取最新版本并保留输入',exact:true}).click();
   await recovery.getByTestId('configuration-differences').waitFor();
   await visible(recovery,'与生效版本一致');
   const actual=await data(await recovery.request.get(payrollUrl,{headers:adminHeaders}));
   assert.equal(actual.runtime.revision,actual.appliedRevision);
   assert.equal(actual.revision,actual.appliedRevision);
   assert.equal(applied,1);
   await recovery.unroute(applyUrl);
  });
  await scenario('real-ai-no-op-preserves-verified-active-state',async()=>{
   const url=base+'/api/v1/ai-progress/config';
   await data(await recovery.request.put(url+'/providers/deepseek',{headers:adminHeaders,data:{modelId:'fictional-settings-model',apiKey:'fictional-provider-only'}}));
   const container='hrm-settings-20261205-api';
   const inspect=JSON.parse(execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];
   assert.equal(inspect.Config.Labels['hrm.owner'],'system-settings-clarity-20261205');
   execFileSync('docker',['exec','-i','-w','/app',container,'node'],{input:`
    require('./prisma/preview-guard.cjs').assertPreviewEnvironment(process.env);
    const {PrismaClient}=require('@prisma/client');const db=new PrismaClient({log:[]});
    (async()=>{const marker=await db.systemConfig.findUnique({where:{key:'local_preview_fixture_v1'}});
     if(marker?.value?.purpose!=='system-settings-clarity')throw Error('Wrong fixture');
     const row=await db.aiProviderCredential.findUnique({where:{provider:'deepseek'}});
     await db.aiProviderCredential.update({where:{provider:'deepseek'},data:{testedVersion:row.configVersion,testedAt:new Date()}});
    })().finally(()=>db.$disconnect()).catch(()=>process.exitCode=1);`,stdio:['pipe','pipe','pipe']});
   await data(await recovery.request.post(url+'/providers/deepseek/activate',{headers:adminHeaders}),201);
   await data(await recovery.request.patch(url+'/bot',{headers:adminHeaders,data:{enabled:true}}));
   const before=await data(await recovery.request.get(url,{headers:adminHeaders}));
   const same=await data(await recovery.request.put(url+'/providers/deepseek',{headers:adminHeaders,data:{modelId:'fictional-settings-model'}}));
   assert.deepEqual(same,before);assert.equal(same.botEnabled,true);
   const changed=await data(await recovery.request.put(url+'/providers/deepseek',{headers:adminHeaders,data:{modelId:'fictional-replacement-model'}}));
   assert.equal(changed.activeProvider,null);assert.equal(changed.botEnabled,false);
   assert.equal(changed.providers.find(p=>p.provider==='deepseek').tested,false);
  });
  await recoveryContext.close();
  const context=await browser.newContext(), page=await context.newPage();
  activePage=page;
  const headers=await login(page,'HR001');
  await scenario('hr-and-anonymous-denied',async()=>{
   for(const id of ['payroll-access','dingtalk-app','ai-resume']){
    const url=base+'/api/v1/system/configurations/'+id;
    assert.equal((await page.request.get(url,{headers})).status(),403);
    assert.equal((await page.request.get(url+'/history',{headers})).status(),403);
    assert.equal((await page.request.get(url+'/history')).status(),401);
   }
   await page.goto(base+'/system/configurations/payroll-access');
   assert.equal(await page.getByTestId('system-configuration-editor').count(),0);
  });
  await context.close();
 } finally {await browser.close();fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({at:new Date().toISOString(),results,realNest:true,realPostgres:true,externalCalls:0},null,2));}
 console.log(JSON.stringify({passed:results.filter(r=>r.passed).length,failed:results.filter(r=>!r.passed).length,output}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
