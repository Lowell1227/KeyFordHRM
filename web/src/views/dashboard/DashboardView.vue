<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ArrowRight } from '@element-plus/icons-vue';
import { cyclesApi } from '@/api/cycles.api';
import { reportsApi } from '@/api/reports.api';
import { useAuthStore } from '@/stores/auth.store';
import { hasModuleCapability } from '@/utils/module-permissions';
import { buildNavigation } from '@/router/navigation';
import { routes } from '@/router/routes';
import ChartCard from '@/components/common/ChartCard.vue';
import DashboardTaskEntries from './DashboardTaskEntries.vue';
import DashboardRecruitment from './DashboardRecruitment.vue';
import DashboardSection from './DashboardSection.vue';
import DashboardOperationRows from './DashboardOperationRows.vue';
import { workbenchApi, type OperationsSummary, type OperationGroup } from '@/api/workbench.api';
import { useVisibleRefresh } from '@/composables/useVisibleRefresh';
import { getGradeLabel, getGradeStyle } from '@/utils/grade';
import { resolvePerformanceCycle } from '@/utils/performance-cycle';
import { useReportRead } from '../reports/useReportRead';
import ReportReadError from '../reports/ReportReadError.vue';
import type { AssessmentCycle, ReportSummary } from '@/types/api.types';
import type { PerfGrade } from '@/types/enums';

const auth = useAuthStore();
const router = useRouter();
type OperationKey = 'performance' | 'personnel' | 'payroll';
const operations = ref<OperationsSummary['groups'] | null>(null);
const operationsLoading = ref(false), operationsError = ref('');
let operationSerial = 0;
const operationLabels = { personnel: '人事事项', payroll: '薪酬事项' } as const;
type PersonnelReturn = { userId: string; page: number; queue: 'actionable' | 'attention'; index: number };
function personnelReturn(): PersonnelReturn | null {
  if (typeof window === 'undefined') return null;
  const saved = window.history?.state?.personnelReturn;
  if (!saved || saved.userId !== auth.user?.id || !Number.isSafeInteger(saved.page) || saved.page < 1
    || !['actionable', 'attention'].includes(saved.queue) || !Number.isInteger(saved.index) || saved.index < 0) return null;
  return saved;
}
async function focusReturnedQueue(saved: PersonnelReturn, serial: number) {
  await nextTick();
  if (operationSerial !== serial || auth.user?.id !== saved.userId) return;
  window.history.replaceState({ ...window.history.state, personnelReturn: null }, '');
  const section = document.getElementById('workbench-personnel');
  if (!section) return;
  const rows = section.querySelectorAll<HTMLButtonElement>(`[data-queue="${saved.queue}"] .workbench-row`);
  const target = rows[Math.min(saved.index, rows.length - 1)]
    ?? section.closest('section')?.querySelector<HTMLButtonElement>('.workbench-section__toggle');
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'center' });
}
function operationCount(group?: OperationGroup | null): number | null {
  if (operationsError.value || !group || group.status === 'error' || group.actionable.total === null || group.attention.total === null) return null;
  return group.actionable.total + group.attention.total;
}
async function loadOperations(page?: number, only?: OperationKey) {
  const serial = ++operationSerial, userId = auth.user?.id;
  if (!userId || auth.user?.isAssessorOnly) { operations.value = null; operationsLoading.value = false; return; }
  const keys: OperationKey[] = only && operations.value ? [only] : ['performance', 'personnel', 'payroll'];
  const pages = Object.fromEntries(keys.map(key => [key, page ?? operations.value?.[key]?.actionable?.page ?? 1]));
  const saved = !operations.value && !page ? personnelReturn() : null;
  if (saved) pages.personnel = saved.page;
  operationsLoading.value = true; operationsError.value = '';
  try {
    // Share equal-page reads without resetting independently paged sections.
    const reads = await Promise.all([...new Set(keys.map(key => pages[key] as number))].map(async currentPage =>
      [currentPage, (await workbenchApi.operations(currentPage)).groups] as const));
    if (serial !== operationSerial || userId !== auth.user?.id) return;
    const byPage = new Map(reads), groups = { ...reads[0]![1], ...operations.value };
    for (const key of keys) Object.assign(groups, { [key]: byPage.get(pages[key])![key] });
    if (saved && groups.personnel?.status === 'ready') {
      const queue = groups.personnel[saved.queue];
      const lastPage = Math.max(1, Math.ceil((queue.total ?? 0) / queue.pageSize));
      if (saved.page > lastPage) {
        const last = byPage.get(lastPage) ?? (await workbenchApi.operations(lastPage)).groups;
        if (serial !== operationSerial || userId !== auth.user?.id) return;
        groups.personnel = last.personnel;
      }
    }
    operations.value = groups;
    if (saved && groups.personnel?.status === 'ready') void focusReturnedQueue(saved, serial);
  } catch (error) {
    if (serial === operationSerial && userId === auth.user?.id) {
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (status === 401 || status === 403) operations.value = null;
      operationsError.value = '办理事项暂时无法读取，请重试';
    }
  } finally { if (serial === operationSerial) operationsLoading.value = false; }
}
watch(() => [auth.user?.id, auth.user?.sysRole, JSON.stringify(auth.user?.hrCapabilities)], () => {
  ++operationSerial; operations.value = null; void loadOperations();
}, { immediate: true });
useVisibleRefresh({ intervalMs: 0, enabled: () => Boolean(auth.user) && !auth.user?.isAssessorOnly,
  refresh: () => loadOperations() });
