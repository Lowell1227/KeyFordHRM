<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Refresh } from '@element-plus/icons-vue';
import { periodReviewsApi } from '@/api/period-reviews.api';
import { tasksApi } from '@/api/tasks.api';
import { useAuthStore } from '@/stores/auth.store';
import type { PeriodReviewDetail } from '@/types/api.types';
import EmployeePeriodReviewWorkspace from './components/EmployeePeriodReviewWorkspace.vue';
import ManagerPeriodReviewWorkspace from './components/ManagerPeriodReviewWorkspace.vue';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const detail = ref<PeriodReviewDetail | null>(null);
const loading = ref(false);
const error = ref('');
const errorStatus = ref<number>();
const canRetry = computed(() => Boolean(error.value) && ![401, 403, 404].includes(errorStatus.value ?? 0));
const returnContext = ref<{ taskId: string; cycleId: string; manager: boolean }>();
let loadSequence = 0;
const periodId = computed(() =>
  typeof route.params.periodId === 'string' ? route.params.periodId : '',
);
const taskId = computed(() =>
  typeof route.params.id === 'string' ? route.params.id : '',
);
const label = computed(() =>
  detail.value?.period.periodType === 'cycle'
    ? '整周期'
    : (detail.value?.period.periodKey ?? ''),
);

async function loadReturnContext(requestedTask: string, sequence: number, manager?: boolean) {
  const task = await tasksApi.findOne(requestedTask);
  if (sequence !== loadSequence) return false;
  if (task.id !== requestedTask || !task.cycleId) throw new Error('绩效任务所属周期未能核实，请重试。');
  returnContext.value = { taskId: requestedTask, cycleId: task.cycleId, manager: manager ?? Boolean(auth.user?.id && task.managerId === auth.user.id) };
  return true;
}

async function load() {
  const sequence = ++loadSequence;
  const requestedTask = taskId.value,
    requestedPeriod = periodId.value;
  loading.value = true;
  error.value = '';
  errorStatus.value = undefined;
  if (returnContext.value?.taskId !== requestedTask) returnContext.value = undefined;
  detail.value = null;
  let periodLoaded = false;
  try {
    const next = await periodReviewsApi.findOne(requestedPeriod);
    periodLoaded = true;
    if (sequence !== loadSequence) return;
    if (
      next.period.id !== requestedPeriod ||
      next.period.taskId !== requestedTask
    ) {
      error.value = '该期间不属于当前绩效任务，请返回工作台重新选择。';
    } else if (!next.permissions.viewerRole) {
      error.value = '评价页面版本尚未匹配，请刷新或联系管理员。';
    } else {
      if (!(await loadReturnContext(requestedTask, sequence, next.permissions.viewerRole === 'manager'))) return;
      detail.value = next;
    }
  } catch (cause) {
    if (sequence !== loadSequence) return;
    const failure = cause as {
      message?: string;
      response?: { status?: number; data?: { message?: string } };
    };
    errorStatus.value = failure.response?.status;
    error.value =
      failure.response?.data?.message ||
      failure.message ||
      '本期评价读取失败，请重试。';
    if (!periodLoaded && canRetry.value && !returnContext.value) {
      try {
        await loadReturnContext(requestedTask, sequence);
      } catch {
        // The original read error stays visible; a context lookup never unlocks the form.
      }
    }
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}
function goBack() {
  const context = returnContext.value;
  return router.push({ path: '/tasks', query: context
    ? { scope: context.manager ? 'team' : 'mine', ...(context.manager ? { stage: 'manager-eval' } : {}), cycleId: context.cycleId }
    : { scope: 'team', stage: 'manager-eval' } });
}
watch([taskId, periodId], load, { immediate: true });
</script>

<template>
  <section class="period-review-entry" v-loading="loading">
    <header
      class="period-review-entry__context"
      data-testid="period-review-entry-context"
    >
      <el-button link @click="goBack">{{ returnContext?.manager ? '返回直属上级评分' : '返回绩效任务' }}</el-button>
      <div v-if="detail">
        <strong>{{ detail.context.cycleName }}</strong
        ><span>{{ detail.context.employeeName }} · {{ label }}</span>
      </div>
    </header>
    <el-alert
      v-if="error"
      data-testid="period-review-entry-error"
      :title="error"
      type="warning"
      :closable="false"
      show-icon
    >
      <el-button v-if="canRetry" :icon="Refresh" :loading="loading" :disabled="loading" @click="load">重试读取本期月评</el-button>
    </el-alert>
    <template v-else-if="detail && !loading">
      <ManagerPeriodReviewWorkspace
        v-if="detail.permissions.viewerRole === 'manager'"
        :key="periodId"
        :period-id="periodId"
        :task-id="taskId"
        @submitted="load"
        @returned="load"
      />
      <EmployeePeriodReviewWorkspace
        v-else
        :key="periodId"
        :period-id="periodId"
        :task-id="taskId"
        @submitted="load"
      />
    </template>
  </section>
</template>

<style scoped>
.period-review-entry {
  min-width: 0;
  display: grid;
  gap: 16px;
}
.period-review-entry__context {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  min-width: 0;
}
.period-review-entry__context > div {
  display: grid;
  gap: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.period-review-entry__context span {
  color: var(--text-secondary);
  font-size: 13px;
}
@media (max-width: 768px) {
  .period-review-entry__context {
    flex-direction: column;
    gap: 8px;
  }
}
</style>
