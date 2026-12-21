import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { assertModulePreviewOwnership, modulePreviewDatabase } from './module-permissions-fixture';

type Fixture = { prefix: string; departmentId: string; positionId: string; subjectId: string; subjectName: string;
  actors: Record<string, { id: string; name: string; token: string }> };
const auth = (f: Fixture, kind = 'editor') => ({ authorization: 'Bearer ' + f.actors[kind]!.token });
function fixture(): Fixture {
  const prefix = 'PRD_' + randomUUID().slice(0, 8);
  return modulePreviewDatabase(`const f=await db.$transaction(async tx=>{
    const department=await tx.department.create({data:{name:'虚构${prefix}部门',company:'fuede'}});
    const position=await tx.position.create({data:{code:'${prefix}',name:'虚构${prefix}岗位'}});
    const subject=await tx.contractSubject.create({data:{name:'虚构${prefix}公司'}});
    const actors={};for(const kind of ['editor','reviewer']){const u=await tx.user.create({data:{name:'虚构${prefix}_'+kind,
      employeeNo:'${prefix}_'+kind,sysRole:'employee',accountType:'employee',accountAccessState:'enabled',status:'active',
      deptId:department.id,entryDate:new Date('2020-01-01'),hrCapabilities:kind==='editor'
      ?['employee_lifecycle_manage','employee_archive_view','employee_archive_edit']:['employee_archive_review','employee_archive_view']}});
      await tx.employmentRecord.create({data:{userId:u.id,employeeNo:u.employeeNo,deptId:department.id,company:'fuede',
        contractSubjectId:subject.id,companyText:subject.name,effectiveFrom:new Date('2020-01-01'),entryDate:new Date('2020-01-01'),
        employeeStatus:'active',changeType:'onboarding',sourceType:'preview_fixture'}});
      actors[kind]={id:u.id,name:u.name,token:new JwtService({secret:process.env.JWT_SECRET}).sign({sub:u.id,employeeNo:u.employeeNo,
        authVersion:u.authVersion,loginMode:'formal',authMethod:'password',authenticatedAt:Date.now()},{expiresIn:'30m'})};}
    return{prefix:'${prefix}',departmentId:department.id,positionId:position.id,subjectId:subject.id,subjectName:subject.name,actors};
  });console.log(JSON.stringify(f));`);
}
async function close(request: APIRequestContext, f: Fixture) {
  const rows = modulePreviewDatabase(`console.log(JSON.stringify(await db.employeeDataChangeRequest.findMany({where:{createdById:${JSON.stringify(f.actors.editor!.id)}} ,select:{id:true,recordStatus:true}})));`) as Array<{ id: string; recordStatus: string }>;
  for (const r of rows) {
    try {
      if (r.recordStatus === 'draft') await request.post('/api/v1/employee-archives/drafts/archive', { headers: auth(f), data: { ids: [r.id] }, timeout: 5000 });
      else await request.post(`/api/v1/employee-archives/applications/${r.id}/cancel`, { headers: auth(f), data: { reason: '虚构预计转正日验收结束' }, timeout: 5000 });
    } catch { /* A timed-out page may already be disposed; the guarded fixture cleanup below still runs. */ }
  }
  const result = modulePreviewDatabase(`const actors=${JSON.stringify(Object.values(f.actors).map(a => a.id))};
    const users=await db.user.findMany({where:{OR:[{id:{in:actors}},{name:{startsWith:${JSON.stringify(f.prefix + '_')}}}]},select:{id:true}});
    const ids=users.map(u=>u.id);await db.user.updateMany({where:{id:{in:ids}},data:{archivedAt:new Date(),accountAccessState:'paused',authVersion:{increment:1}}});
    await db.employeeDataChangeRequest.updateMany({where:{createdById:${JSON.stringify(f.actors.editor!.id)}},data:{archivedAt:new Date(),recordStatus:'archived'}});
    await db.department.updateMany({where:{id:${JSON.stringify(f.departmentId)},name:{startsWith:'虚构${f.prefix}'}},data:{isActive:false}});
    await db.position.updateMany({where:{id:${JSON.stringify(f.positionId)},code:${JSON.stringify(f.prefix)}},data:{isActive:false}});
    await db.contractSubject.updateMany({where:{id:${JSON.stringify(f.subjectId)},name:${JSON.stringify(f.subjectName)}},data:{isActive:false}});
    console.log(JSON.stringify({active:await db.user.count({where:{id:{in:ids},archivedAt:null}})}));`);
  expect(result.active).toBe(0);
}
function body(f: Fixture) { return { name: f.prefix + '_newhire', company: 'fuede', deptId: f.departmentId, positionId: f.positionId,
  entryDate: '2037-12-17', effectiveFrom: '2037-12-17', employmentType: 'full_time', employeeStatus: 'probation',
  rosterManagerId: f.actors.editor!.id, performanceManagerId: null, plannedRegularDateMode: 'auto',
  employee: { contractSubjectId: f.subjectId, companyText: f.subjectName, probationMonths: 3, plannedRegularDate: '2038-03-17' },
  profile: {}, contracts: [], performance: { managerId: null } }; }
