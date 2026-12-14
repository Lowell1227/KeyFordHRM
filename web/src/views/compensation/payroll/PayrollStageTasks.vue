<script setup lang="ts">
import { computed } from 'vue';
import type { WorkspaceCompany } from './payroll-workspace';
import { currentStageTask, payrollStagePresentation, type PayrollTaskStage, type StageTaskItem } from './payroll-stage-presentation';

const props = defineProps<{ companies: WorkspaceCompany[]; stage: PayrollTaskStage; suspended: boolean; includeComplete: boolean }>();
const emit = defineEmits<{ 'open-task': [item: StageTaskItem] }>();
const presentation = computed(() => payrollStagePresentation(props.companies, props.stage, props.includeComplete));
function openTask(item: StageTaskItem) {
  const current = currentStageTask(props.companies, props.stage, item, props.suspended);
  if (current) emit('open-task', current);
}
function tone(status: string) { return status === 'complete' ? 'success' : ['blocked', 'unavailable', 'restricted'].includes(status) ? 'warning' : 'info'; }
</script>

<template>
  <section class="stage-tasks" :aria-label="presentation.heading" data-testid="payroll-stage-tasks" :data-stage="stage" :aria-busy="suspended">
    <div class="stage-instructions"><p><strong>这一步要做什么</strong>{{ presentation.whatToDo }}</p><p><strong>完成标志</strong>{{ presentation.completionSignal }}</p></div>
    <header class="stage-tasks-heading"><h3>{{ presentation.heading }}</h3><span>{{ presentation.overview }}</span></header>
    <ul v-if="presentation.rows.length" class="stage-company-list">
      <li v-for="row in presentation.rows" :key="row.id" class="stage-company" :data-company-id="row.id">
        <div class="stage-company-name"><strong>{{ row.companyName }}</strong><el-tag size="small" :type="tone(row.status)">{{ row.statusLabel }}</el-tag></div>
        <div class="stage-company-detail"><p>{{ row.detail }}</p><p v-if="row.roleHelp" class="stage-role-help">{{ row.roleHelp }}</p><span v-if="row.handler">{{ row.status === 'waiting' ? '等待' : '办理人' }}：{{ row.handler }}</span><span v-if="row.item?.countText" class="stage-count">{{ row.item.countText }}</span></div>
        <el-button v-if="row.item?.to" link type="primary" :disabled="suspended" @click="openTask(row.item)">{{ row.actionLabel }}</el-button>
      </li>
    </ul>
    <p v-else class="stage-empty" role="status">{{ presentation.emptyText }}</p>
  </section>
</template>

<style scoped>
.stage-tasks { min-width: 0; }
.stage-instructions { display: grid; gap: 6px; margin-bottom: 18px; font-size: 13px; line-height: 1.7; }
.stage-instructions p, .stage-company-detail p { margin: 0; }
.stage-instructions strong { display: inline-block; margin-right: 12px; }
.stage-instructions p + p { color: var(--el-text-color-secondary); }
.stage-tasks-heading { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; }
.stage-tasks-heading h3 { margin: 0; font-size: 14px; }
.stage-tasks-heading > span, .stage-empty { font-size: 12px; line-height: 1.7; color: var(--el-text-color-secondary); }
.stage-company-list { list-style: none; padding: 0; margin: 8px 0 0; }
.stage-company { display: grid; grid-template-columns: minmax(150px, 1fr) minmax(0, 2.7fr) auto; align-items: start; gap: 12px 18px; padding: 14px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.stage-company-name { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13px; }
.stage-company-detail { min-width: 0; font-size: 13px; line-height: 1.7; }
.stage-role-help, .stage-company-detail > span { color: var(--el-text-color-secondary); font-size: 12px; }
.stage-company-detail .stage-role-help { margin-top: 4px; }
.stage-count { margin-left: 14px; }
.stage-company :deep(.el-button) { margin-left: 0; height: auto; min-height: 24px; white-space: normal; text-align: left; }
.stage-company p, .stage-company strong { overflow-wrap: anywhere; }
@media (max-width: 680px) {
  .stage-company { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .stage-company :deep(.el-button) { justify-self: start; min-height: 44px; }
  .stage-instructions strong { margin-right: 8px; }
}
</style>
