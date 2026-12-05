import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';

export function usePeriodReviewLeaveGuard(snapshot: () => string, busy: () => boolean) {
  const savedSnapshot = ref<string>();
  const dirty = computed(() => savedSnapshot.value !== undefined && snapshot() !== savedSnapshot.value);
  let confirmation: Promise<boolean> | undefined;

  function markSaved(value = snapshot()) {
    savedSnapshot.value = value;
  }

  async function confirmDiscardChanges(): Promise<boolean> {
    if (busy()) {
      ElMessage.warning('正在保存或提交月评，请稍候再离开');
      return false;
    }
    if (!dirty.value) return true;
    if (!confirmation) {
      confirmation = ElMessageBox.confirm('存在未保存的月评，确定放弃修改并离开？', '放弃未保存修改？', {
        confirmButtonText: '放弃修改', cancelButtonText: '继续编辑', type: 'warning',
      }).then(() => !busy(), (error: unknown) => {
        if (error === 'cancel' || error === 'close') return false;
        throw error;
      }).finally(() => { confirmation = undefined; });
    }
    return confirmation;
  }

  function handleBeforeUnload(event: BeforeUnloadEvent) {
    if (!dirty.value && !busy()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  onBeforeRouteUpdate(confirmDiscardChanges);
  onBeforeRouteLeave(confirmDiscardChanges);
  onMounted(() => window.addEventListener('beforeunload', handleBeforeUnload));
  onBeforeUnmount(() => window.removeEventListener('beforeunload', handleBeforeUnload));
  return { markSaved };
}
