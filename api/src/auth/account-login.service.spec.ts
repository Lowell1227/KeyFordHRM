import { AuthService } from './auth.service';
import * as bcrypt from 'bcrypt';
import { Logger } from '@nestjs/common';
import * as personalPassword from './personal-password';
import { PasswordLoginTimings } from './password-login-timings';
import { AuthController } from './auth.controller';
import { EventEmitter } from 'node:events';

function fixture(override: Record<string, unknown> = {}, timings?: string) {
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
  const service = new AuthService(db, jwt as any, { get: (key, fallback) => key === 'HRM_PASSWORD_LOGIN_TIMINGS' ? timings : fallback } as any, {} as any,
    { getForUser: async () => ({ identities: [] }) } as any);
  const actor: any = { id: user.id, sysRole: user.sysRole, loginMode: 'test', authMethod: 'test_password', authVersion: 7 };
  return { user, db, jwt, service, actor };
}

describe('password login timing diagnostics', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([undefined, 'false', '1'])('does not start a timer for flag %s', async flag => {
    const start = jest.spyOn(PasswordLoginTimings.prototype, 'start');
    const { service, user } = fixture({}, flag);
    await service.localLogin({ employeeNo: user.employeeNo, password: '0000' });
    expect(start).not.toHaveBeenCalled();
  });

  it('only emits numeric stage aggregates for complete batches, without changing admission or login results', async () => {
    const log = jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
    const verify = jest.spyOn(personalPassword, 'verifyPersonalPassword').mockResolvedValue(true);
    const { service, user, db } = fixture({
      accountAccessState: 'enabled', passwordHash: 'fictional-hash', personalPasswordVerifiedAt: new Date(),
    }, 'true');
    const login = () => service.localLogin({ employeeNo: user.employeeNo, password: 'fictional-input' });
    verify.mockResolvedValueOnce(false);
    await expect(login()).rejects.toThrow();
    expect(db.$transaction).not.toHaveBeenCalled();
    db.user.findUnique.mockResolvedValueOnce({ ...user, accountAccessState: 'paused' });
    await expect(login()).rejects.toThrow();
    user.accountAccessState = 'pending';
    await service.localLogin({ employeeNo: user.employeeNo, password: '0000' });
    user.accountAccessState = 'enabled';
    for (let i = 0; i < 99; i++) await login();
    expect(log).not.toHaveBeenCalled();
    await expect(login()).resolves.toMatchObject({ token: 'rotated-token' });
    const stats = { p50: expect.any(Number), p95: expect.any(Number) };
    expect(log.mock.calls).toEqual([[{ count: 100, ms: {
      lookup: stats, verifyIncludingQueue: stats, transactionAndLockWait: stats,
      lockedThroughCommit: stats, response: stats, total: stats,
    } }, 'PasswordLoginTimings']]);
    log.mockImplementationOnce(() => { throw new Error('diagnostics unavailable'); });
    for (let i = 0; i < 99; i++) await login();
    expect(log).toHaveBeenCalledTimes(1);
    await expect(login()).resolves.toMatchObject({ token: 'rotated-token' });
    expect(log).toHaveBeenCalledTimes(2);
  });
});

