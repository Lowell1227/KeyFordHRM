<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ArrowRight, RefreshRight } from '@element-plus/icons-vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import { useAuthStore } from '@/stores/auth.store';
import { payrollError } from '@/api/payroll.api';
import { payrollMonthlyApi } from '@/api/payroll-monthly.api';
import type { PayrollMonthlyLink, PayrollMonthlyRosterResult, PayrollMonthlyRosterRow, PayrollRosterStatus } from '@/types/payroll-monthly.types';
import { monthlyTarget, rosterLabels } from './payroll-monthly-presentation';

const props = defineProps<{ subjectId: string; month: string; canRead: boolean }>();
const auth = useAuthStore(), router = useRouter();
const data = ref<PayrollMonthlyRosterResult>(), error = ref(''), busy = ref(false);
const page = ref(1), pageSize = ref(20), status = ref<PayrollRosterStatus | ''>('');
const rows = computed(() => data.value?.rows ?? []);
let sequence = 0, disposed = false;
function clear() { sequence++; data.value = undefined; error.value = ''; busy.value = false; }
watch([() => props.subjectId, () => props.month, () => props.canRead, () => auth.token, () => auth.user?.id], () => {
  clear(); page.value = 1; status.value = '';
}, { flush: 'sync' });
watch(status, () => { page.value = 1; }, { flush: 'sync' });
watch(pageSize, () => { page.value = 1; }, { flush: 'sync' });
watch([page, pageSize, status], clear, { flush: 'sync' });
watch([() => props.subjectId, () => props.month, () => props.canRead, () => auth.token, () => auth.user?.id, page, pageSize, status], () => { void load(); }, { immediate: true });
onScopeDispose(() => { disposed = true; clear(); });
async function load() {
  if (busy.value || disposed || !props.canRead || !props.subjectId || !auth.token) return;
  const request = ++sequence, subject = props.subjectId, period = props.month;
  const current = () => !disposed && request === sequence && props.canRead;
  data.value = undefined; error.value = ''; busy.value = true;
  try {
    const result = await payrollMonthlyApi.roster({ subjectId: subject, month: period, page: page.value, pageSize: pageSize.value, ...(status.value ? { status: status.value } : {}) });
    if (!current()) return;
    if (result.subjectId !== subject || result.month !== period) throw new Error('返回的名单公司或月份不一致，请刷新核实');
    const lastPage = Math.max(1, Math.ceil(result.total / pageSize.value));
    if (page.value > lastPage) { page.value = lastPage; return; }
    data.value = result;
  } catch (cause) {
    const message = await payrollError(cause);
    if (current()) error.value = message;
  } finally { if (current()) busy.value = false; }
}
function openLink(link: PayrollMonthlyLink) {
  const target = monthlyTarget(link, props.subjectId, props.month);
  window.open(router.resolve(target).href, '_blank', 'noopener,noreferrer');
}
function workPeriod(row: PayrollMonthlyRosterRow) {
  if (!row.workDates.length) return '待核实';
  const dates = [...row.workDates].sort();
  return dates.length === 1 ? dates[0] : `${dates[0]} 至 ${dates[dates.length - 1]}（${dates.length}天）`;
}
const assignmentLabels = { company: '公司归属', individual: '人员例外' };
</script>

