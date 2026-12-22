<script setup lang="ts">
import { ref, computed, nextTick, onBeforeUnmount, watch } from 'vue';
import { isAxiosError } from 'axios';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ArrowLeft } from '@element-plus/icons-vue';
import { useTaskStore } from '@/stores/task.store';
import GoalMonitorDetail from './components/GoalMonitorDetail.vue';
import PerformanceLifecycleActions from './components/PerformanceLifecycleActions.vue';
import { applyLifecycleProjection, lifecycleLabel, lifecycleReadOnly } from '@/api/performance-lifecycle.api';
import { tasksApi } from '@/api/tasks.api';
import { cyclesApi } from '@/api/cycles.api';
import { useTaskFlow } from '@/composables/useTaskFlow';
import { usePermission } from '@/composables/usePermission';
import { useTaskWriteGuard } from '@/composables/useTaskWriteGuard';
import IndicatorSnapshot, { type ActualValueItem } from './components/IndicatorSnapshot.vue';
import PerformanceReferencePanel from './components/PerformanceReferencePanel.vue';
import PerformanceFormWorkspace from './components/PerformanceFormWorkspace.vue';
import EmployeePeriodReviewWorkspace from './components/EmployeePeriodReviewWorkspace.vue';
import ManagerPeriodReviewWorkspace from './components/ManagerPeriodReviewWorkspace.vue';
import DepartmentReviewWorkspace from './components/DepartmentReviewWorkspace.vue';
import ExemptView from './components/ExemptView.vue';
import ScoreMask from './components/ScoreMask.vue';
import GradeTag from '@/components/common/GradeTag.vue';
import ChartCard from '@/components/common/ChartCard.vue';
import PerformanceResultEvidence from '@/components/common/PerformanceResultEvidence.vue';
import { resultStage } from '@/utils/performance-result-presentation';
import { useAuthStore } from '@/stores/auth.store';
import { formatScore } from '@/utils/score';
import { downloadTaskAttachment } from '@/utils/task-attachment-download';
import type { AssessmentCycle, TaskDetail, SetIndicatorBody, SubmitSelfEvalBody } from '@/types/api.types';
import { TASK_STATUS_META } from '@/types/enums';
import {
  getEmployeeTaskStageState,
  resolveEmployeeTaskStage,
  type TaskStageKey,
  type TaskStageState,
} from './task-stage';
import { employeeCanWithdrawIndicators } from './indicator-workflow-state';
import { canContinueIndicatorEditing, currentIndicatorStatus, matchesIndicatorWrite, uncertainIndicatorWrite } from './indicator-write-reconciliation';

const route = useRoute();
const router = useRouter();
const taskStore = useTaskStore();
const authStore = useAuthStore();
const cycle = ref<AssessmentCycle | null>(null);
const cycleLoading = ref(false);
let cycleRequestGeneration = 0;
let detailSession = 0;
const actionLoading = ref(false);
const reminding = ref(false);
type GoalSettingMode = 'simple' | 'complete';
function readGoalSettingMode(): GoalSettingMode {
  try {
    return window.localStorage.getItem('kayford.goal-setting.mode') === 'complete' ? 'complete' : 'simple';
  } catch {
    return 'simple';
  }
}
const goalSettingMode = ref<GoalSettingMode>(readGoalSettingMode());
const indicatorSnapshotRef = ref<{ clearSelfEvalDraft: () => void; addGoal: () => void } | null>(null);

const isGoalMonitor = computed(() => route.query.goalView === 'monitor');
const goalVersion = computed(() => task.value?.goalWorkflowVersion ?? cycle.value?.goalWorkflowVersion ?? 1);
const goalReviewerId = computed(() => task.value?.status === 'indicator_dept_reviewing' ? task.value.deptHeadId : task.value?.status === 'indicator_approving' ? task.value.approverId : task.value?.status === 'indicator_reviewing' ? task.value.managerId : null);
const canApproveGoal = computed(() => Boolean(task.value && !lifecycleEnded.value && !task.value.isExempt && goalVersion.value >= 2 && goalReviewerId.value === authStore.user?.id && task.value.employeeId !== authStore.user?.id));
const task = computed(() => route.name === 'TaskDetail' && !isGoalMonitor.value && !taskStore.loading
  && taskStore.detail?.id === route.params.id ? taskStore.detail : null);
const lifecycleEnded = computed(() => !!task.value && lifecycleReadOnly(task.value));
const writeGuard = useTaskWriteGuard(() => task.value?.id, () => task.value);
const { blocked: writeBlocked, notice: writeNotice, ended: writeEnded, preventBlockedInteraction } = writeGuard;
const pendingIndicatorWrite = ref<{ before: TaskDetail; body: SetIndicatorBody; actorId: string; canContinue: boolean } | null>(null);
const indicatorWriteNotice = ref('');
const indicatorWriteBlocked = computed(() => writeBlocked.value || !!pendingIndicatorWrite.value);
function preventIndicatorInteraction(event: Event) {
  if (pendingIndicatorWrite.value || (actionLoading.value && canEditIndicators.value)) { event.preventDefault(); event.stopImmediatePropagation(); }
  else preventBlockedInteraction(event);
}
const loading = computed(() => taskStore.loading || cycleLoading.value);
const workflowContext = computed(() => {
  const current = task.value;
  return current?.workflowContext ?? {
    stage: 'goal_setting' as const,
    statusLabel: current ? TASK_STATUS_META[current.status].label : '-',
    currentHandler: null,
    currentDeadline: null,
    canRemind: false,
    reminderNodeType: null,
    reminderAvailableAt: null,
  };
});

const flow = useTaskFlow({ task, cycle });
const permission = usePermission({ task, cycle });
const objectionVisible = ref(false);
const objectionStep = ref<'reason' | 'confirm'>('reason');
const objectionReason = ref('');
const objectionError = ref('');
const objectionTaskId = ref('');
const canDisagreeResult = computed(() => !lifecycleEnded.value && permission.canConfirmResult.value
  && task.value?.status === 'approval' && !permission.isPublished.value && Boolean(task.value?.managerId));

