<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { comparisonKeys, readAttendanceComparison, type ComparisonKey, type ComparisonStatus,
  type AttendanceComparison } from '@/api/payroll-attendance-comparison.api';
import { monthlyReturnTarget } from '@/router/payroll-return-context';
import { useAuthStore } from '@/stores/auth.store';
import PayrollCompanySelect from './PayrollCompanySelect.vue';
import { parseCompanySelection } from './payroll-company-selection';
import { forReviewCompanies } from './payroll-material-reviews';
import { payrollBusinessMonth } from './payroll-state';

const auth = useAuthStore(), route = useRoute(), router = useRouter();
const access = computed(() => auth.user?.payrollAccess);
const subjects = computed(() => access.value?.enabled ? access.value.subjects.filter(company =>
  company.capabilities.some(role => role === 'attendance_edit' || role === 'attendance_seal')) : []);
const selection = computed(() => parseCompanySelection(route.query));
const month = computed(() => typeof route.query.month === 'string' ? route.query.month : route.query.month === undefined ? payrollBusinessMonth() : '');
const scope = computed(() => {
  const choice = selection.value;
  if (choice.kind === 'invalid') return [];
  return choice.kind === 'all' ? subjects.value : subjects.value.filter(company => choice.ids.includes(company.id));
});
const ids = computed(() => scope.value.map(company => company.id));
const unavailable = computed(() => selection.value.kind === 'selected' && selection.value.ids.length !== ids.value.length);
const rangeError = computed(() => {
  if (!/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month.value)) return '请重新选择工资月份';
  if (selection.value.kind === 'invalid') return selection.value.error;
  if (!scope.value.length) return unavailable.value ? '所选公司无考勤权限，请重新选择' : '请选择发薪公司';
  return '';
});
const role = computed(() => [
  ['attendance_edit', '考勤经办'], ['attendance_seal', '考勤封账'],
].flatMap(([action, label]) => {
  const count = scope.value.filter(company => company.capabilities.includes(action!)).length;
  return count ? [label + (scope.value.length > 1 ? ' ' + count + ' 家' : '')] : [];
}).join(' · '));
const labels = {
  overtime: ['加班', '核对去向'], trip: ['出差', '核对缺卡'], leave: ['请假', '核对变更'],
  makeup: ['补卡', '核对时间'], timeOff: ['调休', ''], outing: ['外出', '核对时段'],
} as const;
const statusLabels = { matched: '相符', difference: '有差异', source: '来源待核', review: '待核',
  blocked: '待补资料', unlinked: '未见关联单', ledger: '未接入' } satisfies Record<ComparisonStatus, string>;
const data = shallowRef(new Map<string, AttendanceComparison>());
const failed = ref<string[]>([]), loading = ref(false), error = ref('');
const filter = ref<'all' | 'difference' | 'matched'>('all');
type Detail = ComparisonKey | 'common';
const detail = ref<Detail>(), chooseCompany = ref(false);
const companyId = ref(''), keyword = ref(''), date = ref(''), page = ref(1);
const pendingSource = computed(() => [...data.value.values()].filter(company => !company.sourceReady).length + failed.value.length);
const common = computed(() => [...data.value.values()].filter(company => company.problems.length || company.gaps.length));
const missingShifts = computed(() => common.value.reduce((total, company) =>
  total + company.gaps.filter(gap => gap.missingShift).length, 0));
