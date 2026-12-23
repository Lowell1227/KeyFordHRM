<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { insightLabels, readPayrollInsights, type PayrollInsights } from '@/api/payroll-insights.api';
import { payrollError } from '@/api/payroll.api';
import { useAuthStore } from '@/stores/auth.store';
import { payrollBusinessMonth } from './payroll-state';
import PayrollScope from './PayrollScope.vue';

const auth = useAuthStore(), route = useRoute(), router = useRouter();
const subjects = computed(() => auth.user?.payrollAccess?.enabled
  ? auth.user.payrollAccess.subjects.filter(company => company.capabilities.includes('payroll_view')) : []);
const month = computed(() => route.query.month === undefined ? payrollBusinessMonth()
  : typeof route.query.month === 'string' && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(route.query.month) ? route.query.month : '');
const company = computed(() => {
  if (route.query.subjectIds !== undefined) return undefined;
  return route.query.subjectId === undefined ? subjects.value[0] : subjects.value.find(s => s.id === route.query.subjectId);
});
const subjectId = computed(() => company.value?.id ?? '');
const data = shallowRef<PayrollInsights>(), error = ref(''), loading = ref(false);
const summary = computed(() => data.value?.current.summary);
const previous = computed(() => data.value?.previous.summary);
const rows = computed(() => summary.value?.items.map(item => ({
  ...item, name: insightLabels[item.code], previous: previous.value?.items.find(row => row.code === item.code)?.amount,
})));
const largest = computed(() => Math.max(0, ...(rows.value ?? []).map(item => Math.abs(Number(item.amount)))));
const pending = computed(() => summary.value?.departments.some(row => row.name === null));

