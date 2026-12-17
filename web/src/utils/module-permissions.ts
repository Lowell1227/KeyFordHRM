export interface ModulePermissionSubject {
  sysRole?: string;
  hrCapabilities?: readonly string[] | null;
  isAssessorOnly?: boolean;
}

/** Mirrors the server's explicit business-capability rules. */
export function hasModuleCapability(user: ModulePermissionSubject | null | undefined, capability: string): boolean {
  if (!user || user.isAssessorOnly) return false;
  const capabilities = user.hrCapabilities ?? [];
  if (capabilities.includes(capability)) return true;
  if (capability === 'employee_account_manage' && user.sysRole === 'system_admin') return true;
  if (capability === 'employee_archive_view') return capabilities.some(value =>
    ['employee_archive_edit', 'employee_archive_review', 'employee_archive_export', 'employee_contract_manage'].includes(value));
  if (capability === 'recruitment_edit') return capabilities.includes('recruitment_manage');
  if (capability === 'recruitment_view') return capabilities.some(value => ['recruitment_edit', 'recruitment_export', 'recruitment_manage'].includes(value));
  return false;
}

export function hasAnyModuleCapability(user: ModulePermissionSubject | null | undefined, capabilities: readonly string[]): boolean {
  return capabilities.some(capability => hasModuleCapability(user, capability));
}
