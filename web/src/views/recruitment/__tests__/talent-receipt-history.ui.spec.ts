import {test,expect} from '@playwright/test';
for(const width of [1440,1024,390])test(`talent receipt history is paged, readable and editor scoped at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:844});await page.addInitScript(()=>{localStorage.setItem('token','fictional-receipts');localStorage.setItem('expiresAt',String(Date.now()+600000));});
 const candidate={id:'person',editVersion:'v1',name:'虚构投递人才',phone:'19900000001',sourceChannel:'referral',gender:'unknown',status:'new',tags:[],files:[],shares:[],followUps:[],updatedAt:'2037-01-01T00:00:00Z'};
 let reader=false;const reads:number[]=[],writes:string[]=[];
 await page.route('**/api/v1/**',route=>{
  const u=new URL(route.request().url()),path=u.pathname.replace('/api/v1','');let data:unknown=[];
  if(route.request().method()!=='GET')writes.push(path);
  if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:[reader?'recruitment_view':'recruitment_edit'],businessCapabilities:{}};
  if(path==='/talents')data={items:[candidate],total:1};
  if(path==='/talents/person')data=candidate;
  if(path.endsWith('/owners'))data={items:[],total:0};
  if(path==='/recruitment-intakes'){
   expect(u.searchParams.get('candidateId')).toBe('person');const current=Number(u.searchParams.get('page'));reads.push(current);
   data={items:[{id:'receipt-'+current,revision:1,state:current===1?'closed':'completed',associatedToId:current===1?'root':null,candidateId:'person',transport:'email',sourceChannel:'referral',positionName:'虚构设计师',files:[{id:'file',fileName:'虚构简历.pdf'}],mail:{subject:'虚构第'+current+'次投递',mailboxName:'虚构邮箱'+current,receivedAt:'2037-01-0'+current+'T00:00:00Z'},issues:[],associatedFromIds:[],createdAt:'2037-01-01T00:00:00Z',updatedAt:'2037-01-01T00:00:00Z'}],total:7,page:current,pageSize:5};
  }
  return route.fulfill({json:{code:0,data}});
 });
 await page.goto('/talents?candidateId=person');const drawer=page.getByRole('dialog',{name:candidate.name,exact:true});
 await drawer.getByRole('tab',{name:'资料与简历',exact:true}).click();expect(reads).toEqual([]);
 await drawer.getByText('投递记录',{exact:true}).click();const history=drawer.getByRole('region',{name:'人才投递记录',exact:true});
 await expect(history).toContainText('虚构邮箱1');await expect(history).toContainText('已合并');
 await expect(history.getByRole('link',{name:/查看投递与简历/})).toHaveAttribute('href',/intakeId=receipt-1/);
 await history.locator('.btn-next').click();await expect(history).toContainText('虚构邮箱2');expect(reads).toEqual([1,2]);expect(writes).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 reader=true;await page.reload();await drawer.getByRole('tab',{name:'资料与简历',exact:true}).click();await expect(drawer.getByText('投递记录',{exact:true})).toHaveCount(0);expect(reads).toEqual([1,2]);
});
