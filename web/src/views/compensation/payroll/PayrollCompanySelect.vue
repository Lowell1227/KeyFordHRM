<script setup lang="ts">
import { computed } from 'vue';
import type { PayrollSubject } from '@/types/payroll.types';
import { companySelectionFromIds } from './payroll-company-selection';

const props = defineProps<{ modelValue: string[]; subjects: PayrollSubject[]; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>();
const selectedCount = computed(() => props.subjects.filter(subject => props.modelValue.includes(subject.id)).length);
const allSelected = computed(() => props.subjects.length > 0 && selectedCount.value === props.subjects.length && props.modelValue.length === props.subjects.length);
const someSelected = computed(() => selectedCount.value > 0 && !allSelected.value);
const selectionLabel = computed(() => allSelected.value ? `全选（${selectedCount.value}家）`
  : !props.modelValue.length ? '' : props.modelValue.length === 1 ? props.subjects.find(subject => subject.id === props.modelValue[0])?.name ?? '所选公司待核实'
    : `已选${props.modelValue.length}家`);
function changeSelection(value: unknown) {
  const selection = companySelectionFromIds(value);
  if (!props.disabled && selection.kind === 'selected' && selection.ids.every(id => props.subjects.some(subject => subject.id === id))) emit('update:modelValue', selection.ids);
}
function toggleAll(value: unknown) {
  if (!props.disabled) changeSelection(value === true ? props.subjects.map(subject => subject.id) : []);
}
</script>

<template>
  <el-select :model-value="modelValue" multiple :disabled="disabled" aria-label="发薪公司" placeholder="请选择发薪公司"
    data-testid="payroll-company-select" class="payroll-company-select" @update:model-value="changeSelection">
    <template #header>
      <el-checkbox :model-value="allSelected" :indeterminate="someSelected" :disabled="disabled || !subjects.length"
        aria-label="全选发薪公司" data-testid="payroll-company-select-all" @change="toggleAll">全选 <span class="company-count">{{ subjects.length }}家</span></el-checkbox>
    </template>
    <template #tag><span v-if="selectionLabel" class="company-selection-label">{{ selectionLabel }}</span></template>
    <el-option v-for="subject in subjects" :key="subject.id" :label="subject.name" :value="subject.id">
      <span class="company-option"><span class="company-option-check" :class="{ 'is-checked': modelValue.includes(subject.id) }" aria-hidden="true">{{ modelValue.includes(subject.id) ? '✓' : '' }}</span><span>{{ subject.name }}</span></span>
    </el-option>
  </el-select>
</template>

<style scoped>
.payroll-company-select { width: 100%; min-width: 0; }
.company-selection-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.company-count { margin-left: 8px; color: var(--el-text-color-secondary); font-size: 12px; }
.company-option { display: flex; align-items: center; gap: 8px; min-width: 0; }
.company-option > span:last-child { overflow: hidden; text-overflow: ellipsis; }
.company-option-check { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; flex: 0 0 14px; width: 14px; height: 14px; border: 1px solid var(--el-border-color); border-radius: 2px; font-size: 11px; line-height: 1; }
.company-option-check.is-checked { background: var(--el-color-primary); border-color: var(--el-color-primary); color: var(--el-color-white); }
</style>
