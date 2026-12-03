import { test, expect, type Page } from '@playwright/test';
const files=[{id:'pdf',fileName:'虚构候选人简历.pdf',mimeType:'application/pdf',fileSize:200},{id:'image',fileName:'虚构简历.png',mimeType:'image/png',fileSize:68},{id:'word',fileName:'虚构简历.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',fileSize:100}];
async function setup(page:Page,options:{processing?:boolean;noFiles?:boolean;failFile?:boolean;unparsed?:boolean;deferredFile?:Promise<void>;unsafeFile?:boolean;state?:'closed'|'completed'}={}){
 await page.addInitScript(()=>{localStorage.setItem('token','fictional-resume-preview');localStorage.setItem('expiresAt',String(Date.now()+600000));const scope=window as unknown as {resumeUrls:string[]};scope.resumeUrls=[];const create=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);URL.createObjectURL=blob=>{const url=create(blob);scope.resumeUrls.push(url);return url};URL.revokeObjectURL=url=>{scope.resumeUrls=scope.resumeUrls.filter(item=>item!==url);revoke(url)};});
 const parsed={fields:{name:'虚构识别姓名',phone:'19900000081',school:'虚构大学'},reviewItems:[]};
 const row={id:'receipt-preview',revision:options.processing?2:3,state:options.state||'pending_review',transport:'email',ownerId:'editor',sourceChannel:'referral',positionName:null,demandId:null,postingId:null,files:options.noFiles?[]:files,candidateDraft:null,applicationDraft:null,associatedFromIds:[],events:[{id:'event',action:'receive_mail_intake',actorName:'虚构经办',reason:'虚构办理历史',createdAt:'2037-01-02T08:00:00Z'}],issues:['source_unverified','posting_unverified'],parseStatus:options.unparsed?'idle':options.processing?'processing':'succeeded',parseResult:options.processing||options.unparsed?null:parsed,mail:{subject:'虚构设计师应聘邮件',receivedAt:'2037-01-02T08:00:00Z',bodyText:'姓名：虚构识别姓名\n手机号：19900000081\n教育经历：虚构大学'}};
 let reads=0,fileReads=0,fileCompleted=0;const writes:string[]=[];
 await page.route('**/api/v1/**',async route=>{const request=route.request(),path=new URL(request.url()).pathname.replace('/api/v1','');if(request.method()!=='GET')writes.push(path);let data:unknown={items:[],total:0};
  if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};
  if(path.endsWith('/mailboxes'))data=[];if(path==='/recruitment-intakes')data={items:[row],total:1};
  if(path==='/recruitment-intakes/receipt-preview'){reads++;data=options.processing&&reads>1?{...row,revision:3,parseStatus:'succeeded',parseResult:parsed}:row;}
  if(path.startsWith('/recruitment-intakes/receipt-preview/files/')){fileReads++;await options.deferredFile;if(options.unsafeFile){fileCompleted++;return route.fulfill({contentType:'text/html',body:'<h1>untrusted</h1>'});}if(options.failFile&&fileReads===1)return route.fulfill({status:503,json:{message:'暂不可用'}});fileCompleted++;return route.fulfill({contentType:path.endsWith('image')?'image/png':'application/pdf',path:path.endsWith('image')?'tests/fixtures/resume-pixel.png':'tests/fixtures/resume-preview.pdf'});}
  if(path==='/talents/check-phone')data={exists:false};
  if(path==='/recruitment-demands/directories')data={departments:[],positions:[]};
  await route.fulfill({json:{code:0,data}});
 });
 await page.goto('/recruitment/intakes?intakeId=receipt-preview');return{writes,fileReads:()=>fileReads,fileCompleted:()=>fileCompleted};
}
for(const width of [1440,1024,390])test(`resume-first detail and identified basics at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:width===1024?768:900});const session=await setup(page);
 const drawer=page.getByRole('dialog',{name:'简历接收详情',exact:true});await expect(drawer.getByRole('region',{name:'收件摘要',exact:true})).toBeVisible();
 const frame=drawer.getByTitle('简历PDF预览',{exact:true});await expect(frame).toBeVisible();await expect(frame).toHaveAttribute('src',/^blob:/);
 if(width===390){await expect(drawer.getByRole('textbox',{name:'候选人姓名',exact:true})).not.toBeVisible();await drawer.getByRole('button',{name:'去核对',exact:true}).click();}
 await expect(drawer.getByRole('textbox',{name:'候选人姓名',exact:true})).toHaveValue('虚构识别姓名');await expect(drawer.getByRole('textbox',{name:'候选人手机号',exact:true})).toHaveValue('19900000081');
 await expect(drawer.getByRole('combobox',{name:'内部招聘需求',exact:true})).toBeVisible();
 if(width===390)await drawer.getByRole('button',{name:'简历',exact:true}).click();
 else {await expect.poll(async()=>{const a=await frame.boundingBox(),b=await drawer.getByRole('region',{name:'候选人资料核对',exact:true}).boundingBox();return a!.x+a!.width-b!.x;}).toBeLessThan(2);}
 await drawer.getByRole('combobox',{name:'预览附件',exact:true}).press('Enter');await page.getByRole('option',{name:'虚构简历.png',exact:true}).click();const img=drawer.getByRole('img',{name:'虚构简历.png',exact:true});await expect(img).toBeVisible();await expect.poll(()=>img.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
 await drawer.getByRole('combobox',{name:'预览附件',exact:true}).press('Enter');await page.getByRole('option',{name:'虚构简历.docx',exact:true}).click();await expect(drawer.getByText('Word简历请下载查看',{exact:true})).toBeVisible();await expect(frame).toHaveCount(0);
 expect(await page.evaluate(()=>(window as unknown as {resumeUrls:string[]}).resumeUrls.length)).toBe(0);expect(session.writes).toEqual([]);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
test('failed preview can retry; body-only mail stays readable',async({page})=>{
 await setup(page,{failFile:true});const drawer=page.getByRole('dialog',{name:'简历接收详情',exact:true});await expect(drawer.getByRole('button',{name:'重试预览',exact:true})).toBeVisible();await drawer.getByRole('button',{name:'重试预览',exact:true}).click();await expect(drawer.getByTitle('简历PDF预览',{exact:true})).toBeVisible();
 await drawer.getByRole('combobox',{name:'预览附件',exact:true}).press('Enter');await page.getByRole('option',{name:'邮件正文',exact:true}).click();await expect(drawer.getByRole('region',{name:'邮件正文',exact:true})).toContainText('教育经历：虚构大学');
});
test('parse completion fills blanks and preserves typing done while waiting',async({page})=>{
 await setup(page,{processing:true,noFiles:true});const drawer=page.getByRole('dialog',{name:'简历接收详情',exact:true}),name=drawer.getByRole('textbox',{name:'候选人姓名',exact:true});await name.fill('虚构手填姓名');await expect(drawer.getByRole('textbox',{name:'候选人手机号',exact:true})).toHaveValue('19900000081',{timeout:7000});await expect(name).toHaveValue('虚构手填姓名');
 await drawer.getByRole('button',{name:'关闭',exact:true}).click();await expect(page.getByRole('dialog',{name:'未保存的内容',exact:true})).toBeVisible();
});
test('closing discards a late private preview response',async({page})=>{
 let finish!:()=>void;const deferredFile=new Promise<void>(resolve=>{finish=resolve});const session=await setup(page,{unparsed:true,deferredFile});await expect.poll(session.fileReads).toBe(1);
 await page.getByRole('dialog',{name:'简历接收详情',exact:true}).getByRole('button',{name:'关闭',exact:true}).click();finish();await expect.poll(session.fileCompleted).toBe(1);await expect(page.getByTitle('简历PDF预览',{exact:true})).toHaveCount(0);expect(await page.evaluate(()=>(window as unknown as {resumeUrls:string[]}).resumeUrls.length)).toBe(0);
});
test('an unexpected HTML response is never embedded as a resume',async({page})=>{
 await setup(page,{unsafeFile:true});await expect(page.getByRole('button',{name:'重试预览',exact:true})).toBeVisible();expect(await page.evaluate(()=>(window as unknown as {resumeUrls:string[]}).resumeUrls.length)).toBe(0);await expect(page.getByTitle('简历PDF预览',{exact:true})).toHaveCount(0);
});
for(const state of ['closed','completed'] as const)test(`${state} receipts retain source and history without edit actions`,async({page})=>{
 await setup(page,{state});const drawer=page.getByRole('dialog',{name:'简历接收详情',exact:true});await drawer.getByRole('button',{name:'更多收件信息',exact:true}).click();await drawer.getByRole('button',{name:'原始来源与关联记录',exact:true}).click();await expect(drawer.getByText('教育经历：虚构大学',{exact:false})).toBeVisible();await drawer.getByRole('button',{name:'收件记录',exact:true}).click();await expect(drawer.getByText('虚构办理历史',{exact:true})).toBeVisible();await expect(drawer.getByRole('textbox',{name:'候选人姓名',exact:true})).toHaveCount(0);await expect(drawer.getByRole('button',{name:'存入人才库',exact:true})).toHaveCount(0);
});
