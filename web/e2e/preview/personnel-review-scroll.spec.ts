import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { assertModulePreviewOwnership, modulePreviewDatabase } from './module-permissions-fixture';

function fixture() {
  const prefix = 'RSD_' + randomUUID().slice(0, 8);
  return modulePreviewDatabase(`const dept=await db.department.create({data:{name:'虚构${prefix}部门',company:'fuede'}});
    const subject=await db.contractSubject.create({data:{name:'虚构${prefix}公司'}});
    const password=require('crypto').randomBytes(18).toString('hex');
    const hash=await require('./dist/src/auth/personal-password').hashPersonalPassword(password);
    const actors={};for(const kind of ['editor','reviewer','employee']){const u=await db.user.create({data:{name:'虚构${prefix}_'+kind,
      employeeNo:'${prefix}_'+kind,sysRole:'employee',accountType:'employee',accountAccessState:'enabled',status:'active',
      deptId:dept.id,entryDate:new Date('2020-01-01'),passwordHash:hash,personalPasswordVerifiedAt:new Date(),
      hrCapabilities:kind==='editor'?['employee_lifecycle_manage','employee_archive_view','employee_archive_edit']:kind==='reviewer'?['employee_archive_review','employee_archive_view']:[]}});
      await db.employmentRecord.create({data:{userId:u.id,employeeNo:u.employeeNo,deptId:dept.id,company:'fuede',contractSubjectId:subject.id,companyText:subject.name,
      effectiveFrom:new Date('2020-01-01'),entryDate:new Date('2020-01-01'),employeeStatus:'active',changeType:'hire',sourceType:'preview_fixture'}});
      actors[kind]={id:u.id,name:u.name,employeeNo:u.employeeNo,token:new JwtService({secret:process.env.JWT_SECRET}).sign({sub:u.id,employeeNo:u.employeeNo,authVersion:u.authVersion,
      loginMode:'formal',authMethod:'password',authenticatedAt:Date.now()},{expiresIn:'30m'})};}
    const today=require('./dist/src/employee-archives/employment-timeline').shanghaiBusinessDate();
    const lastWorkingDate=new Date(today.getTime()-86400000).toISOString().slice(0,10);
    console.log(JSON.stringify({prefix:'${prefix}',deptId:dept.id,subjectId:subject.id,actors,password,lastWorkingDate}));`);
}
const headers = (f: any, kind = 'editor') => ({ authorization: 'Bearer ' + f.actors[kind].token });

function clean(f: any) {
  const result = modulePreviewDatabase(`const ids=${JSON.stringify(Object.values(f.actors).map((x: any) => x.id))};
    await db.employeeDataChangeRequest.updateMany({where:{createdById:ids[0]},data:{recordStatus:'archived',archivedAt:new Date()}});
    await db.user.updateMany({where:{id:{in:ids}},data:{archivedAt:new Date(),accountAccessState:'paused',authVersion:{increment:1}}});
    await db.department.updateMany({where:{id:${JSON.stringify(f.deptId)},name:'虚构${f.prefix}部门'},data:{isActive:false}});
    await db.contractSubject.updateMany({where:{id:${JSON.stringify(f.subjectId)},name:'虚构${f.prefix}公司'},data:{isActive:false}});
    console.log(JSON.stringify({active:await db.user.count({where:{id:{in:ids},archivedAt:null}})}));`);
  expect(result.active).toBe(0);
}

test.beforeEach(async ({ baseURL, request }) => {
  expect(baseURL).toBe('http://localhost:5174'); assertModulePreviewOwnership();
  expect((await (await request.get('/api/v1/health')).json()).data.status).toBe('ok');
});

