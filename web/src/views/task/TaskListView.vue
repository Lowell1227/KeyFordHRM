<script setup lang="ts">
import { computed, nextTick, ref, onMounted, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { DocumentChecked, RefreshLeft, Search, UserFilled } from '@element-plus/icons-vue';
import GoalPlanList from './components/GoalPlanList.vue';
import { canMonitorGoals, goalPlansApi, type GoalScope } from '@/api/goal-plans.api';
import { tasksApi } from '@/api/tasks.api';
import { cyclesApi } from '@/api/cycles.api';
import { usersApi } from '@/api/users.api';
import { useAuthStore } from '@/stores/auth.store';
import { useGoalChangeEntry } from '@/composables/useGoalChangeEntry';
import { useVisibleRefresh } from '@/composables/useVisibleRefresh';
import EmptyState from '@/components/common/EmptyState.vue';
import PerformanceWorkspace from '@/components/performance/PerformanceWorkspace.vue';
import PerformanceTaskNavigation from '@/components/performance/PerformanceTaskNavigation.vue';
import PerformanceContextPanel from '@/components/performance/PerformanceContextPanel.vue';
import TeamTaskList, {
  type TeamTaskListHandle,
  type TeamTaskVersion,
} from './components/TeamTaskList.vue';
import TeamTaskWorkspaceShell from './components/TeamTaskWorkspaceShell.vue';
import GoalReviewWorkspace, {
  type GoalReviewActionPayload,
  type GoalReviewRejectPayload,
  type GoalReviewSavePayload,
  type GoalReviewWorkspaceHandle,
} from './components/GoalReviewWorkspace.vue';
import ManagerEvaluationWorkspace from './components/ManagerEvaluationWorkspace.vue';
import ManagerPeriodReviewWorkspace from './components/ManagerPeriodReviewWorkspace.vue';
import FinalGradeView from './FinalGradeView.vue';
import type {
  AssessmentCycle,
  BatchReviewResult,
  DirectReport,
  TaskDetail,
  TaskListItem,
  TaskQuery,
  TeamTaskListItem,
  TeamTaskPage,
} from '@/types/api.types';
import type { TeamStageState, TeamTaskStage } from '@/types/enums';
import {
  getEmployeeTaskStageState,
  type TaskStageKey as MappedTaskStageKey,
  type TaskStageState,
} from './task-stage';
import { useTaskWorkspaceQuery } from './use-task-workspace-query';
import { formatPerformanceCycleOption, resolvePerformanceCycle } from '@/utils/performance-cycle';
import { canContinueIndicatorEditing, currentIndicatorStatus, matchesIndicatorWrite, uncertainIndicatorWrite } from './indicator-write-reconciliation';

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const canSeeChanges = useGoalChangeEntry();
const goalView = computed(() => ['mine','review','monitor'].includes(String(route.query.goalView)) ? route.query.goalView as GoalScope : null);
const canMonitor = computed(() => canMonitorGoals(auth.user));
const goalReviewTotal = ref<number | null>(null);
const goalReviewError = ref(false);
const goalReviewLoading = ref(false);
const workspaceQuery = useTaskWorkspaceQuery();

const list = ref<TaskListItem[]>([]);
const loading = ref(false);
const personalError = ref('');
const cycles = ref<AssessmentCycle[]>([]);
const selectedCycleId = ref<string>('');
const teamLoading = ref(false);
const teamError = ref('');
const teamRoster = ref<DirectReport[]>([]);
const teamRosterError = ref('');
const teamKeyword = ref(workspaceQuery.state.value.keyword ?? '');
const teamPageSize = 20;
const teamListRef = ref<TeamTaskListHandle>();
const goalReviewRef = ref<GoalReviewWorkspaceHandle>();
const hydratedTeamTask = ref<TeamTaskListItem>();
const teamDetailLoading = ref(false);
const teamDetailError = ref('');
const teamBatchRequestBusy = ref(false);
const teamSingleRequestBusy = ref(false);
const teamBatchBusy = computed(() => teamBatchRequestBusy.value || teamSingleRequestBusy.value);
const pendingGoalSaves = ref(new Map<string, { payload: GoalReviewSavePayload; actorId: string; denied: boolean; canContinue: boolean; notice: string }>());
const goalSaveNotices = ref(new Map<string, string>());
const selectedPendingGoal = computed(() => pendingGoalSaves.value.get(workspaceQuery.state.value.taskId ?? ''));
const selectedGoalNotice = computed(() => selectedPendingGoal.value?.notice ?? goalSaveNotices.value.get(workspaceQuery.state.value.taskId ?? '') ?? '');
const teamStageCounts = ref<Record<TeamTaskStage, TeamTaskPage['counts'] | undefined>>({
  'goal-review': undefined,
  'manager-eval': undefined,
});
let teamRequestSerial = 0;
let teamDetailRequestSerial = 0;
let teamStageSummaryRequestSerial = 0;
let personalRequestSerial = 0;
let singleOperationSerial = 0;
let saveRequestSerial = 0;
let taskWorkspaceReady = false;
let workspaceInitializationSerial = 0;
let goalReviewCountRequestSerial = 0;
const latestSaveRequestByTask = new Map<string, {
  requestId: number;
  operationToken: string;
}>();

interface TeamBatchDisplayItem {
  taskId: string;
  label: string;
  reason?: string;
}

interface TeamBatchDisplayResult {
  actionLabel: string;
  level: 'success' | 'warning' | 'error';
  succeeded: TeamBatchDisplayItem[];
  failed: TeamBatchDisplayItem[];
  requestError?: string;
}

const teamBatchResult = ref<TeamBatchDisplayResult>();

function emptyTeamPage(): TeamTaskPage {
  return {
    total: 0,
    page: 1,
    pageSize: teamPageSize,
    items: [],
    counts: { all: 0, notStarted: 0, pending: 0, completed: 0, exempted: 0 },
    facets: { departments: [], employees: [] },
  };
}

function rosterFacets(): TeamTaskPage['facets'] {
  const departments = Array.from(
    new Map(
      teamRoster.value
        .filter((employee) => employee.deptId && employee.deptName)
        .map((employee) => [employee.deptId as string, {
          id: employee.deptId as string,
          name: employee.deptName as string,
        }]),
    ).values(),
  ).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  return {
    departments,
    employees: teamRoster.value.map((employee) => ({
      id: employee.id,
      name: employee.name,
      employeeNo: employee.employeeNo,
      deptId: employee.deptId,
    })),
  };
}

function withRosterFacets(page: TeamTaskPage): TeamTaskPage {
  if (teamRoster.value.length === 0) return page;
  return { ...page, facets: rosterFacets() };
}

const teamPage = ref<TeamTaskPage>(emptyTeamPage());
type TaskStageKey = MappedTaskStageKey;

const selectedStage = ref<TaskStageKey>('goal-setting');
const taskStages = [
  { key: 'goal-setting', label: '目标制定' },
  { key: 'goal-confirmation', label: '目标确认' },
  { key: 'self-eval', label: '自评' },
  { key: 'result', label: '结果确认' },
] as const;

const selectedCycle = computed(() => cycles.value.find((cycle) => cycle.id === selectedCycleId.value) ?? null);
const isManagerCapable = computed(() => auth.isManager);
const activeScope = computed<'mine' | 'team'>(() =>
  isManagerCapable.value && workspaceQuery.state.value.scope === 'team' ? 'team' : 'mine',
);
const isTeamTaskWorkspace = computed(
  () => activeScope.value === 'team' && Boolean(workspaceQuery.state.value.taskId),
);
const selectedTeamTask = computed(() => {
  const taskId = workspaceQuery.state.value.taskId;
  return teamPage.value.items.find((item) => item.id === taskId)
    ?? (hydratedTeamTask.value?.id === taskId ? hydratedTeamTask.value : undefined);
});
const selectedManagerPeriodId = computed(() => (
  workspaceQuery.state.value.periodId ?? selectedTeamTask.value?.periodReview?.id
));
const workspaceMembers = computed(() => {
  const current = selectedTeamTask.value;
  if (current && !teamPage.value.items.some((item) => item.id === current.id)) return [current];
  return teamPage.value.items;
});
const teamMemberLoading = computed(() => Boolean(
  workspaceQuery.state.value.taskId
  && !selectedTeamTask.value
  && (teamLoading.value || teamDetailLoading.value),
));
const teamMemberError = computed(() => {
  if (selectedTeamTask.value || teamMemberLoading.value) return '';
  return teamDetailError.value || teamError.value;
});
const teamEmployeeOptions = computed(() => {
  const departmentId = workspaceQuery.state.value.deptId;
  if (!departmentId) return teamPage.value.facets.employees;
  return teamPage.value.facets.employees.filter((employee) => employee.deptId === departmentId);
});
const filteredTeamRoster = computed(() => {
  const state = workspaceQuery.state.value;
  const keyword = (state.keyword ?? '').trim().toLocaleLowerCase();
  return teamRoster.value.filter((employee) => {
    if (state.deptId && employee.deptId !== state.deptId) return false;
    if (state.employeeId && employee.id !== state.employeeId) return false;
    if (!keyword) return true;
    return employee.name.toLocaleLowerCase().includes(keyword)
      || (employee.employeeNo ?? '').toLocaleLowerCase().includes(keyword);
  });
});
const teamStageTabs: Array<{ key: TeamTaskStage; label: string }> = [
  { key: 'goal-review', label: '目标审核' },
  { key: 'manager-eval', label: '直属上级评分' },
];
const teamCountTabs = computed<Array<{
  key: TeamStageState | undefined;
  label: string;
  count: number;
  testId: string;
}>>(() => [
  { key: undefined, label: '全部', count: teamPage.value.counts.all, testId: 'all' },
  { key: 'not_started', label: '未开始', count: teamPage.value.counts.notStarted, testId: 'not-started' },
  { key: 'pending', label: '待处理', count: teamPage.value.counts.pending, testId: 'pending' },
  { key: 'completed', label: '已完成', count: teamPage.value.counts.completed, testId: 'completed' },
  { key: 'exempted', label: '已豁免', count: teamPage.value.counts.exempted, testId: 'exempted' },
]);
const allowedPerformanceSections = computed(() => {
  return ['tracking', 'map', 'tasks', 'changes'] as const;
});

const personalTask = computed(() => list.value[0] ?? null);

const selectedStageLabel = computed(() => {
  return taskStages.find((stage) => stage.key === selectedStage.value)?.label ?? '绩效任务';
});

function stageState(stage: MappedTaskStageKey): TaskStageState {
  if (list.value.length === 0) return 'not-started';
  const states = list.value.map((task) => getEmployeeTaskStageState(task, stage));
  if (states.every((state) => state === 'exempted')) return 'exempted';
  if (states.includes('pending')) return 'pending';
  if (states.includes('progress')) return 'progress';
  if (states.every((state) => state === 'completed')) return 'completed';
  return 'not-started';
}

function stageStateLabel(state: TaskStageState): string {
  const labels: Record<TaskStageState, string> = {
    pending: '待处理',
    progress: '处理中',
    completed: '已完成',
    'not-started': '未开始',
    exempted: '已豁免',
  };
  return labels[state];
}

function selectStage(stage: TaskStageKey) {
  selectedStage.value = stage;
}

function getCycleTime(cycleId: string): number {
  const cycle = cycles.value.find((item) => item.id === cycleId);
  const rawDate = cycle?.startDate || cycle?.endDate || '';
  const time = rawDate ? new Date(rawDate).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
}

function sortTasksByCycleDesc(items: TaskListItem[]) {
  return [...items].sort((a, b) => {
    const byCycle = getCycleTime(b.cycleId) - getCycleTime(a.cycleId);
    if (byCycle !== 0) return byCycle;
    return String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''));
  });
}

