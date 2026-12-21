<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import dayjs from 'dayjs';
import { calculatePlannedRegularDate, inferPlannedRegularDateMode } from '@/utils/planned-regular-date';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  employeeArchivesApi,
  type EmployeeDataReview,
  type EmployeeReentryBody,
  type EmployeeArchive,
} from '@/api/employee-archives.api';
import { positionsApi, type PositionRecord } from '@/api/positions.api';
import EmployeeIntakeCancelDialog from './EmployeeIntakeCancelDialog.vue';
import UserSelect from '@/components/common/UserSelect.vue';
import EmployeeCompanySelect from '@/components/common/EmployeeCompanySelect.vue';
import PersonnelReferenceSelect from '@/components/common/PersonnelReferenceSelect.vue';
import type { Department, User } from '@/types/api.types';
import { formatDateTime } from '@/utils/date';
import { applicationProgress } from '@/utils/employee-lifecycle';

const props = defineProps<{
  modelValue: boolean;
  employee: User | null;
  departments: Department[];
  talentCandidateId?: string;
  talentApplicationId?: string;
}>();
const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  submitted: [requestId?: string];
}>();

const loading = ref(false);
const plannedRegularDateAuto = ref(true);
const saving = ref(false);
const cancelling = ref(false);
const cancelDialogVisible = ref(false);
const currentRequest = ref<EmployeeDataReview | null>(null);
const positions = ref<PositionRecord[]>([]);
const historicalPosition = ref<{ id: string | null; name: string | null; jobFamily: string | null; jobFamilyId: string | null }>();
let savedSnapshot = '';
const loadError = ref('');
const submitError = ref('');
const submitAttempted = ref(false);
const formElement = ref<HTMLElement>();
let generation = 0;
const form = reactive({
  contractSubjectId: undefined as string | null | undefined, companyText: null as string | null,
  company: null as string | null, deptId: '', positionId: '',
  position: null as string | null, jobFamily: null as string | null, jobFamilyId: null as string | null,
  rosterManagerId: null as string | null, performanceManagerId: null as string | null,
  effectiveDate: '', effectiveTo: '', employeeStatus: 'probation' as 'active' | 'probation',
  employmentType: 'full_time', plannedRegularDate: '', probationMonths: 3 as number | null,
});

function flatten(items: Department[]): Department[] {
  return items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
}

function dateValue(value: unknown): string {
  return typeof value === 'string' && value ? value.slice(0, 10) : '';
}

function warningMessage(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'message' in value) return String((value as { message: unknown }).message);
  return '';
}

const statusLabel = computed(() => currentRequest.value ? applicationProgress(currentRequest.value) : '未提交');
const performanceOnly = computed(() => !!currentRequest.value && ['effective', 'pending_entry'].includes(currentRequest.value.onboardingStatus ?? '')
  && currentRequest.value.profileReviewStatus === 'approved' && currentRequest.value.performanceReviewStatus === 'rejected');
const hasCompany = computed(() => Boolean(form.contractSubjectId || form.companyText || form.company));
const positionOptions = computed(() => {
  const active = positions.value.filter(position => position.isActive)
    .map(position => position.id === form.positionId ? { ...position, name: form.position || position.name } : position);
  if (!form.positionId || active.some(position => position.id === form.positionId)) return active;
  const previous = positions.value.find(position => position.id === form.positionId);
  return [...active, { id: form.positionId, name: `${form.position || previous?.name || '历史岗位'}（${previous ? '已停用' : '已不可用'}）`, isActive: false }];
});
const keepingHistoricalPosition = computed(() => historicalPosition.value && positions.value.some(position => position.id === form.positionId)
  && (form.positionId || null) === historicalPosition.value.id
  && form.position === historicalPosition.value.name && form.jobFamily === historicalPosition.value.jobFamily
  && form.jobFamilyId === historicalPosition.value.jobFamilyId);
const positionError = computed(() => !performanceOnly.value && !keepingHistoricalPosition.value
  && (!form.positionId || !positions.value.some(position => position.id === form.positionId && position.isActive))
  ? '请选择岗位目录中启用的岗位；未修改的历史岗位可保留。' : '');
