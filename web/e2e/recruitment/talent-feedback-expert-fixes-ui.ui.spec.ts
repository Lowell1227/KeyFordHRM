import { expect, test, type Page } from '@playwright/test';

// Exercise the actual Vue and Element Plus controls with deterministic API responses.
const candidate = {
  id: 'expert-candidate', name: '虚构评审人才', phone: '17000000000', email: 'fixture@example.com',
  status: 'new', sourceChannel: 'other', gender: 'unknown', tags: [], files: [], followUps: [], shares: [],
  updatedAt: '2026-11-20T00:00:00Z', ownerId: 'hr', editVersion: 'v1', fileCount: 0,
};
const old = { id: 'older-matching', positionName: '虚构旧岗位', stage: 'reserve', recruitmentBatch: '秋季', revision: 4, allowedActions: ['reject', 'reopen'] };
const older = { ...old, id: 'oldest-matching', recruitmentBatch: '春季', revision: 6 };
const latest = { ...old, id: 'latest-other', positionName: '虚构新岗位', stage: 'screening', recruitmentBatch: null, revision: 1, allowedActions: ['reject', 'submit_hiring'] };
const envelope = (data: unknown) => ({ json: { code: 0, data } });

async function install(page: Page, options: { missing?: boolean; withdrawn?: boolean; emailError?: string | string[]; rejectedEmail?: string } = {}) {
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  let current = { ...candidate };
  const withdrawn = { ...old, stage: 'withdrawn', allowedActions: ['reopen'] };
  let applications = [latest, older, ...(options.missing ? [] : [options.withdrawn ? withdrawn : old])];
  await page.addInitScript(() => localStorage.setItem('token', 'fictional-expert-fixes'));
  await page.route('**/api/v1/**', route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    const result = (data: unknown) => route.fulfill(envelope(data));
    if (path.endsWith('/auth/me')) return result({ id: 'hr', name: '虚构HR', sysRole: 'hr', hrCapabilities: [], businessCapabilities: {} });
    if (path.endsWith('/notifications/unread-count')) return result({ count: 0 });
    if (path.endsWith('/application-positions')) return result([old.positionName, latest.positionName]);
    if (path.endsWith('/check-phone')) return result({ exists: false });
    if (path.endsWith('/owners')) return result({ items: [], total: 0 });
    if (path.endsWith('/talent-resume/status')) return result({ enabled: false, configured: false });
    if (path.endsWith('/tasks/current')) return result(null);
    if (path.endsWith('/talents') && request.method() === 'GET') {
      const stage = url.searchParams.get('applicationStage');
      const match = stage === 'withdrawn' ? withdrawn : stage || url.searchParams.has('applicationPosition') ? old : latest;
      return result({ items: [{ ...current, latestApplication: match }], total: 1 });
    }
    if (path.endsWith('/talents') || path.endsWith('/talents/' + candidate.id)) {
      if (request.method() === 'GET') return result(current);
      const body = request.postDataJSON();
      writes.push({ path, body });
      if (options.emailError && (!options.rejectedEmail || body.email === options.rejectedEmail)) {
        return route.fulfill({ status: 400, json: { message: options.emailError } });
      }
      current = { ...current, ...body, editVersion: 'v2' };
      return route.fulfill({ status: request.method() === 'POST' ? 201 : 200, ...envelope(current) });
    }
    if (path.endsWith('/applications')) return result(applications);
    if (path.endsWith('/actions')) {
      writes.push({ path, body: request.postDataJSON() });
      const saved = { ...old, stage: 'rejected', revision: 5, allowedActions: ['reopen'] };
      applications = applications.map(row => row.id === saved.id ? saved : row);
      return route.fulfill({ status: 201, ...envelope(saved) });
    }
    const application = applications.find(row => path.endsWith('/applications/' + row.id));
    return result(application ?? []);
  });
  return writes;
}

