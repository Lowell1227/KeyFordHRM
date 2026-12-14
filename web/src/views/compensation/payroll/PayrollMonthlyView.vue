<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowDown, ArrowUp, Check, RefreshRight } from '@element-plus/icons-vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import PayrollMonthlyRoster from './PayrollMonthlyRoster.vue';
import PayrollWorkspaceResults from './PayrollWorkspaceResults.vue';
import PayrollCompanySelect from './PayrollCompanySelect.vue';
import PayrollPreparationGuide from './PayrollPreparationGuide.vue';
import PayrollNextStep from './PayrollNextStep.vue';
import PayrollStageTasks from './PayrollStageTasks.vue';
import { payrollStageNext } from './payroll-stage-presentation';
import { usePayrollWorkspace } from './usePayrollWorkspace';
import { workspaceItems, workspaceLink, workspaceStages, workspaceStageStatus } from './payroll-workspace';

const route = useRoute(), router = useRouter();
const { subjects, month, selectedCompanyIds, canUndoCompanySelection, canRedoCompanySelection, undoCompanySelection, redoCompanySelection, stage, rows, loading, refreshing, authorizing, suspended, visibleSubjects, error, refreshKey, refresh, selectStage } = usePayrollWorkspace();
const flowExpanded = ref(true);
const detailOpen = computed(() => route.name === 'PayrollMonthlyEmployeeDetail');
const rosterOpen = computed(() => !detailOpen.value && stage.value === 'prepare' && route.query.panel === 'roster');
const drawerOpen = computed(() => detailOpen.value || rosterOpen.value);
const rosterSaving = ref(false);
const period = computed(() => month.value.slice(0, 4) + '年' + Number(month.value.slice(5)) + '月');
const companies = computed(() => rows.value.filter(row => row.state === 'ready'));
const failures = computed(() => rows.value.filter(row => row.state === 'error'));
const historical = computed(() => companies.value.length > 0 && companies.value.every(row => row.summary?.purpose === 'reconciliation'));
const purposeLabels = { reconciliation: '历史工资对账', formal: '正式工资核算', validation: '隔离验证' };
const purposes = computed(() => [...new Set(companies.value.map(row => row.summary!.purpose))]);
const stages = computed(() => workspaceStages.map(item => ({ ...item,
  label: item.key === 'finish' && historical.value ? '签收与归档' : item.label, status: workspaceStageStatus(rows.value, item.key),
})));
const activeStage = computed(() => stages.value.find(item => item.key === stage.value)!);
const nextStep = computed(() => {
  if (detailOpen.value || stage.value === 'prepare') return undefined;
  const next = payrollStageNext(rows.value, stage.value);
  if (!next) return undefined;
  const label = stages.value.find(item => item.key === next.stage)!.label;
  if (error.value) return { ...next, label, disabled: true, message: '请核对发薪公司后重试。' };
  if (suspended.value) return { ...next, label, disabled: true, message: '正在读取所选公司的办理状态。' };
  return { ...next, label };
});
const rosterCompanies = computed(() => companies.value.filter(row => row.summary?.canReadRoster && row.summary.roster.canRead));
let openedFromList = false, openedRosterFromList = false;
watch(rosterOpen, value => { if (!value) openedRosterFromList = false; });

function openRoster() {
  if (suspended.value || drawerOpen.value || !rosterCompanies.value.length) return;
  openedRosterFromList = true;
  void router.push({ path: '/payroll/monthly', query: { ...route.query, month: month.value, stage: 'prepare', panel: 'roster' } });
}
function closeRoster(value: boolean) {
  if (value || !rosterOpen.value || rosterSaving.value) return;
  if (openedRosterFromList) router.back();
  else {
    const query = { ...route.query };
    delete query.panel;
    void router.replace({ path: route.path, query });
  }
}