function changePosition(id?: string | null) {
  const position = positions.value.find(item => item.id === id);
  form.positionId = id || '';
  form.position = position?.name ?? null;
  form.jobFamily = position?.jobFamily ?? null;
  form.jobFamilyId = position?.jobFamilyId ?? null;
}
const isNewHire = computed(() => currentRequest.value?.intakeType === 'new_hire');
const canEdit = computed(() => !currentRequest.value || performanceOnly.value
  || (!isNewHire.value && ['draft', 'submitted', 'pending_entry'].includes(currentRequest.value.onboardingStatus ?? '')));
const canCancel = computed(() => currentRequest.value && ['draft', 'submitted', 'pending_entry'].includes(currentRequest.value.onboardingStatus ?? ''));
const flowStep = computed(() => {
  const status = currentRequest.value?.onboardingStatus;
  if (status === 'effective') return 4;
  if (status === 'pending_entry') return 3;
  if (currentRequest.value?.profileReviewStatus === 'approved') return 2;
  if (status === 'submitted') return 1;
  return 0;
});

function setFormFromRequest(request: EmployeeDataReview | null, archive?: EmployeeArchive) {
  const employee = request?.proposedValue?.employee ?? {};
  const previous = archive?.currentEmployment ?? archive?.employmentHistory[0];
  historicalPosition.value = { id: previous?.positionId ?? null, name: previous?.position ?? props.employee?.position ?? null,
    jobFamily: previous?.jobFamily ?? null, jobFamilyId: previous?.jobFamilyId ?? null };
  Object.assign(form, {
    contractSubjectId: employee.contractSubjectId ?? undefined,
    companyText: employee.companyText ?? null,
    company: employee.company ?? null,
    deptId: employee.deptId ?? props.employee?.deptId ?? '',
    positionId: request ? employee.positionId ?? '' : previous?.positionId ?? '',
    position: request ? employee.position ?? null : previous?.position ?? props.employee?.position ?? null,
    jobFamily: request ? employee.jobFamily ?? null : previous?.jobFamily ?? null,
    jobFamilyId: request ? employee.jobFamilyId ?? null : previous?.jobFamilyId ?? null,
    rosterManagerId: employee.managerId ?? null,
    performanceManagerId: request?.proposedValue?.performance?.managerId ?? null,
    effectiveDate: dateValue(employee.effectiveDate),
    effectiveTo: dateValue(employee.effectiveTo),
    employeeStatus: employee.employeeStatus ?? 'probation',
    employmentType: employee.employmentType ?? 'full_time',
    plannedRegularDate: dateValue(employee.plannedRegularDate),
    probationMonths: typeof employee.probationMonths === 'number' ? employee.probationMonths : request ? null : 3,
  });
  plannedRegularDateAuto.value = inferPlannedRegularDateMode({ mode: request?.proposedValue?.draftMeta?.plannedRegularDateMode,
    entryDate: form.effectiveDate, months: form.probationMonths, plannedDate: form.plannedRegularDate }) === 'auto';
  savedSnapshot = formSnapshot();
}

async function load() {
  if (!props.employee) return;
  const session = ++generation;
  const employeeId = props.employee.id;
  loading.value = true;
  loadError.value = '';
  submitError.value = '';
  submitAttempted.value = false;
  currentRequest.value = null;
  try {
    const availablePositions = await positionsApi.findAll({ includeInactive: true });
    const request = await employeeArchivesApi.getCurrentReentry(employeeId);
    const archive = await employeeArchivesApi.getLifecycleProfile(employeeId);
    if (session !== generation) return;
    positions.value = availablePositions;
    currentRequest.value = request;
    if (props.talentCandidateId && request?.talentCandidateId && props.talentCandidateId !== request.talentCandidateId) {
      loadError.value = '该员工已有其他人才关联的申请，请返回原申请核对。';
      return;
    }
    setFormFromRequest(request, archive);
  } catch { if (session === generation) loadError.value = '申请加载失败，请关闭后重新打开。'; }
  finally { if (session === generation) loading.value = false; }
}

watch(() => [form.effectiveDate, form.probationMonths], () => {
  if (!loading.value && !performanceOnly.value && plannedRegularDateAuto.value) fillPlannedRegularDate();
});
function fillPlannedRegularDate() {
  form.plannedRegularDate = calculatePlannedRegularDate(form.effectiveDate, form.probationMonths);
}
function markPlannedRegularDateManual() {
  if (!form.plannedRegularDate) restorePlannedRegularDate();
  else plannedRegularDateAuto.value = false;
}
function restorePlannedRegularDate() {
  plannedRegularDateAuto.value = true;
  fillPlannedRegularDate();
}
function formSnapshot() {
  return JSON.stringify({ ...form, plannedRegularDateMode: plannedRegularDateAuto.value ? 'auto' : 'manual' });
}