async function login(page: Page, f: Fixture) {
  await page.goto('/login');
  await page.evaluate(token => { localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + 1800000));
    localStorage.setItem('passwordChangeRequired', 'false'); }, f.actors.editor!.token);
}
async function detail(page: Page, id: string) { await page.goto(`/entry-exit?requestId=${id}`); }
async function openDraft(page: Page, f: Fixture) {
  await page.goto('/entry-exit?tab=draft');
  await page.locator('tr, .mobile-result-card').filter({ hasText: f.prefix + '_newhire' })
    .getByRole('button', { name: '继续编辑', exact: true }).filter({ visible: true }).click();
}
function stored(f: Fixture, id: string) {
  return modulePreviewDatabase(`const r=await db.employeeDataChangeRequest.findFirstOrThrow({where:{id:${JSON.stringify(id)},createdById:${JSON.stringify(f.actors.editor!.id)}}});console.log(JSON.stringify({proposedValue:r.proposedValue}));`);
}
async function application(request: APIRequestContext, f: Fixture, id: string) {
  const r = await request.get(`/api/v1/employee-archives/applications/${id}`, { headers: auth(f) });
  expect(r.status()).toBe(200); return (await r.json()).data;
}
async function approve(request: APIRequestContext, f: Fixture, id: string) {
  const app = await application(request, f, id);
  const r = await request.post('/api/v1/employee-archives/reviews/approve', { headers: auth(f, 'reviewer'),
    data: { requestIds: [id], scopes: ['profile'], requestVersions: { [id]: app.requestVersion } } });
  expect(r.status()).toBe(201); expect((await r.json()).data.failed).toEqual([]);
}
test.beforeEach(async ({ baseURL, request }) => { expect(baseURL).toBe('http://localhost:5174'); assertModulePreviewOwnership();
  await expect.poll(async () => { try { return (await (await request.get('/api/v1/health')).json()).data?.status; } catch { return ''; } }).toBe('ok');
});

test('new-hire date changes, manual override, save/reopen and error recovery retain the selected calculation', async ({ page, request }) => {
  const f = fixture();
  try {
    const created = await request.post('/api/v1/employee-archives/drafts', { headers: auth(f), data: {
      ...body(f), draftStep: 1, draftLayoutVersion: 2, completedSteps: [0], saveMode: 'manual',
    } });
    expect(created.status()).toBe(201); const id = (await created.json()).data.id;
    await login(page, f); await openDraft(page, f);
    const drawer = page.getByRole('dialog', { name: '办理入职', exact: true }); await expect(drawer).toBeVisible();
    const entry = drawer.locator('[data-archive-field="employee.entryDate"] input').first();
    const regular = drawer.locator('[data-archive-field="employee.plannedRegularDate"] input').first();
    await entry.fill('2037-12-21'); await entry.press('Enter'); await expect(regular).toHaveValue('2038-03-21');
    await regular.fill('2038-04-11'); await regular.press('Enter');
    await expect.poll(() => stored(f, id).proposedValue.draftMeta.plannedRegularDateMode).toBe('manual');
    await entry.fill('2037-12-22'); await entry.press('Enter'); await expect(regular).toHaveValue('2038-04-11');
    await expect.poll(() => stored(f, id).proposedValue.employee.entryDate?.slice(0, 10)).toBe('2037-12-22');
    await openDraft(page, f);
    await expect(regular).toHaveValue('2038-04-11');
    let failOnce = true;
    await page.route('**/api/v1/employee-archives/drafts', route => {
      if (failOnce && route.request().method() === 'POST') { failOnce = false; return route.abort('connectionrefused'); }
      return route.continue();
    });
    await drawer.getByRole('button', { name: '恢复自动计算', exact: true }).click();
    await expect(regular).toHaveValue('2038-03-22');
    await drawer.getByRole('button', { name: '重试暂存', exact: true }).click();
    await expect.poll(() => stored(f, id).proposedValue.draftMeta.plannedRegularDateMode).toBe('auto');
    await openDraft(page, f);
    await expect(regular).toHaveValue('2038-03-22'); await expect(drawer.getByRole('button', { name: '恢复自动计算', exact: true })).toHaveCount(0);
    expect(await drawer.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  } finally { await close(request, f); }
});

test('approved first hire rescheduling updates the reapproved employment record and leaves actual regular date untouched', async ({ page, request }) => {
  const f = fixture();
  try {
    const created = await request.post('/api/v1/employee-archives', { headers: auth(f), data: body(f) });
    expect(created.status()).toBe(201); const id = (await created.json()).data.id;
    await approve(request, f, id); await login(page, f); await detail(page, id);
    const panel = page.locator('.arrival-confirmation'); await panel.getByRole('button', { name: '修改到岗日期', exact: true }).click();
    const date = panel.locator('.el-date-editor input'); await date.fill('2037-12-21'); await date.press('Enter');
    await expect(panel.getByRole('textbox', { name: '预计转正日期', exact: true })).toHaveValue('2038-03-21');
    const response = page.waitForResponse(r => r.url().includes(`/applications/${id}/arrival-date`) && r.request().method() === 'PATCH');
    await panel.getByRole('button', { name: '提交日期变更', exact: true }).click(); expect((await response).status()).toBe(200);
    const changed = await application(request, f, id); expect(changed.proposedValue.employee.plannedRegularDate).toBe('2038-03-21');
    await approve(request, f, id);
    const record = modulePreviewDatabase(`const r=await db.employmentRecord.findFirstOrThrow({where:{sourceRequestId:${JSON.stringify(id)}}});
      console.log(JSON.stringify({planned:r.plannedRegularDate,actual:r.actualRegularDate}));`);
    expect(record.planned?.slice(0, 10)).toBe('2038-03-21'); expect(record.actual).toBeNull();
    await page.reload(); await panel.getByRole('button', { name: '修改到岗日期', exact: true }).click();
    await expect(panel.getByRole('textbox', { name: '预计转正日期', exact: true })).toHaveValue('2038-03-21');
    expect(await panel.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  } finally { await close(request, f); }
});
