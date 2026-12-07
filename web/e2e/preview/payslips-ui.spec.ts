import { expect, test, type Page } from '@playwright/test';

const subjectId = '11111111-1111-4111-8111-111111111111';
const month = '2037-02';
const pending = {
  id: 'aaaa1111-1111-4111-8111-111111111111', subjectName: '虚构试验发薪主体', month, version: 2,
  publishedAt: '2037-03-05T02:00:00.000Z', paymentStatus: 'pending', viewedAt: null,
};
const paid = { ...pending, id: 'bbbb1111-1111-4111-8111-111111111111', version: 1, paymentStatus: 'paid', viewedAt: pending.publishedAt };
const cancelled = { ...pending, id: 'cccc1111-1111-4111-8111-111111111111', version: 3, paymentStatus: 'cancelled', viewedAt: pending.publishedAt };
const amounts = { gross: '100.00', socialInsurance: '8.00', housingFund: '5.00', incomeTax: '1.00', net: '86.00' };
const historicalVersionId = '99999999-9999-4999-8999-999999999999';

async function mockPayroll(page: Page, options: {
  editor?: boolean; management?: boolean; history?: boolean; failReceipt?: boolean; withdrawOnView?: boolean;
  staleVersion?: boolean; failPublication?: boolean; delayFirstDetail?: Promise<void>; enabled?: boolean;
  assessor?: boolean; correction?: boolean; loginMode?: 'formal' | 'test';
} = {}) {
  const writes: Array<{ path: string; body: unknown }> = [];
  const reads: string[] = [];
  const access = options.management
    ? { enabled: true, subjects: [{ id: subjectId, name: pending.subjectName, capabilities: [options.editor ? 'payroll_edit' : 'payroll_view'] }] }
    : { enabled: options.enabled ?? true, subjects: [] };
  const version = { id: 'version-ui', version: 2, status: 'approved', needsUpdate: !!options.staleVersion, gross: '100.00', issues: [], approvalPath: [],
    approvalStep: 0, reviewerCount: 0, lines: [], decisions: [], exports: [], netPayments: [], payDate: '2037-03-10', netSnapshot: {
      schema: 1, payDate: '2037-03-10', sourceHash: 'fictional', totals: amounts,
      rows: [{ employeeId: 'fictional-employee', employeeName: '虚构员工甲', employeeNo: 'UX-F01', result: { status: 'ready', issues: [], evidence: {}, ...amounts } }],
    } };
  const history = { ...version, id: historicalVersionId, version: 1, status: 'voided' };
  const batch = { id: 'batch-ui', subjectId, month, payMonth: '2037-03', purpose: 'formal', status: options.history ? 'pending' : 'approved', version: 9,
    versions: options.history ? [{ ...version, status: 'pending' }, history] : [version], actors: [], events: [] };
  let viewedAt: string | null = null;
  let publicationReads = 0;
  let published = false;
  let withdrawn = false;
  await page.addInitScript(() => {
    localStorage.setItem('token', 'fictional-payslips-ui');
    localStorage.setItem('expiresAt', String(Date.now() + 600000));
  });
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1', '');
    const writing = request.method() !== 'GET';
    if (writing) writes.push({ path, body: request.postDataJSON() });
    else reads.push(path);
    let data: unknown = [];
    if (path === '/auth/me') data = { id: 'fictional-employee', name: '虚构员工甲', status: 'active', sysRole: 'employee', loginMode: options.loginMode ?? 'formal',
      businessCapabilities: {}, hrCapabilities: [], payrollAccess: access, isAssessorOnly: !!options.assessor };
    if (path === '/notifications/unread-count') data = { count: 0 };
    if (path === '/payroll/access') data = access;
    if (path === '/payroll/batches') data = [batch];
    if (path === '/payroll/batches/batch-ui') data = batch;
    if (path === '/payroll/readiness') data = { ready: false };
    if (path === '/payroll/batches/batch-ui/payslips' && url.searchParams.get('versionId') === historicalVersionId) {
      data = { canPublish: false, versionId: historicalVersionId, publishedAt: pending.publishedAt, publicationStatus: 'voided',
        receipts: [{ employeeId: 'fictional-employee', viewedAt: pending.publishedAt }] };
    } else if (path === '/payroll/batches/batch-ui/payslips') {
      if (writing && options.failPublication)
        return route.fulfill({ status: 409, json: { code: 409, message: '封账来源已更新，请重新核对批准结果' } });
      if (writing) published = true;
      else publicationReads++;
      data = { canPublish: !!options.editor && !published, versionId: version.id,
        publishedAt: published ? pending.publishedAt : null, publicationStatus: published ? 'published' : 'unpublished',
        receipts: published ? [{ employeeId: 'fictional-employee', viewedAt: publicationReads > 1 ? pending.publishedAt : null }] : [] };
    }
    if (path === '/my-payslips') data = { items: withdrawn ? [paid, cancelled] : [
      { ...pending, viewedAt, isCorrection: !!options.correction }, { ...paid, version: options.correction ? pending.version : paid.version }, cancelled,
    ],
      total: withdrawn ? 2 : 3, page: 1, pageSize: 20 };
    if (path.startsWith('/my-payslips/')) {
      const slip = [pending, paid, cancelled].find(item => item.id === path.split('/')[2]);
      if (!slip) return route.fulfill({ status: 404, json: { code: 404, message: '不可查看' } });
      if (writing) {
        if (options.withdrawOnView) {
          withdrawn = true;
          return route.fulfill({ status: 404, json: { code: 404, message: '不可查看' } });
        }
        if (options.failReceipt && !viewedAt && writes.length < 2)
          return route.fulfill({ status: 503, json: { code: 503, message: '暂不可用' } });
        viewedAt = slip.publishedAt;
        data = { viewedAt };
      } else {
        if (slip === pending) await options.delayFirstDetail;
        data = { ...slip, viewedAt: slip === pending ? viewedAt : slip.viewedAt, isCorrection: slip === pending && !!options.correction, ...amounts,
          plannedPayDate: '2037-03-10', paidDate: slip === paid ? '2037-03-11' : null,
          ...(slip === pending ? { attendance: [{ month, monthUnits: '22', employmentUnits: '18', absenceHours: null, overtimeHours: '0' }] } : {}),
          lines: [{ code: 'fixed', attributionMonth: month, amount: '104.00' }, { code: 'adjustment', attributionMonth: '2037-01', amount: '-4.00' }] };
      }
    }
    return route.fulfill({ json: { code: 0, data } });
  });
  return { writes, reads };
}

