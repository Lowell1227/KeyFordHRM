<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue';
import { listenForPayrollChanges } from '../../../api/payroll-change';
import { useRoute, useRouter } from 'vue-router';
import { ArrowDown, ArrowUp, Check, RefreshRight } from '@element-plus/icons-vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import { monthlyOriginQuery } from '@/router/payroll-return-context';
import { monthlyCalculationBatches, monthlyPreparationAction, monthlyResponsibilities } from './payroll-monthly-actions';
import PayrollMyReviews from './PayrollMyReviews.vue';
import PayrollMonthlyRoster from './PayrollMonthlyRoster.vue';
import PayrollWorkspaceResults from './PayrollWorkspaceResults.vue';
import PayrollCompanySelect from './PayrollCompanySelect.vue';
import PayrollPreparationGuide from './PayrollPreparationGuide.vue';
import PayrollNextStep from './PayrollNextStep.vue';
import PayrollStageTasks from './PayrollStageTasks.vue';
import { canReadWorkspaceResults } from './payroll-workspace-results';
import { batchTasks, currentBatchTask } from './payroll-batch-progress';
import { payrollStageNext } from './payroll-stage-presentation';
import { usePayrollWorkspace } from './usePayrollWorkspace';
import { workspaceItems, workspaceLink, workspaceStages, workspaceStageStatus, type WorkspaceStage } from './payroll-workspace';

const route = useRoute(), router = useRouter();
const { subjects, companyOptions, directoryLoading, removedSelection, month, selectedCompanyIds, canUndoCompanySelection, canRedoCompanySelection, undoCompanySelection, redoCompanySelection, stage, rows, loading, refreshing, authorizing, suspended, visibleSubjects, error, refreshKey, refresh, selectStage: setStage } = usePayrollWorkspace();
const flowExpanded = ref(true);
const flowPanel = ref<HTMLElement>();
const resultTable = ref<InstanceType<typeof PayrollWorkspaceResults>>();
const activeBatches = computed(() => monthlyCalculationBatches(rows.value, month.value));
const resultScopes = computed(() => Object.fromEntries(rows.value.map(company => [
  company.subject.id, company.summary?.steps.find(step => step.key === 'calculation' && step.status === 'complete')?.resultScope,
])));
const issueCounts = computed(() => suspended.value || !['calculate', 'check'].includes(stage.value)
  ? {} : resultTable.value?.issueCounts ?? {});
// A summary describes a batch, not whether the people in it were actually read.
const taskCompanies = computed(() => {
  if (!['calculate', 'check'].includes(stage.value)) return rows.value;
  const states = resultTable.value?.detailStates;
  return rows.value.map(row => {
    if (row.state !== 'ready' || !canReadWorkspaceResults(row.subject)) return row;
    const state = states?.[row.subject.id];
    if (state === 'ready') return row;
    return { ...row, state: state === 'error' ? 'error' as const : 'loading' as const,
      error: '明细未读全，请在下方重试本公司明细。' };
  });
});
const incomplete = computed(() => taskCompanies.value.filter(row =>
  row.state === 'error' && row.summary !== undefined).length);
const readyIds = computed(() => taskCompanies.value.filter(row => row.state === 'ready').map(row => row.subject.id));
const responsibilities = computed(() => monthlyResponsibilities(visibleSubjects.value));
const prepareAction = computed(() => stage.value === 'prepare' && !loading.value && !suspended.value
  && responsibilities.value.operator ? monthlyPreparationAction(rows.value) : undefined);
