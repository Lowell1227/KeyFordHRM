<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useAuthStore } from '@/stores/auth.store';
import { payrollMonthlyApi } from '@/api/payroll-monthly.api';
import { payrollError } from '@/api/payroll.api';
import type { PayrollAccess } from '@/types/payroll.types';
import type { PayrollMonthlySummary } from '@/types/payroll-monthly.types';

const props = defineProps<{ subjects: PayrollAccess['subjects']; month: string; selected: string; refreshKey: number; suspended?: boolean; currentBusy?: boolean; current?: PayrollMonthlySummary }>();
const emit = defineEmits<{ select: [subjectId: string] }>();
const auth = useAuthStore();
type CompanyRow = { id: string; state: 'loading' | 'ready' | 'error'; summary?: PayrollMonthlySummary; error?: string };
const rows = ref<CompanyRow[]>([]);
let sequence = 0, disposed = false;

async function load() {
  const request = ++sequence, month = props.month;
  rows.value = [];
  if (disposed || props.suspended || !auth.token || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
  const ids = [...new Set(props.subjects.map(subject => subject.id))];
  rows.value = ids.map(id => ({ id, state: 'loading' }));
  await Promise.all(ids.map(async id => {
    let row: CompanyRow;
    try {
      const summary = await payrollMonthlyApi.monthly(id, month);
      if (summary.subjectId !== id || summary.month !== month || !Array.isArray(summary.steps)) throw new Error('返回的公司或月份不一致，请重新核对');
      row = { id, state: 'ready', summary };
    } catch (cause) {
      row = { id, state: 'error', error: await payrollError(cause) };
    }
    if (!disposed && request === sequence) rows.value = rows.value.map(current => current.id === id ? row : current);
  }));
}
watch([() => props.subjects.map(subject => subject.id).join(':'), () => props.month, () => props.refreshKey, () => props.suspended,
  () => auth.token, () => auth.user?.id], load, { immediate: true, flush: 'sync' });
onScopeDispose(() => { disposed = true; sequence++; rows.value = []; });

const companies = computed(() => rows.value.map(row => {
  const summary = row.state === 'ready' && props.current?.subjectId === row.id && props.current.month === props.month ? props.current : row.summary;
  const step = summary?.steps.find(item => item.status === 'blocked') ?? summary?.steps.find(item => item.status === 'unavailable')
    ?? summary?.steps.find(item => item.status !== 'complete');
  return { ...row, name: props.subjects.find(subject => subject.id === row.id)?.name ?? '',
    stage: row.state === 'loading' ? '正在核对…' : row.state === 'error' ? '待核实' : step?.label ?? '当前步骤已完成',
    detail: row.state === 'error' ? row.error : step?.detail || summary?.blockedReasons[0] || '当前没有待办',
    handler: step?.handler };
}));
function selectCompany(id: string) {
  if (!disposed && !props.suspended && auth.token && props.subjects.some(subject => subject.id === id)) emit('select', id);
}
</script>

<template>
  <section v-if="subjects.length > 1" class="company-progress" aria-label="各公司办理进度" data-testid="payroll-company-progress">
    <div class="company-progress__heading"><h2>各公司办理进度</h2><span>工资归属月 {{ month }}</span></div>
    <p v-if="suspended" role="status">正在核对授权公司…</p>
    <ul>
      <li v-for="row in companies" :key="row.id" :data-company="row.id" :aria-current="selected === row.id ? 'true' : undefined">
        <div class="company-progress__company"><strong>{{ row.name }}</strong><span>{{ row.stage }}</span></div>
        <div class="company-progress__detail"><p>{{ row.detail }}</p><span v-if="row.handler">当前办理人：{{ row.handler }}</span></div>
        <el-button :disabled="row.state === 'loading' || (selected === row.id && currentBusy)" :type="selected === row.id ? 'primary' : 'default'" plain @click="selectCompany(row.id)">{{ selected === row.id ? '刷新本公司' : '查看进度' }}</el-button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.company-progress { border: 1px solid var(--el-border-color); border-radius: 8px; background: var(--el-bg-color); padding: 12px 16px; }
.company-progress__heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 16px; }
.company-progress__heading h2 { margin: 0; font-size: 14px; font-weight: 600; }
.company-progress__heading > span, .company-progress__detail > span { color: var(--el-text-color-regular); font-size: 12px; }
.company-progress ul { list-style: none; margin: 8px 0 0; padding: 0; }
.company-progress li { display: grid; grid-template-columns: minmax(140px, 1fr) minmax(0, 3fr) auto; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid var(--el-border-color-lighter); }
.company-progress__company { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; min-width: 0; overflow-wrap: anywhere; }
.company-progress__company strong { font-size: 13px; }
.company-progress__company > span { color: var(--el-text-color-regular); font-size: 12px; }
.company-progress__detail { min-width: 0; overflow-wrap: anywhere; }
.company-progress__detail p { margin: 0; font-size: 13px; line-height: 1.6; }
@media (max-width: 767px) {
  .company-progress { padding: 12px; }
  .company-progress li { grid-template-columns: minmax(0, 1fr) auto; gap: 6px 12px; }
  .company-progress__detail { grid-column: 1; }
  .company-progress li > .el-button { grid-column: 2; grid-row: 1 / 3; min-height: 44px; margin: 0; }
}
</style>
