import { AuthService } from './auth.service';
import * as bcrypt from 'bcrypt';

function fixture(override: Record<string, unknown> = {}) {
  const user: any = { id: '00000000-0000-4000-a000-000000000001', employeeNo: 'FICTIONAL001', name: '虚构员工',
    accountType: 'employee', accountAccessState: 'pending', authVersion: 7, personalPasswordVerifiedAt: null,
    passwordHash: null, status: 'active', deletedAt: null, archivedAt: null, sysRole: 'employee',
    deptId: null, dept: null, isAssessorOnly: false, canViewAll: false, hrCapabilities: [], ...override };
  const db: any = { user: { findFirst: jest.fn(async () => ({ ...user })), findUnique: jest.fn(async () => ({ ...user })),
    update: jest.fn(async ({ data }) => { Object.assign(user, data, { authVersion: data.authVersion?.increment ? user.authVersion + data.authVersion.increment : data.authVersion ?? user.authVersion }); return { ...user }; }) },
    auditLog: { create: jest.fn() }, employmentRecord: { findFirst: jest.fn(async ({ where }) => where.changeType === 'resignation' ? null : { employeeStatus: 'active' }) },
    $queryRaw: jest.fn(async () => [{ id: user.id }]) };
  db.$transaction = jest.fn(async callback => callback(db));
  const jwt = { signAsync: jest.fn(async () => 'rotated-token') };
  const service = new AuthService(db, jwt as any, { get: (_k, fallback) => fallback } as any, {} as any,
    { getForUser: async () => ({ identities: [] }) } as any);
  const actor: any = { id: user.id, sysRole: user.sysRole, loginMode: 'test', authMethod: 'test_password', authVersion: 7 };
  return { user, db, jwt, service, actor };
}

describe('delivered account authentication', () => {
  it('uses the verified canonical binding at final login instead of the legacy user identity copy', async () => {
    const { service, user, db } = fixture({ accountAccessState: 'enabled', dingtalkUnionId: null });
    const binding = { id: '00000000-0000-4000-a000-000000000099', userId: user.id, status: 'enabled', user };
    (service as any).dingtalk.getAuthCodeUnionId = jest.fn(async () => 'fictional-verified-union');
    db.externalIdentityBinding = { findFirst: jest.fn(async ({ where }) =>
      where.externalUnionId === 'fictional-verified-union' || where.id === binding.id ? binding : null), update: jest.fn() };
    await expect(service.dingtalkLogin({ authCode: 'fictional-code', loginMode: 'oauth' })).resolves.toMatchObject({ user: { loginMode: 'formal' } });
    expect(db.externalIdentityBinding.findFirst).toHaveBeenLastCalledWith({ where: expect.objectContaining({ id: binding.id, userId: user.id, status: 'enabled', endedAt: null }) });
    expect(db.externalIdentityBinding.update).toHaveBeenCalledWith({
      where: { id: binding.id }, data: { lastLoginAt: expect.any(Date) },
    });
  });
  it('test login needs no personal hash and does not demand changing the default password', async () => {
    const { service, jwt } = fixture();
    const result = await service.localLogin({ employeeNo: 'FICTIONAL001', password: '0000' });
    expect(result.passwordChangeRequired).toBe(false);
    expect(result.user).toMatchObject({ loginMode: 'test', authMethod: 'test_password' });
    expect(jwt.signAsync).toHaveBeenCalledWith(expect.objectContaining({ loginMode: 'test', authVersion: 7 }));
  });
  it('pausing disables own password without erasing it; test password never overwrites it', async () => {
    const hash = await bcrypt.hash('MyOwnPassword42', 4);
    const { service, user, db } = fixture({ passwordHash: hash, personalPasswordVerifiedAt: new Date(), accountAccessState: 'paused' });
    await expect(service.localLogin({ employeeNo: user.employeeNo, password: 'MyOwnPassword42' })).rejects.toThrow();
    await expect(service.localLogin({ employeeNo: user.employeeNo, password: '0000' })).resolves.toMatchObject({ user: { loginMode: 'test' } });
    expect(user.passwordHash).toBe(hash);
    expect(db.user.update).not.toHaveBeenCalled();
  });
  it('enabled blocks default and unverified old passwords; verified own password works', async () => {
    const { service, user } = fixture({ passwordHash: await bcrypt.hash('MyOwnPassword42', 4), accountAccessState: 'enabled' });
    for (const password of ['0000', '000000', 'MyOwnPassword42']) {
      await expect(service.localLogin({ employeeNo: user.employeeNo, password })).rejects.toThrow();
    }
    user.personalPasswordVerifiedAt = new Date();
    await expect(service.localLogin({ employeeNo: user.employeeNo, password: 'MyOwnPassword42' })).resolves.toMatchObject({ user: { loginMode: 'formal' } });
  });
  it('revoked test tokens cannot revive after pause and reenable', async () => {
    const { service, user } = fixture({ accountAccessState: 'enabled', authVersion: 9 });
    await expect(service.validateSession({ sub: user.id, employeeNo: user.employeeNo, loginMode: 'test', authMethod: 'test_password', authVersion: 7 } as any)).rejects.toThrow();
  });
  it('test session cannot set an employee password', async () => {
    const { service, actor, db } = fixture();
    await expect((service as any).changePassword(actor.id, { password: 'MyOwnPassword42', confirmPassword: 'MyOwnPassword42' }, actor)).rejects.toThrow();
    expect(db.user.update).not.toHaveBeenCalled();
  });
  it('fresh own DingTalk sets password once and rotates the session', async () => {
    const { service, actor, user } = fixture({ accountAccessState: 'enabled' });
    Object.assign(actor, { loginMode: 'formal', authMethod: 'dingtalk', authenticatedAt: Date.now() });
    const result = await (service as any).changePassword(actor.id, { password: '我的独立个人密码可以很长', confirmPassword: '我的独立个人密码可以很长' }, actor);
    expect(result).toMatchObject({ token: 'rotated-token', user: { personalPasswordConfigured: true } });
    expect(user.authVersion).toBe(8);
    await expect((service as any).changePassword(actor.id, { password: 'AnotherPassword42', confirmPassword: 'AnotherPassword42' }, actor)).rejects.toThrow();
  });
  it('a stale DingTalk proof or ordinary session without current password cannot reset it', async () => {
    const { service, actor, db } = fixture({ accountAccessState: 'enabled' });
    Object.assign(actor, { loginMode: 'formal', authMethod: 'dingtalk', authenticatedAt: Date.now() - 301_000 });
    await expect((service as any).changePassword(actor.id, { password: 'MyOwnPassword42', confirmPassword: 'MyOwnPassword42' }, actor)).rejects.toThrow();
    expect(db.user.update).not.toHaveBeenCalled();
  });
  it.each(['0000', '000000'])('unverified legacy %s cannot replace a fresh own DingTalk proof', async oldPassword => {
    const { service, actor, db } = fixture({ accountAccessState: 'enabled', passwordHash: await bcrypt.hash(oldPassword, 4) });
    Object.assign(actor, { loginMode: 'formal', authMethod: 'dingtalk', authenticatedAt: Date.now() - 301_000 });
    await expect(service.changePassword(actor.id, { password: 'NewPrivatePassword42', confirmPassword: 'NewPrivatePassword42', currentPassword: oldPassword }, actor)).rejects.toThrow();
    expect(db.user.update).not.toHaveBeenCalled();
  });
});
