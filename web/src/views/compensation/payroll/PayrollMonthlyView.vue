<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Check, RefreshRight } from '@element-plus/icons-vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import PayrollMonthlyRoster from './PayrollMonthlyRoster.vue';
import PayrollWorkspaceResults from './PayrollWorkspaceResults.vue';
import PayrollCompanySelect from './PayrollCompanySelect.vue';
import PayrollPreparationGuide from './PayrollPreparationGuide.vue';
import PayrollStageTasks from './PayrollStageTasks.vue';
import { usePayrollWorkspace } from './usePayrollWorkspace';
import { workspaceItems, workspaceLink, workspaceStages, workspaceStageStatus } from './payroll-workspace';

const route = useRoute(), router = useRouter();
const { subjects, month, selectedCompanyIds, stage, rows, loading, refreshing, authorizing, suspended, visibleSubjects, error, refreshKey, refresh, selectStage } = usePayrollWorkspace();
const includeComplete = ref(false), rosterCompanyId = ref('');
const detailOpen = computed(() => route.name === 'PayrollMonthlyEmployeeDetail');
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
const rosterCompanies = computed(() => companies.value.filter(row => row.summary?.canReadRoster && row.summary.roster.canRead));
const rosterCompany = computed(() => rosterCompanies.value.find(row => row.subject.id === rosterCompanyId.value));
const guidance = computed(() => ({
  prepare: '先看每项是否需要你处理。已完成的无需重复填写，等待审核的由当前办理人继续。',
  calculate: '先按公司办理工资核算，再在下方总表查看人员金额和计算依据。',
  check: historical.value ? '核对历史实付、扣缴和差异依据，再提交独立首月签收。' : '处理待核问题和来源变化；需要更正时进入原工资记录。',
  approve: historical.value ? '历史对账不走工资审批，独立签收在“核对结果”办理。' : '查看当前审批进度，轮到你时再进入办理。',
  finish: historical.value ? '回看历史对账和首月签收，不办理再次付款或工资条。' : '按公司办理批准工资表、工资条和实发登记。实际付款仍由财务办理。',
}[stage.value]));
let openedFromList = false;
watch([month, selectedCompanyIds, subjects], () => { rosterCompanyId.value = ''; }, { flush: 'sync' });

