import { test, expect, type Page } from '@playwright/test';
import type { RecruitmentDemandEvent } from '@/types/recruitment-demand.types';

async function fixture(page: Page, editor = true) {
  const row = { id: 'demand-name', sourceKind: 'local', revision: 3, sourceState: 'approved', positionId: 'position-A',
    positionName: '虚构原岗位', recruitmentName: null as string | null, deptId: 'dept-A', departmentName: '虚构部门', approvedHeadcount: 2,
    requestedHeadcount: 2, approvedAt: '2026-12-15T01:00:00.000Z', usable: true, issues: [], trackingState: 'recruiting',
    allowedActions: editor ? ['withdraw', 'rename', 'delete'] : [], events: [] as RecruitmentDemandEvent[], remainingCount: 2 };
  const writes: any[] = [];
  await page.addInitScript(() => { localStorage.setItem('token', 'fictional-name-ui'); localStorage.setItem('expiresAt', String(Date.now() + 600000)); });
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '');
    const fulfill = (data: unknown) => route.fulfill({ json: { code: 0, data } });
    if (path === '/auth/me') return fulfill({ id: 'operator', name: '虚构经办', sysRole: 'employee', hrCapabilities: [editor ? 'recruitment_edit' : 'recruitment_view'], businessCapabilities: {} });
    if (path.endsWith('/status')) return fulfill({ configured: false, missing: ['source'], readOnly: true });
    if (path === '/recruitment-demands/demand-name/name') {
      const body = route.request().postDataJSON(); writes.push(body);
      Object.assign(row, { recruitmentName: body.name, revision: 4, events: [{ id: 'rename-A', revision: 4, action: 'rename', actorName: '虚构经办',
        createdAt: '2026-12-15T02:00:00.000Z', reason: body.reason, details: { previousRecruitmentName: row.positionName, recruitmentName: body.name } }] });
      return fulfill(row);
    }
    if (path === '/recruitment-demands/demand-name') return fulfill(row);
    if (path === '/recruitment-demands') return fulfill({ items: [row], total: 1 });
    return fulfill(null);
  });
  await page.goto('/recruitment/demands?demandId=demand-name');
  const detail = page.getByRole('dialog', { name: '招聘需求详情', exact: true });
  await expect(detail.getByRole('heading', { name: '虚构原岗位', exact: true })).toBeVisible();
  return { row, writes, detail };
}

for (const width of [1440, 1024, 390]) test(`rename keeps the approved flow and readable dialog at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const { detail, writes } = await fixture(page);
  await detail.getByRole('button', { name: '修改名称', exact: true }).click({ timeout: 5000 });
  const dialog = page.getByRole('dialog', { name: '修改名称', exact: true });
  await dialog.getByRole('textbox', { name: '新名称', exact: true }).fill('虚构网球服装资深设计师');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog.getByText('请填写修改原因', { exact: true })).toBeVisible();
  expect(writes).toHaveLength(0);
  await dialog.getByRole('textbox', { name: '修改原因', exact: true }).fill('仅调整招聘名称');
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(detail.getByRole('heading', { name: '虚构网球服装资深设计师', exact: true })).toBeVisible();
  await detail.getByText('办理记录', { exact: true }).click();
  await expect(detail).toContainText('虚构原岗位 → 虚构网球服装资深设计师');
  expect(writes).toEqual([{ expectedRevision: 3, name: '虚构网球服装资深设计师', reason: '仅调整招聘名称' }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('read-only recruitment viewers have no rename action', async ({ page }) => {
  const { detail } = await fixture(page, false);
  await expect(detail.getByRole('button', { name: '修改名称', exact: true })).toHaveCount(0);
});

test('a conflicting save retains input and refreshes before explicitly retrying', async ({ page }) => {
  const { detail, row, writes } = await fixture(page);
  let failed = false;
  await page.route('**/recruitment-demands/demand-name/name', async route => {
    if (failed) return route.fallback();
    failed = true; row.revision = 4; row.recruitmentName = '他人调整的招聘名称';
    return route.fulfill({ status: 409, json: { message: '需求已变化，请核对后重试' } });
  });
  await detail.getByRole('button', { name: '修改名称', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '修改名称', exact: true });
  await dialog.getByRole('textbox', { name: '新名称', exact: true }).fill('保留我的输入');
  await dialog.getByRole('textbox', { name: '修改原因', exact: true }).fill('修改原因不丢失');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: '新名称', exact: true })).toHaveValue('保留我的输入');
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '核对最新', exact: true }).click();
  await expect(dialog).toContainText('他人调整的招聘名称');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(writes[writes.length - 1]).toMatchObject({ expectedRevision: 4, name: '保留我的输入', reason: '修改原因不丢失' });
});
