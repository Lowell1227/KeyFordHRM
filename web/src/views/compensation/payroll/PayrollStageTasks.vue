<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { WorkspaceCompany } from './payroll-workspace';
import { currentStageTask, payrollStagePresentation, type PayrollIssueCounts, type PayrollTaskStage, type StageTaskItem } from './payroll-stage-presentation';
import PayrollTaskCounts from './PayrollTaskCounts.vue';
import PayrollTaskGuideDrawer from './PayrollTaskGuideDrawer.vue';
import PayrollTaskSection from './PayrollTaskSection.vue';

const props = defineProps<{ companies: WorkspaceCompany[]; stage: PayrollTaskStage; suspended: boolean; issueCounts?: PayrollIssueCounts }>();
const emit = defineEmits<{ 'open-task': [item: StageTaskItem]; 'return-calculation': [companyId: string]; 'open-issues': [companyId: string]; 'show-preparation': [] }>();
const presentation = computed(() => payrollStagePresentation(props.companies, props.stage, props.issueCounts));
const guideOpen = ref(false);
watch([() => props.stage, () => props.suspended, () => JSON.stringify(props.companies.map(company => [company.subject.id, company.summary?.month, company.summary?.purpose]))], () => { guideOpen.value = false; });
function openGuide() { if (!props.suspended) guideOpen.value = true; }
function openTask(item: StageTaskItem) {
  const current = currentStageTask(props.companies, props.stage, item, props.suspended);
  if (current) emit('open-task', current);
}
function returnCalculation(companyId: string) {
  if (!props.suspended && props.stage === 'check' && presentation.value.rows.some(row => row.id === companyId && row.returnToCalculation)) emit('return-calculation', companyId);
}
function openIssues(companyId: string) {
  if (!props.suspended && presentation.value.rows.some(row => row.id === companyId && row.issueCount)) emit('open-issues', companyId);
}
function showPreparation(companyId: string) {
  if (!props.suspended && presentation.value.rows.some(row => row.id === companyId && row.showPreparation)) emit('show-preparation');
}
function tone(status: string, canAct: boolean) { return status === 'complete' ? 'success' : canAct || ['unavailable', 'restricted'].includes(status) ? 'warning' : 'info'; }
</script>

<template>
  <div class="stage-tasks" data-testid="payroll-stage-tasks" :data-stage="stage" :aria-busy="suspended">
    <PayrollTaskSection :title="presentation.heading" :number="1" :has-rows="presentation.rows.length > 0" guide-label="办理说明" :guide-disabled="suspended" @guide="openGuide">
      <template #summary>
        <span v-if="presentation.rows.length" class="stage-company-count">{{ presentation.rows.length }} 家公司</span>
        <PayrollTaskCounts v-if="presentation.hasKnownTasks" :pending="presentation.pendingCount" :complete="presentation.completeCount" :other="presentation.other" />
        <span v-else-if="presentation.other.length" class="stage-other-status">{{ presentation.other.join(' · ') }}</span>
      </template>
      <div v-for="row in presentation.rows" :key="row.id" class="stage-company payroll-task-row" :data-company-id="row.id"
        tabindex="-1" :data-return-row="row.id + '.' + stage">
        <strong class="stage-company-name">{{ row.companyName }}</strong><div class="stage-company-status"><el-tag size="small" :type="tone(row.status, row.canAct)">{{ row.statusLabel }}</el-tag></div>
        <div class="stage-company-detail"><p>{{ row.detail }}</p><p v-if="row.roleHelp" class="stage-role-help">{{ row.roleHelp }}</p><span v-if="row.handler">{{ stage === 'finish' ? '可办理人' : row.status === 'waiting' ? '等待' : '办理人' }}：{{ row.handler }}</span><span v-if="row.item?.countText" class="stage-count">{{ row.item.countText }}</span></div>
        <div class="stage-company-action payroll-task-action">
          <el-button v-if="row.issueCount" link type="primary" :disabled="suspended" @click="openIssues(row.id)">查看问题</el-button>
          <el-button v-if="row.showPreparation" link type="primary" :disabled="suspended" @click="showPreparation(row.id)">去准备资料</el-button>
          <el-button v-else-if="row.returnToCalculation" link type="primary" :disabled="suspended" @click="returnCalculation(row.id)">返回工资总表</el-button>
          <el-button v-else-if="row.item?.to" link type="primary" :disabled="suspended" title="在新标签页打开" @click="openTask(row.item)">{{ row.actionLabel }}</el-button>
          <span v-else-if="!row.issueCount" class="stage-no-action no-action">—</span>
        </div>
      </div>
      <p v-if="!presentation.rows.length" class="stage-empty" role="status">{{ presentation.emptyText }}</p>
    </PayrollTaskSection>
    <PayrollTaskGuideDrawer v-model="guideOpen" :title="`${presentation.heading} · 办理说明`"><div class="stage-guide-content"><h3>这一步要做什么</h3><p>{{ presentation.whatToDo }}</p><h3>完成标志</h3><p>{{ presentation.completionSignal }}</p></div></PayrollTaskGuideDrawer>
  </div>
</template>

<style scoped>
.stage-tasks { min-width: 0; }
.stage-company-detail p { margin: 0; }
.stage-company-action { display: flex; flex-wrap: wrap; gap: 4px 10px; }
.stage-company-action .el-button + .el-button { margin-left: 0; }
.stage-company-count, .stage-other-status, .stage-empty, .stage-no-action { font-size: 12px; line-height: 1.7; color: var(--el-text-color-secondary); }
.stage-company-count { white-space: nowrap; }
.stage-company-name { min-width: 0; font-size: 13px; line-height: 1.7; }
.stage-company-detail { min-width: 0; font-size: 13px; line-height: 1.7; }
.stage-role-help, .stage-company-detail > span { color: var(--el-text-color-secondary); font-size: 12px; }
.stage-company-detail .stage-role-help { margin-top: 4px; }
.stage-count { margin-left: 14px; }
.stage-company p, .stage-company strong { overflow-wrap: anywhere; }
.stage-guide-content { font-size: 13px; line-height: 1.8; }
.stage-guide-content h3 { margin: 0 0 8px; font-size: 14px; }
.stage-guide-content p { margin: 0 0 24px; }
</style>
