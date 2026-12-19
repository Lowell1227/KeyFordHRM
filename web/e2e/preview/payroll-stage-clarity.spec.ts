import { test, expect, type Locator, type Page } from '@playwright/test';
import type { PayrollDeductionProfile } from '../../src/types/payroll.types';

async function login(page: Page, employeeNo = 'HR001') {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity.task).toBe('payroll-readiness-gaps-20261211');
  expect(identity.database).toBe('hrm_payroll_gaps_20261211');
  const response = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo } });
  expect(response.ok()).toBe(true);
  const session = (await response.json()).data;
  await page.addInitScript(({ token, expiresIn }) => {
    localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + expiresIn * 1000));
    localStorage.setItem('passwordChangeRequired', 'false');
  }, session);
  const access = await page.request.get('/api/v1/payroll/access', { headers: { authorization: `Bearer ${session.token}` } });
  expect(access.ok()).toBe(true);
  return (await access.json()).data.subjects as Array<{ id: string; name: string }>;
}

test('其他公司资料链接提示权限不足，只有手动选择才切换发薪公司', async ({ page }) => {
  const companies = await login(page);
  const limited = await page.context().newPage();
  try {
    const [allowed] = await login(limited, 'EMP002');
    const requested = companies.find(company => company.id !== allowed.id)!;
    const query = `?subjectId=${requested.id}&month=2026-10`;
    for (const path of ['/payroll/standards', '/payroll/deductions', '/payroll/batches']) {
      await limited.goto(path + query, { waitUntil: 'domcontentloaded' });
      await expect(limited.getByText('当前账号没有链接所选公司的办理权限，请重新选择发薪公司', { exact: true })).toBeVisible();
      expect(new URL(limited.url()).searchParams.get('subjectId')).toBe(requested.id);
      await limited.getByText('选择发薪公司', { exact: true }).click();
      await limited.getByRole('option', { name: allowed.name, exact: true }).click();
      await expect.poll(() => new URL(limited.url()).searchParams.get('subjectId')).toBe(allowed.id);
      await expect(limited.getByText('当前账号没有链接所选公司的办理权限，请重新选择发薪公司', { exact: true })).toHaveCount(0);
    }
  } finally {
    await limited.close();
  }
});

test('已批准批次分开显示工资表、付款登记和工资条', async ({ page }) => {
  test.skip(process.env.HRM_PAYROLL_REDO_ACCEPTANCE !== '1', 'Requires the current isolated API');
  const company = (await login(page)).find(subject => subject.name.endsWith('丁'))!;
  await page.goto(`/payroll/monthly?month=2026-10&stage=finish&subjectIds=${company.id}`);
  await settled(page);
  const handoff = page.getByRole('button', { name: '查看发放进度', exact: true });
  const detail = await openInNewTab(page, () => handoff.click());
  try {
    const dialog = detail.getByRole('dialog', { name: '工资批次', exact: true });
    await expect(dialog.getByRole('region', { name: '批准工资表' })).toContainText('已批准');
    const payment = dialog.getByRole('region', { name: '实际付款登记' });
    await expect(payment).toContainText('财务在线下付款');
    await expect(dialog.getByRole('region', { name: '工资条发布' })).toContainText('未发布');
    await payment.getByRole('button', { name: '登记实发与扣缴', exact: true }).click();
    await expect(dialog.getByTestId('payroll-net-payment-form')).toBeFocused();
    await expect(dialog.getByLabel('财务凭证', { exact: true })).toBeVisible();
  } finally {
    await detail.close();
  }
});

