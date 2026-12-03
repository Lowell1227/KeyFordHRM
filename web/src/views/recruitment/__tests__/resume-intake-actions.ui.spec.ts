import { test, expect } from '@playwright/test';

for (const width of [1440, 390]) {
  test(`receive and file a resume in the selected context at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const job = '虚构运营岗', demand = { id: 'demand-a', positionName: job, departmentName: '虚构部', deptId: 'dept-a', usable: true, sourceState: 'approved' };
    const editor = { id: 'editor', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
    const withJob = width === 1440;
    const saves: string[] = [];
    let phoneChecks = 0;
    await page.addInitScript(() => {
      localStorage.setItem('token', 'synthetic-intake-only');
      localStorage.setItem('expiresAt', String(Date.now() + 600000));
    });
    await page.route('**/api/v1/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname.replace('/api/v1', '');
      let data: unknown = { items: [], total: 0 };
      if (path === '/auth/me') data = editor;
      if (path === '/recruitment-demands/demand-a') data = demand;
      if (path === '/recruitment-demands/directories') data = { departments: [{ id: 'dept-a', name: '虚构部' }], positions: [{ id: 'job-a', name: job }] };
      if (path.endsWith('/mailboxes')) data = [];
      if (path === '/talents/check-phone') {
        phoneChecks++;
        if (!withJob && phoneChecks === 1) return route.fulfill({ status: 503, json: { message: '服务暂时不可用' } });
        data = !withJob && phoneChecks === 2 ? { exists: true, candidate: { id: 'existing', name: '虚构同号人员' } } : { exists: false };
      }
      const row = { id: 'receipt-a', revision: 1, state: 'pending_review', files: [], transport: 'manual', parseStatus: 'idle', issues: [], associatedFromIds: [], events: [] };
      if (path === '/recruitment-intakes' && request.method() === 'POST') {
        saves.push('create');
        expect(request.postDataJSON().demandId).toBe(withJob ? demand.id : null);
        data = row;
      }
      if (path === '/recruitment-intakes/receipt-a/confirm') {
        saves.push('confirm');
        const body = request.postDataJSON();
        expect(body.mode).toBe(withJob ? 'candidate_application' : 'candidate_only');
        if (withJob) expect(body.application).toMatchObject({ deptId: demand.deptId, positionName: job, intentDemandId: demand.id });
        else expect(body.application).toBeUndefined();
        data = { ...row, state: 'completed', candidateId: 'candidate-a', applicationId: withJob ? 'app-a' : null };
      }
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });
    });
    await page.goto(withJob ? '/recruitment/intakes?demandId=demand-a&action=receive' : '/recruitment/intakes');
    if (!withJob) await page.getByRole('button', { name: '添加简历', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: '添加简历', exact: true });
    await expect(drawer).toBeVisible();
    if (withJob) await expect(drawer.getByLabel('本次应聘归属核对')).toContainText(job);
    else await expect(drawer.getByRole('combobox', { name: '应聘部门' })).toHaveCount(0);
    await drawer.getByRole('textbox', { name: '候选人姓名' }).fill('验收样例');
    const phoneInput = drawer.getByRole('textbox', { name: '候选人手机号' });
    const retry = drawer.getByRole('button', { name: '重新核对', exact: true });
    await expect(drawer.getByRole('button', { name: '核对手机号', exact: true })).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await phoneInput.fill('13800000000');
    await expect(drawer.getByText('手机号核对失败')).toHaveCount(0);
    await phoneInput.press('Tab');
    if (!withJob) {
      await expect(drawer.getByText('手机号核对失败')).toBeVisible();
      await retry.click();
      const reuse = drawer.getByRole('checkbox', { name: '已核实为同一人，复用原档案' });
      await expect(drawer.getByText('已核实为同一人，复用原档案', { exact: true })).toBeVisible();
      await expect(reuse).not.toBeChecked();
      await expect(retry).toHaveCount(0);
      await phoneInput.fill('13800000001');
      await expect(reuse).toHaveCount(0);
      await phoneInput.press('Tab');
    }
    await drawer.getByRole('combobox', { name: '实际来源' }).press('Enter');
    await page.getByRole('option', { name: '其他', exact: true }).click();
    await drawer.getByRole('button', { name: withJob ? '入库并建立应聘' : '存入人才库', exact: true }).click();
    await expect(page.getByTestId('intake-terminal-result')).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('button', { name: withJob ? '查看应聘' : '查看人才', exact: true })).toBeVisible();
    expect(saves).toEqual(['create', 'confirm']);
    expect(phoneChecks).toBe(withJob ? 1 : 3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}

for (const persisted of [true, false]) {
  test(`recover an interrupted draft save that ${persisted ? 'was' : 'was not'} committed`, async ({ page }) => {
    const editor = { id: 'editor', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
    let row = { id: 'receipt-retry', revision: 1, state: 'pending_review', ownerId: editor.id, transport: 'manual',
      sourceChannel: 'other', demandId: null, postingId: null, positionName: null, sourceNotes: null, nextFollowUpAt: null,
      applicationDraft: { ownerId: editor.id }, candidateDraft: { name: '虚构候选人', sourceChannel: 'other' },
      files: [], parseStatus: 'idle', issues: [], associatedFromIds: [], events: [] };
    let writes = 0;
    await page.addInitScript(() => {
      localStorage.setItem('token', 'synthetic-intake-only');
      localStorage.setItem('expiresAt', String(Date.now() + 600000));
    });
    await page.route('**/api/v1/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname.replace('/api/v1', '');
      let data: unknown = { items: [], total: 0 };
      if (path === '/auth/me') data = editor;
      if (path.endsWith('/mailboxes')) data = [];
      if (path === '/recruitment-demands/directories') data = { departments: [], positions: [] };
      if (path === '/recruitment-intakes') data = { items: [row], total: 1 };
      if (path === '/recruitment-intakes/' + row.id) {
        if (request.method() === 'PATCH') {
          writes++;
          const { expectedRevision, ...fields } = request.postDataJSON();
          expect(expectedRevision).toBe(row.revision);
          if (persisted || writes > 1) row = { ...row, ...fields, revision: row.revision + 1 };
          if (writes === 1) return route.abort();
        }
        data = row;
      }
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });
    });
    await page.goto('/recruitment/intakes?intakeId=receipt-retry');
    const drawer = page.getByRole('dialog', { name: '简历接收详情', exact: true });
    const name = drawer.getByRole('textbox', { name: '候选人姓名' });
    const save = drawer.getByRole('button', { name: '存草稿', exact: true });
    await name.fill('虚构更正姓名'); await save.click();
    await expect(save).toBeDisabled();
    await drawer.getByRole('button', { name: '核对最新记录', exact: true }).click();
    if (!persisted) await page.getByRole('button', { name: '已核对，保留输入', exact: true }).click();
    await expect(save).toBeEnabled(); await expect(name).toHaveValue('虚构更正姓名');
    await save.click();
    await expect(drawer.getByText('收件草稿已保存。', { exact: true })).toBeVisible();
    expect(writes).toBe(persisted ? 1 : 2);
  });
}

test('review attachments and parsing after lost responses without repeating the actions', async ({ page }) => {
  const editor = { id: 'editor', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
  const row = { id: 'receipt-files', revision: 1, state: 'awaiting_resume', ownerId: editor.id, transport: 'manual',
    sourceChannel: 'other', candidateDraft: { name: '虚构候选人', sourceChannel: 'other' }, parseStatus: 'idle',
    files: [] as Array<{ id: string; fileName: string }>, issues: [], associatedFromIds: [], events: [] };
  const writes: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('token', 'synthetic-intake-only'); localStorage.setItem('expiresAt', String(Date.now() + 600000));
  });
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace('/api/v1', '');
    let data: unknown = { items: [], total: 0 };
    if (path === '/auth/me') data = editor;
    if (path.endsWith('/mailboxes')) data = [];
    if (path === '/recruitment-demands/directories') data = { departments: [], positions: [] };
    if (path === '/recruitment-intakes') data = { items: [row], total: 1 };
    if (path === '/recruitment-intakes/' + row.id) data = row;
    if (request.method() === 'POST' && path === '/recruitment-intakes/' + row.id + '/files') {
      writes.push('upload'); row.revision++; row.state = 'pending_review'; row.files.push({ id: 'file-a', fileName: 'fictional.pdf' });
      return route.abort();
    }
    if (request.method() === 'POST' && path === '/recruitment-intakes/' + row.id + '/parse') {
      writes.push('parse'); row.revision += 2; row.parseStatus = 'succeeded'; return route.abort();
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });
  });
  await page.goto('/recruitment/intakes?intakeId=' + row.id);
  const drawer = page.getByRole('dialog', { name: '简历接收详情', exact: true });
  await drawer.getByLabel('上传附件', { exact: true }).evaluate((input: HTMLInputElement) => {
    const selection = new DataTransfer();
    selection.items.add(new File(['%PDF-'], 'fictional.pdf', { type: 'application/pdf' }));
    input.files = selection.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await drawer.getByRole('button', { name: '核对附件', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '核对附件', exact: true })).toContainText('fictional.pdf');
  await page.getByRole('button', { name: '已核对，继续', exact: true }).click();
  await drawer.getByRole('button', { name: '解析简历', exact: true }).click();
  await drawer.getByRole('button', { name: '核对解析', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '核对解析', exact: true })).toContainText('解析完成');
  await page.getByRole('button', { name: '已核对，继续', exact: true }).click();
  await expect(drawer.getByRole('button', { name: '存入人才库', exact: true })).toBeEnabled();
  expect(writes).toEqual(['upload', 'parse']);
});