async function loadCycles(canApply = () => true) {
  try {
    const response = await cyclesApi.findMine();
    if (canApply()) cycles.value = response;
  } catch {
    if (canApply()) cycles.value = [];
  }
}

async function loadTeamRoster(canApply = () => true) {
  if (!isManagerCapable.value || !auth.user?.id) return;
  teamRosterError.value = '';
  try {
    const response = await usersApi.getSubordinates(auth.user.id);
    if (!canApply()) return;
    teamRoster.value = response;
    teamPage.value = withRosterFacets(teamPage.value);
  } catch {
    if (!canApply()) return;
    teamRoster.value = [];
    teamRosterError.value = '直属下属加载失败';
  }
}

async function normalizeTaskCycle(): Promise<string> {
  const requestedCycleId = workspaceQuery.state.value.cycleId;
  const resolved = resolvePerformanceCycle(cycles.value, requestedCycleId);
  cycles.value = resolved.orderedCycles;
  const cycleId = resolved.selectedCycle?.id ?? '';
  selectedCycleId.value = cycleId;

  if (cycleId && requestedCycleId !== cycleId) {
    await workspaceQuery.update({
      cycleId,
      employeeId: undefined,
      taskId: undefined,
      periodId: undefined,
      page: undefined,
    });
  } else if (!cycleId && requestedCycleId) {
    await workspaceQuery.update({
      cycleId: undefined,
      employeeId: undefined,
      taskId: undefined,
      periodId: undefined,
      page: undefined,
    });
  }

  return cycleId;
}

interface LoadListOptions {
  silent?: boolean;
}

async function loadList(options: LoadListOptions = {}) {
  const requestId = ++personalRequestSerial;
  if (!selectedCycleId.value) {
    list.value = [];
    personalError.value = '';
    loading.value = false;
    return;
  }
  const cycleId = selectedCycleId.value;
  loading.value = true;
  personalError.value = '';
  try {
    const baseParams = {
      cycleId,
    } satisfies Omit<TaskQuery, 'employeeId' | 'page' | 'pageSize'>;
    const scopedTasks = await fetchAllMine(baseParams);
    if (requestId !== personalRequestSerial || selectedCycleId.value !== cycleId) return;
    list.value = sortTasksByCycleDesc(scopedTasks);
    personalError.value = '';
  } catch {
    if (requestId === personalRequestSerial) {
      list.value = [];
      personalError.value = '绩效任务读取失败，请重试';
      if (!options.silent) ElMessage.error(personalError.value);
    }
  } finally {
    if (requestId === personalRequestSerial) loading.value = false;
  }
}

function teamContextKey(): string {
  const state = workspaceQuery.state.value;
  return JSON.stringify([
    state.scope,
    state.stage,
    state.cycleId,
    state.deptId,
    state.employeeId,
    state.stageState,
    state.keyword,
    state.page ?? 1,
  ]);
}

function detailStageState(detail: TaskDetail, stage: TeamTaskStage): TeamStageState {
  if (detail.isExempt || detail.status === 'exempted') return 'exempted';
  if (stage === 'goal-review') {
    if (detail.status === 'indicator_reviewing') return 'pending';
    if (['pending', 'indicator_drafting', 'indicator_setting'].includes(detail.status)) {
      return 'not_started';
    }
    return 'completed';
  }
  if (detail.status === 'manager_scoring') return 'pending';
  if ([
    'indicator_drafting',
    'pending',
    'indicator_reviewing',
    'indicator_setting',
    'indicator_confirming',
    'indicator_dept_reviewing',
    'indicator_approving',
    'goal_confirmed',
    'self_eval',
  ].includes(detail.status)) return 'not_started';
  return 'completed';
}

function toTeamTaskItem(detail: TaskDetail, stage: TeamTaskStage): TeamTaskListItem {
  const periods = stage === 'manager-eval' && detail.workflowVersion === 2
    ? [...(detail.periods ?? [])].sort((left, right) => left.sequence - right.sequence) : [];
  const period = periods.find(item => item.status === 'manager_scoring')
    ?? periods.find(item => item.status === 'self_eval')
    ?? periods.find(item => item.status === 'unopened')
    ?? periods[periods.length - 1];
  const stageState = detail.isExempt ? 'exempted' : stage === 'manager-eval' && detail.managerStageState ? detail.managerStageState : period
    ? period.status === 'manager_scoring' && period.employeeSubmittedAt && !period.managerSubmittedAt ? 'pending'
      : period.status === 'self_eval' || period.status === 'unopened' ? 'not_started' : 'completed'
    : detailStageState(detail, stage);
  return {
    id: detail.id,
    cycleId: detail.cycleId,
    cycleName: detail.cycleName ?? '-',
    employeeId: detail.employeeId,
    employeeName: detail.employeeName ?? '-',
    deptId: detail.deptId ?? null,
    deptName: detail.deptName ?? null,
    managerId: detail.managerId ?? null,
    status: detail.status,
    totalScore: detail.gradeResult?.calculatedScore ?? null,
    rawGrade: detail.gradeResult?.rawGrade ?? null,
    updatedAt: detail.updatedAt ?? '',
    employeeNo: detail.employeeNo ?? null,
    avatarUrl: null,
    position: null,
    stageState,
    periodReview: period ? { id: period.id, periodKey: period.periodKey, periodType: period.periodType, status: period.status,
      selfScoreTotal: null, managerScoreTotal: null } : null,
  };
}

function isAssignedTeamManager(detail: Pick<TaskDetail, 'managerId'>): boolean {
  return Boolean(auth.user?.id && detail.managerId === auth.user.id);
}

async function denyTeamTaskAccess(taskId: string) {
  if (workspaceQuery.state.value.taskId !== taskId) return;
  const message = '无权访问非直属下属的绩效任务';
  hydratedTeamTask.value = undefined;
  teamDetailError.value = message;
  await workspaceQuery.update({ taskId: undefined, periodId: undefined });
  ElMessage.warning(message);
}