const flowActions = computed(() => flow.actions.value);
const isDepartmentReviewView = computed(() => Boolean(
  permission.isTaskDeptHead.value && !permission.isTaskSelf.value
  && requestedPerformanceStage.value === 'result'
  && (route.query.returnTo === '/department-review' || (task.value?.managerId !== authStore.user?.id
    && ['manager_scoring', 'dept_review', 'hr_calibration', 'approval', 'published', 'confirmed', 'appealing', 'closed'].includes(task.value?.status ?? ''))),
));

const performanceStageLabels: Record<TaskStageKey, string> = {
  'goal-setting': '目标制定',
  'goal-confirmation': '目标确认',
  'self-eval': '自评',
  result: '结果确认',
};

const performanceStageCardTitles: Record<TaskStageKey, string> = {
  'goal-setting': '考核指标',
  'goal-confirmation': '目标确认',
  'self-eval': '员工自评',
  result: '结果信息',
};

function asTaskStage(value: unknown): TaskStageKey | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(performanceStageLabels, raw)
    ? raw as TaskStageKey
    : null;
}

function safeTaskListReturnTo(value: unknown): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || (!raw.startsWith('/tasks') && !raw.startsWith('/action-items') && raw !== '/department-review')) return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    return ['/tasks', '/action-items', '/department-review'].includes(parsed.pathname) ? `${parsed.pathname}${parsed.search}` : null;
  } catch {
    return null;
  }
}

const currentPerformanceStage = computed<TaskStageKey | null>(() => {
  const current = task.value;
  return current ? resolveEmployeeTaskStage(current) : null;
});

const requestedPerformanceStage = computed<TaskStageKey>(() =>
  asTaskStage(route.query.stage) ?? currentPerformanceStage.value ?? 'goal-setting',
);

const invalidRequestedPeriod = computed(() => {
  if (!task.value || requestedPerformanceStage.value !== 'self-eval') return false;
  const value = route.query.periodId;
  return value != null && (typeof value !== 'string' || !value
    || !(task.value.periods ?? []).some(period => period.id === value));
});

const activePerformancePeriod = computed(() => {
  const current = task.value;
  if (invalidRequestedPeriod.value) return null;
  if (current?.workflowVersion !== 2 || requestedPerformanceStage.value !== 'self-eval') return null;
  const periods = current.periods ?? [];
  const requestedPeriodId = typeof route.query.periodId === 'string' ? route.query.periodId : '';
  const requestedPeriod = periods.find((period) => period.id === requestedPeriodId);
  if (requestedPeriod) return requestedPeriod;
  const employeeAction = periods.find((period) => period.status === 'self_eval' && !period.employeeSubmittedAt);
  if (employeeAction) return employeeAction;
  return [...periods]
      .filter((period) => period.status === 'manager_scoring' || period.status === 'completed')
      .sort((left, right) => right.sequence - left.sequence)[0]
    ?? null;
});
const isPeriodReviewPage = computed(() => Boolean(activePerformancePeriod.value));
const isManagerPeriodReview = computed(() => Boolean(
  activePerformancePeriod.value
  && activePerformancePeriod.value.status === 'manager_scoring'
  && task.value?.managerId === authStore.user?.id,
));
const showGoalSettingReference = computed(() => (
  ['goal-setting', 'goal-confirmation'].includes(requestedPerformanceStage.value)
  && !isPeriodReviewPage.value
));
const periodReviewTitle = computed(() => {
  if (activePerformancePeriod.value?.periodType === 'cycle') {
    return isManagerPeriodReview.value ? '整周期直属上级评分' : '整周期自评';
  }
  return isManagerPeriodReview.value ? '直属上级月度评分' : '月度自评';
});
const performanceStageTitle = computed(() => isDepartmentReviewView.value ? '部门复核' : isPeriodReviewPage.value
  ? periodReviewTitle.value
  : performanceStageLabels[requestedPerformanceStage.value]);
const performanceStageCardTitle = computed(() => isPeriodReviewPage.value
  ? periodReviewTitle.value
  : performanceStageCardTitles[requestedPerformanceStage.value]);
const performanceStageState = computed<TaskStageState>(() => {
  if (isDepartmentReviewView.value) {
    return task.value?.status === 'dept_review' ? 'pending'
      : task.value?.status === 'manager_scoring' ? 'progress' : 'completed';
  }
  const current = task.value;
  return current
    ? getEmployeeTaskStageState(current, requestedPerformanceStage.value)
    : 'not-started';
});
const performanceStageStateLabel = computed(() => {
  if (task.value && lifecycleEnded.value) return lifecycleLabel(task.value);
  if (task.value?.isExempt) return '已豁免';
  return {
    pending: '待处理',
    progress: '处理中',
    completed: '已完成',
    'not-started': '未开始',
    exempted: '已豁免',
  }[performanceStageState.value];
});
const isCurrentPerformanceStage = computed(() =>
  requestedPerformanceStage.value === currentPerformanceStage.value,
);
const showPerformanceStageContent = computed(() => performanceStageState.value !== 'not-started');

const performanceCycleName = computed(() => task.value?.cycleName || cycle.value?.name || '本期绩效');