<template>
  <section v-if="canRead" class="monthly-roster" aria-label="发薪名单明细" data-testid="monthly-roster" :aria-busy="busy">
    <header class="roster-toolbar">
      <el-select v-model="status" aria-label="名单状态" class="roster-filter">
        <el-option label="全部状态" value="" />
        <el-option v-for="(label, key) in rosterLabels" :key="key" :value="key" :label="label" />
      </el-select>
      <el-tooltip content="刷新名单"><el-button :icon="RefreshRight" aria-label="刷新名单" :disabled="busy" @click="load" /></el-tooltip>
      <span v-if="data" class="roster-coverage">{{ data.scopeCoverage === 'all_candidates' ? '已授权候选范围' : '当前发薪公司范围' }} · 共 {{ data.total }} 人</span>
    </header>
    <div v-if="error" class="roster-feedback" role="alert" data-testid="monthly-roster-error">
      <span>{{ error }}</span><el-button :icon="RefreshRight" :disabled="busy" @click="load">重试名单</el-button>
    </div>
    <p v-else-if="busy" class="roster-feedback" role="status">正在核对名单…</p>
    <template v-else-if="data">
      <div class="desktop-result-table">
        <el-table :data="rows" row-key="employeeId" empty-text="当前状态下没有人员" data-testid="monthly-roster-table">
          <el-table-column label="员工" min-width="150"><template #default="{ row }"><strong>{{ row.name }}</strong><div class="roster-muted">{{ row.employeeNo || '工号待核' }}</div></template></el-table-column>
          <el-table-column label="核对状态" min-width="150"><template #default="{ row }">{{ rosterLabels[row.status as PayrollRosterStatus] }}</template></el-table-column>
          <el-table-column prop="reason" label="依据 / 待核原因" min-width="240" />
          <el-table-column label="归属依据" min-width="120"><template #default="{ row }">{{ row.assignmentSource ? assignmentLabels[row.assignmentSource as 'company' | 'individual'] : '待核实' }}</template></el-table-column>
          <el-table-column label="适用日期" min-width="210"><template #default="{ row }">{{ workPeriod(row as PayrollMonthlyRosterRow) }}</template></el-table-column>
          <el-table-column label="办理" width="150"><template #default="{ row }"><el-button v-if="row.action && data.canConfigure" link type="primary" :icon="ArrowRight" title="在新标签页打开" @click="openLink(row.action)">{{ row.action.label }}</el-button><span v-else class="roster-muted">{{ row.status === 'unassigned' || row.status === 'conflict' ? '待有权人员核对' : '—' }}</span></template></el-table-column>
        </el-table>
      </div>
      <div class="mobile-result-list" data-testid="monthly-roster-mobile">
        <MobileResultCard v-for="row in rows" :key="row.employeeId">
          <template #title>{{ row.name }}<div class="roster-muted">{{ row.employeeNo || '工号待核' }}</div></template>
          <template #status><el-tag :type="row.status === 'included' ? 'success' : row.status === 'excluded' ? 'info' : 'warning'">{{ rosterLabels[row.status] }}</el-tag></template>
          <div class="mobile-result-field"><span class="mobile-result-field__label">核对依据</span><span class="mobile-result-field__value">{{ row.reason }}</span></div>
          <div class="mobile-result-field"><span class="mobile-result-field__label">适用日期</span><span class="mobile-result-field__value">{{ workPeriod(row) }}</span></div>
          <template v-if="row.action && data.canConfigure" #actions><el-button link type="primary" :icon="ArrowRight" title="在新标签页打开" @click="openLink(row.action)">{{ row.action.label }}</el-button></template>
        </MobileResultCard>
        <p v-if="!rows.length" class="roster-feedback">当前状态下没有人员</p>
      </div>
      <ListPagination v-model:current-page="page" v-model:page-size="pageSize" :total="data.total" :disabled="busy" />
    </template>
  </section>
</template>

<style scoped>
.monthly-roster { min-width: 0; padding: 16px; }
.roster-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 12px; }
.roster-filter { width: 200px; max-width: 100%; }
.roster-coverage, .roster-muted { font-size: 13px; color: var(--el-text-color-secondary); line-height: 22px; }
.roster-feedback { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px 0; font-size: 14px; }
.roster-feedback[role="alert"] { color: var(--el-color-danger); }
.monthly-roster :deep(.cell) { overflow-wrap: anywhere; }
.monthly-roster :deep(.el-button > span) { white-space: normal; overflow-wrap: anywhere; text-align: left; }
@media (max-width: 768px) { .monthly-roster { padding: 14px; } .mobile-result-list { display: grid; gap: 10px; } }
</style>