async function beforeClose(done: () => void) {
  if (await prepareToLeave()) done();
}
async function prepareToLeave(): Promise<boolean> {
  if (saving.value || cancelling.value) return false;
  if (savedSnapshot && savedSnapshot !== formSnapshot()) {
    try { await ElMessageBox.confirm('本次填写尚未提交，是否放弃？', '未提交的内容', { confirmButtonText: '放弃并关闭', cancelButtonText: '继续填写' }); }
    catch { return false; }
  }
  return true;
}
defineExpose({ prepareToLeave });
function close() { void beforeClose(() => emit('update:modelValue', false)); }

watch(() => [props.modelValue, props.employee?.id] as const, ([open]) => { cancelDialogVisible.value = false; if (open) void load(); else generation++; });
onBeforeUnmount(() => { generation++; });

function body(): EmployeeReentryBody & { jobFamily: string | null } {
  return {
    plannedRegularDateMode: plannedRegularDateAuto.value ? 'auto' : 'manual',
    talentCandidateId: currentRequest.value?.talentCandidateId ?? props.talentCandidateId,
    talentApplicationId: currentRequest.value?.talentApplicationId ?? props.talentApplicationId,
    company: form.company,
    companyText: form.companyText,
    contractSubjectId: form.contractSubjectId,
    deptId: form.deptId || null,
    positionId: form.positionId || null,
    position: form.position || null,
    jobFamily: form.jobFamily || null,
    jobFamilyId: form.jobFamilyId,
    rosterManagerId: form.rosterManagerId,
    performanceManagerId: form.performanceManagerId,
    effectiveDate: form.effectiveDate,
    effectiveTo: form.effectiveTo || null,
    employeeStatus: form.employeeStatus,
    employmentType: form.employmentType,
    plannedRegularDate: form.plannedRegularDate || null,
    probationMonths: form.probationMonths,
  };
}

async function submit() {
  if (saving.value || cancelling.value || loading.value || loadError.value) return;
  const session = generation;
  if (currentRequest.value && !performanceOnly.value && currentRequest.value.profileReviewStatus !== 'rejected' && currentRequest.value.performanceReviewStatus !== 'rejected'
    && (!props.talentCandidateId || props.talentCandidateId === currentRequest.value.talentCandidateId) && savedSnapshot === formSnapshot()) {
    ElMessage.info('未检测到变更，无需重新提交');
    return;
  }
  if (!props.employee) return;
  submitAttempted.value = true;
  if (!performanceOnly.value && (!hasCompany.value || !form.deptId || !form.effectiveDate || positionError.value)) {
    await nextTick();
    const field = formElement.value?.querySelector<HTMLElement>('.el-form-item.is-error');
    field?.scrollIntoView({ block: 'center' });
    field?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    return;
  }
  saving.value = true;
  submitError.value = '';
  const submittingPerformanceOnly = performanceOnly.value;
  try {
    const request = currentRequest.value
      ? await employeeArchivesApi.reviseReentry(currentRequest.value.id, submittingPerformanceOnly ? { performanceOnly: true, performanceManagerId: form.performanceManagerId, expectedRequestVersion: currentRequest.value.requestVersion } : body())
      : await employeeArchivesApi.createReentry(props.employee.id, body());
    if (session !== generation) return;
    currentRequest.value = request;
    savedSnapshot = formSnapshot();
    ElMessage.success(submittingPerformanceOnly ? '绩效关系已重新提交，已审核的任职保持不变' : '再入职申请已提交');
    saving.value = false;
    emit('update:modelValue', false);
    emit('submitted', request.id);
  } catch { if (session === generation) submitError.value = '提交未完成，填写内容仍保留，请核对提示后重试。'; }
  finally { if (session === generation) saving.value = false; }
}