async function openDetail(page: Page, width: number) {
  if (width < 769) await page.locator('.talent-name-link:visible').click();
  else await page.locator('.el-table:visible').getByText(candidate.name, { exact: true }).click();
  const drawer = page.locator('.talent-detail-drawer');
  await expect(drawer).toBeVisible();
  return drawer;
}

async function expandFilters(page: Page) {
  const toggle = page.getByRole('button', { name: /^(更多筛选|收起筛选)/ });
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

async function filterByStage(page: Page) {
  await expandFilters(page);
  await page.getByTestId('talent-filter-application-stage').click();
  await page.getByRole('option', { name: '人才储备', exact: true }).click();
  await expect(page.getByText('虚构旧岗位 · 人才储备', { exact: true }).filter({ visible: true })).toBeVisible();
}

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
  test(`the displayed application match is the action target at ${width}px`, async ({ page }, info) => {
    const writes = await install(page);
    await page.setViewportSize({ width, height });
    await page.goto('/talents');
    if (width !== 1024) {
      await page.getByTestId('talent-filter-application-position').click();
      await page.getByRole('option', { name: old.positionName, exact: true }).click();
    }
    await filterByStage(page);
    const drawer = await openDetail(page, width), panel = drawer.locator('.application-panel');
    await expect(panel.locator('.el-select').first()).toContainText('虚构旧岗位 · 秋季 · 人才储备');
    await expect(panel.getByText('本次应聘阶段', { exact: true })).toBeVisible();
    await expect(drawer.getByText('人才库状态：新入库', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: '淘汰本次应聘', exact: true }).click();
    const command = panel.locator('.application-panel__command');
    await command.locator('textarea').fill('虚构应聘淘汰说明');
    await command.getByRole('button', { name: '淘汰本次应聘', exact: true }).click();
    await expect(panel.locator('.application-panel__stage')).toHaveText('已淘汰');
    expect(writes).toEqual([{ path: '/api/v1/talent-recruitment/applications/older-matching/actions',
      body: { expectedRevision: 4, action: 'reject', note: '虚构应聘淘汰说明' } }]);
    await expect(drawer.getByText('人才库状态：新入库', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: '刷新应聘记录' }).click();
    await expect(panel.locator('.el-select').first()).toContainText('虚构旧岗位 · 秋季 · 已淘汰');
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('application-context.png'), animations: 'disabled' });
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  });
}

for (const change of [{ missing: true }, { withdrawn: true }]) {
  test(`a ${change.missing ? 'missing' : 'no longer matching'} result requires an explicit selection`, async ({ page }) => {
    await install(page, change);
    await page.goto('/talents');
    await filterByStage(page);
    const panel = (await openDetail(page, 1440)).locator('.application-panel');
    await expect(panel.getByText(/筛选匹配的应聘记录/)).toBeVisible({ timeout: 2500 });
    await expect(panel.locator('.application-panel__stage')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '提交录用', exact: true })).toHaveCount(0);
    await panel.locator('.el-select').first().click();
    await page.getByRole('option', { name: '虚构新岗位 · 初筛', exact: true }).click();
    await expect(panel.getByRole('button', { name: '提交录用', exact: true })).toBeVisible();
  });
}

test('the unfiltered drawer defaults to latest and the talent status action stays separate', async ({ page }) => {
  const writes = await install(page);
  await page.goto('/talents');
  const drawer = await openDetail(page, 1440);
  await expect(drawer.locator('.application-panel .el-select').first()).toContainText('虚构新岗位 · 初筛');
  await drawer.getByRole('button', { name: '设置人才状态', exact: true }).click({ timeout: 2500 });
  const dialog = page.getByRole('dialog', { name: '设置人才状态' });
  await dialog.getByRole('button', { name: '设为已淘汰', exact: true }).click();
  await expect(drawer.getByText('人才库状态：已淘汰', { exact: true })).toBeVisible();
  await expect(drawer.locator('.application-panel__stage')).toHaveText('初筛');
  expect(writes).toEqual([{ path: '/api/v1/talents/expert-candidate', body: { status: 'rejected', editVersion: 'v1' } }]);
});

