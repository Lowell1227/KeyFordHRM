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

test('two resignation dates save independently; actual departure blocks sessions while agreed date retains payroll days', async ({ page, request }) => {
  const f = fixture();
  try {
    const me = await request.get('/api/v1/auth/me', { headers: headers(f, 'employee') }); expect(me.status()).toBe(200);
    await page.goto('/login');
    await page.evaluate(token => { localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + 1800000)); localStorage.setItem('passwordChangeRequired', 'false'); }, f.actors.editor.token);
    await page.goto('/users');
    const search = page.getByPlaceholder('搜索姓名、当前工号或历史工号');
    await search.fill(f.actors.employee.employeeNo); await search.press('Enter');
    await page.locator('tr,.mobile-result-card').filter({ hasText: f.actors.employee.name }).getByRole('button', { name: '办理离职', exact: true }).filter({ visible: true }).click();
    const d = page.getByRole('dialog', { name: '办理离职', exact: true });
    const actual = d.locator('.el-form-item').filter({ has: page.locator('label').filter({ hasText: /^最后工作日$/ }) }).locator('input');
    const agreed = d.locator('.el-form-item').filter({ has: page.locator('label').filter({ hasText: /^离职日期$/ }) }).locator('input');
    await d.getByRole('button', { name: '提交审核', exact: true }).click();
    await expect(d.getByText('请选择最后工作日', { exact: true })).toBeVisible();
    await expect(d.getByText('请选择离职日期', { exact: true })).toBeVisible();
    await actual.fill(f.lastWorkingDate); await actual.press('Enter');
    await agreed.fill('2037-12-30'); await agreed.press('Enter');
    await d.locator('textarea').fill('虚构两日期离职验收');
    let failOnce = true;
    await page.route(`**/api/v1/employee-archives/${f.actors.employee.id}/employments`, route => {
      if (failOnce) { failOnce = false; return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ code: 400, message: '虚构暂时错误', data: null }) }); }
      return route.continue();
    });
    await d.getByRole('button', { name: '提交审核', exact: true }).click();
    await expect(d.getByRole('alert')).toContainText('填写内容已保留');
    await expect(actual).toHaveValue(f.lastWorkingDate); await expect(agreed).toHaveValue('2037-12-30');
    const posted = page.waitForResponse(r => r.url().endsWith(`/employee-archives/${f.actors.employee.id}/employments`) && r.status() === 201);
    await d.getByRole('button', { name: '提交审核', exact: true }).click();
    const app = (await (await posted).json()).data;
    expect(app.proposedValue.employee.lastWorkingDate.slice(0, 10)).toBe(f.lastWorkingDate);
    expect(app.proposedValue.employee.leaveDate.slice(0, 10)).toBe('2037-12-30');
    await page.goto(`/entry-exit?requestId=${app.id}`);
    const detail = page.getByRole('dialog').last();
    await expect(detail).toContainText('最后工作日'); await expect(detail).toContainText('离职日期');
    expect(await detail.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    const before = await request.get('/api/v1/auth/me', { headers: headers(f, 'employee') }); expect(before.status()).toBe(200);
    const approved = await request.post('/api/v1/employee-archives/reviews/approve', { headers: headers(f, 'reviewer'), data: { requestIds: [app.id], scopes: ['profile'], requestVersions: { [app.id]: app.requestVersion } } });
    expect(approved.status()).toBe(201); expect((await approved.json()).data.failed).toEqual([]);
    const oldSession = await request.get('/api/v1/auth/me', { headers: headers(f, 'employee') }); expect(oldSession.status()).toBe(401);
    const passwordLogin = await request.post('/api/v1/auth/login', { data: { employeeNo: f.actors.employee.employeeNo, password: f.password } }); expect(passwordLogin.status()).toBe(401);
    const proof = modulePreviewDatabase(`const u=await db.user.findUniqueOrThrow({where:{id:${JSON.stringify(f.actors.employee.id)}}});
      const rows=await db.employmentRecord.findMany({where:{userId:u.id},orderBy:{effectiveFrom:'asc'}});
      const planned=rows.find(r=>r.sourceRequestId===${JSON.stringify(app.id)});
      const days=require('./dist/src/payroll/payroll-employment-scope').payrollScopeEmploymentDays(rows,'2037-12');
      console.log(JSON.stringify({status:u.status,lastWorkingDate:planned.lastWorkingDate,leaveDate:planned.leaveDate,
        days:days.length,last:days.at(-1)?.workDate||days.at(-1)?.day}));`);
    expect(proof.status).toBe('active'); expect(proof.lastWorkingDate.slice(0, 10)).toBe(f.lastWorkingDate); expect(proof.leaveDate.slice(0, 10)).toBe('2037-12-30'); expect(proof.days).toBe(30);
  } finally {
    clean(f);
  }
});

test('legacy pending resignation with no reason repairs its dates on the original request', async ({ page, request }) => {
  const f = fixture();
  try {
    const created = await request.post(`/api/v1/employee-archives/${f.actors.employee.id}/employments`, { headers: headers(f), data: {
      company: 'fuede', contractSubjectId: f.subjectId, deptId: f.deptId, effectiveFrom: '2037-12-30', employeeStatus: 'resigned', employmentType: 'full_time',
      changeType: 'resignation', leaveDate: '2037-12-30', lastWorkingDate: '2037-12-15', reason: '虚构旧单演示',
    } });
    expect(created.status()).toBe(201); const app = (await created.json()).data;
    modulePreviewDatabase(`const r=await db.employeeDataChangeRequest.findFirstOrThrow({where:{id:${JSON.stringify(app.id)},createdById:${JSON.stringify(f.actors.editor.id)}}});
      const p=r.proposedValue;delete p.employee.lastWorkingDate;p.employee.reason='';
      await db.employeeDataChangeRequest.update({where:{id:r.id},data:{proposedValue:p}});console.log(JSON.stringify({fictionalLegacy:true}));`);
    await page.goto('/login');
    await page.evaluate(token => { localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + 1800000)); localStorage.setItem('passwordChangeRequired', 'false'); }, f.actors.editor.token);
    await page.goto('/users'); const search = page.getByPlaceholder('搜索姓名、当前工号或历史工号');
    await search.fill(f.actors.employee.employeeNo); await search.press('Enter');
    await page.locator('tr,.mobile-result-card').filter({ hasText: f.actors.employee.name }).getByRole('button', { name: '办理离职', exact: true }).filter({ visible: true }).click();
    const d = page.getByRole('dialog', { name: '办理离职', exact: true });
    const actual = d.locator('.el-form-item').filter({ has: page.locator('label').filter({ hasText: /^最后工作日$/ }) }).locator('input');
    await expect(actual).toHaveValue(''); await expect(d.locator('textarea')).toHaveValue('');
    await actual.fill('2037-12-15'); await actual.press('Enter');
    const patched = page.waitForResponse(r => r.url().endsWith(`/applications/${app.id}/resignation-dates`) && r.request().method() === 'PATCH');
    await d.getByRole('button', { name: '提交审核', exact: true }).click();
    const response = await patched; expect(response.status()).toBe(200);
    const repaired = (await response.json()).data; expect(repaired.id).toBe(app.id); expect(repaired.requestVersion).toBe(app.requestVersion + 1);
    expect(repaired.proposedValue.employee.lastWorkingDate.slice(0, 10)).toBe('2037-12-15'); expect(repaired.proposedValue.employee.leaveDate.slice(0, 10)).toBe('2037-12-30');
  } finally { clean(f); }
});
