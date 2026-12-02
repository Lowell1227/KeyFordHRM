import { expect, test, type Page } from '@playwright/test';

async function openTalentList(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'synthetic-talent-form');
    localStorage.setItem('expiresAt', String(Date.now() + 600000));
  });
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    let data: unknown = { items: [], total: 0 };
    if (path === '/auth/me') data = { id: 'hr', name: '测试经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
    if (path === '/talent-resume/status') data = { enabled: false, configured: false };
    if (path === '/talent-resume/tasks/current') data = null;
    if (path === '/talents/check-phone') data = { exists: false };
    if (path === '/talents/application-positions' || path.endsWith('/mailboxes')) data = [];
    if (path === '/talents' && route.request().method() === 'POST') data = { id: 'new-person', editVersion: 'v1' };
    if (path === '/talents/new-person/files') data = { id: 'new-attachment', candidateId: 'new-person', fileName: 'fictional.pdf' };
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto('/recruitment/intakes');
  await page.getByRole('button', { name: '人才库', exact: true }).click();
  await expect(page).toHaveURL(/\/talents$/);
}

test('blank forms close immediately and edited forms protect browser back and refresh', async ({ page }) => {
  await openTalentList(page);
  const create = page.getByRole('button', { name: '建档', exact: true });
  await create.click();
  const drawer = page.getByRole('dialog', { name: '人才建档' });
  await drawer.getByRole('button', { name: '取消', exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByRole('button', { name: '放弃修改' })).toHaveCount(0);
  await create.click();
  await drawer.getByRole('textbox', { name: '姓名' }).fill('保留的测试姓名');
  const reload = page.waitForEvent('dialog');
  await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
  const nativePrompt = await reload;
  expect(nativePrompt.type()).toBe('beforeunload');
  await nativePrompt.dismiss();
  await expect(drawer.getByRole('textbox', { name: '姓名' })).toHaveValue('保留的测试姓名');
  await page.evaluate(() => history.back());
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(page.getByRole('dialog', { name: '放弃未保存修改？' })).toHaveCount(0);
  await expect(page).toHaveURL(/\/talents$/);
  await expect(drawer.getByRole('textbox', { name: '姓名' })).toHaveValue('保留的测试姓名');
  await page.evaluate(() => history.back());
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expect(page).toHaveURL(/\/recruitment\/intakes$/);
  await expect(drawer).toBeHidden();
});

test('back is blocked during attachment upload and works after the attachment is saved', async ({ page }) => {
  await openTalentList(page);
  let resumeUpload!: () => void;
  const pendingUpload = new Promise<void>(resolve => { resumeUpload = resolve; });
  await page.route('**/storage/upload?**', async route => {
    await pendingUpload;
    await route.fulfill({ json: { code: 0, data: { url: '/storage/download?key=fixture.pdf', mimeType: 'application/pdf', size: 8 } } });
  });
  await page.getByRole('button', { name: '建档', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: '人才建档' });
  await drawer.getByRole('textbox', { name: '姓名' }).fill('带附件测试');
  await drawer.getByRole('textbox', { name: '手机' }).fill('17000009999');
  await drawer.getByRole('combobox', { name: '来源' }).press('ArrowDown');
  await page.getByRole('option', { name: '内推', exact: true }).click();
  await drawer.locator('#talent-form-file-input').evaluate(node => {
    const input = node as HTMLInputElement;
    const transfer = new DataTransfer();
    transfer.items.add(new File(['%PDF-1.0'], 'fictional.pdf', { type: 'application/pdf' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const upload = page.waitForRequest(request => request.url().includes('/storage/upload'));
  await drawer.getByRole('button', { name: '存入人才库' }).click();
  await upload;
  try {
    await page.evaluate(() => history.back());
    await expect(page.getByText('正在保存，请完成后再操作。')).toBeVisible();
    await expect(page).toHaveURL(/\/talents$/);
    await expect(page.getByRole('button', { name: '放弃修改' })).toHaveCount(0);
  } finally { resumeUpload(); }
  await expect(page.getByText('带附件测试已入库')).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/recruitment\/intakes$/);
});