function httpErrorMessage(error: unknown, fallback: string): string {
  const candidate = error as {
    message?: string;
    response?: { data?: { message?: string | string[] } };
  };
  const responseMessage = candidate.response?.data?.message;
  if (Array.isArray(responseMessage)) return responseMessage.join('；');
  return responseMessage || candidate.message || fallback;
}

async function loadGoalReviewTotal(canApply = () => true) {
  const requestId = ++goalReviewCountRequestSerial;
  if (!auth.user || (goalView.value === 'monitor' && !canMonitor.value)) {
    goalReviewTotal.value = null;
    goalReviewError.value = false;
    goalReviewLoading.value = false;
    return;
  }
  const userId = auth.user?.id;
  goalReviewLoading.value = true;
  try {
    const response = await goalPlansApi.findAll({ scope: 'review', page: 1, pageSize: 1 });
    if (requestId === goalReviewCountRequestSerial && userId === auth.user?.id && canApply()) {
      goalReviewTotal.value = response.total; goalReviewError.value = false;
    }
  } catch {
    if (requestId === goalReviewCountRequestSerial && userId === auth.user?.id && canApply()) {
      goalReviewTotal.value = null; goalReviewError.value = true;
    }
  } finally {
    if (requestId === goalReviewCountRequestSerial) goalReviewLoading.value = false;
  }
}
function onGoalPlansRefreshed(total: number | null) {
  goalReviewCountRequestSerial++;
  goalReviewTotal.value = total;
  goalReviewError.value = total === null;
}
useVisibleRefresh({ intervalMs: 0, enabled: () => Boolean(auth.user) && (goalView.value !== 'review'
  || Boolean(route.query.cycleId || route.query.deptId || route.query.employeeName)),
  refresh: loadGoalReviewTotal });
watch(() => [auth.user?.id, auth.user?.sysRole, JSON.stringify(auth.user?.hrCapabilities)], () => {
  invalidateWorkspaceInitialization();
  goalReviewCountRequestSerial++; goalReviewTotal.value = null; goalReviewError.value = false; goalReviewLoading.value = false;
  if (auth.user && goalView.value !== 'review') void loadGoalReviewTotal();
});

async function hydrateSelectedTeamTask(response: TeamTaskPage) {
  const taskId = workspaceQuery.state.value.taskId;
  const requestId = ++teamDetailRequestSerial;
  teamDetailError.value = '';
  if (!taskId || response.items.some((item) => item.id === taskId)) {
    hydratedTeamTask.value = undefined;
    teamDetailLoading.value = false;
    return;
  }

  teamDetailLoading.value = true;
  try {
    const detail = await tasksApi.findOne(taskId);
    if (requestId !== teamDetailRequestSerial || workspaceQuery.state.value.taskId !== taskId) return;
    if (!detail) {
      hydratedTeamTask.value = undefined;
      return;
    }
    if (!isAssignedTeamManager(detail)) {
      await denyTeamTaskAccess(taskId);
      return;
    }
    if (
      detail.cycleId !== selectedCycleId.value
      && cycles.value.some((cycle) => cycle.id === detail.cycleId)
    ) {
      await workspaceQuery.update({ cycleId: detail.cycleId, taskId });
      return;
    }
    hydratedTeamTask.value = toTeamTaskItem(detail, workspaceQuery.state.value.stage);
  } catch (error) {
    if (requestId !== teamDetailRequestSerial || workspaceQuery.state.value.taskId !== taskId) return;
    hydratedTeamTask.value = undefined;
    teamDetailError.value = httpErrorMessage(error, '所选任务加载失败');
  } finally {
    if (requestId === teamDetailRequestSerial) teamDetailLoading.value = false;
  }
}

interface LoadTeamOptions {
  preserveSelectionIds?: string[];
  expectedContextKey?: string;
}

async function loadTeam(options: LoadTeamOptions = {}) {
  if (activeScope.value !== 'team') return;
  if (!selectedCycleId.value) {
    teamPage.value = withRosterFacets(emptyTeamPage());
    teamError.value = teamRosterError.value;
    teamLoading.value = false;
    return;
  }
  const requestId = ++teamRequestSerial;
  const state = workspaceQuery.state.value;
  const requestedPage = state.page ?? 1;
  teamLoading.value = true;
  teamError.value = '';
  try {
    const response = await tasksApi.findTeam({
      stage: state.stage,
      page: requestedPage,
      pageSize: teamPageSize,
      cycleId: selectedCycleId.value,
      deptId: state.deptId,
      employeeId: state.employeeId,
      stageState: state.stageState,
      keyword: state.keyword,
    });
    if (requestId !== teamRequestSerial) return;
    teamPage.value = withRosterFacets(response);
    teamStageCounts.value = {
      ...teamStageCounts.value,
      [state.stage]: response.counts,
    };
    if (response.page !== requestedPage) {
      await teamListRef.value?.clearSelection();
      await workspaceQuery.update({ page: response.page > 1 ? response.page : undefined });
      return;
    }
    await nextTick();
    if (
      options.preserveSelectionIds
      && options.expectedContextKey === teamContextKey()
    ) {
      await teamListRef.value?.retainSelection(options.preserveSelectionIds);
    }
    await hydrateSelectedTeamTask(response);
  } catch {
    if (requestId === teamRequestSerial) {
      teamPage.value = withRosterFacets(emptyTeamPage());
      teamError.value = '团队任务加载失败';
      hydratedTeamTask.value = undefined;
    }
  } finally {
    if (requestId === teamRequestSerial) teamLoading.value = false;
  }
}

async function loadTeamStageSummaries() {
  if (!isManagerCapable.value) return;
  if (!selectedCycleId.value) {
    teamStageCounts.value = { 'goal-review': undefined, 'manager-eval': undefined };
    return;
  }
  const requestId = ++teamStageSummaryRequestSerial;
  const state = workspaceQuery.state.value;
  const filters = {
    cycleId: selectedCycleId.value,
    deptId: state.deptId,
    employeeId: state.employeeId,
  };
  const results = await Promise.allSettled(
    teamStageTabs.map((stage) => tasksApi.findTeam({
      stage: stage.key,
      page: 1,
      pageSize: 1,
      ...filters,
    })),
  );
  if (requestId !== teamStageSummaryRequestSerial) return;
  const next: Record<TeamTaskStage, TeamTaskPage['counts'] | undefined> = {
    'goal-review': undefined,
    'manager-eval': undefined,
  };
  results.forEach((result, index) => {
    const stage = teamStageTabs[index];
    if (stage && result.status === 'fulfilled') {
      next[stage.key] = result.value.counts;
    }
  });
  teamStageCounts.value = next;
}

type TeamStageSummaryTone = 'unknown' | 'not-started' | 'pending' | 'completed' | 'exempted' | 'mixed';

function teamStageSummary(stage: TeamTaskStage): { label: string; tone: TeamStageSummaryTone } {
  const counts = teamStageCounts.value[stage];
  if (!counts) return { label: '-', tone: 'unknown' };
  if (counts.all === 0) return { label: '暂无任务', tone: 'not-started' };
  if (counts.pending > 0) return { label: `待处理 ${counts.pending}`, tone: 'pending' };
  if (counts.exempted === counts.all) return { label: '已豁免', tone: 'exempted' };
  if (counts.notStarted > 0) return { label: `未开始 ${counts.notStarted}`, tone: 'not-started' };
  if (counts.completed === counts.all) return { label: '已完成', tone: 'completed' };
  if (counts.completed + counts.exempted === counts.all) {
    return { label: `完成 ${counts.completed} · 豁免 ${counts.exempted}`, tone: 'mixed' };
  }
  return { label: '处理中', tone: 'mixed' };
}

async function fetchAllMine(
  query: Omit<TaskQuery, 'employeeId' | 'page' | 'pageSize'>,
): Promise<TaskListItem[]> {
  const items: TaskListItem[] = [];
  let currentPage = 1;

  while (true) {
    const response = await tasksApi.findMine({ ...query, page: currentPage, pageSize: 100 });
    const batch = response.items ?? [];
    items.push(...batch);
    if (batch.length === 0 || items.length >= (response.total ?? 0)) break;
    currentPage += 1;
  }

  return Array.from(new Map(items.map((item) => [item.id, item])).values());
}

function onCycleChange(value: string) {
  if (!value || value === workspaceQuery.state.value.cycleId) return;
  selectedStage.value = 'goal-setting';
  selectedCycleId.value = value;
  void updateTeamContext({
    cycleId: value,
    deptId: undefined,
    employeeId: undefined,
    taskId: undefined,
    keyword: undefined,
    page: undefined,
  });
}

function taskListReturnTo(): string {
  return route.fullPath === '/tasks' || route.fullPath.startsWith('/tasks?')
    ? route.fullPath
    : '/tasks';
}

