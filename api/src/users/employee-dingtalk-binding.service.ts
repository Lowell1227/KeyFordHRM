import { BadRequestException, ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { resolve } from 'path';
import { AuthService } from '../auth/auth.service';
import { AuthUser } from '../common/types/auth.types';
import { DingtalkIdentity, DingtalkService, DingtalkUser } from '../dingtalk/dingtalk.service';
import { approvedEmploymentSourceWhere, shanghaiBusinessDate } from '../employee-archives/employment-timeline';
import { PrismaService } from '../prisma/prisma.service';
import { EmployeeAccountAccessService } from './employee-account-access.service';

export interface BindingPreviewInput { version: number; mobile?: string }
export interface BindingConfirmInput { proof: string; confirmed: boolean; reason?: string }
interface Proof {
  operatorId: string; operatorVersion: number; targetId: string; version: number; targetSnapshot: string;
  config: string; member: DingtalkUser; expires: number; simulation: boolean; reasonRequired: boolean;
}

@Injectable()
export class EmployeeDingtalkBindingService {
  // Ephemeral encryption key deliberately invalidates outstanding previews on process restart.
  private readonly proofKey = randomBytes(32);
  constructor(private readonly prisma: PrismaService, private readonly accounts: EmployeeAccountAccessService,
    private readonly auth: AuthService, private readonly dingtalk: DingtalkService) {}

  async preview(userId: string, input: BindingPreviewInput, session: AuthUser) {
    const actor = await this.accounts.assertManager(this.prisma, session);
    await this.employment(this.prisma, actor);
    const target = await this.target(this.prisma, userId);
    if (!Number.isSafeInteger(input.version) || target.authVersion !== input.version) throw this.changed();
    const mobile = this.mobile(input.mobile?.trim() || target.phone || '');
    const identity = this.dingtalk.getIdentitySnapshot();
    const config = await this.fingerprint(this.prisma, identity);
    const result = await this.member(this.prisma, mobile, identity);
    if (config !== await this.fingerprint(this.prisma)) throw this.changed();
    await this.conflicts(this.prisma, target, result.member);
    const phoneComparison = !target.phone ? 'missing' : this.normalizeMobile(target.phone) === mobile ? 'matched' : 'different';
    const nameMatches = target.name.trim() === result.member.name.trim();
    const expires = Date.now() + 5 * 60_000;
    const proof = this.seal({ operatorId: session.id, operatorVersion: session.authVersion!, targetId: userId,
      version: target.authVersion, targetSnapshot: this.targetSnapshot(target), config, member: result.member,
      expires, simulation: result.simulation, reasonRequired: phoneComparison !== 'matched' || !nameMatches });
    return { proof, expiresAt: new Date(expires).toISOString(), name: result.member.name,
      mobileMasked: this.mask(mobile), employeeName: target.name, phoneComparison, nameMatches, simulation: result.simulation };
  }

  async confirm(userId: string, input: BindingConfirmInput, session: AuthUser) {
    const proof = this.open(input.proof);
    this.assertProof(proof, userId, session);
    if (input.confirmed !== true) throw new BadRequestException('请先核对并勾选本人身份');
    if (proof.reasonRequired && !input.reason?.trim()) throw new BadRequestException('姓名或手机号存在差异，请填写核对原因');
    if ((input.reason?.length ?? 0) > 500) throw new BadRequestException('核对原因最多500字');
    const actor = await this.accounts.assertManager(this.prisma, session);
    await this.employment(this.prisma, actor);
    const identity = this.dingtalk.getIdentitySnapshot();
    if (await this.fingerprint(this.prisma, identity) !== proof.config) throw this.changed();
    const result = await this.member(this.prisma, proof.member.mobile!, identity);
    if (this.memberSnapshot(result.member) !== this.memberSnapshot(proof.member) || result.simulation !== proof.simulation) throw this.changed();
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM users WHERE id IN (${userId}::uuid, ${session.id}::uuid) ORDER BY id FOR UPDATE`;
        const currentActor = await this.accounts.assertManager(tx, session);
        await this.employment(tx, currentActor);
        const target = await this.target(tx, userId);
        this.assertProof(proof, userId, session);
        if (target.authVersion !== proof.version || this.targetSnapshot(target) !== proof.targetSnapshot
          || await this.fingerprint(tx) !== proof.config) throw this.changed();
        const binding = await this.conflicts(tx, target, result.member);
        if (binding?.status === 'enabled' && target.accountAccessState === 'enabled') throw new ConflictException('该员工已关联并开通，请刷新账号状态');
        if (binding) await tx.externalIdentityBinding.update({ where: { id: binding.id },
          data: { status: 'enabled', disabledAt: null, disabledById: null, disabledReason: null } });
        else await tx.externalIdentityBinding.create({ data: { userId, provider: 'dingtalk', status: 'enabled',
          externalUserId: result.member.userid, externalUnionId: result.member.unionid, boundById: session.id } });
        const updated = await tx.user.updateMany({ where: { id: userId, authVersion: proof.version }, data: {
          dingtalkId: result.member.userid, dingtalkUnionId: result.member.unionid,
          accountAccessState: 'enabled', authVersion: { increment: 1 } } });
        if (updated.count !== 1) throw this.changed();
        const reason = input.reason?.trim().replace(/1[3-9]\d{9}/g, '[手机号已隐藏]')
          .split(result.member.mobile!).join('[手机号已隐藏]') ?? null;
        await tx.auditLog.create({ data: { userId: session.id, action: 'bind_and_enable_employee_account', entityType: 'employee_account', entityId: userId,
          oldValue: { state: target.accountAccessState }, newValue: { state: 'enabled', provider: 'dingtalk', reason,
            simulation: result.simulation, credentialPreserved: true } } });
        return { state: 'enabled' as const, version: proof.version + 1 };
      });
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') throw new ConflictException('该钉钉身份或员工账号已被关联，请刷新后核对');
      throw error;
    }
  }

  private async target(tx: Prisma.TransactionClient, userId: string) {
    const target = await tx.user.findUnique({ where: { id: userId } });
    if (!target || target.deletedAt || target.archivedAt || target.accountType !== 'employee'
      || target.sysRole === 'system_admin' || target.isAssessorOnly || !['active', 'probation'].includes(target.status)) {
      throw new ForbiddenException('仅可为当前有效任职的员工关联并开通');
    }
    await this.employment(tx, target);
    return target;
  }
  private async employment(tx: Prisma.TransactionClient, user: User) {
    if (user.deletedAt || user.archivedAt || !['active', 'probation'].includes(user.status)) throw new ForbiddenException('当前任职已变更');
    if (user.accountType === 'service') return;
    const today = shanghaiBusinessDate(new Date());
    const employment = await tx.employmentRecord.findFirst({ where: { userId: user.id, effectiveFrom: { lte: today },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }], AND: [approvedEmploymentSourceWhere] },
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], select: { id: true, employeeStatus: true } });
    if (!employment || !['active', 'probation'].includes(employment.employeeStatus)) throw new ForbiddenException('当前无有效任职，不能关联并开通');
  }
  private async conflicts(tx: Prisma.TransactionClient, target: User, member: DingtalkUser) {
    if ((target.dingtalkId && target.dingtalkId !== member.userid) || (target.dingtalkUnionId && target.dingtalkUnionId !== member.unionid)) {
      throw new ConflictException('该员工已有其他钉钉身份，不能覆盖或换绑');
    }
    const rows = await tx.externalIdentityBinding.findMany({ where: { provider: 'dingtalk', endedAt: null,
      OR: [{ userId: target.id }, { externalUnionId: member.unionid }, { externalUserId: member.userid }] } });
    if (rows.length > 1 || rows.some(row => row.userId !== target.id || row.externalUserId !== member.userid || row.externalUnionId !== member.unionid)) {
      throw new ConflictException('该钉钉身份或员工已有其他关联，不能覆盖');
    }
    const legacy = await tx.user.findFirst({ where: { id: { not: target.id }, OR: [{ dingtalkId: member.userid }, { dingtalkUnionId: member.unionid }] }, select: { id: true } });
    if (legacy) throw new ConflictException('该钉钉身份已关联其他员工');
    return rows[0] ?? null;
  }
  private async member(tx: Prisma.TransactionClient, mobile: string, identity: Readonly<DingtalkIdentity>): Promise<{ member: DingtalkUser; simulation: boolean }> {
    if (process.env.HRM_PREVIEW === 'true') {
      await this.assertPreview(tx);
      const fixture = await tx.systemConfig.findUnique({ where: { key: 'hr_dingtalk_binding_preview_v1' } });
      const value = fixture?.value as any;
      if (value?.fictional !== true || !Array.isArray(value.members)) throw new ServiceUnavailableException('虚构钉钉核验资料尚未准备');
      const members = value.members.filter((item: DingtalkUser) => item.mobile === mobile);
      if (members.length !== 1) throw new BadRequestException(members.length ? '查到多个钉钉身份，请核对后重试' : '未查到该手机号的钉钉成员');
      this.validateMember(members[0], mobile);
      return { member: this.memberProjection(members[0]), simulation: true };
    }
    try {
      const member = await this.dingtalk.findMemberByMobile(mobile, identity);
      this.validateMember(member, mobile);
      return { member: this.memberProjection(member), simulation: false };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new ServiceUnavailableException('钉钉成员核验未完成，请检查应用通讯录权限及连接后重试');
    }
  }
  private validateMember(member: DingtalkUser, mobile: string) {
    if (!member || typeof member.userid !== 'string' || !member.userid.trim() || typeof member.unionid !== 'string' || !member.unionid.trim()
      || typeof member.name !== 'string' || !member.name.trim() || member.active === false
      || typeof member.mobile !== 'string' || this.normalizeMobile(member.mobile) !== mobile) throw new BadRequestException('钉钉成员身份不完整、未激活或手机号不一致，请核对后重试');
  }
  private memberProjection(member: DingtalkUser): DingtalkUser {
    return { userid: member.userid, unionid: member.unionid, name: member.name,
      mobile: this.normalizeMobile(member.mobile!), active: member.active };
  }
  private async assertPreview(tx: Prisma.TransactionClient) {
    try { require(resolve(process.cwd(), 'prisma/preview-guard.cjs')).assertPreviewEnvironment(process.env); }
    catch { throw new ServiceUnavailableException('虚构钉钉核验仅可在已隔离的开发预览中使用'); }
    const marker = await tx.systemConfig.findUnique({ where: { key: 'local_preview_fixture_v1' } });
    if ((marker?.value as any)?.fictional !== true) throw new ServiceUnavailableException('虚构预览标记缺失');
  }
  private async fingerprint(tx: Prisma.TransactionClient, identity = this.dingtalk.getIdentitySnapshot()) {
    if (process.env.HRM_PREVIEW === 'true') {
      await this.assertPreview(tx);
      const fixture = await tx.systemConfig.findUnique({ where: { key: 'hr_dingtalk_binding_preview_v1' } });
      return this.hash(['preview', fixture?.value]);
    }
    if (!identity.corpId || !identity.appKey || !identity.appSecret) throw new ServiceUnavailableException('请先配置当前企业钉钉应用及通讯录查询权限');
    return this.hash(identity);
  }
  private memberSnapshot(member: DingtalkUser) { return this.hash([member.userid, member.unionid, member.name, member.mobile, member.active]); }
  private targetSnapshot(target: User) { return this.hash([target.id, target.updatedAt, target.phone, target.name, target.status, target.accountType,
    target.accountAccessState, target.dingtalkId, target.dingtalkUnionId, target.archivedAt, target.deletedAt]); }
  private hash(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
  private normalizeMobile(value: string) { return value.replace(/^\+86/, '').replace(/[\s-]/g, ''); }
  private mobile(value: string) { const mobile = this.normalizeMobile(value);
    const valid = process.env.HRM_PREVIEW === 'true' ? /^\d{8,15}$/.test(mobile) : /^1[3-9]\d{9}$/.test(mobile);
    if (!valid) throw new BadRequestException('请输入有效的11位手机号，或先补齐档案手机号'); return mobile; }
  private mask(value: string) { return value.slice(0, 3) + '****' + value.slice(-4); }
  private changed() { return new ConflictException('核验或账号状态已变化，请刷新后重新查找钉钉成员'); }
  private assertProof(proof: Proof, userId: string, session: AuthUser) {
    if (proof.targetId !== userId || proof.operatorId !== session.id || proof.operatorVersion !== session.authVersion
      || session.loginMode !== 'formal' || !Number.isFinite(proof.expires) || Date.now() >= proof.expires) throw this.changed();
  }
  private seal(proof: Proof) {
    const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', this.proofKey, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(proof), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  }
  private open(value: string): Proof {
    try {
      if (typeof value !== 'string' || value.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(value)) throw this.changed();
      const data = Buffer.from(value, 'base64url');
      if (data.toString('base64url') !== value) throw this.changed();
      const decipher = createDecipheriv('aes-256-gcm', this.proofKey, data.subarray(0, 12)); decipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'));
    } catch { throw this.changed(); }
  }
}