/** 整周期结果评定入口：直属上级在全部月度评分锁定后进入独立评定步骤。 */
const allPeriodsCompleted = computed(() => {
  const periods = task.value?.periods ?? [];
  return periods.length > 0
    && periods.every((p) => p.status === 'completed' && p.managerSubmittedAt);
});
const showFinalGradeEntry = computed(() => (
  Boolean(task.value) && !lifecycleEnded.value
  && task.value!.status === 'manager_scoring'
  && (permission.isTaskManager.value || permission.isAdminLike.value)
));
function goFinalGrade() {
  if (!task.value || lifecycleEnded.value) return;
  router.push({ path: `/tasks/${task.value.id}/final-grade` });
}const employeeInitial = computed(() => (task.value?.employeeName || '绩').slice(0, 1));
const employeeMeta = computed(() => {
  const current = task.value;
  if (!current) return [];
  return [
    current.employeeNo ? `工号 ${current.employeeNo}` : '',
    current.deptName || '',
    current.managerName ? `绩效直属上级 ${current.managerName}` : '',
  ].filter(Boolean);
});

const canEditIndicators = computed(() => {
  const t = task.value;
  if (
    !t
    || lifecycleEnded.value
    || t.isExempt
    || requestedPerformanceStage.value !== 'goal-setting'
    || !isCurrentPerformanceStage.value
  ) return false;
  if (goalVersion.value >= 2) {
    return t.status === 'indicator_drafting' ? permission.isTaskSelf.value : t.status === 'indicator_reviewing' && permission.isTaskManager.value && !permission.isTaskSelf.value;
  }
  if (t.status === 'indicator_drafting') {
    return permission.isTaskSelf.value || permission.isAdminLike.value;
  }
  if (t.status === 'indicator_reviewing') {
    return permission.isTaskManager.value || permission.isAdminLike.value;
  }
  if (t.status === 'indicator_setting') {
    return permission.isTaskSelf.value || permission.isTaskManager.value || permission.isAdminLike.value;
  }
  return false;
});

const indicatorSaveLabel = computed(() => {
  if (permission.isTaskSelf.value) return '提交上级审核';
  return '审核通过';
});

const indicatorSubmitLabel = computed(() => indicatorSaveLabel.value);
const splitIndicatorSaveActions = computed(() => canEditIndicators.value);
const canRejectIndicators = computed(() => {
  const t = task.value;
  if (!t || lifecycleEnded.value || t.isExempt || !isCurrentPerformanceStage.value) return false;
  if (goalVersion.value >= 2) return canApproveGoal.value || (t.status === 'indicator_confirming' && permission.isTaskSelf.value);
  if (t.status === 'indicator_reviewing') return permission.isTaskManager.value || permission.isAdminLike.value;
  if (t.status === 'indicator_confirming') return permission.isTaskSelf.value;
  return false;
});
const canWithdrawIndicators = computed(() => (
  Boolean(task.value)
  && !lifecycleEnded.value
  && permission.isTaskSelf.value
  && isCurrentPerformanceStage.value
  && employeeCanWithdrawIndicators(task.value?.status, task.value?.flowRecords ?? [])
));
const rejectIndicatorLabel = computed(() =>
  task.value?.status === 'indicator_confirming' || ['indicator_dept_reviewing','indicator_approving'].includes(task.value?.status ?? '') ? '退回绩效上级修改' : '退回员工修改',
);

const showResultView = computed(() => {
  return !isDepartmentReviewView.value && requestedPerformanceStage.value === 'result' && showPerformanceStageContent.value;
});

const reminderOnCooldown = computed(() => {
  const value = workflowContext.value.reminderAvailableAt;
  return Boolean(value && new Date(value).getTime() > Date.now());
});

async function loadCycle(taskDetail?: TaskDetail | null) {
  const t = taskDetail ?? task.value;
  if (!t?.cycleId || task.value !== t) return;
  const generation = ++cycleRequestGeneration;
  const isCurrent = () => generation === cycleRequestGeneration && task.value === t;
  cycle.value = null;
  cycleLoading.value = true;
  try {
    const result = await cyclesApi.findOne(t.cycleId);
    if (isCurrent()) cycle.value = result.id === t.cycleId ? result : null;
  } catch {
    if (isCurrent()) cycle.value = null;
  } finally {
    if (generation === cycleRequestGeneration) cycleLoading.value = false;
  }
}

async function loadDetail() {
  detailSession += 1;
  actionLoading.value = false;
  cycleRequestGeneration += 1;
  cycle.value = null;
  cycleLoading.value = false;
  if (route.name !== 'TaskDetail' || isGoalMonitor.value) {
    taskStore.clear();
    return;
  }
  const id = route.params.id as string;
  const detail = await taskStore.fetchDetail(id);
  if (detail && task.value === detail) {
    await loadCycle(detail);
  }
}

onBeforeUnmount(() => {
  detailSession += 1;
  cycleRequestGeneration += 1;
  taskStore.clear();
});

watch(
  () => [route.name, route.params.id, route.query.goalView],
  () => {
    pendingIndicatorWrite.value = null;
    indicatorWriteNotice.value = '';
    objectionVisible.value = false;
    objectionError.value = '';
    objectionReason.value = '';
    void loadDetail();
  },
  { immediate: true },
);

function goBack() {
  router.push(safeTaskListReturnTo(route.query.returnTo) ?? (isManagerPeriodReview.value && task.value
    ? { path: '/tasks', query: { scope: 'team', stage: 'manager-eval', cycleId: task.value.cycleId } }
    : { name: 'MyTasks' }));
}

async function handleConfirmIndicators() {
  const currentTask = task.value;
  if (!currentTask || lifecycleEnded.value || indicatorWriteBlocked.value || actionLoading.value) return;
  const context = writeGuard.capture();
  const isFiveStep = goalVersion.value >= 2;
  if (isFiveStep && !currentTask.updatedAt) {
    ElMessage.warning('请刷新目标计划后重新确认');
    await loadDetail();
    return;
  }
  actionLoading.value = true;
  try {
    if (canApproveGoal.value && currentTask.updatedAt) {
      await tasksApi.approveIndicators(currentTask.id, { expectedUpdatedAt: currentTask.updatedAt });
    } else {
      await tasksApi.confirmIndicators(currentTask.id, isFiveStep
        ? { expectedUpdatedAt: currentTask.updatedAt! } : undefined);
    }
    if (!context.isCurrent()) return;
    ElMessage.success(isFiveStep ? '已办理，请查看当前目标审批进度' : '目标确认成功');
    await loadDetail();
  } catch (error) {
    await writeGuard.handleFailure(error, context);
  } finally {
    if (context.isCurrent()) actionLoading.value = false;
  }
}