function goDetail(item: TaskListItem) {
  router.push({
    name: 'TaskDetail',
    params: { id: item.id },
    query: { stage: selectedStage.value, returnTo: taskListReturnTo() },
  });
}

async function updateTeamContext(patch: Parameters<typeof workspaceQuery.update>[0]) {
  await teamListRef.value?.clearSelection();
  teamBatchResult.value = undefined;
  await workspaceQuery.update(patch);
}

function selectManagerPersonalStage(stage: Exclude<TaskStageKey, 'all'>) {
  selectStage(stage);
  if (activeScope.value !== 'mine') {
    void updateTeamContext({ scope: 'mine', taskId: undefined, employeeId: undefined });
  }
}

function selectManagerTeamStage(stage: TeamTaskStage) {
  void updateTeamContext({
    scope: 'team',
    stage,
    stageState: stage === workspaceQuery.state.value.stage
      ? workspaceQuery.state.value.stageState
      : 'pending',
    taskId: undefined,
  });
}

function setTeamStageState(stageState: TeamStageState | undefined) {
  void updateTeamContext({ stageState, taskId: undefined });
}

function setTeamDepartment(value: string) {
  void updateTeamContext({
    deptId: value || undefined,
    employeeId: undefined,
    taskId: undefined,
  });
}

function setTeamEmployee(value: string) {
  void updateTeamContext({ employeeId: value || undefined, taskId: undefined });
}

function applyTeamSearch() {
  void updateTeamContext({ keyword: teamKeyword.value.trim() || undefined, taskId: undefined });
}

function resetTeamFilters() {
  teamKeyword.value = '';
  void updateTeamContext({
    cycleId: selectedCycleId.value,
    deptId: undefined,
    employeeId: undefined,
    stageState: undefined,
    keyword: undefined,
    taskId: undefined,
  });
}

function changeTeamPage(nextPage: number) {
  void updateTeamContext({ page: nextPage, taskId: undefined });
}

async function selectTeamTask(payload: { taskId: string; employeeId: string }) {
  await router.push({
    path: route.path,
    query: { ...route.query, taskId: payload.taskId },
  });
}

async function switchTeamTask(taskId: string) {
  if (taskId === workspaceQuery.state.value.taskId) return;
  await workspaceQuery.update({ taskId, periodId: undefined });
}

async function closeTeamTaskWorkspace() {
  await workspaceQuery.update({ taskId: undefined, periodId: undefined });
  await nextTick();
  await teamListRef.value?.focusList();
}

function batchItemLabels(tasks: TeamTaskVersion[]): Map<string, string> {
  return new Map(tasks.map(({ taskId }) => {
    const item = teamPage.value.items.find((candidate) => candidate.id === taskId);
    return [taskId, item?.employeeName ?? taskId];
  }));
}

async function applyBatchResult(
  actionLabel: string,
  result: BatchReviewResult,
  labels: Map<string, string>,
  contextKey: string,
) {
  if (contextKey !== teamContextKey()) return;
  const succeeded = result.succeeded.map(({ taskId }) => ({
    taskId,
    label: labels.get(taskId) ?? taskId,
  }));
  const failed = result.failed.map(({ taskId, reason }) => ({
    taskId,
    label: labels.get(taskId) ?? taskId,
    reason,
  }));
  const level: TeamBatchDisplayResult['level'] = succeeded.length === 0
    ? 'error'
    : failed.length > 0 ? 'warning' : 'success';
  teamBatchResult.value = { actionLabel, level, succeeded, failed };

  if (succeeded.length === 0) {
    const reasons = [...new Set(failed.map((item) => item.reason).filter(Boolean))].join('；');
    ElMessage.error(`${actionLabel}失败，共 ${failed.length} 项${reasons ? `：${reasons}` : ''}`);
  } else if (failed.length > 0) {
    ElMessage.warning(`${actionLabel}完成：成功 ${succeeded.length} 项，失败 ${failed.length} 项`);
  } else {
    ElMessage.success(`${actionLabel}成功 ${succeeded.length} 项`);
  }

  await loadTeam({
    preserveSelectionIds: failed.map(({ taskId }) => taskId),
    expectedContextKey: contextKey,
  });
}

async function handleBatchRequestError(
  actionLabel: string,
  tasks: TeamTaskVersion[],
  labels: Map<string, string>,
  contextKey: string,
  error: unknown,
) {
  if (contextKey !== teamContextKey()) return;
  const message = httpErrorMessage(error, `${actionLabel}请求失败`);
  const failed = tasks.map(({ taskId }) => ({
    taskId,
    label: labels.get(taskId) ?? taskId,
    reason: message,
  }));
  teamBatchResult.value = {
    actionLabel,
    level: 'error',
    succeeded: [],
    failed,
    requestError: message,
  };
  await teamListRef.value?.retainSelection(failed.map(({ taskId }) => taskId));
}

async function executeTeamApproval(tasks: TeamTaskVersion[], actionLabel: string) {
  if (tasks.some(({ taskId }) => pendingGoalSaves.value.has(taskId))) { ElMessage.warning('请先核对目标保存结果，再办理审核。'); return; }
  const labels = batchItemLabels(tasks);
  const contextKey = teamContextKey();
  teamBatchRequestBusy.value = true;
  try {
    const result = await tasksApi.batchApproveIndicators({ tasks });
    await applyBatchResult(actionLabel, result, labels, contextKey);
    if (result.succeeded.length > 0) await loadGoalReviewTotal();
    if (tasks.some(({ taskId }) => taskId === workspaceQuery.state.value.taskId)) {
      await goalReviewRef.value?.reload();
    }
  } catch (error) {
    await handleBatchRequestError(actionLabel, tasks, labels, contextKey, error);
  } finally {
    teamBatchRequestBusy.value = false;
  }
}

async function executeTeamRejection(
  tasks: TeamTaskVersion[],
  reason: string,
  actionLabel: string,
) {
  if (tasks.some(({ taskId }) => pendingGoalSaves.value.has(taskId))) { ElMessage.warning('请先核对目标保存结果，再办理审核。'); return; }
  const labels = batchItemLabels(tasks);
  const contextKey = teamContextKey();
  teamBatchRequestBusy.value = true;
  try {
    const result = await tasksApi.batchRejectIndicators({ tasks, reason });
    await applyBatchResult(actionLabel, result, labels, contextKey);
    if (result.succeeded.length > 0) await loadGoalReviewTotal();
    if (tasks.some(({ taskId }) => taskId === workspaceQuery.state.value.taskId)) {
      await goalReviewRef.value?.reload();
    }
  } catch (error) {
    await handleBatchRequestError(actionLabel, tasks, labels, contextKey, error);
  } finally {
    teamBatchRequestBusy.value = false;
  }
}

async function approveTeamTasks(tasks: TeamTaskVersion[]) {
  try {
    await ElMessageBox.confirm(`确认通过选中的 ${tasks.length} 项目标审核？`, '批量通过', {
      confirmButtonText: '通过',
      cancelButtonText: '取消',
      type: 'warning',
    });
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    throw error;
  }

  await executeTeamApproval(tasks, '批量通过');
}

async function rejectTeamTasks(tasks: TeamTaskVersion[]) {
  try {
    const { value } = await ElMessageBox.prompt('请输入退回原因', '批量退回', {
      confirmButtonText: '退回',
      cancelButtonText: '取消',
      inputPattern: /\S+/,
      inputErrorMessage: '请输入退回原因',
      type: 'warning',
    });
    await executeTeamRejection(tasks, value.trim(), '批量退回');
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
  }
}

