import { test, expect } from '@playwright/test';

for (const width of [1440, 390]) {
  test(`portfolio reading shows progress, prevents duplicates, retries incomplete bytes and downloads without refetch at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const file = { id: 'portfolio', candidateId: 'fictional', fileName: '虚构作品集.pdf', mimeType: 'application/pdf',
      objectKey: 'talent-resume/fictional.pdf', fileSize: 64 };
    const candidate = { id: file.candidateId, name: '虚构人才', phone: '17000000000', status: 'new',
      sourceChannel: 'referral', tags: [], files: [file], followUps: [], shares: [] };
    let reads = 0;
    let finishFirst!: () => void;
    const first = new Promise<void>(resolve => { finishFirst = resolve; });
    let finishThird!: () => void;
    const third = new Promise<void>(resolve => { finishThird = resolve; });
    let cancelled = 0;
    page.on('requestfailed', request => {
      if (request.url().includes('/storage/download')) cancelled++;
    });
    await page.addInitScript(() => {
      localStorage.setItem('token', 'fictional-file-preview');
      localStorage.setItem('expiresAt', String(Date.now() + 600000));
    });
    await page.route('**/api/v1/**', async route => {
      const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
      let data: unknown = [];
      if (path === '/auth/me') data = { id: 'hr', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
      if (path === '/talents') data = { items: [candidate], total: 1 };
      if (path === '/talents/' + candidate.id) data = candidate;
      if (path === '/storage/download') {
        reads++;
        if (reads === 1) {
          await first;
          return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.7' });
        }
        if (reads === 3) {
          await third;
          await route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.7'.padEnd(file.fileSize, ' ') }).catch(() => {});
          return;
        }
        return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.7'.padEnd(file.fileSize, ' ') });
      }
      return route.fulfill({ json: { code: 0, data } });
    });
    await page.goto('/talents?candidateId=' + candidate.id);
    const detail = page.getByRole('dialog', { name: candidate.name, exact: true });
    await detail.getByRole('tab', { name: '资料与简历', exact: true }).click();
    const list = detail.locator('.talent-file-list');
    await list.getByRole('button', { name: '预览', exact: true }).click();
    const preview = page.getByRole('dialog', { name: file.fileName, exact: true });
    await expect(preview).toBeVisible();
    await expect(preview.getByRole('status')).toContainText('正在读取附件');
    await expect(list.getByRole('button', { name: '预览', exact: true })).toBeDisabled();
    await expect(list.getByRole('button', { name: '下载', exact: true })).toBeDisabled();
    await expect.poll(() => reads).toBe(1);
    finishFirst();
    await expect(preview.getByRole('alert')).toContainText('附件读取不完整');
    await preview.getByRole('button', { name: '重试预览', exact: true }).click();
    const frame = preview.getByTitle('作品集PDF预览', { exact: true });
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute('src', /^blob:/);
    const downloaded = page.waitForEvent('download');
    await preview.getByRole('button', { name: '下载附件', exact: true }).click();
    expect((await downloaded).suggestedFilename()).toBe(file.fileName);
    expect(reads).toBe(2);
    await preview.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(preview).toBeHidden();
    await list.getByRole('button', { name: '预览', exact: true }).click();
    await expect(preview.getByRole('status')).toBeVisible();
    await expect.poll(() => reads).toBe(3);
    await preview.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(preview).toBeHidden();
    await expect.poll(() => cancelled).toBe(1);
    finishThird();
    await list.getByRole('button', { name: '预览', exact: true }).click();
    await expect(frame).toBeVisible();
    expect(reads).toBe(4);
    await preview.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(preview).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}