onBeforeUnmount(() => { ++operationSerial; });

const canViewReports = computed(() => Boolean(auth.user?.businessCapabilities?.canViewReports));
const canOpenManagementTask = computed(() => Boolean(
  canViewReports.value
));
const isEmployee = computed(() => !canOpenManagementTask.value && !auth.canAccessAdmin);
const GRADES: PerfGrade[] = ['A', 'B', 'C', 'D'];

const selectedCycle = ref<AssessmentCycle | null>(null);
const selectedCycleId = computed(() => selectedCycle.value?.id);
const summary = ref<ReportSummary | null>(null);
const cycleRead = useReportRead('公示周期', selectedCycle, null);
const summaryRead = useReportRead('公示结果', summary, null);

function openTask(taskId: string) {
  void router.push({ name: 'TaskDetail', params: { id: taskId }, query: { cycleId: selectedCycleId.value, returnTo: '/tasks' } });
}

const summaryItems = computed(() => summary.value?.items ?? []);

const gradeCounts = computed<Record<PerfGrade, number>>(() => {
  const counts: Record<PerfGrade, number> = { A: 0, B: 0, C: 0, D: 0 };
  if (!summary.value) return counts;
  for (const grade of GRADES) {
    counts[grade] = summary.value.stats.grades[grade]?.count ?? 0;
  }
  return counts;
});

const totalCount = computed(() => summary.value?.stats.total ?? summaryItems.value.length);
const resultedCount = computed(() =>
  summary.value?.stats.resulted
  ?? GRADES.reduce((total, grade) => total + gradeCounts.value[grade], 0),
);
const pendingCount = computed(() =>
  summary.value?.stats.pending ?? Math.max(0, totalCount.value - resultedCount.value),
);
const qualifiedCount = computed(() =>
  summary.value?.stats.qualified
  ?? gradeCounts.value.A + gradeCounts.value.B + gradeCounts.value.C,
);
const qualifiedRate = computed(() =>
  summary.value?.stats.qualifiedRate
  ?? (resultedCount.value === 0 ? 0 : qualifiedCount.value / resultedCount.value),
);
const canOpenReports = canViewReports;

function formatPercent(value: number): number {
  return Number((value * 100).toFixed(1));
}

interface DashboardQuickAction {
  label: string;
  description: string;
  path: string;
}