async function cancelRequest(reason: string) {
  if (!currentRequest.value || saving.value || cancelling.value) return;
  const requestId = currentRequest.value.id;
  const session = generation;
  try {
    cancelling.value = true;
    await employeeArchivesApi.cancelReentry(requestId, reason);
    if (session !== generation) return;
    cancelDialogVisible.value = false;
    ElMessage.success('本次入职已取消');
    currentRequest.value = null;
    emit('submitted');
    emit('update:modelValue', false);
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') { /* 请求失败时保留申请 */ }
  } finally { if (session === generation) cancelling.value = false; }
}

</script>

<template>
  <el-drawer :model-value="modelValue" :title="isNewHire ? '修改入职绩效关系' : '办理再入职'" size="min(760px, 100vw)" :before-close="beforeClose" :close-on-click-modal="false" destroy-on-close @update:model-value="emit('update:modelValue', $event)">
    <EmployeeIntakeCancelDialog v-if="cancelDialogVisible" :busy="cancelling" @close="cancelDialogVisible = false" @submit="cancelRequest" />
    <div ref="formElement" v-loading="loading" class="reentry-drawer">
      <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" />
      <el-alert v-if="submitError" :title="submitError" type="error" :closable="false" />
      <div class="employee-summary">
        <div><strong>{{ employee?.name }}</strong><span>{{ isNewHire ? '工号' : '历史工号' }} {{ employee?.employeeNo || '无' }}</span></div>
        <el-tag v-if="currentRequest" effect="plain">{{ statusLabel }}</el-tag>
      </div>
      <p v-if="!performanceOnly" class="number-note">再入职将自动生成新工号，原档案和任职历史保留；旧工号不再用于登录。</p>
      <el-alert v-if="currentRequest?.rejectedReason" :title="`退回原因：${currentRequest.rejectedReason}`" type="warning" :closable="false" />
      <p v-if="currentRequest?.onboardingStatus === 'pending_entry' && !performanceOnly" class="number-note">修改并重提后，原待生效安排将撤销，重新审核通过并确认到岗后生效。</p>
      <p v-if="performanceOnly" class="number-note">任职已审核，本次仅修改被退回的绩效关系，工号与任职安排保持不变。</p>

      <section v-if="currentRequest" class="flow-panel">
        <div class="flow-title"><strong>审批流程</strong><span>提交于 {{ formatDateTime(currentRequest.createdAt) }}</span></div>
        <el-steps :active="flowStep" finish-status="success" align-center>
          <el-step title="已提交" />
          <el-step title="HR 审核" />
          <el-step :title="currentRequest.requiresArrivalConfirmation ? '确认到岗' : '等待生效'" />
          <el-step title="已生效" />
        </el-steps>
        <div v-if="currentRequest.employeeNo" class="new-number">本次新工号：<strong>{{ currentRequest.employeeNo }}</strong></div>
      </section>

      <el-form label-position="top" :disabled="!canEdit || loading || saving || cancelling || !!loadError">
        <div class="form-grid">
          <el-form-item label="所属公司" :required="!performanceOnly" :error="submitAttempted && !performanceOnly && !hasCompany ? '请选择所属公司' : ''"><EmployeeCompanySelect v-model="form.contractSubjectId" v-model:snapshot-name="form.companyText" :company="form.company" :disabled="performanceOnly" /></el-form-item>
          <el-form-item label="部门" :required="!performanceOnly" :error="submitAttempted && !performanceOnly && !form.deptId ? '请选择部门' : ''"><el-select v-model="form.deptId" :disabled="performanceOnly" filterable><el-option v-for="dept in flatten(departments)" :key="dept.id" :label="dept.fullPath || dept.name" :value="dept.id" /></el-select></el-form-item>
          <el-form-item label="岗位" :error="submitAttempted ? positionError : ''"><el-select v-model="form.positionId" :disabled="performanceOnly" filterable clearable @change="changePosition"><el-option v-for="position in positionOptions" :key="position.id" :label="position.name" :value="position.id" :disabled="!position.isActive" /></el-select></el-form-item>
          <el-form-item v-if="!form.positionId" label="岗位名称"><el-input v-model="form.position" readonly :disabled="performanceOnly" /></el-form-item>
          <el-form-item label="职系">
            <template v-if="form.positionId"><el-input :model-value="form.jobFamily" readonly placeholder="未设置" /><small class="field-help">随岗位只读，特殊情况请先维护岗位目录；历史已存值保留。</small></template>
            <PersonnelReferenceSelect v-else v-model="form.jobFamily" v-model:reference-id="form.jobFamilyId" :disabled="performanceOnly" kind="job_family" label="职系" />
          </el-form-item>
          <el-form-item label="花名册直属主管"><UserSelect v-model="form.rosterManagerId" :disabled="performanceOnly" clearable eligible-for="direct_manager" :disabled-ids="employee ? [employee.id] : []" /></el-form-item>
          <el-form-item label="绩效直属上级"><UserSelect v-model="form.performanceManagerId" clearable eligible-for="direct_manager" :disabled-ids="employee ? [employee.id] : []" /></el-form-item>
          <el-form-item label="用工类型"><el-select v-model="form.employmentType" :disabled="performanceOnly"><el-option label="全职" value="full_time" /><el-option label="兼职" value="part_time" /><el-option label="实习" value="internship" /><el-option label="返聘" value="rehire" /><el-option label="外部" value="external" /></el-select></el-form-item>
          <el-form-item label="再入职日期" :required="!performanceOnly" :error="submitAttempted && !performanceOnly && !form.effectiveDate ? '请选择再入职日期' : ''"><el-date-picker v-model="form.effectiveDate" :disabled="performanceOnly" type="date" value-format="YYYY-MM-DD" /></el-form-item>
          <el-form-item label="员工状态"><el-select v-model="form.employeeStatus" :disabled="performanceOnly"><el-option label="试用期" value="probation" /><el-option label="在职" value="active" /></el-select></el-form-item>
          <el-form-item v-if="form.employeeStatus === 'probation'" label="预计转正日期">
            <el-date-picker v-model="form.plannedRegularDate" :disabled="performanceOnly" type="date" value-format="YYYY-MM-DD" @change="markPlannedRegularDateManual" />
            <small>{{ plannedRegularDateAuto ? '按本次入职日期和试用期自动计算，可手动指定。' : '已手动指定，修改日期或试用期时保留。' }}</small>
            <el-button v-if="!plannedRegularDateAuto && !performanceOnly" link type="primary" @click="restorePlannedRegularDate">恢复自动计算</el-button>
          </el-form-item>
          <el-form-item v-if="form.employeeStatus === 'probation'" label="试用期（月）"><el-input-number v-model="form.probationMonths" :disabled="performanceOnly" :min="0" :max="60" /></el-form-item>
        </div>
      </el-form>

      <div v-if="currentRequest?.validationWarnings?.length" class="warning-list">
        <span v-for="(warning, index) in currentRequest.validationWarnings" :key="index">{{ warningMessage(warning) }}</span>
      </div>
    </div>
    <template #footer>
      <el-button @click="close">关闭</el-button>
      <el-button v-if="canCancel" :loading="cancelling" :disabled="saving" @click="cancelDialogVisible = true">取消本次入职</el-button>
      <el-button v-if="canEdit" type="primary" :loading="saving" :disabled="loading || cancelling || !!loadError" @click="submit">{{ performanceOnly ? '重新提交绩效关系' : '提交' }}</el-button>
    </template>
  </el-drawer>
