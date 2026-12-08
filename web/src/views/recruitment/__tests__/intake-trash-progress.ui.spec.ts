import {test,expect} from '@playwright/test';

for(const width of [1440,1024,390])test(`receipt trash and real read progress remain recoverable at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:width===1024?768:900});await page.addInitScript(()=>{localStorage.setItem('token','fictional-trash');localStorage.setItem('expiresAt',String(Date.now()+600000));});
  let row={id:'receipt',revision:1,state:'pending_review',transport:'manual',mail:{mailboxName:'虚构招聘邮箱',mailboxAccount:'fictional@example.invalid',subject:'虚构简历',receivedAt:'2037-01-03T00:00:00Z',bodyText:'虚构简历正文'},ownerId:'editor',candidateDraft:{name:'虚构可恢复收件'},sourceChannel:'referral',positionName:'虚构设计师',files:[],associatedFromIds:[],parseStatus:'idle',issues:[],createdAt:'2037-01-01T00:00:00Z',updatedAt:'2037-01-01T00:00:00Z',deletedAt:null as string|null};
  let progress:Record<string,unknown>|null=null,finishRead!:()=>void;const writes:string[]=[];
  await page.route('**/api/v1/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1','');let data:unknown={items:[],total:0};
    if(request.method()!=='GET')writes.push(path);
    if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};
    if(path==='/recruitment-demands/directories')data={departments:[],positions:[]};
    if(path==='/recruitment-intakes/mailboxes')data=[{id:'mailbox',name:'虚构邮箱',enabled:true,configured:true,lastSyncedAt:null}];
    if(path==='/recruitment-intakes/mailbox/status')data={configured:true,lastSyncedAt:'2036-12-31T00:00:00Z',progress};
    if(path==='/recruitment-intakes/mailbox/sync'){
      progress={requestId:request.postDataJSON().requestId,status:'running',phase:'importing',processed:1,total:2,limit:10,synced:1,skipped:0,failed:0,pendingConfirmation:0,ignored:0,hasMore:true,startedAt:'2037-01-01T00:00:00Z',finishedAt:null};
      await new Promise<void>(resolve=>{finishRead=resolve;});progress={...progress,status:'completed',phase:'done',processed:2,ignored:1,finishedAt:'2037-01-01T00:01:00Z'};data={configured:true,synced:1,skipped:0,failed:0,ignored:1,complete:true,hasMore:true,progress};
    }
    if(path==='/recruitment-intakes'){
      const deleted=url.searchParams.get('recordScope')==='deleted',items=!!row.deletedAt===deleted?[row]:[];data={items,total:items.length,page:1,pageSize:20};
    }
    if(path==='/recruitment-intakes/receipt/delete'){row={...row,revision:row.revision+1,deletedAt:'2037-01-02T00:00:00Z'};data=row;}
    if(path==='/recruitment-intakes/receipt/restore'){row={...row,revision:row.revision+1,deletedAt:null};data=row;}
    if(path==='/recruitment-intakes/receipt')data={...row,events:[{id:'event',action:'delete_intake',actorName:'虚构经办',createdAt:'2037-01-02T00:00:00Z'}]};
    await route.fulfill({json:{code:0,data}});
  });
  await page.goto('/recruitment/intakes');if(width===390)await page.getByRole('button',{name:'更多筛选',exact:true}).click();await expect(page.getByRole('region',{name:'邮箱读取进度',exact:true})).toContainText('已有读取记录');await page.getByRole('button',{name:'收取邮件',exact:true}).click();
  const status=page.getByRole('region',{name:'邮箱读取进度',exact:true});await expect(status).toContainText('已处理 1 / 2 封');await expect(page.getByRole('button',{name:'收取邮件',exact:true})).toBeDisabled();
  finishRead();await expect(status).toContainText('本批读取完成');await expect(status).toContainText('新增简历 1 份');await expect(status).toContainText('其他邮件 1 封');await expect(page.getByRole('region',{name:'招聘邮箱',exact:true}).getByRole('button',{name:'继续读取',exact:true})).toBeVisible();
  const surface=width===390?page.locator('.intake-mobile'):page.locator('.el-table__body-wrapper');await surface.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitem',{name:'删除',exact:true}).click();
  const confirm=page.getByRole('dialog',{name:'删除收件',exact:true});await expect(confirm).toContainText('不会删除原邮件、人才或应聘');await confirm.getByRole('button',{name:'删除',exact:true}).click();await expect(surface.getByText('虚构可恢复收件',{exact:true})).toHaveCount(0);
  const scope=page.getByRole('combobox',{name:'收件记录范围',exact:true});await scope.press('Enter');await page.getByRole('option',{name:'已删除',exact:true}).click();await expect(surface.getByText('虚构可恢复收件',{exact:true})).toBeVisible();
  await surface.getByRole('button',{name:'查看详情',exact:true}).click();const drawer=page.getByRole('dialog',{name:'简历接收详情',exact:true});await expect(drawer.getByText('收件已删除，可恢复后继续办理',{exact:true})).toBeVisible();await expect(drawer.getByRole('textbox',{name:'候选人姓名',exact:true})).toHaveCount(0);
  await expect(drawer.getByTestId('intake-source-mailbox')).toHaveText('来源邮箱：虚构招聘邮箱 · fictional@example.invalid');
  await expect(drawer.getByRole('region',{name:'收件摘要',exact:true})).toContainText('登记时间 · 2037-01-01');
  await drawer.getByRole('button',{name:'恢复',exact:true}).click();await expect(drawer.getByRole('textbox',{name:'候选人姓名',exact:true})).toHaveValue('虚构可恢复收件');
  expect(writes.filter(path=>path!=='/recruitment-intakes/mailbox/sync')).toEqual(['/recruitment-intakes/receipt/delete','/recruitment-intakes/receipt/restore']);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
