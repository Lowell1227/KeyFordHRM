import { test, expect } from '@playwright/test';

for(const width of [1440,1024,390])for(const failure of ['uncertain','stale'])test(`clear receipt actions and guided merge ${failure} at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:width===1024?768:844});
  await page.addInitScript(()=>{localStorage.setItem('token','fictional-merge');localStorage.setItem('expiresAt',String(Date.now()+600000));});
  const base={revision:1,state:'pending_review',transport:'email',sourceChannel:'referral',ownerId:'editor',demandId:null,postingId:null,positionName:'虚构设计师',parseStatus:'idle',files:[],issues:[],associatedFromIds:[],createdAt:'2037-01-01T00:00:00Z',updatedAt:'2037-01-01T00:00:00Z',mail:{receivedAt:'2037-01-01T00:00:00Z',subject:'虚构投递',bodyText:'虚构简历',mailboxName:'虚构招聘邮箱'}};
  const rows=[{...base,id:'one',candidateDraft:{name:'虚构候选甲',phone:'19900000001'},candidateMatches:[{id:'person',name:'虚构候选甲',reason:'phone'}]},
    {...base,id:'two',candidateDraft:{name:'虚构候选甲',phone:'19900000001'},duplicateCount:1},
    {...base,id:'processing',candidateDraft:{name:'虚构解析中'},parseStatus:'processing'}];
  let merged=false,fail=true;const writes:unknown[]=[];
  await page.route('**/api/v1/**',async route=>{
    const url=new URL(route.request().url()),path=url.pathname.replace('/api/v1','');let data:unknown={items:[],total:0};
    if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};
    if(path.endsWith('/mailboxes'))data=[];
    if(path==='/recruitment-demands/directories')data={departments:[],positions:[]};
    if(path==='/recruitment-intakes')data={items:merged?[]:rows,total:merged?0:3,page:1,pageSize:20};
    if(path==='/recruitment-intakes/one'||path==='/recruitment-intakes/two')data={...rows.find(row=>path.endsWith('/'+row.id)),revision:2};
    if(path==='/talents')data={items:[{id:'person',name:'虚构候选甲',phone:'19900000001',currentPosition:'虚构设计师'}],total:1};
    if(path==='/recruitment-intakes/filing-check')data={kind:'existing',message:'已匹配到同一人才',canCreate:false,matchedCandidateId:'person',limited:false,matches:[{id:'person',name:'虚构候选甲',phoneMasked:'199****0001',emailMasked:'未填写',reason:'phone',compatible:true}],identities:rows.slice(0,2).map(row=>({id:row.id,name:'虚构候选甲',phoneMasked:'199****0001',emailMasked:'未核对'}))};
    if(path==='/recruitment-intakes/merge'){
      const body=route.request().postDataJSON();writes.push(body);
      if(fail){fail=false;return route.fulfill({status:failure==='stale'?409:503,json:{message:failure==='stale'?'所选收件已更新，请重新核对':'虚构网络中断'}});}
      merged=true;data={...base,id:'one',state:'completed',candidateId:'person'};
    }
    await route.fulfill({json:{code:0,data}});
  });
  await page.goto('/recruitment/intakes');
  await expect(page.getByRole('radio',{name:'待处理',exact:true})).toBeChecked();
  if(width===390)await expect(page.getByRole('combobox',{name:'收件记录范围',exact:true})).toBeHidden();
  const list=width===390?page.locator('.intake-mobile'):page.locator('.el-table__body-wrapper');
  await expect(list.getByRole('button',{name:'查看进度',exact:true})).toBeVisible();
  await expect(list.getByText('已有人才可关联',{exact:true})).toBeVisible();
  await expect(list.getByText('疑似重复投递',{exact:true})).toBeVisible();
  await list.locator('.el-checkbox').filter({has:page.getByRole('checkbox',{name:'选择收件：虚构候选甲',exact:true})}).nth(0).click();
  await list.locator('.el-checkbox').filter({has:page.getByRole('checkbox',{name:'选择收件：虚构候选甲',exact:true})}).nth(1).click();
  await page.getByRole('button',{name:'合并入库',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'入库检查',exact:true});
  await expect(dialog).toContainText('2 条投递');await expect(dialog).toContainText('已匹配到同一人才');
  await expect(dialog.getByRole('checkbox',{name:'已核实为同一人',exact:true})).toHaveCount(0);
  await dialog.getByRole('button',{name:'追加简历',exact:true}).click();
  if(failure==='uncertain'){await expect(dialog).toContainText('结果待核实');await dialog.getByRole('button',{name:'重试入库',exact:true}).click();}
  else{await dialog.getByRole('button',{name:'刷新核对',exact:true}).click();await expect(dialog).toContainText('已匹配到同一人才');await dialog.getByRole('button',{name:'追加简历',exact:true}).click();}
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/已将 2 条投递归入同一人才/)).toBeVisible();
  expect(writes).toHaveLength(2);if(failure==='uncertain')expect(writes[0]).toEqual(writes[1]);else expect(writes[1]).toMatchObject({intakes:[{id:'one',expectedRevision:2},{id:'two',expectedRevision:2}]});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});

test('selecting a large page caps the group at20 with a working merge action',async({page})=>{
 await page.addInitScript(()=>{localStorage.setItem('token','fictional-limit');localStorage.setItem('expiresAt',String(Date.now()+600000));});
 const rows=Array.from({length:30},(_,i)=>({id:'receipt-'+i,revision:1,state:'pending_review',transport:'manual',sourceChannel:'referral',candidateDraft:{name:'虚构投递'+i},files:[],issues:[],associatedFromIds:[],parseStatus:'idle',createdAt:'2037-01-01T00:00:00Z',updatedAt:'2037-01-01T00:00:00Z'}));
 await page.route('**/api/v1/**',route=>{const u=new URL(route.request().url()),path=u.pathname.replace('/api/v1','');let data:unknown={items:[],total:0};if(path==='/auth/me')data={id:'editor',name:'虚构经办',sysRole:'employee',hrCapabilities:['recruitment_edit'],businessCapabilities:{}};if(path.endsWith('/mailboxes'))data=[];if(path==='/recruitment-demands/directories')data={departments:[],positions:[]};if(path==='/recruitment-intakes/filing-check')data={kind:'conflict',message:'请选择同一人的投递；不同人不能合并。',canCreate:false,matchedCandidateId:null,limited:false,matches:[],identities:[]};if(path.startsWith('/recruitment-intakes/receipt-'))data=rows.find(r=>path.endsWith('/'+r.id));if(path==='/recruitment-intakes')data={items:rows.slice(0,Number(u.searchParams.get('pageSize')||20)),total:30,page:1,pageSize:Number(u.searchParams.get('pageSize')||20)};return route.fulfill({json:{code:0,data}})});
 await page.goto('/recruitment/intakes');await page.locator('.el-pagination__sizes').click();await page.getByRole('option',{name:'50条/页',exact:true}).click();
 await page.locator('.el-checkbox').filter({has:page.getByRole('checkbox',{name:'选择本页待处理收件',exact:true})}).click();
 await expect(page.getByText('已选 20 条（最多20条）',{exact:true})).toBeVisible();
 await expect(page.getByRole('checkbox',{name:'选择收件：虚构投递20',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'合并入库',exact:true}).click();await expect(page.getByRole('dialog',{name:'入库检查',exact:true})).toContainText('20 条投递');
});
