import { expect, test, type Page } from '@playwright/test';

const companyA = '薪酬隔离甲公司（虚构）';
const companyB = '薪酬隔离乙公司（虚构）';

async function login(page: Page, account: 'ADMIN' | 'VP001' | 'EMP004') {
  await page.goto('/login');
  await page.getByTestId('preview-account').click();
  await page.getByRole('option').filter({ hasText: `(${account})` }).click();
  await page.getByTestId('preview-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test('系统管理员先核对公司分工，再展开人员授权', async ({ page }, testInfo) => {
  await login(page, 'ADMIN');
  await page.goto('/system/payroll-grants');
  const search = page.getByPlaceholder('姓名 / 工号 / 公司');
  await search.fill('薪酬隔离');
  const companies = page.locator('[data-testid="payroll-company"]:visible');
  const groupA = companies.filter({ hasText: companyA });
  await expect(groupA).toHaveCount(1);
  await expect(companies.filter({ hasText: companyB })).toHaveCount(1);
  await expect(groupA.getByTestId('company-approver')).not.toHaveText('未授权');
  const expand = groupA.getByRole('button', { name: '展开详情' });
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('[data-testid="payroll-grant-details"]:visible')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('company-overview.png') });
  if (testInfo.project.name === 'desktop') {
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(groupA).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('company-overview-1024.png') });
  }

  await expand.click();
  const details = page.locator('[data-testid="payroll-grant-details"]:visible');
  await expect(details).toContainText('HR001');
  await expect(details).toContainText('考勤封账');
  await expect(groupA.getByRole('button', { name: '收起详情' })).toHaveAttribute('aria-expanded', 'true');
  const approverSummary = await groupA.getByTestId('company-approver').innerText();
  await search.fill('HR001');
  await expect(groupA.getByTestId('company-approver')).toHaveText(approverSummary);
  await expect(details).not.toContainText('VP001');
  await details.getByRole('button', { name: '记录', exact: true }).first().click();
  await expect(page.getByRole('dialog', { name: '授权记录' })).toContainText(companyA);
});

test('审批人可核对本人公司与权限，并与管理员授权页隔离', async ({ page }, testInfo) => {
  await login(page, 'VP001');
  const adminRequests: string[] = [];
  page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/v1/payroll/grants')) adminRequests.push(req.method()); });
  await page.getByTestId('nav-module-compensation').click();
  const accessResponse = page.waitForResponse(resp => new URL(resp.url()).pathname === '/api/v1/payroll/access' && resp.ok());
  await page.getByRole('button', { name: '我的薪酬权限', exact: true }).click();
  await expect(page).toHaveURL(/\/payroll\/my-access$/);
  const own = page.getByTestId('my-payroll-access');
  const { data: access } = await (await accessResponse).json();
  const visibleSubjects = own.locator('[data-testid="my-payroll-subject"]:visible');
  await expect(visibleSubjects).toHaveCount(access.subjects.length);
  for (const company of access.subjects) await expect(visibleSubjects.filter({ hasText: company.name })).toHaveCount(1);
  await expect(visibleSubjects.filter({ hasText: companyA })).toContainText('工资审批');
  await expect(own.getByRole('button', { name: /新增授权|调整|撤销/ })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('my-payroll-permissions.png') });
  await page.goto('/system/payroll-grants');
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(adminRequests).toEqual([]);
});

test('无薪酬授权的员工不能直接访问本人权限页', async ({ page }) => {
  await login(page, 'EMP004');
  await page.goto('/payroll/my-access');
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('my-payroll-access')).toHaveCount(0);
});
