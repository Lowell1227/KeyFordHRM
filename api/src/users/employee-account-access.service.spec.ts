import { EmployeeAccountAccessService } from './employee-account-access.service';

function setup() {
  const manager: any = { id: '00000000-0000-4000-a000-000000000001', name: '虚构人事', accountType: 'employee',
    accountAccessState: 'enabled', authVersion: 4, sysRole: 'hr_user', hrCapabilities: ['employee_account_manage'],
    status: 'active', deletedAt: null, archivedAt: null, isAssessorOnly: false };
  const target: any = { ...manager, id: '00000000-0000-4000-a000-000000000002', name: '虚构员工', accountAccessState: 'paused',
    authVersion: 2, sysRole: 'employee', hrCapabilities: [], passwordHash: 'preserved-personal-hash', personalPasswordVerifiedAt: new Date() };
  const db: any = { $queryRaw: jest.fn(), user: {
    findUnique: jest.fn(async ({ where }) => ({ ...(where.id === manager.id ? manager : target) })),
    update: jest.fn(async ({ data }) => { const version = target.authVersion; Object.assign(target, data);
      target.authVersion = data.authVersion?.increment ? version + data.authVersion.increment : version; return { ...target }; }) },
    externalIdentityBinding: { findFirst: jest.fn(async () => ({ status: 'enabled', lastLoginAt: null })) },
    auditLog: { create: jest.fn(), findMany: jest.fn(async () => []) } };
  db.$transaction = jest.fn(async callback => callback(db));
  const actor: any = { ...manager, loginMode: 'formal', authMethod: 'dingtalk' };
  return { manager, target, db, actor, service: new EmployeeAccountAccessService(db, { assertLoginEligibility: jest.fn() } as any) };
}

describe('HR employee account delivery management', () => {
  it('reenables while preserving own password, roles and employee business data', async () => {
    const { target, service, actor, db } = setup();
    await service.setState(target.id, { state: 'enabled', version: 2 }, actor);
    expect(db.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: { accountAccessState: 'enabled', authVersion: { increment: 1 } } }));
    expect(target.passwordHash).toBe('preserved-personal-hash');
    expect(db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'enable_employee_account' }) }));
  });
  it('pauses formal access without clearing password or unbinding DingTalk', async () => {
    const { target, service, actor } = setup();
    target.accountAccessState = 'enabled';
    await service.setState(target.id, { state: 'paused', version: 2, reason: '交付前虚构演练' }, actor);
    expect(target.passwordHash).toBe('preserved-personal-hash');
    expect(target.accountAccessState).toBe('paused');
  });
  it('rejects test managers, revoked capability, stale version and ADMIN targets', async () => {
    const { target, service, actor, manager, db } = setup();
    await expect(service.setState(target.id, { state: 'enabled', version: 2 }, { ...actor, loginMode: 'test' })).rejects.toThrow();
    manager.hrCapabilities = [];
    await expect(service.setState(target.id, { state: 'enabled', version: 2 }, actor)).rejects.toThrow();
    manager.hrCapabilities = ['employee_account_manage'];
    await expect(service.setState(target.id, { state: 'enabled', version: 1 }, actor)).rejects.toThrow();
    target.accountType = 'service';
    await expect(service.setState(target.id, { state: 'enabled', version: 2 }, actor)).rejects.toThrow();
    expect(db.user.update).not.toHaveBeenCalled();
  });
  it('requires a current DingTalk association before opening formal access', async () => {
    const { target, service, actor, db } = setup();
    db.externalIdentityBinding.findFirst.mockResolvedValue(null);
    await expect(service.setState(target.id, { state: 'enabled', version: 2 }, actor)).rejects.toThrow();
    expect(db.user.update).not.toHaveBeenCalled();
  });
  it('requiring own reset clears only own credential and revokes sessions; never sets 0000', async () => {
    const { target, service, actor, db } = setup();
    target.accountAccessState = 'enabled';
    await service.requirePasswordReset(target.id, { version: 2, reason: '本人申请重新设密' }, actor);
    expect(db.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: {
      passwordHash: null, personalPasswordVerifiedAt: null, mustChangePassword: false, authVersion: { increment: 1 },
    } }));
  });
});
