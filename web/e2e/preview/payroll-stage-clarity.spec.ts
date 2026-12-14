import { test, expect, type Locator, type Page } from '@playwright/test';

async function login(page: Page) {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity.task).toBe('payroll-readiness-gaps-20261211');
  expect(identity.database).toBe('hrm_payroll_gaps_20261211');
  const response = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo: 'HR001' } });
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
async function settled(page: Page) {
  await expect(page.getByTestId('payroll-workspace')).toHaveAttribute('aria-busy', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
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

async function expectTaskSection(section: Locator, mobile: boolean) {
  const heading = section.locator('.payroll-task-heading');
  await expect(heading.getByRole('heading', { level: 3 })).toBeVisible();
  const guide = heading.getByRole('button', { name: /办理说明/ });
  await expect(guide).toBeVisible();
  const columns = section.locator('.payroll-task-columns');
  const row = section.locator('.payroll-task-row').first();
  await expect(row).toBeVisible();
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
  await expect(heading.getByRole('heading', { level: 3 })).toHaveText(title);
  await expect(section.locator('.stage-company-count')).toHaveText('2 家公司');
  await expect(heading).not.toContainText(/按授权查看\s*\d+\s*家/);
}

test('准备页没有提前跳步按钮，清单明确本月需要本人办理的事项', async ({ page }, info) => {
  await login(page); await page.goto('/payroll/monthly?month=2026-11&stage=prepare'); await settled(page);
  await expect(page.locator('.workspace-section-heading').getByRole('button')).toHaveCount(0);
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
  await expect(page.locator('.workspace-section-heading').getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: '显示已完成的事项' })).toHaveCount(0);
  for (const key of ['roster', 'standards', 'deductions', 'attendance']) {
    const item = guide.getByTestId(`preparation-step-${key}`);
    await expect(item.locator('.company-task')).toHaveCount(2);
    await expect(item.locator('.company-status').getByText('已完成', { exact: true })).toHaveCount(2);
    await expect(item.getByTestId('payroll-task-counts')).toContainText(/待办\s*0.*已完成\s*2/);
  }
  await expect(guide.getByText('保存草稿', { exact: false })).toHaveCount(0);
  await guide.getByTestId('preparation-step-roster').getByRole('button', { name: /办理说明/ }).click();
  const instructions = page.getByRole('dialog', { name: /工资规则与发薪名单/ });
  await expect(instructions).toBeVisible();
  await expect(instructions.getByText(/保存草稿/).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('preparation-instructions.png'), animations: 'disabled' });
  await instructions.getByRole('button', { name: '关闭此对话框' }).click();
  await expect(instructions).toBeHidden();
  await page.getByRole('heading', { name: '准备资料', exact: true }).hover();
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
  await expect(calculationStep).toHaveAttribute('data-status', 'pending');
  await expect(calculationStep.locator('.process-status')).toHaveText('待办');
  await expect(calculationStep.locator('.process-status')).toHaveCSS('background-color', 'rgb(255, 246, 229)');
  const tasks = page.getByTestId('payroll-stage-tasks');
  await expect(tasks.locator('.stage-company')).toHaveCount(2);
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
  await page.screenshot({ path: info.outputPath('paired-statuses.png'), fullPage: false, animations: 'disabled' });
});

test('单公司资料就绪只在清单底部提示，与下一步同区', async ({ page }, info) => {
  const subjects = await login(page);
  const company = subjects.find(subject => subject.name.endsWith('甲'));
  expect(company).toBeDefined();
  await page.goto(`/payroll/monthly?month=2026-10&stage=prepare&subjectId=${company!.id}`);
  await settled(page);
  const guide = page.getByTestId('payroll-preparation-guide');
  const nextStep = guide.getByTestId('preparation-next-step');
  const prepareTab = page.getByRole('navigation', { name: '工资办理步骤' }).getByRole('button', { name: /准备资料/ });
  await expect(prepareTab.locator('.process-status')).toHaveText('已就绪');
  await expect(guide.getByText('待税后核算', { exact: true })).toBeVisible();
  await expect(guide.getByText(/资料已就绪/)).toHaveCount(1, { timeout: 3000 });
  await expect(nextStep.getByText(/资料已就绪/)).toBeVisible();
  await expect(nextStep).toContainText(/计算实发工资.*社保.*公积金.*个税/);
  await expect(nextStep).not.toContainText('累计期初');
  await expect(nextStep.getByRole('button', { name: /下一步.*工资总表/ })).toHaveClass(/\bel-button--primary\b/);
  const sections = guide.locator('.payroll-task-section');
  await expect(sections).toHaveCount(5);
  for (const section of await sections.all()) await expectTaskSection(section, info.project.name === 'mobile');
  const review = await guide.getByTestId('preparation-review').boundingBox();
  const footer = await nextStep.boundingBox();
  expect(footer!.y).toBeGreaterThanOrEqual(review!.y + review!.height);
  await page.screenshot({ path: info.outputPath('prepare-one-company.png'), fullPage: true, animations: 'disabled' });
});

test('十一月未就绪的第二三四步保留禁用下一步和原因，第五步没有下一步', async ({ page }, info) => {
  const subjects = await login(page), company = subjects.find(subject => subject.name.endsWith('甲'));
  expect(company).toBeDefined();
  const cases = [
    { key: 'calculate', next: '下一步：核对结果', reason: /完成工资核算后/ },
    { key: 'check', next: '下一步：工资审批', reason: /先完成.*工资核算/ },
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
  await expect(page.getByTestId('workspace-next-step').getByRole('button', { name: '下一步：工资审批', exact: true })).toBeDisabled();
  await expect(page.getByTestId('workspace-next-step').locator('p')).toContainText('当前没有可查看的工资审批记录。');
  await stage(page, '工资审批');
  await expectStageHeading(section, '公司工资审批');
  await expectTaskSection(section, info.project.name === 'mobile');
  await expect(page.getByTestId('payroll-workspace-results')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('approval-tasks.png'), fullPage: true, animations: 'disabled' });
  await stage(page, '归档与发放');
  await expect(page.getByTestId('workspace-next-step')).toHaveCount(0);
  await expectStageHeading(section, '公司结果办理');
  await expectTaskSection(section, info.project.name === 'mobile');
  await expect(page.getByTestId('payroll-workspace-results')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '办理结果', exact: true })).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('finish-tasks.png'), fullPage: true, animations: 'disabled' });
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids));
  const firstCompany = page.getByTestId('payroll-stage-tasks').locator('.stage-company').first();
  const subjectId = await firstCompany.getAttribute('data-company-id');
  const target = await openInNewTab(page, () => firstCompany.getByRole('button', { name: '办理结果', exact: true }).click());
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
  await expect(page.getByTestId('workspace-next-step').locator('p')).toContainText(/核算|计算|版本|工资/);
});