describe('delivered account authentication', () => {
  it.each(['closed', 'deadline'])('does not issue credentials when a request expires at the row lock: %s', async mode => {
    const { db, service, user, jwt } = fixture();
    const response = new EventEmitter();
    const controller = new AuthController(service);
    jest.useFakeTimers();
    try {
      db.$queryRaw.mockImplementationOnce(async () => {
        if (mode === 'closed') response.emit('close');
        else jest.advanceTimersByTime(13_000);
        return [{ id: user.id }];
      });
      await expect(controller.login({ employeeNo: user.employeeNo, password: '0000' }, response as any))
        .rejects.toMatchObject({ status: 503 });
      expect(db.user.findUnique).not.toHaveBeenCalled();
      expect(jwt.signAsync).not.toHaveBeenCalled();
      expect(response.listenerCount('close')).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not spend a password check on an archived account or disclose its status', async () => {
    const { service, user } = fixture({ accountAccessState: 'enabled', passwordHash: 'fictional',
      personalPasswordVerifiedAt: new Date(), archivedAt: new Date() });
    const verify = jest.spyOn(personalPassword, 'verifyPersonalPassword');
    try {
      await expect(service.localLogin({ employeeNo: user.employeeNo, password: 'fictional' }))
        .rejects.toThrow('工号或密码错误');
      expect(verify).not.toHaveBeenCalled();
    } finally {
      verify.mockRestore();
    }
  });

  it('skips queued hashes and login transactions when clients leave during a password burst', async () => {
    const { service, user, db, jwt } = fixture({ accountAccessState: 'enabled',
      passwordHash: 'fictional-hash', personalPasswordVerifiedAt: new Date() });
    const clients = Array.from({ length: 100 }, () => new AbortController());
    let release!: (ok: boolean) => void;
    const pending = new Promise<boolean>(done => { release = done; });
    const verify = jest.spyOn(personalPassword, 'verifyPersonalPassword').mockReturnValue(pending);
    try {
      const logins = Promise.allSettled(clients.map(c =>
        service.localLogin({ employeeNo: user.employeeNo, password: 'fictional' }, c.signal)));
      await new Promise<void>(done => setImmediate(done));
      expect(verify).toHaveBeenCalledTimes(4);
      clients.slice(0, 99).forEach(c => c.abort());
      release(true);
      const results = await logins;
      expect(verify).toHaveBeenCalledTimes(5);
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(results[99].status).toBe('fulfilled');
      expect(db.$transaction).toHaveBeenCalledTimes(1);
      expect(jwt.signAsync).toHaveBeenCalledTimes(1);
    } finally {
      release(true);
      verify.mockRestore();
    }
  });

  it('rechecks fresh rights and version even when no projection needs updating', async () => {
    const { service, db, user } = fixture({ accountAccessState: 'enabled' });
    const dates = { readUnchangedEmployee: jest.fn(async () => ({ ...user })), refreshUserProjection: jest.fn() };
    (service as any).effectiveDates = dates;
    const payload: any = { sub: user.id, employeeNo: user.employeeNo, authVersion: 7, loginMode: 'formal', authMethod: 'password' };
    await expect(service.validateSession(payload)).resolves.toMatchObject({ id: user.id, hrCapabilities: [] });
    expect(db.employmentRecord.findFirst).toHaveBeenCalledTimes(1);
    expect(db.employmentRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ changeType: 'resignation', userId: user.id }),
    }));
    user.authVersion++;
    await expect(service.validateSession(payload)).rejects.toThrow('登录状态已更新');
    expect(dates.refreshUserProjection).not.toHaveBeenCalled();
    dates.readUnchangedEmployee.mockResolvedValueOnce(null);
    db.employmentRecord.findFirst.mockResolvedValueOnce({ employeeStatus: 'resigned' });
    await expect(service.validateSession(payload)).rejects.toThrow('当前无有效任职');
    expect(dates.refreshUserProjection).toHaveBeenCalledTimes(1);
  });

  it('uses the locked connection for admission and releases it before loading capabilities', async () => {
    const { service, db, user, jwt } = fixture();
    let locked = false;
    const admission = jest.fn(async ({ where }) => where.changeType === 'resignation' ? null : { employeeStatus: 'active' });
    db.$transaction.mockImplementation(async callback => {
      locked = true;
      try { return await callback({ ...db, employmentRecord: { findFirst: admission } }); }
      finally { locked = false; }
    });
    db.employmentRecord.findFirst.mockImplementation(() => { throw Error('second connection'); });
    jwt.signAsync.mockImplementation(async () => {
      expect(locked).toBe(true);
      return 'signed';
    });
    (service as any).businessCapabilities.getForUser = async () => {
      expect(locked).toBe(false);
      return {};
    };
    await expect(service.localLogin({ employeeNo: user.employeeNo, password: '0000' })).resolves.toMatchObject({ token: 'signed' });
    expect(admission).toHaveBeenCalledTimes(2);
  });

  it.each([{ authVersion: 8 }, { passwordHash: null }, { personalPasswordVerifiedAt: null },
    { accountAccessState: 'paused' }, { accountType: 'service' }, { archivedAt: new Date() }])(
    'refuses a changed identity after password verification: %j', async change => {
      const password = 'ExampleOnly42';
      const { service, db, user, jwt } = fixture({ accountAccessState: 'enabled',
        passwordHash: await bcrypt.hash(password, 4), personalPasswordVerifiedAt: new Date() });
      db.user.findUnique.mockResolvedValue({ ...user, ...change });
      await expect(service.localLogin({ employeeNo: user.employeeNo, password })).rejects.toThrow();
      expect(jwt.signAsync).not.toHaveBeenCalled();
    });

  it('does not hold a database transaction to check an invalid password', async () => {
    const { service, db, user } = fixture({ accountAccessState: 'enabled',
      passwordHash: await bcrypt.hash('ExampleOnly42', 4), personalPasswordVerifiedAt: new Date() });
    await expect(service.localLogin({ employeeNo: user.employeeNo, password: 'wrong' })).rejects.toThrow();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('uses the verified canonical binding at final login instead of the legacy user identity copy', async () => {
    const { service, user, db } = fixture({ accountAccessState: 'enabled', dingtalkUnionId: null });
    const binding = { id: '00000000-0000-4000-a000-000000000099', userId: user.id, status: 'enabled', user };
    (service as any).dingtalk.getAuthCodeUnionId = jest.fn(async () => 'fictional-verified-union');
    db.externalIdentityBinding = { findFirst: jest.fn(async ({ where }) =>
      where.externalUnionId === 'fictional-verified-union' || where.id === binding.id ? binding : null), update: jest.fn() };
    await expect(service.dingtalkLogin({ authCode: 'fictional-code', loginMode: 'oauth' })).resolves.toMatchObject({ user: { loginMode: 'formal' } });
    expect(db.externalIdentityBinding.findFirst).toHaveBeenLastCalledWith({ where: expect.objectContaining({ id: binding.id, userId: user.id, status: 'enabled', endedAt: null }) });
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
