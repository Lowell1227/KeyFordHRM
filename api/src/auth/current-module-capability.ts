import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasHrCapability, HrCapability } from './hr-capabilities';
import type { AuthUser } from '@/common/types/auth.types';

export type ModuleSession = Pick<AuthUser, 'id' | 'authVersion' | 'loginMode'>;
export const moduleActorSelect = {
  id: true, name: true, sysRole: true, deptId: true, canViewAll: true,
  hrCapabilities: true, status: true, deletedAt: true, archivedAt: true,
  isAssessorOnly: true, accountType: true, accountAccessState: true, authVersion: true,
} satisfies Prisma.UserSelect;
type ModuleActor = Prisma.UserGetPayload<{ select: typeof moduleActorSelect }>;
type CurrentReader = Pick<Prisma.TransactionClient, 'user'> & Partial<Pick<Prisma.TransactionClient, '$queryRaw'>>;

export function assertModuleSessionVersion(current: Pick<ModuleActor, 'authVersion' | 'accountType' | 'accountAccessState'>, user: ModuleSession) {
  const mode = current.accountType === 'service' || current.accountAccessState === 'enabled' ? 'formal' : 'test';
  if (!Number.isSafeInteger(user.authVersion) || current.authVersion !== user.authVersion || user.loginMode !== mode) {
    throw new ForbiddenException('登录状态已变化，请重新登录后办理');
  }
}

/** Recheck the HTTP session after acquiring a business lock; hold its authorization row until commit. */
export async function assertCurrentModuleSession(tx: CurrentReader, user: ModuleSession) {
  if (!user?.id) throw new ForbiddenException('当前账号无权办理此操作');
  if (tx.$queryRaw) await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR SHARE`;
  const current = await tx.user.findUnique({ where: { id: user.id }, select: moduleActorSelect });
  if (!current || current.deletedAt || current.archivedAt
    || !['active', 'probation'].includes(current.status)) {
    throw new ForbiddenException('当前账号资格已变化，请刷新后重新办理');
  }
  assertModuleSessionVersion(current, user);
  return current;
}

export async function assertCurrentModuleCapability(tx: CurrentReader, user: ModuleSession, ...capabilities: HrCapability[]) {
  const current = await assertCurrentModuleSession(tx, user);
  if (!capabilities.some(capability => hasHrCapability(current, capability))
    || (capabilities.includes('employee_account_manage') && user.loginMode !== 'formal')) {
    throw new ForbiddenException('当前账号权限已变化，请刷新后重新办理');
  }
  return current;
}

/** Scheduler-only authorization; HTTP handlers must pass their original ModuleSession instead. */
export async function assertScheduledModuleCapability(tx: CurrentReader, actorId: string, ...capabilities: HrCapability[]) {
  if (tx.$queryRaw) await tx.$queryRaw`SELECT id FROM users WHERE id = ${actorId}::uuid FOR SHARE`;
  const current = await tx.user.findUnique({ where: { id: actorId }, select: moduleActorSelect });
  if (!current || current.deletedAt || current.archivedAt || current.isAssessorOnly
    || !['active', 'probation'].includes(current.status)
    || (current.accountType !== 'service' && current.accountAccessState !== 'enabled')
    || !capabilities.some(capability => hasHrCapability(current, capability))) {
    throw new ForbiddenException('后台任务的当前授权已失效');
  }
  return current;
}