test('long pending reviews scroll to pagination and recover after a failed page request', async ({ page, request }, info) => {
  const f = fixture();
  try {
    const actors = modulePreviewDatabase(`const actors={};for(let i=1;i<=14;i++){const u=await db.user.create({data:{name:'虚构${f.prefix}_subject'+i,
      employeeNo:'${f.prefix}_subject'+i,sysRole:'employee',accountType:'employee',accountAccessState:'enabled',status:'active',deptId:${JSON.stringify(f.deptId)},entryDate:new Date('2020-01-01')}});actors['subject'+i]={id:u.id,name:u.name,employeeNo:u.employeeNo};}console.log(JSON.stringify(actors));`);
    Object.assign(f.actors, actors);
    const appIds: string[] = [];
    for (let i=1;i<=14;i++) {
      const reply = await request.post(`/api/v1/employee-archives/${actors['subject'+i].id}/employments`, { headers: headers(f), data: {
        company:'fuede',contractSubjectId:f.subjectId,deptId:f.deptId,effectiveFrom:'2037-12-01',effectiveTo:'2037-12-31',
        employeeStatus:'active',employmentType:'full_time',changeType:'data_correction',reason:'虚构分页与滚动验收，不操作真实审批',
      }});expect(reply.status()).toBe(201);appIds.push((await reply.json()).data.id);
    }
    modulePreviewDatabase(`const ids=${JSON.stringify(appIds)};await db.employeeDataChangeRequest.updateMany({where:{id:{in:ids},createdById:${JSON.stringify(f.actors.editor.id)}},data:{validationWarnings:['虚构较长资料核对提醒：本行用于验证待审核列表的滚动与底部分页，仅作提醒，不操作真实员工。']}});console.log(JSON.stringify({annotated:ids.length}));`);
    await page.goto('/login');await page.evaluate(token=>{localStorage.setItem('token',token);localStorage.setItem('expiresAt',String(Date.now()+1800000));},f.actors.reviewer.token);
    await page.goto('/entry-exit?tab=reviews&category=employee');
    const workspace=page.locator('.pending-review-workspace');await expect(workspace).toBeVisible();
    const pager=workspace.locator('.el-pagination').first();await expect(pager).toBeAttached();
    if ((page.viewportSize()?.width ?? 0)>768) {
      await workspace.hover();await page.mouse.wheel(0,10000);
      await expect.poll(()=>workspace.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
    } else {await pager.scrollIntoViewIfNeeded();}
    await expect(pager).toBeInViewport({ratio:0.8});
    const pageTwo=pager.locator('.el-pager li.number').filter({hasText:/^2$/});
    let fail=true;await page.route('**/api/v1/employee-archives/reviews/list?**',route=>{
      const url=new URL(route.request().url());if(url.searchParams.get('page')==='2'&&fail){fail=false;return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({code:503,message:'虚构分页暂时失败'})});}return route.continue();
    });
    const failed=page.waitForResponse(r=>r.url().includes('/employee-archives/reviews/list?')&&r.status()===503);await pageTwo.click();await failed;
    await expect(page.getByText('虚构分页暂时失败',{exact:false})).toBeVisible();
    const refreshed=page.waitForResponse(r=>r.url().includes('/employee-archives/reviews/list?')&&new URL(r.url()).searchParams.get('page')==='1'&&r.status()===200);
    await page.getByRole('button',{name:'刷新',exact:true}).click();await refreshed;
    await pager.scrollIntoViewIfNeeded();const pageTwoLoaded=page.waitForResponse(r=>r.url().includes('/employee-archives/reviews/list?')&&new URL(r.url()).searchParams.get('page')==='2'&&r.status()===200);
    await pageTwo.click();const response=await pageTwoLoaded;const data=(await response.json()).data;expect(data.page).toBe(2);expect(data.items.length).toBeGreaterThan(0);
    const own=data.items.find((row:any)=>row.employeeName.includes(f.prefix));expect(own).toBeTruthy();
    const visibleRows=workspace.locator((page.viewportSize()?.width??0)>768?'.desktop-result-table':'.mobile-result-list');await expect(visibleRows).toContainText(own.employeeName);
    await pager.scrollIntoViewIfNeeded();await expect(pager).toBeInViewport({ratio:0.8});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.screenshot({path:info.outputPath('pagination-recovered.png')});
  } finally {clean(f);}
});
