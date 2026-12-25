import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AccountType, ExternalIdentityProvider, ExternalIdentityStatus, Prisma, User, UserStatus } from '@prisma/client';
import { hashPersonalPassword, verifyPersonalPassword } from './personal-password';
import { PasswordLoginTimings } from './password-login-timings';
import { PasswordCheckQueue, requireLiveLogin } from './password-check-queue';
import { accountLoginMode, canManageEmployeeAccounts, canUseCredentialProof, validatePersonalPassword, type AuthMethod, type LoginMode } from './account-access';
import { assertResignationAccountAccess } from './resignation-account-access';
import { PrismaService } from '../prisma/prisma.service';
import { DingtalkService } from '../dingtalk/dingtalk.service';
import { ERROR_CODE } from '../common/constants/error-codes';
import { AuthUser, JwtPayload } from '../common/types/auth.types';
import { LocalLoginDto } from './dto/local-login.dto';
import { DingTalkLoginDto } from './dto/dingtalk-login.dto';
import { TestLoginDto } from './dto/test-login.dto';
import { findTestAccount, TEST_ACCOUNT_MANIFEST } from './test-accounts';
import { BusinessCapabilities, BusinessCapabilitiesService } from './business-capabilities.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import type { HrCapability } from './hr-capabilities';
import { EmployeeEffectiveDateService, RESIGNATION_BINDING_DISABLED_REASON } from '../employee-archives/employee-effective-date.service';
import { CURRENT_WORKER_STATUSES } from '../common/personnel/current-worker';
import { approvedEmploymentSourceWhere, shanghaiBusinessDate } from '../employee-archives/employment-timeline';
import { PayrollAccessService } from '../payroll/payroll-access.service';
import { PayrollAccess } from '../payroll/payroll-access';

type SystemPermission = 'standard_user' | 'hr_user' | 'hr_admin' | 'system_admin';
type LoginUser = User & { dept?: { name: string } | null };
type LoginProof = { loginMode: LoginMode; authMethod: AuthMethod; authenticatedAt: number };

function toSystemPermission(sysRole: string): SystemPermission {
  if (sysRole === 'system_admin') return 'system_admin';
  if (sysRole === 'hr') return 'hr_admin';
  if (sysRole === 'hr_user') return 'hr_user';
  return 'standard_user';
}

/** 登录成功响应。 */
export interface LoginResponse {
  token: string;
  expiresIn: number;
  passwordChangeRequired: boolean;
  user: {
    id: string;
    name: string;
    status: UserStatus;
    sysRole: string;
    systemPermission: SystemPermission;
    deptId: string | null;
    deptName: string | null;
    avatarUrl: string | null;
    isAssessorOnly: boolean;
    canViewAll: boolean;
    businessCapabilities: BusinessCapabilities;
    hrCapabilities: HrCapability[];
    payrollAccess?: PayrollAccess;
    loginMode: LoginMode;
    authMethod: AuthMethod;
    accountAccessState: string | null;
    personalPasswordConfigured: boolean;
    canManageEmployeeAccounts: boolean;
    credentialSetupAllowed: boolean;
  };
}