let sequence = 0;
function clear() {
  ++sequence;
  data.value = new Map(); failed.value = []; error.value = ''; loading.value = false;
  detail.value = undefined; chooseCompany.value = false;
}
async function load() {
  clear();
  if (rangeError.value || route.query.view === 'summary' && route.query.subjectId) return;
  const request = sequence, results = new Map<string, AttendanceComparison>(), issues: string[] = [];
  const valid = () => request === sequence;
  loading.value = true;
  await forReviewCompanies(scope.value, valid, async company => {
    try { results.set(company.id, await readAttendanceComparison(company.id, month.value)); }
    catch { issues.push(company.name); }
  });
  if (!valid()) return;
  failed.value = issues;
  data.value = results;
  loading.value = false;
  if (route.query.view === 'summary') {
    if (ids.value.length === 1) summary(ids.value[0]!, true);
    else chooseCompany.value = true;
    return;
  }
  const item = comparisonKeys.find(key => key === route.query.item);
  if (item) open(item);
}
async function retry() {
  clear(); loading.value = true;
  try { await auth.refreshPayrollAccess(); await load(); }
  catch { loading.value = false; error.value = '无法核实考勤授权，请刷新重试'; }
}
// The payroll route guard refreshes access before each navigation, including company changes.
watch([() => auth.payrollAccessSequence, () => auth.token, () => auth.user?.id], clear, { flush: 'sync' });
watch(() => route.fullPath, () => {
  if (route.path !== '/payroll/attendance') return;
  filter.value = 'all';
  void load();
}, { immediate: true });
onScopeDispose(clear);
function changeScope(companies: string[], period: string) {
  void router.replace({ path: route.path, query: { ...route.query, view: undefined, item: undefined,
    subjectId: undefined, subjectIds: companies.join(','), month: period } });
}
function summary(subjectId: string, replace = false) {
  if (!ids.value.includes(subjectId)) return;
  void router.push({ path: route.path, replace, query: { ...route.query, view: 'summary', item: undefined,
    subjectIds: undefined, subjectId, month: month.value, comparisonCompanies: ids.value.join(',') } });
}
function monthly() {
  const saved = monthlyReturnTarget({ userId: auth.user?.id ?? null, expiresAt: auth.expiresAt, access: access.value });
  void router.push(saved ?? { path: '/payroll/monthly', query: { stage: 'prepare', month: month.value, subjectIds: ids.value.join(',') } });
}
function metric(key: ComparisonKey, value: number, people: number) {
  if (key === 'trip') return value + ' 单 · ' + people + ' 人';
  if (key === 'leave') return value + ' 单（不含调休）';
  if (key === 'makeup') return value + ' 次';
  return (key === 'timeOff' ? '使用 ' : '') + value.toLocaleString('zh-CN', { maximumFractionDigits: 4, useGrouping: false }) + ' 小时';
}
const rows = computed(() => !data.value.size && !failed.value.length ? [] : comparisonKeys.map(key => {
  const parts = scope.value.map(company => data.value.get(company.id)?.entries.find(row => row.key === key));
  const different = parts.reduce((n, row) => n + (row?.differenceCount ?? 0), 0);
  const unlinked = parts.filter(row => row?.status === 'unlinked').length;
  const review = parts.filter(row => row?.status === 'review').length;
  const blocked = parts.filter(row => row?.status === 'blocked').length;
  const status: ComparisonStatus = key === 'timeOff' ? 'ledger' : different ? 'difference' : review ? 'review'
    : pendingSource.value ? 'source' : blocked ? 'blocked' : unlinked === parts.length ? 'unlinked' : 'matched';
  const count = parts.filter(row => row?.value != null).length;
  const summary = count ? metric(key, parts.reduce((n, row) => n + (row?.value ?? 0), 0),
    parts.reduce((n, row) => n + (row?.people ?? 0), 0)) : '—';
  const result = status === 'ledger' ? '调休使用台账尚未接入'
    : status === 'source' ? '暂不能判断是否有单'
    : status === 'unlinked' ? '仅核对已读日考勤关联的审批'
    : status === 'matched' ? (unlinked ? (parts.length - unlinked) + ' 家相符，' + unlinked + ' 家未见关联单' : '原单匹配，班次时段已覆盖')
    : (different ? different + ' 单 · ' : review && parts.length > 1 ? review + ' 家待核 · ' : '')
      + parts.find(row => row?.status === status)?.reason;
  const hasDetails = parts.some(row => row?.details.length);
  return { key, name: labels[key][0], amount: count && (pendingSource.value || count !== parts.length) ? '已读 ' + summary : summary,
    result, status, statusLabel: statusLabels[status],
    tag: status === 'matched' ? 'success' as const : status === 'difference' || status === 'review' ? 'warning' as const : 'info' as const,
    action: !hasDetails ? '' : status === 'matched' ? '查看依据' : status === 'source' || status === 'blocked' ? '查看已读' : labels[key][1] };
}).sort((a, b) => Number(b.status === 'difference') - Number(a.status === 'difference')));
const visible = computed(() => rows.value.filter(row => filter.value === 'all' || row.status === filter.value));
const differences = computed(() => rows.value.filter(row => row.status === 'difference').length);
const matched = computed(() => rows.value.filter(row => row.status === 'matched').length);
function open(key: Detail) {
  companyId.value = ''; keyword.value = ''; date.value = ''; page.value = 1; detail.value = key;
}
const companies = computed(() => scope.value.filter(row => !companyId.value || row.id === companyId.value).map(company => {
  const source = data.value.get(company.id), entry = source?.entries.find(row => row.key === detail.value);
  return { ...company, source, entry };
}).filter(company => detail.value !== 'common' || company.source?.problems.length || company.source?.gaps.length));
const facts = computed(() => companies.value.flatMap(company => {
  const rows = detail.value === 'common' ? company.source?.gaps ?? [] : company.entry?.details ?? [];
  return rows.filter(row => (!date.value || row.date === date.value) && (!keyword.value || row.employee.includes(keyword.value.trim())))
    .map(row => ({ ...row, company: company.name }));
}));
watch([companyId, keyword, date], () => { page.value = 1; });
const slice = computed(() => facts.value.slice((page.value - 1) * 20, page.value * 20));
</script>