test('a historical application can still be opened from the withdrawn filter', async ({ page }) => {
  await install(page, { withdrawn: true });
  await page.goto('/talents');
  await expandFilters(page);
  await page.getByTestId('talent-filter-application-stage').click();
  await page.getByRole('option', { name: '已撤回', exact: true }).click();
  await expect(page.locator('.el-table:visible').getByText('虚构旧岗位 · 已撤回', { exact: true })).toBeVisible();
  const panel = (await openDetail(page, 1440)).locator('.application-panel');
  await expect(panel.locator('.el-select').first()).toContainText('虚构旧岗位 · 秋季 · 已撤回');
  await expect(panel.getByRole('button', { name: '重开应聘', exact: true })).toBeVisible();
  await expect(panel.getByText(/筛选匹配的应聘记录/)).toHaveCount(0);
});

test('three responsibility scopes share list and export filters and open the matched application', async ({ page }) => {
  await install(page);
  const queries: URLSearchParams[] = [], exports: URLSearchParams[] = [];
  const owned = { ...old, ownerId: 'hr', ownerName: '虚构HR' };
  const recent = { ...latest, ownerId: 'other', ownerName: '其他虚构HR' };
  await page.route('**/api/v1/talents?**', route => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(params);
    if (params.get('responsibilityScope') === 'application' && params.get('applicationPosition') === latest.positionName) {
      return route.fulfill(envelope({ items: [], total: 0 }));
    }
    const matching = params.get('responsibilityScope') === 'application' ? owned : recent;
    return route.fulfill(envelope({ items: [{ ...candidate, latestApplication: matching }], total: 1 }));
  });
  await page.route('**/api/v1/talents/export?**', route => {
    exports.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'mock-only' });
  });
  await page.route('**/api/v1/talent-recruitment/candidates/*/applications', route => route.fulfill(envelope([recent, owned])));
  await page.goto('/talents');
  const scope = page.getByRole('combobox', { name: '负责范围' });
  await expect(page.locator('.el-table:visible')).toContainText('虚构新岗位 · 初筛');
  expect(queries.at(-1)?.get('responsibilityScope')).toBeNull();
  await expandFilters(page);
  await scope.press('ArrowDown');
  await page.getByRole('option', { name: '我负责的人才', exact: true }).click();
  await expect.poll(() => queries.at(-1)?.get('responsibilityScope')).toBe('talent');
  await scope.press('ArrowDown');
  await page.getByRole('option', { name: '我负责的应聘', exact: true }).click();
  await expect(page.locator('.el-table:visible')).toContainText('虚构旧岗位 · 人才储备');
  await expect(page.getByRole('columnheader', { name: '人才负责人', exact: true })).toBeVisible();
  const panel = (await openDetail(page, 1440)).locator('.application-panel');
  await expect(panel.locator('.el-select').first()).toContainText('虚构旧岗位 · 秋季 · 人才储备');
  await expect(panel).toContainText('应聘负责人');
  await page.locator('.talent-detail-drawer .el-drawer__close-btn').click();
  await page.getByTestId('talent-filter-application-position').click();
  await page.getByRole('option', { name: recent.positionName, exact: true }).click();
  await expect.poll(() => queries.at(-1)?.get('applicationPosition')).toBe('虚构新岗位');
  await expect(page.locator('.el-table__row:visible')).toHaveCount(0);
  await page.getByTestId('talent-filter-application-stage').click();
  await page.getByRole('option', { name: '初筛', exact: true }).click();
  await expect.poll(() => queries.at(-1)?.get('applicationStage')).toBe('screening');
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出应聘记录', exact: true }).click();
  await downloaded;
  expect(Object.fromEntries(exports[0])).toEqual({ responsibilityScope: 'application', applicationPosition: '虚构新岗位', applicationStage: 'screening' });
  await scope.press('ArrowDown');
  await page.getByRole('option', { name: '全部', exact: true }).click();
  await expect.poll(() => queries.at(-1)?.get('responsibilityScope')).toBeNull();
  await expect(page.locator('.el-table:visible')).toContainText('虚构新岗位 · 初筛');
});

