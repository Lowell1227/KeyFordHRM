import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { DingtalkService } from '../dingtalk/dingtalk.service';
import { BusinessCapabilitiesService } from './business-capabilities.service';
import { approvedEmploymentSourceWhere } from '../employee-archives/employment-timeline';
import * as bcrypt from 'bcrypt';

jest.mock('bcrypt', () => ({ compare: jest.fn(), hash: jest.fn() }));

describe('AuthService reusable eligibility', () => {
  it.each([null, { employeeStatus: 'resigned' }])('rejects non-current employment without issuing a token: %j', async (record) => {
    const { service, prisma, jwt } = createService(false);
    prisma.employmentRecord.findFirst.mockResolvedValue(record);
    await expect(service.assertLoginEligibility(eligibleUser as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(jwt.signAsync).not.toHaveBeenCalled();
    expect(prisma.employmentRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: eligibleUser.id, AND: expect.any(Array) }),
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    }));
  });

  it.each(['active', 'probation'])('admits current %s employment', async (employeeStatus) => {
    const { service, prisma } = createService(false);
    mockCurrentEmployment(prisma, { employeeStatus });
    await expect(service.assertLoginEligibility(eligibleUser as any)).resolves.toBeUndefined();
  });

  it.each([{ status: 'resigned' }, { archivedAt: new Date() }, { deletedAt: new Date() }])('rejects unusable employee accounts: %j', async (override) => {
    const { service, prisma } = createService(false);
    await expect(service.assertLoginEligibility({ ...eligibleUser, ...override } as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.employmentRecord.findFirst).not.toHaveBeenCalled();
  });
});

const eligibleUser = {
  id: 'test-manager-id',
  employeeNo: 'MGR001',
  name: '测试·周强明',
  sysRole: 'employee',
  status: 'active',
  accountType: 'employee',
  accountAccessState: 'enabled', authVersion: 0, personalPasswordVerifiedAt: new Date('2026-01-01'),
  archivedAt: null,
  deletedAt: null,
  dingtalkId: null,
  dingtalkUnionId: null,
  passwordHash: 'hashed',
  mustChangePassword: true,
  hrCapabilities: [],
  deptId: 'test-dept-id',
  isAssessorOnly: false,
  canViewAll: false,
  avatarUrl: null,
  dept: { name: '测试研发部' },
};

function mockCurrentEmployment(prisma: ReturnType<typeof createService>['prisma'], record: { id?: string; employeeStatus: string }) {
  prisma.employmentRecord.findFirst.mockImplementation(async ({ where }) => where.changeType === 'resignation' ? null : record);
}