const roleQuickActions = computed<DashboardQuickAction[]>(() => {
  if (!auth.user) return [];
  const permittedPaths = new Set(buildNavigation(routes, auth.user)
    .flatMap(module => module.groups.flatMap(group => group.items.map(item => item.path))));
  const actions: DashboardQuickAction[] = [
    { label: '员工档案', description: '查询和维护人员档案', path: '/users' },
    { label: '入离职', description: '办理人员入职与离职', path: '/entry-exit' },
    { label: '人才库', description: '候选人资料与跟进', path: '/talents' },
    { label: '简历接收', description: '核对简历并确认入库', path: '/recruitment/intakes' },
    { label: '应聘与面试', description: '跟进应聘和面试安排', path: '/talent-interviews' },
    { label: '招聘需求', description: '查看和办理招聘需求', path: '/recruitment/demands' },
    { label: '录用确认', description: '独立确认录用申请', path: '/talent-hiring' },
    { label: '月度工资', description: '准备资料、核对总表并跟进本月工资', path: '/payroll/monthly' },
    { label: '工资资料', description: '维护工资规则与标准', path: '/payroll/standards' },
    { label: '社保、公积金与个税', description: '维护个人缴费、个税和累计依据', path: '/payroll/deductions' },
    { label: '资料审核', description: '提交和审核工资资料', path: '/payroll/parameter-reviews' },
    { label: '考勤核对', description: '核对考勤异常并办理封账', path: '/payroll/attendance' },
    { label: '工资计算记录', description: '查看工资计算版本和办理记录', path: '/payroll/batches' },
    { label: '工资审批', description: '复核和审批工资批次', path: '/payroll/approvals' },
    { label: '工资与付款记录', description: '下载批准的工资表、查看并登记实际付款', path: '/payroll/results' },
    { label: '周期与计划', description: '发起周期、检查节点与参与范围', path: '/cycles' },
    { label: '绩效校准', description: '核对等级分布并完成校准', path: '/calibration' },
    { label: '结果公示', description: '确认审批状态并公示结果', path: '/publish' },
    { label: '申诉记录', description: '记录和查询员工绩效申诉', path: '/appeals' },
    { label: '结果审批', description: '处理待审批的绩效结果', path: '/approval' },
    { label: '报表分析', description: '查看分管范围结果与重点关注', path: '/reports' },
  ].filter(action => permittedPaths.has(action.path));
  if (hasModuleCapability(auth.user, 'employee_archive_review')) {
    actions.push({ label: '待我审核', description: '人员资料与入离职申请', path: '/entry-exit?tab=reviews' });
  }
  return actions;
});

const tableRows = computed(() =>
  summaryItems.value.map((item) => ({
    ...item,
    taskId: item.taskId ?? null,
    avatar: item.employeeName.slice(0, 1) || '员',
    cycle: selectedCycle.value?.name ?? '-',
  })),
);
const previewRows = computed(() => tableRows.value.slice(0, 5));

function openReports() {
  void router.push({ path: '/reports', query: selectedCycleId.value ? { cycleId: selectedCycleId.value } : {} });
}

function openRoute(path: string) {
  void router.push(path);
}

function displayScore(score: number | null): string {
  return score == null ? '-' : `${score.toFixed(2)}分`;
}

function displayGrade(grade: PerfGrade | null): string {
  return grade ? getGradeLabel(grade) : '-';
}

function pickDefaultCycle(items: AssessmentCycle[]): AssessmentCycle | undefined {
  const resultStatuses = ['published', 'appeal', 'closed'];
  const eligibleCycles = items.filter((cycle) => resultStatuses.includes(cycle.status));
  return resolvePerformanceCycle(eligibleCycles).selectedCycle ?? undefined;
}

function loadSummary() {
  const id = selectedCycleId.value;
  if (id && canViewReports.value) void summaryRead.load(() => reportsApi.getCycleSummary(id));
}

