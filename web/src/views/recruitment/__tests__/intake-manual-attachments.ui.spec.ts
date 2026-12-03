import {test,expect} from '@playwright/test';
for(const width of [1440,1024,390])test(`simple intake hierarchy and selected manual attachment at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:900});await page.addInitScript(()=>{localStorage.setItem('token','fictional-editor');localStorage.setItem('expiresAt',String(Date.now()+600000));});
 let row:any={id:'manual20',revision:1,state:'needs_material',transport:'email',ownerId:'editor',sourceChannel:'referral',sourceNotes:'',positionName:'虚构设计师',candidateDraft:{name:'虚构候选人'},applicationDraft:{},files:[],associatedFromIds:[],associatedToId:null,issues:['file_too_large'],parseStatus:'idle',createdAt:'2037-01-02T00:00:00Z',updatedAt:'2037-01-02T00:00:00Z',mail:{subject:'虚构大作品集',receivedAt:'2037-01-02T00:00:00Z',bodyText:'',mailboxName:'虚构邮箱'}};
 const writes:string[]=[];let directories=0;
 await page.route('**/api/v1/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname.replace('/api/v1','');let data:unknown={items:[],total:0};if(req.method()!=='GET')writes.push(path);
 if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};
 if(path==='/recruitment-intakes/mailboxes')data=[{id:'recruitment-mail',name:'虚构邮箱',enabled:true,configured:true}];
 if(path==='/recruitment-intakes/mailbox/status')data={configured:true,progress:null,lastSyncedAt:null};
 if(path==='/recruitment-intakes/mail-reviews')data={items:[],total:1};
 if(path==='/recruitment-intakes/manual20')data=row;
 if(path.endsWith('/mail-attachments')){directories++;data={revision:row.revision,items:[{id:'2',fileName:'portfolio.pdf',mimeType:'application/pdf'},{id:'3',fileName:'other.pdf',mimeType:'application/pdf'}]};}
 if(path.endsWith('/extract')){expect(req.postDataJSON()).toEqual({expectedRevision:1,partId:'2'});row={...row,revision:2,state:'pending_review',issues:[],files:[{id:'f1',fileName:'portfolio.pdf',mimeType:'application/pdf',fileSize:13*1024*1024,url:'/recruitment-intakes/manual20/files/f1',createdAt:'2037-01-02T00:00:00Z'}]};data=row;}
 if(path.endsWith('/files/f1')){await route.fulfill({contentType:'application/pdf',body:'%PDF-1.4\n%%EOF'});return;}
 await route.fulfill({json:{code:0,data}});
 });
 await page.goto('/recruitment/intakes');await expect(page.getByRole('button',{name:'添加简历',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'收取邮件',exact:true})).toBeVisible();await expect(page.getByRole('tab',{name:/待确认邮件/})).toBeVisible();await expect(page.getByRole('button',{name:'待确认邮件',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'更多接收操作',exact:true}).click();await expect(page.getByRole('menuitem',{name:'登记待收',exact:true})).toBeVisible();await page.keyboard.press('Escape');
 await page.goto('/recruitment/intakes?intakeId=manual20');const detail=page.getByRole('dialog',{name:'简历接收详情',exact:true});await expect(detail).toBeVisible();expect(directories).toBe(0);expect(writes).toEqual([]);
 await detail.getByRole('button',{name:'提取附件',exact:true}).click();await expect(detail.getByRole('region',{name:'原邮件附件',exact:true})).toContainText('20MB');await detail.getByRole('button',{name:'提取 portfolio.pdf',exact:true}).click();await expect(detail).toContainText('附件已提取');await expect(detail.getByTitle('简历PDF预览',{exact:true})).toBeVisible();
 await detail.getByLabel('上传附件',{exact:true}).evaluate(element=>{const data=new DataTransfer();data.items.add(new File([new Uint8Array(20*1024*1024+1)],'too-large.pdf',{type:'application/pdf'}));(element as HTMLInputElement).files=data.files;element.dispatchEvent(new Event('change',{bubbles:true}));});await expect(detail).toContainText('不能超过20MB');expect(writes).toEqual(['/recruitment-intakes/manual20/extract']);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});

for(const status of [409,503])test(`certain extraction rejection ${status} explains the reason and leaves upload available`,async({page})=>{
 await page.addInitScript(()=>{localStorage.setItem('token','fictional-editor');localStorage.setItem('expiresAt',String(Date.now()+600000));});let directories=0;
 const row={id:'rejected',revision:1,state:'needs_material',transport:'email',ownerId:'editor',sourceChannel:'referral',candidateDraft:{name:'虚构候选人'},files:[],associatedFromIds:[],issues:['file_too_large'],parseStatus:'idle',mail:{subject:'虚构资料',receivedAt:'2037-01-02T00:00:00Z'}};
 await page.route('**/api/v1/**',async route=>{const path=new URL(route.request().url()).pathname.replace('/api/v1','');let data:unknown={items:[],total:0};if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};if(path==='/recruitment-intakes/rejected')data=row;
  if(path.endsWith('/mail-attachments')){if(++directories>1)return route.fulfill({status:503,json:{message:'原邮件目录暂不可读取'}});data={revision:1,items:[{id:'2',fileName:'fictional.pdf',mimeType:'application/pdf'}]};}
  if(path.endsWith('/extract'))return route.fulfill({status,json:{message:'原邮件附件暂不可提取，可重试或从邮箱下载后上传',data:{reason:'INTAKE_EXTRACTION_REJECTED'}}});await route.fulfill({json:{code:0,data}});
 });
 await page.goto('/recruitment/intakes?intakeId=rejected');const detail=page.getByRole('dialog',{name:'简历接收详情',exact:true});await detail.getByRole('button',{name:'提取附件',exact:true}).click();await detail.getByRole('button',{name:'提取 fictional.pdf',exact:true}).click();await expect(detail).toContainText('原邮件附件暂不可提取');await expect(detail.getByRole('button',{name:'上传附件',exact:true})).toBeEnabled();await expect(detail.getByRole('button',{name:'核对附件',exact:true})).toHaveCount(0);
 await detail.getByRole('button',{name:'提取附件',exact:true}).click();await detail.getByRole('button',{name:'提取附件',exact:true}).click();await expect(detail).toContainText('原邮件目录暂不可读取');await expect(detail.getByRole('button',{name:'提取 fictional.pdf',exact:true})).toHaveCount(0);
});
