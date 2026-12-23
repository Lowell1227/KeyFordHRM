<script setup lang="ts">
import { computed, nextTick, onScopeDispose, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth.store';
import { payrollApi, payrollError } from '@/api/payroll.api';
import type { PayrollMonthlyStep } from '@/types/payroll-monthly.types';
import type { PayrollBatch, PayrollSubject } from '@/types/payroll.types';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { currentVersion } from './payroll-state';
import { canReadWorkspaceResults, runWorkspacePool, workspaceMoneyFields, workspaceResultRows, type PayrollWorkspaceResultRow } from './payroll-workspace-results';

const props = withDefaults(defineProps<{ subjects: PayrollSubject[]; month: string; refreshKey: number; activeBatches?: Readonly<Record<string, string>>; resultScopes?: Record<string, PayrollMonthlyStep['resultScope']>; suspended?: boolean; mode?: 'all' | 'issues' | 'review' | 'results' }>(), { suspended: false, mode: 'all' });
const emit = defineEmits<{ refresh: []; open: [value: { batchId: string; employeeId: string }] }>();
const auth = useAuthStore(), route = useRoute(), router = useRouter();
type CompanyLoad = { subject: PayrollSubject; state: 'loading' | 'ready' | 'error'; batches: PayrollBatch[]; error: string };
const companies = ref<CompanyLoad[]>([]);
const search = ref(typeof route.query.payrollKeyword === 'string' ? route.query.payrollKeyword.slice(0, 100) : '');
const page = ref(typeof route.query.payrollPage === 'string' && /^[1-9]\d{0,4}$/.test(route.query.payrollPage) ? Number(route.query.payrollPage) : 1);
const pageSize = ref(20), onlyIssues = ref(route.query.payrollIssues === '1' || props.mode === 'issues');
const settled = ref(false);
const readableSubjects = computed(() => {
  const access = auth.user?.payrollAccess;
  return access?.enabled ? props.subjects.filter(subject => canReadWorkspaceResults(subject)
    && access.subjects.some(current => current.id === subject.id && canReadWorkspaceResults(current))) : [];
});
const loading = computed(() => companies.value.some(company => company.state === 'loading'));
const mismatches = computed(() => companies.value.filter(company => {
  const expected = props.resultScopes?.[company.subject.id];
  if (!expected || company.state !== 'ready') return false;
  const matches = company.batches.filter(batch => batch.id === expected.batchId);
  if (matches.length !== 1 || matches[0]!.status !== expected.status) return true;
  const current = currentVersion(matches[0]!);
  const net = current?.netSnapshot?.rows;
  return !current || current.id !== expected.versionId || !Array.isArray(net) || net.length !== expected.people
    || new Set(net.map(row => row.employeeId).filter(Boolean)).size !== expected.people;
}));
const rows = computed(() => companies.value.flatMap(company => company.state === 'ready' && !mismatches.value.includes(company)
  ? workspaceResultRows(company.subject, company.batches) : []));
const resultsPanel = ref<HTMLElement>();
const issueCompany = ref('');
const activeIssues = computed(() => props.suspended ? [] : rows.value.filter(row => row.hasIssues
  && row.batchMonth === props.month && props.activeBatches?.[row.subjectId] === row.batchId
  && readableSubjects.value.some(subject => subject.id === row.subjectId)));
const issueCounts = computed(() => {
  const people = new Map<string, Set<string>>();
  for (const row of activeIssues.value) {
    if (!people.has(row.subjectId)) people.set(row.subjectId, new Set());
    people.get(row.subjectId)!.add(row.employeeId);
  }
  return Object.fromEntries([...people].map(([id, ids]) => [id, ids.size]));
});
const issueScope = computed(() => readableSubjects.value.find(row => row.id === issueCompany.value));
function focusIssues(companyId: string) {
  const matches = activeIssues.value.filter(row => row.subjectId === companyId);
  if (!matches.length) return;
  if (matches.length === 1) { openPerson(matches[0]!); return; }
  search.value = '';
  page.value = 1;
  onlyIssues.value = true;
  issueCompany.value = companyId;
  persistFilters();
  void nextTick(() => resultsPanel.value?.scrollIntoView({ block: 'start' }));
}
const detailStates = computed(() => Object.fromEntries(companies.value.map(entry => [entry.subject.id, mismatches.value.includes(entry) ? 'error' as const : entry.state])));
defineExpose({ issueCounts, focusIssues, detailStates });
const filteredRows = computed(() => {
  const keyword = search.value.trim().toLocaleLowerCase();
  const source = issueCompany.value ? activeIssues.value.filter(row => row.subjectId === issueCompany.value) : rows.value;
  return source.filter(row => (!keyword || `${row.employeeName} ${row.employeeNo}`.toLocaleLowerCase().includes(keyword))
    && (!onlyIssues.value || row.hasIssues)
    && (props.mode !== 'review' || ['pending', 'returned'].includes(row.batchStatus))
    && (props.mode !== 'results' || row.purpose === 'reconciliation' || ['approved', 'closed', 'voided'].includes(row.batchStatus)));
});
const visibleRows = computed(() => filteredRows.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value));
const isScopedReader = computed(() => readableSubjects.value.some(subject => !subject.capabilities.some(value => ['payroll_edit', 'payroll_view'].includes(value))));
let sequence = 0, disposed = false;
function clear() { issueCompany.value = ''; sequence++; companies.value = []; settled.value = false; }
const scope = [() => props.month, () => JSON.stringify(props.subjects), () => props.refreshKey, () => props.suspended,
  () => auth.token, () => auth.user?.id, () => auth.user?.payrollAccess, () => JSON.stringify(auth.user?.payrollAccess)] as const;
