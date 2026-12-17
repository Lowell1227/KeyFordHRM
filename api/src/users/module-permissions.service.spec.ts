import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ModulePermissionsService } from './module-permissions.service';

describe('ModulePermissionsService', () => {
  const adminId = '00000000-0000-4000-8000-000000000001';
  const targetId = '00000000-0000-4000-8000-000000000002';
  function fixture() {
    const actor = { id: adminId, sysRole: 'system_admin', authVersion: 4, status: 'active', accountType: 'service', hrCapabilities: [] as string[] };
    const target = { id: targetId, sysRole: 'employee', authVersion: 2, hrCapabilities: ['organization_edit'] as string[] };
    const tx: any = { $queryRaw: jest.fn(), user: {
      findUnique: jest.fn(({ where }) => where.id === adminId ? actor : target),
      update: jest.fn(({ data }) => Object.assign(target, { hrCapabilities: data.hrCapabilities, authVersion: target.authVersion + 1 })),
    }, auditLog: { create: jest.fn() } };
    const prisma: any = { ...tx, $transaction: jest.fn((fn: any) => fn(tx)) };
    const session: any = { ...actor, loginMode: 'formal' };
    return { actor, target, tx, session, service: new ModulePermissionsService(prisma) };
  }
  it('updates only the requested module and keeps the employee role', async () => {
    const f = fixture();
    const result = await f.service.update(targetId, 'recruitment', { version: 2, capabilities: ['recruitment_view'] }, f.session);
    expect(result.capabilities).toEqual(['organization_edit', 'recruitment_view']);
    expect(result.version).toBe(3);
    expect(f.target.sysRole).toBe('employee');
    expect(f.tx.auditLog.create).toHaveBeenCalledTimes(1);
  });
  it('rejects stale versions without overwriting another module or audit', async () => {
    const f = fixture();
    await expect(f.service.update(targetId, 'archives', { version: 1, capabilities: ['employee_archive_view'] }, f.session)).rejects.toBeInstanceOf(ConflictException);
    expect(f.tx.user.update).not.toHaveBeenCalled();
  });
  it('checks current administrator eligibility after acquiring the locks', async () => {
    const f = fixture();
    f.tx.$queryRaw.mockImplementation(() => { f.actor.sysRole = 'employee'; });
    await expect(f.service.update(targetId, 'accounts', { version: 2, capabilities: ['employee_account_manage'] }, f.session)).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.tx.user.update).not.toHaveBeenCalled();
  });
  it('does not let an account manager assign business permissions', async () => {
    const f = fixture(); f.actor.sysRole = 'employee'; f.actor.hrCapabilities = ['employee_account_manage'];
    await expect(f.service.get(targetId, f.session)).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('rejects tests and mixed assessor-only administrators', async () => {
    const f = fixture();
    await expect(f.service.get(targetId, { ...f.session, loginMode: 'test' })).rejects.toBeInstanceOf(ForbiddenException);
    Object.assign(f.actor, { isAssessorOnly: true });
    await expect(f.service.get(targetId, f.session)).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('rejects cross-module, duplicate, and unknown capabilities before writing', async () => {
    const f = fixture();
    for (const capabilities of [['organization_edit'], ['recruitment_view', 'recruitment_view'], ['invented']]) {
      await expect(f.service.update(targetId, 'recruitment', { version: 2, capabilities }, f.session)).rejects.toThrow();
    }
    expect(f.tx.user.update).not.toHaveBeenCalled();
  });
  it('does not revoke or audit again for an unchanged module', async () => {
    const f = fixture();
    const result = await f.service.update(targetId, 'organization', { version: 2, capabilities: ['organization_edit'] }, f.session);
    expect(result.version).toBe(2); expect(f.tx.user.update).not.toHaveBeenCalled();
  });
});