async function handleRejectIndicators(reason: string) {
  const id = task.value?.id;
  if (!id || lifecycleEnded.value || indicatorWriteBlocked.value || actionLoading.value) return;
  const context = writeGuard.capture();
  actionLoading.value = true;
  try {
    await tasksApi.rejectIndicators(id, { comment: reason, expectedUpdatedAt: task.value?.updatedAt });
    if (!context.isCurrent()) return;
    ElMessage.success('指标已退回');
    await loadDetail();
  } catch (error) {
    await writeGuard.handleFailure(error, context);
  } finally {
    if (context.isCurrent()) actionLoading.value = false;
  }
}

async function handleSaveIndicators(body: Omit<SetIndicatorBody, 'expectedUpdatedAt'>, addNext = false) {
  const currentTask = task.value;
  const id = currentTask?.id;
  if (!id || lifecycleEnded.value || indicatorWriteBlocked.value || actionLoading.value || !currentTask.updatedAt) return;
  const context = writeGuard.capture();
  if (!body.instances.length) {
    ElMessage.warning('请至少保留一条指标');
    return;
  }
  actionLoading.value = true;
  indicatorWriteNotice.value = '';
  const request = { ...body, expectedUpdatedAt: currentTask.updatedAt };
  const actorId = authStore.user?.id ?? '';
  try {
    const beforeStatus = task.value?.status;
    const wasSelf = permission.isTaskSelf.value;
    const savedTask = await tasksApi.setIndicators(id, request, { skipErrorMessage: true });
    if (!context.isCurrent()) return;
    if (body.action === 'save') {
      ElMessage.success('目标已保存');
      await loadDetail();
      if (addNext) {
        await nextTick();
        indicatorSnapshotRef.value?.addGoal();
      }
      return;
    }
    ElMessage.success(
      wasSelf
        ? '指标已提交主管审核'
        : goalVersion.value >= 2 ? `目标已审核通过，${TASK_STATUS_META[savedTask.status].label}`
        : savedTask.status === 'indicator_confirming' || beforeStatus === 'indicator_reviewing'
          ? '指标已审核通过，等待员工确认'
          : '指标已提交',
    );
    await loadDetail();
  } catch (error) {
    if (context.isCurrent() && uncertainIndicatorWrite(error)) {
      pendingIndicatorWrite.value = { before: currentTask, body: request, actorId, canContinue: false };
      indicatorWriteNotice.value = '保存或提交结果待核对，当前输入已保留，请勿重复操作。';
      await reconcileIndicatorWrite();
      return;
    }
    if (!(await writeGuard.handleFailure(error, context)) && context.isCurrent()) {
      ElMessage.error('目标尚未保存，当前页面输入仍保留，请核对后重试');
    }
  } finally {
    if (context.isCurrent()) actionLoading.value = false;
  }
}

async function reconcileIndicatorWrite(manual = false) {
  const pending = pendingIndicatorWrite.value;
  if (!pending || pending.before.id !== task.value?.id || pending.actorId !== authStore.user?.id || writeBlocked.value) return;
  const context = writeGuard.capture();
  pending.canContinue = false;
  actionLoading.value = true;
  try {
    const latest = await tasksApi.findOne(pending.before.id);
    if (!context.isCurrent() || pendingIndicatorWrite.value !== pending) return;
    if (canContinueIndicatorEditing(pending.before, pending.body, pending.actorId, latest)) {
      pending.canContinue = manual && canEditIndicators.value;
      indicatorWriteNotice.value = pending.canContinue ? '服务器仍为原版本及原状态，当前输入已保留。可继续编辑，保存或提交时仍校验原版本。' : '服务器仍为原版本及原状态，当前输入已保留。请手动重新核对后再继续编辑。';
      return;
    }
    if (!matchesIndicatorWrite(pending.before, pending.body, pending.actorId, latest)) {
      indicatorWriteNotice.value = `暂不能确认本次结果，${latest.id === pending.before.id ? `服务器状态：${currentIndicatorStatus(latest)}。` : ''}当前输入已保留，请勿重复操作。`;
      return;
    }
    indicatorWriteNotice.value = `已核对原任务：服务器目标内容与本次填写一致。${currentIndicatorStatus(latest)}。`;
    pendingIndicatorWrite.value = null;
    actionLoading.value = false;
    taskStore.setDetail(latest);
  } catch (error) {
    if (!context.isCurrent()) return;
    const status = (error as { response?: { status?: number } })?.response?.status;
    if ([401, 403, 404].includes(status ?? 0)) await writeGuard.handleFailure(error, context);
    indicatorWriteNotice.value = '暂时无法核对原任务，当前输入已保留，请勿重复操作。';
  } finally {
    if (context.isCurrent()) actionLoading.value = false;
  }
}

function continueIndicatorEditing() {
  const pending = pendingIndicatorWrite.value;
  if (!pending?.canContinue || actionLoading.value || writeBlocked.value || !canEditIndicators.value
    || pending.actorId !== authStore.user?.id || task.value?.id !== pending.before.id || task.value?.updatedAt !== pending.body.expectedUpdatedAt) return;
  pendingIndicatorWrite.value = null;
  indicatorWriteNotice.value = '已恢复编辑，尚未重新保存或提交。';
}

