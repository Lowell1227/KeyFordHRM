<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessageBox } from 'element-plus';
import type { AxiosError } from 'axios';
import UserSelect from '@/components/common/UserSelect.vue';
import { employeeArchivesApi, type EmployeeDataReview } from '@/api/employee-archives.api';

const props = defineProps<{ request: EmployeeDataReview; busy: boolean }>();
const emit = defineEmits<{
  busy: [value: boolean];
  submitted: [value: EmployeeDataReview];
  reload: [];
}>();
const original = props.request;
const initialManager = original.proposedValue.performance?.managerId ?? null;
const manager = ref<string | null>(initialManager);
const error = ref('');
const state = ref<'checking' | 'ready' | 'retry' | 'blocked' | 'saving' | 'saved'>('checking');
const ready = computed(() => state.value === 'ready' && !props.busy);

async function checkOriginal() {
  state.value = 'checking';
  error.value = '';
  try {
    const current = original.userId && await employeeArchivesApi.getCurrentReentry(original.userId);
    if (!current || current.id !== original.id || current.userId !== original.userId
      || !Number.isSafeInteger(original.requestVersion) || current.requestVersion !== original.requestVersion
      || current.profileReviewStatus !== 'approved' || current.performanceReviewStatus !== 'rejected'
      || current.onboardingStatus !== original.onboardingStatus || current.intakeType !== 'new_hire'
      || current.cancelledAt || current.archivedAt || current.recordStatus !== 'submitted') {
      state.value = 'blocked';
      error.value = '当前入职申请已变化或失效，请核对原单后再办理。';
      return;
    }
    state.value = 'ready';
  } catch (e) {
    const status = (e as AxiosError).response?.status;
    state.value = status === 403 || status === 404 ? 'blocked' : 'retry';
    error.value = status === 403 ? '办理权限已变化，请联系管理员核对。' : '暂时无法核对原单，请重新读取。';
  }
}
onMounted(checkOriginal);

async function submit() {
  if (!ready.value) return;
  state.value = 'saving';
  error.value = '';
  emit('busy', true);
  try {
    const result = await employeeArchivesApi.reviseReentry(original.id, {
      performanceOnly: true, performanceManagerId: manager.value ?? null, expectedRequestVersion: original.requestVersion,
    }, true);
    state.value = 'saved';
    emit('submitted', result);
  } catch (e) {
    const response = (e as AxiosError<{ message?: string }>).response;
    const status = response?.status;
    if (status === 403 || status === 404 || status === 409) {
      state.value = 'blocked';
      error.value = status === 403 ? '办理权限已变化，未提交。请联系管理员核对。' : '原单已变更或失效，未提交。请重新核对。';
    } else if (!status || status >= 500 || status === 408) {
      state.value = 'retry';
      error.value = '提交结果尚未确认，选择已保留。请先核对原单，再决定是否重提。';
    } else {
      state.value = 'ready';
      error.value = response?.data?.message || '未提交，请核对绩效直属上级后重试。';
    }
  } finally {
    emit('busy', false);
  }
}
async function prepareToLeave() {
  if (state.value === 'saving') return false;
  if (state.value === 'saved' || (manager.value ?? null) === initialManager) return true;
  return ElMessageBox.confirm('已选择的绩效直属上级尚未确认提交，放弃本次修改？', '未提交的修改', {
    confirmButtonText: '放弃修改', cancelButtonText: '继续修改',
  }).then(() => true, () => false);
}
async function recheck() {
  if (state.value === 'retry') await checkOriginal();
  else if (await prepareToLeave()) emit('reload');
}
defineExpose({ ready, submit, prepareToLeave, dirty: computed(() => (manager.value ?? null) !== initialManager) });
</script>
<template>
  <section class="returned-performance">
    <el-alert :title="'退回原因：' + (original.rejectedReason || '未填写，请与审核人核对')" type="warning" :closable="false" />
    <el-form label-position="top" @submit.prevent>
      <el-form-item label="绩效直属上级">
        <UserSelect v-model="manager" :disabled="!ready" clearable eligible-for="direct_manager"
          :disabled-ids="original.userId ? [original.userId] : []" />
      </el-form-item>
    </el-form>
    <div v-if="error" role="alert">
      {{ error }}
      <el-button v-if="state === 'blocked' || state === 'retry'" link type="primary" @click="recheck">核对原单</el-button>
    </div>
    <small v-else>{{ state === 'checking' ? '正在核对原单…' : '仅修改绩效关系，花名册直属主管和已审核的任职资料不变。' }}</small>
  </section>
</template>
<style scoped>
.returned-performance { display: grid; gap: 12px; margin-bottom: 16px; overflow-wrap: anywhere; }
.returned-performance :deep(.el-form-item) { margin: 0; }
@media (max-width: 768px) {
  .returned-performance :deep(.el-select__wrapper) { min-height: 44px; }
}
.returned-performance [role="alert"] { color: var(--el-color-danger); }
.returned-performance small { color: var(--el-text-color-secondary); font-size: 13px; }
</style>