async function saveSingleGoalReview(payload: GoalReviewSavePayload) {
  if (pendingGoalSaves.value.has(payload.taskId) || teamBatchBusy.value) return;
  const actorId = auth.user?.id ?? '';
  goalSaveNotices.value.delete(payload.taskId);
  const busyRequestId = ++singleOperationSerial;
  const requestId = ++saveRequestSerial;
  latestSaveRequestByTask.set(payload.taskId, {
    requestId,
    operationToken: payload.operationToken,
  });
  teamSingleRequestBusy.value = true;
  const isLatestTaskSave = () => {
    const latest = latestSaveRequestByTask.get(payload.taskId);
    return latest?.requestId === requestId && latest.operationToken === payload.operationToken;
  };
  try {
    const updatedTask = await tasksApi.setIndicators(payload.taskId, {
      ...payload.body,
      expectedUpdatedAt: payload.expectedUpdatedAt,
    }, { skipErrorMessage: true });
    if (!isLatestTaskSave() || auth.user?.id !== actorId || updatedTask.id !== payload.taskId) return;
    const listItem = teamPage.value.items.find((item) => item.id === payload.taskId);
    if (listItem && updatedTask.updatedAt) listItem.updatedAt = updatedTask.updatedAt;
    if (hydratedTeamTask.value?.id === payload.taskId && updatedTask.updatedAt) {
      hydratedTeamTask.value.updatedAt = updatedTask.updatedAt;
    }
    if (workspaceQuery.state.value.taskId !== payload.taskId) return;
    const acknowledgement = goalReviewRef.value?.acknowledgeSavedTask(updatedTask, {
      operationToken: payload.operationToken,
      draftRevision: payload.draftRevision,
    });
    if (acknowledgement === 'replaced') ElMessage.success('指标修改已保存');
    if (acknowledgement === 'version-acknowledged') {
      ElMessage.success('先前修改已保存，当前草稿仍有未保存内容');
    }
  } catch (error) {
    if (isLatestTaskSave() && auth.user?.id === actorId && uncertainIndicatorWrite(error)) {
      pendingGoalSaves.value.set(payload.taskId, { payload, actorId, denied: false, canContinue: false, notice: '指标保存结果待核对，当前输入已保留，请勿重复操作。' });
      await reconcileGoalSave(payload.taskId);
      return;
    }
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (isLatestTaskSave() && [401, 403, 404].includes(status ?? 0)) {
      pendingGoalSaves.value.set(payload.taskId, { payload, actorId, denied: true, canContinue: false, notice: '当前任务已不可办理或权限已变化，当前输入已保留。' });
      return;
    }
    if (
      isLatestTaskSave()
      && workspaceQuery.state.value.taskId === payload.taskId
    ) ElMessage.error(httpErrorMessage(error, '指标修改保存失败'));
  } finally {
    if (busyRequestId === singleOperationSerial) teamSingleRequestBusy.value = false;
  }
}

async function reconcileGoalSave(taskId: string, manual = false) {
  const pending = pendingGoalSaves.value.get(taskId);
  if (!pending || pending.denied || pending.actorId !== auth.user?.id || workspaceQuery.state.value.taskId !== taskId) return;
  const requestId = ++singleOperationSerial;
  pending.canContinue = false;
  teamSingleRequestBusy.value = true;
  const current = () => requestId === singleOperationSerial && pendingGoalSaves.value.get(taskId) === pending
    && workspaceQuery.state.value.taskId === taskId && auth.user?.id === pending.actorId;
  try {
    const latest = await tasksApi.findOne(taskId);
    if (!current()) return;
    if (latest.id === taskId && latest.managerId !== pending.actorId) {
      pending.denied = true;
      pending.notice = '当前任务审核权限已变化，当前输入已保留。';
      return;
    }
    const { payload } = pending;
    const body = { ...payload.body, expectedUpdatedAt: payload.expectedUpdatedAt };
    if (canContinueIndicatorEditing(payload.before, body, pending.actorId, latest)) {
      pending.canContinue = manual;
      pending.notice = manual ? '服务器仍为原版本及原状态，可继续编辑，保存时仍校验原版本。' : '服务器仍为原版本及原状态，请手动重新核对后再继续编辑。';
      return;
    }
    if (!latest.updatedAt || !matchesIndicatorWrite(payload.before, body, pending.actorId, latest)) {
      pending.notice = `暂不能确认本次结果，${latest.id === taskId ? `服务器状态：${currentIndicatorStatus(latest)}。` : ''}当前输入已保留，请勿重复操作。`;
      return;
    }
    const acknowledgement = goalReviewRef.value?.acknowledgeReconciledTask(latest, payload);
    if (acknowledgement === 'ignored' || !acknowledgement) {
      pending.notice = '服务器目标内容与本次填写一致，但当前编辑页面已变化。请另页核对原任务。';
      return;
    }
    const item = teamPage.value.items.find(row => row.id === taskId);
    if (item) item.updatedAt = latest.updatedAt;
    if (hydratedTeamTask.value?.id === taskId) hydratedTeamTask.value.updatedAt = latest.updatedAt;
    goalSaveNotices.value.set(taskId, `已核对原任务：服务器目标内容与本次填写一致。${currentIndicatorStatus(latest)}。${acknowledgement === 'version-acknowledged' ? '当前另有未保存修改。' : ''}`);
    pendingGoalSaves.value.delete(taskId);
  } catch (error) {
    if (!current()) return;
    const status = (error as { response?: { status?: number } })?.response?.status;
    pending.denied = [401, 403, 404].includes(status ?? 0);
    pending.notice = pending.denied ? '当前任务已不可办理或权限已变化，当前输入已保留。' : '暂时无法核对原任务，当前输入已保留，请勿重复操作。';
  } finally {
    if (requestId === singleOperationSerial) teamSingleRequestBusy.value = false;
  }
}

function continueGoalEditing() {
  const taskId = workspaceQuery.state.value.taskId ?? '';
  const pending = pendingGoalSaves.value.get(taskId);
  if (!pending?.canContinue || pending.denied || pending.actorId !== auth.user?.id || teamBatchBusy.value) return;
  if (!goalReviewRef.value?.resumeUnchangedSave(pending.payload)) {
    pending.canContinue = false;
    pending.notice = '当前编辑页面或版本已变化，请重新核对原任务。';
    return;
  }
  pendingGoalSaves.value.delete(taskId);
  goalSaveNotices.value.set(taskId, '已恢复编辑，尚未重新保存。');
}

async function executeSingleGoalReview(
  task: TeamTaskVersion,
  actionLabel: string,
  submit: () => Promise<BatchReviewResult>,
): Promise<boolean> {
  if (pendingGoalSaves.value.has(task.taskId)) { ElMessage.warning('请先核对目标保存结果，再办理审核。'); return false; }
  const item = teamPage.value.items.find((candidate) => candidate.id === task.taskId)
    ?? (hydratedTeamTask.value?.id === task.taskId ? hydratedTeamTask.value : undefined);
  if (!item || !auth.user?.id || item.managerId !== auth.user.id) {
    ElMessage.warning('无权处理非直属下属的绩效任务');
    return false;
  }
  const requestId = ++singleOperationSerial;
  const contextKey = teamContextKey();
  const labels = batchItemLabels([task]);
  teamSingleRequestBusy.value = true;
  const isCurrentRequest = () => (
    requestId === singleOperationSerial
    && contextKey === teamContextKey()
    && workspaceQuery.state.value.taskId === task.taskId
  );
  try {
    const result = await submit();
    if (!isCurrentRequest()) return false;
    await applyBatchResult(actionLabel, result, labels, contextKey);
    if (result.succeeded.length > 0) await loadGoalReviewTotal();
    if (isCurrentRequest()) await goalReviewRef.value?.reload();
    return result.succeeded.some((item) => item.taskId === task.taskId);
  } catch (error) {
    if (!isCurrentRequest()) return false;
    await handleBatchRequestError(actionLabel, [task], labels, contextKey, error);
    return false;
  } finally {
    if (requestId === singleOperationSerial) teamSingleRequestBusy.value = false;
  }
}

async function approveSingleGoalReview(payload: GoalReviewActionPayload) {
  const task = { taskId: payload.taskId, updatedAt: payload.expectedUpdatedAt };
  await executeSingleGoalReview(
    task,
    '单项通过',
    () => tasksApi.batchApproveIndicators({ tasks: [task] }),
  );
}

async function rejectSingleGoalReview(payload: GoalReviewRejectPayload) {
  const task = { taskId: payload.taskId, updatedAt: payload.expectedUpdatedAt };
  return executeSingleGoalReview(
    task,
    '单项退回',
    () => tasksApi.batchRejectIndicators({ tasks: [task], reason: payload.reason }),
  );
}

function handleManagerEvaluationTaskUpdated(detail: TaskDetail) {
  const mapped = toTeamTaskItem(detail, 'manager-eval');
  const index = teamPage.value.items.findIndex((item) => item.id === detail.id);
  const previousStageState = index >= 0 ? teamPage.value.items[index].stageState : undefined;
  if (index >= 0) teamPage.value.items.splice(index, 1, mapped);
  if (hydratedTeamTask.value?.id === detail.id) hydratedTeamTask.value = mapped;
  if (previousStageState && previousStageState !== mapped.stageState) void loadTeam();
}

function invalidateWorkspaceInitialization() {
  workspaceInitializationSerial++;
  taskWorkspaceReady = false;
  personalRequestSerial++;
  teamRequestSerial++;
  teamDetailRequestSerial++;
  teamStageSummaryRequestSerial++;
}
onBeforeUnmount(invalidateWorkspaceInitialization);

