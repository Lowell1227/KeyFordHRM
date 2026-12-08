import { test, expect } from '@playwright/test';

for(const width of [1440,1024,390])test(`intake list focuses receipt, demand, material and clear actions at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:width===1024?768:900});
  await page.addInitScript(()=>{localStorage.setItem('token','fictional-list');localStorage.setItem('expiresAt',String(Date.now()+600000));});
  const base={revision:1,state:'pending_review',transport:'email',sourceChannel:'referral',ownerId:'editor',ownerName:'虚构经办',demandId:null,postingId:null,positionName:null,candidateDraft:null,parseStatus:'succeeded',parseResult:{fields:{name:'虚构识别姓名',school:'虚构大学'}},files:[{id:'pdf',fileName:'虚构简历.pdf'}],issues:[],associatedFromIds:[],mail:{receivedAt:'2037-01-02T23:04:59Z',subject:'虚构应聘邮件',bodyText:'虚构简历'},createdAt:'2037-01-05T00:00:00Z',updatedAt:'2037-02-01T00:00:00Z'};
  let pending=2,countFails=false;const detailIds:string[]=[];
  const rows=[{...base,id:'identified',demandId:'demand',demand:{positionName:'虚构设计师',departmentName:'虚构设计部',deleted:false}},
    {...base,id:'manual',transport:'manual',candidateDraft:{name:'虚构登记姓名'},parseStatus:'idle',parseResult:null,files:[],mail:null,state:'awaiting_resume'},
    {...base,id:'completed',candidateDraft:{name:'虚构已入库'},state:'completed',candidateId:'person'},
    {...base,id:'associated',candidateDraft:{name:'虚构已关联'},state:'closed',associatedToId:'original'},
    {...base,id:'retry',candidateDraft:{name:'虚构解析未完成'},state:'needs_material',parseStatus:'failed',parseResult:null},
    {...base,id:'quarantined',candidateDraft:{name:'虚构附件无法读取'},state:'needs_material',parseStatus:'failed',parseResult:null,files:[],issues:['unsupported_attachment']}];
  await page.route('**/api/v1/**',async route=>{
    const url=new URL(route.request().url()),path=url.pathname.replace('/api/v1','');let data:unknown={items:[],total:0};
    if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};
    if(path.endsWith('/mailboxes'))data=[];
    if(path==='/recruitment-demands/directories')data={departments:[],positions:[]};
    if(path==='/recruitment-intakes')data={items:rows,total:rows.length,page:1,pageSize:20};
    if(path==='/recruitment-intakes/mail-reviews'){
      if(countFails&&url.searchParams.get('pageSize')==='1')return route.fulfill({status:503,json:{message:'虚构数量读取失败'}});
      data={items:pending?[{id:'mail',revision:1,subject:'虚构待确认邮件',attachmentNames:[],receivedAt:'2037-01-03T00:00:00Z',classification:'uncertain',classificationReason:'待确认'}]:[],total:pending,page:1,pageSize:10};
    }
    if(path==='/recruitment-intakes/mail-reviews/mail/classify'){pending=0;data={intakeId:null};}
    if(/^\/recruitment-intakes\/(completed|original)$/.test(path)){detailIds.push(path.split('/').pop()!);data={...base,id:detailIds[detailIds.length-1],state:'closed'};}
    await route.fulfill({json:{code:0,data}});
  });
  await page.goto('/recruitment/intakes');
  const list=width===390?page.locator('.intake-mobile'):page.locator('.el-table__body-wrapper');
  await expect(list.getByText('虚构识别姓名',{exact:true})).toBeVisible();await expect(list.getByText('识别待核对',{exact:true})).toBeVisible();
  await expect(list.getByText('2037-01-03 07:04',{exact:true}).first()).toBeVisible();
  await expect(list.getByText('登记时间',{exact:true})).toBeVisible();await expect(list.getByText('2037-01-05 08:00',{exact:true})).toBeVisible();
  await expect(list.getByText('虚构设计部',{exact:true})).toBeVisible();await expect(list.getByText('未选需求',{exact:true}).first()).toBeVisible();
  await expect(list.getByText('附件 1 份 · 已识别 2 项',{exact:true}).first()).toBeVisible();
  await expect(list.locator('.el-tag').filter({hasText:'待核对'})).toHaveClass(/el-tag--primary/);
  await expect(list.locator('.el-tag').filter({hasText:'待收简历'})).toHaveClass(/el-tag--info/);
  await expect(list.locator('.el-tag').filter({hasText:'已入库'})).toHaveClass(/el-tag--success/);
  await expect(list.locator('.el-tag').filter({hasText:'已关联'})).toHaveClass(/el-tag--info/);
  await expect(list.locator('.el-tag').filter({hasText:'待补资料'}).first()).toHaveClass(/el-tag--warning/);
  const quarantined=list.locator(width===390?'article':'tbody tr').filter({hasText:'虚构附件无法读取'});await expect(quarantined.getByText('附件格式不支持，未收取 · 解析未完成',{exact:true})).toBeVisible();await expect(quarantined.getByRole('button',{name:'补充资料',exact:true})).toBeVisible();
  if(width!==390){await expect(page.locator('.el-table__header-wrapper th')).toHaveCount(6);await expect(page.locator('.el-checkbox').filter({has:page.getByRole('checkbox',{name:'选择本页待处理收件',exact:true})})).toBeVisible();expect(await page.locator('.el-table__body-wrapper .el-scrollbar__wrap').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);}
  const pendingButton=page.getByRole('tab',{name:/待确认邮件/});await expect(pendingButton).toContainText('2');await pendingButton.click();
  const panel=page.getByRole('region',{name:'邮件分类'});await panel.getByRole('button',{name:'忽略',exact:true}).click();await expect(pendingButton).toContainText('0');
  countFails=true;await page.getByRole('button',{name:'刷新收件列表',exact:true}).click();await expect(pendingButton).toContainText('数量待核实');
  await page.getByRole('tab',{name:'简历列表',exact:true}).click();await expect(list.getByRole('button',{name:'查看简历',exact:true})).toBeVisible();await list.getByRole('button',{name:'查看原收件',exact:true}).click();await expect.poll(()=>detailIds).toContain('original');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
