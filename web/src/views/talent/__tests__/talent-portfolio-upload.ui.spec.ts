import { test, expect } from '@playwright/test';

for (const width of [1440, 390]) {
  test(`portfolio upload keeps the file through slow transfer and failed binding at ${width}px`, async ({ page }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width, height: 900 });
    const candidate = { id: 'portfolio-fixture', name: '虚构作品集人才', phone: '17000000000',
      status: 'new', sourceChannel: 'referral', tags: [], files: [] as object[], followUps: [], shares: [] };
    const fileName = '作品集 虚构设计示例.pdf';
    const size = 16913 * 1024;
    let uploads = 0, binds = 0;
    await page.addInitScript(() => {
      localStorage.setItem('token', 'synthetic-portfolio');
      localStorage.setItem('expiresAt', String(Date.now() + 600000));
      const timeouts: number[] = [];
      const descriptor = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'timeout')!;
      Object.defineProperty(XMLHttpRequest.prototype, 'timeout', {
        ...descriptor,
        set(value: number) {
          timeouts.push(value);
          descriptor.set!.call(this, value);
        },
      });
      Object.defineProperty(window, '__portfolioTimeouts', { value: timeouts });
    });
    await page.route('**/api/v1/**', async route => {
      const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
      let data: unknown = [];
      if (path === '/auth/me') data = { id: 'hr', name: '虚构经办', sysRole: 'employee', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} };
      if (path === '/talents') data = { items: [candidate], total: 1 };
      if (path === '/talents/' + candidate.id) data = candidate;
      if (path === '/storage/upload') {
        uploads++;
        await new Promise(resolve => setTimeout(resolve, width === 1440 ? 16500 : 1200));
        data = { name: fileName, url: '/storage/download?key=talent-resume/fictional.pdf', mimeType: 'application/pdf', size };
      }
      if (path === '/talents/' + candidate.id + '/files' && route.request().method() === 'POST') {
        if (++binds === 1) return route.fulfill({ status: 503, json: { code: 503, message: '附件关联暂不可用' } });
        candidate.files = [{ id: 'bound-fixture', candidateId: candidate.id, fileName, mimeType: 'application/pdf',
          objectKey: 'talent-resume/fictional.pdf', fileSize: size }];
        data = candidate.files[0];
      }
      return route.fulfill({ json: { code: 0, data } });
    });
    await page.goto('/talents?candidateId=' + candidate.id);
    const detail = page.getByRole('dialog', { name: candidate.name, exact: true });
    await detail.getByRole('tab', { name: '资料与简历', exact: true }).click();
    const list = detail.locator('.talent-file-list');
    await list.locator('#talent-file-input').evaluate((element, { size, fileName }) => {
      const bytes = new Uint8Array(size).fill(32);
      bytes.set(new TextEncoder().encode('%PDF-1.7\n'));
      bytes.set(new TextEncoder().encode('\n%%EOF'), size - 6);
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], fileName, { type: 'application/pdf' }));
      (element as HTMLInputElement).files = transfer.files;
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }, { size, fileName });
    await expect(list.getByRole('status')).toContainText('正在上传');
    // The measured public transfer was 131 seconds for 16.5 MiB. Verify the
    // timeout set on the actual browser request rather than just the helper.
    expect(await page.evaluate(() => (window as unknown as { __portfolioTimeouts: number[] }).__portfolioTimeouts))
      .toContain(900000);
    await expect(list.getByRole('alert')).toContainText('附件关联暂不可用', { timeout: 30000 });
    await expect(list.getByText(fileName, { exact: true })).toBeVisible();
    await list.getByRole('button', { name: '重试上传', exact: true }).click();
    await expect(list.getByRole('button', { name: '预览', exact: true })).toBeVisible();
    await expect(list.getByRole('alert')).toHaveCount(0);
    expect(uploads).toBe(1);
    expect(binds).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}