test('手机薪酬菜单可展开，权限入口保持可达', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile');
  await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=prepare');
  await settled(page);
  const toggle = page.getByRole('button', { name: /薪酬菜单/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: '我的薪酬权限', exact: true })).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: '基础资料', exact: true }).click();
  const rights = page.getByRole('button', { name: '我的薪酬权限', exact: true });
  await rights.scrollIntoViewIfNeeded();
  const box = (await rights.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await rights.click();
  await expect(page.getByTestId('my-payroll-access')).toBeVisible();
  await expect(page.getByTestId('my-payroll-subject').first().getByRole('link', { name: '月度工资' }))
    .toHaveAttribute('href', /subjectId=/);
});
async function settled(page: Page) {
  await expect(page.getByTestId('payroll-workspace')).toHaveAttribute('aria-busy', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('待审扣缴资料可撤回，撤销填写后重做草稿，原记录转历史', async ({ page }, info) => {
  test.skip(process.env.HRM_PAYROLL_REDO_ACCEPTANCE !== '1', 'Requires the isolated draft redo API');
  const subjects = await login(page);
  const company = subjects.find(subject => /丁$/.test(subject.name));
  expect(company).toBeDefined();
  const subjectId = company!.id, month = '2026-10';
  const query = `?subjectId=${subjectId}&month=${month}`;
  await page.goto('/payroll/deductions' + query);
  await expect(page.getByRole('button', { name: '新增扣缴资料', exact: true })).toBeEnabled();
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const headers = { authorization: `Bearer ${token}` };
  const response = await page.request.get(`/api/v1/payroll/deduction-profiles?subjectId=${subjectId}`, { headers });
  expect(response.ok()).toBe(true);
  const { data: profiles }: { data: PayrollDeductionProfile[] } = await response.json();
  const approved = profiles.find(profile => profile.status === 'active' && profile.settings.ledger)!;
  expect(approved).toBeDefined();
  const input = { subjectId, employeeId: approved.employeeId, payDate: approved.payDate.slice(0, 10), settings: approved.settings };
  const created = await page.request.post('/api/v1/payroll/deduction-profiles', { headers, data: input });
  expect(created.status()).toBe(201);
  const { data: draft } = await created.json();
  const submitted = await page.request.post(`/api/v1/payroll/parameters/deduction/${draft.id}/submit`, {
    headers, data: { expectedVersion: draft.version },
  });
  expect(submitted.status()).toBe(201);
  const { data: release } = await submitted.json();

  let withdrawn = false;
  try {
    await page.goto('/payroll/parameter-reviews' + query + '&releaseId=' + release.id, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('办理意见', { exact: true }).fill('虚构验收撤回待审资料');
    await page.getByRole('button', { name: '撤回到草稿', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('申请已撤回到草稿');
    withdrawn = true;
    await page.getByRole('button', { name: '修改扣缴资料并重送', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '重做扣缴草稿', exact: true });
    await expect(editor).toBeVisible();
    const selectTax = () => editor.getByText('个税与累计', { exact: true }).click();
    const deduction = editor.getByLabel('本月累计专项扣除', { exact: true });
    async function showDeduction() {
      await selectTax();
      if (!(await deduction.isVisible())) await editor.getByRole('button', { name: '本月累计扣除额度', exact: true }).click();
      await expect(deduction).toBeVisible();
    }
    await showDeduction();
    const original = await deduction.inputValue();
    const corrected = original === '315' ? '316' : '315';
    await deduction.fill(corrected);
    await editor.getByRole('button', { name: '撤销填写', exact: true }).click();
    await page.getByRole('button', { name: '恢复内容', exact: true }).click();
    await showDeduction();
    await expect(deduction).toHaveValue(original);
    await deduction.fill(corrected);
    const saving = page.waitForResponse(result => result.request().method() === 'POST' && new URL(result.url()).pathname.endsWith('/deduction-profiles'));
    await editor.getByRole('button', { name: '保存草稿', exact: true }).click();
    const saved = await saving;
    expect(saved.status()).toBe(201);
    const { data: replacement } = await saved.json();
    expect(replacement.id).not.toBe(draft.id);
    expect(replacement.version).toBe(draft.version + 1);
    const current = await page.request.get(`/api/v1/payroll/deduction-profiles?subjectId=${subjectId}`, { headers });
    expect(current.ok()).toBe(true);
    const { data: versions }: { data: PayrollDeductionProfile[] } = await current.json();
    expect(versions.find(row => row.id === approved.id)?.status).toBe('active');
    expect(versions.find(row => row.id === draft.id)?.status).toBe('disabled');
    expect(versions.find(row => row.id === replacement.id)?.status).toBe('draft');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  } finally {
    if (!withdrawn) await page.request.post(`/api/v1/payroll/parameter-releases/${release.id}/withdraw`, {
      headers, data: { expectedVersion: release.attempt, note: '虚构浏览器验收清理未完成申请' },
    });
  }
});
async function stage(page: Page, label: string) {
  await page.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: new RegExp(label) }).click();
  await settled(page);
}

async function openInNewTab(page: Page, click: () => Promise<void>) {
  const originalURL = page.url(), opened = page.context().waitForEvent('page');
  await click();
  const target = await opened; await target.waitForLoadState('domcontentloaded');
  await expect(page).toHaveURL(originalURL);
  return target;
}

async function expectTaskSection(section: Locator, mobile: boolean, number = 1) {
  const heading = section.locator('.payroll-task-heading');
  const title = heading.getByRole('heading', { level: 3 });
  await expect(title).toBeVisible();
  const badge = title.locator('.payroll-task-number');
  await expect(badge).toHaveText(String(number));
  const guide = heading.getByRole('button', { name: /办理说明/ });
  await expect(guide).toBeVisible();
  const columns = section.locator('.payroll-task-columns');
  const row = section.locator('.payroll-task-row').first();
  await expect(row).toBeVisible();
  const companyBox = (await row.locator('> :first-child').boundingBox())!;
  const titleStart = await title.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!node.textContent?.trim() || node.parentElement?.closest('.payroll-task-number')) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const box = range.getClientRects()[0];
      if (box?.width) return box.x;
    }
    return null;
  });
  expect(titleStart).not.toBeNull();
  expect(titleStart!).toBeCloseTo(companyBox.x, 0);
  const badgeBox = (await badge.boundingBox())!;
  expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(titleStart!);
  if (mobile) {
    await expect(columns).toBeHidden();
    expect((await guide.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const company = (await row.locator('> :first-child').boundingBox())!;
    const detail = (await row.locator('> :nth-child(3)').boundingBox())!;
    expect(detail.x).toBeCloseTo(company.x, 0);
    expect(detail.y).toBeGreaterThan(company.y);
  } else {
    await expect(columns).toBeVisible();
    await expect(columns.locator('span')).toHaveText(['发薪公司', '状态', '事项', '操作']);
    for (let index = 0; index < 4; index++) {
      const column = (await columns.locator('span').nth(index).boundingBox())!;
      const cell = (await row.locator('> *').nth(index).boundingBox())!;
      expect(cell.x).toBeCloseTo(column.x, 0);
    }
  }
}

async function expectStageHeading(section: Locator, title: string) {
  const heading = section.locator('.payroll-task-heading');
  await expect(heading.getByRole('heading', { level: 3, name: title, exact: true })).toBeVisible();
  await expect(section.locator('.stage-company-count')).toHaveText('2 家公司');
  await expect(heading).not.toContainText(/按授权查看\s*\d+\s*家/);
}

test('准备页没有提前跳步按钮，清单明确本月需要本人办理的事项', async ({ page }, info) => {
  await login(page); await page.goto('/payroll/monthly?month=2026-11&stage=prepare'); await settled(page);
  const flow = page.getByTestId('payroll-flow-panel');
  const flowHeading = flow.getByRole('heading', { name: '办理流程', level: 2, exact: true }).locator('xpath=ancestor::header[1]');
  await expect(flowHeading.getByRole('button', { name: /下一步|查看工资总表/ })).toHaveCount(0);
  await expect(flow.getByRole('button', { name: '收起事项', exact: true })).toHaveAttribute('aria-expanded', 'true');
  const guide = page.getByTestId('payroll-preparation-guide'); await expect(guide).toBeVisible();
  await expect(guide.getByTestId('preparation-step-roster').locator('.company-status').getByText('待办', { exact: true }).first()).toBeVisible();
  await expect(guide.getByRole('button', { name: /下一步/ })).toHaveCount(0);
  await expect(guide.getByTestId('preparation-step-standards').locator('.company-task').first()).toBeVisible();
  expect(new URL(page.url()).searchParams.get('stage')).toBe('prepare');
  await expect(page.getByTestId('payroll-workspace-results')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('prepare-needs-action.png'), fullPage: true, animations: 'disabled' });
});

