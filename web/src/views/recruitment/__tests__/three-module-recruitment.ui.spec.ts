import { test, expect, type Page } from '@playwright/test';

const demand = (id: string) => ({ id, revision: 1, sourceKind: 'local', sourceState: 'approved', usable: true, issues: [],
  deptId: 'fictional-dept', departmentName: '虚构部门', positionId: 'fictional-job', positionName: `虚构岗位${id}`,
  requestedHeadcount: 2, approvedHeadcount: 2, occupiedCount: 0, acceptedCount: 0, hiredCount: 0, remainingCount: 2,
  allowedActions: [], events: [], approvedAt: '2037-01-01T00:00:00Z' });
const application = { id: 'fictional-app', candidateId: 'fictional-candidate', candidateName: '虚构候选人', positionName: '虚构岗位',
  stage: 'withdrawn', offerTerminated: true, revision: 3, allowedActions: [], ownerId: 'fictional-actor',
  events: [{ id: 'fictional-reserve', action: 'reserve', toStage: 'reserve', createdAt: '2037-01-02T01:02:03Z', reserveReasons: ['commute_distance'], note: '虚构储备意见' }] };
const candidate = { id: 'fictional-candidate', name: '虚构候选人', status: 'new', sourceChannel: 'referral', tags: [],
  phone: '19900000000', gender: 'unknown', ownerId: 'fictional-actor', editVersion: 'fictional-version-1',
  files: [], shares: [], followUps: [], fileCount: 0, updatedAt: '2037-01-02T01:02:03Z', latestApplication: application };
const receipt = { id: 'fictional-receipt', revision: 1, state: 'pending_review', transport: 'email', ownerId: 'fictional-actor', ownerName: '虚构经办',
  demandId: 'outside-first-20', postingId: null, applicationDraft: null, candidateDraft: {}, files: [], issues: [], associatedFromIds: [],
  parseStatus: 'idle', createdAt: '2037-01-02T01:02:03Z', events: [] };

async function setup(page: Page, options: { narrow?: boolean; hiring?: boolean; noApplication?: boolean; expired?: boolean; automationFailure?: boolean } = {}) {
  await page.addInitScript(() => { localStorage.setItem('token', 'fictional-task-c'); localStorage.setItem('expiresAt', String(Date.now() + 600000)); });
  const writes: Array<{ path: string; body: unknown }> = [];
  let currentCandidate = { ...candidate, latestApplication: options.noApplication ? null : application };
  let policy = { revision: 1, ready: true, readEnabled: false, cleanupEnabled: false, pausedReason: null,
    usage: { bytes: 0, limitBytes: 2147483648 }, nextReadAt: null, nextCleanupAt: null };
  await page.route('**/api/v1/**', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.replace('/api/v1', '');
    if (req.method() !== 'GET') writes.push({ path, body: req.postDataJSON() });
    let data: unknown = { items: [], total: 0 };
    if (path === '/auth/me') data = { id: 'fictional-actor', name: '虚构经办', sysRole: options.narrow || options.hiring ? 'employee' : 'system_admin',
      hrCapabilities: options.narrow ? ['talent_hiring_confirm'] : options.hiring ? ['talent_hiring_confirm', 'recruitment_view'] : ['recruitment_edit'], businessCapabilities: {} };
    else if (path === '/recruitment-demands') data = { items: [demand('new')], total: 40 };
    else if (path === '/recruitment-demands/directories') data = { departments: [{ id: 'fictional-dept', name: '虚构部门' }], positions: [{ id: 'fictional-job', name: '虚构岗位' }] };
    else if (path === '/recruitment-demands/status') data = { configured: false, missing: [], readOnly: true };
    else if (path === '/recruitment-demands/intent-options' || path.endsWith('/options')) data = { items: [], total: 0 };
    else if (/^\/recruitment-demands\/[^/]+$/.test(path)) data = demand(path.split('/').pop()!);
    else if (path.endsWith('/progress')) data = { applications: {}, intakes: {} };
    else if (path === '/recruitment-intakes/mailboxes') data = [];
    else if (path === '/recruitment-intakes') data = { items: [receipt], total: 1 };
    else if (path === '/recruitment-intakes/fictional-receipt') data = { ...receipt, ...(options.expired ? { materialExpiredAt: '2037-02-02T00:00:00Z', materialRemovedAt: '2037-02-02T00:01:00Z' } : {}) };
    else if (path === '/talents') data = { items: [currentCandidate], total: 1 };
    else if (path === '/talents/application-positions') data = [];
    else if (path === '/talents/fictional-candidate') {
      if (req.method() === 'PATCH') {
        expect(req.postDataJSON().editVersion).toBe(currentCandidate.editVersion);
        currentCandidate = { ...currentCandidate, ...req.postDataJSON(), editVersion: 'fictional-version-2' };
      }
      data = currentCandidate;
    }
    else if (path === '/talents/check-phone') data = { exists: false };
    else if (path === '/talent-resume/status') data = { enabled: false, configured: false };
    else if (path === '/talent-resume/tasks/current') data = null;
    else if (path === '/talent-recruitment/owners') data = { items: [{ id: 'fictional-actor', name: '虚构经办' }], total: 1 };
    else if (path === '/talent-recruitment/candidates/fictional-candidate/applications') data = options.noApplication ? [] : [application];
    else if (path === '/talent-interviews' || path === '/talents/fictional-candidate/follow-ups') data = [];
    else if (path === '/talent-recruitment/hiring-reviews') data = [{ ...application, stage: 'hiring_review' }];
    else if (path === '/talent-recruitment/applications/fictional-app') data = { ...application, stage: 'hiring_review' };
    else if (path === '/system/configurations/recruitment-mail') data = { id: 'recruitment-mail', title: '招聘邮箱', revision: 1, appliedRevision: 1,
      source: 'database', encryptionReady: true, verification: 'passed', fields: [{ key: 'RECRUITMENT_MAIL_ACCOUNT', label: '邮箱账号', type: 'text', value: 'fictional@example.invalid', configured: true, required: true }] };
    else if (path === '/recruitment-mailboxes/recruitment-mail/automation') {
      if (req.method() === 'PUT' && options.automationFailure) {
        policy = { ...policy, revision: 2 };
        return route.fulfill({ status: 503, json: { message: '虚构未知保存结果' } });
      }
      data = policy;
    }
    await route.fulfill({ json: { code: 0, data } });
  });
  return writes;
}

