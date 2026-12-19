import { expect, test, type Page } from '@playwright/test';
import type { RecruitmentDemandSourceState, RecruitmentDemandView } from '@/types/recruitment-demand.types';

const sourceLink = 'https://aflow.dingtalk.com/fictional-demand';
const mappingIssues = ['来源版本尚未完成人工核对', '请核对有效部门', '请核对有效岗位', '请核对批准人数'];
const department = { id: 'virtual-dept', name: '虚构研发中心' };
const position = { id: 'virtual-job', name: '虚构测试工程师' };
function original(id: string, state: RecruitmentDemandSourceState, overrides: Partial<RecruitmentDemandView> = {}): RecruitmentDemandView {
  return { id, revision: 3, sourceKind: 'dingtalk', sourceState: state, instanceId: 'virtual-' + id, sourceLink,
    rawDepartment: department.name, rawPosition: '虚构岗位-' + id, rawHeadcount: '2', lastSyncedAt: '2037-01-02T00:00:00Z',
    deptId: null, departmentName: null, positionId: null, positionName: null, approvedHeadcount: null, usable: false,
    approvedAt: state === 'approved' ? '2037-01-01T00:00:00Z' : null, trackingState: 'recruiting',
    issues: state === 'approved' ? mappingIssues : ['需求尚未终审通过或已失效', ...mappingIssues], ...overrides };
}
function returned(allowedActions: string[]) {
  return original('returned', 'rejected', { sourceKind: 'local', instanceId: null, sourceLink: null, allowedActions,
    deptId: department.id, departmentName: department.name, positionId: position.id, positionName: position.name,
    requestedHeadcount: 2, requestReason: '虚构申请', reviewers: [{ id: 'reviewer', name: '虚构审核人' }],
    issues: ['请按退回意见修改后重新提交招聘需求'],
    events: [{ id: 'return', revision: 3, action: 'local_return', createdAt: '2037-01-02T00:00:00Z',
      reason: '补充招聘依据', actorName: '虚构审核人' }] });
}

async function install(page: Page, rows: RecruitmentDemandView[], options: { viewer?: boolean; conflict?: 'rejected' | 'approved' } = {}) {
  const writes: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('token', 'fictional-demand-status');
    localStorage.setItem('expiresAt', String(Date.now() + 600000));
  });
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname.slice('/api/v1'.length);
    if (request.method() !== 'GET') writes.push(path);
    const row = rows.find(item => path.split('/')[2] === item.id);
    let data: unknown = { items: [], total: 0 };
    if (path === '/auth/me') data = { id: 'virtual-operator', name: '虚构经办', sysRole: 'employee',
      hrCapabilities: [options.viewer ? 'recruitment_view' : 'recruitment_edit'], businessCapabilities: {} };
    else if (path === '/recruitment-demands/status') data = { configured: true, missing: [], readOnly: true };
    else if (path === '/recruitment-demands') data = { items: rows, total: rows.length };
    else if (path === '/recruitment-demands/directories') data = { departments: [department], positions: [position] };
    else if (path.endsWith('/progress')) data = { applications: {}, intakes: {} };
    else if (row && path === '/recruitment-demands/' + row.id) data = row;
    else if (row && path.endsWith('/mapping')) {
      expect(request.postDataJSON()).toEqual({ expectedRevision: row.revision, deptId: department.id, positionId: position.id,
        approvedHeadcount: 2, reason: '已核对虚构原单' });
      if (options.conflict && row.revision === 3) {
        if (options.conflict === 'rejected') Object.assign(row, original(row.id, 'rejected'));
        row.revision++;
        return route.fulfill({ status: 409, json: { message: '招聘需求版本已变化' } });
      }
      data = Object.assign(row, { revision: row.revision + 1, usable: true, issues: [], approvedHeadcount: 2 });
    }
    await route.fulfill({ json: { code: 0, data } });
  });
  return writes;
}

