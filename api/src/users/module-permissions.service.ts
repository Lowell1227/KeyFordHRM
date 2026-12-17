import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../common/types/auth.types';
import { CURRENT_WORKER_STATUSES } from '../common/personnel/current-worker';
import { modulePermissionProjection, permissionModule } from '../auth/module-permission-catalog';

export interface UpdateModulePermissionsInput { version: number; capabilities: string[] }

@Injectable()
export class ModulePermissionsService {
  constructor(private readonly prisma: PrismaService) {}

  private async administrator(tx: Prisma.TransactionClient, session: AuthUser) {
    if (session.loginMode !== 'formal') throw new ForbiddenException('请使用正式系统管理员身份配置模块权限');
    const actor = await tx.user.findUnique({ where: { id: session.id } });
    if (!actor || actor.sysRole !== 'system_admin' || actor.isAssessorOnly || actor.deletedAt || actor.archivedAt
      || !CURRENT_WORKER_STATUSES.includes(actor.status) || actor.authVersion !== session.authVersion
      || (actor.accountType !== 'service' && actor.accountAccessState !== 'enabled')) {
      throw new ForbiddenException('系统管理资格已变更，请重新登录');
    }
  }

  private async target(tx: Prisma.TransactionClient, id: string) {
    const user = await tx.user.findUnique({ where: { id } });
    if (!user || user.deletedAt) throw new NotFoundException('员工不存在');
    if (user.isAssessorOnly) throw new BadRequestException('纯评审账号不接受员工模块授权');
    return user;
  }

  async get(id: string, session: AuthUser) {
    await this.administrator(this.prisma, session);
    return modulePermissionProjection(await this.target(this.prisma, id));
  }

  async update(id: string, moduleKey: string, input: UpdateModulePermissionsInput, session: AuthUser) {
    const module = permissionModule(moduleKey);
    if (!module || !Number.isSafeInteger(input.version) || input.version < 0 || !Array.isArray(input.capabilities)
      || input.capabilities.length !== new Set(input.capabilities).size
      || input.capabilities.some(value => !module.options.some(option => option.value === value))) {
      throw new BadRequestException('请选择本模块内有效且不重复的权限');
    }
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id IN (${id}::uuid, ${session.id}::uuid) ORDER BY id FOR UPDATE`;
      await this.administrator(tx, session);
      const target = await this.target(tx, id);
      if (target.authVersion !== input.version) throw new ConflictException('员工权限已更新，本次选择已保留，请刷新权限后核对再保存');
      const keys = new Set<string>(module.options.map(option => option.value));
      const before = target.hrCapabilities.filter(capability => keys.has(capability)).sort();
      const selected = [...input.capabilities].sort();
      if (JSON.stringify(before) === JSON.stringify(selected)) return modulePermissionProjection(target);
      const capabilities = [...new Set([...target.hrCapabilities.filter(capability => !keys.has(capability)), ...selected])].sort();
      const updated = await tx.user.update({ where: { id }, data: { hrCapabilities: capabilities, authVersion: { increment: 1 } } });
      await tx.auditLog.create({ data: {
        userId: session.id, action: 'user_module_permissions_updated', entityType: 'user', entityId: id,
        oldValue: { module: module.key, capabilities: before, version: target.authVersion },
        newValue: { module: module.key, capabilities: selected, version: updated.authVersion,
          added: selected.filter(capability => !before.includes(capability)), removed: before.filter(capability => !selected.includes(capability)) },
      } });
      return modulePermissionProjection(updated);
    });
  }
}
