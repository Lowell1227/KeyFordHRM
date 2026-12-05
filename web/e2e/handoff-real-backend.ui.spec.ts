import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.skip(!process.env.HRM_HANDOFF_FIXTURE, 'Explicit owned fictional fixture required');
const fixture = process.env.HRM_HANDOFF_FIXTURE ? JSON.parse(readFileSync(process.env.HRM_HANDOFF_FIXTURE, 'utf8')) : {};
async function login(page: Page, role: string) {
  await page.addInitScript(token => {
    localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + 600000));
  }, fixture.identities[role].token);
}
for (const width of [1440, 1024, 390]) {
  for (const role of ['employee', 'manager']) {
    test(`real ${role} ${width}: cancel preserves input; save and return keeps original context`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 }); await login(page, role);
      const periodId = fixture.periods[role === 'employee' ? 'self_eval' : 'manager_scoring'];
      const path = `/tasks/${fixture.taskId}/periods/${periodId}`;
      await page.goto('/dashboard'); await page.goto(path);
      const input = page.getByPlaceholder(role === 'employee' ? '简要说明本月进展和结果' : '填写评价依据或反馈建议', { exact: true });
      const content = `虚构${role}-${width}保存内容`;
      await input.fill(content);
      const back = page.getByRole('button', { name: role === 'employee' ? '返回绩效任务' : '返回直属上级评分', exact: true });
      await back.click();
      const dialog = page.getByRole('dialog', { name: '放弃未保存修改？', exact: true });
      await expect(dialog).toBeVisible(); await dialog.getByRole('button', { name: '继续编辑', exact: true }).click();
      await expect(input).toHaveValue(content); await expect(page).toHaveURL(new RegExp(`${periodId}$`));
      await page.getByRole('button', { name: '保存草稿', exact: true }).click();
      await expect(page.getByText(role === 'employee' ? '草稿已保存' : '直属上级评分草稿已保存', { exact: true })).toBeVisible();
      const response = await page.request.get(`/api/v1/assessment-periods/${periodId}/review`, { headers: { Authorization: `Bearer ${fixture.identities[role].token}` } });
      expect(response.status()).toBe(200);
      const saved = (await response.json()).data;
      expect(saved.indicators[0][role === 'employee' ? 'employeeComment' : 'managerComment']).toBe(content);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: `../test-results/handoff-correctness/real-${role}-${width}.png`, fullPage: true });
      await back.click(); await expect(page).toHaveURL(/\/tasks\?/);
      if (role === 'manager') { expect(new URL(page.url()).searchParams.get('stage')).toBe('manager-eval'); expect(new URL(page.url()).searchParams.get('cycleId')).toBe(fixture.cycleId); }
      await expect(dialog).not.toBeVisible();
    });
  }
  test(`real recruitment ${width}: closing A clears URL and list B survives reload`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await login(page, 'editor');
    await page.goto(`/recruitment/intakes?intakeId=${fixture.intakes[0]}&state=awaiting_resume`);
    const drawer = page.getByRole('dialog').filter({ has: page.getByRole('region', { name: '收件摘要', exact: true }) });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: '关闭', exact: true }).last().click();
    await expect(drawer).not.toBeVisible(); expect(new URL(page.url()).searchParams.has('intakeId')).toBe(false);
    await page.reload(); await expect(drawer).not.toBeVisible();
    const row = page.locator(width === 390 ? '.mobile-result-card' : 'tbody tr').filter({ hasText: '虚构收件B' });
    await row.getByRole('button', { name: '补充简历', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`intakeId=${fixture.intakes[1]}`));
    await page.reload(); await expect(drawer).toBeVisible();
    await expect.poll(() => drawer.locator('input').evaluateAll(inputs => inputs.some(input => (input as HTMLInputElement).value === '虚构收件B'))).toBe(true);
    expect(new URL(page.url()).searchParams.get('state')).toBe('awaiting_resume');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: `../test-results/handoff-correctness/real-intake-${width}.png`, fullPage: true });
  });
  test(`real stranger ${width}: denied period never mounts editable form`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await login(page, 'stranger');
    const result = await page.request.get(`/api/v1/assessment-periods/${fixture.periods.self_eval}/review`, { headers: { Authorization: `Bearer ${fixture.identities.stranger.token}` } });
    expect(result.status()).toBe(403);
    await page.goto(`/tasks/${fixture.taskId}/periods/${fixture.periods.self_eval}`);
    await expect(page.getByTestId('period-review-entry-error')).toBeVisible();
    await expect(page.getByPlaceholder('简要说明本月进展和结果', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '重试读取本期月评', exact: true })).toHaveCount(0);
  });
}

