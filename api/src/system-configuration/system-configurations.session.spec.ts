import { SystemConfigurationsService } from './system-configurations.service';

describe('configuration credential writes use the current formal session', () => {
  const id = '00000000-0000-4000-a000-000000000001';
  const actor: any = { id, sysRole: 'system_admin', loginMode: 'formal', authVersion: 3 };
  it.each(['test', 'paused', 'version'])('rejects %s at the locked mutation boundary', async mode => {
    const user = { id, sysRole: 'system_admin', status: 'active', accountType: 'employee', accountAccessState: mode === 'paused' ? 'paused' : 'enabled',
      authVersion: mode === 'version' ? 4 : 3, isAssessorOnly: false, archivedAt: null, deletedAt: null };
    const tx: any = { $executeRaw: jest.fn(), $queryRaw: jest.fn(), user: { findFirst: jest.fn(async () => user) } };
    const service: any = Object.create(SystemConfigurationsService.prototype);
    service.prisma = { $transaction: async work => work(tx) };
    const write = jest.fn();
    await expect(service.mutateForSession({ ...actor, loginMode: mode === 'test' ? 'test' : 'formal' }, id, write)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });
});