test('准备完成后显示简短状态，清单末尾突出下一步', async ({ page }, info) => {
  const subjects = await login(page), ids = subjects.filter(s => /[丙丁]$/.test(s.name)).map(s => s.id);
  expect(ids).toHaveLength(2);
  await page.goto(`/payroll/monthly?month=2026-10&stage=prepare&subjectIds=${ids.join(',')}`); await settled(page);
  const guide = page.getByTestId('payroll-preparation-guide');
  const prepareStep = page.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: /准备资料/ });
  await expect(prepareStep).toHaveAttribute('aria-current', 'step');
  await expect(prepareStep).toHaveAttribute('data-status', 'complete');
  await expect(prepareStep.locator('.process-status')).toHaveText('已完成');
  await expect(prepareStep.locator('.process-status')).toHaveCSS('background-color', 'rgb(237, 248, 241)');
  await expect(guide).not.toContainText('无需重复');
  await expect(guide.locator('.company-status').getByText('待办', { exact: true })).toHaveCount(0);
  const flowHeading = page.getByTestId('payroll-flow-panel').getByRole('heading', { name: '办理流程', level: 2, exact: true }).locator('xpath=ancestor::header[1]');
  await expect(flowHeading.getByRole('button', { name: /下一步|查看工资总表/ })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: '显示已完成的事项' })).toHaveCount(0);
  for (const key of ['roster', 'standards', 'deductions', 'attendance']) {
    const item = guide.getByTestId(`preparation-step-${key}`);
    await expect(item.locator('.company-task')).toHaveCount(2);
    await expect(item.locator('.company-status').getByText('已完成', { exact: true })).toHaveCount(2);
    await expect(item.getByTestId('payroll-task-counts')).toContainText(/待办\s*0.*已完成\s*2/);
  }
  await expect(guide.getByText('保存草稿', { exact: false })).toHaveCount(0);
  await guide.getByTestId('preparation-step-roster').getByRole('button', { name: /办理说明/ }).click();
  const instructions = page.getByRole('dialog', { name: /核对发薪名单/ });
  await expect(instructions).toBeVisible();
  await expect(instructions.getByText(/保存草稿/).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('preparation-instructions.png'), animations: 'disabled' });
  await instructions.getByRole('button', { name: '关闭此对话框' }).click();
  await expect(instructions).toBeHidden();
  await page.getByTestId('payroll-flow-panel').getByRole('heading', { name: '办理流程', level: 2, exact: true }).hover();
  await page.screenshot({ path: info.outputPath('prepare-completed.png'), fullPage: true, animations: 'disabled' });
  const next = guide.getByRole('button', { name: /下一步.*工资总表/ });
  await expect(next).toHaveClass(/\bel-button--primary\b/);
  await next.scrollIntoViewIfNeeded();
  if (info.project.name === 'mobile') expect((await next.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: info.outputPath('prepare-next-step.png'), animations: 'disabled' });
  await next.click();
  await expect(page).toHaveURL(/stage=calculate/);
  expect(new URL(page.url()).searchParams.get('stage')).toBe('calculate');
  await expect(page.getByTestId('payroll-workspace-results')).toBeVisible();
});