function openTask(item: ReturnType<typeof workspaceItems>[number]) {
  if (suspended.value) return;
  const company = rows.value.find(row => row.state === 'ready' && row.subject.id === item.subjectId && row.summary?.subjectId === item.subjectId && row.summary.month === month.value);
  const step = company?.summary?.steps.find(step => step.key === item.key && step.to?.path === item.to?.path);
  if (!step?.to) return;
  const target = workspaceLink(step, item.subjectId, month.value);
  if (target) {
    if ((target.path === '/payroll/monthly' && step.to.query.panel === 'roster')
      || (target.path === '/payroll/standards' && (step.key === 'roster' || step.key === 'deductions'))) {
      openRoster();
      return;
    }
    const query: Record<string, string> = { ...target.query };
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
            <div class="workspace-field"><div class="workspace-company-heading"><span>发薪公司</span><div class="workspace-company-history" aria-label="发薪公司选择历史"><el-button link type="primary" :disabled="drawerOpen || !canUndoCompanySelection" title="仅撤销公司选择，保留当前月份和环节" @click="undoCompanySelection">撤销选择</el-button><el-button link type="primary" :disabled="drawerOpen || !canRedoCompanySelection" title="仅重做公司选择，保留当前月份和环节" @click="redoCompanySelection">重做选择</el-button></div></div><PayrollCompanySelect v-model="selectedCompanyIds" :subjects="subjects" :disabled="refreshing || authorizing || drawerOpen" /></div>
            <el-button :icon="RefreshRight" :loading="refreshing" :disabled="drawerOpen" aria-label="刷新本月工资" @click="refresh">刷新</el-button>
          </div>
          <div class="workspace-context"><strong>{{ period }}</strong><span>{{ suspended ? '正在核对办理范围' : `${visibleSubjects.length} 家公司` }}</span><el-tag v-for="purpose in purposes" :key="purpose" :type="purpose === 'formal' ? 'primary' : 'info'" data-testid="monthly-purpose">{{ purposeLabels[purpose] }}</el-tag></div>
        </header>

        <div v-if="error" class="workspace-feedback is-error" role="alert"><span>{{ error }}</span><el-button :disabled="refreshing" @click="refresh">重新核对授权</el-button></div>
        <div v-if="failures.length" class="workspace-feedback is-error" role="alert"><span v-for="company in failures" :key="company.subject.id">{{ company.subject.name }}：{{ company.error }}</span><el-button :disabled="refreshing" @click="refresh">重试读取</el-button></div>

        <section class="workspace-flow" data-testid="payroll-flow-panel" aria-labelledby="payroll-flow-title">
          <header class="workspace-flow-header">
            <div class="workspace-flow-heading">
              <h2 id="payroll-flow-title">办理流程</h2>
              <el-button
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

          <section id="payroll-flow-body" class="workspace-flow-body" data-testid="workspace-flow-body" :hidden="!flowExpanded" :aria-label="activeStage.label">
            <div v-if="!error" data-testid="workspace-tasks">
              <PayrollPreparationGuide v-if="stage === 'prepare'" :companies="rows" :suspended="suspended || drawerOpen" @open-task="openTask" @show-calculation="selectStage('calculate')" />
              <PayrollStageTasks v-else :companies="rows" :stage="stage" :suspended="suspended || detailOpen"
                @open-task="openTask" @return-calculation="selectStage('calculate')" />
            </div>
            <PayrollNextStep
              v-if="nextStep"
              data-testid="workspace-next-step"
              :message="nextStep.message"
              :label="`下一步：${nextStep.label}`"
              :disabled="nextStep.disabled"
              @advance="advanceStage"
            />
          </section>
        </section>

        <section v-if="stage === 'calculate' || stage === 'check'" class="workspace-data workspace-results-section" data-testid="payroll-month-data" aria-labelledby="payroll-data-title">
          <h2 id="payroll-data-title">{{ stage === 'check' ? '待核对人员' : '本月工资总表' }}</h2>
          <PayrollWorkspaceResults :subjects="visibleSubjects" :month="month" :refresh-key="refreshKey" :suspended="suspended" :mode="stage === 'check' ? 'issues' : 'all'" @open="openPerson" />
        </section>
        <section v-if="stage === 'prepare' && rosterCompanies.length" class="workspace-data workspace-roster" data-testid="payroll-month-data" aria-labelledby="workspace-roster-title">
          <h2 id="workspace-roster-title">本月发薪名单</h2>
          <el-button :disabled="suspended || drawerOpen" @click="openRoster">查看本月发薪名单</el-button>
        </section>
      </main>
      <BusinessDetailDrawer :model-value="detailOpen" title="个人工资明细" variant="workflow" :loading="suspended" @update:model-value="closeDetail">
        <RouterView v-slot="{ Component }"><component :is="Component" v-if="!suspended" @context="detailContext" /></RouterView>
      </BusinessDetailDrawer>
      <BusinessDetailDrawer :model-value="rosterOpen" title="本月发薪名单" variant="wide" :subtitle="period" :loading="loading" :saving="rosterSaving" @update:model-value="closeRoster">
        <PayrollMonthlyRoster v-if="rosterOpen && !suspended" :companies="rows" :month="month" @saving="rosterSaving = $event" />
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
.workspace-flow-body { min-width: 0; padding: 0 var(--workspace-inline-padding) 14px; }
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
  .workspace-company-history :deep(.el-button) { min-height: 44px; }
  .payroll-workspace { --workspace-inline-padding: 14px; }
  .workspace-field, .workspace-field:first-child { width: calc(50% - 6px); }.workspace-filters > .el-button { min-height: 40px; }
  .workspace-flow-heading { min-height: 52px; }
  .workspace-flow-heading .el-button { min-height: 44px; }
  .workspace-process { grid-template-columns: repeat(3,minmax(0,1fr)); }.workspace-process button { min-height: 64px; padding: 10px 4px; }.process-copy strong { font-size: 13px; }
  .workspace-roster :deep(.el-button) { min-height: 44px; max-width: 100%; }
}
</style>