watch(scope, clear, { flush: 'sync' });
watch(() => auth.payrollAccessSequence, clear, { flush: 'sync' });
onScopeDispose(() => { disposed = true; clear(); });
async function load() {
  const request = ++sequence;
  companies.value = []; settled.value = false;
  if (disposed || props.suspended || !auth.token || !auth.user?.id || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(props.month)) return;
  const month = props.month, current = () => !disposed && request === sequence;
  const entries = reactive<CompanyLoad[]>(readableSubjects.value.map(subject => ({ subject, state: 'loading', batches: [], error: '' })));
  companies.value = entries;
  await loadEntries(entries, month, current);
}
async function retryCompany(entry: CompanyLoad) {
  if (disposed || props.suspended || entry.state !== 'error' || !companies.value.includes(entry)
    || !readableSubjects.value.some(row => row.id === entry.subject.id)) return;
  const request = sequence;
  entry.state = 'loading'; entry.error = ''; settled.value = false;
  await loadEntries([entry], props.month, () => !disposed && request === sequence && companies.value.includes(entry));
}
async function loadEntries(entries: CompanyLoad[], month: string, current: () => boolean) {
  const fail = async (entry: CompanyLoad, cause: unknown) => {
    const message = await payrollError(cause);
    if (current()) { entry.state = 'error'; entry.batches = []; entry.error = message; }
  };
  await runWorkspacePool(entries, async entry => {
    if (!current()) return;
    try {
      const batches = await payrollApi.batches(entry.subject.id, month);
      if (!current()) return;
      if (!Array.isArray(batches) || batches.some(batch => batch.subjectId !== entry.subject.id || batch.month !== month)) throw new Error('返回的公司或月份不一致，请重新读取');
      entry.batches = batches;
      if (!batches.some(needsCancellationRead)) entry.state = 'ready';
    } catch (cause) { await fail(entry, cause); }
  });
  if (!current()) return;
  const jobs = entries.flatMap(entry => entry.state === 'loading' ? entry.batches.filter(needsCancellationRead).map(batch => ({ entry, batch })) : []);
  const pending = new Map(entries.map(entry => [entry.subject.id, jobs.filter(job => job.entry.subject.id === entry.subject.id).length]));
  await runWorkspacePool(jobs, async ({ entry, batch }) => {
    const usable = () => current() && entry.state !== 'error';
    if (!usable()) return;
    try {
      const detail = await payrollApi.batch(batch.id);
      if (!usable()) return;
      if (detail.id !== batch.id || detail.subjectId !== entry.subject.id || detail.month !== month) throw new Error('返回的核算记录与当前公司月份不一致');
      entry.batches = entry.batches.map(value => value.id === detail.id ? detail : value);
    } catch (cause) { await fail(entry, cause); }
    finally {
      if (current()) {
        const remaining = (pending.get(entry.subject.id) ?? 1) - 1; pending.set(entry.subject.id, remaining);
        if (!remaining && usable()) entry.state = 'ready';
      }
    }
  });
  if (current()) settled.value = companies.value.length > 0 && companies.value.every(entry => entry.state === 'ready');
}
function needsCancellationRead(batch: PayrollBatch) {
  return !!currentVersion(batch)?.netSnapshot && !['reconciliation', 'trial'].includes(batch.purpose) && ['approved', 'closed', 'voided'].includes(batch.status);
}
watch(scope, () => { void load(); }, { immediate: true });
watch([() => props.month, () => auth.token, () => auth.user?.id], () => { search.value = ''; page.value = 1; });
watch(onlyIssues, enabled => { if (!enabled) issueCompany.value = ''; });
watch(() => props.mode, mode => { issueCompany.value = ''; onlyIssues.value = mode === 'issues'; page.value = 1; });
watch([search, onlyIssues, pageSize], () => { page.value = 1; }, { flush: 'sync' });
watch([() => filteredRows.value.length, loading, settled, () => props.suspended], () => {
  if (settled.value && !loading.value && !props.suspended) page.value = Math.min(page.value, Math.max(1, Math.ceil(filteredRows.value.length / pageSize.value)));
});
function persistFilters() {
  if (loading.value || props.suspended || !rows.value.length) return;
  const query = { ...route.query };
  if (search.value) query.payrollKeyword = search.value; else delete query.payrollKeyword;
  if (page.value > 1) query.payrollPage = String(page.value); else delete query.payrollPage;
  if (onlyIssues.value) query.payrollIssues = '1'; else delete query.payrollIssues;
  if (query.payrollKeyword !== route.query.payrollKeyword || query.payrollPage !== route.query.payrollPage || query.payrollIssues !== route.query.payrollIssues) void router.replace({ path: route.path, query });
}
watch([() => route.query.payrollKeyword, () => route.query.payrollPage, () => route.query.payrollIssues], ([keyword, number, issues]) => {
  search.value = typeof keyword === 'string' ? keyword.slice(0, 100) : '';
  onlyIssues.value = issues === '1';
  page.value = typeof number === 'string' && /^[1-9]\d{0,4}$/.test(number) ? Number(number) : 1;
});
function openPerson(row: PayrollWorkspaceResultRow) {
  if (props.suspended || !rows.value.some(current => current.key === row.key) || !readableSubjects.value.some(subject => subject.id === row.subjectId)) return;
  emit('open', { batchId: row.batchId, employeeId: row.employeeId });
}
</script>

