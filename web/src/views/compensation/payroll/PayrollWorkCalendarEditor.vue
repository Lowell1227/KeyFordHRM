<script setup lang="ts">
import { computed, shallowRef, toRaw } from 'vue';
import type { PayrollWorkCalendar } from '@/types/payroll.types';
import { weekdayCalendarDraft, workCalendarCells } from './payroll-work-calendar-form';

const props = defineProps<{ month: string; modelValue?: PayrollWorkCalendar; error?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: PayrollWorkCalendar] }>();
const cells = computed(() => workCalendarCells(props.month));
const dates = computed(() => cells.value.filter((value): value is string => !!value));
const calendar = computed<PayrollWorkCalendar>(() => props.modelValue ?? {
  sourceVersion: '', evidenceRef: '', days: dates.value.map(workDate => ({ workDate, units: '0' })),
});
const total = computed(() => calendar.value.days.reduce((sum, day) => sum + Math.round(Number(day.units) * 10000), 0) / 10000);
const canGenerateWeekdays = computed(() => !props.modelValue && dates.value.length > 0);
const needsEvidence = computed(() => !calendar.value.sourceVersion.trim() || !calendar.value.evidenceRef.trim());
const adjustedCalendar = shallowRef<PayrollWorkCalendar>();
const needsEvidenceReview = computed(() => {
  const adjusted = adjustedCalendar.value;
  const current = calendar.value;
  return !!adjusted && toRaw(current.days) === adjusted.days
    && current.sourceVersion.trim() === adjusted.sourceVersion.trim()
    && current.evidenceRef.trim() === adjusted.evidenceRef.trim();
});
function generateWeekdays() {
  if (canGenerateWeekdays.value) emit('update:modelValue', weekdayCalendarDraft(props.month));
}
function reference(key: 'sourceVersion' | 'evidenceRef', value: string) {
  emit('update:modelValue', { ...calendar.value, [key]: value });
}
function toggle(workDate: string, checked: boolean | string | number) {
  const previous = new Map(calendar.value.days.map(day => [day.workDate, day.units]));
  const days = dates.value.map(date => {
    const units = previous.get(date) ?? '0';
    return { workDate: date, units: date === workDate ? checked ? Number(units) > 0 ? units : '1' : '0' : units };
  });
  const adjusted = { ...calendar.value, days };
  if (!needsEvidence.value) adjustedCalendar.value = adjusted;
  emit('update:modelValue', adjusted);
}
</script>
<template>
  <section data-testid="payroll-work-calendar">
    <header class="calendar-heading">
      <h3>{{ month }} 工作日日历</h3>
      <p v-if="total > 0" class="total">整月应出勤：<strong>{{ total }}</strong> 天</p>
    </header>
    <div v-if="canGenerateWeekdays" class="calendar-draft-actions">
      <el-button @click="generateWeekdays">按周一至周五生成待核日历</el-button>
    </div>
    <p v-if="total === 0 || needsEvidence" class="calendar-note" :role="total > 0 ? 'status' : undefined">
      <strong v-if="total > 0">日期待核对</strong><template v-if="total > 0">。 </template>
      按实际排班勾选应出勤日，检查节假日、调休和补班。
    </p>
    <p v-if="error" class="calendar-note calendar-error" role="alert">{{ error }}</p>
    <el-form-item label="应出勤日期" required :error="error && total === 0 ? '至少选择一天应出勤日' : undefined">
      <div class="workdays">
        <span v-for="weekday in ['一','二','三','四','五','六','日']" :key="weekday" class="weekday" aria-hidden="true">周{{ weekday }}</span>
        <template v-for="(date, index) in cells" :key="index">
          <el-checkbox v-if="date" :aria-label="date" :data-work-date="date" :model-value="Number(calendar.days.find(day => day.workDate === date)?.units ?? 0) > 0" @change="toggle(date, $event)">{{ Number(date.slice(-2)) }}日</el-checkbox>
          <span v-else class="empty-day" aria-hidden="true" />
        </template>
      </div>
    </el-form-item>
    <p v-if="needsEvidenceReview" class="calendar-note" role="status">日期已调整，请核实日历来源和确认依据是否仍适用。</p>
    <div class="reference-grid">
      <el-form-item
        label="日历来源编号"
        required
        :error="error && !calendar.sourceVersion.trim() ? '请输入排班表编号或版本' : undefined"
      >
        <el-input :model-value="calendar.sourceVersion" maxlength="200" :placeholder="`如 ${month} 公司排班表 V2`" @update:model-value="reference('sourceVersion', $event)" />
      </el-form-item>
      <el-form-item
        label="日历确认依据"
        required
        :error="error && !calendar.evidenceRef.trim() ? '请输入已核定的排班依据' : undefined"
      >
        <el-input :model-value="calendar.evidenceRef" maxlength="200" placeholder="如已核定的排班表或工作日安排" @update:model-value="reference('evidenceRef', $event)" />
      </el-form-item>
    </div>
    <p class="calendar-note">来源编号对应排班依据，与工资资料的修订版本不同。</p>
  </section>
</template>
<style scoped>
.calendar-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 16px; margin: 0 0 10px; }
.reference-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.workdays { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); width: 100%; gap: 4px; }
.weekday { text-align: center; color: var(--el-text-color-secondary); font-size: 12px; }
.workdays :deep(.el-checkbox) { margin-right: 0; min-width: 0; min-height: 44px; justify-content: center; }
.workdays :deep(.el-checkbox__label) { padding-left: 4px; }
.calendar-note { margin: 0 0 12px; color: var(--el-text-color-regular); font-size: 12px; line-height: 1.6; }
.calendar-error { color: var(--el-color-danger); }
.calendar-draft-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-bottom: 12px; }
h3 { font-size: 15px; margin: 0; }
.total { margin: 0; color: var(--el-text-color-regular); font-size: 14px; }
@media (max-width: 600px) { .reference-grid { grid-template-columns: minmax(0, 1fr); gap: 0; } .workdays { gap: 2px; } .workdays :deep(.el-checkbox__label) { padding-left: 2px; font-size: 12px; } .calendar-draft-actions .el-button { min-height: 44px; } }
</style>
