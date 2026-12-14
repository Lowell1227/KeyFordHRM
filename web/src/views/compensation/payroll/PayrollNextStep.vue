<script setup lang="ts">
defineProps<{ message: string; label: string; disabled?: boolean }>();
defineEmits<{ advance: [] }>();
</script>

<template>
  <footer class="payroll-next-step" :class="{ 'payroll-next-step--waiting': disabled }">
    <p>{{ message }}</p>
    <el-button type="primary" :disabled="disabled" @click="$emit('advance')">{{ label }}</el-button>
  </footer>
</template>

<style scoped>
.payroll-next-step {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 16px;
  padding: 12px 14px;
  border: 1px solid var(--el-color-primary-light-7);
  border-radius: 6px;
  background: var(--el-color-primary-light-9);
  color: var(--el-text-color-regular);
  font-size: 13px;
  line-height: 1.65;
}
.payroll-next-step p { margin: 0; overflow-wrap: anywhere; }
.payroll-next-step--waiting {
  border-color: var(--el-border-color-lighter);
  background: var(--el-fill-color-light);
}
.payroll-next-step--waiting :deep(.el-button.is-disabled) {
  --el-button-disabled-text-color: var(--el-text-color-regular);
  --el-button-disabled-bg-color: var(--el-fill-color);
  --el-button-disabled-border-color: var(--el-border-color);
}
.payroll-next-step :deep(.el-button) {
  min-height: 40px;
  margin: 0;
  flex-shrink: 0;
  font-weight: 600;
}
@media (max-width: 768px) {
  .payroll-next-step { align-items: stretch; flex-direction: column; gap: 10px; }
  .payroll-next-step :deep(.el-button) { width: 100%; min-height: 44px; }
}
</style>
