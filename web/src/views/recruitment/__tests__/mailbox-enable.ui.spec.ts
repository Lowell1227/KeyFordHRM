import {test,expect} from '@playwright/test';

for(const width of [1440,1024,390])test(`mailbox client credential can enable receiving with one action at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:900});await page.addInitScript(()=>{localStorage.setItem('token','fictional-mailbox');localStorage.setItem('expiresAt',String(Date.now()+600000));});
  const fields:Array<{key:string;label:string;type:string;value?:string|boolean;required?:boolean;configured?:boolean}>=[
    {key:'RECRUITMENT_MAIL_ENABLED',label:'启用招聘邮箱',type:'boolean',value:false},
    {key:'RECRUITMENT_MAIL_ACCOUNT',label:'邮箱账号',type:'text',required:true,value:'fictional@example.invalid'},
    {key:'RECRUITMENT_MAIL_PASSWORD',label:'客户端授权码',type:'secret',required:true,configured:false},
    {key:'RECRUITMENT_MAIL_FOLDER',label:'指定文件夹',type:'text',required:true,value:''},
    {key:'RECRUITMENT_MAIL_AUTHORIZED_FROM',label:'允许读取起始时间',type:'datetime',required:true,value:''},
  ];
  let current={id:'recruitment-mail',title:'虚构招聘邮箱',fields,revision:1,appliedRevision:0,source:'database',encryptionReady:true,verification:'untested',testKind:'configuration'},failed=true;
  const writes:string[]=[];
  await page.route('**/api/v1/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname.replace('/api/v1','');let data:unknown={items:[],total:0};
    if(path==='/auth/me')data={id:'admin',name:'虚构管理员',sysRole:'system_admin',businessCapabilities:{}};
    if(path==='/system/configurations/recruitment-mail'){
      if(request.method()==='PUT'){
        writes.push('save');const body=request.postDataJSON();expect(body.expectedRevision).toBe(current.revision);expect(body.values.RECRUITMENT_MAIL_ENABLED).toBe(true);expect(body.values.RECRUITMENT_MAIL_FOLDER).toBe('INBOX');expect(Number.isFinite(Date.parse(body.values.RECRUITMENT_MAIL_AUTHORIZED_FROM))).toBe(true);
        if(writes.length===1)expect(body.values.RECRUITMENT_MAIL_PASSWORD).toBe('fictional-client-only');else expect(body.values.RECRUITMENT_MAIL_PASSWORD).toBeUndefined();
        current={...current,revision:current.revision+1,fields:fields.map(field=>field.type==='secret'?{...field,configured:true}:{...field,value:body.values[field.key]})};
      }data=current;
    }
    if(path.endsWith('/test')){writes.push('test');expect(request.postDataJSON().expectedRevision).toBe(current.revision);current={...current,verification:failed?'failed':'passed',testKind:'connection'};data=current;}
    if(path.endsWith('/apply')){writes.push('apply');expect(current.verification).toBe('passed');expect(request.postDataJSON().expectedRevision).toBe(current.revision);current={...current,appliedRevision:current.revision};data=current;}
    await route.fulfill({json:{code:0,data}});
  });
  await page.goto('/system/configurations/recruitment-mail?mailbox=recruitment-mail');const editor=page.getByTestId('system-configuration-editor');
  await editor.getByRole('textbox',{name:'客户端授权码',exact:true}).fill('fictional-client-only');await editor.getByTestId('mailbox-enable').click();
  await expect(editor.getByRole('alert')).toContainText('尚未应用新配置');expect(writes).toEqual(['save','test']);await expect(editor.getByRole('textbox',{name:'客户端授权码',exact:true})).toHaveValue('');
  failed=false;await editor.getByTestId('mailbox-enable').click();await expect(editor.getByText('邮箱已启用。',{exact:false})).toBeVisible();expect(writes).toEqual(['save','test','save','test','apply']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