const invalidSelection = computed(() => !selectedCompanyIds.value.length && !authorizing.value && !!subjects.value.length);
const rangeChanged = ref(route.query.rangeChanged === '1');
watch([month, selectedCompanyIds], () => { if (!refreshing.value) rangeChanged.value = false; });
const detailOpen = computed(() => route.name === 'PayrollMonthlyEmployeeDetail');
const rosterOpen = computed(() => !detailOpen.value && stage.value === 'prepare' && route.query.panel === 'roster');
const drawerOpen = computed(() => detailOpen.value || rosterOpen.value);
const rosterSaving = ref(false);
const syncedAt = ref('');
const rosterUpdated = ref(false);
watch(rosterOpen, open => { if (!open && rosterUpdated.value) { rosterUpdated.value = false; void refresh(); } });
let needsSync = false, syncing = false, disposed = false, stopListening: (() => void) | undefined;
let updateTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSync() {
  if (!needsSync || disposed) return;
  clearTimeout(updateTimer);
  updateTimer = setTimeout(() => { void syncOnReturn(); }, 250);
}
async function syncOnReturn() {
  if (!needsSync || syncing || disposed || document.hidden || drawerOpen.value || loading.value) return;
  needsSync = false;
  syncing = true;
  const anchor = Array.from(flowPanel.value?.querySelectorAll<HTMLElement>('[data-return-row]') ?? [])
    .find(el => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().top < window.innerHeight);
  const rowId = anchor?.dataset.returnRow, top = anchor?.getBoundingClientRect().top;
  try {
    // Reload authorization first. A transfer or payroll rule may also affect other selected companies.
    syncedAt.value = '';
    await refresh();
    await nextTick();
    if (disposed || suspended.value || error.value || !rows.value.length || rows.value.some(row => row.state !== 'ready')) return;
    syncedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    if (rowId && top !== undefined) {
      const row = Array.from(flowPanel.value?.querySelectorAll<HTMLElement>('[data-return-row]') ?? [])
        .find(el => el.dataset.returnRow === rowId);
      if (row) {
        let parent = row.parentElement;
        while (parent && !/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
        (parent ?? window).scrollBy({ top: row.getBoundingClientRect().top - top });
      }
    }
  } finally { syncing = false; scheduleSync(); }
}
watch([loading, drawerOpen], scheduleSync);
watch([month, selectedCompanyIds], () => { syncedAt.value = ''; });
onMounted(() => {
  if (typeof document === 'undefined') return;
  stopListening = listenForPayrollChanges(() => { needsSync = true; scheduleSync(); });
  document.addEventListener('visibilitychange', scheduleSync);
});
onScopeDispose(() => {
  disposed = true; clearTimeout(updateTimer); stopListening?.();
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', scheduleSync);
});
const period = computed(() => month.value.slice(0, 4) + '年' + Number(month.value.slice(5)) + '月');
const companies = computed(() => rows.value.filter(row => row.state === 'ready'));
const failures = computed(() => rows.value.filter(row => row.state === 'error'));
const historical = computed(() => companies.value.length > 0 && companies.value.every(row => row.summary?.purpose === 'reconciliation'));
const purposeLabels = { reconciliation: '历史工资对账', formal: '正式工资核算', validation: '隔离验证' };
const purposes = computed(() => [...new Set(companies.value.map(row => row.summary!.purpose))]);
const stages = computed(() => workspaceStages.map(item => ({ ...item,
  label: item.key === 'finish' && historical.value ? '签收与归档' : item.label, status: workspaceStageStatus(['calculate','check'].includes(item.key) ? taskCompanies.value : rows.value, item.key, issueCounts.value),
})));
const activeStage = computed(() => stages.value.find(item => item.key === stage.value)!);
const nextStep = computed(() => {
  if (detailOpen.value) return undefined;
  const next = payrollStageNext(taskCompanies.value, stage.value, issueCounts.value);
  if (!next) return undefined;
  const label = stages.value.find(item => item.key === next.stage)!.label;
  if (error.value) return { ...next, label, disabled: true, message: '请核对发薪公司后重试。' };
  if (suspended.value || loading.value) return { ...next, label, disabled: true, message: '正在读取所选公司的办理状态。' };
  if (incomplete.value) return { ...next, label, disabled: true,
    message: `${readyIds.value.length} 家明细已读取，${incomplete.value} 家明细未读全。请重试或单独办理已读取的公司。` };
  if (stage.value === 'approve' && next.disabled && !failures.value.length && companies.value.length === rows.value.length
    && companies.value.every(company => company.summary?.purpose !== 'reconciliation'
      && batchTasks(company, 'finish').some(row => row.approval.status === 'complete' && (row.payslip?.to || row.payment?.to)))) {
    return { stage: 'finish' as const, label, message: '可查看已批准批次的发放进度，其他批次仍需单独审批。' };
  }
  return { ...next, label };
});
const rosterCompanies = computed(() => companies.value.filter(row => row.summary?.canReadRoster && row.summary.roster.canRead));
const canCollapse = computed(() => stage.value === 'calculate' || stage.value === 'check'
  || (stage.value === 'prepare' && rosterCompanies.value.length > 0));
const showFlow = computed(() => flowExpanded.value || !canCollapse.value);
const initialRosterId = computed(() => typeof route.query.rosterCompany === 'string' ? route.query.rosterCompany : undefined);
// Focus the original task once, after the current user's authorized rows have rendered.
let returnRow = route.query.returnRow;
watch([loading, suspended], async ([pending, blocked]) => {
  if (pending || blocked || typeof returnRow !== 'string' || drawerOpen.value) return;
  const id = returnRow;
  returnRow = null;
  await nextTick();
  focusTask(id);
}, { immediate: true, flush: 'post' });

function focusTask(id: string) {
  const row = Array.from(flowPanel.value?.querySelectorAll<HTMLElement>('[data-return-row]') ?? [])
    .find(element => element.dataset.returnRow === id);
  if (row) {
    row.scrollIntoView({ block: 'center' });
    row.focus({ preventScroll: true });
  }
}

async function locatePrimary() {
  const task = prepareAction.value?.primary;
  if (!task || drawerOpen.value) return;
  flowExpanded.value = true;
  await nextTick();
  if (task === prepareAction.value?.primary) {
    focusTask(task.subjectId + '.' + (task.key === 'calculation' ? 'deductions' : task.key));
  }
}

function selectStage(value: WorkspaceStage) {
  if (drawerOpen.value) return;
  flowExpanded.value = true;
  setStage(value);
  // Move the workflow, not the entire app shell. Detail back-navigation keeps its scroll position.
  void nextTick(() => {
    if (value !== stage.value || drawerOpen.value) return;
    const panel = flowPanel.value;
    if (panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView({ block: 'start' });
    panel?.querySelector<HTMLButtonElement>('[aria-current="step"]')?.focus({ preventScroll: true });
  });
}
function openIssues(companyId: string) {
  if (suspended.value || drawerOpen.value || !activeBatches.value[companyId] || !issueCounts.value[companyId]) return;
  resultTable.value?.focusIssues(companyId);
}
function openPrimary() {
  const action = prepareAction.value;
  if (!action || drawerOpen.value) return;
  if (action.combined) openRoster();
  else openTask(action.primary);
}
let openedFromList = false, openedRosterFromList = false;
watch(rosterOpen, value => { if (!value) openedRosterFromList = false; });

function openRoster(companyId?: string) {
  if (companyId && !rosterCompanies.value.some(row => row.subject.id === companyId)) return;
  if (suspended.value || drawerOpen.value || !rosterCompanies.value.length) return;
  openedRosterFromList = true;
  void router.push({ path: '/payroll/monthly', query: { ...route.query, month: month.value, stage: 'prepare', panel: 'roster', rosterCompany: companyId } });
}
function closeRoster(value: boolean) {
  if (value || !rosterOpen.value || rosterSaving.value) return;
  if (openedRosterFromList) router.back();
  else {
    const query = { ...route.query };
    delete query.panel;
    delete query.rosterCompany;
    void router.replace({ path: route.path, query });
  }
}

function openTask(item: ReturnType<typeof workspaceItems>[number], group?: string) {
  if (suspended.value) return;
  const company = rows.value.find(row => row.state === 'ready' && row.subject.id === item.subjectId && row.summary?.subjectId === item.subjectId && row.summary.month === month.value);
  const progress = company && currentBatchTask(company, stage.value, item);
  if (item.key === 'payslip' || item.key === 'payment' || item.key === 'approval' && company?.summary?.batchProgress?.length) {
    if (!progress) return;
  }
  const step = progress ?? company?.summary?.steps.find(step => step.key === item.key && step.to?.path === item.to?.path);
  if (!step?.to) return;
  const target = workspaceLink(step, item.subjectId, month.value);
  if (target) {
    if ((target.path === '/payroll/monthly' && step.to.query.panel === 'roster')
      || (target.path === '/payroll/standards' && (step.key === 'roster' || step.key === 'deductions'))) {
      openRoster(item.subjectId);
      return;
    }
    const topic = stage.value === 'prepare' ? group ?? (item.key === 'calculation' ? 'deductions' : item.key) : stage.value;
    const query = { ...target.query, ...(topic === 'deductions' && item.key === 'calculation' ? { focus: 'payDate' } : {}),
      ...monthlyOriginQuery(month.value, stage.value, selectedCompanyIds.value),
      originRow: item.subjectId + '.' + topic };
    window.open(router.resolve({ ...target, query }).href, '_blank', 'noopener,noreferrer');
  }
}
function advanceStage() {
  if (nextStep.value && !nextStep.value.disabled) selectStage(nextStep.value.stage);
}
function openPerson(value: { batchId: string; employeeId: string }) {
  if (suspended.value || detailOpen.value) return;
  openedFromList = true;
  void router.push({ name: 'PayrollMonthlyEmployeeDetail', params: { batchId: value.batchId, employeeId: value.employeeId }, query: route.query });
}
function closeDetail(value: boolean) {
  if (value || !detailOpen.value) return;
  if (openedFromList) { openedFromList = false; router.back(); }
  else void router.replace({ path: '/payroll/monthly', query: route.query });
}
function detailContext(value: { subjectId: string; month: string }) {
  if (!route.query.month) month.value = value.month;
}
</script>

<template>
  <BusinessListPage variant="workflow" :loading="loading" scrollable>
    <template #workspace>
      <main class="payroll-workspace" data-testid="payroll-workspace" :aria-busy="loading">
        <header class="workspace-header">
          <div class="workspace-filters">
            <label class="workspace-field"><span>工资月份</span><el-date-picker v-model="month" type="month" value-format="YYYY-MM" format="YYYY年MM月" :clearable="false" :disabled="refreshing || authorizing || drawerOpen" aria-label="工资月份" /></label>
            <div class="workspace-field"><div class="workspace-company-heading"><span>发薪公司</span><div class="workspace-company-history" aria-label="发薪公司选择历史"><el-button link type="primary" :disabled="drawerOpen || !canUndoCompanySelection" title="仅撤销公司选择，保留当前月份和环节" @click="undoCompanySelection">撤销选择</el-button><el-button link type="primary" :disabled="drawerOpen || !canRedoCompanySelection" title="仅重做公司选择，保留当前月份和环节" @click="redoCompanySelection">重做选择</el-button></div></div><PayrollCompanySelect v-model="selectedCompanyIds" :subjects="companyOptions" :disabled="directoryLoading || refreshing || authorizing || drawerOpen" /></div>
            <el-button :icon="RefreshRight" :loading="refreshing" :disabled="drawerOpen" aria-label="刷新本月工资" @click="refresh">刷新</el-button>
            <small v-if="syncedAt && !suspended && !failures.length" role="status" data-testid="monthly-synced">已同步 {{ syncedAt }}</small>
          </div>
          <div class="workspace-context"><strong>{{ period }}</strong><span>{{ error ? '请检查办理范围' : suspended ? '正在核对办理范围' : `${visibleSubjects.length} 家公司` }}</span><el-tag v-for="purpose in purposes" :key="purpose" :type="purpose === 'formal' ? 'primary' : 'info'" data-testid="monthly-purpose">{{ purposeLabels[purpose] }}</el-tag>
            <span v-if="!suspended && visibleSubjects.length" class="workspace-role" data-testid="payroll-current-role">我的职责 · <b>{{ responsibilities.label }}</b></span>
            <template v-if="!suspended && !error && visibleSubjects.length === 1">
              <RouterLink v-if="visibleSubjects[0].capabilities.includes('payroll_edit')" class="el-link el-link--primary"
                :to="{ path: '/payroll/memos', query: { month, subjectId: visibleSubjects[0].id } }" target="_blank" rel="noopener noreferrer">薪资备忘录</RouterLink>
              <RouterLink v-if="visibleSubjects[0].capabilities.includes('payroll_view')" class="el-link el-link--primary"
                :to="{ path: '/payroll/insights', query: { month, subjectId: visibleSubjects[0].id } }" target="_blank" rel="noopener noreferrer">薪酬分析</RouterLink>
            </template>
          </div>
        </header>

        <div v-if="error" class="workspace-feedback is-error" role="alert"><span>{{ error }}</span><el-button v-if="invalidSelection" :disabled="refreshing || drawerOpen" @click="selectedCompanyIds = subjects.map(row => row.id)">全选</el-button><el-button v-else :disabled="refreshing" @click="refresh">重新核对授权</el-button></div>
        <p v-else-if="rangeChanged || removedSelection" class="range-alert" role="status">公司范围有变化，已保留本月可选的公司。</p>
        <p v-else-if="!suspended && subjects.length > visibleSubjects.length" class="range-alert" role="status">
          已选 {{ visibleSubjects.length }} 家，另有 {{ subjects.length - visibleSubjects.length }} 家未选
          <el-button link type="primary" :disabled="drawerOpen" @click="selectedCompanyIds = subjects.map(item => item.id)">全选</el-button>
        </p>
        <div v-if="failures.length" class="workspace-feedback is-error" role="alert"><span v-for="company in failures" :key="company.subject.id">{{ company.subject.name }}：{{ company.error }}</span><el-button :disabled="refreshing" @click="refresh">重试读取</el-button></div>

        <section ref="flowPanel" class="workspace-flow" data-testid="payroll-flow-panel" aria-labelledby="payroll-flow-title">
          <PayrollMyReviews v-if="responsibilities.reviews && !error" :companies="rows" :month="month" :stage="stage"
            :refresh-key="refreshKey" :suspended="suspended || drawerOpen" />
          <header class="workspace-flow-header">
            <div class="workspace-flow-heading">
              <h2 id="payroll-flow-title">办理流程</h2>
              <el-button
                v-if="canCollapse"
                :icon="flowExpanded ? ArrowUp : ArrowDown"
                :aria-expanded="flowExpanded"
                aria-controls="payroll-flow-body"
                :disabled="drawerOpen"
                @click="flowExpanded = !flowExpanded"
              >{{ flowExpanded ? '收起事项' : '展开事项' }}</el-button>
            </div>
            <nav class="workspace-process" aria-label="工资办理步骤">
              <button
                v-for="(item, index) in stages"
                :key="item.key"
                type="button"
                :data-status="item.status.tone"
                :aria-current="stage === item.key ? 'step' : undefined"
                :disabled="drawerOpen"
                @click="selectStage(item.key)"
              >
                <span class="process-number" aria-hidden="true">
                  <el-icon v-if="item.status.tone === 'complete'"><Check /></el-icon>
                  <template v-else>{{ index + 1 }}</template>
                </span>
                <span class="process-copy">
                  <strong>{{ item.label }}</strong>
                  <small class="process-status">{{ item.status.label }}</small>
                </span>
              </button>
            </nav>
          </header>

          <div v-if="prepareAction" class="workspace-action" data-testid="payroll-primary">
            <div><div class="action-title"><span>待我经办</span><strong>{{ prepareAction.title }}</strong>
                <el-button v-if="!prepareAction.combined && rows.length > 1" link type="primary"
                  :disabled="drawerOpen" @click="locatePrimary">定位事项</el-button>
              </div>
              <p>{{ prepareAction.note }}</p>
            </div>
            <el-button type="primary" :disabled="drawerOpen" @click="openPrimary">{{ prepareAction.label }}</el-button>
          </div>
          <section id="payroll-flow-body" class="workspace-flow-body" data-testid="workspace-flow-body" :hidden="!showFlow" :aria-label="activeStage.label">
            <div v-if="!error" data-testid="workspace-tasks">
              <PayrollPreparationGuide v-if="stage === 'prepare'" :companies="rows" :suspended="suspended || drawerOpen" @open-task="openTask" />
              <PayrollStageTasks v-else :companies="taskCompanies" :stage="stage" :suspended="suspended || detailOpen"
                :issue-counts="issueCounts" @open-issues="openIssues" @show-preparation="selectStage('prepare')"
                @open-task="openTask" @return-calculation="selectStage('calculate')" />
            </div>
          </section>
          <el-button v-if="incomplete && readyIds.length && !loading" type="primary" link
            :disabled="drawerOpen || suspended" @click="selectedCompanyIds = readyIds">仅选已读取的 {{ readyIds.length }} 家</el-button>
          <PayrollNextStep
            v-if="nextStep"
            :data-testid="stage === 'prepare' ? 'preparation-next-step' : 'workspace-next-step'"
            :message="nextStep.message"
            :label="`下一步：${nextStep.label}`"
            :disabled="drawerOpen || nextStep.disabled"
            @advance="advanceStage"
          />
        </section>

        <section v-if="stage === 'calculate' || stage === 'check'" class="workspace-data workspace-results-section" data-testid="payroll-month-data" aria-labelledby="payroll-data-title">
          <h2 id="payroll-data-title">{{ stage === 'check' ? '待核对人员' : '本月工资总表' }}</h2>
          <PayrollWorkspaceResults ref="resultTable" :active-batches="activeBatches" :result-scopes="resultScopes" @refresh="refresh" :subjects="visibleSubjects" :month="month" :refresh-key="refreshKey" :suspended="suspended" :mode="stage === 'check' ? 'issues' : 'all'" @open="openPerson" />
        </section>
        <section v-if="stage === 'prepare' && rosterCompanies.length" class="workspace-data workspace-roster" data-testid="payroll-month-data" aria-labelledby="workspace-roster-title">
          <h2 id="workspace-roster-title">本月发薪名单</h2>
          <el-button :disabled="suspended || drawerOpen" @click="openRoster()">查看本月发薪名单</el-button>
        </section>
      </main>
      <BusinessDetailDrawer :model-value="detailOpen" title="个人工资明细" variant="workflow" :loading="suspended" @update:model-value="closeDetail">
        <RouterView v-slot="{ Component }"><component :is="Component" v-if="!suspended" @context="detailContext" /></RouterView>
      </BusinessDetailDrawer>
      <BusinessDetailDrawer :model-value="rosterOpen" title="本月发薪名单" variant="wide" :subtitle="period" :loading="loading" :saving="rosterSaving" @update:model-value="closeRoster">
        <PayrollMonthlyRoster v-if="rosterOpen && !suspended && !loading" :initial-company-id="initialRosterId" :companies="rows" :month="month" @saving="rosterSaving = $event" @recorded="rosterUpdated = true" />
        <p v-else-if="rosterOpen && error" role="alert">{{ error }}</p>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.payroll-workspace {
  --workspace-inline-padding: 18px;
  display: grid;
  gap: 14px;
  min-width: 0;
}
.workspace-header, .workspace-flow, .workspace-data {
  min-width: 0;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
}
.workspace-flow :deep([data-return-row]:focus) {
  outline: 2px solid var(--el-color-primary-light-5);
  outline-offset: -2px;
  background: var(--el-color-primary-light-9);
}
.workspace-header { padding: 14px var(--workspace-inline-padding) 12px; }
.workspace-filters { display: flex; align-items: flex-end; flex-wrap: wrap; gap: 12px; }
.workspace-field { display: grid; gap: 6px; width: 240px; font-size: 13px; }
.workspace-field:first-child { width: 180px; }
.workspace-company-heading, .workspace-company-history { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
.workspace-company-heading { justify-content: space-between; }
.workspace-company-history :deep(.el-button) { min-height: 18px; margin: 0; padding: 0; font-size: 12px; }
.workspace-field :deep(.el-date-editor.el-input), .workspace-field :deep(.el-select) { width: 100%; }
.workspace-context { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin-top: 12px; font-size: 13px; }
.workspace-context strong { font-size: 15px; }.workspace-context > span { color: var(--el-text-color-regular); }
.workspace-role { padding-left: 14px; border-left: 1px solid var(--el-border-color); }
.workspace-role b { font-weight: 600; color: var(--el-text-color-primary); }
.workspace-action {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  margin: 12px var(--workspace-inline-padding); padding: 12px 14px; border-radius: 6px;
  background: var(--el-color-primary-light-9); font-size: 14px;
}
.action-title { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; }
.action-title span { font-weight: 600; color: var(--el-color-primary); }
.workspace-action p, .range-alert { margin: 4px 0 0; color: var(--el-text-color-regular); font-size: 13px; line-height: 1.6; }
.workspace-flow { border-color: var(--el-color-primary-light-8); }
.workspace-flow-header {
  padding-inline: var(--workspace-inline-padding);
  border-radius: 7px;
  background: var(--el-fill-color-light);
}
.workspace-flow-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  min-height: 44px;
}
.workspace-flow-heading .el-button { min-height: 36px; }
.workspace-flow-body { min-width: 0; padding: 0 var(--workspace-inline-padding) 12px; }
.workspace-flow > .payroll-next-step { margin: 12px var(--workspace-inline-padding) 14px; }
.workspace-flow-body:not([hidden]) + .payroll-next-step { margin-top: 0; }
.workspace-flow-body:empty { display: none; }
.workspace-process { display: grid; grid-template-columns: repeat(5,minmax(0,1fr)); gap: 4px; overflow-x: auto; }
.workspace-process button { display: flex; align-items: center; gap: 9px; min-width: 0; padding: 12px 8px 14px; border: 0; border-bottom: 3px solid transparent; background: none; color: var(--el-text-color-regular); text-align: left; cursor: pointer; font: inherit; }
.workspace-process button:hover { background: var(--el-fill-color-light); }.workspace-process button:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -3px; }
.workspace-process button[aria-current] {
  border-bottom-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}
.process-number {
  display: grid;
  place-items: center;
  flex: 0 0 25px;
  width: 25px;
  height: 25px;
  border: 1px solid var(--step-status-border, var(--el-border-color));
  border-radius: 50%;
  color: var(--step-status-text, var(--el-text-color-regular));
  background: var(--step-status-background, var(--el-bg-color));
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.process-copy { display: grid; justify-items: start; gap: 4px; }
.process-copy strong { font-size: 14px; font-weight: 600; }
.process-status {
  display: inline-block;
  padding: 1px 6px;
  border: 1px solid var(--step-status-border, transparent);
  border-radius: 4px;
  color: var(--step-status-text, var(--el-text-color-regular));
  background: var(--step-status-background, var(--el-fill-color-light));
  font-size: 11px;
  line-height: 16px;
  font-weight: 600;
}
.workspace-process [data-status="complete"] {
  --step-status-text: #1b5938;
  --step-status-background: #edf8f1;
  --step-status-border: #c2e3ce;
}
.workspace-process [data-status="pending"] {
  --step-status-text: #754313;
  --step-status-background: #fff6e5;
  --step-status-border: #f0d6af;
}
.workspace-process [data-status="waiting"] {
  --step-status-text: #354a78;
  --step-status-background: #eff3fb;
  --step-status-border: #d2dcf0;
}
.workspace-process [data-status="attention"] {
  --step-status-text: #8b3632;
  --step-status-background: #fff1ef;
  --step-status-border: #f2ccc7;
}
.workspace-data { padding: 14px var(--workspace-inline-padding); }
.workspace-results-section > h2 { margin-bottom: 12px; }
.workspace-roster { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; justify-content: space-between; }
h2 { font-size: 16px; margin: 0; line-height: 24px; }
.workspace-feedback { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding: 14px var(--workspace-inline-padding); font-size: 13px; line-height: 22px; border: 1px solid var(--el-color-danger-light-8); border-radius: 8px; }.workspace-feedback.is-error { color: var(--el-color-danger-dark-2); background: var(--el-color-danger-light-9); }
.payroll-workspace p, .payroll-workspace strong, .payroll-workspace span { min-width: 0; overflow-wrap: anywhere; }.payroll-workspace :deep(.el-button > span) { white-space: normal; overflow-wrap: anywhere; }
@media (max-width: 768px) {
  .workspace-field:first-child > span { display: flex; align-items: center; min-height: 44px; }
  .workspace-company-history :deep(.el-button) { min-height: 44px; }
  .workspace-action { align-items: stretch; flex-direction: column; }
  .workspace-action .el-button { min-height: 44px; }
  .workspace-role { width: 100%; padding: 0; border: none; }
  .payroll-workspace { --workspace-inline-padding: 14px; }
  .workspace-header { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: end; gap: 8px 12px; }
  .workspace-filters { display: contents; }
  .workspace-field, .workspace-field:first-child { width: 100%; min-width: 0; }
  .workspace-filters > .el-button { grid-area: 2 / 2; justify-self: end; align-self: center; min-height: 44px; }
  .workspace-context { grid-area: 2 / 1 / 3 / -1; margin: 0 88px 0 0; min-height: 44px; gap: 2px 8px; }
  .workspace-context strong { font-size: 14px; }
  .workspace-flow-heading { min-height: 52px; }
  .workspace-flow-heading .el-button { min-height: 44px; }
  .workspace-process { grid-template-columns: repeat(3,minmax(0,1fr)); }.workspace-process button { min-height: 64px; padding: 6px 2px; gap: 4px; }
  .workspace-process .process-number { width: 19px; height: 19px; flex-basis: 19px; }
  .workspace-process .process-status { padding-inline: 2px; font-size: 11px; }.process-copy strong { font-size: 13px; }
  .workspace-roster :deep(.el-button) { min-height: 44px; max-width: 100%; }
}
</style>
