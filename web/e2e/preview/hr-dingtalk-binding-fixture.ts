import { createModuleFixture, closeModuleFixture, modulePreviewDatabase, type ModuleFixture } from './module-permissions-fixture';

export type BindingFixture = ModuleFixture & { mobile: string; probationMobile: string };
export function createBindingFixture(): BindingFixture {
  const fixture = createModuleFixture();
  const suffix = Number.parseInt(fixture.prefix.slice(4, 12), 16).toString().padStart(10, '0').slice(-7);
  const mobile = `1000${suffix}`, probationMobile = `1001${suffix}`;
  try {
    modulePreviewDatabase(`const key='hr_dingtalk_binding_preview_v1';
      const fixture=await db.systemConfig.findUnique({where:{key}});const current=fixture?.value;
      if(current&&current.fictional!==true)throw Error('Not fictional directory');
      const members=Array.isArray(current?.members)?current.members:[];
      members.push({userid:${JSON.stringify(`FICTIONAL_${fixture.prefix}_employee`)},unionid:${JSON.stringify(`FICTIONAL_${fixture.prefix}_employee_union`)},name:${JSON.stringify(fixture.actors.employee!.name)},mobile:${JSON.stringify(mobile)},active:true});
      members.push({userid:${JSON.stringify(`FICTIONAL_${fixture.prefix}_probation`)},unionid:${JSON.stringify(`FICTIONAL_${fixture.prefix}_probation_union`)},name:${JSON.stringify(fixture.actors.probationUnbound!.name)},mobile:${JSON.stringify(probationMobile)},active:true});
      await db.$transaction(async tx=>{
        await tx.user.update({where:{id:${JSON.stringify(fixture.actors.employee!.id)}},data:{accountAccessState:'pending',phone:${JSON.stringify(mobile)},authVersion:{increment:1}}});
        await tx.user.update({where:{id:${JSON.stringify(fixture.actors.probationUnbound!.id)}},data:{phone:${JSON.stringify(probationMobile)}}});
        await tx.systemConfig.upsert({where:{key},create:{key,value:{fictional:true,members}},update:{value:{fictional:true,members}}});
      });console.log(JSON.stringify({ready:true}));`);
    return { ...fixture, mobile, probationMobile };
  } catch (cause) { closeModuleFixture(fixture); throw cause; }
}

export function closeBindingFixture(fixture: BindingFixture) {
  modulePreviewDatabase(`const key='hr_dingtalk_binding_preview_v1';const current=await db.systemConfig.findUnique({where:{key}});
    if(current?.value?.fictional!==true)throw Error('Not fictional directory');
    const members=current.value.members.filter(row=>!row.userid.startsWith(${JSON.stringify(`FICTIONAL_${fixture.prefix}_`)}));
    await db.systemConfig.update({where:{key},data:{value:{fictional:true,members}}});console.log(JSON.stringify({ready:true}));`);
  return closeModuleFixture(fixture);
}
