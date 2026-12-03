import {test,expect} from '@playwright/test';
for(const width of [1440,390])test(`unparsed mail is recognizable and demand matching is visible at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:900});await page.addInitScript(()=>{localStorage.setItem('token','fictional-mail-match');localStorage.setItem('expiresAt',String(Date.now()+600000));});
 const row={id:'receipt-mail',revision:1,state:'pending_review',transport:'email',ownerId:'editor',ownerName:'虚构经办',sourceChannel:'referral',positionName:null,demandId:null,postingId:null,files:[],parseStatus:'idle',issues:[],associatedFromIds:[],events:[],mail:{messageId:'fictional-message',subject:'虚构设计师应聘邮件',receivedAt:'2037-01-02T08:00:00Z',bodyText:'姓名：虚构候选人',sourcePartId:'body',mailboxName:'虚构邮箱'}};
 const demand={id:'demand-a',positionName:'设计师',departmentName:'虚构设计部',deptId:'dept-a',usable:true,sourceState:'approved',approvedHeadcount:1,remainingHeadcount:1};
 await page.route('**/api/v1/**',async route=>{const path=new URL(route.request().url()).pathname.replace('/api/v1','');let data:unknown={items:[],total:0};
  if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};
  if(path.endsWith('/mailboxes'))data=[];
  if(path==='/recruitment-intakes')data={items:[row],total:1};if(path==='/recruitment-intakes/receipt-mail')data=row;
  if(path==='/recruitment-demands/directories')data={departments:[{id:'dept-a',name:'虚构设计部'}],positions:[{id:'pos-a',name:'设计师'}]};
  if(path==='/recruitment-demands/intent-options')data={items:[demand],total:1};if(path==='/recruitment-demands/demand-a')data=demand;
  await route.fulfill({json:{code:0,data}});
 });
 await page.goto('/recruitment/intakes');await expect(page.getByText('虚构设计师应聘邮件',{exact:true}).filter({visible:true})).toBeVisible();await page.getByRole('button',{name:'核对入库',exact:true}).filter({visible:true}).click();
 const drawer=page.getByRole('dialog',{name:'简历接收详情',exact:true});if(width===390)await drawer.getByRole('button',{name:'去核对',exact:true}).click();await drawer.getByText('同时建立应聘',{exact:true}).click();await expect(drawer.getByRole('radio',{name:'同时建立应聘',exact:true})).toBeChecked();
 const choice=drawer.getByRole('combobox',{name:'内部招聘需求',exact:true});await expect(choice).toBeVisible();await choice.click();await page.getByRole('option').filter({hasText:'设计师'}).click();
 await expect(drawer.getByRole('region',{name:'本次应聘',exact:true}).getByText('虚构设计部',{exact:true})).toBeVisible();await expect(drawer.getByRole('button',{name:'入库并建立应聘',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
