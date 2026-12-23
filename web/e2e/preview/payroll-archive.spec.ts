import { test, expect, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const ExcelJS = createRequire(resolve('../api/package.json'))('exceljs');
async function login(page: Page, employeeNo = 'HR001') {
  const identity = (await (await page.request.get('/api/v1/__payroll-gaps/identity')).json()).data;
  expect(identity).toMatchObject({ database: 'hrm_payroll_gaps_20261211', domain: 'validation', companyCount: 5 });
  await page.goto('/login');
  await page.getByTestId('preview-account').click();
  await page.getByRole('option', { name: new RegExp(employeeNo + '\\)$') }).click();
  await page.getByTestId('preview-login').click();
  await page.waitForURL('**/dashboard');
}

test('无工资方案也能看见第五家并进入月度排班', async ({ page }) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=prepare');
  const select = page.getByTestId('payroll-company-select');
  await expect(page.getByTestId('payroll-workspace')).toHaveAttribute('aria-busy', 'false');
  await expect(select).toContainText('全选（5家）');
  await expect(page.getByText('本月发薪名单', {exact: true}).first()).toBeVisible();
  await fit(page);
  await select.click();
  await expect(page.getByText('常用公司', { exact: true })).toBeVisible();
  await expect(page.getByText('其他公司', { exact: true })).toBeVisible();
  await expect(page.getByRole('option').filter({ hasText: '虚构·发薪公司' })).toHaveCount(5);
  const company = page.getByRole('option').filter({ hasText: '虚构·发薪公司戊' });
  await expect(company).toContainText('1 人');
  const search = page.getByPlaceholder('搜索公司');
  await search.fill('不存在');
  await expect(page.getByText('没有匹配的公司')).toBeVisible();
  await search.fill('戊');
  await expect(company).toContainText('1 人');
  await page.getByTestId('payroll-company-select-all').click();
  await company.click();
  await page.keyboard.press('Escape');
  await expect(select).toContainText('虚构·发薪公司戊');
  await page.getByRole('button', { name: '撤销选择' }).click();
  await expect(select).toContainText('请选择发薪公司');
  await page.getByRole('button', { name: '重做选择' }).click();
  await expect(select).toContainText('虚构·发薪公司戊');
  const link = page.getByRole('link',{ name:'月度排班' }).first();
  const [child] = await Promise.all([page.waitForEvent('popup'),link.click()]);
  await expect(child.getByRole('button',{ name:'导入排班表' })).toBeEnabled();
  await expect(child).toHaveURL(/payroll\/schedules\?.*month=2026-10/);
  await fit(child);
  await expect(page).toHaveURL(/payroll\/monthly/);
  await child.close();
  await page.goto('/payroll/monthly?month=2026-12&stage=prepare&subjectId=' + await companyOf(page));
  const task = page.getByTestId('preparation-step-roster');
  await expect(task).toContainText('已按档案纳入');
  await task.getByRole('button', {name: '查看发薪名单'}).first().click();
  const roster = page.getByTestId('monthly-roster');
  await expect(roster).toContainText('1 人已纳入');
  await roster.getByRole('button', {name: '查看完整名单'}).click();
  await expect(roster).toContainText('PAY-ARCHIVE-5');
  await expect(roster).not.toContainText('PAY-GAPS-');
  await fit(page);
});