test('同一步并排显示待办与已完成，公司事项全部可见', async ({ page }, info) => {
  const subjects = await login(page), ids = subjects.filter(subject => /[甲丙]$/.test(subject.name)).map(subject => subject.id);
  expect(ids).toHaveLength(2);
  await page.goto(`/payroll/monthly?month=2026-10&stage=calculate&subjectIds=${ids.join(',')}`);
  await settled(page);
  const calculationStep = page.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: /工资总表/ });
  await expect(calculationStep.locator('.process-status')).toHaveText('有待核对');
  await expect(calculationStep).toHaveAttribute('data-status', 'attention');
  await expect(calculationStep.locator('.process-status')).toHaveCSS('background-color', 'rgb(255, 241, 239)');
  const tasks = page.getByTestId('payroll-stage-tasks');
  await expect(tasks.locator('.stage-company')).toHaveCount(2);
  const affected = tasks.locator('.stage-company').filter({ hasText: '虚构·发薪公司甲' });
  await expect(affected).toContainText(/1\s*人待核对/);
  await expect(affected.getByRole('button', { name: '查看问题', exact: true })).toBeEnabled();
  await expect(tasks.getByRole('button', { name: '查看问题', exact: true })).toHaveCount(1);
  await expect(page.getByRole('checkbox', { name: '显示已完成的事项' })).toHaveCount(0);
  const counts = tasks.getByTestId('payroll-task-counts');
  const pending = counts.getByText('待办 1', { exact: true });
  const complete = counts.getByText('已完成 1', { exact: true });
  await expect(pending).toBeVisible();
  await expect(complete).toBeVisible();
  const [left, right] = await Promise.all([pending.boundingBox(), complete.boundingBox()]);
  expect(left).not.toBeNull();
  expect(right).not.toBeNull();
  expect(right!.x).toBeGreaterThanOrEqual(left!.x + left!.width);
  expect(Math.abs(right!.y - left!.y)).toBeLessThan(2);
  await tasks.getByRole('button', { name: /办理说明/ }).click();
  const instructions = page.getByRole('dialog', { name: /办理说明/ });
  await expect(instructions).toBeVisible();
  await expect(instructions.getByText(/完成标志/)).toBeVisible();
  await instructions.getByRole('button', { name: '关闭此对话框' }).click();
  await expect(instructions).toBeHidden();
  await expect(tasks.locator('.stage-company')).toHaveCount(2);
  const flow = page.getByTestId('payroll-flow-panel'), body = page.getByTestId('workspace-flow-body');
  const data = page.getByTestId('payroll-month-data');
  await expect(data.getByRole('heading', { level: 2, name: '本月工资总表', exact: true })).toBeVisible();
  const results = data.getByTestId('payroll-workspace-results'); await expect(results).toBeVisible();
  await expect(results).toHaveAttribute('aria-busy', 'false');
  const name = (await results.locator('[data-testid="workspace-payroll-row"]:visible').first().innerText()).split('\n')[0]!.trim();
  const search = results.getByRole('textbox', { name: '搜索工资人员' }), issues = results.getByRole('checkbox', { name: '只看待核对', exact: true });
  await search.fill(name);
  await expect.poll(() => new URL(page.url()).searchParams.get('payrollKeyword')).toBe(name);
  await expect(results).toHaveAttribute('aria-busy', 'false');
  await results.getByText('只看待核对', { exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('payrollIssues')).toBe('1');
  await expect(results).toHaveAttribute('aria-busy', 'false'); await expect(issues).toBeChecked();
  const originalURL = page.url();
  await flow.getByRole('button', { name: '收起事项', exact: true }).click();
  await expect(flow.getByRole('button', { name: '展开事项', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(body).toBeHidden(); await expect(tasks).toBeHidden();
  await expect(page.getByTestId('workspace-next-step')).toBeVisible();
  await expect(flow.getByRole('navigation', { name: '工资办理步骤' })).toBeVisible();
  await expect(flow.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: /核对结果/ })).toBeEnabled();
  await expect(results).toBeVisible(); await expect(search).toHaveValue(name); await expect(issues).toBeChecked();
  await expect(page).toHaveURL(originalURL);
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids));
  if (info.project.name === 'desktop') await page.screenshot({ path: info.outputPath('flow-collapsed.png'), fullPage: true, animations: 'disabled' });
  await flow.getByRole('button', { name: '展开事项', exact: true }).click();
  await expect(body).toBeVisible(); await expect(tasks.locator('.stage-company')).toHaveCount(2);
  await expect(search).toHaveValue(name); await expect(issues).toBeChecked(); await expect(page).toHaveURL(originalURL);
  await page.screenshot({ path: info.outputPath('paired-statuses.png'), fullPage: false, animations: 'disabled' });
});

