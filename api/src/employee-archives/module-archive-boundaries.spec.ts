import { ForbiddenException } from '@nestjs/common';
import { EmployeeArchivesService } from './employee-archives.service';
import { EmployeeArchivesController } from './employee-archives.controller';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '@/common/guards/roles.guard';
import { RecruitmentIntakesController } from '@/talent-pool/recruitment-intakes.controller';

describe('independent archive, contract and lifecycle boundaries', () => {
  function fixture(capability: string) {
    const actor = { id: 'operator', name: 'Operator', sysRole: 'employee', status: 'probation',
      isAssessorOnly: false, hrCapabilities: [capability], authVersion: 2, loginMode: 'formal', accountType: 'employee', accountAccessState: 'enabled' };
    const target = { id: 'employee', name: 'Before', status: 'active', employeeNo: 'test', archivedAt: null,
      updatedAt: new Date('2026-12-01'), directManagerId: null, employeeProfile: null, employmentHistory: [], employeeContracts: [] };
    const tx: any = { $queryRaw: jest.fn(async () => []), user: { findUnique: jest.fn(async ({ where }) => where.id === actor.id ? actor : target), update: jest.fn() },
      employeeDataChangeRequest: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'draft', ...data })) },
      auditLog: { create: jest.fn() } };
    tx.$transaction = jest.fn(async callback => callback(tx));
    const service = new EmployeeArchivesService(tx);
    const input: any = { employee: {}, profile: {}, baseVersion: (service as any).archiveVersion(target) };
    return { actor, target, tx, service, input };
  }
  it.each(['employee', 'profile', 'performance'])('contract maintenance cannot change %s fields through a shared draft endpoint', async section => {
    const { service, actor, input, tx } = fixture('employee_contract_manage');
    input[section] = section === 'employee' ? { name: 'Changed' } : section === 'profile' ? { address: 'Changed' } : { managerId: 'another' };
    await expect(service.saveArchiveDraft('employee', input, actor as any)).rejects.toThrow(ForbiddenException);
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.employeeDataChangeRequest.create).not.toHaveBeenCalled();
  });
  it('archive maintenance cannot change contracts without the independent contract grant', async () => {
    const { service, actor, input, tx } = fixture('employee_archive_edit');
    input.contracts = [{ name: 'New contract', contractType: 'contract', images: [], attachments: [] }];
    await expect(service.saveArchiveDraft('employee', input, actor as any)).rejects.toThrow('无权限维护员工合同');
    expect(tx.employeeDataChangeRequest.create).not.toHaveBeenCalled();
  });
  it('contract-only can save a contract draft without changing formal profile or employment', async () => {
    const { service, actor, input, tx } = fixture('employee_contract_manage');
    input.contracts = [{ name: 'New contract', contractType: 'contract', images: [], attachments: [] }];
    await expect(service.saveArchiveDraft('employee', input, actor as any)).resolves.toMatchObject({ id: 'draft', recordStatus: 'draft' });
    expect(tx.employeeDataChangeRequest.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ proposedValue: expect.objectContaining({ contracts: expect.arrayContaining([expect.objectContaining({ name: 'New contract' })]) }) }) }));
    expect(tx.user.update).not.toHaveBeenCalled();
  });
  it('read-only grant has no shared draft mutation access', async () => {
    const { service, actor, input } = fixture('employee_archive_view');
    await expect(service.saveArchiveDraft('employee', input, actor as any)).rejects.toThrow(ForbiddenException);
  });
  function route(user: any, handler: Function, controller: Function) {
    return new RolesGuard(new Reflector()).canActivate({ getHandler: () => handler, getClass: () => controller,
      switchToHttp: () => ({ getRequest: () => ({ user }) }) } as any);
  }
  it('lifecycle-only gets the narrow lifecycle profile but cannot use full archive details', () => {
    const { actor } = fixture('employee_lifecycle_manage');
    expect(route(actor, EmployeeArchivesController.prototype.lifecycleProfile, EmployeeArchivesController)).toBe(true);
    expect(() => route(actor, EmployeeArchivesController.prototype.findOne, EmployeeArchivesController)).toThrow(ForbiddenException);
  });
  it('technical mailbox backfill cannot inherit a business class capability as an admin bypass', () => {
    const { actor } = fixture('recruitment_edit');
    expect(() => route(actor, RecruitmentIntakesController.prototype.startBackfill, RecruitmentIntakesController)).toThrow(ForbiddenException);
    expect(route({ ...actor, sysRole: 'system_admin' }, RecruitmentIntakesController.prototype.startBackfill, RecruitmentIntakesController)).toBe(true);
  });
  it('lifecycle profile uses an explicit projection without profile, contracts, contacts or security credentials', async () => {
    const tx = { user: { findFirst: jest.fn(async (_query: any) => ({ id: 'employee', employmentHistory: [] })) }, employeeDataChangeRequest: { findFirst: jest.fn(async () => null) } };
    const result = await new EmployeeArchivesService(tx as any).lifecycleProfile('employee');
    const projection = tx.user.findFirst.mock.calls[0][0] as any;
    for (const field of ['employeeProfile', 'employeeContracts', 'phone', 'passwordHash', 'hrCapabilities', 'externalIdentityBindings']) expect(projection.select[field]).toBeUndefined();
    expect(result.employeeProfile).toBeNull();
    expect(result.employeeContracts).toEqual([]);
  });
});