const detail = (page: Page) => page.getByRole('dialog', { name: '招聘需求详情', exact: true });
const mapButton = (page: Page) => detail(page).getByRole('button', { name: '核对部门、岗位和人数', exact: true });
const listRow = (page: Page, name: string) => page.locator('.mobile-result-card:visible, .el-table__row:visible').filter({ hasText: name });

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
  test.describe(`招聘需求 ${width}`, () => {
    test.use({ viewport: { width, height } });

    test('钉钉拒绝、未知和审批中分别显示下一步，保留原单和刷新', async ({ page }) => {
      const cases = [
        ['rejected', '已拒绝', /已拒绝.*录用/, '已拒绝'],
        ['unknown', '状态待核实', /待核实.*钉钉原单/, '待核实'],
        ['pending', '审批中', /等待钉钉审批结果/, '审批中'],
      ] as const;
      const writes = await install(page, cases.map(([state]) => original(state, state)));
      await page.goto('/recruitment/demands');
      await expect(page.getByTestId('business-list-page')).toBeVisible({ timeout: 15000 });
      const drawer = detail(page);
      for (const [state, label, next, progress] of cases) {
        const row = listRow(page, '虚构岗位-' + state);
        await expect(row.getByText(label, { exact: true })).toBeVisible();
        expect.soft(await row.innerText(), state).toMatch(next);
        await row.getByRole('button', { name: '查看', exact: true }).click();
        const summary = drawer.getByTestId('demand-summary');
        await expect(summary.getByText(label, { exact: true })).toBeVisible();
        expect.soft(await summary.locator('dt').filter({ hasText: '下一步' }).locator('+ dd').innerText()).toMatch(next);
        const steps = drawer.getByRole('region', { name: '需求办理进度' });
        expect.soft(await steps.innerText()).toContain(progress);
        if (state !== 'pending') {
          expect.soft(await row.innerText()).not.toMatch(/等待|退回|修改/);
          expect.soft(await drawer.innerText()).not.toMatch(/等待|退回|修改|请核对批准人数/);
        }
        if (state === 'rejected') expect.soft(await steps.locator('[data-state="stopped"]').allTextContents()).toEqual(['审核需求已拒绝']);
        expect.soft(await mapButton(page).count()).toBe(0);
        await expect(drawer.getByRole('button', { name: '刷新钉钉原单' })).toBeEnabled();
        await drawer.getByText('更多信息', { exact: true }).click();
        await expect(drawer.getByRole('link', { name: '查看钉钉原单' })).toHaveAttribute('href', sourceLink);
        if (state === 'rejected') {
          await page.screenshot({ path: test.info().outputPath('rejected-' + width + '.png'), animations: 'disabled' });
          await drawer.getByRole('button', { name: '刷新钉钉原单' }).click();
          await expect(page.getByText('钉钉原单已刷新：已拒绝。', { exact: true })).toBeVisible();
          await expect(mapButton(page)).toHaveCount(0);
        }
        expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await drawer.getByRole('button', { name: '关闭', exact: true }).click();
        await expect(drawer).not.toBeVisible();
      }
      expect(writes).toEqual(['/recruitment-demands/rejected/refresh']);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });

    test('HRM 退回可按意见修改重提，保留历史', async ({ page }) => {
      const writes = await install(page, [returned(['edit', 'submit', 'withdraw'])]);
      await page.goto('/recruitment/demands');
      const row = listRow(page, position.name);
      await expect(row).toContainText('修改后重新提交审核');
      await row.getByRole('button', { name: '查看', exact: true }).click();
      const drawer = detail(page);
      await expect(drawer.getByTestId('demand-summary')).toContainText('退回意见：补充招聘依据');
      await expect(drawer.getByRole('region', { name: '需求办理进度' })).toContainText('已退回，待修改');
      await drawer.getByText('办理记录', { exact: true }).click();
      await expect(drawer.getByLabel('需求时间线')).toContainText('退回意见：补充招聘依据');
      await expect(mapButton(page)).toHaveCount(0);
      await drawer.getByRole('button', { name: '修改需求', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '修改招聘需求' }).getByRole('button', { name: '提交审核' })).toBeEnabled();
      expect(writes).toHaveLength(0);
    });

    for (const conflict of ['approved', 'rejected'] as const) test(`批准待核对，冲突后按最新状态 ${conflict} 限制保存`, async ({ page }) => {
      const row = original('mapping', 'approved', { deptId: department.id, departmentName: department.name,
        positionId: position.id, positionName: position.name, approvedHeadcount: 2, issues: [mappingIssues[0]!] });
      const writes = await install(page, [row], { conflict });
      await page.goto('/recruitment/demands?demandId=mapping');
      const drawer = detail(page), save = drawer.getByRole('button', { name: '保存核对结果' });
      await expect(drawer.getByTestId('demand-summary')).toContainText('已批准');
      expect.soft(await drawer.getByTestId('demand-summary').innerText()).toContain('核对部门、岗位和人数');
      await mapButton(page).click();
      await save.click();
      await expect(drawer.getByText('请填写核对依据', { exact: true })).toBeVisible();
      expect(writes).toHaveLength(0);
      const reason = drawer.getByRole('textbox', { name: /核对依据/ });
      await reason.fill('已核对虚构原单');
      await save.click();
      await expect(drawer).toContainText('招聘需求版本已变化');
      await expect(save).toBeDisabled();
      await drawer.getByRole('button', { name: '刷新详情，保留核对输入' }).click();
      await expect(drawer).not.toContainText('招聘需求版本已变化');
      expect(writes).toEqual(['/recruitment-demands/mapping/mapping']);
      if (conflict === 'rejected') {
        await expect(drawer.getByTestId('demand-summary')).toContainText('已拒绝');
        await expect(save).toHaveCount(0);
        await expect(reason).toHaveCount(0);
        await expect(mapButton(page)).toHaveCount(0);
        await expect(drawer.getByRole('button', { name: '刷新钉钉原单' })).toBeEnabled();
        await expect(listRow(page, '虚构岗位-mapping')).toContainText('已拒绝');
      } else {
        await expect(reason).toHaveValue('已核对虚构原单');
        await save.click();
        await expect(drawer.getByRole('button', { name: '添加简历' })).toBeEnabled();
        await expect(drawer.getByTestId('demand-summary')).toContainText('收简历或跟进应聘');
        expect(writes).toHaveLength(2);
      }
    });
  });
}