test('a matched application reassigned after list load requires explicit selection under my applications', async ({ page }) => {
  await install(page);
  const reassigned = { ...old, ownerId: 'other' };
  await page.route('**/api/v1/talents?**', route => route.fulfill(envelope({ items: [{ ...candidate, latestApplication: old }], total: 1 })));
  await page.route('**/api/v1/talent-recruitment/candidates/*/applications', route => route.fulfill(envelope([latest, reassigned])));
  await page.goto('/talents');
  await expandFilters(page);
  await page.getByRole('combobox', { name: '负责范围' }).press('ArrowDown');
  await page.getByRole('option', { name: '我负责的应聘', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: '匹配应聘', exact: true })).toBeVisible();
  await filterByStage(page);
  const panel = (await openDetail(page, 1440)).locator('.application-panel');
  await expect(panel.getByText(/筛选匹配的应聘记录/)).toBeVisible();
  await expect(panel.getByRole('button', { name: '淘汰本次应聘', exact: true })).toHaveCount(0);
});

async function openForm(page: Page) {
  await page.getByRole('button', { name: '建档', exact: true }).click();
  const drawer = page.locator('.talent-form-drawer');
  await expect(drawer.getByPlaceholder('候选人姓名')).toBeEnabled();
  return drawer;
}

for (const action of ['建立应聘', '首次跟进']) test('manual creation can continue to ' + action, async ({ page }) => {
  const writes = await install(page);
  await page.goto('/talents');
  const form = await openForm(page);
  await expect(form.getByLabel('邮箱', { exact: true })).toBeHidden();
  await form.getByPlaceholder('候选人姓名').fill('虚构手工建档');
  await form.getByPlaceholder('11 位手机号').fill('17000000001');
  await form.getByTestId('talent-form-source').click();
  await page.getByRole('option', { name: '其他', exact: true }).click();
  await form.getByRole('button', { name: '存入人才库' }).click();
  const created = page.getByRole('status').filter({ hasText: '虚构手工建档已入库' });
  await created.getByRole('button', { name: action }).click();
  if (action === '建立应聘') await expect(page.getByLabel('岗位名称', { exact: true })).toBeVisible();
  else await expect(page.getByPlaceholder('本次沟通要点（必填）')).toBeVisible();
  expect(writes).toHaveLength(1);
});

for (const close of ['Escape', 'header', 'mask', 'footer'] as const) {
  test(`a changed form prompts before closing via ${close}`, async ({ page }, info) => {
    await install(page);
    if (close === 'Escape') await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/talents');
    const drawer = await openForm(page), name = drawer.getByPlaceholder('候选人姓名');
    await name.fill('虚构未保存修改');
    const closeDrawer = async () => {
      if (close === 'Escape') await page.keyboard.press('Escape');
      else if (close === 'header') await drawer.locator('.el-drawer__close-btn').click();
      else if (close === 'mask') await page.mouse.click(10, 80);
      else await drawer.getByRole('button', { name: '取消', exact: true }).click();
    };
    await closeDrawer();
    const prompt = page.getByRole('dialog', { name: '放弃未保存修改？' });
    await expect(prompt).toBeVisible({ timeout: 2500 });
    if (close === 'Escape') await page.screenshot({ path: info.outputPath('discard-mobile.png'), animations: 'disabled' });
    await prompt.getByRole('button', { name: '继续编辑', exact: true }).click();
    await expect(prompt).not.toBeVisible();
    await expect(name).toHaveValue('虚构未保存修改');
    await closeDrawer();
    await prompt.getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(drawer).not.toBeVisible();
    await openForm(page);
    await expect(name).toHaveValue('');
  });
}

