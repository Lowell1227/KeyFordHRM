import { test, expect } from '@playwright/test';

for(const width of [1440,1024,390]) {
  test(`mail classification stays simple and recoverable at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:844});
    let classification='uncertain',failed=false;
    await page.addInitScript(()=>{localStorage.setItem('token','synthetic-mail-review');localStorage.setItem('expiresAt',String(Date.now()+600000));});
    await page.route('**/api/v1/**',async route=>{
      const path=new URL(route.request().url()).pathname.replace('/api/v1','');
      let data:unknown={items:[],total:0};
      if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};
      if(path.endsWith('/mailboxes'))data=[];
      if(path==='/recruitment-intakes/mail-reviews')data={items:[{id:'mail-a',revision:1,mailboxId:'recruitment-mail',mailboxName:'虚构招聘邮箱',subject:'未识别渠道：应聘资料请查收'.repeat(4),sender:'fictional@example.invalid',attachmentNames:['资料.pdf'],receivedAt:'2037-01-02T00:00:00Z',classification,classificationReason:'简历线索不足，请核对'}],total:1,page:1,pageSize:20};
      if(path==='/recruitment-intakes/mail-reviews/mail-a/classify') {
        classification=route.request().postDataJSON().classification;
        if(!failed&&classification==='resume'){failed=true;return route.fulfill({status:503,json:{message:'原邮件暂不可读取，请重试'}});}
        data={intakeId:classification==='resume'?'receipt-a':null};
      }
      if(path==='/recruitment-demands/directories')data={departments:[],positions:[]};
      await route.fulfill({json:{code:0,data}});
    });
    await page.goto('/recruitment/intakes');
    await expect(page.getByRole('tab',{name:/待确认邮件/})).toBeVisible();
    await expect(page.getByText('未识别渠道：应聘资料请查收',{exact:false})).toHaveCount(0);
    await page.getByRole('tab',{name:/待确认邮件/}).click();
    const panel=page.getByRole('region',{name:'邮件分类'});
    await expect(panel.getByText('简历线索不足，请核对',{exact:true})).toBeVisible();
    await panel.getByRole('button',{name:'作为简历',exact:true}).click();
    await expect(panel.getByText('原邮件暂不可读取，请重试',{exact:true})).toBeVisible();
    await expect(panel.getByRole('button',{name:'作为简历',exact:true})).toBeEnabled();
    await panel.getByRole('button',{name:'忽略',exact:true}).click();
    await page.getByRole('button',{name:'其他邮件',exact:true}).click();
    await expect(panel.getByRole('button',{name:'作为简历',exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  });
}

test('returns to remaining mail when the last row on the last page is classified',async({page})=>{
  let total=11;
  await page.addInitScript(()=>{localStorage.setItem('token','synthetic-mail-review');localStorage.setItem('expiresAt',String(Date.now()+600000));});
  await page.route('**/api/v1/**',async route=>{
    const url=new URL(route.request().url()),path=url.pathname.replace('/api/v1','');let data:unknown={items:[],total:0};
    if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};
    if(path.endsWith('/mailboxes'))data=[];
    if(path==='/recruitment-demands/directories')data={departments:[],positions:[]};
    if(path==='/recruitment-intakes/mail-reviews'){
      const pageNo=Number(url.searchParams.get('page')||1);
      const row={id:'last',revision:1,subject:pageNo===2?'最后一页邮件':'剩余待确认邮件',sender:'fictional@example.invalid',attachmentNames:[],receivedAt:'2037-01-01T00:00:00Z',classification:'uncertain',classificationReason:'待确认'};
      data={items:pageNo===2&&total===10?[]:[row],total,page:pageNo,pageSize:10};
    }
    if(path==='/recruitment-intakes/mail-reviews/last/classify'){total=10;data={intakeId:null};}
    await route.fulfill({json:{code:0,data}});
  });
  await page.goto('/recruitment/intakes');await page.getByRole('tab',{name:/待确认邮件/}).click();
  const panel=page.getByRole('region',{name:'邮件分类'});await panel.locator('.btn-next').click();
  await expect(panel.getByText('最后一页邮件',{exact:true})).toBeVisible();await panel.getByRole('button',{name:'忽略',exact:true}).click();
  await expect(panel.getByText('剩余待确认邮件',{exact:true})).toBeVisible();
});

test('refresh reloads the visible pending-mail tab as well as its count',async({page})=>{
 await page.addInitScript(()=>{localStorage.setItem('token','fictional-editor');localStorage.setItem('expiresAt',String(Date.now()+600000));});let subject='旧待确认邮件';
 await page.route('**/api/v1/**',async route=>{const path=new URL(route.request().url()).pathname.replace('/api/v1','');let data:unknown={items:[],total:0};if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};if(path==='/recruitment-intakes/mail-reviews')data={items:[{id:'mail',revision:1,subject,attachmentNames:[],receivedAt:'2037-01-02T00:00:00Z',classification:'uncertain',classificationReason:'待核对'}],total:1};await route.fulfill({json:{code:0,data}});});
 await page.goto('/recruitment/intakes');await page.getByRole('tab',{name:/待确认邮件/}).click();const panel=page.getByRole('region',{name:'邮件分类'});await expect(panel).toContainText('旧待确认邮件');subject='新待确认邮件';await page.getByRole('button',{name:'刷新收件列表',exact:true}).click();await expect(panel).toContainText('新待确认邮件');await expect(panel).not.toContainText('旧待确认邮件');
});
test('reselecting an applied INBOX preserves its read start',async({page})=>{
  await page.addInitScript(()=>{localStorage.setItem('token','synthetic-mail-config');localStorage.setItem('expiresAt',String(Date.now()+600000));});
  await page.route('**/api/v1/**',async route=>{
    const path=new URL(route.request().url()).pathname.replace('/api/v1','');let data:unknown={items:[],total:0};
    if(path==='/auth/me')data={id:'admin',name:'虚构管理员',sysRole:'system_admin',hrCapabilities:[],businessCapabilities:{}};
    if(path==='/system/configurations/recruitment-mail')data={id:'recruitment-mail',title:'招聘邮箱',description:'虚构配置',revision:2,appliedRevision:2,source:'database',encryptionReady:true,verification:'passed',verifiedAt:null,testKind:'connection',requiresSample:false,fields:[{key:'RECRUITMENT_MAIL_FOLDER',label:'指定文件夹',type:'string',configured:true,value:'INBOX'},{key:'RECRUITMENT_MAIL_AUTHORIZED_FROM',label:'允许读取起始时间',type:'datetime',configured:true,value:'2037-01-01T00:00:00Z'}]};
    await route.fulfill({json:{code:0,data}});
  });
  await page.goto('/system/configurations/recruitment-mail?mailbox=recruitment-mail');
  const field=page.getByRole('combobox',{name:'允许读取起始时间',exact:true});
  const before=await field.inputValue();await page.getByRole('button',{name:'使用收件箱 INBOX',exact:true}).click();
  await expect(field).toHaveValue(before);
});
