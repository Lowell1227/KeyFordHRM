import { test, expect, type Locator } from '@playwright/test';

const origin = 'http://127.0.0.1:5191';

function field(root: Locator, label: string) {
  return root.locator('.el-form-item').filter({ has: root.page().locator('.el-form-item__label').filter({ hasText: new RegExp(`^${label}(?:（[^）]*）)?$`) }) });
}
async function date(root: Locator, label: string, value: string) {
  const input = field(root, label).locator('input');
  await input.fill(value); await input.press('Tab');
}
async function expand(root: Locator, text: string) {
  const button = root.getByRole('button', { name: new RegExp(`^${text}`) });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}

test('批量扣缴预览按员工和问题区域纠错保留其他人并重新校验（模拟保存响应）', async ({ page }, info) => {
  test.setTimeout(80000);
  page.setDefaultTimeout(9000);
  const identityResponse = await page.request.get(`${origin}/api/v1/__payroll-gaps/identity`);
  expect(identityResponse.ok()).toBe(true);
  expect((await identityResponse.json()).data).toMatchObject({ database: 'hrm_payroll_gaps_20261211', domain: 'validation' });
  const loginResponse = await page.request.post(`${origin}/api/v1/auth/test-login`, { data: { employeeNo: 'HR001' } });
  expect(loginResponse.ok()).toBe(true);
  const session = (await loginResponse.json()).data;
  const fixture = (await (await page.request.get(`${origin}/api/v1/__payroll-gaps/fixture`, { headers: { authorization: `Bearer ${session.token}` } })).json()).data;
  expect(fixture.fictional).toBe(true);
  const company = fixture.subjects[0];
  expect(company.employees).toHaveLength(2);
  await page.addInitScript(({ token, expiresIn }) => {
    localStorage.setItem('token', token);
    localStorage.setItem('expiresAt', String(Date.now() + expiresIn * 1000));
    localStorage.setItem('passwordChangeRequired', 'false');
  }, { token: session.token, expiresIn: session.expiresIn });

  const submitted: Array<{ subjectId: string; employeeId: string; payDate: string; settings: { tax: { opening: { income: string; confirmed: boolean; sourceVersion: string } } } }> = [];
  // Fixture company, HR identity, and all reads are real isolated-preview requests. Save responses alone are
  // simulated so the existing 2026-10 payroll data and related records are not modified by repeated UI tests.
  await page.route('**/api/v1/payroll/deduction-profiles', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    submitted.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { code: 0, message: 'success', data: { id: `ui-draft-${submitted.length}` } } });
  });
  await page.goto(`${origin}/payroll/deductions?subjectId=${company.id}&month=2026-10`);
  await page.getByRole('button', { name: '批量准备草稿', exact: true }).click();
  const bulk = page.getByRole('dialog', { name: '批量准备扣缴草稿' });
  const scope = bulk.getByTestId('deduction-batch-context');
  await expect(scope).toContainText(company.name);
  await expect(scope).toContainText('2026-10');
  await date(bulk, '目标发薪日', '2026-11-29');
  await expect(scope).toContainText('2026-11-29');
  await bulk.getByText('选择本公司本归属月全部已核定人员（2 人）', { exact: true }).click();
  await expect(scope).toContainText('2 人');
  await field(bulk, '已批准公共规则').locator('.el-select__wrapper').click();
  await page.getByRole('option').filter({ visible: true }).first().click();
  await field(bulk, '本次规则确认依据').locator('input').fill('虚构规则核对依据');
  await date(bulk, '社保缴费归属日', '2026-10-31');
  await date(bulk, '公积金缴费归属日', '2026-10-31');
  await date(bulk, '台账基准日', '2026-01-01');
  await bulk.getByRole('button', { name: '准备个人草稿' }).click();
  const expected: Array<{ employeeId: string; income: string; source: string }> = [];
  for (let index = 0; index < 2; index++) {
    await bulk.getByRole('button', { name: /逐人补齐资料|填写个人资料/ }).filter({ visible: true }).nth(index).click();
    const person = bulk.getByTestId('deduction-batch-person');
    const heading = await person.getByRole('heading').textContent();
    const displayedEmployee = company.employees.find((row: { employeeNo: string }) => heading?.includes(row.employeeNo));
    expect(displayedEmployee).toBeTruthy();
    expected.push({ employeeId: displayedEmployee.id, income: String(1000 + index), source: `fictional-person-${index}` });
    for (const label of ['个人社保适用性', '个人公积金适用性']) {
      const select = field(person, label);
      await select.locator('.el-select__wrapper').click();
      const menu = await select.getByRole('combobox').getAttribute('aria-controls');
      await page.locator('#' + menu).getByRole('option', { name: '适用', exact: true }).click();
      await expect(select.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
    }
    for (const input of await field(person, '个人基数').locator('input').all()) await input.fill('1000');
    await person.locator('.el-segmented__item').filter({ hasText: '个税与累计' }).click();
    await field(person, '累计来源版本').locator('input').fill(`fictional-person-${index}`);
    await field(person, '累计期初依据').locator('input').fill('虚构个人核对依据');
    for (const label of ['累计收入', '累计已扣个税', '累计免税收入', '累计减除费用', '累计专项扣除', '累计专项附加扣除', '累计其他依法扣除', '累计减免税额']) {
      await field(person, label).locator('input').fill(label === '累计收入' ? String(1000 + index) : '0');
    }
    await expand(person, '累计台账接管');
    for (const label of ['接管前外部已扣个人社保', '接管前外部已扣个人公积金', '基准月既有免税收入', '基准月既有减除费用', '基准月既有专项扣除', '基准月既有专项附加扣除', '基准月既有其他依法扣除', '基准月既有减免税额']) await field(person, label).locator('input').fill('0');
    await expand(person, '本月累计扣除额度');
    for (const label of ['本月累计免税收入', '本月累计减除费用', '本月累计专项扣除', '本月累计专项附加扣除', '本月累计其他依法扣除', '本月累计减免税额']) await field(person, label).locator('input').fill('0');
    if (index === 1) await person.getByText('已核对本员工累计期初及其依据', { exact: true }).click();
    await bulk.getByRole('button', { name: '应用到本次草稿' }).click();
  }
  await bulk.getByRole('button', { name: '校验并预览' }).click();
  await expect(bulk.getByRole('button', { name: '逐条保存草稿' })).toBeDisabled();
  await bulk.getByRole('button', { name: /^修正个税与累计/ }).click();
  await expect(page.locator('.el-drawer:visible')).toHaveCount(1);
  const person = bulk.getByTestId('deduction-batch-person');
  await expect(field(person, '累计收入').locator('input')).toHaveValue('1000');
  await expect(person.getByRole('checkbox', { name: '已核对本员工累计期初及其依据' })).not.toBeChecked();
  await person.getByText('已核对本员工累计期初及其依据', { exact: true }).click();
  // The employee and pay date must remain visible whilst reviewing the last fields in a long form.
  const personHeading = person.getByRole('heading');
  await expect(personHeading).toBeInViewport({ ratio: 0.9, timeout: 1500 });
  await expect(personHeading).toContainText('2026-11-29');
  await page.screenshot({ path: info.outputPath('deduction-repair.png'), animations: 'disabled' });
  await bulk.getByRole('button', { name: '应用修改并重新校验' }).click();
  await expect(bulk).toContainText('2人资料校验通过');
  await expect(bulk).toContainText('1001');
  await bulk.getByRole('button', { name: '逐条保存草稿' }).click();
  await expect(bulk.getByText('已保存草稿', { exact: true })).toHaveCount(2);
  expect(submitted).toHaveLength(2);
  expect(submitted.map(row => row.employeeId).sort()).toEqual(company.employees.map((row: { id: string }) => row.id).sort());
  expect(submitted.every(row => row.subjectId === company.id && row.payDate === '2026-11-29' && row.settings.tax.opening.confirmed)).toBe(true);
  expect(submitted.map(row => ({ employeeId: row.employeeId, income: row.settings.tax.opening.income, source: row.settings.tax.opening.sourceVersion }))).toEqual(expected);
  expect(await bulk.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
});