test('an unchanged loaded form closes, while a pending attachment alone requires confirmation', async ({ page }) => {
  await install(page);
  await page.goto('/talents');
  await page.locator('.el-table:visible').getByRole('button', { name: '编辑', exact: true }).click();
  const drawer = page.locator('.talent-form-drawer');
  await expect(drawer.getByLabel('邮箱', { exact: true })).toHaveValue(candidate.email);
  await drawer.locator('.el-drawer__close-btn').click();
  await expect(drawer).not.toBeVisible({ timeout: 2500 });
  await expect(page.locator('.el-message-box:visible')).toHaveCount(0);
  await page.locator('.el-table:visible').getByRole('button', { name: '编辑', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await drawer.getByText('简历附件', { exact: true }).click();
  await drawer.getByText('添加文件', { exact: true }).click();
  await (await chooser).setFiles({ name: 'fictional-resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(drawer.getByText('fictional-resume.pdf', { exact: true })).toBeVisible();
  await drawer.locator('.el-drawer__close-btn').click();
  const prompt = page.getByRole('dialog', { name: '放弃未保存修改？' });
  await expect(prompt).toBeVisible({ timeout: 2500 });
  await prompt.getByRole('button', { name: '继续编辑', exact: true }).click();
  await expect(drawer.getByText('fictional-resume.pdf', { exact: true })).toBeVisible();
});

async function enterRequiredFields(page: Page) {
  const drawer = await openForm(page);
  await drawer.getByRole('button', { name: '补充资料' }).click();
  await drawer.getByPlaceholder('候选人姓名').fill('虚构邮箱测试人才');
  await drawer.getByPlaceholder('11 位手机号').fill('17000000000');
  await drawer.getByTestId('talent-form-source').click();
  await page.getByRole('option', { name: '其他', exact: true }).click();
  return drawer;
}

test('an API-accepted international domain email can be saved', async ({ page }) => {
  const writes = await install(page);
  await page.goto('/talents');
  const drawer = await enterRequiredFields(page);
  const email = drawer.getByLabel('邮箱', { exact: true });
  await email.fill(' hr@example.xn--fiqs8s ');
  await drawer.getByRole('button', { name: '存入人才库', exact: true }).click();
  await expect(drawer).not.toBeVisible({ timeout: 2500 });
  expect(writes.map(write => write.body.email)).toEqual(['hr@example.xn--fiqs8s']);
});

for (const rejectedEmail of ['invalid-email', 'hr@[127.0.0.1]']) {
  test(`the API rejection of ${rejectedEmail} stays beside the email and an empty email saves`, async ({ page }, info) => {
    const writes = await install(page, { emailError: '邮箱格式不正确', rejectedEmail });
    await page.goto('/talents');
    const drawer = await enterRequiredFields(page);
    const email = drawer.getByLabel('邮箱', { exact: true });
    await email.fill(rejectedEmail);
    await drawer.getByRole('button', { name: '存入人才库', exact: true }).click();
    const field = drawer.locator('.el-form-item').filter({ has: page.getByLabel('邮箱', { exact: true }) });
    await expect(field.locator('.el-form-item__error')).toHaveText('邮箱格式不正确', { timeout: 2500 });
    await expect(page.getByText('邮箱格式不正确', { exact: true })).toHaveCount(1, { timeout: 1500 });
    await expect(email).toHaveValue(rejectedEmail);
    expect(writes.map(write => write.body.email)).toEqual([rejectedEmail]);
    await field.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: info.outputPath('email-inline.png'), animations: 'disabled' });
    await email.fill('   ');
    await expect(page.getByText('邮箱格式不正确', { exact: true })).toHaveCount(0);
    await drawer.getByRole('button', { name: '存入人才库', exact: true }).click();
    await expect(drawer).not.toBeVisible();
    expect(writes.map(write => write.body.email)).toEqual([rejectedEmail, null]);
    await expect(page.locator('.el-message-box:visible')).toHaveCount(0);
  });
}

for (const emailError of ['邮箱不可用', ['邮箱不可用', '其他资料有误']]) {
  test(`the server's ${typeof emailError === 'string' ? 'string' : 'array'} email error appears beside the email`, async ({ page }) => {
    const writes = await install(page, { emailError });
    await page.goto('/talents');
    const drawer = await enterRequiredFields(page), email = drawer.getByLabel('邮箱', { exact: true });
    await email.fill(' fixture@example.com ');
    await drawer.getByRole('button', { name: '存入人才库', exact: true }).click();
    const error = drawer.locator('.el-form-item').filter({ has: page.getByLabel('邮箱', { exact: true }) }).locator('.el-form-item__error');
    await expect(error).toHaveText('邮箱不可用', { timeout: 2500 });
    expect(writes[0]?.body.email).toBe('fixture@example.com');
    await expect(email).toHaveValue(' fixture@example.com ');
    await email.fill('another@example.com');
    await expect(error).toHaveCount(0);
  });
}

test('new first-hire business conflicts keep inputs retryable while a saved draft conflict locks stale writes', async ({ page }) => {
  await install(page);
  const accepted = { ...old, candidateId: candidate.id, stage: 'accepted' };
  await page.route('**/talent-recruitment/applications/' + old.id, route => route.fulfill(envelope(accepted)));
  let saves = 0;
  const issue = '原身份已有任职、工号、到岗记录或其他办理申请，请先核对原档案';
  await page.route('**/employee-archives/drafts', route => {
    saves++;
    if (saves === 2) return route.fulfill({ status: 503, json: { message: '暂存服务不可用' } });
    if (saves === 3) return route.fulfill(envelope({ id: 'saved-draft', requestVersion: 1, baseValue: {} }));
    return route.fulfill({ status: 409, json: { message: saves === 1 ? issue : '草稿已变化或已提交，请保留当前输入并重新打开最新草稿核对' } });
  });
  await page.goto('/entry-exit?talentId=' + candidate.id + '&talentApplicationId=' + old.id);
  const drawer = page.getByRole('dialog', { name: '办理入职', exact: true });
  await expect(drawer.getByText(issue, { exact: true })).toBeVisible({ timeout: 4000 });
  const retry = drawer.getByRole('button', { name: '重试暂存' });
  await retry.click();
  await expect(drawer.getByText(/草稿保存失败，输入内容仍保留/)).toBeVisible();
  await retry.click();
  await expect(retry).not.toBeVisible();
  await expect(drawer.getByLabel('姓名', { exact: true })).toHaveValue(candidate.name);
  await drawer.getByLabel('姓名', { exact: true }).fill('虚构保留修改');
  await expect(drawer.getByText(/资料已更新，本次输入已保留/)).toBeVisible();
  await expect(retry).not.toBeVisible();
  await expect(drawer.getByLabel('姓名', { exact: true })).toHaveValue('虚构保留修改');
});

test('legacy same-application draft survives a failed exact original read and can retry', async ({ page }) => {
  await install(page);
  const source = { talentCandidateId: candidate.id, talentApplicationId: old.id };
  const original = { ...source, id: 'original-A', userId: 'prior-person', employeeName: candidate.name,
    intakeType: 'new_hire', sourceType: 'manual_employee_create', requiresArrivalConfirmation: true, onboardingStatus: 'cancelled',
    recordStatus: 'cancelled', cancelledAt: '2026-11-19T00:00:00Z', profileReviewStatus: 'approved', proposedValue: {}, baseValue: {}, events: [] };
  const marker = { userId: original.userId, sourceRequestId: 'wrong-legacy-B', sameApplication: true };
  await page.route('**/talent-recruitment/applications/' + old.id, route => route.fulfill(envelope({ ...old, candidateId: candidate.id, stage: 'accepted' })));
  await page.route('**/employee-archives/drafts', route => route.fulfill(envelope({ ...source, id: 'legacy', requestVersion: 1, baseValue: { firstHireIdentity: marker } })));
  const calls: string[] = [];
  for (const action of ['archive', 'restore']) await page.route('**/employee-archives/drafts/' + action, route => {
    calls.push(action);
    expect(route.request().postDataJSON().ids).toEqual(['legacy']);
    return route.fulfill(envelope({ failed: [] }));
  });
  await page.route('**/employee-archives/prior-person/reentry/current*', route => {
    expect(new URL(route.request().url()).searchParams.get('talentApplicationId')).toBe(old.id);
    calls.push('get-scoped-A');
    return route.fulfill(envelope(original));
  });
  await page.route('**/employee-archives/applications/original-A', route => {
    calls.push('detail-A');
    return calls.filter(call => call === 'detail-A').length === 1
      ? route.fulfill({ status: 503, json: { message: '原单详情暂不可读' } }) : route.fulfill(envelope(original));
  });
  await page.goto('/entry-exit?talentId=' + candidate.id + '&talentApplicationId=' + old.id);
  const drawer = page.getByRole('dialog', { name: '办理入职', exact: true });
  const open = drawer.getByRole('button', { name: '归档此草稿并打开本次应聘原申请' });
  await open.click();
  await expect(drawer.getByText('原单详情暂不可读', { exact: true })).toBeVisible();
  await expect(drawer.getByLabel('姓名', { exact: true })).toHaveValue(candidate.name);
  await expect.poll(() => calls).toEqual(['archive', 'get-scoped-A', 'detail-A', 'restore']);
  await open.click();
  await expect(page).toHaveURL(/requestId=original-A/);
  await expect(drawer).not.toBeVisible();
  expect(calls).toEqual(['archive', 'get-scoped-A', 'detail-A', 'restore', 'archive', 'get-scoped-A', 'detail-A']);
});

test('a pre-existing request of the same recruitment still opens after the first autosave', async ({ page }) => {
  await install(page);
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector('.el-message--error')) document.documentElement.dataset.sawDraftErrorToast = 'yes';
    }).observe(document, { childList: true, subtree: true });
  });
  await page.route('**/talent-recruitment/applications/' + old.id, route => route.fulfill(envelope({ ...old, candidateId: candidate.id, stage: 'accepted' })));
  await page.route('**/employee-archives/drafts', route => route.fulfill({ status: 409, json: { message: '已有申请', data: { applicationId: 'existing' } } }));
  await page.route('**/employee-archives/applications/existing', route => route.fulfill(envelope({ id: 'existing', talentCandidateId: candidate.id, talentApplicationId: old.id,
    intakeType: 'new_hire', recordStatus: 'submitted', onboardingStatus: 'submitted', employeeName: candidate.name, baseValue: {}, proposedValue: {}, events: [] })));
  await page.goto('/entry-exit?talentId=' + candidate.id + '&talentApplicationId=' + old.id);
  await expect(page).toHaveURL(/requestId=existing/);
  await expect(page.getByRole('dialog', { name: /办理详情$/ })).toBeVisible();
  expect(await page.locator('html').getAttribute('data-saw-draft-error-toast')).toBeNull();
});

test('the talent form keeps a normal save failure visible on a phone', async ({ page }) => {
  await install(page);
  await page.route('**/api/v1/talents', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, json: { message: '岗位资料服务暂时不可用，请重试' } }) : route.fallback());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/talents');
  const drawer = await enterRequiredFields(page);
  await drawer.getByRole('button', { name: '存入人才库', exact: true }).click();
  await expect(drawer.getByText('岗位资料服务暂时不可用，请重试', { exact: true })).toBeVisible();
  await expect(drawer).toBeVisible();
});
