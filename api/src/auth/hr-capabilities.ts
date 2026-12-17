export const HR_CAPABILITIES = [
  'employee_account_manage',
  'employee_archive_edit',
  'employee_archive_review',
  'organization_edit',
  'organization_review',
  'cycle_plan_edit',
  'cycle_plan_review',
  'cycle_terminate',
  'cycle_delete',
  'performance_calibration',
  'performance_publish',
  'performance_lifecycle_view',
  'performance_lifecycle_terminate',
  'performance_lifecycle_delete',
  'confirmation_manage',
  'talent_hiring_confirm',
  'recruitment_view',
  'recruitment_edit',
  'recruitment_demand_review',
  'employee_archive_view',
  'employee_archive_export',
  'employee_contract_manage',
  'employee_lifecycle_manage',
  'personnel_reference_edit',
  'recruitment_export',
  'performance_global_manage',
  'employee_directory_export',
  'recruitment_manage',
] as const;

export type HrCapability = typeof HR_CAPABILITIES[number];

export interface HrCapabilitySubject {
  sysRole: string;
  hrCapabilities?: readonly string[] | null;
  isAssessorOnly?: boolean;
}

export function hasHrCapability(
  subject: HrCapabilitySubject,
  capability: HrCapability,
): boolean {
  if (subject.isAssessorOnly) return false;
  const capabilities = subject.hrCapabilities ?? [];
  if (capabilities.includes(capability)) return true;
  // Account administration remains part of the independent technical administrator identity.
  if (capability === 'employee_account_manage' && subject.sysRole === 'system_admin') return true;
  if (capability === 'employee_archive_view') return capabilities.some(value =>
    ['employee_archive_edit', 'employee_archive_review', 'employee_archive_export', 'employee_contract_manage'].includes(value));
  if (capability === 'recruitment_view') return capabilities.some(value => ['recruitment_edit', 'recruitment_export', 'recruitment_manage'].includes(value));
  if (capability === 'recruitment_edit') return capabilities.includes('recruitment_manage');
  return false;
}