test('单公司资料就绪只在清单底部提示，与下一步同区', async ({ page }, info) => {
  const subjects = await login(page);
  const company = subjects.find(subject => subject.name.endsWith('甲'));
  expect(company).toBeDefined();
  await page.goto(`/payroll/monthly?month=2026-10&stage=prepare&subjectId=${company!.id}`);
  await settled(page);
  const guide = page.getByTestId('payroll-preparation-guide');
  const nextStep = page.getByTestId('preparation-next-step');
  const prepareTab = page.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: /准备资料/ });
  await expect(prepareTab.locator('.process-status')).toHaveText('已就绪');
  await expect(guide.getByText('待税后核算', { exact: true })).toBeVisible();
  await expect(page.getByTestId('payroll-flow-panel').getByText(/资料已就绪/)).toHaveCount(1, { timeout: 3000 });
  await expect(nextStep.getByText(/资料已就绪/)).toBeVisible();
  await expect(nextStep).toContainText(/计算实发工资.*社保.*公积金.*个税/);
  await expect(nextStep).not.toContainText('累计期初');
  await expect(nextStep.getByRole('button', { name: /下一步.*工资总表/ })).toHaveClass(/\bel-button--primary\b/);
  const sections = guide.locator('.payroll-task-section');
  await expect(sections).toHaveCount(5);
  for (const [index, section] of (await sections.all()).entries()) await expectTaskSection(section, info.project.name === 'mobile', index + 1);
  const review = await guide.getByTestId('preparation-review').boundingBox();
  const footer = await nextStep.boundingBox();
  expect(footer!.y).toBeGreaterThanOrEqual(review!.y + review!.height);
  const flow = page.getByTestId('payroll-flow-panel'), data = page.getByTestId('payroll-month-data');
  const originalURL = page.url();
  await flow.getByRole('button', { name: '收起事项', exact: true }).click();
  await expect(page.getByTestId('workspace-flow-body')).toBeHidden(); await expect(nextStep).toBeVisible();
  await expect(nextStep.getByRole('button')).toBeEnabled();
  await data.getByRole('button', { name: '查看本月发薪名单', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: '本月发薪名单', exact: true });
  const roster = drawer.getByTestId('monthly-roster');
  await expect(roster).toHaveAttribute('aria-busy', 'false');
  await roster.locator('.roster-filter').nth(1).locator('.el-select__wrapper').click();
  const unfilteredRoster = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.ok() && url.pathname.endsWith('/payroll/monthly/roster')
      && url.searchParams.get('subjectId') === company!.id && !url.searchParams.has('status');
  });
  await page.getByRole('option', { name: '完整当月名单', exact: true }).click();
  await unfilteredRoster;
  await expect(roster).toHaveAttribute('aria-busy', 'false');
  await expect(roster.locator('.roster-filter').nth(1)).toContainText('完整当月名单');
  await drawer.getByRole('button', { name: '关闭此对话框' }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(originalURL);
  await flow.getByRole('heading', { name: '办理流程', exact: true }).hover();
  await flow.getByRole('button', { name: '展开事项', exact: true }).click();
  await expect(guide).toBeVisible();
  await expect(data.getByRole('button', { name: '查看本月发薪名单' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('prepare-one-company.png'), fullPage: true, animations: 'disabled' });
});

