import {test,expect} from '@playwright/test';

test('classify fictional inbox mail through the real backend without auto-creating talent',async({page})=>{
  test.skip(process.env.HRM_INBOX_FIXTURE_PREVIEW!=='true','Requires the owned fictional inbox bootstrap at port 25236');
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/login');const loginResponse=page.waitForResponse(r=>r.url().endsWith('/auth/test-login')&&r.request().method()==='POST');await page.getByTestId('preview-login').click();expect((await loginResponse).status()).toBe(200);await expect(page.getByTestId('preview-badge')).toBeVisible();
  const countTalents=()=>page.evaluate(async()=>{const response=await fetch('/api/v1/talents?page=1&pageSize=1',{headers:{Authorization:'Bearer '+localStorage.getItem('token')}});if(!response.ok)throw Error('Fictional talent count failed');return (await response.json()).data.total as number;});
  const before=await countTalents();await page.goto('/recruitment/intakes');
  const sync=page.getByRole('button',{name:'读取招聘邮箱',exact:true});await expect(sync).toBeEnabled();
  await sync.click();await expect(page.getByText(/虚构收件箱演练：简历/)).toBeVisible();
  await page.getByRole('button',{name:'待确认邮件',exact:true}).click();
  const panel=page.getByRole('region',{name:'邮件分类'});
  await expect(panel.getByText('虚构新渠道资料请查收',{exact:true})).toBeVisible();
  for(const width of [1440,1024,390]){
    await page.setViewportSize({width,height:844});
    await expect(panel.getByRole('button',{name:'作为简历',exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.screenshot({path:`../test-results/inbox-real/inbox-classification-${width}.png`,fullPage:true});
  }
  await panel.getByRole('button',{name:'作为简历',exact:true}).click();
  const drawer=page.getByRole('dialog',{name:'简历收件详情',exact:true});await expect(drawer).toBeVisible();
  await expect(drawer.getByText('已完成入库',{exact:true})).toHaveCount(0);
  expect(await countTalents()).toBe(before);
  await drawer.getByRole('button',{name:'关闭',exact:true}).click();
  await page.getByRole('button',{name:'其他邮件',exact:true}).click();
  await expect(panel.getByText('虚构电子发票样例',{exact:true})).toBeVisible();
  await expect(panel.getByRole('button',{name:'作为简历',exact:true})).toBeVisible();
  await sync.click();await expect(page.getByText(/跳过 3 条/)).toBeVisible();
  expect(await countTalents()).toBe(before);expect(errors).toEqual([]);
});
