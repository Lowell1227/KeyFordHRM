import { expect, test, type Page } from '@playwright/test';

async function login(page: Page, id: string) {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity).toMatchObject({ database: 'hrm_payroll_gaps_20261211', domain: 'validation', companyCount: 5 });
  await page.goto('/login');
  await page.getByTestId('preview-account').click();
  await page.getByRole('option', { name: new RegExp(id + '\\)$') }).click();
  await page.getByTestId('preview-login').click();
  await page.waitForURL('**/dashboard');
}

const headers = (page: Page) => page.evaluate(() => ({ authorization: 'Bearer ' + localStorage.getItem('token') }));

test('特殊计薪方案仅作草稿，修正必填错误后保存、核对覆盖日期并作废', async ({ page }, info) => {
  await login(page, 'HR001');
  const fixture = (await (await page.request.get('/api/v1/__payroll-gaps/fixture', { headers: await headers(page) })).json()).data;
  expect(fixture.fictional).toBe(true);
  const subjectId = fixture.subjects[4].id;
  const month = '2026-10';
  const title = '虚构范围核对-' + info.project.name + Date.now();
  await page.goto('/payroll/special-plans?month=' + month + '&subjectId=' + subjectId);
  await page.getByRole('button', { name: '新增草稿' }).click();
  const drawer = page.getByTestId('business-detail-drawer');
  const save = drawer.getByRole('button', { name: '保存草稿' });
  await save.click();
  await expect(drawer).toContainText('请填写方案名称');
  await drawer.getByPlaceholder('填写方案名称').fill(title);
  await drawer.getByRole('button', { name: '预览匹配' }).click();
  await expect(drawer).toContainText('本月覆盖 1 人');
  await expect(drawer).toContainText('10-01');
  await save.click();
  await expect(drawer).toBeHidden();
  const record = page.locator('tr:visible,article.mobile-result-card:visible').filter({ hasText: title });
  await expect(record).toBeVisible();
  await page.getByRole('button', { name: '新增草稿' }).click();
  await drawer.getByText('员工', { exact: true }).click();
  await drawer.locator('.el-select').click();
  await page.getByRole('option', { name: /PAY-ARCHIVE-5/ }).click();
  await drawer.getByRole('button', { name: '预览匹配' }).click();
  await expect(drawer).toContainText('可能冲突 1 人');
  await expect(drawer).toContainText(title);
  await drawer.getByRole('button', { name: '关闭', exact: true }).last().click();
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(drawer).toBeHidden();
  await record.getByRole('button', { name: '查看和编辑' }).click();
  await drawer.getByPlaceholder('填写待人事确认的事项').fill('待核实适用范围');
  await save.click();
  await expect(drawer).toBeHidden();
  await record.getByRole('button', { name: '查看和编辑' }).click();
  await expect(drawer).toContainText('第 2 版');
  await drawer.getByRole('button', { name: '作废草稿' }).click();
  await page.getByRole('button', { name: '确定作废' }).click();
  await expect(drawer).toBeHidden();
  await expect(record).toContainText('已作废');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(() => localStorage.clear());
  await login(page, 'EMP002');
  const forbidden = await page.request.get('/api/v1/payroll/special-plans', { params: { subjectId, month }, headers: await headers(page) });
  expect(forbidden.status()).toBe(403);
});