async function companyOf(page: Page) {
  const headers = await page.evaluate(() => ({ authorization: 'Bearer ' + localStorage.getItem('token') }));
  const fixture = (await (await page.request.get('/api/v1/__payroll-gaps/fixture', { headers })).json()).data;
  expect(fixture.fictional).toBe(true);
  expect(fixture.subjects).toHaveLength(5);
  return fixture.subjects[4].id as string;
}
async function fit(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}
test('下载排班模板，修正错误，导入跨夜班，换班和历史回看', async ({ page: origin }, info) => {
  await login(origin);
  const id = await companyOf(origin);
  await origin.goto('/payroll/monthly?month=2026-10&stage=prepare');
  await expect(origin.getByTestId('payroll-workspace')).toHaveAttribute('aria-busy', 'false');
  const link = origin.locator('[data-return-row="' + id + '.attendance"]').getByRole('link', {name:'月度排班'});
  const [page] = await Promise.all([origin.waitForEvent('popup'),link.click()]);
  const day = { desktop: '12', tablet: '15', mobile: '18' }[info.project.name]!;
  await expect(page).toHaveURL(/payroll\/schedules\?/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name:'下载模板' }).click();
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await (await download).path());
  const sheet = book.worksheets[0];
  expect(sheet.getCell('A1').value).toBe('工号');
  sheet.name = '一部';
  const row = sheet.getRow(2);
  row.values = ['ERR', '虚构·戊公司员工', '2026-10-' + day, '夜班', '22:00', '06:00', '是', '排班验收'];
  const upload = async () => {
    const file = page.locator('input[type=file]');
    const response = page.waitForResponse(r => r.url().endsWith('/schedules/preview'));
    await file.setInputFiles({ name: '排班.xlsx', mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await book.xlsx.writeBuffer() });
    expect((await response).ok()).toBeTruthy();
  };
  await page.getByRole('button',{ name:'导入排班表' }).click();
  await upload();
  const drawer = page.getByTestId('business-detail-drawer');
  await expect(drawer).toContainText('一部 · 第 2 行');
  await expect(drawer).toContainText('有误 1');
  await expect(origin.getByTestId('monthly-synced')).toHaveCount(0);
  const confirm = page.getByRole('button', {name:'确认导入'});
  await expect(confirm).toBeDisabled();
  await fit(page);
  row.getCell(1).value = 'PAY-ARCHIVE-5';
  await upload();
  const save = async () => {
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(drawer).toBeHidden();
    await expect(page.getByRole('status').filter({hasText:'排班已保存'})).toBeVisible();
  };
  await save();
  await expect(page.locator('body')).toContainText('次日 06:00');
  await page.getByRole('button',{ name:'导入排班表' }).click();
  await upload();
  await expect(drawer).toContainText('不变 1');
  await expect(confirm).toBeDisabled();
  row.values = ['PAY-ARCHIVE-5', '虚构·戊公司员工', '2026-10-' + day, '早班', '08:00', '16:00', '否', '部门调整班次'];
  await upload();
  await expect(drawer).toContainText('调整 1');
  await save();
  const records = page.locator('tr:visible,article.mobile-result-card:visible').filter({ hasText:'2026-10-' + day });
  await records.getByRole('button',{name:'变更记录'}).click();
  await expect(drawer).toContainText('部门调整班次');
  await expect(drawer).toContainText('首次导入');
  await fit(page);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await page.getByRole('link', { name:'考勤核对' }).click();
  await expect(page).toHaveURL(/\/payroll\/attendance\?/);
  await expect(page.getByText('审批核对结果')).toBeVisible();
  await expect(page.getByRole('button',{ name:'全部 6 类' })).toBeVisible();
  await expect(page.getByText(/读取失败，汇总不完整/)).toHaveCount(0);
  await page.getByRole('button', { name:'查看共性问题' }).click();
  await expect(page.getByRole('dialog', {name: '共性问题'})).toBeVisible();
  await fit(page);
  await page.close();
  await origin.bringToFront();
  await expect(origin.getByTestId('monthly-synced')).toBeVisible();
  await expect(origin.getByTestId('payroll-company-select')).toContainText('全选（5家）');
  await expect(origin).toHaveURL(/stage=prepare/);
});

test('公司工资规则只能回看档案名单，不能重新指定发薪人', async ({ page }) => {
  await login(page);
  const id = await companyOf(page);
  await page.goto('/payroll/standards?tab=rules&month=2026-10&subjectId=' + id);
  await page.getByRole('button', { name: '新增规则', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: '工资规则草稿' });
  await dialog.getByRole('button', { name: /人员范围/ }).click();
  await expect(dialog.getByText(/员工档案中的所属公司/)).toBeVisible();
  await expect(dialog.getByText('本主体发薪人员')).toHaveCount(0);
  const link = dialog.getByRole('link', { name:'查看本月发薪名单' });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('href', new RegExp(id));
  await expect(link).toHaveAttribute('href', /month=2026-10/);
  await fit(page);
});

