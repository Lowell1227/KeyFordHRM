import { expect, test, type Page } from '@playwright/test';

async function login(page: Page, account: 'HR001' | 'ADMIN' | 'VP001') {
  await page.goto('/login');
  await page.getByTestId('preview-account').click();
  await page.getByRole('option').filter({ hasText: `(${account})` }).click();
  await page.getByTestId('preview-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test('薪酬经办能从固定预览进入真实核算页', async ({ page }) => {
  await login(page, 'HR001');
  await page.getByTestId('nav-module-compensation').click();
  const menu = page.locator('.menu-panel');
  await expect(menu.getByRole('button')).toHaveText([
    '月度工资', '考勤管理', /月度排班\s*新/, '考勤核对', '基础资料', '工资记录', '我的薪酬权限',
  ]);
  const settings = menu.getByRole('button', { name: '基础资料', exact: true });
  const records = menu.getByRole('button', { name: '工资记录', exact: true });
  await expect(settings).toHaveAttribute('aria-expanded', 'false');
  await expect(records).toHaveAttribute('aria-expanded', 'false');
  await records.click();
  await menu.getByRole('button', { name: '工资计算记录', exact: true }).click();
  await expect(page).toHaveURL(/\/payroll\/batches/);
  await expect(page.getByTestId('app-route-title')).toHaveText('工资计算记录');
  await settings.click();
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('button', { name: '工资资料', exact: true })).toBeVisible();
  await expect(menu.getByRole('button', { name: '社保、公积金与个税', exact: true })).toBeVisible();
  await expect(menu.getByRole('button', { name: '资料审核', exact: true })).toBeVisible();
  await page.reload();
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await settings.click();
  await page.goto('/payroll/standards');
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('button', { name: '工资资料', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('审批和结果角色按办理顺序显示可用入口', async ({ page }) => {
  await login(page, 'VP001');
  await page.getByTestId('nav-module-compensation').click();
  const menu = page.locator('.menu-panel');
  await expect(menu.getByRole('button')).toHaveText([
    '月度工资', '工资审批', '工资记录', '我的薪酬权限',
  ]);
  await menu.getByRole('button', { name: '工资记录', exact: true }).click();
  await expect(menu.getByRole('button', { name: '工资与付款记录', exact: true })).toBeVisible();
});

test('薪酬启用时，无薪酬授权的管理员看概览和配置入口', async ({ page }) => {
  await login(page, 'ADMIN');
  await page.getByTestId('nav-module-compensation').click();
  await expect(page).toHaveURL(/\/compensation$/);
  await expect(page.getByTestId('app-route-title')).toHaveText('薪酬概览');
  const overview = page.getByTestId('compensation-overview');
  await expect(overview.getByText('薪酬模块已启用', { exact: true })).toBeVisible();
  await expect(overview.getByRole('link', { name: '查看启用与授权' })).toHaveAttribute('href', /\/system\/configurations\/payroll-access/);
  await expect(page.getByTestId('module-status-compensation')).toHaveCount(0);
  await expect(page.locator('.menu-panel').getByText('工资计算记录', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
});
