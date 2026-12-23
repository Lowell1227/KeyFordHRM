<script setup lang="ts">
import { computed, ref } from 'vue';
import type { PayrollSubject } from '@/types/payroll.types';
import { companySelectionFromIds } from './payroll-company-selection';

type Option = PayrollSubject & { headcount?: number | null; selectable?: boolean; priority?: number | null };
const props = defineProps<{ modelValue: string[]; subjects: Option[]; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>();
const query = ref('');
const available = computed(() => props.subjects.filter(item => item.selectable !== false));
const groups = computed(() => {
  const matches = props.subjects.filter(item => item.name.toLowerCase().includes(query.value.trim().toLowerCase()));
  const common = matches.filter(item => item.priority != null);
  const others = matches.filter(item => item.priority == null);
  return [
    { label: '常用公司', options: common },
    { label: props.subjects.some(item => item.priority != null) ? '其他公司' : '发薪公司', options: others },
  ].filter(group => group.options.length);
});
const selectedCount = computed(() => available.value.filter(subject => props.modelValue.includes(subject.id)).length);
const allSelected = computed(() => available.value.length > 0 && selectedCount.value === available.value.length && props.modelValue.length === available.value.length);
const someSelected = computed(() => selectedCount.value > 0 && !allSelected.value);
const selectionLabel = computed(() => allSelected.value ? `全选（${selectedCount.value}家）`
  : !props.modelValue.length ? '' : props.modelValue.length === 1 ? props.subjects.find(subject => subject.id === props.modelValue[0])?.name ?? '所选公司待核实'
    : `已选${props.modelValue.length}家`);
function changeSelection(value: unknown) {
  const selection = companySelectionFromIds(value);
  if (!props.disabled && selection.kind === 'selected' && selection.ids.every(id => available.value.some(subject => subject.id === id))) emit('update:modelValue', selection.ids);
}
function toggleAll(value: unknown) {
  if (!props.disabled) changeSelection(value === true ? available.value.map(subject => subject.id) : []);
}
</script>

<template>
  <el-select :model-value="modelValue" multiple :disabled="disabled" aria-label="发薪公司" placeholder="请选择发薪公司"
    data-testid="payroll-company-select" class="payroll-company-select" @update:model-value="changeSelection" @visible-change="query = ''">
    <template #header>
      <el-input v-model="query" placeholder="搜索公司" clearable aria-label="搜索公司" @keydown.stop @click.stop />
      <el-checkbox :model-value="allSelected" :indeterminate="someSelected" :disabled="disabled || !available.length"
        aria-label="全选发薪公司" data-testid="payroll-company-select-all" @change="toggleAll">全选 <span class="company-count">{{ available.length }}家</span></el-checkbox>
    </template>
    <template #tag><span v-if="selectionLabel" class="company-selection-label">{{ selectionLabel }}</span></template>
    <el-option-group v-for="group in groups" :key="group.label" :label="group.label">
      <el-option v-for="subject in group.options" :key="subject.id" :label="subject.name" :value="subject.id" :disabled="subject.selectable === false">
        <span class="company-option">
          <span class="company-option-check" :class="{ 'is-checked': modelValue.includes(subject.id) }" aria-hidden="true">{{ modelValue.includes(subject.id) ? '✓' : '' }}</span>
          <span class="option-name" :title="subject.name">{{ subject.name }}</span>
          <small v-if="subject.selectable === false">本月无人员</small>
          <small v-else-if="subject.headcount != null">{{ subject.headcount }} 人</small>
        </span>
      </el-option>
    </el-option-group>
    <template #empty><p class="empty-options">没有匹配的公司</p></template>
  </el-select>
</template>

<style scoped>
.payroll-company-select { width: 100%; min-width: 0; }
.company-selection-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.company-count { margin-left: 8px; color: var(--el-text-color-secondary); font-size: 12px; }
.company-option { display: flex; align-items: center; gap: 8px; min-width: 0; }
.company-option small { margin-left: auto; color: var(--el-text-color-secondary); }
.empty-options { text-align: center; color: var(--el-text-color-secondary); }
.option-name { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.company-option-check { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; flex: 0 0 14px; width: 14px; height: 14px; border: 1px solid var(--el-border-color); border-radius: 2px; font-size: 11px; line-height: 1; }
.company-option-check.is-checked { background: var(--el-color-primary); border-color: var(--el-color-primary); color: var(--el-color-white); }
</style>
