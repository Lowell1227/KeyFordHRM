import { computed } from 'vue';
import { useAuthStore } from '@/stores/auth.store';
import { hasModuleCapability } from '@/utils/module-permissions';

export function useTalentPermissions() {
  const auth = useAuthStore();
  const canEdit = computed(() => hasModuleCapability(auth.user, 'recruitment_edit'));
  const canRead = computed(() => hasModuleCapability(auth.user, 'recruitment_view'));
  const canReviewDemand = computed(() => hasModuleCapability(auth.user, 'recruitment_demand_review'));
  const canReadDemand = computed(() => canRead.value || canReviewDemand.value);
  const canExport = computed(() => hasModuleCapability(auth.user, 'recruitment_export'));
  const canManage = computed(() => hasModuleCapability(auth.user, 'recruitment_manage'));
  const canOnboard = computed(() => canEdit.value && hasModuleCapability(auth.user, 'employee_lifecycle_manage'));
  return { canEdit, canRead, canReadDemand, canReviewDemand, canExport, canManage, canDelete: canManage, canShare: canManage, canOnboard };
}
