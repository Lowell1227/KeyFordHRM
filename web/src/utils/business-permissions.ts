import type { CurrentUser, HrCapability } from '@/types/api.types';
import { hasModuleCapability } from './module-permissions';

export function maintainedHrCapabilities(role: CurrentUser['sysRole'], capabilities: readonly HrCapability[]): HrCapability[] {
  return [...capabilities].sort();
}

type ApprovalPermissionUser = Pick<CurrentUser, 'sysRole' | 'businessCapabilities'>;

export function canMaintainContractSubjects(
  user: Pick<CurrentUser, 'sysRole' | 'hrCapabilities'> | null | undefined,
): boolean {
  return hasModuleCapability(user, 'personnel_reference_edit');
}

export function canOperatePerformanceApproval(user: ApprovalPermissionUser): boolean {
  return Boolean(user.businessCapabilities?.canOperatePerformanceApproval);
}

export function canOperatePerformanceApprovalTask(
  user: ApprovalPermissionUser & Pick<CurrentUser, 'id'>,
  approverId: string | null | undefined,
): boolean {
  return Boolean(
    approverId
    && approverId === user.id
    && canOperatePerformanceApproval(user),
  );
}
