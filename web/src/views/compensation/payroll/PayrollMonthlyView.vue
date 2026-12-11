<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ArrowRight, RefreshRight } from '@element-plus/icons-vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import { useAuthStore } from '@/stores/auth.store';
import { payrollError } from '@/api/payroll.api';
import { payrollMonthlyApi } from '@/api/payroll-monthly.api';
import type { PayrollMonthlyLink, PayrollMonthlyStep, PayrollMonthlySummary } from '@/types/payroll-monthly.types';
import PayrollScope from './PayrollScope.vue';
import PayrollMonthlyRoster from './PayrollMonthlyRoster.vue';
import PayrollCompaniesProgress from './PayrollCompaniesProgress.vue';
import { usePayrollScope } from './usePayrollScope';
import { monthlyCapabilities, monthlyCount, monthlyStatusLabels, monthlyTarget, rosterLabels } from './payroll-monthly-presentation';

const auth = useAuthStore(), router = useRouter();
const { access, subjects, subjectId, month, error: scopeError, loading: scopeLoading, refreshAccess } = usePayrollScope(monthlyCapabilities, { syncQuery: true, persistQuery: true });
const dashboard = ref<PayrollMonthlySummary>();
const loadError = ref(''), busy = ref(false), refreshing = ref(true);
const companyRefreshKey = ref(0);
const loading = computed(() => busy.value || scopeLoading.value || refreshing.value);
const purposeLabels = { reconciliation: '历史工资对账', formal: '正式工资核算', validation: '隔离验证' };
const companyName = computed(() => subjects.value.find(row => row.id === subjectId.value)?.name ?? '未选择发薪公司');
const stepCountUnits: Record<string, string> = { roster: '人', standards: '人', deductions: '人', parameters: '份', approval: '份' };
function stepCount(step: PayrollMonthlyStep) {
  const count = monthlyCount(step.count);
  return count === '待核实' ? count : `${count}${stepCountUnits[step.key] ?? '项'}`;
}
let sequence = 0, disposed = false, refreshFlight: Promise<void> | undefined;

function clear() { sequence++; dashboard.value = undefined; loadError.value = ''; busy.value = false; }
const scope = [subjectId, month, access, () => auth.token, () => auth.user?.id] as const;
watch(scope, clear, { flush: 'sync' });
watch(scope, () => { if (!refreshing.value) void load(); });
onScopeDispose(() => { disposed = true; clear(); });

async function load() {
  if (busy.value || disposed || !subjectId.value || !subjects.value.some(row => row.id === subjectId.value)) return;
  const request = ++sequence, subject = subjectId.value, period = month.value;
  const current = () => !disposed && request === sequence;
  dashboard.value = undefined; loadError.value = ''; busy.value = true;
  try {
    const result = await payrollMonthlyApi.monthly(subject, period);
    if (!current()) return;
    if (result.subjectId !== subject || result.month !== period) throw new Error('返回的发薪公司或月份不一致，请刷新核实');
    dashboard.value = result;
  } catch (cause) {
    const message = await payrollError(cause);
    if (current()) loadError.value = message;
  } finally { if (current()) busy.value = false; }
}
function refresh() {
  if (refreshFlight) return refreshFlight;
  if (busy.value || disposed) return;
  refreshing.value = true; clear();
  refreshFlight = (async () => {
    try {
      await refreshAccess();
      companyRefreshKey.value++;
      // Drain scope watchers while refresh owns the single reload.
      await nextTick();
      if (!disposed) await load();
    } finally { refreshing.value = false; refreshFlight = undefined; }
  })();
  return refreshFlight;
}
function openLink(link: PayrollMonthlyLink) { void router.push(monthlyTarget(link, subjectId.value, month.value)); }
function selectCompany(id: string) {
  if (disposed || scopeLoading.value || refreshing.value || !subjects.value.some(subject => subject.id === id)) return;
  if (subjectId.value === id) void refresh(); else subjectId.value = id;
}
onMounted(refresh);
</script>