describe('resignation account cutoff', () => {
  const beforeCutoff = new Date('2026-12-15T15:59:59.999Z');
  const cutoff = new Date('2026-12-15T16:00:00.000Z');
  const employment = { id: 'current-employment', employeeStatus: 'active', employeeNo: 'MGR001',
    effectiveTo: new Date('2026-12-30T00:00:00.000Z') };
  const resignation = { userId: eligibleUser.id, employeeNo: employment.employeeNo,
    lastWorkingDate: new Date('2026-12-15T00:00:00.000Z'), leaveDate: employment.effectiveTo,
    effectiveFrom: new Date('2026-12-31T00:00:00.000Z') };
  const payload = { sub: eligibleUser.id, employeeNo: eligibleUser.employeeNo, authVersion: 0,
    loginMode: 'formal', authMethod: 'password' } as const;

  function installTimeline(prisma: ReturnType<typeof createService>['prisma'],
    current: Omit<typeof employment, 'effectiveTo'> & { effectiveTo: Date | null } = employment,
    scheduled = resignation) {
    prisma.employmentRecord.findFirst.mockImplementation(async ({ where }) => {
      if (where.changeType !== 'resignation') return current;
      return where.userId === scheduled.userId && where.employeeNo === scheduled.employeeNo
        && scheduled.lastWorkingDate < where.lastWorkingDate.lt
        && scheduled.leaveDate >= where.leaveDate.gte && scheduled.effectiveFrom > where.effectiveFrom.gt
        ? { id: 'approved-resignation' } : null;
    });
  }

  afterEach(() => jest.useRealTimers());

  it('allows the actual last working day and refuses the next Shanghai midnight while still employed', async () => {
    const { service, prisma } = createService(false);
    installTimeline(prisma);

    await expect(service.assertLoginEligibility(eligibleUser as any, beforeCutoff)).resolves.toBeUndefined();
    await expect(service.assertLoginEligibility(eligibleUser as any, cutoff)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.employmentRecord.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        userId: eligibleUser.id, employeeNo: employment.employeeNo, changeType: 'resignation', employeeStatus: 'resigned',
        leaveDate: { gte: new Date('2026-12-16T00:00:00.000Z') }, effectiveFrom: { gt: new Date('2026-12-16T00:00:00.000Z') },
        lastWorkingDate: { lt: new Date('2026-12-16T00:00:00.000Z') }, AND: [approvedEmploymentSourceWhere],
        sourceRequest: { is: { archivedAt: null, cancelledAt: null } },
      },
      select: { id: true },
    }));
  });

  it.each([new Date('2026-12-20T00:00:00.000Z'), new Date('2026-12-28T00:00:00.000Z'), null])(
    'enforces the scheduled cutoff when the current employment interval ends at %s',
    async effectiveTo => {
      const { service, prisma } = createService(false);
      installTimeline(prisma, { ...employment, effectiveTo });

      await expect(service.assertLoginEligibility(eligibleUser as any, cutoff)).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it.each([
    { employeeNo: 'OLD' },
    { leaveDate: new Date('2026-12-10T00:00:00.000Z'), effectiveFrom: new Date('2026-12-11T00:00:00.000Z'),
      lastWorkingDate: new Date('2026-12-09T00:00:00.000Z') },
  ])('ignores an earlier employment resignation for an employee who is back at work: %j', async old => {
    const { service, prisma } = createService(false);
    installTimeline(prisma, { ...employment, effectiveTo: null }, { ...resignation, ...old });

    await expect(service.assertLoginEligibility(eligibleUser as any, cutoff)).resolves.toBeUndefined();
    expect(prisma.employmentRecord.findFirst).toHaveBeenCalledTimes(2);
  });

  it('rechecks existing tokens without changing the current employment status', async () => {
    const dates = { refreshUserProjection: jest.fn() };
    const { service, prisma } = createService(false, dates);
    installTimeline(prisma);
    jest.useFakeTimers().setSystemTime(beforeCutoff);

    await expect(service.validateSession(payload as any)).resolves.toMatchObject({ id: eligibleUser.id });
    jest.setSystemTime(cutoff);
    await expect(service.validateSession(payload as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(dates.refreshUserProjection.mock.calls).toEqual([
      [eligibleUser.id, beforeCutoff], [eligibleUser.id, cutoff],
    ]);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('rejects an old token if resignation is cancelled during the employment check', async () => {
    const dates = { refreshUserProjection: jest.fn() };
    const { service, prisma } = createService(false, dates);
    jest.useFakeTimers().setSystemTime(cutoff);

    let cancelled = false;
    prisma.user.findUnique.mockImplementation(async () => ({
      ...eligibleUser,
      authVersion: cancelled ? eligibleUser.authVersion + 1 : eligibleUser.authVersion,
    }));
    prisma.employmentRecord.findFirst.mockImplementation(async ({ where }) => {
      if (where.changeType === 'resignation') {
        return cancelled ? null : { id: 'approved-resignation' };
      }
      expect(prisma.user.findUnique).toHaveBeenCalledTimes(2);
      cancelled = true;
      return employment;
    });

    await expect(service.validateSession(payload as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(3);
    expect(prisma.employmentRecord.findFirst).toHaveBeenCalledTimes(2);
  });

  it.each(['formal', 'paused'])('refuses password login after cutoff in %s state', async (mode) => {
    const { service, prisma, jwt } = createService(false);
    const user = { ...eligibleUser, accountAccessState: mode === 'formal' ? 'enabled' : 'paused' };
    prisma.user.findFirst.mockResolvedValue(user);
    prisma.user.findUnique.mockResolvedValue(user);
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    installTimeline(prisma);
    jest.useFakeTimers().setSystemTime(cutoff);

    await expect(service.localLogin({ employeeNo: user.employeeNo, password: mode === 'formal' ? 'fictional-password' : '0000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('refuses to issue a token if password verification crosses the cutoff', async () => {
    const { service, prisma, jwt } = createService(false);
    prisma.user.findFirst.mockResolvedValue(eligibleUser);
    installTimeline(prisma);
    jest.useFakeTimers().setSystemTime(beforeCutoff);
    (bcrypt.compare as jest.Mock).mockImplementationOnce(async () => {
      await Promise.resolve();
      jest.setSystemTime(cutoff);
      return true;
    });

    await expect(service.localLogin({ employeeNo: eligibleUser.employeeNo, password: 'fictional-password' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(bcrypt.compare).toHaveBeenLastCalledWith('fictional-password', eligibleUser.passwordHash);
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('refuses to save a password if current-password verification crosses the cutoff', async () => {
    const { service, prisma, jwt } = createService(false);
    prisma.user.update.mockResolvedValue(eligibleUser);
    installTimeline(prisma);
    jest.useFakeTimers().setSystemTime(beforeCutoff);
    (bcrypt.hash as jest.Mock).mockResolvedValue('fixture-password-hash');
    (bcrypt.compare as jest.Mock).mockImplementationOnce(async () => {
      await Promise.resolve();
      jest.setSystemTime(cutoff);
      return true;
    });

    await expect(service.changePassword(eligibleUser.id, {
      password: 'FictionalPassword22', confirmPassword: 'FictionalPassword22', currentPassword: 'fictional-password',
    }, { ...payload, id: eligibleUser.id } as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(bcrypt.compare).toHaveBeenLastCalledWith('fictional-password', eligibleUser.passwordHash);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('refuses DingTalk when the cutoff is crossed while waiting for the login lock', async () => {
    const { service, prisma, jwt, dingtalk } = createService(false);
    dingtalk.getAuthCodeUnionId.mockResolvedValue('fictional-union');
    prisma.externalIdentityBinding.findFirst.mockResolvedValue({ id: 'fixture-binding', userId: eligibleUser.id,
      status: 'enabled', user: eligibleUser });
    installTimeline(prisma);
    jest.useFakeTimers().setSystemTime(beforeCutoff);
    prisma.$queryRaw.mockImplementationOnce(async () => {
      jest.setSystemTime(cutoff);
      return [];
    });

    await expect(service.dingtalkLogin({ authCode: 'fictional-code', loginMode: 'internal' })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(jwt.signAsync).not.toHaveBeenCalled();
    expect(prisma.externalIdentityBinding.update).not.toHaveBeenCalled();
  });

  it('refuses the password setup proof after cutoff', async () => {
    const { service, prisma, jwt } = createService(true);
    prisma.user.update.mockResolvedValue(eligibleUser);
    (bcrypt.hash as jest.Mock).mockResolvedValue('fixture-password-hash');
    installTimeline(prisma);
    jest.useFakeTimers().setSystemTime(cutoff);

    await expect(service.changePassword(eligibleUser.id, { password: 'FictionalPassword22', confirmPassword: 'FictionalPassword22' },
      { ...payload, id: eligibleUser.id, authenticatedAt: Date.now(), authMethod: 'dingtalk' } as any))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('refuses to save a new password if hashing crosses the cutoff', async () => {
    const { service, prisma, jwt } = createService(false);
    prisma.user.update.mockResolvedValue(eligibleUser);
    installTimeline(prisma);
    jest.useFakeTimers().setSystemTime(beforeCutoff);
    (bcrypt.hash as jest.Mock).mockImplementationOnce(async () => {
      await Promise.resolve();
      jest.setSystemTime(cutoff);
      return 'fixture-password-hash';
    });

    await expect(service.changePassword(eligibleUser.id, {
      password: 'FictionalPassword22', confirmPassword: 'FictionalPassword22',
    }, { ...payload, id: eligibleUser.id, authenticatedAt: Date.now(), authMethod: 'dingtalk' } as any))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(Date.now()).toBe(cutoff.getTime());
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('refuses fixed quick sign-in after cutoff', async () => {
    const { service, prisma, jwt } = createService(true);
    prisma.user.findFirst.mockResolvedValue(eligibleUser);
    installTimeline(prisma);
    jest.useFakeTimers().setSystemTime(cutoff);

    await expect(service.testLogin({ employeeNo: eligibleUser.employeeNo })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });
});

function createService(enabled: boolean, effectiveDates?: any) {
  const prisma = {
    user: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn().mockResolvedValue(eligibleUser),
      update: jest.fn(),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    auditLog: { create: jest.fn() },
    externalIdentityBinding: {
      findFirst: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
    employmentRecord: {
      findFirst: jest.fn(),
    },
    $transaction: jest.fn(async (callback: (tx: unknown) => unknown) => callback(prisma)),
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('test-token') };
  const config = {
    get: jest.fn((key: string, fallback?: string) => {
      if (key === 'ENABLE_TEST_QUICK_LOGIN') return enabled ? 'true' : 'false';
      if (key === 'JWT_EXPIRES_IN') return fallback ?? '8h';
      return undefined;
    }),
  };
  const dingtalk = { getAuthCodeUnionId: jest.fn() };
  const businessCapabilities = {
    getForUser: jest.fn().mockResolvedValue({
      canManageTeam: true,
      canReviewDepartment: false,
      canViewPerformanceApproval: false,
      canOperatePerformanceApproval: false,
      canHandleHrCycle: false,
      canHandleInterviews: false,
      canHandleProbationReviews: false,
      canHandleConfirmationApprovals: false,
      canViewReports: true,
      canManageObjectives: true,
      identities: [{ type: 'performance_manager', label: '绩效直属上级', count: 1 }],
    }),
  };
  const service = new AuthService(
    prisma as unknown as PrismaService,
    jwt as unknown as JwtService,
    config as unknown as ConfigService,
    dingtalk as unknown as DingtalkService,
    businessCapabilities as unknown as BusinessCapabilitiesService,
    effectiveDates,
  );

  return { service, prisma, jwt, dingtalk, businessCapabilities };
}

describe('AuthService test quick login', () => {
  it('开关关闭时不暴露测试账号', async () => {
    const { service, prisma } = createService(false);

    await expect(service.getTestAccounts()).resolves.toEqual({ enabled: false, accounts: [] });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('开关开启时只返回身份和角色均匹配的固定测试账号', async () => {
    const { service, prisma } = createService(true);
    prisma.user.findMany.mockResolvedValue([
      eligibleUser,
      { ...eligibleUser, employeeNo: 'EMP999', name: '测试·越界账号', sysRole: 'employee' },
      { ...eligibleUser, employeeNo: 'HR001', name: '姚瑶', sysRole: 'hr' },
    ]);

    await expect(service.getTestAccounts()).resolves.toEqual({
      enabled: true,
      accounts: [{
        employeeNo: 'MGR001',
        name: '测试·周强明',
        sysRole: 'employee',
        roleLabel: '绩效直属上级场景',
      }],
    });
  });

  it('开关关闭或账号不在白名单时拒绝快捷登录', async () => {
    const disabled = createService(false);
    await expect(disabled.service.testLogin({ employeeNo: 'MGR001' })).rejects.toBeInstanceOf(NotFoundException);

    const enabled = createService(true);
    await expect(enabled.service.testLogin({ employeeNo: 'UNKNOWN' })).rejects.toBeInstanceOf(NotFoundException);
    expect(enabled.prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('拒绝被钉钉身份占用的固定工号', async () => {
    const { service, prisma } = createService(true);
    prisma.user.findFirst.mockResolvedValue({ ...eligibleUser, dingtalkId: 'real-dingtalk-id' });

    await expect(service.testLogin({ employeeNo: 'MGR001' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('为完全匹配的测试账号签发登录令牌', async () => {
    const { service, prisma, jwt, businessCapabilities } = createService(true);
    prisma.user.findFirst.mockResolvedValue(eligibleUser);
    mockCurrentEmployment(prisma, { employeeStatus: 'active' });

    await expect(service.testLogin({ employeeNo: 'MGR001' })).resolves.toMatchObject({
      token: 'test-token',
      user: {
        id: 'test-manager-id',
        name: '测试·周强明',
        status: 'active',
        sysRole: 'employee',
        systemPermission: 'standard_user',
        canViewAll: false,
        businessCapabilities: expect.objectContaining({ canManageTeam: true }),
      },
    });
    expect(jwt.signAsync).toHaveBeenCalledTimes(1);
    expect(businessCapabilities.getForUser).toHaveBeenCalledWith(expect.objectContaining({ id: eligibleUser.id }));
  });
});

describe('AuthService current user capabilities', () => {
  it('/auth/me 返回动态业务能力', async () => {
    const { service, prisma, businessCapabilities } = createService(false);
    prisma.user.findUnique.mockResolvedValue({
      ...eligibleUser,
      phone: null,
      position: '研发经理',
      directManagerId: null,
      directManager: null,
      dept: { name: '测试研发部', fullPath: '测试研发部' },
    });

    await expect(service.getMe(eligibleUser.id)).resolves.toMatchObject({
      id: eligibleUser.id,
      status: 'active',
      systemPermission: 'standard_user',
      businessCapabilities: expect.objectContaining({ canManageTeam: true }),
    });
    expect(businessCapabilities.getForUser).toHaveBeenCalledWith(expect.objectContaining({ id: eligibleUser.id }));
  });
});

describe('AuthService DingTalk identity boundary', () => {
  it('不能用因离职停用的钉钉关联在未生效前登录', async () => {
    const { service, prisma, dingtalk } = createService(false);
    dingtalk.getAuthCodeUnionId.mockResolvedValue('virtual-union');
    prisma.externalIdentityBinding.findFirst.mockResolvedValue({
      id: 'binding-disabled', userId: eligibleUser.id, status: 'disabled',
      disabledReason: '员工档案审核为离职', endedAt: null, user: eligibleUser,
    });
    mockCurrentEmployment(prisma, { id: 'old-record', employeeStatus: 'active' });
    await expect(service.dingtalkLogin({ authCode: 'virtual-code', loginMode: 'internal' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('通过已启用的钉钉身份关联登录，并校验当前有效任职', async () => {
    const { service, prisma, dingtalk } = createService(false);
    dingtalk.getAuthCodeUnionId.mockResolvedValue('union-enabled');
    prisma.externalIdentityBinding.findFirst.mockResolvedValue({
      id: 'binding-1',
      userId: eligibleUser.id,
      provider: 'dingtalk',
      status: 'enabled',
      endedAt: null,
      user: eligibleUser,
    });
    mockCurrentEmployment(prisma, { id: 'employment-1', employeeStatus: 'active' });

    await expect(service.dingtalkLogin({
      authCode: 'auth-code',
      loginMode: 'internal',
    })).resolves.toMatchObject({
      token: 'test-token',
      passwordChangeRequired: false,
      user: { id: eligibleUser.id },
    });

    expect(prisma.externalIdentityBinding.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        provider: 'dingtalk',
        externalUnionId: 'union-enabled',
        OR: [
          { status: 'enabled' },
          { status: 'disabled', disabledReason: '员工档案审核为离职' },
        ],
        endedAt: null,
      }),
    }));
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('已绑定但无当前有效任职时拒绝登录', async () => {
    const { service, prisma, dingtalk } = createService(false);
    dingtalk.getAuthCodeUnionId.mockResolvedValue('union-enabled');
    prisma.externalIdentityBinding.findFirst.mockResolvedValue({
      id: 'binding-1',
      provider: 'dingtalk',
      status: 'enabled',
      endedAt: null,
      user: eligibleUser,
    });
    prisma.employmentRecord.findFirst.mockResolvedValue(null);

    await expect(service.dingtalkLogin({
      authCode: 'auth-code',
      loginMode: 'internal',
    })).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('AuthService local identity boundary', () => {
  it('再入职激活换号后，不能用旧工号签发新会话', async () => {
    const effective = { refreshUserProjection: jest.fn(async () => ({ activated: true })) };
    const { service, prisma } = createService(false, effective);
    prisma.user.findFirst.mockResolvedValue(eligibleUser);
    prisma.user.findUnique.mockResolvedValue({ ...eligibleUser, employeeNo: '301' });
    mockCurrentEmployment(prisma, { id: 'new-record', employeeStatus: 'active' });
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    await expect(service.localLogin({ employeeNo: eligibleUser.employeeNo, password: 'virtual-password' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('待入职在生效检查通过后，使用本次新工号登录并签发当前权限', async () => {
    const effective = { refreshUserProjection: jest.fn(async () => ({ activated: true })) };
    const { service, prisma, jwt } = createService(false, effective);
    prisma.user.findFirst.mockResolvedValue({ ...eligibleUser, status: 'pending_entry', sysRole: 'hr' });
    prisma.user.findUnique.mockResolvedValue(eligibleUser);
    mockCurrentEmployment(prisma, { id: 'new-record', employeeStatus: 'active' });
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    await expect(service.localLogin({ employeeNo: eligibleUser.employeeNo, password: 'virtual-password' }))
      .resolves.toMatchObject({ token: 'test-token', user: { sysRole: 'employee' } });
    expect(jwt.signAsync).toHaveBeenCalledWith(expect.objectContaining({
      employeeNo: eligibleUser.employeeNo, sysRole: 'employee', hrCapabilities: [],
    }));
  });

  it('独立系统服务账号不要求人事任职记录', async () => {
    const { service, prisma } = createService(false);
    prisma.user.findFirst.mockResolvedValue({ ...eligibleUser, accountType: 'service' });
    prisma.user.findUnique.mockResolvedValue({ ...eligibleUser, accountType: 'service' });
    prisma.employmentRecord.findFirst.mockResolvedValue(null);
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    await expect(service.localLogin({ employeeNo: eligibleUser.employeeNo, password: 'virtual-password' }))
      .resolves.toMatchObject({ token: 'test-token' });
  });

  it('工号密码正确但无当前有效任职时拒绝登录', async () => {
    const { service, prisma } = createService(false);
    prisma.user.findFirst.mockResolvedValue(eligibleUser);
    prisma.employmentRecord.findFirst.mockResolvedValue(null);
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);

    await expect(service.localLogin({
      employeeNo: 'MGR001',
      password: 'correct-password',
    })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('工号密码与当前有效任职都通过时签发令牌', async () => {
    const { service, prisma, jwt } = createService(false);
    prisma.user.findFirst.mockResolvedValue({ ...eligibleUser, hrCapabilities: ['employee_archive_edit'] });
    prisma.user.findUnique.mockResolvedValue({ ...eligibleUser, hrCapabilities: ['employee_archive_edit'] });
    mockCurrentEmployment(prisma, { id: 'employment-1', employeeStatus: 'active' });
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);

    await expect(service.localLogin({
      employeeNo: 'MGR001',
      password: 'correct-password',
    })).resolves.toMatchObject({
      token: 'test-token',
      passwordChangeRequired: false,
      user: { id: eligibleUser.id },
    });
    expect(jwt.signAsync).toHaveBeenCalledWith(expect.objectContaining({
      employeeNo: eligibleUser.employeeNo,
      hrCapabilities: ['employee_archive_edit'],
    }));
  });

  it('个人密码拒绝过短或全零值', async () => {
    const { service, prisma } = createService(false);
    prisma.user.findUnique.mockResolvedValue(eligibleUser);

    await expect((service as any).changePassword(
      eligibleUser.id,
      { password: '0000', confirmPassword: '0000' },
    )).rejects.toMatchObject({ response: expect.objectContaining({ message: expect.stringContaining('全零') }) });
    await expect((service as any).changePassword(
      eligibleUser.id,
      { password: '12ab', confirmPassword: '12ab' },
    )).rejects.toMatchObject({ response: expect.objectContaining({ message: expect.stringContaining('8至64') }) });
  });

  it('修改密码成功后清除首次改密标记并写审计', async () => {
    const { service, prisma } = createService(false);
    prisma.user.findUnique.mockResolvedValue(eligibleUser);
    prisma.user.update.mockResolvedValue({ ...eligibleUser, mustChangePassword: false, authVersion: 1 });
    mockCurrentEmployment(prisma, { employeeStatus: 'active' });
    (bcrypt.hash as jest.Mock).mockResolvedValue('new-hash');

    await expect((service as any).changePassword(
      eligibleUser.id,
      { password: 'fictional-personal-pass', confirmPassword: 'fictional-personal-pass' },
      { id: eligibleUser.id, loginMode: 'formal', authMethod: 'dingtalk', authenticatedAt: Date.now(), authVersion: 0 },
    )).resolves.toMatchObject({ token: 'test-token', passwordChangeRequired: false });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: eligibleUser.id },
      data: { passwordHash: 'sha256-bcrypt$new-hash', mustChangePassword: false, personalPasswordVerifiedAt: expect.any(Date), authVersion: { increment: 1 } },
      include: { dept: true },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'change_password', userId: eligibleUser.id }),
    }));
  });
});