async function initializeWorkspace() {
  if (goalView.value) return;
  const requestId = ++workspaceInitializationSerial;
  const userId = auth.user?.id;
  const canApply = () => requestId === workspaceInitializationSerial && !goalView.value && userId === auth.user?.id;
  await Promise.all([
    loadCycles(canApply),
    isManagerCapable.value ? loadTeamRoster(canApply) : Promise.resolve(),
  ]);
  if (!canApply()) return;
  await normalizeTaskCycle();
  if (!canApply()) return;
  taskWorkspaceReady = true;
  if (activeScope.value === 'team') {
    await Promise.all([
      loadTeam(),
      isManagerCapable.value ? loadList({ silent: true }) : Promise.resolve(),
      loadTeamStageSummaries(),
    ]);
  } else {
    await Promise.all([
      loadList(),
      isManagerCapable.value ? loadTeamStageSummaries() : Promise.resolve(),
    ]);
  }
}
onMounted(() => {
  void loadGoalReviewTotal();
  void initializeWorkspace();
});
watch(goalView, (value) => {
  invalidateWorkspaceInitialization();
  void loadGoalReviewTotal();
  if (!value) void initializeWorkspace();
});

watch(
  () => ({
    scope: activeScope.value,
    stage: workspaceQuery.state.value.stage,
    cycleId: workspaceQuery.state.value.cycleId,
    deptId: workspaceQuery.state.value.deptId,
    employeeId: workspaceQuery.state.value.employeeId,
    stageState: workspaceQuery.state.value.stageState,
    keyword: workspaceQuery.state.value.keyword,
    page: workspaceQuery.state.value.page,
  }),
  async (current, previous) => {
    if (!previous || !taskWorkspaceReady || goalView.value) return;
    const resolved = resolvePerformanceCycle(cycles.value, current.cycleId);
    const canonicalCycleId = resolved.selectedCycle?.id ?? '';
    selectedCycleId.value = canonicalCycleId;
    if (canonicalCycleId && current.cycleId !== canonicalCycleId) {
      await workspaceQuery.update({
        cycleId: canonicalCycleId,
        employeeId: undefined,
        taskId: undefined,
        periodId: undefined,
        page: undefined,
      });
      return;
    }
    await teamListRef.value?.clearSelection();
    teamBatchResult.value = undefined;
    const cycleChanged = current.cycleId !== previous.cycleId;
    if (cycleChanged) list.value = [];
    const summaryFiltersChanged = cycleChanged
      || current.deptId !== previous.deptId
      || current.employeeId !== previous.employeeId;
    if (current.scope === 'team') {
      await Promise.all([
        loadTeam(),
        isManagerCapable.value && cycleChanged
          ? loadList({ silent: true })
          : Promise.resolve(),
        isManagerCapable.value && summaryFiltersChanged
          ? loadTeamStageSummaries()
          : Promise.resolve(),
      ]);
    } else {
      if (previous.scope !== 'mine' || cycleChanged) await loadList();
      if (isManagerCapable.value && summaryFiltersChanged) await loadTeamStageSummaries();
    }
  },
);

watch(
  () => workspaceQuery.state.value.keyword,
  (keyword) => {
    teamKeyword.value = keyword ?? '';
  },
);

watch(
  () => workspaceQuery.state.value.taskId,
  (taskId) => {
    singleOperationSerial += 1;
    teamSingleRequestBusy.value = false;
    if (!taskId) {
      teamDetailRequestSerial += 1;
      hydratedTeamTask.value = undefined;
      teamDetailError.value = '';
      teamDetailLoading.value = false;
      return;
    }
    if (
      activeScope.value === 'team'
      && !teamLoading.value
      && !teamPage.value.items.some((item) => item.id === taskId)
    ) {
      void hydrateSelectedTeamTask(teamPage.value);
    }
  },
);
</script>

