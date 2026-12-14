<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { WorkspaceCompany } from './payroll-workspace';
import { currentStageTask, payrollStagePresentation, type PayrollTaskStage, type StageTaskItem } from './payroll-stage-presentation';
import PayrollTaskCounts from './PayrollTaskCounts.vue';
import PayrollTaskGuideDrawer from './PayrollTaskGuideDrawer.vue';

const props = defineProps<{ companies: WorkspaceCompany[]; stage: PayrollTaskStage; suspended: boolean }>();
const emit = defineEmits<{ 'open-task': [item: StageTaskItem] }>();
const presentation = computed(() => payrollStagePresentation(props.companies, props.stage));
const guideOpen = ref(false);
watch([() => props.stage, () => props.suspended, () => JSON.stringify(props.companies.map(company => [company.subject.id, company.summary?.month, company.summary?.purpose]))], () => { guideOpen.value = false; });
function openGuide() { if (!props.suspended) guideOpen.value = true; }
function openTask(item: StageTaskItem) {
  const current = currentStageTask(props.companies, props.stage, item, props.suspended);
  if (current) emit('open-task', current);
}
function tone(status: string, canAct: boolean) { return status === 'complete' ? 'success' : canAct || ['unavailable', 'restricted'].includes(status) ? 'warning' : 'info'; }
</script>

<template>
  <section class="stage-tasks" :aria-label="presentation.heading" data-testid="payroll-stage-tasks" :data-stage="stage" :aria-busy="suspended">
    <header class="stage-tasks-heading"><h3>{{ presentation.heading }}</h3><div class="stage-heading-status"><PayrollTaskCounts v-if="presentation.hasKnownTasks" :pending="presentation.pendingCount" :complete="presentation.completeCount" :other="presentation.other" /><span v-else class="stage-other-status">{{ presentation.other.join(' · ') }}</span><el-button link type="primary" :disabled="suspended" data-testid="payroll-stage-guide" @click="openGuide">办理说明</el-button></div></header>
    <div v-if="presentation.rows.length" class="stage-company-columns" aria-hidden="true"><span>发薪公司</span><span>状态</span><span>事项</span><span>操作</span></div>
    <ul v-if="presentation.rows.length" class="stage-company-list">
      <li v-for="row in presentation.rows" :key="row.id" class="stage-company" :data-company-id="row.id">
        <strong class="stage-company-name">{{ row.companyName }}</strong><div class="stage-company-status"><el-tag size="small" :type="tone(row.status, row.canAct)">{{ row.statusLabel }}</el-tag></div>
        <div class="stage-company-detail"><p>{{ row.detail }}</p><p v-if="row.roleHelp" class="stage-role-help">{{ row.roleHelp }}</p><span v-if="row.handler">{{ row.status === 'waiting' ? '等待' : '办理人' }}：{{ row.handler }}</span><span v-if="row.item?.countText" class="stage-count">{{ row.item.countText }}</span></div>
        <div class="stage-company-action"><el-button v-if="row.item?.to" link type="primary" :disabled="suspended" @click="openTask(row.item)">{{ row.actionLabel }}</el-button><span v-else class="stage-no-action">—</span></div>
      </li>
    </ul>
    <p v-else class="stage-empty" role="status">{{ presentation.emptyText }}</p>
    <PayrollTaskGuideDrawer v-model="guideOpen" :title="`${presentation.heading} · 办理说明`"><div class="stage-guide-content"><h3>这一步要做什么</h3><p>{{ presentation.whatToDo }}</p><h3>完成标志</h3><p>{{ presentation.completionSignal }}</p></div></PayrollTaskGuideDrawer>
  </section>
</template>

<style scoped>
.stage-tasks { min-width: 0; }
.stage-company-detail p { margin: 0; }
.stage-tasks-heading { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; }
.stage-tasks-heading h3 { margin: 0; font-size: 14px; }
.stage-heading-status { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; }
.stage-other-status, .stage-empty, .stage-no-action { font-size: 12px; line-height: 1.7; color: var(--el-text-color-secondary); }
.stage-company-list { list-style: none; padding: 0; margin: 0; }
.stage-company-columns, .stage-company { display: grid; grid-template-columns: minmax(120px, 1fr) minmax(92px, .65fr) minmax(0, 2.5fr) minmax(100px, .85fr); align-items: start; gap: 12px 16px; }
.stage-company-columns { margin-top: 14px; padding: 8px 0; border-bottom: 1px solid var(--el-border-color-lighter); color: var(--el-text-color-secondary); font-size: 12px; }
.stage-company { padding: 14px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.stage-company-name { min-width: 0; font-size: 13px; line-height: 1.7; }
.stage-company-detail { min-width: 0; font-size: 13px; line-height: 1.7; }
.stage-role-help, .stage-company-detail > span { color: var(--el-text-color-secondary); font-size: 12px; }
.stage-company-detail .stage-role-help { margin-top: 4px; }
.stage-count { margin-left: 14px; }
.stage-company :deep(.el-button) { margin-left: 0; height: auto; min-height: 24px; white-space: normal; text-align: left; }
.stage-company-action { min-width: 0; }
.stage-company p, .stage-company strong { overflow-wrap: anywhere; }
.stage-guide-content { font-size: 13px; line-height: 1.8; }
.stage-guide-content h3 { margin: 0 0 8px; font-size: 14px; }
.stage-guide-content p { margin: 0 0 24px; }
@media (max-width: 680px) {
  .stage-company-columns { display: none; }
  .stage-company { grid-template-columns: minmax(0, 1fr) auto; gap: 8px 12px; }
  .stage-company-detail, .stage-company-action { grid-column: 1 / -1; }
  .stage-company :deep(.el-button), .stage-heading-status :deep(.el-button) { justify-self: start; min-height: 44px; }
  .stage-company-action:has(.stage-no-action) { display: none; }
}
</style>