test('仅有丁公司工资经办授权时不能读取戊公司排班或核对', async ({ page }) => {
  await login(page);
  const id = await companyOf(page);
  await page.evaluate(() => localStorage.clear());
  await login(page, 'EMP002');
  await page.goto('/payroll/monthly?month=2026-10');
  await expect(page.getByTestId('payroll-company-select')).toContainText('全选（1家）');
  await expect(page.getByText('月度排班', {exact:true})).toHaveCount(0);
  const headers = await page.evaluate(() => ({ authorization: 'Bearer ' + localStorage.getItem('token') }));
  for (const name of ['schedules', 'comparison']) {
    const response = await page.request.get('/api/v1/payroll/attendance/' + name, { params: { month:'2026-10', subjectId: id }, headers });
    expect(response.status()).toBe(403);
  }
});
test('薪资备忘录按本人跟进，校验失败和保存中断后保留填写', async ({ page }, info) => {
  await login(page);
  const id = await companyOf(page);
  const title = '跟进季度奖凭据 ' + info.project.name + Date.now();
  await page.goto('/payroll/monthly?month=2026-10&stage=prepare&subjectId=' + id);
  for (const [label, path] of [['薪资备忘录', 'memos'], ['薪酬分析', 'insights']]) {
    const link = page.getByRole('link', {name: label, exact:true});
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('href', new RegExp('/payroll/' + path + '\\?month=2026-10&subjectId=' + id));
  }
  await page.goto('/payroll/memos?month=2026-10&subjectId=' + id);
  await page.getByRole('button',{name:'新增备忘'}).click();
  const drawer = page.getByTestId('business-detail-drawer');
  const save = drawer.getByRole('button',{name:'保存备忘'});
  await save.click();
  await expect(drawer.getByText('请填写事项')).toBeVisible();
  await drawer.getByPlaceholder('例如，跟进季度奖凭据').fill(title);
  await drawer.getByPlaceholder('填写补充说明').fill('验收用虚构说明');
  await page.route('**/payroll/memos/save', route => route.fulfill({status:409,json:{message:'暂时无法保存，请重试'}}), { times:1 });
  await save.click();
  await expect(drawer.getByText(/暂时无法保存|请重试/)).toBeVisible();
  await expect(drawer.getByPlaceholder('例如，跟进季度奖凭据')).toHaveValue(title);
  await save.click();
  await expect(drawer).toBeHidden();
  const search = page.getByPlaceholder('搜索事项或说明');
  await search.fill(title);
  await search.press('Enter');
  await expect(page.locator('tr:visible, article.mobile-result-card:visible').filter({ hasText:title })).toBeVisible();
  await expect(page.getByRole('button',{name:'标为完成'})).toHaveCount(1);
  await page.getByRole('button',{name:'标为完成'}).click();
  await page.getByText('已完成',{exact:true}).first().click();
  await page.getByRole('button',{name:'重新跟进'}).click();
  await page.getByText('待跟进',{exact:true}).first().click();
  await expect(page.locator('tr:visible, article.mobile-result-card:visible').filter({ hasText:title })).toBeVisible();
  await fit(page);
  await page.goto('/payroll/memos?month=2026-11&subjectId=' + id);
  await expect(page.getByRole('button', { name:'新增备忘' })).toBeEnabled();
  await search.fill(title);
  await search.press('Enter');
  await expect(page.getByText('没找到匹配的备忘').filter({visible:true})).toBeVisible();
  await page.getByText('含往月未完成',{exact:true}).click();
  const prior = page.locator('tr:visible, article.mobile-result-card:visible').filter({ hasText:title });
  await expect(prior).toContainText('2026-10');
  await prior.getByRole('button',{name:'标为完成'}).click();
  await expect(page.getByText('已标为完成',{exact:true})).toBeVisible();
  await expect(prior).toHaveCount(0);
  const {data} = await (await page.request.post('/api/v1/auth/test-login', {data:{employeeNo:'EMP002'}})).json();
  const headers = {authorization: 'Bearer ' + data.token};
  const other = await page.request.post('/api/v1/payroll/memos/search',{headers,data:{subjectId:id,month:'2026-10'}});
  expect(other.status()).toBe(403);
});
test('员工月报按当月任职列人，失败后重读并逐日核对', async ({ page }) => {
  await login(page);
  const id = await companyOf(page);
  await page.goto('/payroll/attendance?view=summary&month=2026-10&subjectId=' + id);
  await page.route('**/attendance/report?*', route => route.fulfill({ status:503, json:{message:'月报读取失败'} }), {times:1});
  await expect(page.getByRole('tab',{name:'封账记录'})).toBeInViewport({ ratio: 0.99 });
  await page.getByRole('tab',{name:'员工月报'}).click();
  await expect(page.getByText('月报读取失败')).toBeVisible();
  await page.getByRole('button',{name:'重新读取月报'}).click();
  const report = page.getByTestId('attendance-report');
  await expect(report).toContainText('PAY-ARCHIVE-5');
  await report.getByRole('button',{name:'逐日核对'}).click();
  await expect(report.getByRole('button',{name:'返回月报'})).toBeVisible();
  await fit(page);
  await report.getByRole('button',{name:'返回月报'}).click();
  await expect(report).toContainText('PAY-ARCHIVE-5');
  await fit(page);
});