async function loadDashboardData() {
  summaryRead.clear();
  if (!canViewReports.value) return cycleRead.clear();
  const userId = auth.user?.id;
  const token = auth.token;
  const loaded = await cycleRead.load(async () => {
    // Keep the original first-page choice. Only look further if none qualify.
    const seen = new Set<string>();
    const pageSize = 50;
    let limit = 1;
    for (let page = 1; page <= limit; page++) {
      if (userId !== auth.user?.id || token !== auth.token || !canViewReports.value) return null;
      const { items, total } = await cyclesApi.findAll({ page, pageSize });
      if (!Number.isSafeInteger(total) || total < 0) throw new Error('Invalid cycle count');
      if (page === 1) limit = Math.ceil(total / pageSize);
      for (const item of items) {
        if (seen.has(item.id)) throw new Error('Inconsistent cycle pages');
        seen.add(item.id);
      }
      const cycle = pickDefaultCycle(items);
      if (cycle) return cycle;
      if (seen.size === total) return null;
      if (!items.length || page === limit || seen.size > total) throw new Error('Incomplete cycle list');
    }
    return null;
  });
  if (loaded) loadSummary();
}

watch(
  [canViewReports, () => auth.user?.id, () => auth.token],
  loadDashboardData,
  { immediate: true },
);

function avatarColor(name: string): string {
  const colors = ['#2a9d8f', '#457b9d', '#e76f51', '#7b2cbf', '#f4a261'];
  let sum = 0;
  for (const ch of name) sum += ch.charCodeAt(0);
  return colors[sum % colors.length];
}
</script>