</template>

<style scoped>
.reentry-drawer { min-height: 280px; }
.employee-summary { display: flex; justify-content: space-between; align-items: center; padding-bottom: 12px; border-bottom: 1px solid #eaecf0; }
.employee-summary div { display: flex; align-items: baseline; gap: 12px; }
.employee-summary span, .flow-title span { color: #667085; font-size: 13px; }
.number-note { margin: 12px 0 18px; color: #475467; font-size: 13px; }
.flow-panel { margin-bottom: 20px; padding: 14px; background: #f8fafc; border-radius: 8px; }
.flow-title { display: flex; justify-content: space-between; margin-bottom: 14px; }
.new-number { margin-top: 12px; color: #344054; text-align: center; font-size: 13px; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 18px; }
.form-grid :deep(.el-form-item__error) { position: static; flex-basis: 100%; line-height: 1.5; }
.form-grid :deep(.el-select), .form-grid :deep(.el-date-editor) { width: 100%; }
.field-help { color: #667085; font-size: 12px; line-height: 1.5; }
.warning-list { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; color: #b54708; font-size: 12px; }
@media (max-width: 640px) { .form-grid { grid-template-columns: 1fr; } .employee-summary div, .flow-title { align-items: flex-start; flex-direction: column; gap: 4px; } }
</style>