for (const width of [1440, 390]) {
  test(`recruitment URL, list context and workflow drawer at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await setup(page);
    await page.goto('/recruitment/demands?demandId=old&keyword=fictional&page=2&pageSize=20');
    const drawer = page.getByRole('dialog', { name: '招聘需求详情', exact: true });
    await expect(drawer).toContainText('虚构岗位old'); await expect(drawer).toHaveAttribute('data-drawer-variant', 'workflow');
    await drawer.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page).not.toHaveURL(/demandId=/); await expect(page).toHaveURL(/page=2/);
    await page.getByRole('button', { name: '查看', exact: true }).first().click();
    await expect(page).toHaveURL(/demandId=new/); await expect(drawer).toContainText('虚构岗位new');
    await page.reload(); await expect(drawer).toContainText('虚构岗位new');
    await page.goBack(); await expect(drawer).not.toBeVisible();
    await page.goBack(); await expect(drawer).toContainText('虚构岗位old');
    expect(await drawer.evaluate(el => el.getBoundingClientRect().width <= Math.min(960, innerWidth))).toBe(true);
  });
  test(`intake selected label hydration never changes application fields at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const writes = await setup(page);
    await page.goto('/recruitment/intakes?intakeId=fictional-receipt');
    const drawer = page.getByRole('dialog', { name: '简历接收详情', exact: true });
    if (width <= 768) await drawer.getByRole('navigation', { name: '收件办理步骤', exact: true }).getByRole('button', { name: '核对', exact: true }).click();
    await expect(drawer.getByRole('region', { name: '候选人资料核对', exact: true })).toBeVisible();
    const demandField = drawer.locator('.el-form-item').filter({ has: page.getByRole('combobox', { name: '内部招聘需求', exact: true }) });
    await expect(demandField).toContainText('虚构岗位outside-first-20');
    await expect(drawer.getByLabel('应聘部门')).toHaveValue('');
    await expect(drawer.getByLabel('应聘岗位')).toHaveValue(''); expect(writes).toHaveLength(0);
  });
  test(`expired receipt is not falsely closed and starts a new material entry at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const writes = await setup(page, { expired: true });
    await page.goto('/recruitment/intakes?intakeId=fictional-receipt');
    const drawer = page.getByRole('dialog', { name: '简历接收详情', exact: true });
    await expect(drawer.getByRole('heading', { name: '原材料到期，当前收件只读' })).toBeVisible();
    await expect(drawer.getByRole('heading', { name: '收件已关闭' })).toHaveCount(0);
    await expect(drawer.getByRole('button', { name: '解析简历', exact: true })).toHaveCount(0);
    await drawer.getByRole('button', { name: '重新添加简历', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '添加简历', exact: true }).getByLabel('候选人姓名')).toBeVisible(); expect(writes).toHaveLength(0);
  });
  test(`terminated status, reserve activity and guarded share dialog at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await setup(page);
    await page.goto('/talents');
    await expect(page.locator(width <= 768 ? '.mobile-result-list' : '.desktop-result-table').getByText('虚构岗位 · 录用已终止', { exact: true })).toBeVisible();
    await page.goto('/talents?candidateId=fictional-candidate');
    const detail = page.getByRole('dialog', { name: '虚构候选人', exact: true });
    await detail.getByRole('tab', { name: '办理记录', exact: true }).click();
    const records = detail.getByRole('tabpanel', { name: '办理记录', exact: true });
    await expect(records.getByText('储备原因：通勤距离', { exact: true })).toBeVisible();
    await expect(records.getByText('2037-01-02 09:02（北京时间）', { exact: true })).toBeVisible();
    await detail.getByRole('button', { name: '更多', exact: true }).click(); await page.getByRole('menuitem', { name: '转发简历', exact: true }).click();
    const share = page.getByRole('dialog', { name: '转发候选人：虚构候选人', exact: true });
    await expect(share.locator('.el-dialog')).toBeVisible(); await share.getByRole('textbox').fill('虚构未保存留言');
    await share.getByRole('button', { name: '返回候选人', exact: true }).click();
    await page.getByRole('button', { name: '继续编辑', exact: true }).click(); await expect(page.locator('.el-message-box')).toHaveCount(0); await expect(share.getByRole('textbox')).toHaveValue('虚构未保存留言');
    await share.getByRole('button', { name: '返回候选人', exact: true }).click(); await page.getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(share).not.toBeVisible(); await expect(detail.getByRole('tab', { name: '办理记录', exact: true })).toHaveAttribute('aria-selected', 'true');
  });
  for (const finish of ['cancel', 'save'] as const) for (const noApplication of [false, true]) test(`same candidate reopens after edit ${finish}, application=${!noApplication} at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const writes = await setup(page, { noApplication });
    await page.goto('/talents?responsibilityScope=talent');
    const keyword = page.getByRole('textbox', { name: '姓名 / 手机 / 公司 / 职位', exact: true });
    await keyword.fill('虚构'); await keyword.press('Enter');
    await page.getByRole('button', { name: '虚构候选人', exact: true }).first().click();
    await expect(page).toHaveURL(/candidateId=fictional-candidate/);
    if (!noApplication) await expect(page).toHaveURL(/applicationId=fictional-app/);
    const originalUrl = page.url(), detail = page.getByRole('dialog', { name: '虚构候选人', exact: true });
    await detail.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('menuitem', { name: '编辑资料', exact: true }).click();
    const edit = page.getByRole('dialog', { name: '编辑人才', exact: true });
    const name = edit.getByPlaceholder('候选人姓名', { exact: true });
    await expect(name).toHaveValue('虚构候选人'); await name.fill('虚构候选人已修改');
    if (finish === 'cancel') {
      await edit.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('button', { name: '继续编辑', exact: true }).click();
      await expect(page.locator('.el-message-box')).toHaveCount(0);
      await expect(name).toHaveValue('虚构候选人已修改');
      await edit.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('button', { name: '放弃修改', exact: true }).click();
    } else await edit.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(edit).not.toBeVisible();
    const expectedName = finish === 'save' ? '虚构候选人已修改' : '虚构候选人';
    await page.getByRole('button', { name: expectedName, exact: true }).first().click();
    const reopened = page.getByRole('dialog', { name: expectedName, exact: true });
    await expect(reopened).toBeVisible(); await expect(page).toHaveURL(originalUrl);
    await expect(keyword).toHaveValue('虚构');
    expect(writes.filter(row => row.path === '/talents/fictional-candidate')).toHaveLength(finish === 'save' ? 1 : 0);
    await page.reload(); await expect(reopened).toBeVisible(); await expect(page).toHaveURL(originalUrl);
  });
  for (const narrow of [true, false]) test(`hiring materials preserve existing view permission ${narrow ? 'narrow' : 'reader'} at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await setup(page, { narrow, hiring: true });
    await page.goto('/talent-hiring?applicationId=fictional-app');
    await expect(page.getByRole('heading', { name: '虚构候选人' })).toBeVisible();
    const link = page.getByRole('button', { name: '查看本次应聘与候选人资料', exact: true });
    if (narrow) await expect(link).toHaveCount(0);
    else { await expect(link).toBeVisible(); await link.click(); await expect(page).toHaveURL(/candidateId=fictional-candidate.*applicationId=fictional-app/); }
  });
  test(`automation unknown save supports read-latest without changing input or auto-saving at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); const writes = await setup(page, { automationFailure: true });
    await page.goto('/system/configurations/recruitment-mail?mailbox=recruitment-mail');
    const panel = page.getByRole('region', { name: '自动收信与清理', exact: true });
    const read = panel.getByRole('switch', { name: '自动收信', exact: true }); await read.locator('..').click();
    await panel.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(panel).toContainText('保存结果待核实');
    await panel.getByRole('button', { name: '读取最新规则', exact: true }).click();
    await expect(read).toHaveAttribute('aria-checked', 'true'); await expect(panel).toContainText('已保存版本 2');
    await expect(panel.getByRole('button', { name: '保存规则', exact: true })).toBeDisabled(); expect(writes).toHaveLength(1);
    await panel.getByRole('button', { name: '已核对，继续编辑', exact: true }).click(); expect(writes).toHaveLength(1);
  });
}
