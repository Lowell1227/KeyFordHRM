<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { isAxiosError } from 'axios';
import { ElMessage } from 'element-plus';
import { Back, Check, EditPen, Refresh } from '@element-plus/icons-vue';
import { employeeArchivesApi, type EmployeeDataReview, type EmployeeOnboardingResult } from '@/api/employee-archives.api';
import { arrivalConfirmationError, canReviseArrivalDate, hasSplitFirstHireDates, isCancelledNewHireArrival, isPendingArrival, reviewedArrivalDate } from '@/utils/employee-lifecycle';
import { calculatePlannedRegularDate, inferPlannedRegularDateMode, type PlannedRegularDateMode } from '@/utils/planned-regular-date';

const props = defineProps<{ request: EmployeeDataReview; canConfirm: boolean; canEdit: boolean; busy?: boolean }>();
const emit = defineEmits<{ confirmed: [request: EmployeeOnboardingResult]; busy: [value: boolean]; refresh: [] }>();
const saving = ref(false);
const error = ref('');
const editingDate = ref(false);
const dateReviewRequired = ref(false);
const proposedDate = ref('');
const plannedRegularDateMode = ref<PlannedRegularDateMode>('auto');
const employee = computed(() => props.request.proposedValue?.employee ?? {});
const originalRegularDateMode = computed(() => inferPlannedRegularDateMode({
  mode: props.request.proposedValue?.draftMeta?.plannedRegularDateMode,
  entryDate: employee.value.entryDate as string, legacyStartDate: reviewedArrivalDate(props.request),
  months: employee.value.probationMonths as number | null, plannedDate: employee.value.plannedRegularDate as string,
}));
const regularDatePreview = computed(() => plannedRegularDateMode.value === 'auto'
  ? calculatePlannedRegularDate(proposedDate.value, employee.value.probationMonths as number | null)
  : typeof employee.value.plannedRegularDate === 'string' ? employee.value.plannedRegularDate.slice(0, 10) : '');
const pendingArrival = computed(() => isPendingArrival(props.request));
const reopening = computed(() => isCancelledNewHireArrival(props.request));
const title = computed(() => reopening.value ? '重新办理入职' : pendingArrival.value ? '确认到岗' : '修订到岗日期');
const canReviseDate = computed(() => props.canEdit && canReviseArrivalDate(props.request));
const visible = computed(() => (props.canConfirm && pendingArrival.value) || canReviseDate.value);
const date = computed(() => reviewedArrivalDate(props.request));
const splitDates = computed(() => hasSplitFirstHireDates(props.request));
watch(() => [props.request.id, props.request.requestVersion], () => { error.value = ''; editingDate.value = false; dateReviewRequired.value = false; });

function editDate() {
  if (!canReviseDate.value || saving.value || props.busy) return;
  proposedDate.value = splitDates.value ? '' : date.value;
  plannedRegularDateMode.value = originalRegularDateMode.value;
  editingDate.value = true;
  error.value = '';
}
function restorePlannedRegularDate() { plannedRegularDateMode.value = 'auto'; }

async function submitDate() {
  if (!canReviseDate.value || saving.value || props.busy) return;
  const regularDateChanged = plannedRegularDateMode.value !== originalRegularDateMode.value
    || regularDatePreview.value !== (typeof employee.value.plannedRegularDate === 'string' ? employee.value.plannedRegularDate.slice(0, 10) : '');
  if (!proposedDate.value || (!reopening.value && !splitDates.value && !dateReviewRequired.value && proposedDate.value === date.value && !regularDateChanged)) {
    error.value = '请核对并选择拟到岗日期。';
    return;
  }
  if (!Number.isInteger(props.request.requestVersion)) { error.value = '缺少申请版本，请刷新后重试。'; return; }
  const request = props.request;
  const restoring = reopening.value;
  error.value = '';
  saving.value = true;
  emit('busy', true);
  try {
    const updated = await employeeArchivesApi.reviseArrivalDate(request.id, { arrivalDate: proposedDate.value, requestVersion: request.requestVersion!,
      plannedRegularDateMode: plannedRegularDateMode.value });
    if (props.request.id !== request.id) return;
    emit('confirmed', updated);
    editingDate.value = false;
    ElMessage.success(restoring ? '原入职申请已重新提交审核，审核通过后再确认到岗' : '到岗日期变更已提交审核，审核通过后再确认到岗');
  } catch (cause) {
    if (props.request.id !== request.id) return;
    error.value = isAxiosError(cause) && typeof cause.response?.data?.message === 'string'
      ? cause.response.data.message : '日期变更未提交，填写内容仍保留，请重试。';
  } finally {
    saving.value = false;
    emit('busy', false);
  }
}