async function handleWithdrawIndicators() {
  const currentTask = task.value;
  if (!currentTask?.id || lifecycleEnded.value || indicatorWriteBlocked.value || actionLoading.value || !currentTask.updatedAt) return;
  const context = writeGuard.capture();
  try {
    await ElMessageBox.confirm(
      '撤回后可继续修改目标，修改完成需重新提交主管审核。',
      '确认撤回目标？',
      { confirmButtonText: '撤回并编辑', cancelButtonText: '取消', type: 'warning' },
    );
  } catch {
    return;
  }
  if (!context.isCurrent() || task.value !== currentTask || lifecycleEnded.value || indicatorWriteBlocked.value) return;
  actionLoading.value = true;
  try {
    await tasksApi.withdrawIndicators(currentTask.id, { expectedUpdatedAt: currentTask.updatedAt });
    if (!context.isCurrent()) return;
    ElMessage.success('目标已撤回，可继续编辑');
    await loadDetail();
  } catch (error) {
    await writeGuard.handleFailure(error, context);
  } finally {
    if (context.isCurrent()) actionLoading.value = false;
  }
}
async function handleSubmitSelfEval(body: SubmitSelfEvalBody, actualValues: ActualValueItem[]) {
  const currentTask = task.value;
  if (!currentTask || lifecycleEnded.value || writeBlocked.value || actionLoading.value) return;
  const context = writeGuard.capture();
  const id = currentTask.id;
  let expectedUpdatedAt = currentTask.updatedAt;
  const session = detailSession;
  const form = indicatorSnapshotRef.value;
  const isCurrent = () => context.isCurrent() && session === detailSession && task.value === currentTask
    && indicatorSnapshotRef.value === form;
  actionLoading.value = true;
  let actualValuesSaved = false;
  try {
    if (actualValues.length > 0) {
      const saved = await tasksApi.updateActualValues(id, { indicators: actualValues, expectedUpdatedAt }, { skipErrorMessage: true });
      if (!isCurrent()) return;
      if (saved.updatedAt) currentTask.updatedAt = saved.updatedAt;
      expectedUpdatedAt = saved.updatedAt ?? expectedUpdatedAt;
      actualValuesSaved = true;
    }
    await tasksApi.submitSelfEval(id, { ...body, expectedUpdatedAt }, { skipErrorMessage: true });
    if (!isCurrent()) return;
    form?.clearSelfEvalDraft();
    ElMessage.success('自评提交成功');
    await loadDetail();
  } catch (error) {
    if (!isCurrent()) return;
    if (await writeGuard.handleFailure(error, context)) return;
    if (!isCurrent()) return;
    ElMessage.error(
      actualValuesSaved
        ? '自评尚未提交，实际完成信息已保存，请稍后重试'
        : '自评尚未提交，当前设备草稿仍保留，请稍后重试',
    );
  } finally {
    if (isCurrent()) actionLoading.value = false;
  }
}

async function handleConfirmResult() {
  const id = task.value?.id;
  if (!id || lifecycleEnded.value || actionLoading.value || objectionVisible.value || !permission.canConfirmResult.value) return;
  actionLoading.value = true;
  try {
    await tasksApi.confirmResult(id);
    ElMessage.success('结果确认成功');
    await loadDetail();
  } finally {
    actionLoading.value = false;
  }
}

function openResultObjection() {
  if (!canDisagreeResult.value || actionLoading.value || !task.value) return;
  objectionTaskId.value = task.value.id;
  objectionStep.value = 'reason';
  objectionReason.value = '';
  objectionError.value = '';
  objectionVisible.value = true;
}

function reviewResultObjection() {
  if (actionLoading.value || !canDisagreeResult.value || task.value?.id !== objectionTaskId.value) return;
  const reason = objectionReason.value.trim();
  if (!reason) { objectionError.value = '请填写异议原因'; return; }
  objectionError.value = '';
  objectionStep.value = 'confirm';
}

async function handleDisagreeResult() {
  if (objectionStep.value !== 'confirm' || actionLoading.value || !canDisagreeResult.value
    || task.value?.id !== objectionTaskId.value || !objectionVisible.value) return;
  const id = objectionTaskId.value;
  const reason = objectionReason.value.trim();
  if (!reason) { objectionStep.value = 'reason'; objectionError.value = '请填写异议原因'; return; }
  actionLoading.value = true;
  try {
    await tasksApi.disagreeResult(id, reason);
    if (route.params.id === id) {
      objectionVisible.value = false;
      ElMessage.success('异议已提交，已退回绩效直属上级重新评定');
      await loadDetail();
    }
  } catch (error) {
    if (route.params.id === id) {
      const message = isAxiosError(error) ? error.response?.data?.message : error instanceof Error ? error.message : null;
      objectionStep.value = 'reason';
      objectionError.value = typeof message === 'string' && message.trim() ? message : '提交失败，请稍后重试';
    }
  } finally {
    actionLoading.value = false;
  }
}

function closeResultObjection(done: () => void) {
  if (!actionLoading.value) done();
}

async function handleRemind() {
  const id = task.value?.id;
  if (!id || lifecycleEnded.value) return;
  reminding.value = true;
  try {
    await tasksApi.remindCurrentHandler(id);
    ElMessage.success('已催办当前处理人');
    await loadDetail();
  } finally {
    reminding.value = false;
  }
}
</script>

