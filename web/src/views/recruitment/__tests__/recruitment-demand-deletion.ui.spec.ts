import { test, expect } from '@playwright/test';

for (const width of [1440, 1024, 390]) {
  test(`demand deletion retains its reason on conflict and exposes read-only history at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const row = { id: 'synthetic-demand', revision: 3, sourceKind: 'local', sourceState: 'approved', deptId: 'dept', positionId: 'job',
      departmentName: '虚构部门', positionName: '虚构删除验证岗', approvedHeadcount: 2, requestedHeadcount: 2,
      usable: true, issues: [] as string[], allowedActions: ['withdraw', 'delete'], events: [], deletedAt: null as string | null,
      deletedByName: '虚构招聘经办', deletionReason: null as string | null };
    let attempts = 0;
    await page.addInitScript(() => { localStorage.setItem('token','synthetic-deletion-ui');localStorage.setItem('expiresAt',String(Date.now()+600000)); });
    const envelope = (data: unknown) => ({ contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });
    await page.route('**/api/v1/**', route => {
      const url = new URL(route.request().url()), endpoint = url.pathname.replace('/api/v1','');
      if (endpoint === '/auth/me') return route.fulfill(envelope({ id: 'editor', sysRole: 'employee', name: '虚构招聘经办', hrCapabilities: ['recruitment_edit'], businessCapabilities: {} }));
      if (endpoint === '/recruitment-demands/status') return route.fulfill(envelope({ configured: false, missing: [], readOnly: true }));
      if (endpoint === '/recruitment-demands') {
        const show = (url.searchParams.get('recordScope') === 'deleted') === !!row.deletedAt;
        return route.fulfill(envelope({ items: show ? [row] : [], total: show ? 1 : 0 }));
      }
      if (endpoint === '/recruitment-demands/synthetic-demand') return route.fulfill(envelope(row));
      if (endpoint === '/recruitment-postings') return route.fulfill(envelope({ items: [], total: 0 }));
      if (endpoint === '/recruitment-demands/synthetic-demand/delete') {
        const body = route.request().postDataJSON();expect(body.reason).toBe('虚构测试已结束');attempts++;
        if (attempts === 1) { row.revision=4;return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: '招聘需求已更新，请重新核对' }) }); }
        expect(body.expectedRevision).toBe(4); row.revision=5;row.deletedAt='2037-01-01T00:00:00Z';row.deletionReason=body.reason;row.allowedActions=[];row.usable=false;row.issues=['招聘需求已删除，不能用于新的应聘关联或录用提交'];
        return route.fulfill(envelope(row));
      }
      return route.fulfill(envelope(null));
    });
    await page.goto('/recruitment/demands');
    const list = page.locator(width < 768 ? '.mobile-result-list' : '.desktop-result-table');
    await list.getByRole('button',{name:'删除',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'删除招聘需求',exact:true});
    await dialog.getByRole('button',{name:'删除需求',exact:true}).click();
    await expect(dialog.getByText('请填写删除原因',{exact:true})).toBeVisible();
    await dialog.getByRole('textbox',{name:'删除原因',exact:true}).fill('虚构测试已结束');
    await dialog.getByRole('button',{name:'删除需求',exact:true}).click();
    await expect(dialog).toContainText('招聘需求已更新');
    await expect(dialog.getByRole('textbox',{name:'删除原因',exact:true})).toHaveValue('虚构测试已结束');
    await dialog.getByRole('button',{name:'重新核对',exact:true}).click();
    await dialog.getByRole('button',{name:'删除需求',exact:true}).click();
    await expect(dialog).not.toBeVisible();
    await expect(list.getByText(row.positionName,{exact:true})).toHaveCount(0);
    await page.getByRole('combobox',{name:'招聘需求记录范围',exact:true}).press('ArrowDown');
    await page.getByRole('option',{name:'已删除',exact:true}).click();
    await list.getByRole('button',{name:width<768?'查看需求':'查看',exact:true}).click();
    const detail=page.getByRole('dialog',{name:'招聘需求详情',exact:true});
    await expect(detail.getByTestId('demand-deleted-notice')).toContainText('虚构测试已结束');
    await expect(detail.getByRole('button',{name:'删除',exact:true})).toHaveCount(0);
    await expect(detail.getByRole('button',{name:'撤销需求',exact:true})).toHaveCount(0);
    await expect(detail.getByText('需处理的异常',{exact:true})).toHaveCount(0);
    await expect(detail.locator('.el-tag--info').filter({hasText:'已删除'})).toBeVisible();
    await expect(detail.getByRole('region',{name:'外部职位与收件',exact:true})).toBeVisible();
    await expect(detail.getByRole('button',{name:'登记外部职位',exact:true})).toBeDisabled();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  });
}

test('deleted history and work queues switch atomically in both directions', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('token','synthetic-filter-ui');localStorage.setItem('expiresAt',String(Date.now()+600000)); });
  await page.route('**/api/v1/**', route => {
    const endpoint = new URL(route.request().url()).pathname;
    const data = endpoint.endsWith('/auth/me') ? { id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit','recruitment_demand_review'],businessCapabilities:{} }
      : endpoint.endsWith('/status') ? { configured:false,missing:[],readOnly:true } : {items:[],total:0};
    return route.fulfill({contentType:'application/json',body:JSON.stringify({code:0,data})});
  });
  await page.goto('/recruitment/demands?workQueue=review');
  await page.getByRole('combobox',{name:'招聘需求记录范围',exact:true}).press('ArrowDown');
  await page.getByRole('option',{name:'已删除',exact:true}).click();
  await expect(page).toHaveURL(/recordScope=deleted/);
  expect(new URL(page.url()).searchParams.has('workQueue')).toBe(false);
  await expect(page.getByRole('combobox',{name:'招聘需求记录范围',exact:true}).locator('..').locator('..')).toContainText('已删除');
  await page.getByRole('combobox',{name:'招聘需求办理范围',exact:true}).press('ArrowDown');
  await page.getByRole('option',{name:'待我审核',exact:true}).click();
  await expect(page).toHaveURL(/workQueue=review/);
  expect(new URL(page.url()).searchParams.has('recordScope')).toBe(false);
});
