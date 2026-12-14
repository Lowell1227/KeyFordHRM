<script setup lang="ts">
defineProps<{
  title: string;
  number?: number;
  hasRows: boolean;
  guideLabel: string;
  guideDisabled?: boolean;
}>();

defineEmits<{ guide: [] }>();
</script>

<template>
  <section class="payroll-task-section" :class="{ 'is-numbered': number !== undefined }" :aria-label="title">
    <header class="payroll-task-heading">
      <div class="payroll-task-heading-main">
        <h3><span v-if="number !== undefined" class="payroll-task-number" aria-hidden="true">{{ number }}</span>{{ title }}</h3>
        <slot name="summary" />
      </div>
      <el-button
        class="payroll-task-guide"
        link
        type="primary"
        :aria-label="guideLabel"
        :disabled="guideDisabled"
        @click="$emit('guide')"
      >办理说明</el-button>
    </header>
    <div class="payroll-task-content">
      <div v-if="hasRows" class="payroll-task-columns" aria-hidden="true">
        <span>发薪公司</span>
        <span>状态</span>
        <span>事项</span>
        <span>操作</span>
      </div>
      <slot />
    </div>
  </section>
</template>

<style scoped>
.payroll-task-section {
  --payroll-task-indent: 0px;
  --payroll-task-columns: minmax(110px, 1.05fr) minmax(100px, .9fr) minmax(0, 2.4fr) minmax(108px, 1fr);
  border-top: 1px solid var(--el-border-color-lighter);
  color: var(--el-text-color-primary);
  font-size: 13px;
  line-height: 1.65;
}
.payroll-task-section.is-numbered { --payroll-task-indent: 32px; }
.payroll-task-content {
  container: payroll-task-content / inline-size;
  min-width: 0;
  padding-inline-start: var(--payroll-task-indent);
}
.payroll-task-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px 14px;
  padding: 10px 0 6px;
}
.payroll-task-heading-main,
.payroll-task-heading h3 {
  display: flex;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}
.payroll-task-heading-main { flex-wrap: wrap; }
.payroll-task-heading h3 { margin: 0; font-size: 14px; font-weight: 600; }
.payroll-task-number {
  flex: 0 0 22px;
  border-radius: 50%;
  background: var(--el-fill-color);
  text-align: center;
  font-size: 12px;
  line-height: 22px;
}
.payroll-task-guide { flex: 0 0 auto; margin: 0; }
.payroll-task-columns { display: none; }
:deep(.payroll-task-row) {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 5px 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--el-border-color-extra-light);
}
:deep(.payroll-task-row:last-child) { border-bottom: 0; }
:deep(.payroll-task-row > *) { min-width: 0; overflow-wrap: anywhere; }
:deep(.payroll-task-row > :nth-child(n + 3)) { grid-column: 1 / -1; }
:deep(.payroll-task-row .el-tag) {
  height: auto;
  max-width: 100%;
  min-height: 22px;
  white-space: normal;
}
:deep(.payroll-task-action) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
}
:deep(.payroll-task-action .el-button) {
  height: auto;
  min-height: 24px;
  max-width: 100%;
  margin: 0;
  white-space: normal;
  text-align: left;
}

@container payroll-task-content (min-width: 570px) {
  .payroll-task-columns,
  :deep(.payroll-task-row) {
    display: grid;
    grid-template-columns: var(--payroll-task-columns);
    gap: 10px 14px;
  }
  .payroll-task-columns {
    padding: 3px 0 5px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
  }
  :deep(.payroll-task-row > :nth-child(n + 3)) { grid-column: auto; }
}
@media (max-width: 768px) {
  .payroll-task-heading { padding-block: 4px; }
  .payroll-task-guide,
  :deep(.payroll-task-action .el-button) { min-height: 44px; }
  :deep(.payroll-task-action:has(> .no-action:only-child)) { display: none; }
}
</style>
