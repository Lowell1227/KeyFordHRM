import {test,expect} from '@playwright/test';

for(const width of [1440,1024,390])test(`mail controls share a separate panel and filing has one current action at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:width===1024?768:844});
  await page.addInitScript(()=>{localStorage.setItem('token','fictional-focus');localStorage.setItem('expiresAt',String(Date.now()+3600000));});
  const row={id:'receipt',revision:1,state:'pending_review',transport:'manual',sourceChannel:'referral',ownerId:'editor',candidateDraft:null,files:[],issues:[],associatedFromIds:[],parseStatus:'idle',createdAt:'2037-01-01T00:00:00Z',mail:{subject:'虚构未核对的很长邮件主题 | 应聘虚构岗位 | 招聘平台',bodyText:'虚构简历正文'}};
  const check={kind:'unidentified',message:'身份信息不足，请先识别简历',canCreate:false,matchedCandidateId:null,limited:false,matches:[],identities:[{id:'receipt',name:'',phoneMasked:'未核对',emailMasked:'未核对'}]};
  const statusQueries:string[]=[];let fail=false;
  await page.route('**/api/v1/**',async route=>{
    const url=new URL(route.request().url()),p=url.pathname.replace('/api/v1','');let data:unknown={items:[],total:0};
    if(p==='/auth/me')data={id:'editor',sysRole:'employee',name:'虚构经办',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};
    if(p==='/recruitment-demands/directories')data={departments:[],positions:[]};
    if(p==='/recruitment-intakes/mailboxes')data=['a','b'].map(id=>({id,name:'虚构邮箱'+id,enabled:true,configured:true,lastSyncedAt:null}));
    if(p==='/recruitment-intakes/mailbox/status'){statusQueries.push(url.searchParams.get('mailboxId')||'');data={configured:true,lastSyncedAt:null,progress:{status:'completed',phase:'done',processed:2,total:2,synced:1,pendingConfirmation:0,ignored:1,skipped:0,failed:0,hasMore:false,startedAt:'2037-01-01T00:00:00Z',finishedAt:'2037-01-01T00:01:00Z'}};}
    if(p.endsWith('/automation'))data={readEnabled:false,cleanupEnabled:false};
    if(p==='/recruitment-intakes')data={items:[{...row,filingCheck:check}],total:1};
    if(p==='/recruitment-intakes/receipt')data=row;
    if(p==='/recruitment-intakes/filing-check'){if(fail){fail=false;return route.fulfill({status:503,json:{message:'虚构预检暂不可用'}});}data=check;}
    await route.fulfill({json:{code:0,data}});
  });
  await page.goto('/recruitment/intakes');
  const panel=page.getByRole('region',{name:'招聘邮箱',exact:true});await expect(panel).toBeVisible();
  expect(await panel.locator('xpath=ancestor::*[contains(@class,"business-list-page__results")]').count()).toBe(0);
  await panel.getByRole('combobox',{name:'选择招聘邮箱',exact:true}).press('Enter');await page.getByRole('option',{name:'虚构邮箱b',exact:true}).click();
  await expect(panel).toContainText('本批读取完成');await expect(panel.getByRole('button',{name:'收取邮件',exact:true})).toBeEnabled();expect(statusQueries).toContain('b');await page.screenshot({path:`D:/HRM-private-audits/20261208-intake-focus/mail-panel-${width}.png`,animations:'disabled'});
  await expect(panel.getByRole('button',{name:'运行记录',exact:true})).toBeHidden();await panel.getByText('读取结果与时间',{exact:true}).click();await expect(panel.getByRole('button',{name:'运行记录',exact:true})).toBeVisible();
  const list=width===390?page.locator('.intake-mobile'):page.locator('.el-table__body-wrapper');
  await list.getByRole('button',{name:'识别简历',exact:true}).click();
  let dialog=page.getByRole('dialog',{name:'入库检查',exact:true});await expect(dialog.locator('.filing-footer button')).toHaveCount(1);await expect(dialog.locator('.filing-footer')).toContainText('识别简历');await page.screenshot({path:`D:/HRM-private-audits/20261208-intake-focus/one-action-${width}.png`,animations:'disabled'});
  await dialog.locator('.el-dialog__headerbtn').click();fail=true;await list.getByRole('button',{name:'识别简历',exact:true}).click();
  dialog=page.getByRole('dialog',{name:'入库检查',exact:true});await expect(dialog.getByRole('button',{name:'重试检查',exact:true})).toBeEnabled();await dialog.getByRole('button',{name:'重试检查',exact:true}).click();await expect(dialog).toContainText('身份信息不足');
  await dialog.getByText('本次投递 1 条',{exact:true}).click();await dialog.getByRole('button',{name:'核对这份',exact:true}).click();
  dialog=page.getByRole('dialog',{name:'核对身份',exact:true});await expect(dialog.getByRole('button',{name:'识别简历',exact:true})).toHaveCount(0);await expect(dialog.getByRole('button',{name:'其他方式',exact:true})).toBeVisible();
  await dialog.getByRole('textbox',{name:'核对姓名',exact:true}).fill('虚构待保存人');await dialog.locator('.el-dialog__headerbtn').click();
  const warning=page.getByRole('dialog',{name:'尚未保存',exact:true});await warning.getByRole('button',{name:'继续填写',exact:true}).click();await expect(dialog.getByRole('textbox',{name:'核对姓名',exact:true})).toHaveValue('虚构待保存人');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