<template>
  <div class="dashboard">
    <section v-if="roleQuickActions.length" class="quick-actions" data-testid="dashboard-quick-actions">
      <header class="quick-actions__header"><h2>常用工作入口</h2></header>
      <div class="quick-actions__grid">
        <button v-for="action in roleQuickActions" :key="action.path" class="quick-action" type="button"
          :aria-label="action.label" @click="openRoute(action.path)">
          <span class="quick-action__label">{{ action.label }}</span>
          <span class="quick-action__description">{{ action.description }}</span>
          <span class="quick-action__link">进入 <el-icon aria-hidden="true"><ArrowRight /></el-icon></span>
        </button>
      </div>
    </section>
    <template v-if="isEmployee">
      <section class="employee-hero">
        <div>
          <h2>{{ auth.user?.name || '员工' }}，你好</h2>
          <p>继续处理当前待办。</p>
        </div>
      </section>
    </template>

    <div class="dashboard-work">
      <DashboardTaskEntries @refresh="() => loadOperations(undefined, 'performance')" :extra-count="operations?.performance ? operationCount(operations.performance) : 0"
        :extra-loading="operationsLoading" :extra-error="operations?.performance?.error?.message || operationsError">
        <DashboardOperationRows v-if="operations?.performance?.visible" :group="operations.performance" :loading="operationsLoading" @page="page => loadOperations(page, 'performance')"/>
      </DashboardTaskEntries>
      <DashboardRecruitment />
      <template v-for="(title, key) in operationLabels" :key="key">
        <DashboardSection v-if="operations?.[key]?.visible" :section-id="key" :title="title"
          :count="operationCount(operations[key])" :loading="operationsLoading" :error="operations[key]?.error?.message || operationsError" @refresh="() => loadOperations(undefined, key)">
          <DashboardOperationRows :group="operations[key] ?? null" :loading="operationsLoading" @page="page => loadOperations(page, key)"/>
        </DashboardSection>
      </template>
      <div v-if="operationsError && !operations" role="alert" class="dashboard-work__error">{{ operationsError }} <el-button link type="primary" @click="() => loadOperations()">重试</el-button></div>
    </div>

    <div v-if="canViewReports" class="dashboard-admin">
      <section class="result-summary" data-testid="dashboard-result-summary">
        <div class="result-summary__heading">
          <div>
            <span class="result-summary__eyebrow">最近公示结果</span>
            <h2 v-if="selectedCycle" data-testid="dashboard-result-cycle">{{ selectedCycle.name }}</h2>
            <h2 v-else-if="!cycleRead.error && !cycleRead.loading">暂无已公示周期</h2>
          </div>
          <el-button v-if="canOpenReports && !cycleRead.denied && !summaryRead.denied" type="primary" plain @click="openReports">查看完整报表</el-button>
        </div>
        <p v-if="cycleRead.loading || summaryRead.loading" role="status">正在读取公示结果…</p>
        <ReportReadError :state="cycleRead" @retry="loadDashboardData" />
        <ReportReadError :state="summaryRead" @retry="loadSummary" />
        <div v-if="summary" class="result-summary__metrics">
          <div><span>应参评</span><strong>{{ totalCount }}</strong><small>人</small></div>
          <div><span>已出结果</span><strong>{{ resultedCount }}</strong><small>人</small></div>
          <div class="is-warning"><span>待出结果</span><strong>{{ pendingCount }}</strong><small>人</small></div>
          <div><span>已出结果合格率</span><strong>{{ formatPercent(qualifiedRate) }}</strong><small>%</small></div>
        </div>
        <p v-if="summary" class="result-summary__note">合格率与等级占比仅按已出结果人员计算，未出结果人员不会被计为不合格。</p>
      </section>

      <ChartCard v-if="summary" class="detail-card" title="最近结果预览（前 5 人）" :padded="false">
        <template #extra>
          <el-button v-if="canOpenReports" link type="primary" @click="openReports">查看全部</el-button>
        </template>
        <el-table :data="previewRows" style="width: 100%" class="dash-table">
          <el-table-column label="考核人员" min-width="150">
            <template #default="{ row }">
              <div class="cell-user" data-testid="dashboard-result-preview-row">
                <span class="cell-avatar" :style="{ background: avatarColor(row.employeeName) }">
                  {{ row.avatar }}
                </span>
                <div>
                  <div>{{ row.employeeName }}</div>
                  <div class="cell-sub">{{ row.employeeNo || '-' }}</div>
                </div>
              </div>
            </template>
          </el-table-column>
          <el-table-column prop="deptName" label="部门" min-width="120">
            <template #default="{ row }">{{ row.deptName || '未分配部门' }}</template>
          </el-table-column>
          <el-table-column prop="position" label="岗位" min-width="120" />
          <el-table-column prop="cycle" label="考核周期" min-width="150" />
          <el-table-column prop="managerName" label="绩效直属上级" min-width="110">
            <template #default="{ row }">{{ row.managerName || '-' }}</template>
          </el-table-column>
          <el-table-column prop="totalScore" label="总分" min-width="100" align="center">
            <template #default="{ row }">{{ displayScore(row.totalScore) }}</template>
          </el-table-column>
          <el-table-column label="绩效等级" min-width="110" align="center">
            <template #default="{ row }">
              <span v-if="row.grade" class="grade-tag" :style="getGradeStyle(row.grade)">
                {{ displayGrade(row.grade) }}
              </span>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" min-width="90" align="center">
            <template #default="{ row }">
              <el-button
                v-if="row.taskId && canOpenManagementTask"
                :data-testid="`dashboard-task-open-${row.taskId}`"
                link
                type="primary"
                size="small"
                @click="openTask(row.taskId)"
              >
                查看
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </ChartCard>
    </div>
  </div>
</template>

