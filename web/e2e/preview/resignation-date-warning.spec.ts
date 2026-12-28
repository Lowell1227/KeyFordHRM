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

test('legacy date reminder clears after successful repair while unrelated warnings and audit evidence remain', async ({ page, request }, info) => {
  const f = fixture();
  const markerId = 'resignation-dates-legacy-check-20261225';
  try {
    const created = await request.post(`/api/v1/employee-archives/${f.actors.employee.id}/employments`, { headers: headers(f), data: {
      company: 'fuede', contractSubjectId: f.subjectId, deptId: f.deptId, effectiveFrom: '2037-12-30', employeeStatus: 'resigned', employmentType: 'full_time',
      changeType: 'resignation', leaveDate: '2037-12-30', lastWorkingDate: '2037-12-15', reason: '虚构旧单提醒验收',
    } });
    expect(created.status()).toBe(201); const app = (await created.json()).data;
    modulePreviewDatabase(`const r=await db.employeeDataChangeRequest.findFirstOrThrow({where:{id:${JSON.stringify(app.id)},createdById:${JSON.stringify(f.actors.editor.id)}}});
      const p=r.proposedValue;delete p.employee.lastWorkingDate;
      await db.employeeDataChangeRequest.update({where:{id:r.id},data:{proposedValue:p,validationWarnings:['虚构其他提示，仅作提醒',
        {id:${JSON.stringify(markerId)},field:'employee.leaveDate',kind:'review',message:'离职双日期待核实，仅作提醒'}]}});console.log(JSON.stringify({fictionalLegacy:true}));`);
    const read = async () => {
      const r = await request.get(`/api/v1/employee-archives/reviews/list?status=pending&page=1&pageSize=100&keyword=${f.prefix}`, { headers: headers(f, 'reviewer') });
      expect(r.status()).toBe(200); return (await r.json()).data.items.find((v: any) => v.id === app.id);
    };
    expect((await read()).validationWarnings.some((w: any) => w.id === markerId)).toBe(true);
    if (info.project.name === 'desktop') {
      await page.goto('/login');
      await page.evaluate(token => { localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + 1800000)); }, f.actors.reviewer.token);
      await page.goto('/entry-exit?tab=reviews&category=employee');
      await expect(page.locator('.review-warning').filter({hasText:'离职双日期待核实'})).toBeVisible();
    }
    const invalid = await request.patch(`/api/v1/employee-archives/applications/${app.id}/resignation-dates`, {headers: headers(f), data: {
      requestVersion: app.requestVersion, lastWorkingDate: '2037-12-31', leaveDate: '2037-12-30',
    }});expect(invalid.status()).toBe(400);
    expect((await read()).validationWarnings.some((w: any) => w.id === markerId)).toBe(true);
    await page.goto('/login');
    await page.evaluate(token => { localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + 1800000)); }, f.actors.editor.token);
    await page.goto('/users');const search=page.getByPlaceholder('搜索姓名、当前工号或历史工号');await search.fill(f.actors.employee.employeeNo);await search.press('Enter');
    await page.locator('tr,.mobile-result-card').filter({hasText:f.actors.employee.name}).getByRole('button',{name:'办理离职',exact:true}).filter({visible:true}).click();
    const d=page.getByRole('dialog',{name:'办理离职',exact:true});
    const actual=d.locator('.el-form-item').filter({has:page.locator('label').filter({hasText:/^最后工作日$/})}).locator('input');
    await expect(actual).toHaveValue('');await expect(d).toContainText('原申请未记录最后工作日');
    await actual.fill('2037-12-15');await actual.press('Enter');
    const saved=page.waitForResponse(r=>r.url().endsWith(`/applications/${app.id}/resignation-dates`)&&r.request().method()==='PATCH');
    await d.getByRole('button',{name:'提交审核',exact:true}).click();const response=await saved;expect(response.status()).toBe(200);
    const repaired=(await response.json()).data;expect(repaired.profileReviewStatus).toBe('pending');expect(repaired.validationWarnings).toEqual(['虚构其他提示，仅作提醒']);
    const reread=await read();expect(reread.validationWarnings).toEqual(['虚构其他提示，仅作提醒']);
    const issueReply=await request.get(`/api/v1/employee-archives/issues/request/${app.id}`,{headers:headers(f)});expect(issueReply.status()).toBe(200);expect((await issueReply.json()).data.items).toEqual([]);
    const evidence=modulePreviewDatabase(`const r=await db.employeeDataChangeRequest.findUniqueOrThrow({where:{id:${JSON.stringify(app.id)}}});
      console.log(JSON.stringify({rawMarker:r.validationWarnings.some(w=>w.id===${JSON.stringify(markerId)}),review:r.profileReviewStatus,
        audit:await db.auditLog.count({where:{entityId:r.id,action:'revise_employee_resignation_dates'}})}));`);
    expect(evidence).toEqual({rawMarker:true,review:'pending',audit:1});
    if(info.project.name==='desktop'){
      await page.goto('/login');await page.evaluate(token=>localStorage.setItem('token',token),f.actors.reviewer.token);
      await page.goto('/entry-exit?tab=reviews&category=employee');
      await expect(page.locator('.review-warning').filter({hasText:'虚构其他提示'})).toBeVisible();
      await expect(page.locator('.review-warning').filter({hasText:'离职双日期待核实'})).toHaveCount(0);
    }
  } finally {clean(f);}
});
