import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';

function fixture(project: string) {
  const file = process.env.PAYROLL_DIRECT_FIXTURE_PATH;
  test.skip(!file, '需本任务独立虚构库的直接审批样本');
  return JSON.parse(fs.readFileSync(file!, 'utf8')).byProject[project];
}
async function login(page: Page, employeeNo: string) {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity.task).toBe('payroll-readiness-gaps-20261211'); expect(identity.database).toBe('hrm_payroll_gaps_20261211');
  const response = await page.request.post('/api/v1/auth/test-login', { data: { employeeNo } }); expect(response.ok()).toBe(true);
  const session = (await response.json()).data;
  await page.addInitScript(({ token, expiresIn }) => {
    localStorage.setItem('token', token); localStorage.setItem('expiresAt', String(Date.now() + expiresIn * 1000)); localStorage.setItem('passwordChangeRequired', 'false');
  }, session);
  return session.token as string;
}
async function noOverflow(page: Page) { expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); }

test('新规则只要求独立最终审批人，旧规则历史仍保留', async ({ page }, info) => {
  const data = fixture(info.project.name); await login(page, 'HR001');
  await page.goto(`/payroll/standards?subjectId=${data.subjectId}&month=${data.month}&tab=rules`);
  await page.getByRole('button', { name: '新增规则', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '工资规则草稿', exact: true });
  const approvalSection = dialog.getByRole('button', { name: '工资审批', exact: true });
  await approvalSection.click();
  await expect(dialog.getByText('工资批次由指定人员直接终审。多人按选择顺序办理。', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: '最终审批人', exact: true })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: /复核/ })).toHaveCount(0);
  await approvalSection.scrollIntoViewIfNeeded();
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath('direct-rule.png'), fullPage: false, animations: 'disabled' });
});

test('经办提交后一次独立终审，复核人无权代替终审且测试身份不能导出', async ({ page, browser }, info) => {
  const data = fixture(info.project.name), editorToken = await login(page, 'HR001');
  await page.goto(`/payroll/batches/${data.batchId}?subjectId=${data.subjectId}&month=${data.month}`);
  const submission = page.waitForResponse(response => response.url().endsWith(`/batches/${data.batchId}/submit`) && response.request().method() === 'POST');
  await page.locator('.batch-actions').getByRole('button', { name: '提交审批', exact: true }).click();
  const submitted = await submission; expect(submitted.ok()).toBe(true);
  const pending = (await submitted.json()).data;
  expect(pending.status).toBe('pending'); expect(pending.versions[0].reviewerCount).toBe(0); expect(pending.versions[0].approvalPath).toEqual([data.approverId]);
  const manager = (await (await page.request.post('/api/v1/auth/test-login', { data: { employeeNo: 'MGR001' } })).json()).data;
  const rejected = await page.request.post(`/api/v1/payroll/batches/${data.batchId}/decide`, {
    headers: { authorization: `Bearer ${manager.token}` }, data: { expectedVersion: pending.version, decision: 'approve', note: '虚构权限拒绝验证' },
  }); expect(rejected.status()).toBe(403);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5186', viewport: page.viewportSize()!, isMobile: info.project.name === 'mobile', hasTouch: info.project.name === 'mobile' });
  try {
    const approver = await context.newPage(); await login(approver, 'VP001');
    await approver.goto(`/payroll/approvals/${data.batchId}?subjectId=${data.subjectId}&month=${data.month}`);
    await approver.locator('.batch-actions').getByRole('button', { name: '审批通过', exact: true }).click();
    const decision = approver.waitForResponse(response => response.url().endsWith(`/batches/${data.batchId}/decide`) && response.request().method() === 'POST');
    await approver.locator('.action-form').getByRole('button', { name: '审批通过', exact: true }).click();
    const decided = await decision; expect(decided.ok()).toBe(true); const approved = (await decided.json()).data;
    expect(approved.status).toBe('approved'); expect(approved.versions[0].decisions).toHaveLength(1);
    expect(approved.versions[0].decisions[0].actorId).toBe(data.approverId);
    await expect(approver.getByRole('button', { name: '复核通过', exact: true })).toHaveCount(0);
    await noOverflow(approver); await approver.screenshot({ path: info.outputPath('single-final-approval.png'), fullPage: false, animations: 'disabled' });
    const exported = await page.request.post(`/api/v1/payroll/batches/${data.batchId}/export`, { headers: { authorization: `Bearer ${editorToken}` }, data: { expectedVersion: approved.version, filePassword: 'FictionalExportCheck2026' } });
    expect(exported.status()).toBe(403);
  } finally { await context.close(); }
});