<template>
  <BusinessListPage variant="workflow" :loading="loading" scrollable>
    <template #workspace>
      <main class="monthly-workspace" data-testid="payroll-monthly" :aria-busy="loading">
        <header class="monthly-context">
          <PayrollScope v-model:subject="subjectId" v-model:month="month" :subjects="subjects" :disabled="loading" @refresh="refresh" />
          <div class="monthly-context__line">
            <strong>{{ companyName }}</strong><span>工资归属月 {{ month }}</span>
            <el-tag v-if="dashboard" :type="dashboard.purpose === 'formal' ? 'primary' : 'info'" data-testid="monthly-purpose">{{ purposeLabels[dashboard.purpose] }}</el-tag>
            <el-tag v-if="dashboard?.domain === 'validation'" type="warning">隔离预览</el-tag>
          </div>
        </header>
        <PayrollCompaniesProgress :subjects="subjects" :month="month" :selected="subjectId" :refresh-key="companyRefreshKey" :suspended="refreshing" :current-busy="busy" :current="dashboard" @select="selectCompany" />
        <div v-if="scopeError || loadError" class="monthly-feedback" role="alert" data-testid="monthly-error">
          <span>{{ scopeError || loadError }}</span>
          <el-button :icon="RefreshRight" :disabled="loading" @click="refresh">重新加载</el-button>
        </div>
        <div v-else-if="loading" class="monthly-feedback" role="status">正在核对当月办理状态…</div>
        <template v-else-if="dashboard">
          <section class="monthly-next" aria-label="当前办理" data-testid="monthly-next">
            <div>
              <h2>当前办理</h2>
              <ul v-if="dashboard.blockedReasons.length"><li v-for="reason in dashboard.blockedReasons" :key="reason">{{ reason }}</li></ul>
              <p v-else>{{ dashboard.nextAction ? '按当前状态继续办理' : '当前没有可办理事项' }}</p>
            </div>
            <el-button v-if="dashboard.nextAction" type="primary" :icon="ArrowRight" @click="openLink(dashboard.nextAction)">{{ dashboard.nextAction.label }}</el-button>
          </section>
          <section class="monthly-steps" aria-label="月度办理进度" data-testid="monthly-steps">
            <article v-for="step in dashboard.steps" :key="step.key" class="monthly-step" :data-step="step.key">
              <div class="monthly-step__heading"><h3>{{ step.label }}</h3><el-tag :type="step.status === 'complete' ? 'success' : step.status === 'blocked' ? 'warning' : 'info'">{{ monthlyStatusLabels[step.status] }}</el-tag></div>
              <p class="monthly-step__detail">{{ step.detail }}</p>
              <div class="monthly-step__meta"><span>{{ step.key === 'attendance' ? '待核项' : '涉及数量' }}：{{ stepCount(step) }}</span><span>当前办理人：{{ step.handler || (step.status === 'complete' ? '已完成' : '待确认') }}</span></div>
              <el-button v-if="step.to" link type="primary" :icon="ArrowRight" @click="openLink(step.to)">{{ step.to.label }}</el-button>
            </article>
            <p v-if="!dashboard.steps.length" class="monthly-feedback">当前授权范围内没有办理步骤</p>
          </section>
          <section class="monthly-roster-summary" aria-label="名单汇总" data-testid="monthly-roster-summary">
            <h2>发薪名单核对</h2>
            <p class="monthly-muted">{{ dashboard.roster.scopeCoverage === 'all_candidates' ? '名单范围：已授权候选人员' : '名单范围：当前发薪公司' }}</p>
            <dl><div v-for="(label, key) in rosterLabels" :key="key"><dt>{{ label }}</dt><dd>{{ monthlyCount(dashboard.roster[key]) }}</dd></div></dl>
            <p v-if="!dashboard.canReadRoster" class="monthly-muted">当前账号不可查看发薪名单明细</p>
          </section>
          <PayrollMonthlyRoster v-if="dashboard.canReadRoster && dashboard.roster.canRead" :key="`${subjectId}:${month}`" :subject-id="subjectId" :month="month" :can-read="dashboard.canReadRoster" />
        </template>
        <p v-else class="monthly-feedback">请选择有薪酬授权的发薪公司</p>
      </main>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.monthly-workspace { min-width: 0; background: var(--el-bg-color); }
.monthly-context, .monthly-next, .monthly-roster-summary { padding: 16px; border-bottom: 1px solid var(--el-border-color-lighter); }
.monthly-context__line { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-top: 12px; font-size: 14px; }
.monthly-next { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
h2, h3 { margin: 0; font-size: 15px; line-height: 24px; font-weight: 600; }
.monthly-next p, .monthly-next ul { margin: 8px 0 0; font-size: 13px; line-height: 22px; }
.monthly-next ul { padding-left: 18px; }
.monthly-steps { padding: 0 16px; }
.monthly-step { display: grid; grid-template-columns: minmax(160px, 1fr) minmax(0, 2fr) minmax(180px, 1fr) auto; align-items: start; gap: 14px; padding: 16px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.monthly-step__heading { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.monthly-step__detail { margin: 0; font-size: 13px; line-height: 22px; }
.monthly-step__meta { display: grid; gap: 4px; font-size: 13px; line-height: 22px; color: var(--el-text-color-secondary); }
.monthly-step :deep(.el-button) { justify-self: start; height: auto; min-height: 24px; }
@media(max-width:768px) { .monthly-step :deep(.el-button) { min-height:44px; } }
.monthly-workspace :deep(.el-button > span) { white-space: normal; text-align: left; overflow-wrap: anywhere; }
.monthly-roster-summary dl { display: flex; flex-wrap: wrap; gap: 16px 32px; margin: 12px 0 0; }
.monthly-roster-summary dl > div { min-width: 96px; }
.monthly-roster-summary dt, .monthly-muted { font-size: 13px; color: var(--el-text-color-secondary); }
.monthly-roster-summary dd { margin: 6px 0 0; font-size: 18px; font-weight: 600; }
.monthly-feedback { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 16px; font-size: 14px; }
.monthly-feedback[role="alert"] { color: var(--el-color-danger); }
.monthly-workspace p, .monthly-workspace li, .monthly-workspace span, .monthly-workspace strong { overflow-wrap: anywhere; min-width: 0; }
@media (max-width: 1024px) { .monthly-step { grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); } }
@media (max-width: 768px) {
  .monthly-context, .monthly-next, .monthly-roster-summary { padding: 14px; }
  .monthly-next { flex-direction: column; }
  .monthly-steps { padding: 0 14px; }
  .monthly-step { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .monthly-step__meta { display: flex; flex-wrap: wrap; gap: 8px 16px; }
  .monthly-roster-summary dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
}
</style>
