<script setup lang="ts">
import { payrollGrantLabels } from '@/types/payroll-grants.types';
defineProps<{ modelValue: string[]; capabilities: string[]; disabled?: boolean }>();
defineEmits<{ 'update:modelValue': [value: string[]] }>();
</script>
<template>
  <el-checkbox-group :model-value="modelValue" class="payroll-capability-options" :disabled="disabled" @update:model-value="$emit('update:modelValue', $event.filter((value): value is string => typeof value === 'string'))">
    <el-checkbox v-for="capability in capabilities" :key="capability" :value="capability">{{ payrollGrantLabels[capability] || capability }}</el-checkbox>
  </el-checkbox-group>
</template>
<style scoped>
.payroll-capability-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; width: 100%; margin-bottom: 10px; }
.payroll-capability-options :deep(.el-checkbox) { margin: 0; height: auto; min-height: 32px; white-space: normal; }
.payroll-capability-options :deep(.el-checkbox__label) { white-space: normal; overflow-wrap: anywhere; }
@media (max-width: 600px) { .payroll-capability-options { grid-template-columns: 1fr; } .payroll-capability-options :deep(.el-checkbox) { min-height: 40px; } }
</style>