<template>
  <section ref="resultsPanel" class="workspace-results" data-testid="payroll-workspace-results" :aria-busy="loading || suspended">
    <el-tag v-if="issueScope" closable @close="issueCompany = ''">{{ issueScope.name }} · 本批待核对</el-tag>
    <div class="results-filters"><el-input v-model="search" clearable maxlength="100" placeholder="搜索姓名、工号" aria-label="搜索工资人员" :disabled="suspended" @update:model-value="persistFilters" /><el-checkbox v-model="onlyIssues" :disabled="suspended" @change="persistFilters">只看待核对</el-checkbox><span class="results-count" role="status">{{ filteredRows.length }} 条人员结果</span><el-button :disabled="suspended || loading" @click="load">重新读取总表</el-button></div>
    <p class="results-note">按批次展示最新可见结果。历史对账显示全额，其余显示本批金额。实际付款请查看实发登记。</p>
    <p v-if="isScopedReader" class="results-note">按当前授权，仅显示你可查看的指定审批记录或有效最终结果。</p>
    <div v-if="companies.some(company => company.state === 'error')" class="results-errors" role="alert"><p v-for="company in companies.filter(value => value.state === 'error')" :key="company.subject.id"><strong>{{ company.subject.name }}</strong>：明细未读全。{{ company.error }}
      <el-button link type="primary" :disabled="suspended" @click="retryCompany(company)">重试本公司明细</el-button></p></div>
    <div v-if="mismatches.length" role="alert" class="results-errors">
      <p>{{ mismatches.map(row => row.subject.name).join('、') }}的批次、版本或人数与摘要不一致。
        <el-button link type="primary" :disabled="suspended" @click="emit('refresh')">刷新摘要和明细</el-button>
      </p>
    </div>
    <p v-if="suspended" role="status">正在重新核对授权，旧范围结果已清除…</p>
    <p v-else-if="!readableSubjects.length" class="results-empty">当前授权可查看办理进度，不能查看工资金额。</p>
    <template v-else>
      <p v-if="loading" class="results-note" role="status">正在读取各公司工资结果，已完成读取的公司可先查看…</p>
      <div class="results-desktop"><el-table :data="visibleRows" row-key="key" :empty-text="loading ? '正在读取工资结果…' : rows.length ? '没有符合筛选条件的人员' : '本月尚无可见的人员核算结果'">
        <el-table-column label="员工" min-width="145" fixed><template #default="{ row }"><div data-testid="workspace-payroll-row"><strong>{{ row.employeeName }}</strong><small>{{ row.employeeNo || '工号待核实' }}</small></div></template></el-table-column>
        <el-table-column prop="companyName" label="发薪公司" min-width="135" />
        <el-table-column label="用途 / 版本" min-width="145"><template #default="{ row }"><span>{{ row.purposeLabel }} · V{{ row.calculationVersion }}</span><small>{{ row.amountBasis }}<template v-if="row.correction"> · 更正 / 补差</template></small><small v-if="row.attributionMonths.length > 1">含 {{ row.attributionMonths.join('、') }}</small></template></el-table-column>
        <el-table-column label="核算状态" min-width="155"><template #default="{ row }"><span :class="{ 'result-warning': row.hasIssues }">{{ row.calculationLabel }}</span><small>{{ row.batchLabel }}</small></template></el-table-column>
        <el-table-column v-for="field in workspaceMoneyFields" :key="field.key" :label="`${field.key === 'gross' ? '本批税前' : field.label}（元）`" min-width="125" align="right"><template #default="{ row }"><span class="result-money">{{ row.amounts[field.key] ?? '待核对' }}</span></template></el-table-column>
        <el-table-column prop="paymentLabel" label="实发登记" min-width="155" />
        <el-table-column label="操作" width="100" fixed="right"><template #default="{ row }"><el-button link type="primary" @click="openPerson(row as PayrollWorkspaceResultRow)">查看明细</el-button></template></el-table-column>
      </el-table></div>
      <div class="results-mobile"><MobileResultCard v-for="row in visibleRows" :key="row.key" data-testid="workspace-payroll-row"><template #title>{{ row.employeeName }}<small>{{ row.employeeNo || '工号待核实' }}</small></template><template #status><span :class="{ 'result-warning': row.hasIssues }">{{ row.calculationLabel }}</span></template><div class="mobile-result-field"><span class="mobile-result-field__label">发薪公司</span><span class="mobile-result-field__value">{{ row.companyName }}</span></div><div class="mobile-result-field"><span class="mobile-result-field__label">用途 / 版本</span><span class="mobile-result-field__value">{{ row.purposeLabel }} · V{{ row.calculationVersion }} · {{ row.amountBasis }}<template v-if="row.correction"> · 更正 / 补差</template></span></div><div class="mobile-result-field"><span class="mobile-result-field__label">本批税前</span><strong class="mobile-result-field__value result-money">{{ row.amounts.gross ?? '待核对' }}</strong></div><div class="mobile-result-field"><span class="mobile-result-field__label">实发核算</span><strong class="mobile-result-field__value result-money">{{ row.amounts.net ?? '待核对' }}</strong></div><div class="mobile-result-field"><span class="mobile-result-field__label">实发登记</span><span class="mobile-result-field__value">{{ row.paymentLabel }}</span></div><template #actions><el-button type="primary" plain @click="openPerson(row)">查看明细</el-button></template></MobileResultCard><p v-if="!visibleRows.length && !loading" class="results-empty">{{ rows.length ? '没有符合筛选条件的人员。可清空搜索或关闭待核对筛选。' : '本月尚无可见的人员核算结果，请先准备资料并完成核算。' }}</p></div>
      <ListPagination v-model:current-page="page" v-model:page-size="pageSize" :total="filteredRows.length" :disabled="suspended || loading" @change="persistFilters" />
    </template>
  </section>
