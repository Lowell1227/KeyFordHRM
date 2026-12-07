import { UsersService } from './users.service';

describe('user permission mutations recheck the delivering session', () => {
  const actor: any = { id: '00000000-0000-4000-a000-000000000001', sysRole: 'system_admin', loginMode: 'formal', authVersion: 1 };
  it.each(['paused', 'revoked_version', 'test'])('rejects %s after waiting for the final actor lock', async mode => {
    const current: any = { ...actor, status: 'active', archivedAt: null, deletedAt: null, accountType: 'employee', accountAccessState: 'enabled', isAssessorOnly: false };
    if (mode === 'paused') current.accountAccessState = 'paused';
    if (mode === 'revoked_version') current.authVersion = 2;
    const db: any = { $queryRaw: jest.fn(), user: { findUnique: jest.fn(async ({ where }) => where.id === actor.id ? current : { id: 'target', sysRole: 'employee', deletedAt: null }), update: jest.fn() }, auditLog: { create: jest.fn() } };
    db.$transaction = jest.fn(async callback => callback(db));
    const service = new UsersService(db, {} as any, {} as any);
    await expect(service.updateSettings('00000000-0000-4000-a000-000000000002', { sysRole: 'hr' } as any,
      { ...actor, loginMode: mode === 'test' ? 'test' : 'formal' })).rejects.toThrow();
    expect(db.user.update).not.toHaveBeenCalled();
  });
});