for (const width of [1440, 1024, 390]) {
  test(`employee self-view preserves payment facts and records only a rendered detail at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const { writes, reads } = await mockPayroll(page);
    await page.goto('/dashboard');
    await page.getByRole('complementary', { name: '系统导航' }).getByRole('button', { name: '我的工资条' }).click();
    await expect(page).toHaveURL('/my-payslips');
    const list = page.locator(width === 390 ? '.mobile-result-list' : '.desktop-result-table');
    await expect(list.getByText('待发放')).toBeVisible();
    expect(writes).toEqual([]);
    expect(reads.some(path => path.startsWith('/my-payslips/'))).toBe(false);
    expect(reads).not.toContain('/payroll/access');
    await list.getByRole('button', { name: '查看工资条' }).first().click();
    const drawer = page.getByRole('dialog', { name: '工资条详情' });
    await expect(drawer.getByText('预计发放日')).toBeVisible();
    await expect(drawer.getByText('实际发放日')).toHaveCount(0);
    await expect(drawer.getByText('2037-01 归属')).toBeVisible();
    await expect(drawer.getByText('86.00 元')).toBeVisible();
    await expect.poll(() => writes.map(write => write.path)).toEqual([`/my-payslips/${pending.id}/view`]);
    await page.goBack();
    await expect(drawer).toBeHidden();
    await list.getByRole('button', { name: '查看工资条' }).nth(1).click();
    await expect(drawer.getByText('实际发放日')).toBeVisible();
    await expect(drawer.getByText('2037-03-11')).toBeVisible();
    await page.goBack();
    await list.getByRole('button', { name: '查看工资条' }).nth(2).click();
    await expect(drawer.getByText('已撤销发放')).toBeVisible();
    await expect(drawer.getByText('实际发放日')).toHaveCount(0);
    expect(writes).toHaveLength(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('failed receipt keeps detail visible and retry records first view without employee confirmation', async ({ page }) => {
  const { writes } = await mockPayroll(page, { failReceipt: true });
  await page.goto(`/my-payslips/${pending.id}`);
  const drawer = page.getByRole('dialog', { name: '工资条详情' });
  await expect(drawer.getByText('86.00 元')).toBeVisible();
  await expect(drawer.getByText('工资条已打开，查看时间暂未记录')).toBeVisible();
  await drawer.getByRole('button', { name: '重试记录查看时间' }).click();
  await expect(drawer.getByText('工资条已打开，查看时间暂未记录')).toBeHidden();
  expect(writes.map(write => write.path)).toEqual(Array(2).fill(`/my-payslips/${pending.id}/view`));
});

test('employee can expand audited attendance units and sees unavailable separately from zero', async ({ page }) => {
  await mockPayroll(page);
  await page.goto(`/my-payslips/${pending.id}`);
  const drawer = page.getByRole('dialog', { name: '工资条详情' });
  await expect(drawer.getByText('在职计薪单位')).toBeHidden();
  await drawer.getByText('考勤折算', { exact: true }).click();
  await expect(drawer.getByText('在职计薪单位')).toBeVisible();
  await expect(drawer.getByText('18', { exact: true })).toBeVisible();
  await expect(drawer.getByText('未记录', { exact: true })).toBeVisible();
  await expect(drawer.getByText('0', { exact: true })).toBeVisible();
});

test('superseded and inaccessible details cannot display wages or create receipts', async ({ page }) => {
  let finishFirstDetail!: () => void;
  const delayFirstDetail = new Promise<void>(resolve => { finishFirstDetail = resolve; });
  const { writes, reads } = await mockPayroll(page, { delayFirstDetail });
  try {
    await page.goto('/my-payslips');
    const list = page.locator('.desktop-result-table');
    await list.getByRole('button', { name: '查看工资条' }).first().click();
    await expect.poll(() => reads.includes(`/my-payslips/${pending.id}`)).toBe(true);
    await page.goBack();
    const drawer = page.getByRole('dialog', { name: '工资条详情' });
    await expect(drawer).toBeHidden();
    await list.getByRole('button', { name: '查看工资条' }).nth(1).click();
    await expect(drawer.getByText('2037-03-11')).toBeVisible();
    finishFirstDetail();
    await expect(drawer.getByText('预计发放日')).toHaveCount(0);
    await page.goto('/my-payslips/ffffffff-ffff-4fff-8fff-ffffffffffff');
    await expect(drawer.getByText('该工资条无法查看。')).toBeVisible();
    await expect(drawer.getByText('86.00 元')).toHaveCount(0);
    expect(writes).toEqual([]);
  } finally {
    finishFirstDetail();
  }
});

test('HR publishes selected approved version explicitly and refreshes per-employee receipt', async ({ page }) => {
  const { writes } = await mockPayroll(page, { management: true, editor: true });
  await page.goto(`/payroll/batches/batch-ui?subjectId=${subjectId}&month=${month}`);
  const section = page.getByRole('region', { name: '工资条发布' });
  await section.getByRole('button', { name: '发布工资条' }).click();
  expect(writes).toEqual([]);
  const confirm = page.getByRole('dialog', { name: '发布工资条', exact: true });
  await expect(confirm.getByText(/员工.*本人/)).toBeVisible();
  await confirm.getByRole('button', { name: '发布给员工' }).click();
  await expect(section.getByText('已发布', { exact: true })).toBeVisible();
  expect(writes).toEqual([{ path: '/payroll/batches/batch-ui/payslips', body: { versionId: 'version-ui' } }]);
  await expect(page.getByRole('cell', { name: '未查看', exact: true })).toBeVisible();
  await section.getByRole('button', { name: '刷新发布与回执' }).click();
  await expect(page.getByRole('cell', { name: /已查看/ })).toBeVisible();
  expect(writes).toHaveLength(1);
});

test('management payroll read-only permission cannot publish employee slips', async ({ page }) => {
  const { writes } = await mockPayroll(page, { management: true });
  await page.goto(`/payroll/batches/batch-ui?subjectId=${subjectId}&month=${month}`);
  const section = page.getByRole('region', { name: '工资条发布' });
  await expect(section.getByText('未发布', { exact: true })).toBeVisible();
  await expect(section.getByRole('button', { name: '发布工资条' })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('HR can read historical voided-version receipts while the current version awaits approval', async ({ page }) => {
  const { writes } = await mockPayroll(page, { management: true, editor: true, history: true });
  await page.goto(`/payroll/batches/batch-ui?subjectId=${subjectId}&month=${month}`);
  const batch = page.getByRole('dialog', { name: '工资批次' });
  await batch.getByText('第 2 版 · 复核 / 审批中', { exact: true }).click();
  await page.getByRole('option', { name: /第 1 版/ }).click();
  const section = batch.getByRole('region', { name: '工资条发布' });
  await expect(section.getByText('已作废', { exact: true })).toBeVisible();
  await expect(batch.getByRole('cell', { name: /已查看/ })).toBeVisible();
  await expect(section.getByRole('button', { name: '发布工资条' })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('receipt rejection after withdrawal removes the visible payslip and refreshes the list', async ({ page }) => {
  const { reads, writes } = await mockPayroll(page, { withdrawOnView: true });
  await page.goto(`/my-payslips/${pending.id}`);
  const drawer = page.getByRole('dialog', { name: '工资条详情' });
  await expect(drawer.getByText('该工资条无法查看。')).toBeVisible();
  await expect(drawer.getByText('86.00 元')).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: '重试记录查看时间' })).toHaveCount(0);
  await expect.poll(() => reads.filter(path => path === '/my-payslips').length).toBe(2);
  expect(writes).toHaveLength(1);
});

test('stale approved sources disable publication even when the response allows it', async ({ page }) => {
  const { writes } = await mockPayroll(page, { management: true, editor: true, staleVersion: true });
  await page.goto(`/payroll/batches/batch-ui?subjectId=${subjectId}&month=${month}`);
  const section = page.getByRole('region', { name: '工资条发布' });
  await expect(section.getByText('工资来源已变化，请刷新批次并核对后再发布工资条。')).toBeVisible();
  await expect(section.getByRole('button', { name: '发布工资条' })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('a publication conflict gives the reviewer the verified reason after refreshing', async ({ page }) => {
  const { writes } = await mockPayroll(page, { management: true, editor: true, failPublication: true });
  await page.goto(`/payroll/batches/batch-ui?subjectId=${subjectId}&month=${month}`);
  const section = page.getByRole('region', { name: '工资条发布' });
  await section.getByRole('button', { name: '发布工资条' }).click();
  await page.getByRole('dialog', { name: '发布工资条', exact: true }).getByRole('button', { name: '发布给员工' }).click();
  await expect(section.getByText('封账来源已更新，请重新核对批准结果')).toBeVisible();
  const unpublished = section.getByText('未发布', { exact: true });
  await expect(unpublished).toHaveCount(1);
  await expect(unpublished).toBeVisible();
  expect(writes).toHaveLength(1);
});

for (const options of [{ enabled: false }, { assessor: true }, { loginMode: 'test' as const }]) {
  test(`self-payroll navigation and direct detail are unavailable with ${Object.keys(options)[0]}`, async ({ page }) => {
    const { reads, writes } = await mockPayroll(page, options);
    await page.goto(`/my-payslips/${pending.id}`);
    await expect(page).toHaveURL('/dashboard');
    await expect(page.getByRole('complementary', { name: '系统导航' }).getByRole('button', { name: '我的工资条' })).toHaveCount(0);
    expect(reads.some(path => path.startsWith('/my-payslips'))).toBe(false);
    expect(writes).toEqual([]);
  });
}

test('a separately approved correction is distinguishable from the original for the same month and version', async ({ page }) => {
  await mockPayroll(page, { correction: true });
  await page.goto('/my-payslips');
  const rows = page.locator('.desktop-result-table').getByRole('row');
  const correction = rows.filter({ hasText: '工资补差' });
  await expect(correction).toHaveCount(1);
  await correction.getByRole('button', { name: '查看工资条' }).click();
  const drawer = page.getByRole('dialog', { name: '工资条详情' });
  await expect(drawer.getByRole('heading', { name: `${month} 工资补差 · V2` })).toBeVisible();
  await expect(drawer.getByText('预计补差实发金额')).toBeVisible();
});