test('只读人员查看 HRM 退回意见，不提示自己修改重提', async ({ page }) => {
  const writes = await install(page, [returned([])], { viewer: true });
  await page.goto('/recruitment/demands?demandId=returned');
  const drawer = detail(page);
  await expect(drawer.getByTestId('demand-summary')).toContainText('查看退回意见');
  await expect(drawer.getByRole('button', { name: /修改需求|提交审核|提交并通过/ })).toHaveCount(0);
  await expect(listRow(page, position.name)).toContainText('查看退回意见');
  expect(writes).toHaveLength(0);
});

test('已被更正的原单显示失效原因，已批准待映射的原单只读人员也不能核对', async ({ page }) => {
  const expired = original('superseded', 'approved', { issues: ['需求已由更正单替代', ...mappingIssues] });
  const writes = await install(page, [expired, original('approved', 'approved')], { viewer: true });
  await page.goto('/recruitment/demands?demandId=superseded');
  const drawer = detail(page);
  await expect(drawer).toContainText('需求已由更正单替代');
  await expect(drawer).not.toContainText('请核对批准人数');
  await expect(mapButton(page)).toHaveCount(0);
  await drawer.getByRole('button', { name: '关闭', exact: true }).click();
  await listRow(page, '虚构岗位-approved').getByRole('button', { name: '查看', exact: true }).click();
  await expect(drawer).toContainText('来源版本尚未完成人工核对');
  await expect(mapButton(page)).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: '刷新钉钉原单' })).toHaveCount(0);
  expect(writes).toHaveLength(0);
});
