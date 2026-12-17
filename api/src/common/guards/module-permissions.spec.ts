import { PositionsController } from '@/positions/positions.controller';
import { PersonnelReferenceDataService } from '@/personnel-reference-data/personnel-reference-data.service';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { HR_CAPABILITIES_KEY } from '../decorators/hr-capabilities.decorator';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { SysRole } from '@prisma/client';
import { canReadRecruitment, canWriteRecruitment, canEditRecruitment, hasTalentHiringConfirm, talentOwnerWhere } from '@/talent-pool/talent-recruitment-policy';
import { assertPersonnelReferenceDataAccess } from '@/personnel-reference-data/personnel-reference-data.permissions';
describe('explicit module authorization', () => {
  const actor = (caps: string[] = [], sysRole = 'employee') => ({id:'actor',sysRole, hrCapabilities:caps,status:'active'} as any);
  function guard(user: any, caps?: string[], roles = [SysRole.hr, SysRole.system_admin]) {
    const reflector = {getAllAndOverride: jest.fn((key: string) => key === HR_CAPABILITIES_KEY ? caps : key === ROLES_KEY ? roles : undefined)};
    return new RolesGuard(reflector as unknown as Reflector).canActivate({getHandler:()=>null,getClass:()=>null,switchToHttp:()=>({getRequest:()=>({user})})} as any);
  }
  it('never grants business actions by HR/admin role alone', () => {for (const role of ['hr','system_admin']) expect(()=>guard(actor([],role),['recruitment_edit'])).toThrow();});
  it('grants a standard employee the declared capability without changing role',()=>expect(guard(actor(['recruitment_edit']),['recruitment_edit'])).toBe(true));
  it('retains role-only technical admin checks',()=> {expect(()=>guard({...actor([],'system_admin'),isAssessorOnly:true},undefined,[SysRole.system_admin])).toThrow();expect(guard(actor([],'system_admin'),undefined,[SysRole.system_admin])).toBe(true);expect(()=>guard(actor(),undefined,[SysRole.system_admin])).toThrow();});
  it('isolates recruitment from archive grants',()=> {
    for(const cap of ['employee_archive_edit','employee_archive_review']) {expect(canReadRecruitment(actor([cap]))).toBe(false);expect(canWriteRecruitment(actor([cap]))).toBe(false);expect(canEditRecruitment(actor([cap]))).toBe(false);}
    expect(canReadRecruitment(actor(['recruitment_view']))).toBe(true);expect(canWriteRecruitment(actor(['recruitment_edit']))).toBe(false);expect(canWriteRecruitment(actor(['recruitment_manage']))).toBe(true);expect(canReadRecruitment(actor(['recruitment_edit']))).toBe(true);
    expect(hasTalentHiringConfirm(actor([],'hr'))).toBe(false);expect(hasTalentHiringConfirm(actor(['talent_hiring_confirm']))).toBe(true);expect(JSON.stringify(talentOwnerWhere())).not.toContain('sysRole');
  });
  it('allows independent personnel dictionary maintenance and preserves narrow recruitment education reading',()=> {
    expect(assertPersonnelReferenceDataAccess(actor(['personnel_reference_edit']),'education',true)).toBe('education');expect(()=>assertPersonnelReferenceDataAccess(actor(['employee_archive_edit']),'education',true)).toThrow();
    expect(assertPersonnelReferenceDataAccess(actor(['recruitment_edit']),'education',false)).toBe('education');expect(()=>assertPersonnelReferenceDataAccess(actor(['recruitment_edit']),'marital_status',true)).toThrow();
  });
  it.each(['recruitment_edit', 'employee_lifecycle_manage'])('permits basic position picking for the independently authorized %s module', capability => {
    const context = { getHandler: () => PositionsController.prototype.findAll, getClass: () => PositionsController,
      switchToHttp: () => ({ getRequest: () => ({ user: actor([capability]) }) }) };
    expect(new RolesGuard(new Reflector()).canActivate(context as any)).toBe(true);
  });
  it('keeps full dictionary maintenance when a maintainer also has narrow recruitment education reading', async () => {
    const db = { personnelReferenceData: { findMany: jest.fn(async (_query: any) => []) } };
    const service = new PersonnelReferenceDataService(db as any);
    await service.findAll('education', { includeInactive: true }, actor(['recruitment_edit', 'personnel_reference_edit']));
    expect(db.personnelReferenceData.findMany.mock.calls[0][0].where).toEqual({ kind: 'education' });
  });

});