</template>

<style scoped>
.workspace-results{display:grid;gap:12px;min-width:0;}.results-filters{display:flex;align-items:center;flex-wrap:wrap;gap:12px;}.results-filters :deep(.el-input){width:240px;max-width:100%;}.results-filters :deep(.el-button){margin-left:auto;}.results-count,.results-note,.results-empty{font-size:13px;line-height:1.7;color:var(--el-text-color-secondary);}.results-note,.results-empty{margin:0;}.results-errors{font-size:13px;line-height:1.7;color:var(--el-color-danger);}.results-errors p{margin:0;}.results-desktop{min-width:0;}.results-desktop :deep(.cell){overflow-wrap:anywhere;}.workspace-results small{display:block;margin-top:4px;font-size:12px;line-height:1.5;color:var(--el-text-color-secondary);}.workspace-results strong{font-weight:600;}.result-money{font-variant-numeric:tabular-nums;}.result-warning{color:var(--el-color-warning-dark-2);}.results-mobile{display:none;}.results-empty{padding:14px 0;}p,span,strong{overflow-wrap:anywhere;}
@media(max-width:768px){.results-desktop{display:none;}.results-mobile{display:grid;gap:12px;}.results-filters{gap:10px;}.results-filters :deep(.el-input){width:100%;}.results-filters :deep(.el-button){min-height:44px;margin-left:0;}.results-mobile :deep(.el-button){min-height:44px;}.results-filters :deep(.el-checkbox){min-height:44px;}.results-count{margin-left:auto;}}
</style>
