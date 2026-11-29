import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const privateFile = process.env.HRM_PAYROLL_OCTOBER_FIXTURE!;
const master = () => JSON.parse(readFileSync(privateFile, 'utf8'));
async function control(op: string, body = {}) {
  const response = await fetch(`http://127.0.0.1:5174/__readiness-ui/${op}`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-readiness-ui-run': master().controlToken }, body: JSON.stringify(body) });
  expect(response.status).toBe(200); return response.json();
}
async function api(page: Page, path: string, body?: unknown) {
  return page.evaluate(async ({ path, body }) => {
    const result = await fetch(`/api/v1/${path}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: result.status, body: await result.json() };
  }, { path, body });
}
async function posted(page: Page, suffix: string, act: () => Promise<unknown>, expected = 201) {
  const pending = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(suffix));
  await act(); const response = await pending; expect(response.status()).toBe(expected); return (await response.json()).data;
}
async function login(page: Page, fixture: any, role: string) {
  await page.goto('/login'); await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto('/login'); await page.getByTestId('password-login-toggle').click();
  await page.getByTestId('login-employee-no').fill(fixture.credentials[role].employeeNo);
  await page.getByTestId('login-password').fill(fixture.credentials[role].password);
  await page.getByTestId('login-submit').click(); await expect(page).toHaveURL(/\/dashboard/);
}

test('actual PostgreSQL October reconciliation preserves evidence, independent review, and no payment/export side effects', async ({ page }, info) => {
  const fixture = await control('create');
  expect(fixture.fictional).toBe(true);
  expect(fixture.attendanceEvidence).toEqual({ total: 47, partialCompleted: 46, partialPending: 1, retryCalls: 1, complete: true, incompleteSealRejected: true });
  const query = `?subjectId=${fixture.subjectId}&month=2026-10`;
  const drawer = page.getByRole('dialog', { name: '首月签收', exact: true });
  const comparisonPath = `payroll/readiness/requests/comparison/${fixture.batchId}`;
  await login(page, fixture, 'hr');
  const initial = await api(page, comparisonPath); expect(initial.status).toBe(200);
  expect(initial.body.data.summary).toMatchObject({ missing: 2, ready: false, revision: 0 });
  const denied = await api(page, `payroll/batches/${fixture.batchId}/export`, { expectedVersion: fixture.batchVersion, filePassword: crypto.randomUUID() });
  expect(denied.status).toBe(403);
  await page.goto(`/payroll/batches${query}&readiness=list`);
  await drawer.getByRole('button', { name: '提交对账签收', exact: true }).click();
  await drawer.locator('.readiness-form .el-select__wrapper').click();
  await page.getByRole('option').filter({ hasText: '2026-10' }).click();
  await expect(drawer.getByRole('button', { name: '提交签收', exact: true })).toBeDisabled();
  await drawer.locator('.readiness-form .el-date-editor input').fill('2026-11');
  await drawer.locator('.readiness-form .el-date-editor input').press('Tab');
  await drawer.getByLabel('核对依据', { exact: true }).fill('Fictional October reconciled voucher register');
  const editor = drawer.getByRole('region', { name: '逐人历史实付对账' });
  await expect(editor).toContainText('待补 2');
  const net = initial.body.data.netSnapshot.rows;
  for (let i = 0; i < net.length; i++) {
    const person = editor.locator('details').nth(i);
    await person.locator('summary').click();
    await person.getByText('已有财务确认的实际发放记录', { exact: true }).click();
    await person.getByLabel('实际发放日期', { exact: true }).fill(fixture.payDate);
    await person.getByLabel('实际发放日期', { exact: true }).press('Tab');
    await person.getByLabel('实际发放金额', { exact: true }).fill(net[i].result.net);
    await person.getByLabel('凭证引用', { exact: true }).fill(`Fictional bank voucher ${i + 1}`);
    for (const [key, label] of Object.entries({ socialInsurance: '个人社保', housingFund: '个人公积金', incomeTax: '个人所得税' })) {
      await person.getByLabel(new RegExp(`^${label}实扣`)).fill(net[i].result[key]);
    }
    await person.getByLabel('实际扣缴凭证引用', { exact: true }).fill('Fictional confirmed withholding voucher');
  }
  await editor.getByLabel('本次保存依据', { exact: true }).fill('Fictional financial evidence verified');
  await posted(page, comparisonPath, () => editor.getByRole('button', { name: '保存历史实付对账' }).click());
  await expect(editor).toContainText('已匹配 2');
  await expect(drawer.getByRole('button', { name: '提交签收', exact: true })).toBeEnabled();
  const saved = await api(page, comparisonPath); expect(saved.body.data.summary.ready).toBe(true);
  const current = saved.body.data;
  const otherWrite = await api(page, comparisonPath, { expectedVersion: current.batchVersion, versionId: current.versionId,
    expectedRevision: current.summary.revision, requestId: crypto.randomUUID(), reason: 'Fictional concurrent finance revision',
    rows: current.comparison.rows.map(({ employeeId, payments, socialInsurance, housingFund, incomeTax, deductionReference, differenceReason, differenceReference }: any) =>
      ({ employeeId, payments, socialInsurance, housingFund, incomeTax, deductionReference, differenceReason, differenceReference })) });
  expect(otherWrite.status).toBe(201);
  await editor.getByLabel('本次保存依据', { exact: true }).fill('This local input must survive the conflict');
  await posted(page, comparisonPath, () => editor.getByRole('button', { name: '保存历史实付对账' }).click(), 409);
  await expect(editor.getByLabel('本次保存依据', { exact: true })).toHaveValue('This local input must survive the conflict');
  await expect(drawer.getByRole('button', { name: '提交签收', exact: true })).toBeDisabled();
  await editor.getByRole('button', { name: '重新读取历史对账' }).click();
  await page.getByRole('dialog', { name: '重新读取对账', exact: true }).getByRole('button', { name: '放弃并读取', exact: true }).click();
  await expect(editor).toContainText('财务证据 R2');
  const submitted = await posted(page, '/payroll/readiness/requests', () => drawer.getByRole('button', { name: '提交签收', exact: true }).click());
  let requestId = submitted.request.id;
  const own = await api(page, `payroll/readiness/requests/${requestId}/decide`, { expectedVersion: 1, decision: 'approve', note: 'Fictional self approval denied' });
  expect(own.status).toBe(403);
  const changedEvidence = await api(page, comparisonPath, { expectedVersion: current.batchVersion, versionId: current.versionId,
    expectedRevision: otherWrite.body.data.summary.revision, requestId: crypto.randomUUID(), reason: 'Fictional evidence changed while signoff was pending',
    rows: current.comparison.rows.map(({ employeeId, payments, socialInsurance, housingFund, incomeTax, deductionReference, differenceReason, differenceReference }: any) =>
      ({ employeeId, payments, socialInsurance, housingFund, incomeTax, deductionReference, differenceReason, differenceReference })) });
  expect(changedEvidence.status).toBe(201);
  await expect(drawer).toContainText('待签收');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath(`comparison-submitted-${info.project.name}.png`), fullPage: true, animations: 'disabled' });
  await login(page, fixture, 'reviewer');
  await page.goto(`/payroll/approvals${query}&readiness=${requestId}`);
  await expect(drawer).toContainText('当前环节：复核签收');
  await expect(drawer).toContainText('Fictional concurrent finance revision');
  await drawer.getByRole('button', { name: '签收', exact: true }).click();
  await posted(page, `/requests/${requestId}/decide`, () => page.getByRole('dialog', { name: '签收对账结果', exact: true }).getByRole('button', { name: '签收', exact: true }).click(), 409);
  const stale = await api(page, `payroll/readiness/requests/${requestId}`);
  expect(stale.body.data.request.status).toBe('pending'); expect(stale.body.data.request.decisions).toHaveLength(0);
  await drawer.getByLabel('意见（签收选填，退回必填）', { exact: true }).fill('Fictional review return for resubmission evidence');
  await posted(page, `/requests/${requestId}/decide`, () => drawer.getByRole('button', { name: '退回', exact: true }).click());
  await expect(drawer).toContainText('已退回');
  await login(page, fixture, 'hr');
  await page.goto(`/payroll/batches${query}&readiness=list`);
  await drawer.getByRole('button', { name: '提交对账签收', exact: true }).click();
  await drawer.locator('.readiness-form .el-select__wrapper').click();
  await page.getByRole('option').filter({ hasText: '2026-10' }).click();
  await drawer.locator('.readiness-form .el-date-editor input').fill('2026-11');
  await drawer.locator('.readiness-form .el-date-editor input').press('Tab');
  await drawer.getByLabel('核对依据', { exact: true }).fill('Fictional returned request independently resubmitted');
  await expect(drawer.getByRole('button', { name: '提交签收', exact: true })).toBeEnabled();
  const resubmitted = await posted(page, '/payroll/readiness/requests', () => drawer.getByRole('button', { name: '提交签收', exact: true }).click());
  expect(resubmitted.request.id).not.toBe(requestId); requestId = resubmitted.request.id;
  for (const [role, stage] of [['reviewer', '复核签收'], ['approver', '审批签收']]) {
    await login(page, fixture, role);
    await page.goto(`/payroll/approvals${query}&readiness=${requestId}`);
    await expect(drawer).toContainText(`当前环节：${stage}`);
    await expect(drawer.getByRole('region', { name: '逐人历史实付对账' })).toContainText('Fictional evidence changed while signoff was pending');
    await drawer.getByRole('button', { name: '签收', exact: true }).click();
    await posted(page, `/requests/${requestId}/decide`, () => page.getByRole('dialog', { name: '签收对账结果', exact: true }).getByRole('button', { name: '签收', exact: true }).click());
  }
  await expect(drawer).toContainText('已签收');
  const inspected = await control('inspect', { subjectId: fixture.subjectId });
  expect(inspected.receipt).toBe('approved');
  const accepted = await api(page, `payroll/readiness/requests/${requestId}`);
  expect(accepted.body.data.request.decisions).toHaveLength(2);
  expect(inspected.finances).toEqual({ payments: 0, reservations: 0, settlements: 0, exports: 0 });
  await drawer.getByLabel('原因', { exact: true }).fill('Fictional exercise completed; no formal payroll enabled');
  await drawer.getByRole('button', { name: '撤销签收', exact: true }).click();
  await posted(page, `/requests/${requestId}/revoke`, () => page.getByRole('dialog', { name: '撤销首月签收', exact: true }).getByRole('button', { name: '撤销签收', exact: true }).click());
  await expect(drawer).toContainText('签收已撤销');
  const final = await control('inspect', { subjectId: fixture.subjectId }); expect(final.receipt).toBe('revoked');
  expect(final.environmentUnchanged).toBe(true);
});