<template>
  <BusinessListPage variant="record" :loading="loading">
    <template #filters>
      <div class="toolbar">
        <strong>审批核对结果</strong>
        <el-date-picker :model-value="month" type="month" value-format="YYYY-MM" format="YYYY年MM月" :clearable="false"
          aria-label="工资归属月" @update:model-value="changeScope(ids, $event)" />
        <PayrollCompanySelect class="selector" :model-value="ids" :subjects="subjects" @update:model-value="changeScope($event, month)" />
        <el-button :loading="loading" @click="retry">刷新</el-button>
        <el-button :disabled="loading || !!rangeError" @click="ids.length === 1 ? summary(ids[0]!) : chooseCompany = true">月度汇总</el-button>
        <el-button @click="monthly">返回月度工资</el-button>
      </div>
      <div v-if="!rangeError && !error" class="toolbar status">
        <span>{{ role }}</span>
        <span role="status">{{ loading ? '正在读取考勤来源…' : '已读取 ' + data.size + ' / ' + scope.length + ' 家'
          + (pendingSource ? '，' + pendingSource + ' 家来源待核' : '') }}</span>
        <div v-if="rows.length" class="filter" aria-label="核对状态">
          <el-button :aria-pressed="filter === 'all'" @click="filter = 'all'">全部 {{ rows.length }} 类</el-button>
          <el-button :aria-pressed="filter === 'difference'" @click="filter = 'difference'">有差异 {{ differences }} 类</el-button>
          <el-button :aria-pressed="filter === 'matched'" @click="filter = 'matched'">相符 {{ matched }} 类</el-button>
        </div>
      </div>
    </template>
    <template #feedback>
      <div v-if="common.length" class="common">
        <strong>共性问题 · {{ common.length }} 家</strong>
        <span v-if="missingShifts">缺排班 {{ missingShifts }} 人日</span>
        <span v-if="pendingSource">考勤或审批来源待核</span>
        <el-button link type="primary" @click="open('common')">查看共性问题</el-button>
      </div>
      <div v-if="error || rangeError || failed.length || unavailable" class="notice" role="alert">
        <span v-if="error || rangeError">{{ error || rangeError }}</span>
        <template v-else>
          <span v-if="unavailable">部分所选公司无考勤权限，仅显示仍有权限的公司。</span>
          <span v-if="failed.length">{{ failed.join('、') }}读取失败，汇总不完整。</span>
        </template>
        <el-button v-if="error || failed.length" @click="retry">重试</el-button>
      </div>
    </template>
    <template #desktop-list>
      <el-table v-loading="loading" class="app-table" height="100%" :data="visible" row-key="key"
        :empty-text="rangeError || (loading ? '正在读取' : '暂无符合筛选的事项')">
        <el-table-column label="事项" prop="name" width="80" />
        <el-table-column label="本月数据" prop="amount" min-width="130" />
        <el-table-column label="核对结果" prop="result" min-width="240" />
        <el-table-column label="状态" width="110">
          <template #default="{ row }"><el-tag :type="row.tag">{{ row.statusLabel }}</el-tag></template>
        </el-table-column>
        <el-table-column label="操作" width="106" fixed="right">
          <template #default="{ row }"><el-button v-if="row.action" link type="primary" @click="open(row.key)">{{ row.action }}</el-button></template>
        </el-table-column>
      </el-table>
    </template>
    <template #mobile-list>
      <div class="cards">
        <p v-if="!visible.length && !rangeError && !error">{{ loading ? '正在读取' : '暂无符合筛选的事项' }}</p>
        <MobileResultCard v-for="row in visible" :key="row.key">
          <template #title>{{ row.name }}</template>
          <template #status><el-tag :type="row.tag">{{ row.statusLabel }}</el-tag></template>
          <span>{{ row.amount }}</span><span>{{ row.result }}</span>
          <template v-if="row.action" #actions><el-button type="primary" link @click="open(row.key)">{{ row.action }}</el-button></template>
        </MobileResultCard>
      </div>
    </template>
    <template #detail>
      <BusinessDetailDrawer v-model="chooseCompany" title="选择月度汇总公司">
        <div class="company-list">
          <el-button v-for="company in scope" :key="company.id" @click="summary(company.id)">{{ company.name }}</el-button>
        </div>
      </BusinessDetailDrawer>
      <BusinessDetailDrawer :model-value="!!detail" :title="detail === 'common' ? '共性问题' : detail ? labels[detail][0] + '核对' : ''" :subtitle="month"
        @update:model-value="!$event && (detail = undefined)">
        <div class="details">
          <div class="controls">
            <el-select v-model="companyId" clearable placeholder="全部公司" aria-label="明细公司">
              <el-option v-for="company in scope" :key="company.id" :label="company.name" :value="company.id" />
            </el-select>
            <el-input v-model="keyword" clearable placeholder="姓名或工号" aria-label="核对员工" />
            <el-date-picker v-model="date" type="date" clearable value-format="YYYY-MM-DD" placeholder="全部日期" aria-label="核对日期" />
          </div>
          <section v-for="company in companies" :key="company.id" class="company">
            <strong>{{ company.name }}</strong> · {{ company.source?.source || '来源读取失败' }}
            <template v-if="detail === 'common'">
              <p v-for="reason in company.source?.problems" :key="reason">{{ reason }}</p>
            </template>
            <p v-else-if="company.entry?.reason">{{ company.entry.reason }}</p>
            <div class="links">
              <el-button link type="primary" @click="router.push({ path: '/payroll/schedules', query: { subjectId: company.id, month } })">查看月度排班</el-button>
              <el-button link type="primary" @click="summary(company.id)">查看月度汇总</el-button>
            </div>
          </section>
          <p v-if="!slice.length && (keyword || date)">没有符合筛选的明细</p>
          <article v-for="(row, index) in slice" :key="index">
            <strong>{{ row.employee }}</strong> · {{ row.company }} {{ row.date }}
            <p v-if="row.shift">排班　{{ row.shift }}</p>
            <p v-if="row.attendance">考勤　{{ row.attendance }}</p>
            <p v-if="row.interval">审批　{{ row.interval }}</p>
            <p>{{ row.result }}</p>
          </article>
        </div>
        <template #footer>
          <el-pagination v-if="facts.length > 20" v-model:current-page="page" :total="facts.length" :page-size="20"
            small :pager-count="5" layout="prev, pager, next" />
          <el-button @click="detail = undefined">返回列表</el-button>
        </template>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.toolbar, .filter, .links, .notice, .common { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.common { padding: 6px 14px; font-size: 13px; color: var(--el-text-color-regular); background: var(--el-color-warning-light-9); }
.toolbar { padding: 12px 14px 0; }
.toolbar .selector { width: 224px; }
.toolbar :deep(.el-date-editor) { width: 166px; }
.toolbar :deep(.el-button + .el-button), .company-list :deep(.el-button + .el-button) { margin: 0; }
.status { padding: 8px 14px 10px; gap: 14px; font-size: 13px; color: var(--el-text-color-regular); }
.filter { margin-left: auto; gap: 4px; }
.filter .el-button { border-color: transparent; background: transparent; }
.filter .el-button[aria-pressed=true] { color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.cards, .details, .company-list { display: grid; gap: 10px; min-width: 0; }
.notice { padding: 10px 16px; font-size: 13px; color: var(--el-color-danger-dark-2); overflow-wrap: anywhere; }
.details { line-height: 1.65; font-size: 14px; overflow-wrap: anywhere; }
.company, article { padding: 12px; border: 1px solid var(--el-border-color-light); border-radius: 6px; }
.company { background: var(--el-fill-color-lighter); }
.details p { margin: 4px 0 0; }
.controls { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.controls :deep(.el-date-editor) { width: 100%; }
@media (max-width: 768px) {
  .toolbar .selector, .filter { width: 100%; }
  .toolbar :deep(.el-button), .cards :deep(.el-button), .details :deep(.el-button), .company-list :deep(.el-button) { min-height: 44px; }
  .filter :deep(.el-button) { flex: 1; font-size: 12px; padding-inline: 4px; }
  .controls { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .controls :deep(.el-date-editor) { grid-column: 1 / -1; }
}
</style>