<template>
  <GoalMonitorDetail v-if="isGoalMonitor"/>
  <div v-else
    v-loading="loading"
    class="performance-detail"
    :class="{ 'has-goal-setting-actions': canEditIndicators }"
    data-testid="personal-performance-detail"
  >
    <template v-if="task">
      <header class="performance-detail__topbar">
        <el-button
          data-testid="task-detail-return"
          :icon="ArrowLeft"
          link
          aria-label="返回绩效待办"
          @click="goBack"
        />
        <div class="performance-detail__heading">
          <span data-testid="performance-stage-title">{{ performanceStageTitle }}</span>
          <small data-testid="performance-cycle-badge">{{ performanceCycleName }}</small>
        </div>
        <div class="performance-detail__topbar-actions">
          <el-button
            v-if="showGoalSettingReference && canEditIndicators"
            plain
            data-testid="goal-setting-mode-switch"
            :aria-label="goalSettingMode === 'simple' ? '切换到完整模式' : '切换到简洁模式'"
            @click="goalSettingMode = goalSettingMode === 'simple' ? 'complete' : 'simple'"
          >
            {{ goalSettingMode === 'simple' ? '完整模式' : '简洁模式' }}
          </el-button>
          <el-button
            v-if="!lifecycleEnded && workflowContext.canRemind && isCurrentPerformanceStage"
            plain
            :loading="reminding"
            :disabled="reminderOnCooldown"
            @click="handleRemind"
          >
            {{ reminderOnCooldown ? '24小时内已催办' : '催办' }}
          </el-button>
        </div>
      </header>

      <section class="employee-summary" data-testid="performance-employee-summary">
        <div class="employee-summary__avatar">{{ employeeInitial }}</div>
        <div class="employee-summary__body">
          <div class="employee-summary__name-line">
            <strong>{{ task.employeeName || '绩效员工' }}</strong>
            <span>个人绩效</span>
            <span
              class="performance-stage-state"
              :class="`is-${performanceStageState}`"
              data-testid="performance-stage-state"
            >
              {{ performanceStageStateLabel }}
            </span>
          </div>
          <div v-if="employeeMeta.length" class="employee-summary__meta">
            <span v-for="item in employeeMeta" :key="item">{{ item }}</span>
          </div>
        </div>
      </section>

      <PerformanceLifecycleActions v-if="lifecycleEnded" kind="task" :record="task"
        @state="value => { if (task) applyLifecycleProjection(task, value); }" @changed="loadDetail" />

      <el-alert
        v-if="showFinalGradeEntry && allPeriodsCompleted"
        class="final-grade-entry"
        type="warning"
        :closable="false"
        show-icon
      >
        <template #title>
          全部月度评分已完成，请进行整周期结果评定（独立录入最终等级）。
        </template>
        <el-button size="small" type="primary" plain @click="goFinalGrade">进入整周期结果评定</el-button>
      </el-alert>
      <el-alert
        v-else-if="showFinalGradeEntry"
        class="final-grade-entry"
        type="info"
        :closable="false"
        show-icon
        title="完成全部月度评分后，需进行整周期结果评定。"
      />

      <el-alert v-if="showGoalSettingReference" data-testid="goal-stage-status" :title="TASK_STATUS_META[task.status].label" type="info" :closable="false">
        <template v-if="goalVersion >= 2">员工提交 → 绩效上级审核 → 部门负责人审核 → 员工确认 → 分管领导审核 → 目标生效</template>
      </el-alert>
      <p v-if="!lifecycleEnded && showGoalSettingReference && workflowContext.currentHandler" data-testid="goal-current-handler">当前办理人：{{ workflowContext.currentHandler.name }}</p>
      <PerformanceFormWorkspace
        :show-reference="showGoalSettingReference"
        reference-title="参考信息"
        reference-test-id="goal-setting-reference"
        :workspace-test-id="showGoalSettingReference ? 'goal-setting-workspace' : undefined"
      >
        <template #main>
          <section class="performance-detail__main">
          <el-alert
            v-if="invalidRequestedPeriod"
            data-testid="performance-period-unavailable"
            title="该期间不存在或不属于当前绩效任务，请返回绩效任务选择正确期间。"
            type="warning"
            :closable="false"
            show-icon
          />
          <DepartmentReviewWorkspace
            v-else-if="isDepartmentReviewView"
            :task="task"
            :can-review="!lifecycleEnded && flowActions.canDeptReview"
            @reviewed="loadDetail"
          />
          <ChartCard
            v-else-if="!showPerformanceStageContent"
            class="stage-unavailable-card"
            data-testid="performance-stage-unavailable"
          >
            <template #title>{{ performanceStageCardTitle }}</template>
            <el-empty description="当前环节尚未开始" :image-size="72" />
          </ChartCard>

          <ExemptView v-else-if="task.isExempt" :task="task" />

          <ManagerPeriodReviewWorkspace
            v-else-if="isPeriodReviewPage && activePerformancePeriod && isManagerPeriodReview"
            :period-id="activePerformancePeriod.id"
            :task-id="task.id"
            :read-only="lifecycleEnded"
            @submitted="loadDetail"
            @returned="loadDetail"
          />

          <EmployeePeriodReviewWorkspace
            v-else-if="isPeriodReviewPage && activePerformancePeriod"
            :period-id="activePerformancePeriod.id"
            :task-id="task.id"
            :read-only="lifecycleEnded"
            @submitted="loadDetail"
          />

          <div v-else-if="requestedPerformanceStage !== 'result'" class="task-preserved-workspace">
          <el-alert v-if="writeNotice" data-testid="task-write-notice" :title="writeNotice" type="warning" :closable="false" show-icon />
          <el-alert v-if="indicatorWriteNotice" data-testid="indicator-write-notice" :title="indicatorWriteNotice" :type="pendingIndicatorWrite ? 'warning' : 'info'" :closable="false">
            <el-button v-if="pendingIndicatorWrite && !writeBlocked" link type="primary" :disabled="actionLoading" @click="reconcileIndicatorWrite(true)">重新核对结果</el-button>
            <el-button v-if="pendingIndicatorWrite?.canContinue && !writeBlocked" link type="primary" :disabled="actionLoading" @click="continueIndicatorEditing">继续编辑</el-button>
          </el-alert>
          <a v-if="writeEnded" :href="route.fullPath" target="_blank" rel="noopener noreferrer" data-testid="task-saved-records">另页查看已保存记录</a>
          <fieldset
            class="task-input-preserver"
            data-testid="task-preserved-form"
            :disabled="indicatorWriteBlocked || (actionLoading && canEditIndicators)"
            @click.capture="preventIndicatorInteraction"
            @keydown.capture="preventIndicatorInteraction"
          >
          <IndicatorSnapshot
            ref="indicatorSnapshotRef"
            :task-id="task.id"
            :cycle-id="task.cycleId"
            :title="performanceStageCardTitle"
            :instances="task.indicatorInstances"
            :can-edit="canEditIndicators"
            :can-confirm="!lifecycleEnded && (canApproveGoal && !canEditIndicators || requestedPerformanceStage === 'goal-confirmation' && isCurrentPerformanceStage && flowActions.canConfirmIndicator && !canEditIndicators)"
            :can-reject="canRejectIndicators"
            :confirm-message="goalVersion >= 2 ? (canApproveGoal ? '审核通过后，目标将进入下一审批节点；分管领导终审通过后目标生效。' : '员工确认后仍需分管领导审核，终审通过后目标才会生效。') : undefined"
            :confirm-label="canApproveGoal ? '目标审核通过' : '确认指标'"
            :reject-label="rejectIndicatorLabel"
            :dept-id="task.deptId"
            :employee-id="task.employeeId"
            :can-use-template="canEditIndicators"
            :flow-records="task.flowRecords"
            :show-operation-history="!showGoalSettingReference"
            :loading="actionLoading"
            :save-label="indicatorSaveLabel"
            :submit-label="indicatorSubmitLabel"
            :split-save-actions="splitIndicatorSaveActions"
            :self-eval-mode="requestedPerformanceStage === 'self-eval'"
            :self-eval-readonly="lifecycleEnded || !isCurrentPerformanceStage || !permission.canEditSelfEval.value"
            :self-eval-summary="task.selfEvalSummary"
            :self-eval-user-id="authStore.user?.id"
            :task-status="task.status"
            :can-withdraw="canWithdrawIndicators"
            v-model:goal-setting-mode="goalSettingMode"
            @save="handleSaveIndicators"
            @save-and-add="handleSaveIndicators($event, true)"
            @confirm="handleConfirmIndicators"
            @reject="handleRejectIndicators"
            @submit-self-eval="handleSubmitSelfEval"
            @save-self-eval-draft="goBack"
            @withdraw="handleWithdrawIndicators"
          />
          </fieldset>
          </div>

          <ChartCard v-if="showResultView" class="result-view">
            <template #title>结果信息</template>
            <template #extra v-if="!lifecycleEnded && permission.canConfirmResult.value && isCurrentPerformanceStage">
              <el-button v-if="canDisagreeResult" :disabled="actionLoading" @click="openResultObjection">不同意</el-button>
              <el-button type="primary" :loading="actionLoading" @click="handleConfirmResult">
                确认结果
              </el-button>
            </template>

            <el-tag class="result-confirmation-stage" :type="resultStage(task.status, task.approvedAt, task.publishedAt ?? null).type">
              {{ resultStage(task.status, task.approvedAt, task.publishedAt ?? null).label }}
            </el-tag>

            <el-descriptions :column="2" border size="small">
              <el-descriptions-item v-if="permission.canViewTotalScore.value" label="计算总分">
                {{ formatScore(task.gradeResult?.calculatedScore) }}
              </el-descriptions-item>
              <el-descriptions-item label="绩效等级">
                <template v-if="permission.canViewCalibration.value">
                  <GradeTag :grade="task.gradeResult?.calibratedGrade ?? task.gradeResult?.rawGrade" size="small" />
                </template>
                <ScoreMask v-else :message="permission.maskMessage.value" />
              </el-descriptions-item>
              <el-descriptions-item label="主管评语">
                <template v-if="permission.canViewManagerComment.value">
                  <div v-if="task.managerEvalSummary" class="manager-summary">
                    <div v-if="task.managerEvalSummary.strengths" class="manager-summary__block">
                      <div class="manager-summary__label">优势反馈</div>
                      <div class="manager-summary__content">{{ task.managerEvalSummary.strengths }}</div>
                    </div>
                    <div v-if="task.managerEvalSummary.improvements" class="manager-summary__block">
                      <div class="manager-summary__label">待改进项</div>
                      <div class="manager-summary__content">{{ task.managerEvalSummary.improvements }}</div>
                    </div>
                    <div v-if="task.managerEvalSummary.developmentPlan" class="manager-summary__block">
                      <div class="manager-summary__label">发展计划</div>
                      <div class="manager-summary__content">{{ task.managerEvalSummary.developmentPlan }}</div>
                    </div>
                    <div v-if="task.managerEvalSummary.attachments?.length" class="manager-summary__block">
                      <div class="manager-summary__label">附件</div>
                      <ul class="manager-summary__attachments">
                        <li v-for="att in task.managerEvalSummary.attachments" :key="att.url">
                          <a href="#" @click.prevent="downloadTaskAttachment(att)">{{ att.name }}</a>
                        </li>
                      </ul>
                    </div>
                  </div>
                  <span v-else>-</span>
                </template>
                <ScoreMask v-else :message="permission.maskMessage.value" />
              </el-descriptions-item>
            </el-descriptions>

            <PerformanceResultEvidence v-if="permission.isResultAvailable.value" :evidence="task.resultEvidence" :records="task.flowRecords" />
            <div v-if="!permission.isResultAvailable.value" class="result-view__mask">
              <ScoreMask :message="permission.maskMessage.value" />
            </div>
          </ChartCard>

          </section>
        </template>

        <template #reference>
          <PerformanceReferencePanel
            :cycle-id="task.cycleId"
            :employee-id="task.employeeId"
            :indicators="task.indicatorInstances"
            :flow-records="task.flowRecords"
          />
        </template>
      </PerformanceFormWorkspace>
    </template>

    <div v-else-if="taskStore.error" class="error-state">
      <el-empty :description="taskStore.error" />
    </div>
    <el-dialog v-model="objectionVisible" :title="objectionStep === 'reason' ? '绩效结果异议' : '确认提交异议'" width="min(520px, calc(100vw - 32px))"
      :close-on-click-modal="false" :close-on-press-escape="!actionLoading" :show-close="!actionLoading" :before-close="closeResultObjection">
      <template v-if="objectionStep === 'confirm'">
        <p class="result-objection-hint">你将对「{{ task?.cycleName }}」的绩效结果提出异议。</p>
        <p class="result-objection-hint">提交后，结果将退回绩效直属上级重新评定，再经过部门复核、绩效校准和结果审批，最后由你重新确认。</p>
        <div class="result-objection-preview"><span>异议原因</span><p>{{ objectionReason.trim() }}</p></div>
      </template>
      <el-form v-else label-position="top" @submit.prevent="reviewResultObjection">
        <el-form-item label="异议原因" required :error="objectionError">
          <el-input v-model="objectionReason" type="textarea" :rows="5" maxlength="2000" show-word-limit :disabled="actionLoading"
            placeholder="请说明不同意的原因，供直属上级重新评定时参考" @input="objectionError = ''" />
        </el-form-item>
      </el-form>
      <template #footer>
        <template v-if="objectionStep === 'confirm'">
          <el-button :disabled="actionLoading" @click="objectionStep = 'reason'">返回修改</el-button>
          <el-button type="primary" :loading="actionLoading" @click="handleDisagreeResult">提交异议并重新评定</el-button>
        </template>
        <template v-else>
          <el-button @click="objectionVisible = false">取消</el-button>
          <el-button type="primary" @click="reviewResultObjection">提交异议</el-button>
        </template>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.task-input-preserver { min-width: 0; margin: 0; padding: 0; border: 0; }