test('十一月未就绪的第二三四步保留禁用下一步和原因，第五步没有下一步', async ({ page }, info) => {
  const subjects = await login(page), company = subjects.find(subject => subject.name.endsWith('甲'));
  expect(company).toBeDefined();
  const cases = [
    { key: 'calculate', next: '下一步：核对结果', reason: /准备资料/ },
    { key: 'check', next: '下一步：工资审批', reason: /准备资料/ },
    { key: 'approve', next: '下一步：归档与发放', reason: /工资核算并提交审批/ },
  ];
  for (const item of cases) {
    await page.goto(`/payroll/monthly?month=2026-11&stage=${item.key}&subjectId=${company!.id}`); await settled(page);
    const footer = page.getByTestId('workspace-next-step');
    await expect(footer).toBeVisible();
    await expect(footer.getByRole('button', { name: item.next, exact: true })).toBeVisible();
    await expect(footer.getByRole('button', { name: item.next, exact: true })).toBeDisabled();
    await expect(footer.locator('p')).toContainText(item.reason);
    expect(new URL(page.url()).searchParams.get('subjectId')).toBe(company!.id);
    expect(new URL(page.url()).searchParams.get('stage')).toBe(item.key);
    expect(page.context().pages()).toHaveLength(1);
    if (item.key === 'approve' && info.project.name === 'desktop') await page.screenshot({ path: info.outputPath('approval-next.png'), fullPage: true, animations: 'disabled' });
  }
  await stage(page, '归档与发放');
  await expect(page.getByTestId('workspace-next-step')).toHaveCount(0);
});