async function confirmArrival() {
  if (!pendingArrival.value || !props.canConfirm || saving.value || props.busy) return;
  const request = props.request;
  error.value = arrivalConfirmationError(request, date.value);
  if (error.value) return;
  saving.value = true;
  emit('busy', true);
  try {
    const updated = await employeeArchivesApi.confirmArrival(request.id, {
      arrivalDate: date.value, requestVersion: request.requestVersion!,
    });
    if (props.request.id !== request.id) return;
    emit('confirmed', updated);
    ElMessage.success(updated.onboardingStatus === 'effective' ? '到岗已确认，任职已生效' : '到岗确认已记录，请核对办理进度');
  } catch (cause) {
    if (props.request.id !== request.id) return;
    const message = isAxiosError(cause) ? cause.response?.data?.message : undefined;
    dateReviewRequired.value = isAxiosError(cause) && cause.response?.data?.data?.dateReviewRequired === true;
    error.value = typeof message === 'string' && message ? message : '到岗确认未完成，请刷新详情后重试。';
  } finally {
    saving.value = false;
    emit('busy', false);
  }
}
</script>

<template>
  <section v-if="visible" class="arrival-confirmation" :aria-label="title">
    <header class="arrival-confirmation__header">
      <h3><el-icon><EditPen /></el-icon>{{ title }}</h3>
      <span>当前操作</span>
    </header>
    <el-form label-position="top" @submit.prevent="editingDate ? submitDate() : confirmArrival()">
      <el-form-item v-if="!editingDate" label="拟到岗日期" :error="error">
        <el-input :model-value="splitDates ? '待核对' : date" readonly aria-label="拟到岗日期" />
      </el-form-item>
      <el-form-item v-else label="重新提交的拟到岗日期" :error="error">
        <el-date-picker v-model="proposedDate" type="date" value-format="YYYY-MM-DD" :disabled="saving || busy" />
      </el-form-item>
      <el-form-item v-if="editingDate" label="预计转正日期">
        <el-input :model-value="regularDatePreview || '未填写'" readonly aria-label="预计转正日期" />
        <small v-if="plannedRegularDateMode === 'auto'">{{ regularDatePreview ? '按本次入职日期和试用期自动计算。' : '需填写入职日期和试用期月数后才能计算。' }}</small>
        <template v-else><small>保留人事原指定的日期。</small><el-button link type="primary" :disabled="saving || busy" @click="restorePlannedRegularDate">恢复自动计算</el-button></template>
      </el-form-item>
      <p v-if="splitDates">原日期不一致，须核对拟到岗日期并重新审核。</p>
      <p v-else-if="reopening">重新提交后须审核，可沿用原拟到岗日期。</p>
      <p v-else-if="canConfirm && pendingArrival && !editingDate">请在员工实际到岗后确认。实际日期有变，请先改期并重新审核。</p>
      <div class="arrival-actions">
        <template v-if="editingDate">
          <el-button :icon="Back" :disabled="saving || busy" @click="editingDate = false; error = ''">返回</el-button>
          <el-button type="primary" :icon="Check" :loading="saving" :disabled="busy && !saving" @click="submitDate">{{ reopening ? '重新提交审核' : '提交日期变更' }}</el-button>
        </template>
        <template v-else>
          <el-button v-if="canConfirm && pendingArrival && !splitDates && !dateReviewRequired" type="primary" :icon="Check" :loading="saving" :disabled="busy && !saving" @click="confirmArrival">确认到岗</el-button>
          <el-button v-if="canReviseDate" :icon="EditPen" :disabled="saving || busy" @click="editDate">{{ reopening ? '重新办理入职' : '修改到岗日期' }}</el-button>
        </template>
        <el-button v-if="error" :icon="Refresh" :disabled="saving || busy" @click="emit('refresh')">刷新详情</el-button>
      </div>
    </el-form>
  </section>
</template>

<style scoped>
.arrival-confirmation { margin-top: 14px; padding: 16px; border: 1px solid var(--el-color-primary-light-7); border-left: 3px solid var(--el-color-primary); border-radius: 6px; background: var(--el-color-primary-light-9); }
.arrival-confirmation__header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 14px; }
.arrival-confirmation__header h3 { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 15px; }
.arrival-confirmation__header > span { color: var(--el-color-primary); font-size: 12px; }
.arrival-confirmation p { margin: 12px 0; color: var(--el-text-color-secondary); line-height: 1.6; }
.arrival-confirmation :deep(.el-form-item__error) { position: static; line-height: 1.5; }
.arrival-confirmation :deep(.el-date-editor) { max-width: 100%; width: 100%; }
.arrival-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.arrival-actions :deep(.el-button) { margin-left: 0; }
@media (max-width: 640px) {
  .arrival-confirmation { padding: 12px; }
  .arrival-actions :deep(.el-button) { white-space: normal; height: auto; min-height: 32px; }
}
</style>