.task-preserved-workspace > .el-alert { margin-bottom: 12px; overflow-wrap: anywhere; }
.result-view { min-width: 0; }
.result-confirmation-stage { margin-bottom: 12px; }
.result-objection-hint { margin: 0 0 16px; color: var(--el-text-color-secondary); line-height: 1.6; }
.result-objection-preview { padding: 12px; background: var(--el-fill-color-light); border-radius: 6px; }
.result-objection-preview > span { color: var(--el-text-color-secondary); font-size: 13px; }
.result-objection-preview > p { margin: 8px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 160px; overflow-y: auto; line-height: 1.6; }
.final-grade-entry {
  margin: 0;
}

.performance-detail {
  min-height: 100%;
  display: grid;
  align-content: start;
  gap: 14px;
  padding: 18px;
  background: #f4f6fb;
}

.performance-detail__topbar {
  min-height: 42px;
  display: flex;
  align-items: center;
  gap: 10px;
}

.performance-detail__heading {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
}

.performance-detail__heading > span {
  color: #1f2937;
  font-size: 19px;
  font-weight: 700;
}

.performance-detail__heading small {
  padding: 4px 9px;
  border-radius: 4px;
  background: #eaf2ff;
  color: #3675d3;
  font-size: 12px;
}

.performance-detail__topbar-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.performance-stage-state {
  display: inline-flex;
  min-height: 26px;
  align-items: center;
  padding: 0 10px;
  border-radius: 5px;
  background: #eef2f7;
  color: #738096;
  font-size: 12px;
  font-weight: 600;
}