@Injectable()
export class AuthService {
  private readonly passwordLoginTimings?: PasswordLoginTimings;
  private readonly passwordChecks = new PasswordCheckQueue();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly dingtalk: DingtalkService,
    private readonly businessCapabilities: BusinessCapabilitiesService,
    private readonly effectiveDates?: EmployeeEffectiveDateService,
    @Optional() private readonly payroll?: PayrollAccessService,
  ) {
    if (config?.get?.<string>('HRM_PASSWORD_LOGIN_TIMINGS') === 'true') {
      this.passwordLoginTimings = new PasswordLoginTimings();
    }
  }

  /** 工号+密码登录。 */
  async localLogin(dto: LocalLoginDto, signal?: AbortSignal): Promise<LoginResponse> {
    requireLiveLogin(signal);
    const timing = this.passwordLoginTimings?.start();
    const user = await this.prisma.user.findFirst({
      where: {
        employeeNo: dto.employeeNo,
        deletedAt: null,
        status: { not: UserStatus.resigned },
      },
    });

    if (!user) {
      throw new UnauthorizedException({
        code: ERROR_CODE.UNAUTHORIZED,
        message: '工号或密码错误',
      });
    }

    requireLiveLogin(signal);
    let refreshedUser = user;
    if (this.effectiveDates && this.isEmployeeAccount(user)) {
      refreshedUser = await this.refreshLoginUser(user.id, new Date(), signal);
    }
    requireLiveLogin(signal);
    if (refreshedUser.employeeNo !== dto.employeeNo) {
      throw new UnauthorizedException({ code: ERROR_CODE.UNAUTHORIZED, message: '请使用当前任职工号登录' });
    }
    // Verify the expensive hash without a database lease, then fence the proof under the user lock.
    if (!this.isCurrentAccount(refreshedUser)) throw new UnauthorizedException('工号或密码错误');
    const mode = accountLoginMode(refreshedUser, dto.password);
    timing?.mark('lookup');
    const hash = refreshedUser.passwordHash;
    if (mode === 'formal' && (!hash
      || (refreshedUser.accountType !== AccountType.service && !refreshedUser.personalPasswordVerifiedAt)
      || !await this.passwordChecks.run(() => verifyPersonalPassword(dto.password, hash), signal))) {
      throw new UnauthorizedException('工号或密码错误');
    }
    timing?.mark('verifyIncludingQueue');
    const signed = await this.prisma.$transaction(async tx => {
      requireLiveLogin(signal);
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
      requireLiveLogin(signal);
      timing?.mark('transactionAndLockWait');
      const current = await tx.user.findUnique({ where: { id: user.id }, include: { dept: { select: { name: true } } } });
      if (!current || current.employeeNo !== dto.employeeNo || current.authVersion !== refreshedUser.authVersion
        || current.accountType !== refreshedUser.accountType || current.accountAccessState !== refreshedUser.accountAccessState
        || current.passwordHash !== refreshedUser.passwordHash
        || current.personalPasswordVerifiedAt?.getTime() !== refreshedUser.personalPasswordVerifiedAt?.getTime()) {
        throw new UnauthorizedException('工号或密码错误');
      }
      await this.assertLoginEligibility(current, new Date(), tx);
      requireLiveLogin(signal);
      return this.signLogin(current, { loginMode: mode,
        authMethod: current.accountType === AccountType.service ? 'service' : mode === 'test' ? 'test_password' : 'password', authenticatedAt: Date.now() });
    });
    requireLiveLogin(signal);
    if (!timing || mode !== 'formal') return this.loginResponse(signed);
    timing.mark('lockedThroughCommit');
    const response = await this.loginResponse(signed);
    timing.complete();
    return response;
  }

  /** 钉钉免密登录（结构占位）。 */
  async dingtalkLogin(dto: DingTalkLoginDto): Promise<LoginResponse> {
    const user = await this.resolveUserByAuthCode(dto.authCode, dto.loginMode);
    const signed = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
      const current = await tx.user.findUnique({ where: { id: user.id }, include: { dept: true } });
      const binding = await tx.externalIdentityBinding.findFirst({ where: { id: user.authenticatedBindingId, userId: user.id, provider: ExternalIdentityProvider.dingtalk,
        status: ExternalIdentityStatus.enabled, endedAt: null } });
      if (!current || !binding || current.accountAccessState !== 'enabled' || current.accountType === AccountType.service) {
        throw new UnauthorizedException('账号尚未开通正式使用，请联系人事');
      }
      await this.assertLoginEligibility(current, new Date(), tx);
      await tx.externalIdentityBinding.update({ where: { id: binding.id }, data: { lastLoginAt: new Date() } });
      return this.signLogin(current, { loginMode: 'formal', authMethod: 'dingtalk', authenticatedAt: Date.now() });
    });
    return this.loginResponse(signed);
  }

  /** 返回由后端开关控制的固定测试身份，不向浏览器下发任何密码。 */
  async getTestAccounts() {
    if (!this.isTestQuickLoginEnabled()) {
      return { enabled: false, accounts: [] };
    }

    const users = await this.prisma.user.findMany({
      where: {
        employeeNo: { in: TEST_ACCOUNT_MANIFEST.map((account) => account.employeeNo) },
        deletedAt: null,
        status: { in: CURRENT_WORKER_STATUSES },
        dingtalkId: null,
        dingtalkUnionId: null,
        passwordHash: { not: null },
      },
      select: {
        employeeNo: true,
        name: true,
        sysRole: true,
      },
    });

    const eligible = new Map(
      users
        .map((user) => {
          const expected = user.employeeNo ? findTestAccount(user.employeeNo) : undefined;
          if (!expected || user.name !== expected.name || user.sysRole !== expected.sysRole) return null;
          return [expected.employeeNo, {
            employeeNo: expected.employeeNo,
            name: expected.name,
            sysRole: expected.sysRole,
            roleLabel: expected.roleLabel,
          }] as const;
        })
        .filter((item): item is NonNullable<typeof item> => item !== null),
    );

    return {
      enabled: true,
      accounts: TEST_ACCOUNT_MANIFEST
        .map((account) => eligible.get(account.employeeNo))
        .filter((account): account is NonNullable<typeof account> => Boolean(account)),
    };
  }

  /** 仅为已隔离、无钉钉身份的固定测试账号签发令牌。 */
  async testLogin(dto: TestLoginDto): Promise<LoginResponse> {
    if (!this.isTestQuickLoginEnabled()) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '测试快捷登录未启用' });
    }

    const expected = findTestAccount(dto.employeeNo);
    if (!expected) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '测试账号不存在' });
    }

    const user = await this.prisma.user.findFirst({
      where: {
        employeeNo: dto.employeeNo,
        deletedAt: null,
        status: { in: CURRENT_WORKER_STATUSES },
      },
      include: { dept: true },
    });

    if (!user) {
      throw new NotFoundException({ code: ERROR_CODE.NOT_FOUND, message: '测试账号不存在' });
    }
    if (user.dingtalkId || user.dingtalkUnionId) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '该工号已绑定真实钉钉身份' });
    }
    if (!user.passwordHash || user.name !== expected.name || user.sysRole !== expected.sysRole) {
      throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '账号不是受控测试身份' });
    }

    // Only the known fictional preview service administrator may exercise formal management flows.
    let loginMode: LoginMode = 'test';
    if (this.config.get<string>('HRM_PREVIEW') === 'true'
      && this.config.get<string>('NODE_ENV') === 'development'
      && user.employeeNo === 'ADMIN' && user.sysRole === 'system_admin'
      && user.accountType === AccountType.service && !user.isAssessorOnly && !user.archivedAt) {
      const marker = await this.prisma.systemConfig.findUnique({ where: { key: 'local_preview_fixture_v1' } });
      const fixture = marker?.value;
      if (fixture && typeof fixture === 'object' && !Array.isArray(fixture) && fixture.fictional === true) {
        const binding = await this.prisma.externalIdentityBinding.findFirst({ where: {
          userId: user.id, provider: ExternalIdentityProvider.dingtalk,
          status: ExternalIdentityStatus.enabled, endedAt: null,
        } });
        if (binding) throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '该工号已绑定真实钉钉身份' });
        loginMode = 'formal';
      }
    }
    await this.assertLoginEligibility(user);
    return this.issueToken(user, false, { loginMode, authMethod: 'preview', authenticatedAt: Date.now() });
  }

  /** 获取当前登录用户详情（含部门、直属上级）。 */
  async getMe(userId: string, session?: AuthUser) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId, deletedAt: null },
      include: {
        dept: { select: { name: true, fullPath: true } },
        directManager: { select: { name: true } },
      },
    });

    if (!user) {
      throw new UnauthorizedException({
        code: ERROR_CODE.UNAUTHORIZED,
        message: '用户不存在或已被禁用',
      });
    }

    const businessCapabilities = await this.businessCapabilities.getForUser(user);

    return {
      id: user.id,
      name: user.name,
      employeeNo: user.employeeNo,
      phone: user.phone,
      deptId: user.deptId,
      deptName: user.dept?.name ?? null,
      deptPath: user.dept?.fullPath ?? null,
      position: user.position,
      status: user.status,
      sysRole: user.sysRole,
      systemPermission: toSystemPermission(user.sysRole),
      isAssessorOnly: user.isAssessorOnly,
      canViewAll: user.canViewAll,
      directManagerId: user.directManagerId,
      directManagerName: user.directManager?.name ?? null,
      avatarUrl: user.avatarUrl,
      businessCapabilities,
      hrCapabilities: user.hrCapabilities as HrCapability[],
      ...this.authenticationMetadata(user, session),
      ...(this.payroll?.enabled() ? { payrollAccess: await this.payroll.getAccess(user) } : {}),
    };
  }

  async changePassword(userId: string, dto: ChangePasswordDto, session?: AuthUser): Promise<LoginResponse> {
    validatePersonalPassword(dto.password, dto.confirmPassword);
    if (!session || session.id !== userId || session.loginMode !== 'formal') throw new ForbiddenException('测试登录不能设置个人密码，请先由人事开通并通过本人钉钉验证');
    const passwordHash = await hashPersonalPassword(dto.password);
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user || user.authVersion !== session.authVersion) throw new UnauthorizedException('登录状态已更新，请重新登录');
      await this.assertLoginEligibility(user, new Date(), tx);
      if (user.accountType !== AccountType.service && user.accountAccessState !== 'enabled') throw new ForbiddenException('账号尚未开通正式使用');
      const proof = user.accountType !== AccountType.service && canUseCredentialProof(session);
      if (!proof && (!dto.currentPassword || /^0+$/.test(dto.currentPassword) || !user.passwordHash
        || (user.accountType !== AccountType.service && !user.personalPasswordVerifiedAt)
        || !await verifyPersonalPassword(dto.currentPassword, user.passwordHash))) {
        throw new ForbiddenException('请重新通过本人钉钉验证，或输入正确的当前个人密码');
      }
      await this.assertLoginEligibility(user, new Date(), tx);
      const updated = await tx.user.update({
        where: { id: userId },
        data: { passwordHash, mustChangePassword: false, personalPasswordVerifiedAt: new Date(), authVersion: { increment: 1 } },
        include: { dept: true },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: 'change_password',
          entityType: 'user',
          entityId: userId,
          oldValue: { mustChangePassword: user.mustChangePassword },
          newValue: { changedAt: Date.now() },
        },
      });
      return this.issueToken(updated, false, { loginMode: 'formal', authMethod: user.accountType === AccountType.service ? 'service' : 'password', authenticatedAt: Date.now() });
    });
  }

  /**
   * 根据钉钉 authCode 解析用户：
   * 调钉钉 API 换 unionId → 查当前启用身份关联 → 校验权威任职 → 返回 User。
   */
  private async resolveUserByAuthCode(authCode: string, loginMode: DingTalkLoginDto['loginMode']): Promise<User & { authenticatedBindingId: string }> {
    const unionId = await this.dingtalk.getAuthCodeUnionId(authCode, loginMode);

    const binding = await this.prisma.externalIdentityBinding.findFirst({
      where: {
        provider: ExternalIdentityProvider.dingtalk,
        externalUnionId: unionId,
        OR: [
          { status: ExternalIdentityStatus.enabled },
          { status: ExternalIdentityStatus.disabled, disabledReason: RESIGNATION_BINDING_DISABLED_REASON },
        ],
        endedAt: null,
        user: { deletedAt: null },
      },
      include: {
        user: { include: { dept: true } },
      },
    });

    if (!binding) {
      throw new NotFoundException({
        code: ERROR_CODE.NOT_FOUND,
        message: '账号未开通',
      });
    }

    let refreshedBinding = binding;
    if (this.effectiveDates) {
      await this.effectiveDates.refreshUserProjection(binding.userId);
      refreshedBinding = await this.prisma.externalIdentityBinding.findFirst({
        where: {
          id: binding.id,
          status: ExternalIdentityStatus.enabled,
          endedAt: null,
        },
        include: { user: { include: { dept: true } } },
      }) as typeof binding;
    }
    if (!refreshedBinding || refreshedBinding.status !== ExternalIdentityStatus.enabled) {
      throw new UnauthorizedException({ code: ERROR_CODE.UNAUTHORIZED, message: '账号尚未生效或已停用' });
    }
    if (refreshedBinding.user.accountAccessState !== 'enabled') throw new UnauthorizedException('账号尚未开通正式使用，请联系人事');
    await this.assertLoginEligibility(refreshedBinding.user);

    return { ...refreshedBinding.user, authenticatedBindingId: refreshedBinding.id };
  }

  private isCurrentAccount(user: User) {
    return !user.deletedAt && !user.archivedAt && CURRENT_WORKER_STATUSES.includes(user.status);
  }

  /** 所有真实登录方式都以员工主数据中的当前有效任职作为准入依据。 */
  async assertLoginEligibility(user: User, at = new Date(), db: Prisma.TransactionClient = this.prisma): Promise<void> {
    if (!this.isCurrentAccount(user)) {
      throw new UnauthorizedException({ code: ERROR_CODE.UNAUTHORIZED, message: '账号尚未生效或已停用' });
    }
    if (!this.isEmployeeAccount(user)) return;
    const today = shanghaiBusinessDate(at);
    const currentEmployment = await db.employmentRecord.findFirst({
      where: {
        userId: user.id,
        effectiveFrom: { lte: today },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }],
        AND: [approvedEmploymentSourceWhere],
      },
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, employeeStatus: true },
    });

    // Do not filter status in SQL: a newer resignation must win over any overlapping old active record.
    if (!currentEmployment || !CURRENT_WORKER_STATUSES.includes(currentEmployment.employeeStatus)) {
      throw new UnauthorizedException({
        code: ERROR_CODE.UNAUTHORIZED,
        message: '当前无有效任职，无法登录',
      });
    }
    await assertResignationAccountAccess(db, user, today);
  }

  private isEmployeeAccount(user: Pick<User, 'accountType'>): boolean {
    return user.accountType !== AccountType.service && user.accountType !== AccountType.test;
  }

  private async refreshLoginUser(id: string, at: Date, signal?: AbortSignal): Promise<User> {
    const unchanged = await this.effectiveDates?.readUnchangedEmployee?.(id, at);
    if (unchanged) return unchanged;
    requireLiveLogin(signal);
    await this.effectiveDates?.refreshUserProjection(id, at);
    requireLiveLogin(signal);
    const refreshed = await this.prisma.user.findUnique({ where: { id } });
    if (!refreshed) throw new UnauthorizedException('账号不存在');
    return refreshed;
  }

  /** Each protected request rechecks the approved employment state and current permissions. */
  async validateSession(payload: JwtPayload): Promise<AuthUser> {
    if (!payload.sub || !Object.prototype.hasOwnProperty.call(payload, 'employeeNo')) {
      throw new UnauthorizedException({ code: ERROR_CODE.UNAUTHORIZED, message: '登录状态已更新，请重新登录' });
    }
    const at = new Date();
    const unchanged = await this.effectiveDates?.readUnchangedEmployee?.(payload.sub, at);
    let user = unchanged ?? await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.deletedAt) {
      throw new UnauthorizedException({ code: ERROR_CODE.UNAUTHORIZED, message: '账号不存在或已停用' });
    }
    if (!unchanged && this.isEmployeeAccount(user) && this.effectiveDates) {
      await this.effectiveDates.refreshUserProjection(user.id, at);
      user = await this.prisma.user.findUnique({ where: { id: user.id } });
    }
    if (!user || payload.employeeNo !== user.employeeNo) {
      throw new UnauthorizedException({ code: ERROR_CODE.UNAUTHORIZED, message: '本次任职已变更，请使用当前工号重新登录' });
    }
    if (unchanged) {
      await assertResignationAccountAccess(this.prisma, unchanged, shanghaiBusinessDate(at));
    } else {
      await this.assertLoginEligibility(user, at);
    }
    if (this.isEmployeeAccount(user)) {
      const checkedAt = new Date();
      if (shanghaiBusinessDate(checkedAt).getTime() !== shanghaiBusinessDate(at).getTime()) {
        await this.assertLoginEligibility(user, checkedAt);
      }
      // Cancelling an approved resignation clears the cutoff and rotates authVersion together.
      const currentUser = await this.prisma.user.findUnique({ where: { id: user.id } });
      if (!currentUser || payload.employeeNo !== currentUser.employeeNo || currentUser.accountType !== user.accountType) {
        throw new UnauthorizedException({ code: ERROR_CODE.UNAUTHORIZED, message: '本次任职已变更，请使用当前工号重新登录' });
      }
      if (currentUser.deletedAt || currentUser.archivedAt || !CURRENT_WORKER_STATUSES.includes(currentUser.status)) {
        throw new UnauthorizedException({ code: ERROR_CODE.UNAUTHORIZED, message: '账号尚未生效或已停用' });
      }
      user = currentUser;
    }
    if (user.authVersion !== undefined && (payload.authVersion !== user.authVersion
      || !payload.loginMode || !payload.authMethod)) throw new UnauthorizedException('登录状态已更新，请重新登录');
    if (user.accountType !== AccountType.service) {
      const expectedMode = user.accountAccessState === 'enabled' ? 'formal' : 'test';
      if (payload.loginMode !== expectedMode || (expectedMode === 'formal' && !['password', 'dingtalk'].includes(payload.authMethod ?? ''))
        || (expectedMode === 'test' && !['test_password', 'preview'].includes(payload.authMethod ?? ''))) {
        throw new UnauthorizedException('账号使用状态已变更，请重新登录');
      }
    }
    return {
      id: user.id, name: user.name, sysRole: user.sysRole, deptId: user.deptId,
      isAssessorOnly: user.isAssessorOnly, canViewAll: user.canViewAll,
      hrCapabilities: user.hrCapabilities ?? [],
      loginMode: payload.loginMode, authMethod: payload.authMethod, authVersion: payload.authVersion, authenticatedAt: payload.authenticatedAt,
    };
  }

  /** 签发 JWT 并组装登录响应（供本地登录与钉钉登录复用）。 */
  async issueToken(
    user: LoginUser,
    passwordChangeRequired = false,
    authentication: LoginProof = {
      loginMode: user.accountType === AccountType.service ? 'formal' : 'test',
      authMethod: user.accountType === AccountType.service ? 'service' : 'preview', authenticatedAt: Date.now(),
    },
  ): Promise<LoginResponse> {
    return this.loginResponse(await this.signLogin(user, authentication), passwordChangeRequired);
  }

  private async signLogin(user: LoginUser, authentication: LoginProof) {
    const payload: JwtPayload = {
      sub: user.id,
      employeeNo: user.employeeNo,
      name: user.name,
      sysRole: user.sysRole,
      deptId: user.deptId,
      isAssessorOnly: user.isAssessorOnly,
      canViewAll: user.canViewAll,
      hrCapabilities: user.hrCapabilities as HrCapability[],
      ...authentication, authVersion: user.authVersion ?? 0,
    };

    const token = await this.jwt.signAsync(payload);
    return { token, user, authentication };
  }

  // Read-only login paths release their connection before assembling the business projections.
  private async loginResponse(
    { token, user, authentication }: { token: string; user: LoginUser; authentication: LoginProof },
    passwordChangeRequired = false,
  ): Promise<LoginResponse> {
    const expiresIn = this.resolveExpiresInSeconds();
    const businessCapabilities = await this.businessCapabilities.getForUser(user);

    return {
      token,
      expiresIn,
      passwordChangeRequired,
      user: {
        id: user.id,
        name: user.name,
        status: user.status,
        sysRole: user.sysRole,
        systemPermission: toSystemPermission(user.sysRole),
        deptId: user.deptId,
        deptName: user.dept?.name ?? null,
        avatarUrl: user.avatarUrl,
        isAssessorOnly: user.isAssessorOnly,
        canViewAll: user.canViewAll,
        businessCapabilities,
        hrCapabilities: user.hrCapabilities as HrCapability[],
        ...this.authenticationMetadata(user, authentication),
        ...(this.payroll?.enabled() ? { payrollAccess: await this.payroll.getAccess(user) } : {}),
      },
    };
  }

  private authenticationMetadata(user: User, session?: Partial<AuthUser>) {
    const loginMode: LoginMode = session?.loginMode ?? (user.accountType === AccountType.service ? 'formal' : 'test');
    const authMethod: AuthMethod = session?.authMethod ?? (user.accountType === AccountType.service ? 'service' : 'preview');
    return { loginMode, authMethod, accountAccessState: user.accountType === AccountType.service ? null : user.accountAccessState,
      personalPasswordConfigured: Boolean(user.passwordHash && (user.accountType === AccountType.service || user.personalPasswordVerifiedAt)),
      canManageEmployeeAccounts: canManageEmployeeAccounts({ ...user, loginMode }),
      credentialSetupAllowed: user.accountType !== AccountType.service && user.accountAccessState === 'enabled' && canUseCredentialProof(session ?? {}),
    };
  }

  /** 取 JWT_EXPIRES_IN 并转换为秒，供前端使用。 */
  private resolveExpiresInSeconds(): number {
    const raw = this.config.get<string>('JWT_EXPIRES_IN', '8h');
    return parseExpiresIn(raw);
  }

  private isTestQuickLoginEnabled(): boolean {
    return this.config.get<string>('ENABLE_TEST_QUICK_LOGIN', 'false') === 'true';
  }
}

/** 把如 '8h' / '1d' / '3600' 的 JWT 过期时间转成秒。 */
function parseExpiresIn(input: string): number {
  const trimmed = input.trim().toLowerCase();
  const match = /^([\d.]+)\s*([smhd])?$/.exec(trimmed);
  if (!match) return 8 * 3600;

  const value = parseFloat(match[1]);
  if (!Number.isFinite(value) || value < 0) return 8 * 3600;

  const unit = match[2] || 's';
  const multiplier: Record<string, number> = {
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
  };

  return Math.floor(value * multiplier[unit]);
}
