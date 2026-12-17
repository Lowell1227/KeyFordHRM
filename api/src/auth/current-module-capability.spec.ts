import { assertCurrentModuleCapability } from './current-module-capability';
import { ForbiddenException } from '@nestjs/common';

describe('current module capability at write boundary', () => {
  const active = { id: 'operator', sysRole: 'employee', status: 'probation', hrCapabilities: ['employee_contract_manage'], deletedAt: null, archivedAt: null, isAssessorOnly: false, authVersion: 4, accountType: 'employee', accountAccessState: 'enabled' };
  it('locks the authorization row, then uses the current explicit grant for a standard probation employee', async () => {
    const order: string[] = [];
    const tx = { $queryRaw: jest.fn(async () => { order.push('lock'); return []; }), user: { findUnique: jest.fn(async () => { order.push('fresh'); return active; }) } };
    await expect(assertCurrentModuleCapability(tx as any, { id: 'operator', authVersion: 4, loginMode: 'formal' }, 'employee_contract_manage')).resolves.toEqual(active);
    expect(order).toEqual(['lock', 'fresh']);
  });
  it.each([
    { hrCapabilities: [] }, { status: 'resigned' }, { status: 'pending_entry' },
    { archivedAt: new Date() }, { deletedAt: new Date() }, { isAssessorOnly: true },
    { sysRole: 'hr', hrCapabilities: [] }, { sysRole: 'system_admin', hrCapabilities: [] },
  ])('rejects fresh ineligibility despite an earlier authorized request: %j', async change => {
    const tx = { user: { findUnique: jest.fn(async () => ({ ...active, ...change })) } };
    await expect(assertCurrentModuleCapability(tx as any, { id: 'operator', authVersion: 4, loginMode: 'formal' }, 'employee_contract_manage')).rejects.toThrow(ForbiddenException);
  });
  it('rejects a password reset or pause that commits while a request waits for the business lock', async () => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const fresh = { ...active };
    const tx = { $queryRaw: jest.fn(async () => { await waiting; return []; }), user: { findUnique: jest.fn(async () => fresh) } };
    const action = assertCurrentModuleCapability(tx as any, { id: 'operator', authVersion: 4, loginMode: 'formal' }, 'employee_contract_manage');
    fresh.authVersion = 5;
    release();
    await expect(action).rejects.toThrow('登录状态已变化');
  });
  it.each([undefined, 3, 5])('requires the original session version, never missing or stale %j', async authVersion => {
    const tx = { user: { findUnique: jest.fn(async () => active) } };
    await expect(assertCurrentModuleCapability(tx as any, { id: 'operator', authVersion, loginMode: 'formal' }, 'employee_contract_manage')).rejects.toThrow();
  });
  it('never accepts archive maintenance as contract or lifecycle permission', async () => {
    const tx = { user: { findUnique: jest.fn(async () => ({ ...active, hrCapabilities: ['employee_archive_edit'] })) } };
    for (const cap of ['employee_contract_manage', 'employee_lifecycle_manage'] as const) {
      await expect(assertCurrentModuleCapability(tx as any, { id: 'operator', authVersion: 4, loginMode: 'formal' }, cap)).rejects.toThrow(ForbiddenException);
    }
  });
});