function openTask(item: ReturnType<typeof workspaceItems>[number]) {
  if (suspended.value) return;
  const company = rows.value.find(row => row.state === 'ready' && row.subject.id === item.subjectId && row.summary?.subjectId === item.subjectId && row.summary.month === month.value);
  const step = company?.summary?.steps.find(step => step.key === item.key && step.to?.path === item.to?.path);
  if (!step?.to) return;
  const target = workspaceLink(step, item.subjectId, month.value);
  if (target) {
    const query: Record<string, string> = { ...target.query };
    if (step.key === 'roster' && target.path === '/payroll/standards') query.tab = 'rules';
    void router.push({ ...target, query });
  }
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
            <label class="workspace-field"><span>工资月份</span><el-date-picker v-model="month" type="month" value-format="YYYY-MM" format="YYYY年MM月" :clearable="false" :disabled="refreshing || authorizing || detailOpen" aria-label="工资月份" /></label>
            <div class="workspace-field"><span>发薪公司</span><PayrollCompanySelect v-model="selectedCompanyIds" :subjects="subjects" :disabled="refreshing || authorizing || detailOpen" /></div>
            <el-button :icon="RefreshRight" :loading="refreshing" :disabled="detailOpen" aria-label="刷新本月工资" @click="refresh">刷新</el-button>
          </div>
          <div class="workspace-context"><strong>{{ period }}</strong><span>{{ suspended ? '正在核对办理范围' : visibleSubjects.length + '家发薪公司 · 同月统一核对' }}</span><el-tag v-for="purpose in purposes" :key="purpose" :type="purpose === 'formal' ? 'primary' : 'info'" data-testid="monthly-purpose">{{ purposeLabels[purpose] }}</el-tag></div>
          <nav class="workspace-process" aria-label="工资办理步骤">
            <button v-for="(item, index) in stages" :key="item.key" type="button" :aria-current="stage === item.key ? 'step' : undefined" :disabled="detailOpen" @click="selectStage(item.key)">
              <span class="process-number" :class="{ complete: item.status.type === 'success' }"><el-icon v-if="item.status.type === 'success'"><Check /></el-icon><template v-else>{{ index + 1 }}</template></span>
              <span class="process-copy"><strong>{{ item.label }}</strong><small>{{ item.status.label }}</small></span>
            </button>
          </nav>
        </header>

        <div v-if="error" class="workspace-feedback is-error" role="alert"><span>{{ error }}</span><el-button :disabled="refreshing" @click="refresh">重新核对授权</el-button></div>
        <div v-if="failures.length" class="workspace-feedback is-error" role="alert"><span v-for="company in failures" :key="company.subject.id">{{ company.subject.name }}：{{ company.error }}</span><el-button :disabled="refreshing" @click="refresh">重试读取</el-button></div>

        <section class="workspace-content" :aria-label="activeStage.label">
          <header class="workspace-section-heading"><div><h2>{{ activeStage.label }}</h2><p>{{ guidance }}</p></div></header>

          <section v-if="stage === 'prepare' && !error" class="workspace-task-section" data-testid="workspace-tasks" aria-label="本月资料准备">
            <header class="workspace-task-heading"><h3>按顺序准备资料</h3><el-checkbox v-model="includeComplete">显示已完成的事项</el-checkbox></header>
            <PayrollPreparationGuide :companies="rows" :suspended="suspended || detailOpen" :include-complete="includeComplete" @open-task="openTask" @show-calculation="selectStage('calculate')" />
          </section>
          <section v-else-if="stage !== 'prepare' && !error" class="workspace-task-section" data-testid="workspace-tasks" :aria-label="activeStage.label + '办理事项'">
            <div class="workspace-stage-controls"><el-checkbox v-model="includeComplete">显示已完成的事项</el-checkbox></div>
            <PayrollStageTasks :companies="rows" :stage="stage" :suspended="suspended || detailOpen" :include-complete="includeComplete" @open-task="openTask" />
          </section>

          <section v-if="stage === 'calculate' || stage === 'check'" class="workspace-results-section" :aria-label="stage === 'check' ? '待核对人员' : '本月工资总表'">
            <h3>{{ stage === 'check' ? '待核对人员' : '本月工资总表' }}</h3>
            <PayrollWorkspaceResults :subjects="visibleSubjects" :month="month" :refresh-key="refreshKey" :suspended="suspended" :mode="stage === 'check' ? 'issues' : 'all'" @open="openPerson" />
          </section>

          <details v-if="stage === 'prepare' && rosterCompanies.length" class="workspace-roster" aria-label="发薪人员核对">
            <summary>回看已审发薪人员名单</summary>
            <div class="workspace-roster-companies"><el-button v-for="company in rosterCompanies" :key="company.subject.id" :type="rosterCompanyId === company.subject.id ? 'primary' : 'default'" plain @click="rosterCompanyId = rosterCompanyId === company.subject.id ? '' : company.subject.id">{{ company.subject.name }} · 查看名单</el-button></div>
            <PayrollMonthlyRoster v-if="rosterCompany && rosterCompany.summary?.canReadRoster && rosterCompany.summary.roster.canRead" :key="rosterCompany.subject.id + ':' + month" :subject-id="rosterCompany.subject.id" :month="month" :can-read="true" />
          </details>
        </section>
      </main>
      <BusinessDetailDrawer :model-value="detailOpen" title="个人工资明细" variant="workflow" :loading="suspended" @update:model-value="closeDetail">
        <RouterView v-slot="{ Component }"><component :is="Component" v-if="!suspended" @context="detailContext" /></RouterView>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.payroll-workspace { min-width: 0; background: var(--el-bg-color); }
.workspace-header { padding: 16px 18px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.workspace-filters { display: flex; align-items: flex-end; flex-wrap: wrap; gap: 12px; }
.workspace-field { display: grid; gap: 6px; width: 240px; font-size: 13px; }
.workspace-field:first-child { width: 180px; }
.workspace-field :deep(.el-date-editor.el-input), .workspace-field :deep(.el-select) { width: 100%; }
.workspace-context { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin: 14px 0; font-size: 13px; }
.workspace-context strong { font-size: 15px; }.workspace-context > span { color: var(--el-text-color-regular); }
.workspace-process { display: grid; grid-template-columns: repeat(5,minmax(0,1fr)); gap: 4px; overflow-x: auto; }
.workspace-process button { display: flex; align-items: center; gap: 9px; min-width: 0; padding: 12px 8px 14px; border: 0; border-bottom: 3px solid transparent; background: none; color: var(--el-text-color-regular); text-align: left; cursor: pointer; font: inherit; }
.workspace-process button:hover { background: var(--el-fill-color-light); }.workspace-process button:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -3px; }
.workspace-process button[aria-current] { border-bottom-color: var(--el-color-primary); color: var(--el-color-primary); }
.process-number { display: grid; place-items: center; flex: 0 0 25px; width: 25px; height: 25px; border: 1px solid var(--el-border-color); border-radius: 50%; font-size: 12px; font-variant-numeric: tabular-nums; }
.process-number.complete { color: var(--el-color-success-dark-2); border-color: var(--el-color-success-light-5); background: var(--el-color-success-light-9); }
.process-copy { display: grid; gap: 4px; }.process-copy strong { font-size: 14px; font-weight: 600; }.process-copy small { font-size: 12px; color: var(--el-text-color-regular); }
.workspace-content { padding: 18px; min-width: 0; }.workspace-section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 18px; }
.workspace-stage-controls { display: flex; justify-content: flex-end; margin-bottom: 6px; }
.workspace-results-section { margin-top: 22px; padding-top: 16px; border-top: 1px solid var(--el-border-color-lighter); }
.workspace-results-section > h3 { margin-bottom: 12px; }
.workspace-roster > summary { cursor: pointer; font-size: 13px; line-height: 24px; color: var(--el-text-color-regular); }
.workspace-task-group h4 { margin: 12px 0 0; font-size: 14px; font-weight: 600; }
.workspace-calculation-actions { padding-bottom: 12px; margin-bottom: 16px; border-bottom: 1px solid var(--el-border-color-lighter); }.workspace-calculation-actions summary { cursor: pointer; font-size: 13px; line-height: 22px; }.workspace-calculation-links { display: flex; flex-wrap: wrap; gap: 10px 20px; padding-top: 12px; }.workspace-calculation-links > div { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13px; }.workspace-calculation-actions :deep(.el-button) { margin-left: 0; }
.workspace-stage-actions { display: grid; justify-items: end; gap: 7px; flex-shrink: 0; }.workspace-stage-actions small { max-width: 220px; font-size: 12px; color: var(--el-text-color-regular); overflow-wrap: anywhere; }
h2 { font-size: 16px; margin: 0; line-height: 24px; }h3 { font-size: 14px; margin: 0; line-height: 22px; }
.workspace-section-heading p { margin: 6px 0 0; font-size: 13px; line-height: 22px; color: var(--el-text-color-regular); max-width: 76ch; }
.workspace-feedback { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding: 14px 18px; font-size: 13px; line-height: 22px; border-bottom: 1px solid var(--el-border-color-lighter); }.workspace-feedback.is-error { color: var(--el-color-danger-dark-2); background: var(--el-color-danger-light-9); }
.workspace-task-section { margin-top: 18px; }.workspace-task-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 6px; }.workspace-task-heading > span { font-size: 12px; color: var(--el-text-color-regular); }
.workspace-task { display: grid; grid-template-columns: minmax(195px,1.3fr) minmax(240px,2fr) minmax(150px,1fr) auto; align-items: start; gap: 14px; padding: 14px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.workspace-task-title { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; font-size: 13px; }.workspace-task-title > span { flex-basis: 100%; color: var(--el-text-color-regular); }
.workspace-task p { margin: 0; font-size: 13px; line-height: 21px; }.workspace-task-meta { display: grid; gap: 5px; font-size: 12px; line-height: 20px; color: var(--el-text-color-regular); }
.workspace-task :deep(.el-button) { height: auto; min-height: 24px; justify-self: start; }.workspace-empty { margin: 0; padding: 18px 0; font-size: 13px; line-height: 23px; color: var(--el-text-color-regular); }
.workspace-roster { margin-top: 22px; border-top: 1px solid var(--el-border-color-lighter); padding-top: 16px; }.workspace-roster-companies { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; }.workspace-roster-companies :deep(.el-button + .el-button) { margin-left: 0; }
.payroll-workspace p, .payroll-workspace strong, .payroll-workspace span { min-width: 0; overflow-wrap: anywhere; }.payroll-workspace :deep(.el-button > span) { white-space: normal; overflow-wrap: anywhere; }
@media (max-width: 1100px) { .workspace-task { grid-template-columns: minmax(170px,1fr) minmax(220px,2fr) auto; }.workspace-task-meta { grid-column: 2; }.workspace-task > :deep(.el-button) { grid-column: 3; grid-row: 1; } }
@media (max-width: 768px) {
  .workspace-header { padding: 14px 14px 0; }.workspace-content { padding: 14px; }.workspace-field, .workspace-field:first-child { width: calc(50% - 6px); }.workspace-filters > .el-button { min-height: 40px; }
  .workspace-process { grid-template-columns: repeat(3,minmax(0,1fr)); }.workspace-process button { min-height: 64px; padding: 10px 4px; }.process-copy strong { font-size: 13px; }
  .workspace-section-heading { flex-wrap: wrap; gap: 12px; }.workspace-stage-actions { justify-items: start; }.workspace-stage-actions :deep(.el-button) { min-height: 44px; }
  .workspace-task { display: flex; flex-direction: column; gap: 8px; padding: 14px 0; }.workspace-task-title > span { flex-basis: auto; }.workspace-task-meta { display: flex; flex-wrap: wrap; gap: 8px 16px; }.workspace-task :deep(.el-button) { min-height: 44px; }
  .workspace-roster-companies :deep(.el-button) { min-height: 44px; max-width: 100%; }.workspace-task-heading { align-items: flex-start; flex-wrap: wrap; }
  .workspace-calculation-links > div { width: 100%; justify-content: space-between; }.workspace-calculation-actions :deep(.el-button) { min-height: 44px; }
}
</style>
