<script setup lang="ts">
defineProps<{ pending: number; complete: number; completeLabel?: string; other?: string[] }>();
</script>

<template>
  <div class="task-counts" data-testid="payroll-task-counts" role="group" aria-label="办理状态统计">
    <span class="task-count-pair">
      <span class="task-count task-count-pending">待办 <b>{{ pending }}</b></span>
      <span class="task-count task-count-complete">{{ completeLabel || '已完成' }} <b>{{ complete }}</b></span>
    </span>
    <span v-for="label in other" :key="label" class="task-count-other">{{ label }}</span>
  </div>
</template>

<style scoped>
.task-counts, .task-count-pair {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.task-counts {
  flex-wrap: wrap;
  font-size: 12px;
  line-height: 20px;
}
.task-count {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 2px 8px;
  border: 1px solid;
  border-radius: 4px;
  white-space: nowrap;
}
.task-count > b { font-weight: 650; font-variant-numeric: tabular-nums; }
.task-count-pending {
  color: #754313;
  background: #fff6e5;
  border-color: #f0d6af;
}
.task-count-complete {
  color: #1b5938;
  background: #edf8f1;
  border-color: #c2e3ce;
}
.task-count-other { color: var(--el-text-color-regular); }
</style>