let generation = 0;
function clear() {
  generation++;
  data.value = undefined;
  loading.value = false;
  error.value = '';
}
async function load(refresh = false) {
  clear();
  loading.value = true;
  let request = generation;
  try {
    // Navigation already refreshed the grant. A manual retry must also recheck it.
    if (refresh) {
      const access = auth.refreshPayrollAccess();
      request = generation;
      loading.value = true;
      await access;
    }
    if (request !== generation || route.path !== '/payroll/insights') return;
    if (!subjectId.value || !month.value) {
      error.value = month.value ? '所选公司缺少工资查看权限，请重新选择发薪公司' : '请选择有效的工资归属月';
      return;
    }
    const result = await readPayrollInsights(subjectId.value, month.value);
    if (request === generation && result.subjectId === subjectId.value && result.month === month.value) data.value = result;
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === generation) error.value = message;
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch([() => auth.user?.id, () => auth.token, () => auth.payrollAccessSequence], clear, { flush: 'sync' });
watch(() => route.fullPath, () => { void load(); }, { immediate: true });
onScopeDispose(clear);
function select(subject: string, period: string) {
  clear();
  void router.replace({ path: '/payroll/insights', query: { subjectId: subject, month: period } });
}
function amount(value?: string | null) {
  return value == null ? '—' : value.replace(/\B(?=(\d{3})+\.)/g, ',');
}
</script>

<template>
  <div class="page-stack insights" data-testid="payroll-insights" :aria-busy="loading">
    <section class="scope">
      <PayrollScope :subject="subjectId" :month="month" :subjects="subjects" return-to-current-company
        @update:subject="select($event, month)" @update:month="select(subjectId, $event)" @refresh="load(true)">
        <RouterLink v-if="company && month" :to="{ path: '/payroll/results', query: { subjectId, month } }">查看工资记录</RouterLink>
      </PayrollScope>
    </section>
    <el-alert v-if="error" type="error" :closable="false" title="薪酬分析读取失败">
      {{ error }} <el-button link type="primary" @click="load(true)">重新读取</el-button>
    </el-alert>
    <section v-else-if="loading" role="status">正在核对批准工资…</section>
    <template v-else-if="data && company">
      <section>
        <header>
          <h2>{{ company.name }} · {{ month }} 工资</h2>
          <el-tag v-if="data.domain === 'validation'" type="info" size="small">虚构验证数据</el-tag>
        </header>
        <p>按工资归属月统计已批准的税前金额，补差只计差额。试算、历史对账、作废和已取消余款不计入。</p>
        <el-alert v-if="data.current.review" type="warning" :closable="false"
          title="本月批准记录待核对，已暂停汇总。请在工资记录核对审批、项目和补差。" />
        <p v-else-if="!summary" class="empty" role="status">本月暂无有效的已批准工资。可切换月份或到工资记录查看审批结果。</p>
        <dl v-else class="metrics">
          <div><dt>税前工资（元）</dt><dd data-testid="insights-gross">{{ amount(summary.gross) }}</dd></div>
          <div><dt>工资人数</dt><dd>{{ summary.people }} 人</dd></div>
          <div><dt>上月工资（元）</dt><dd>{{ amount(previous?.gross) }}</dd></div>
          <div><dt>较上月增减（元）</dt><dd>{{ data.change && !data.change.startsWith('-') && data.change !== '0.00' ? '+' : '' }}{{ amount(data.change) }}</dd></div>
        </dl>
        <p v-if="summary && !previous">{{ data.previous.month }} {{ data.previous.review ? '批准记录待核对' : '暂无有效的已批准工资' }}，暂不计算环比。</p>
      </section>
      <div v-if="summary" class="breakdown">
        <section>
          <h2>工资构成</h2>
          <table aria-label="工资构成">
            <thead><tr><th>项目</th><th>本月（元）</th><th>上月（元）</th></tr></thead>
            <tbody>
              <tr v-for="row in rows" :key="row.code">
                <th scope="row">{{ row.name }}</th>
                <td class="bar">
                  {{ amount(row.amount) }}
                  <i v-if="largest" aria-hidden="true" :class="{ minus: row.amount.startsWith('-') }"
                    :style="{ width: Math.abs(Number(row.amount)) / largest * 100 + '%' }" />
                </td>
                <td>{{ amount(row.previous) }}</td>
              </tr>
            </tbody>
          </table>
          <h3>加班与补贴</h3>
          <p>加班工资非零的有 {{ summary.overtimePeople }} 人。批准结果未单列补贴，暂无法从授权调整中区分补贴金额。</p>
        </section>
        <section>
          <h2>部门工资与成本归属</h2>
          <table aria-label="部门工资与成本归属">
            <thead><tr><th>归属部门</th><th>人数</th><th>税前工资（元）</th></tr></thead>
            <tbody>
              <tr v-for="(group, i) in summary.departments" :key="i">
                <th scope="row">{{ group.name ?? '归属待核' }}</th>
                <td>{{ group.people }}</td><td>{{ amount(group.gross) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="pending" class="notice">当月跨部门或原任职记录无法核实的工资已计入公司合计，部门归属待核。</p>
          <p>按核算时的任职记录归集 {{ summary.batches }} 个批准批次。这里只统计工资成本，不含单位社保、公积金或其他费用。</p>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.insights { min-width: 0; font-size: 14px; color: var(--el-text-color-primary); font-variant-numeric: tabular-nums; }
section { min-width: 0; background: var(--el-bg-color); border: 1px solid var(--el-border-color-lighter); border-radius: 8px; padding: 16px; overflow-wrap: anywhere; }
.scope { padding-block: 12px; }
a { color: var(--el-color-primary); }
header { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
h2, h3, p, dl, dd { margin: 0; }
h2 { font-size: 15px; }
h3 { font-size: 14px; margin-top: 16px; }
p, dt { color: var(--el-text-color-regular); font-size: 13px; line-height: 1.65; }
p { margin-top: 8px; }
.empty { padding: 18px 0; color: var(--el-text-color-primary); }
.notice { color: var(--el-color-warning-dark-2); }
.metrics, .breakdown { display: grid; gap: 16px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.metrics { margin-top: 16px; grid-template-columns: repeat(4, minmax(0, 1fr)); }
dd { font-size: 20px; font-weight: 600; margin-top: 4px; }
table { table-layout: fixed; width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
th, td { text-align: right; padding: 10px 6px; border-bottom: 1px solid var(--el-border-color-lighter); }
th:first-child { text-align: left; }
th { font-weight: 500; }
thead { background: var(--el-fill-color-light); color: var(--el-text-color-regular); }
table[aria-label="部门工资与成本归属"] th:nth-child(2) { width: 19%; }
.bar { position: relative; }
.bar i { position: absolute; bottom: 2px; right: 0; height: 3px; background: var(--el-color-primary-light-3); }
.bar .minus { background: var(--el-color-warning); }
@media (max-width: 1080px) { .breakdown { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 768px) {
  .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .breakdown { gap: 12px; }
  section { padding: 12px; }
  dd { font-size: 17px; }
  th, td { padding-inline: 3px; }
}
</style>
