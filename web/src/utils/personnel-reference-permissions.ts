import type { CurrentUser } from '@/types/api.types';
import type { PersonnelReferenceKind } from '@/api/personnel-reference-data.api';
import { hasModuleCapability, hasAnyModuleCapability } from './module-permissions';

type ReferenceUser = Pick<CurrentUser, 'sysRole' | 'hrCapabilities'> | null | undefined;

export function canWritePersonnelReferenceData(user: ReferenceUser): boolean {
  return hasModuleCapability(user, 'personnel_reference_edit');
}

export function canReadPersonnelReferenceData(user: ReferenceUser, kind: PersonnelReferenceKind): boolean {
  return canWritePersonnelReferenceData(user)
    || hasAnyModuleCapability(user, ['employee_archive_view', 'employee_archive_edit', 'employee_archive_review', 'employee_lifecycle_manage', 'employee_contract_manage'])
    || (kind === 'education' && hasModuleCapability(user, 'recruitment_edit'))
    || (kind === 'job_family' && hasModuleCapability(user, 'organization_edit'));
}