test('月度办理区分名单、公司规则和发薪日，明细失败只重试一家', async ({ page }) => {
  await login(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=prepare');
  const base = page.getByTestId('payroll-workspace');
  await expect(base).toHaveAttribute('aria-busy','false');
  const names = page.getByTestId('preparation-step-roster');
  await expect(names).toContainText('按档案纳入');
  await names.getByRole('button', { name: '查看发薪名单' }).first().click();
  await expect(page.getByTestId('monthly-roster')).toContainText('核对记录');
  await page.keyboard.press('Escape');
  const action = page.getByTestId('preparation-step-standards').getByRole('button',{name:'补公司计薪规则'}).first();
  await expect(action).toBeVisible();
  await expect(page.getByTestId('preparation-step-deductions')).toContainText('等工资资料和考勤');
  const [child] = await Promise.all([page.waitForEvent('popup'),action.click()]);
  await expect(child).toHaveURL(/tab=rules/);
  await expect(child.getByRole('tab', {name:'工资规则'})).toHaveAttribute('aria-selected','true');
  await fit(child);
  await child.close();
  const reads = new Map<string, number>();
  let failed = '', allowRetry = false;
  await page.route(url => url.pathname.endsWith('/payroll/batches') && url.searchParams.has('subjectId'), async route => {
    const id = new URL(route.request().url()).searchParams.get('subjectId')!;
    reads.set(id, (reads.get(id) || 0) + 1);
    if (!failed) failed = id;
    if (id === failed && !allowRetry) {
      return route.fulfill({status:503, json:{message:'明细暂时无法读取'}});
    }
    return route.continue();
  });
  await page.getByRole('button', {name:/核对结果/}).first().click();
  const retry = page.getByRole('button', {name:'重试本公司明细'});
  await expect(retry).toBeVisible();
  await expect(page.getByTestId('workspace-next-step')).toContainText('明细未读全');
  await fit(page);
  await expect(page.getByTestId('payroll-workspace-results')).toHaveAttribute('aria-busy', 'false');
  const beforeRetry = new Map(reads);
  allowRetry = true;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(page.getByTestId('workspace-next-step')).not.toContainText('明细未读全');
  expect(reads.get(failed)).toBe(beforeRetry.get(failed)! + 1);
  for (const [id, count] of beforeRetry) if (id !== failed) expect(reads.get(id)).toBe(count);
});

test('工资已批准但缺少发放依据时按批次分别核实工资条和实发', async ({ page }) => {
  await login(page);
  const id = await companyOf(page);
  await page.goto('/payroll/monthly?month=2026-10&stage=finish&subjectId=' + id);
  const tasks = page.getByTestId('payroll-stage-tasks');
  await expect(tasks).toContainText('第 1 版');
  await expect(tasks).toContainText('已批准');
  await expect(tasks).toContainText('发布记录待核实');
  await expect(tasks).toContainText('实发记录待核实');
  await expect(tasks).not.toContainText(/去登记实发|去发布工资条/);
  await fit(page);
  const [child] = await Promise.all([page.waitForEvent('popup'), tasks.getByText('查看发布记录', { exact: true }).click()]);
  await expect(child).toHaveURL(/\/payroll\/batches\//);
  await child.close();
});