.performance-stage-state.is-pending,
.performance-stage-state.is-progress {
  background: #fff3df;
  color: #d78a17;
}

.performance-stage-state.is-completed {
  background: #eaf8ee;
  color: #35a45b;
}

.employee-summary {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 18px 20px;
  border: 1px solid #edf0f5;
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 1px 2px rgb(31 45 61 / 4%);
}

.employee-summary__avatar {
  display: grid;
  width: 46px;
  height: 46px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 9px;
  background: linear-gradient(145deg, #596ddd, #4458c9);
  color: #fff;
  font-size: 18px;
  font-weight: 700;
}

.employee-summary__body {
  min-width: 0;
}

.employee-summary__name-line,
.employee-summary__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
}

.employee-summary__name-line {
  gap: 9px;
}

.employee-summary__name-line strong {
  color: #20283a;
  font-size: 19px;
}

.employee-summary__name-line > span {
  padding: 3px 8px;
  border-radius: 4px;
  background: #eef3ff;
  color: #4968d8;
  font-size: 11px;
}

.employee-summary__meta {
  gap: 8px 20px;
  margin-top: 7px;
  color: #7a8495;
  font-size: 12px;
}

.performance-detail__main {
  min-width: 0;
  display: grid;
  gap: 14px;
}

.performance-detail__main :deep(.chart-card) {
  border: 1px solid #edf0f5;
  border-radius: 14px;
  box-shadow: 0 1px 2px rgb(31 45 61 / 4%);
}

:deep(.performance-form-workspace__reference .performance-reference) {
  border-left: 0;
}

.stage-unavailable-card :deep(.el-empty) {
  min-height: 220px;
}

.result-view__mask {
  display: flex;
  justify-content: center;
  margin-top: 16px;
  padding: 16px;
  background: var(--el-fill-color-light);
  border-radius: 4px;
}

.manager-summary {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.manager-summary__label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-bottom: 4px;
}

.manager-summary__content {
  font-size: 14px;
  line-height: 1.6;
  white-space: pre-wrap;
}

.manager-summary__attachments {
  margin: 0;
  padding-left: 16px;
}

.manager-summary__attachments a {
  color: var(--el-color-primary);
  text-decoration: none;
}

.error-state {
  padding: 48px 0;
}

@media (max-width: 768px) {
  .performance-detail {
    padding: 12px;
  }

  .performance-detail.has-goal-setting-actions {
    padding-bottom: 108px;
  }

  .performance-detail__topbar {
    align-items: flex-start;
  }

  .performance-detail__heading {
    flex-wrap: wrap;
  }

  .performance-detail__topbar-actions {
    align-self: center;
  }

  .employee-summary {
    padding: 15px;
  }
}
</style>