<style scoped>
.dashboard-work { display:flex; flex-direction:column; min-width:0; }
.dashboard-work__error { color:var(--el-color-danger); padding:10px 0; font-size:13px; order:0; }
.dashboard {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.dashboard-admin {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.employee-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 20px;
  background: #fff;
  border: 1px solid var(--app-border-color);
  border-radius: var(--app-radius);
}

.employee-hero h2 {
  margin: 0 0 6px;
  font-size: 20px;
  font-weight: 700;
  color: var(--app-text-primary);
}

.employee-hero p {
  margin: 0;
  color: var(--app-text-secondary);
}

.quick-actions {
  padding: 18px 20px 20px;
  background: var(--app-card-bg);
  border: 1px solid var(--app-border-color, var(--el-border-color-light));
  border-radius: var(--app-radius);
  box-shadow: var(--app-shadow);
}

.quick-actions__header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.quick-actions__header h2 {
  margin: 0;
  color: var(--app-text-primary);
  font-size: 17px;
}

.quick-actions__grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.quick-action {
  min-width: 0;
  padding: 14px;
  text-align: left;
  background: #f8faff;
  border: 1px solid #e4eaf4;
  border-radius: 10px;
  cursor: pointer;
  transition: border-color var(--app-transition), transform var(--app-transition), box-shadow var(--app-transition);
}

.quick-action:hover,
.quick-action:focus-visible {
  border-color: var(--el-color-primary-light-5);
  box-shadow: 0 6px 18px rgb(64 111 222 / 10%);
  outline: none;
  transform: translateY(-1px);
}

.quick-action__label,
.quick-action__description {
  display: block;
  min-width: 0;
  overflow-wrap: anywhere;
}

.quick-action__label {
  color: var(--app-text-primary);
  font-size: 15px;
  font-weight: 700;
}

.quick-action__description {
  min-height: 36px;
  margin-top: 6px;
  color: var(--app-text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.quick-action__link {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 10px;
  color: var(--el-color-primary);
  font-size: 12px;
  font-weight: 600;
}

.result-summary {
  padding: 20px;
  background: linear-gradient(135deg, #f6f9ff 0%, #fff 58%, #f2fbf8 100%);
  border: 1px solid #dce6f5;
  border-radius: var(--app-radius);
  box-shadow: var(--app-shadow);
}

.result-summary__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.result-summary__eyebrow {
  color: var(--app-text-secondary);
  font-size: 12px;
}

.result-summary__heading h2 {
  margin: 4px 0 0;
  color: var(--app-text-primary);
  font-size: 19px;
}

.result-summary__metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-top: 18px;
}

.result-summary__metrics > div {
  padding: 14px 16px;
  background: rgb(255 255 255 / 82%);
  border: 1px solid #e5eaf2;
  border-radius: 10px;
}

.result-summary__metrics span {
  display: block;
  margin-bottom: 6px;
  color: var(--app-text-secondary);
  font-size: 12px;
}

.result-summary__metrics strong {
  color: var(--app-text-primary);
  font-size: 26px;
  line-height: 1;
}

.result-summary__metrics small {
  margin-left: 3px;
  color: var(--app-text-secondary);
}

.result-summary__metrics .is-warning strong {
  color: var(--el-color-warning-dark-2);
}

.result-summary__note {
  margin: 12px 0 0;
  color: var(--app-text-secondary);
  font-size: 12px;
}

.cell-sub {
  color: var(--app-text-secondary);
  font-size: 12px;
}

.dash-table {
  border-radius: var(--app-radius);
}

.detail-card :deep(.chart-card__body) {
  padding: 0 18px 10px;
}

.cell-user {
  display: flex;
  align-items: center;
  gap: 10px;
}

.cell-avatar {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: 13px;
  flex-shrink: 0;
}

.grade-tag {
  display: inline-block;
  padding: 2px 12px;
  border-radius: 12px;
  border: 1px solid;
  font-size: 12px;
  font-weight: 600;
}

@media (max-width: 900px) {
  .quick-actions__grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .result-summary__metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .employee-hero {
    align-items: flex-start;
    flex-direction: column;
  }
}

@media (max-width: 560px) {
  .quick-actions__grid {
    grid-template-columns: 1fr;
  }

  .quick-actions__header {
    align-items: flex-start;
    flex-direction: column;
  }

  .result-summary {
    padding: 16px;
  }

  .result-summary__heading {
    align-items: flex-start;
    flex-direction: column;
  }

  .result-summary__metrics {
    grid-template-columns: 1fr;
  }
}
</style>
