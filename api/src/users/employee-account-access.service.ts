import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { AuthService } from '../auth/auth.service';
import { canManageEmployeeAccounts } from '../auth/account-access';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../common/types/auth.types';

export interface AccountStateInput { state: 'enabled' | 'paused'; version: number; reason?: string }
export interface AccountResetInput { version: number; reason: string }

@Injectable()
export class EmployeeAccountAccessService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

  async assertManager(tx: Prisma.TransactionClient, session: AuthUser) {
    if (!canManageEmployeeAccounts(session)) throw new ForbiddenException('没有员工账号管理权限，测试登录不能管理账号');
    const current = await tx.user.findUnique({ where: { id: session.id } });
    if (!current || current.authVersion !== session.authVersion || current.isAssessorOnly
      || !canManageEmployeeAccounts({ ...current, loginMode: session.loginMode })
      || (current.accountType !== 'service' && current.accountAccessState !== 'enabled')) throw new ForbiddenException('员工账号管理资格已变更，请重新登录');
    await this.auth.assertLoginEligibility(current);
    return current;
  }

  async get(userId: string, session: AuthUser) {
    await this.assertManager(this.prisma, session);
    const user = await this.target(this.prisma, userId);
    const [binding, events] = await Promise.all([
      this.prisma.externalIdentityBinding.findFirst({ where: { userId, provider: 'dingtalk', endedAt: null }, select: { status: true, lastLoginAt: true } }),
      this.prisma.auditLog.findMany({ where: { entityType: 'employee_account', entityId: userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
        include: { user: { select: { name: true } } } }),
    ]);
    return { state: user.accountAccessState, version: user.authVersion,
      personalPasswordConfigured: Boolean(user.passwordHash && user.personalPasswordVerifiedAt),
      bindingState: binding?.status ?? 'unbound', lastLoginAt: binding?.lastLoginAt ?? null,
      events: events.map(event => { const value = event.newValue as Record<string, unknown> | null;
        return { id: event.id, action: event.action, createdAt: event.createdAt, operatorName: event.user?.name ?? '历史操作',
          reason: typeof value?.reason === 'string' ? value.reason : null,
          fromState: (event.oldValue as any)?.state ?? null, toState: value?.state ?? null }; }),
    };
  }

  async setState(userId: string, input: AccountStateInput, session: AuthUser) {
    if (!['enabled', 'paused'].includes(input.state) || !Number.isInteger(input.version)) throw new BadRequestException('请选择有效的账号使用状态');
    if (input.state === 'paused' && !input.reason?.trim()) throw new BadRequestException('请填写暂停正式使用的原因');
    return this.prisma.$transaction(async tx => {
      await this.lock(tx, userId, session.id);
      await this.assertManager(tx, session);
      const user = await this.target(tx, userId);
      if (user.authVersion !== input.version) throw new ConflictException('账号状态已更新，请刷新后再操作');
      if (input.state === user.accountAccessState) return { state: user.accountAccessState, version: user.authVersion };
      if (input.state === 'enabled') {
        await this.auth.assertLoginEligibility(user);
        const binding = await tx.externalIdentityBinding.findFirst({ where: { userId, provider: 'dingtalk', endedAt: null, status: 'enabled' } });
        if (!binding) throw new BadRequestException('请先完成本人钉钉身份核验和关联，再开通正式使用');
      }
      const updated = await tx.user.update({ where: { id: userId }, data: { accountAccessState: input.state, authVersion: { increment: 1 } } });
      await tx.auditLog.create({ data: { userId: session.id, action: input.state === 'enabled' ? 'enable_employee_account' : 'pause_employee_account',
        entityType: 'employee_account', entityId: userId, oldValue: { state: user.accountAccessState },
        newValue: { state: input.state, reason: input.reason?.trim() ?? null, credentialPreserved: true } } });
      return { state: updated.accountAccessState, version: updated.authVersion };
    });
  }

  async requirePasswordReset(userId: string, input: AccountResetInput, session: AuthUser) {
    if (!input.reason?.trim() || !Number.isInteger(input.version)) throw new BadRequestException('请填写要求本人重新设密的原因');
    return this.prisma.$transaction(async tx => {
      await this.lock(tx, userId, session.id);
      await this.assertManager(tx, session);
      const user = await this.target(tx, userId);
      if (user.authVersion !== input.version) throw new ConflictException('账号状态已更新，请刷新后再操作');
      if (user.accountAccessState !== 'enabled') throw new BadRequestException('测试状态不设置个人密码，开通后由本人钉钉验证设置');
      await tx.user.update({ where: { id: userId }, data: { passwordHash: null, personalPasswordVerifiedAt: null,
        mustChangePassword: false, authVersion: { increment: 1 } } });
      await tx.auditLog.create({ data: { userId: session.id, action: 'require_employee_password_reset', entityType: 'employee_account',
        entityId: userId, newValue: { state: user.accountAccessState, reason: input.reason.trim() } } });
      return { success: true };
    });
  }

  private async target(tx: Prisma.TransactionClient, userId: string): Promise<User> {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new NotFoundException('员工不存在');
    if (user.accountType === 'service' || user.sysRole === 'system_admin') throw new ForbiddenException('系统管理和应急账号独立维护，不使用员工测试密码流程');
    return user;
  }

  private lock(tx: Prisma.TransactionClient, userId: string, operatorId: string) {
    return tx.$queryRaw`SELECT id FROM users WHERE id IN (${userId}::uuid, ${operatorId}::uuid) ORDER BY id FOR UPDATE`;
  }
}
