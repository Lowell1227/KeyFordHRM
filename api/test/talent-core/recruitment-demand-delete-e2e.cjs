'use strict';

// Owned, disposable PostgreSQL and loopback servers only. Never load the API .env.
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { randomUUID, randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const apiRoot = path.resolve(__dirname, '../..'), root = path.dirname(apiRoot);
const webRequire = createRequire(path.join(root, 'web/package.json'));
const artifacts = path.join(root, 'test-results/recruitment-demand-delete-backend');
const { PostgreSqlContainer } = require('@testcontainers/postgresql');
let container, db, app, vite, browser, scratch;
let phase = 'prepare';

async function run() {
  await fs.mkdir(artifacts, { recursive: true });
  await fs.access(path.join(apiRoot,'dist/src/app.module.js'));
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'hrm-demand-delete-owned-'));
  process.chdir(scratch);
  const keep = new Set(['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA','PROGRAMDATA','DOCKER_HOST','DOCKER_CONTEXT','TESTCONTAINERS_HOST_OVERRIDE']);
  for (const key of Object.keys(process.env)) if (!keep.has(key)) delete process.env[key];
  Object.assign(process.env, { NODE_ENV: 'test', API_PREFIX: '/api/v1', JWT_SECRET: randomBytes(48).toString('hex'),
    EMPLOYEE_ARCHIVE_ENCRYPTION_KEY: randomBytes(32).toString('hex'), ENABLE_TEST_QUICK_LOGIN: 'false',
    NOTIFICATIONS_ENABLED: 'false', DINGTALK_BOT_ENABLED: 'false', DINGTALK_CALENDAR_ENABLED: 'false',
    DINGTALK_NOTIFICATION_ENABLED:'false',DINGTALK_INTERVIEW_CALENDAR_ENABLED:'false',RECRUITMENT_MAIL_ENABLED:'false',DINGTALK_ATTENDANCE_SYNC_ENABLED:'false',
    RECRUITMENT_MAILBOX_ENABLED: 'false', PAYROLL_FORMAL_ENABLED: 'false', PAYROLL_ENABLED: 'false',
    VITE_DEV_PROXY_TARGET: 'http://127.0.0.1:3007' });
  phase = 'owned database';
  container = await new PostgreSqlContainer('postgres:15-alpine').withDatabase('hrm_demand_delete_owned_test').start();
  const databaseUrl = container.getConnectionUri(), address = new URL(databaseUrl);
  assert(['localhost','127.0.0.1','[::1]'].includes(address.hostname));
  assert.equal(address.pathname, '/hrm_demand_delete_owned_test');
  process.env.DATABASE_URL = databaseUrl;
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'),'migrate','deploy','--schema',path.join(apiRoot,'prisma/schema.prisma')],
    { cwd: scratch, env: process.env, stdio: 'pipe', timeout: 120000 });
  require('reflect-metadata');
  require('tsconfig-paths').register({ baseUrl: apiRoot, paths: { '@/*': ['dist/src/*'] } });
  const load = name => require(path.join(apiRoot, 'dist/src', name));
  const { PrismaService } = load('prisma/prisma.service');
  db = new PrismaService({ datasources: { db: { url: databaseUrl } } });
  await db.$connect();
  phase = 'full NestJS application';
  const { Test } = require('@nestjs/testing'), { ValidationPipe } = require('@nestjs/common');
  const module = await Test.createTestingModule({ imports: [load('app.module').AppModule] })
    .overrideProvider(PrismaService).useValue(db)
    .overrideProvider(load('storage/storage.service').StorageService).useValue({})
    .compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
  app.useGlobalInterceptors(new (load('common/interceptors/response.interceptor').ResponseInterceptor)());
  app.useGlobalFilters(new (load('common/filters/http-exception.filter').HttpExceptionFilter)());
  await app.listen(3007, '127.0.0.1');
  const { JwtService } = require('@nestjs/jwt'), jwt = new JwtService({ secret: process.env.JWT_SECRET });
  const department = await db.department.create({ data: { name: '虚构删除验收部门' } });
  const position = await db.position.create({ data: { code: 'DELETE-OWNED', name: '虚构删除验收岗' } });
  const actors = {};
  for (const [role, caps] of [['editor',['recruitment_edit','recruitment_view']], ['reviewer',['recruitment_demand_review']],
    ['viewer',['recruitment_view']], ['confirmer',['talent_hiring_confirm']]]) {
    const user = await db.user.create({ data: { name: `虚构${role}`, employeeNo: `DELETE_${role}`, status:'active',sysRole:'employee',
      deptId:department.id,hrCapabilities:caps,mustChangePassword:false } });
    await db.employmentRecord.create({ data: { userId:user.id,employeeNo:user.employeeNo,deptId:department.id,company:'fuede',
      effectiveFrom:new Date('2026-01-01'),entryDate:new Date('2026-01-01'),employeeStatus:'active',changeType:'onboarding',sourceType:'preview_fixture',reason:'Owned demand deletion E2E' } });
    actors[role] = { ...user, token: jwt.sign({ sub:user.id,employeeNo:user.employeeNo },{expiresIn:'1h'}) };
  }
  const call = async (actor, method, endpoint, body, status = 200) => {
    const response = await fetch(`http://127.0.0.1:3007/api/v1${endpoint}`, { method, headers: { authorization:`Bearer ${actor.token}`,
      ...(body ? {'content-type':'application/json'} : {}) }, ...(body ? {body:JSON.stringify(body)} : {}) });
    const result = await response.json();
    assert.equal(response.status,status,`${method} ${endpoint}: ${result.message || 'unexpected status'}`);
    return result.data;
  };
  const post = (actor,endpoint,body,status=201) => call(actor,'POST',endpoint,body,status);
  const get = (actor,endpoint,status=200) => call(actor,'GET',endpoint,undefined,status);
  phase = 'loopback Vue application';
  const viteModule = await import(pathToFileURL(path.join(path.dirname(webRequire.resolve('vite')),'dist/node/index.js')).href);
  vite = await viteModule.createServer({ root:path.join(root,'web'), configFile:path.join(root,'web/vite.config.ts'),
    server:{host:'127.0.0.1',port:5189,strictPort:true,watch:{usePolling:false}},logLevel:'error' });
  await vite.listen();
  const { chromium, expect } = webRequire('@playwright/test');
  browser = await chromium.launch({headless:true});
  const proofs = [];
  for (const width of [1440,390]) {
    phase = `real role workflow ${width}`;
    const draft = await post(actors.editor,'/recruitment-demands/local',{requestId:randomUUID(),deptId:department.id,positionId:position.id,headcount:2,reason:`虚构${width}删除验证`});
    const pending = await post(actors.editor,`/recruitment-demands/${draft.id}/local-actions`,{expectedRevision:draft.revision,action:'submit'});
    const demand = await post(actors.reviewer,`/recruitment-demands/${draft.id}/local-actions`,{expectedRevision:pending.revision,action:'approve'});
    const candidate = await post(actors.editor,'/talents',{name:`虚构删除关联${width}`,phone:`1990000${String(width).padStart(4,'0')}`,sourceChannel:'referral'});
    const application = await post(actors.editor,`/talent-recruitment/candidates/${candidate.id}/applications`,{deptId:department.id,positionName:position.name,intentDemandId:demand.id,ownerId:actors.editor.id});
    const submitted = await post(actors.editor,`/talent-recruitment/applications/${application.id}/actions`,{expectedRevision:application.revision,action:'submit_hiring',note:'虚构录用意见',recruitmentDemandId:demand.id,expectedDemandRevision:demand.revision});
    const snapshot = JSON.stringify(submitted.recruitmentDemandSnapshot);
    await post(actors.reviewer,`/recruitment-demands/${demand.id}/delete`,{expectedRevision:demand.revision,reason:'禁止审核者越权'},403);
    await post(actors.viewer,`/recruitment-demands/${demand.id}/delete`,{expectedRevision:demand.revision,reason:'禁止查看者越权'},403);
    const context = await browser.newContext({viewport:{width,height:900}});
    await context.addInitScript(token => {localStorage.setItem('token',token);localStorage.setItem('expiresAt',String(Date.now()+3600000));},actors.editor.token);
    const page = await context.newPage();
    const pageErrors=[];
    page.on('pageerror',error=>pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:5189/recruitment/demands?demandId=${demand.id}`);
    const detail = page.getByRole('dialog',{name:'招聘需求详情',exact:true});
    try { await expect(detail.getByRole('button',{name:'删除',exact:true})).toBeVisible({timeout:30000}); }
    catch(error) {await page.screenshot({path:path.join(artifacts,`initial-failure-${width}.png`),fullPage:true});await fs.writeFile(path.join(artifacts,'page-failure.json'),JSON.stringify({url:page.url(),pageErrors,text:await page.locator('body').innerText()},null,2));throw error;}
    await detail.getByRole('button',{name:'删除',exact:true}).click();
    const dialog = page.getByRole('dialog',{name:'删除招聘需求',exact:true});
    await dialog.getByRole('textbox',{name:'删除原因',exact:true}).fill('虚构测试结束，保留应聘历史');
    await call(actors.editor,'PATCH',`/recruitment-demands/${demand.id}/lifecycle`,{expectedRevision:demand.revision,trackingState:'paused',reason:'虚构并行版本变化'});
    await dialog.getByRole('button',{name:'删除需求',exact:true}).click();
    await expect(dialog).toContainText('招聘需求已更新');
    await expect(dialog.getByRole('textbox',{name:'删除原因',exact:true})).toHaveValue('虚构测试结束，保留应聘历史');
    await dialog.getByRole('button',{name:'重新核对',exact:true}).click();
    await dialog.getByRole('button',{name:'删除需求',exact:true}).click();
    await expect(dialog).not.toBeVisible();
    await expect(detail.getByTestId('demand-deleted-notice')).toContainText('虚构测试结束');
    await expect(detail.getByRole('button',{name:'删除',exact:true})).toHaveCount(0);
    assert(!(await get(actors.editor,'/recruitment-demands')).items.some(row=>row.id===demand.id));
    assert((await get(actors.viewer,'/recruitment-demands?recordScope=deleted')).items.some(row=>row.id===demand.id));
    const deleted = await get(actors.editor,`/recruitment-demands/${demand.id}`);
    await post(actors.editor,`/recruitment-demands/${demand.id}/delete`,{expectedRevision:deleted.revision,reason:'虚构网络重试'});
    assert.equal(await db.recruitmentDemandEvent.count({where:{demandId:demand.id,action:'logical_delete'}}),1);
    const offered = await post(actors.confirmer,`/talent-recruitment/applications/${application.id}/actions`,{expectedRevision:submitted.revision,action:'approve_hiring'});
    const accepted = await post(actors.editor,`/talent-recruitment/applications/${application.id}/actions`,{expectedRevision:offered.revision,action:'accept_offer'});
    assert.equal(accepted.stage,'accepted');assert.equal(JSON.stringify(accepted.recruitmentDemandSnapshot),snapshot);
    assert.equal(await db.talentApplicationEvent.count({where:{applicationId:application.id,action:'accept_offer'}}),1);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.screenshot({path:path.join(artifacts,`deleted-history-${width}.png`),fullPage:true});
    await context.close();
    proofs.push({width,realJwtAndCurrentDatabaseRoles:true,conflictPreserved:true,deleteEventCount:1,historyRetained:true,downstreamAccepted:true,snapshotUnchanged:true});
  }
  await fs.writeFile(path.join(artifacts,'result.json'),JSON.stringify({fictional:true,fullNestAndPostgres:true,externalEffects:false,storageNotExercised:true,proofs},null,2));
  process.stdout.write('Owned PostgreSQL + full NestJS/JWT + Vue: PC/mobile passed, no production or external effects.\n');
}

run().catch(async error => {
  await fs.writeFile(path.join(artifacts,'failure.json'),JSON.stringify({phase,name:error.name,message:error.message},null,2)).catch(()=>undefined);
  process.stderr.write(`Isolated demand deletion failed at ${phase}; see local fictional evidence.\n`);
  process.exitCode = 1;
}).finally(async()=>{
  await browser?.close();await vite?.close();await app?.close();await db?.$disconnect();await container?.stop();
  // Keep the empty owned scratch directory; never recursively delete a computed host path.
});
