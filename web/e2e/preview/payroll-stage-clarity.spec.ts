import { test, expect, type Page } from '@playwright/test';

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

test('准备页没有提前跳步按钮，清单明确本月需要本人办理的事项', async ({ page }, info) => {
  await login(page); await page.goto('/payroll/monthly?month=2026-11&stage=prepare'); await settled(page);
  await expect(page.locator('.workspace-section-heading').getByRole('button')).toHaveCount(0);
  const guide = page.getByTestId('payroll-preparation-guide'); await expect(guide).toBeVisible();
  await expect(guide.getByText(/需要你处理/).first()).toBeVisible();
  await expect(guide.getByRole('button', { name: /下一步/ })).toHaveCount(0);
  await guide.getByTestId('preparation-step-standards').getByRole('button', { expanded: false }).click();
  expect(new URL(page.url()).searchParams.get('stage')).toBe('prepare');
  await expect(page.getByTestId('payroll-workspace-results')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('prepare-needs-action.png'), fullPage: true, animations: 'disabled' });
});

test('两家公司准备已完成时明确无需重复填写，仅在清单末尾进入第二步', async ({ page }, info) => {
  const subjects = await login(page), ids = subjects.filter(s => /[丙丁]$/.test(s.name)).map(s => s.id);
  expect(ids).toHaveLength(2);
  await page.goto(`/payroll/monthly?month=2026-10&stage=prepare&subjectIds=${ids.join(',')}`); await settled(page);
  const guide = page.getByTestId('payroll-preparation-guide');
  await expect(guide.getByText(/无需重复/).first()).toBeVisible();
  await expect(guide.getByText('需要你处理', { exact: true })).toHaveCount(0);
  await expect(page.locator('.workspace-section-heading').getByRole('button')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('prepare-completed.png'), fullPage: true, animations: 'disabled' });
  const next = guide.getByRole('button', { name: /下一步.*工资总表/ });
  await expect(next).toBeVisible(); await next.click();
  await expect(page).toHaveURL(/stage=calculate/);
  expect(new URL(page.url()).searchParams.get('stage')).toBe('calculate');
  await expect(page.getByTestId('payroll-workspace-results')).toBeVisible();
});

test('五阶段内容独立，审批与归档不重复人员总表', async ({ page }, info) => {
  const subjects = await login(page), ids = subjects.filter(s => /[丙丁]$/.test(s.name)).map(s => s.id);
  await page.goto(`/payroll/monthly?month=2026-10&stage=calculate&subjectIds=${ids.join(',')}`); await settled(page);
  await expect(page.getByTestId('payroll-workspace-results')).toBeVisible();
  await expect(page.getByTestId('payroll-stage-tasks')).toBeVisible();
  await stage(page, '核对结果');
  await expect(page.getByTestId('payroll-workspace-results')).toBeVisible();
  await stage(page, '工资审批');
  await expect(page.getByTestId('payroll-stage-tasks')).toBeVisible();
  await expect(page.getByTestId('payroll-workspace-results')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('approval-tasks.png'), fullPage: true, animations: 'disabled' });
  await stage(page, '归档与发放');
  await expect(page.getByTestId('payroll-stage-tasks')).toBeVisible();
  await expect(page.getByTestId('payroll-workspace-results')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '办理工资结果', exact: true })).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('finish-tasks.png'), fullPage: true, animations: 'disabled' });
  expect(new Set(new URL(page.url()).searchParams.get('subjectIds')!.split(','))).toEqual(new Set(ids));
});