<template>
  <div class="performance-task-page">
  <PerformanceTaskNavigation :active="goalView || 'tasks'" :can-monitor="canMonitor" :can-see-changes="canSeeChanges"
    :review-total="goalReviewTotal" :review-error="goalReviewError" />
  <div class="performance-task-page__body">
  <GoalPlanList v-if="goalView" :key="goalView" :scope="goalView" :allowed="goalView !== 'monitor' || canMonitor" @refreshed="onGoalPlansRefreshed"/>
  <PerformanceWorkspace v-else
    title="绩效待办"
    active-section="tasks"
    :sections="allowedPerformanceSections"
    :show-header="!isTeamTaskWorkspace"
    :show-navigation="!isTeamTaskWorkspace"
    :show-context="!isTeamTaskWorkspace"
  >
    <template #toolbar>
      <label class="task-cycle-toolbar">
        <span>考核周期</span>
        <el-select
          :model-value="selectedCycleId"
          :data-testid="activeScope === 'team' ? 'team-cycle-filter' : 'task-cycle-filter'"
          aria-label="考核周期"
          :placeholder="cycles.length ? '选择考核周期' : '暂无考核周期'"
          :disabled="cycles.length === 0"
          @change="onCycleChange"
        >
          <el-option v-for="cycle in cycles" :key="cycle.id" :label="formatPerformanceCycleOption(cycle)" :value="cycle.id" />
        </el-select>
      </label>
    </template>
    <template #context>
      <PerformanceContextPanel v-if="isManagerCapable" title="绩效阶段">
        <div data-testid="manager-task-navigation" class="task-context">
          <div
            class="task-context__group manager-task-group"
            data-testid="manager-personal-task-group"
          >
            <div class="task-context__label">
              <el-icon><UserFilled /></el-icon>
              <span>我的绩效待办</span>
            </div>

            <div class="task-stage-list">
              <button
                v-for="stage in taskStages"
                :key="stage.key"
                type="button"
                class="task-stage-item"
                :class="{ 'is-active': activeScope === 'mine' && selectedStage === stage.key }"
                :data-testid="`task-stage-${stage.key}`"
                :aria-pressed="activeScope === 'mine' && selectedStage === stage.key"
                @click="selectManagerPersonalStage(stage.key)"
              >
                <span>{{ stage.label }}</span>
                <span
                  class="task-stage-item__state"
                  :class="`is-${stageState(stage.key)}`"
                >
                  {{ stageStateLabel(stageState(stage.key)) }}
                </span>
              </button>
            </div>
          </div>

          <div
            class="task-context__group manager-task-group"
            data-testid="manager-team-task-group"
          >
            <div class="task-context__label">
              <el-icon><DocumentChecked /></el-icon>
              <span>直属下属的绩效待办</span>
            </div>
            <div class="task-stage-list">
              <button
                v-for="stage in teamStageTabs"
                :key="stage.key"
                type="button"
                class="task-stage-item"
                :class="{
                  'is-active': activeScope === 'team'
                    && workspaceQuery.state.value.stage === stage.key,
                }"
                :data-testid="`manager-team-stage-${stage.key}`"
                :aria-pressed="activeScope === 'team'
                  && workspaceQuery.state.value.stage === stage.key"
                @click="selectManagerTeamStage(stage.key)"
              >
                <span>{{ stage.label }}</span>
                <span
                  class="task-stage-item__state"
                  :class="`is-${teamStageSummary(stage.key).tone}`"
                >
                  {{ teamStageSummary(stage.key).label }}
                </span>
              </button>
            </div>
          </div>
        </div>
      </PerformanceContextPanel>

      <PerformanceContextPanel v-else title="绩效阶段">
        <div data-testid="task-context" class="task-context">
          <div class="task-context__group">
            <div class="task-context__label">
              <el-icon><UserFilled /></el-icon>
              <span>我的绩效待办</span>
            </div>

            <div class="task-stage-list">
              <button
                v-for="stage in taskStages"
                :key="stage.key"
                type="button"
                class="task-stage-item"
                :class="{ 'is-active': selectedStage === stage.key }"
                :data-testid="`task-stage-${stage.key}`"
                :aria-pressed="selectedStage === stage.key"
                @click="selectStage(stage.key)"
              >
                <span>{{ stage.label }}</span>
                <span
                  class="task-stage-item__state"
                  :class="`is-${stageState(stage.key)}`"
                >
                  {{ stageStateLabel(stageState(stage.key)) }}
                </span>
              </button>
            </div>
          </div>
        </div>
      </PerformanceContextPanel>
    </template>

    <el-alert v-if="goalReviewError && !isTeamTaskWorkspace" title="目标审核数量暂不可用" type="warning" :closable="false" show-icon>
      <el-button link type="primary" :loading="goalReviewLoading" @click="() => loadGoalReviewTotal()">重新读取</el-button>
      <el-button link type="primary" @click="router.push('/tasks?goalView=review')">打开待审目标</el-button>
    </el-alert>
    <section
      v-if="(goalReviewTotal ?? 0) > 0 && !isTeamTaskWorkspace"
      class="goal-review-notice"
      data-testid="goal-review-notice"
      aria-label="目标审核待办提醒"
    >
      <div>
        <strong>{{ goalReviewTotal }} 条目标审核待办</strong>
        <span>这些目标计划已明确分配给你，请进入目标审核办理。</span>
      </div>
      <el-button type="primary" plain @click="router.push('/tasks?goalView=review')">
        查看待审目标
      </el-button>
    </section>

    <TeamTaskWorkspaceShell
      v-if="isTeamTaskWorkspace"
      :stage="workspaceQuery.state.value.stage"
      :members="workspaceMembers"
      :task="selectedTeamTask"
      :loading="teamMemberLoading"
      :error="teamMemberError"
      @back="closeTeamTaskWorkspace"
      @retry="loadTeam"
      @member-selected="switchTeamTask"
    >
      <GoalReviewWorkspace
        v-if="workspaceQuery.state.value.stage === 'goal-review' && selectedTeamTask"
        ref="goalReviewRef"
        :task-id="workspaceQuery.state.value.taskId || ''"
        :departments="teamPage.facets.departments"
        :users="teamPage.facets.employees"
        :busy="teamBatchBusy"
        :write-blocked="!!selectedPendingGoal"
        :write-notice="selectedGoalNotice"
        :can-reconcile="!!selectedPendingGoal && !selectedPendingGoal.denied && selectedPendingGoal.actorId === auth.user?.id"
        :can-continue="!!selectedPendingGoal?.canContinue && !selectedPendingGoal.denied && selectedPendingGoal.actorId === auth.user?.id"
        @reconcile="reconcileGoalSave(workspaceQuery.state.value.taskId || '', true)"
        @continue-editing="continueGoalEditing"
        @save="saveSingleGoalReview"
        @approve="approveSingleGoalReview"
        :reject-action="rejectSingleGoalReview"
      />
      <FinalGradeView
        v-else-if="workspaceQuery.state.value.stage === 'manager-eval' && selectedTeamTask && !workspaceQuery.state.value.periodId && ['completed', 'no_result'].includes(selectedTeamTask.periodReview?.status || '')"
        :task-id="selectedTeamTask.id"
        embedded
        @submitted="loadTeam"
      />
      <ManagerPeriodReviewWorkspace
        v-else-if="workspaceQuery.state.value.stage === 'manager-eval' && selectedTeamTask && selectedManagerPeriodId"
        :period-id="selectedManagerPeriodId"
        :task-id="selectedTeamTask.id"
        @submitted="loadTeam"
        @returned="loadTeam"
      />
      <ManagerEvaluationWorkspace
        v-else-if="workspaceQuery.state.value.stage === 'manager-eval' && selectedTeamTask"
        :task-id="workspaceQuery.state.value.taskId || ''"
        @task-updated="handleManagerEvaluationTaskUpdated"
      />
    </TeamTaskWorkspaceShell>

    <div v-else-if="activeScope === 'mine'" class="task-list personal-task-surface">
      <h2 class="personal-task-surface__title">{{ selectedStageLabel }}</h2>

      <section data-testid="task-surface" v-loading="loading">
        <el-alert v-if="personalError && !loading" :title="personalError" type="error" :closable="false" show-icon data-testid="personal-task-error">
          <el-button link type="primary" @click="loadList()">重试读取</el-button>
        </el-alert>
        <article
          v-if="personalTask && !personalError"
          class="personal-task-card"
          data-testid="personal-task-card"
          @click="goDetail(personalTask)"
        >
          <div class="personal-task-card__identity">
            <span class="personal-task-card__icon" aria-hidden="true">
              <el-icon><DocumentChecked /></el-icon>
            </span>
            <div>
              <strong>{{ selectedStageLabel }}</strong>
              <el-tag v-if="personalTask.isExempt" type="info" size="small">已豁免</el-tag>
            </div>
          </div>

          <span
            class="personal-task-card__state"
            :class="`is-${stageState(selectedStage)}`"
          >
            {{ personalTask.isExempt
              ? '已豁免'
              : stageStateLabel(stageState(selectedStage)) }}
          </span>

          <el-button
            type="primary"
            data-testid="personal-task-detail"
            @click.stop="goDetail(personalTask)"
          >
            查看详情
          </el-button>
        </article>

        <div v-else-if="!loading && !personalError" class="empty-wrap">
          <EmptyState description="暂无绩效任务。请等待HR发起考核周期后再查看。" />
        </div>
      </section>
    </div>

    <div v-else class="team-workspace">
      <header class="team-workspace__header">
        <div>
          <span>绩效环节</span>
          <h2>{{ workspaceQuery.state.value.stage === 'goal-review' ? '目标审核' : '直属上级评分' }}</h2>
        </div>
        <span>待办人：直属下属</span>
      </header>

      <section
        class="team-workspace__filters"
        data-testid="team-workspace-filters"
        aria-label="团队任务筛选"
      >
        <div class="team-count-tabs team-count-tabs--workspace" aria-label="处理状态">
          <button
            v-for="item in teamCountTabs"
            :key="item.testId"
            type="button"
            :data-testid="`team-count-${item.testId}`"
            :class="{ 'is-active': workspaceQuery.state.value.stageState === item.key }"
            :aria-pressed="workspaceQuery.state.value.stageState === item.key"
            @click="setTeamStageState(item.key)"
          >
            <span>{{ item.label }}</span>
            <strong>{{ item.count }}</strong>
          </button>
        </div>

        <div class="team-toolbar">
          <label class="team-search-control">
            <el-input
              v-model="teamKeyword"
              data-testid="team-keyword-filter"
              aria-label="搜索姓名或工号"
              clearable
              placeholder="搜索姓名或工号"
              @clear="applyTeamSearch"
              @keyup.enter="applyTeamSearch"
            >
              <template #prefix><el-icon><Search /></el-icon></template>
            </el-input>
          </label>
          <label class="team-filter-control">
            <el-select
              data-testid="team-department-filter"
              aria-label="部门"
              :model-value="workspaceQuery.state.value.deptId || ''"
              placeholder="全部部门"
              clearable
              filterable
              @change="setTeamDepartment"
            >
              <el-option label="全部部门" value="" />
              <el-option
                v-for="department in teamPage.facets.departments"
                :key="department.id"
                :label="department.name"
                :value="department.id"
              />
            </el-select>
          </label>
          <label class="team-filter-control">
            <el-select
              data-testid="team-employee-filter"
              aria-label="员工"
              :model-value="workspaceQuery.state.value.employeeId || ''"
              placeholder="全部员工"
              clearable
              filterable
              @change="setTeamEmployee"
            >
              <el-option label="全部员工" value="" />
              <el-option
                v-for="employee in teamEmployeeOptions"
                :key="employee.id"
                :label="employee.employeeNo ? `${employee.name} · ${employee.employeeNo}` : employee.name"
                :value="employee.id"
              />
            </el-select>
          </label>
          <el-tooltip content="重置筛选" placement="top">
            <el-button
              class="team-toolbar__reset"
              :icon="RefreshLeft"
              aria-label="重置筛选"
              @click="resetTeamFilters"
            />
          </el-tooltip>
        </div>
      </section>

      <el-alert
        v-if="teamError"
        class="team-error"
        :title="teamError"
        type="error"
        show-icon
        :closable="false"
      >
        <template #default>
          <el-button size="small" @click="loadTeam()">重试</el-button>
        </template>
      </el-alert>

      <section
        v-if="teamBatchResult"
        class="team-batch-result"
        :class="`is-${teamBatchResult.level}`"
        data-testid="team-batch-result"
        :aria-label="`${teamBatchResult.actionLabel}结果`"
      >
        <header>
          <strong>{{ teamBatchResult.actionLabel }}结果</strong>
          <span>
            <template v-if="teamBatchResult.succeeded.length">
              成功 {{ teamBatchResult.succeeded.length }} 项<span v-if="teamBatchResult.failed.length">，</span>
            </template>
            <template v-if="teamBatchResult.failed.length">失败 {{ teamBatchResult.failed.length }} 项</template>
          </span>
        </header>
        <p v-if="teamBatchResult.requestError" class="team-batch-result__request-error">
          {{ teamBatchResult.requestError }}
        </p>
        <div class="team-batch-result__groups">
          <div
            v-if="teamBatchResult.succeeded.length"
            class="team-batch-result__group is-succeeded"
            data-testid="team-batch-succeeded"
          >
            <strong>成功</strong>
            <span v-for="item in teamBatchResult.succeeded" :key="item.taskId">{{ item.label }}</span>
          </div>
          <div
            v-if="teamBatchResult.failed.length"
            class="team-batch-result__group is-failed"
            data-testid="team-batch-failed"
          >
            <strong>失败</strong>
            <span v-for="item in teamBatchResult.failed" :key="item.taskId">
              {{ item.label }}<template v-if="item.reason">：{{ item.reason }}</template>
            </span>
          </div>
        </div>
      </section>

      <div class="team-layout">
        <TeamTaskList
          ref="teamListRef"
          :items="teamPage.items"
          :roster="filteredTeamRoster"
          :has-cycle="Boolean(selectedCycleId)"
          :total="teamPage.total"
          :page="teamPage.page"
          :page-size="teamPage.pageSize"
          :stage="workspaceQuery.state.value.stage"
          :stage-state="workspaceQuery.state.value.stageState"
          :selected-task-id="workspaceQuery.state.value.taskId"
          :loading="teamLoading"
          :error="Boolean(teamError)"
          :batch-busy="teamBatchBusy"
          :current-manager-id="auth.user?.id"
          @task-selected="selectTeamTask"
          @batch-approve="approveTeamTasks"
          @batch-reject="rejectTeamTasks"
          @page-change="changeTeamPage"
        />

      </div>
    </div>
  </PerformanceWorkspace>
  </div>
  </div>