for (const width of [1440, 390]) test(`real personnel ${width}: another reviewer already handled one batch item`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 }); await login(page, 'reviewer');
  const editorHeaders = { Authorization: `Bearer ${fixture.identities.editor.token}` };
  const reviewerHeaders = { Authorization: `Bearer ${fixture.identities.reviewer.token}` };
  const names = [`虚构批审${width}-A-${Date.now()}`, `虚构批审${width}-B-${Date.now()}`];
  const ids: string[] = [];
  for (const name of names) {
    const result = await page.request.post('/api/v1/departments', { headers: editorHeaders, data: { name, company: 'fuede' } });
    expect(result.status()).toBe(201); ids.push((await result.json()).data.id);
  }
  await page.goto('/entry-exit?tab=reviews&category=department');
  const workspace = page.locator('.pending-review-workspace');
  const list = workspace.locator(width === 390 ? '.mobile-result-list:visible' : '.desktop-result-table:visible');
  const row = (name: string) => list.locator(width === 390 ? '.mobile-result-card' : 'tbody tr').filter({ hasText: name });
  for (const name of names) await expect(row(name)).toBeVisible();
  const handled = await page.request.post(`/api/v1/departments/change-requests/${ids[0]}/approve`, { headers: reviewerHeaders });
  expect(handled.status()).toBe(201);
  const denied = await page.request.post(`/api/v1/departments/change-requests/${ids[1]}/approve`, { headers: { Authorization: `Bearer ${fixture.identities.stranger.token}` } });
  expect(denied.status()).toBe(403);
  for (const name of names) await row(name).locator('label.el-checkbox').click();
  await workspace.getByRole('button', { name: /^批量通过/ }).click();
  await expect(page.getByTestId('department-review-results')).toContainText('成功 1 项；失败 1 项');
  for (const name of names) await expect(row(name)).toHaveCount(0);
  const current = await page.request.get('/api/v1/departments/change-requests?status=approved&pageSize=100', { headers: reviewerHeaders });
  expect(current.status()).toBe(200);
  const approved = (await current.json()).data.items;
  for (const id of ids) expect(approved.filter((item: { id: string }) => item.id === id)).toHaveLength(1);
  await page.screenshot({ path: `../test-results/handoff-correctness/real-batch-${width}.png`, fullPage: true });
});

for (const width of [1440, 390]) test(`real task list ${width}: cancelling leave does not disable subsequent team filtering`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 }); await login(page, 'manager');
  await page.goto(`/tasks?scope=team&stage=manager-eval&cycleId=${fixture.cycleId}&taskId=${fixture.taskId}&periodId=${fixture.periods.manager_scoring}`);
  const input = page.getByPlaceholder('填写评价依据或反馈建议', { exact: true });
  await input.fill('虚构列表取消后仍可筛选'); const original = page.url();
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '放弃未保存修改？', exact: true });
  await dialog.getByRole('button', { name: '继续编辑', exact: true }).click();
  await expect(page).toHaveURL(original); await expect(input).toHaveValue('虚构列表取消后仍可筛选');
  await page.getByTestId('team-task-workspace-back').click();
  await dialog.getByRole('button', { name: '放弃修改', exact: true }).click();
  const refreshed = page.waitForResponse(response => response.request().method() === 'GET' && response.url().includes('/tasks/team') && new URL(response.url()).searchParams.get('stageState') === 'completed');
  await page.getByTestId('team-count-completed').click();
  expect((await refreshed).status()).toBe(200);
  await expect(page.getByTestId('team-count-completed')).toHaveAttribute('aria-pressed', 'true');
});

for (const width of [1440, 390]) test(`real browser back manager ${width}: cancel preserves the current monthly draft`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 }); await login(page, 'manager');
  await page.goto(`/tasks?scope=team&stage=manager-eval&cycleId=${fixture.cycleId}`);
  await page.getByTestId('team-task-list').getByRole('button', { name: /虚构employee$/ }).click();
  const input = page.getByPlaceholder('填写评价依据或反馈建议', { exact: true });
  await input.fill('虚构真实浏览器返回前未保存');
  const original = page.url();
  await page.evaluate(() => history.back());
  const dialog = page.getByRole('dialog', { name: '放弃未保存修改？', exact: true });
  await dialog.getByRole('button', { name: '继续编辑', exact: true }).click();
  await expect(page).toHaveURL(original);
  await expect(input).toHaveValue('虚构真实浏览器返回前未保存');
});
