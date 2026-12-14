<script setup lang="ts">
import { computed } from 'vue';
import type { PayrollWorkCalendar } from '@/types/payroll.types';
import { workCalendarCells } from './payroll-work-calendar-form';

const props = defineProps<{ month: string; modelValue?: PayrollWorkCalendar; error?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: PayrollWorkCalendar] }>();
const cells = computed(() => workCalendarCells(props.month));
const dates = computed(() => cells.value.filter((value): value is string => !!value));
const calendar = computed<PayrollWorkCalendar>(() => props.modelValue ?? {
  sourceVersion: '', evidenceRef: '', days: dates.value.map(workDate => ({ workDate, units: '0' })),
});
const total = computed(() => calendar.value.days.reduce((sum, day) => sum + Math.round(Number(day.units) * 10000), 0) / 10000);
function reference(key: 'sourceVersion' | 'evidenceRef', value: string) {
  emit('update:modelValue', { ...calendar.value, [key]: value });
}
function toggle(workDate: string, checked: boolean | string | number) {
  const previous = new Map(calendar.value.days.map(day => [day.workDate, day.units]));
  emit('update:modelValue', { ...calendar.value, days: dates.value.map(date => {
    const units = previous.get(date) ?? '0';
    return { workDate: date, units: date === workDate ? checked ? Number(units) > 0 ? units : '1' : '0' : units };
  }) });
}
</script>
<template>
  <section data-testid="payroll-work-calendar">
    <h3>{{ month }} 工作日日历</h3>
    <div class="reference-grid">
      <el-form-item label="日历来源编号" required><el-input :model-value="calendar.sourceVersion" maxlength="200" placeholder="例如：11月已核定排班表" @update:model-value="reference('sourceVersion', $event)" /></el-form-item>
      <el-form-item label="日历确认依据" required><el-input :model-value="calendar.evidenceRef" maxlength="200" placeholder="填写已核定排班或工作日安排的依据" @update:model-value="reference('evidenceRef', $event)" /></el-form-item>
    </div>
    <p class="calendar-note">保存草稿前需填写来源与依据，并核对整月应出勤日期。编号用于追溯来源，与工资资料的修订版本不同。</p>
    <el-form-item label="应出勤日期" required :error="error">
      <div class="workdays">
        <span v-for="weekday in ['一','二','三','四','五','六','日']" :key="weekday" class="weekday" aria-hidden="true">周{{ weekday }}</span>
        <template v-for="(date, index) in cells" :key="index">
          <el-checkbox v-if="date" :aria-label="date" :data-work-date="date" :model-value="Number(calendar.days.find(day => day.workDate === date)?.units ?? 0) > 0" @change="toggle(date, $event)">{{ Number(date.slice(-2)) }}日</el-checkbox>
          <span v-else class="empty-day" aria-hidden="true" />
        </template>
      </div>
    </el-form-item>
    <p class="calendar-note">按已核定安排选择，周末和节假日不自动判定为休息或出勤。</p>
    <p class="total">整月应出勤：<strong>{{ total }}</strong> 天</p>
  </section>
</template>
<style scoped>
.reference-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.workdays { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); width: 100%; gap: 4px; }
.weekday { text-align: center; color: var(--el-text-color-secondary); font-size: 12px; }
.workdays :deep(.el-checkbox) { margin-right: 0; min-width: 0; min-height: 44px; justify-content: center; }
.workdays :deep(.el-checkbox__label) { padding-left: 4px; }
.calendar-note { margin: 0 0 12px; color: var(--el-text-color-regular); font-size: 12px; line-height: 1.6; }
h3 { font-size: 15px; margin: 18px 0 12px; }
.total { margin: 0 0 16px; color: var(--el-text-color-regular); font-size: 14px; }
@media (max-width: 600px) { .reference-grid { grid-template-columns: minmax(0, 1fr); gap: 0; } .workdays { gap: 2px; } .workdays :deep(.el-checkbox__label) { padding-left: 2px; font-size: 12px; } }
</style>