</template>

<style scoped>
.task-list {
  min-width: 0;
  min-height: 100%;
  padding: 16px;
}

.task-context {
  min-width: 0;
}

.task-context__label {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 9px;
  color: #4d576b;
  font-size: 13px;
  font-weight: 650;
}

.task-context__group {
  padding: 14px 0 0;
}

.task-stage-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.task-stage-item {
  width: 100%;
  min-height: 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  color: #30384b;
  background: transparent;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.task-stage-item:hover {
  background: #f2f6fc;
}

.task-stage-item.is-active {
  color: #155cc3;
  background: #e6f2ff;
}

.task-stage-item__count,
.task-stage-item__state {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 4px;
  color: #727c8f;
  background: #f0f2f5;
  font-size: 11px;
}

.task-stage-item__state.is-pending {
  color: #ad6800;
  background: #fff1d6;
}

.task-stage-item__state.is-progress {
  color: #155cc3;
  background: #e6f2ff;
}

.task-stage-item__state.is-mixed {
  color: #155cc3;
  background: #e6f2ff;
}

.task-stage-item__state.is-completed {
  color: #237804;
  background: #e8f7df;
}

.personal-task-surface {
  min-height: 500px;
}

.personal-task-surface__title {
  margin: 0 0 12px;
  color: #20283a;
  font-size: 20px;
  font-weight: 700;
}

.personal-task-card {
  min-height: 72px;
  display: grid;
  grid-template-columns: minmax(220px, 1fr) minmax(120px, 0.65fr) auto;
  align-items: center;
  gap: 20px;
  padding: 14px 18px;
  border: 1px solid #e2e6ed;
  border-radius: 10px;
  background: #fff;
  cursor: pointer;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}

.personal-task-card:hover {
  border-color: #9fc8ff;
  box-shadow: 0 4px 14px rgba(30, 102, 204, 0.09);
}

.personal-task-card__identity {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
}

.personal-task-card__identity > div {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.personal-task-card__identity strong {
  color: #25324a;
  font-size: 15px;
  font-weight: 650;
}

.personal-task-card__icon {
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  color: #2775df;
  background: #eaf3ff;
  font-size: 20px;
}

.personal-task-card__state {
  justify-self: center;
  color: #7b8495;
  font-size: 13px;
}

.personal-task-card__state.is-pending {
  color: #d46b08;
}

.personal-task-card__state.is-progress {
  color: #155cc3;
}

.personal-task-card__state.is-completed {
  color: #389e0d;
}

.team-count-tabs button {
  border: 0;
  color: #596376;
  background: transparent;
  font-size: 12px;
  cursor: pointer;
}

.manager-task-group + .manager-task-group {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid #edf0f4;
}

.team-count-tabs {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.team-count-tabs--workspace {
  flex-flow: row wrap;
  gap: 8px;
}

.team-count-tabs button {
  min-height: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px;
  border-radius: 5px;
  text-align: left;
}

.team-count-tabs--workspace button {
  min-width: 96px;
  border: 1px solid #e2e6ed;
  background: #f7f9fc;
}

.team-count-tabs button:hover {
  background: #f2f6fc;
}

.team-count-tabs button.is-active {
  color: #155cc3;
  background: #e8f2ff;
  font-weight: 650;
}

.team-count-tabs strong {
  min-width: 24px;
  padding: 2px 6px;
  border-radius: 4px;
  color: #70798a;
  background: #edf0f4;
  font-size: 11px;
  text-align: center;
}

.team-count-tabs button.is-active strong {
  color: #155cc3;
  background: #fff;
}

.team-workspace {
  min-width: 0;
  min-height: 100%;
  padding: 12px;
  container-type: inline-size;
}

.team-workspace__header {
  min-height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 4px;
  padding: 4px 2px 8px;
}

.team-workspace__header > div {
  min-width: 0;
}

.team-workspace__header h2 {
  margin: 3px 0 0;
  color: #20283a;
  font-size: 18px;
}

.team-workspace__header span {
  color: #70798a;
  font-size: 12px;
}

.team-workspace__filters {
  margin-bottom: 8px;
  padding: 10px 12px;
  border: 1px solid #e7ebf2;
  border-radius: 8px;
  background: #f8fafc;
}

.team-toolbar {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) minmax(150px, 180px) minmax(170px, 200px) 32px;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid #edf0f4;
}

.team-filter-control,
.team-search-control {
  min-width: 0;
  width: 100%;
}

.team-search-control :deep(.el-input),
.team-toolbar .team-filter-control :deep(.el-select) {
  width: 100%;
}

.team-toolbar :deep(.el-input__wrapper),
.team-toolbar :deep(.el-select__wrapper) {
  background: #fff;
}

.team-toolbar__reset {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  justify-self: end;
  margin: 0;
  padding: 0;
}

.team-error {
  margin-bottom: 10px;
}

.team-batch-result {
  margin-bottom: 10px;
  padding: 10px 12px;
  border: 1px solid #d9dfe8;
  border-left-width: 3px;
  border-radius: 7px;
  background: #fff;
}

.team-batch-result.is-success {
  border-left-color: #389e0d;
}

.team-batch-result.is-warning {
  border-left-color: #d48806;
}

.team-batch-result.is-error {
  border-left-color: #cf1322;
}

.team-batch-result header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: #30384b;
  font-size: 13px;
}

.team-batch-result__request-error {
  margin: 8px 0 0;
  color: #a8071a;
  font-size: 12px;
}

.team-batch-result__groups {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 8px;
}

.team-batch-result__group {
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 5px 10px;
  padding: 7px 9px;
  border-radius: 5px;
  font-size: 12px;
}

.team-batch-result__group.is-succeeded {
  color: #237804;
  background: #f0f9eb;
}

.team-batch-result__group.is-failed {
  color: #a8071a;
  background: #fff1f0;
}

.team-layout {
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  align-items: stretch;
}

@container (max-width: 760px) {
  .team-toolbar {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 32px;
  }

  .team-search-control {
    grid-column: 1 / -1;
  }
}

@container (max-width: 520px) {
  .team-toolbar {
    grid-template-columns: minmax(0, 1fr) 32px;
  }

  .team-toolbar .team-filter-control {
    grid-column: 1 / -1;
  }

  .team-toolbar__reset {
    grid-column: 2;
  }
}

.empty-wrap {
  padding: 32px 0;
}

@media (max-width: 768px) {
  .task-list {
    min-height: auto;
    padding: 10px;
  }

  .task-stage-list {
    flex-direction: row;
    overflow-x: auto;
  }

  .task-stage-item {
    width: 168px;
    min-width: 168px;
  }

  .personal-task-surface {
    min-height: 420px;
  }

  .personal-task-surface__title {
    font-size: 16px;
  }

  .personal-task-card {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px 12px;
    padding: 12px;
  }

  .personal-task-card__state {
    grid-column: 1;
    justify-self: start;
    margin-left: 48px;
  }

  .personal-task-card > .el-button {
    grid-column: 2;
    grid-row: 1 / 3;
  }

  .team-count-tabs {
    flex-flow: row wrap;
  }

  .team-count-tabs button {
    min-width: 108px;
    flex: 1;
  }

  .team-workspace {
    min-height: auto;
    padding: 10px;
  }

  .team-workspace__header {
    align-items: flex-start;
    flex-direction: column;
    gap: 4px;
  }

  .team-batch-result__groups {
    grid-template-columns: minmax(0, 1fr);
  }

}
</style>

<style scoped>
.performance-task-page { display:flex; flex-direction:column; width:100%; height:100%; min-width:0; min-height:0; }
.performance-task-page__body { flex:1; min-width:0; min-height:0; overflow:auto; }

.task-cycle-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #4d576b;
  font-size: 13px;
  white-space: nowrap;
}

.task-cycle-toolbar :deep(.el-select) { width: min(340px, 32vw); }

@media (max-width: 768px) {
  .task-cycle-toolbar span { display: none; }
  .task-cycle-toolbar :deep(.el-select) { width: 180px; }
}

.goal-review-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 12px;
  padding: 12px 14px;
  border: 1px solid #cdddf8;
  border-radius: 8px;
  background: #f2f7ff;
}

.goal-review-notice > div {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.goal-review-notice strong {
  color: #20283a;
  font-size: 14px;
}

.goal-review-notice span {
  color: #68748a;
  font-size: 12px;
}

@media (max-width: 768px) {
  .goal-review-notice {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