test('五阶段内容独立，审批与归档不重复人员总表', async ({ page }, info) => {
  const subjects = await login(page), ids = subjects.filter(s => /[丙丁]$/.test(s.name)).map(s => s.id);
  await page.goto(`/payroll/monthly?month=2026-10&stage=calculate&subjectIds=${ids.join(',')}`); await settled(page);
  const section = page.getByTestId('payroll-stage-tasks').locator('.payroll-task-section');
  await expect(page.getByTestId('payroll-workspace-results')).toBeVisible();
  await expectStageHeading(section, '公司工资计算');
  await expectTaskSection(section, info.project.name === 'mobile');
  const tabsBefore = page.context().pages().length;
  const readyNext = page.getByTestId('workspace-next-step').getByRole('button', { name: '下一步：核对结果', exact: true });
  await expect(readyNext).toBeEnabled(); await readyNext.click(); await settled(page);
  expect(page.context().pages()).toHaveLength(tabsBefore);
  expect(new URL(page.url()).searchParams.get('stage')).toBe('check');
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids));
  await expect(page.getByTestId('payroll-workspace-results')).toBeVisible();
  await expectStageHeading(section, '公司对账与核对');
  await expectTaskSection(section, info.project.name === 'mobile');
  await expect(page.getByTestId('workspace-next-step')).toBeVisible();
  const approvalNext = page.getByTestId('workspace-next-step').getByRole('button', { name: '下一步：工资审批', exact: true });
  await expect(approvalNext).toBeEnabled();
  await approvalNext.click(); await settled(page);
  expect(new URL(page.url()).searchParams.get('stage')).toBe('approve');
  await expectStageHeading(section, '公司工资审批');
  await expect(section.locator('.stage-company-status')).toHaveText(['结果可查', '结果可查']);
  await expect(section).not.toContainText(/请联系经办人|已批准/);
  await expect(section.getByRole('button', { name: '查看发放进度', exact: true })).toHaveCount(2);
  await expectTaskSection(section, info.project.name === 'mobile');
  await expect(page.getByTestId('payroll-workspace-results')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('approval-tasks.png'), fullPage: true, animations: 'disabled' });
  const finishNext = page.getByTestId('workspace-next-step').getByRole('button', { name: '下一步：归档与发放', exact: true });
  await expect(finishNext).toBeEnabled();
  await finishNext.click(); await settled(page);
  expect(new URL(page.url()).searchParams.get('stage')).toBe('finish');
  await expect(page.getByTestId('workspace-next-step')).toHaveCount(0);
  await expectStageHeading(section, '公司结果办理');
  await expectTaskSection(section, info.project.name === 'mobile');
  await expect(page.getByTestId('payroll-workspace-results')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '查看发放进度', exact: true })).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('finish-tasks.png'), fullPage: true, animations: 'disabled' });
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids));
  const firstCompany = page.getByTestId('payroll-stage-tasks').locator('.stage-company').first();
  const subjectId = await firstCompany.getAttribute('data-company-id');
  const target = await openInNewTab(page, () => firstCompany.getByRole('button', { name: '查看发放进度', exact: true }).click());
  await expect(target).toHaveURL(/\/payroll\/results\/[^/?]+\?/);
  const targetQuery = new URL(target.url()).searchParams;
  expect(targetQuery.get('subjectId')).toBe(subjectId); expect(targetQuery.get('month')).toBe('2026-10');
  await expect(target.getByRole('heading', { name: '工资与付款记录', exact: true })).toBeVisible();
  await expect(target.getByRole('dialog', { name: '工资批次', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: /归档与发放/ })).toHaveAttribute('aria-current', 'step');
  await expect(page.getByTestId('payroll-workspace-results')).toHaveCount(0);
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids));
  await target.close();
  await page.goto(`/payroll/monthly?month=2026-11&stage=calculate&subjectIds=${ids.join(',')}`); await settled(page);
  await expect(page.getByTestId('workspace-next-step')).toBeVisible();
  await expect(page.getByTestId('workspace-next-step').getByRole('button', { name: '下一步：核对结果', exact: true })).toBeDisabled();
  await expect(page.getByTestId('workspace-next-step').locator('p')).toContainText('准备资料');
});
