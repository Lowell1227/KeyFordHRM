<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useRoute, useRouter, type LocationQueryRaw } from 'vue-router';
import { monthlyReturnTarget } from '@/router/payroll-return-context';
import { ArrowLeft, Refresh } from '@element-plus/icons-vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import { useAuthStore } from '@/stores/auth.store';
import { payrollApi, payrollError } from '@/api/payroll.api';
import type { PayrollBatch, PayrollSubject } from '@/types/payroll.types';
import PayrollReadinessPanel from './PayrollReadinessPanel.vue';
import { payrollBusinessMonth } from './payroll-state';
import { companySelectionAllowed, companySelectionFromIds, companySelectionQuery, parseCompanySelection, type PayrollCompanySelection } from './payroll-company-selection';
import { approvalQueueRows, type ApprovalQueueMode, type ApprovalQueueRow } from './payroll-approval-queue';

const auth = useAuthStore(), route = useRoute(), router = useRouter();
const previewMode = import.meta.env.VITE_PREVIEW_MODE === 'true';
const access = computed(() => auth.user?.payrollAccess);
const returnTarget = computed(() => monthlyReturnTarget({ userId: auth.user?.id ?? null, expiresAt: auth.expiresAt, access: access.value }));
const subjects = computed(() => access.value?.enabled ? access.value.subjects.filter(subject =>
  subject.capabilities.some(capability => ['payroll_review', 'payroll_approve'].includes(capability))) : []);
const month = ref(typeof route.query.month === 'string' && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(route.query.month) ? route.query.month : payrollBusinessMonth());
const selection = ref<PayrollCompanySelection>(parseCompanySelection(route.query));
const mode = ref<ApprovalQueueMode>(route.query.approvalScope === 'records' ? 'records' : 'mine');
const refreshing = ref(true), authorizing = ref(false), busy = ref(false), accessError = ref('');
const page = ref(1), pageSize = ref(20), detailBusy = ref(false);
type CompanyLoad = { subject: PayrollSubject; state: 'loading' | 'ready' | 'error'; batches: PayrollBatch[]; error: string };
const companies = ref<CompanyLoad[]>([]);
const error = computed(() => accessError.value || (selection.value.kind === 'invalid' ? selection.value.error
  : route.query.month !== undefined && (typeof route.query.month !== 'string' || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(route.query.month)) ? '工资月份无效，请重新选择月份'
    : selection.value.kind === 'selected' && !selection.value.ids.length ? '请选择发薪公司'
      : access.value && !companySelectionAllowed(selection.value, subjects.value.map(subject => subject.id)) ? '当前账号没有所选公司的工资审批授权，请重新选择公司'
        : !refreshing.value && !authorizing.value && !subjects.value.length ? '当前账号没有工资审批授权' : ''));
const suspended = computed(() => refreshing.value || authorizing.value || !!error.value);
const visibleSubjects = computed(() => suspended.value ? [] : selection.value.kind === 'all' ? subjects.value
  : selection.value.kind === 'selected' ? subjects.value.filter(subject => selection.value.kind === 'selected' && selection.value.ids.includes(subject.id)) : []);
const companyFilter = computed({ get: () => selection.value.kind === 'all' ? '__all__'
  : selection.value.kind === 'selected' && selection.value.ids.length === 1 ? selection.value.ids[0]! : '__selection__',
set: (id: string) => { selection.value = id === '__all__' ? { kind: 'all' } : companySelectionFromIds([id]); } });
const allRows = computed(() => suspended.value ? [] : companies.value.flatMap(company => company.state === 'ready'
  ? approvalQueueRows(company.subject, month.value, company.batches, auth.user?.id ?? '') : []));
const rows = computed(() => allRows.value.filter(row => mode.value === 'records' || row.pendingMine));
const visibleRows = computed(() => rows.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value));
const failures = computed(() => companies.value.filter(company => company.state === 'error'));
const pendingCount = computed(() => allRows.value.filter(row => row.pendingMine).length);
const detailOpen = computed(() => typeof route.params.id === 'string' && !!route.params.id);
const loading = computed(() => refreshing.value || authorizing.value || busy.value);
const countText = computed(() => loading.value ? '正在读取待办' : error.value ? '待办尚未核实'
  : failures.value.length ? `已读到待我办理 ${pendingCount.value} 项，另 ${failures.value.length} 家待核实` : `待我审批 ${pendingCount.value} 批 · 我参与的记录 ${allRows.value.length} 批`);
const scopeText = computed(() => `${month.value} · ${selection.value.kind === 'all' ? `全部 ${subjects.value.length} 家已授权公司` : `所选 ${visibleSubjects.value.length} 家公司`}`);
const emptyText = computed(() => loading.value ? '正在读取各公司审批记录…' : error.value ? '请先核对月份和公司授权'
  : failures.value.length ? `已读取公司暂无${mode.value === 'mine' ? '待我审批事项' : '本人参与记录'}；另有 ${failures.value.length} 家读取失败，待办尚未全部核实`
    : `${scopeText.value}：${mode.value === 'mine' ? '当前没有待你办理的工资审批；可切换“我参与的记录”回看' : '没有你参与的工资审批记录'}`);
const readinessOpen = computed(() => typeof route.query.readiness === 'string' && (route.query.readiness === 'list' || /^[a-f0-9-]{36}$/i.test(route.query.readiness)));
const readinessSubject = computed(() => visibleSubjects.value.length === 1 ? visibleSubjects.value[0]!.id : '');
const readinessBatches = computed(() => companies.value.find(company => company.subject.id === readinessSubject.value)?.batches ?? []);
let sequence = 0, disposed = false, syncingRoute = false, refreshFlight: Promise<void> | undefined;
let returnQuery: typeof route.query | undefined;
function clear() { sequence++; companies.value = []; busy.value = false; }
const range = [month, selection, () => JSON.stringify(subjects.value), access, error, () => auth.token, () => auth.user?.id] as const;
watch(range, clear, { flush: 'sync' });
watch(range, () => { if (!refreshing.value && !authorizing.value) void load(); });
watch(() => auth.payrollAccessSequence, () => { authorizing.value = true; clear(); }, { flush: 'sync' });
watch([() => auth.token, () => auth.user?.id], () => { authorizing.value = true; accessError.value = ''; returnQuery = undefined; clear(); }, { flush: 'sync' });
watch(access, () => { authorizing.value = false; }, { flush: 'sync' });
watch([month, selection, mode], () => { page.value = 1; });
watch([() => rows.value.length, loading], () => { if (!loading.value) page.value = Math.min(page.value, Math.max(1, Math.ceil(rows.value.length / pageSize.value))); });
watch([() => route.query.subjectId, () => route.query.subjectIds, () => route.query.month, () => route.query.approvalScope], () => {
  syncingRoute = true;
  const incoming = parseCompanySelection(route.query);
  if (JSON.stringify(incoming) !== JSON.stringify(selection.value)) selection.value = incoming;
  if (typeof route.query.month === 'string' && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(route.query.month)) month.value = route.query.month;
  mode.value = route.query.approvalScope === 'records' ? 'records' : 'mine'; syncingRoute = false;
}, { flush: 'sync' });
watch([month, selection, mode], () => {
  if (syncingRoute || disposed) return;
  const selected = companySelectionQuery(selection.value); if (!selected) return;
  const query: LocationQueryRaw = { ...route.query, month: month.value, ...selected, approvalScope: mode.value };
  if (selected.subjectId === undefined) delete query.subjectId;
  if (selected.subjectIds === undefined) delete query.subjectIds;
  if (query.month !== route.query.month || query.subjectId !== route.query.subjectId || query.subjectIds !== route.query.subjectIds || query.approvalScope !== route.query.approvalScope)
    void router.replace({ path: route.path, query });
});
async function load() {
  if (disposed || suspended.value || busy.value || !visibleSubjects.value.length) return;
  const request = ++sequence, period = month.value, token = auth.token, actor = auth.user?.id;
  const current = () => !disposed && request === sequence && token === auth.token && actor === auth.user?.id;
  companies.value = visibleSubjects.value.map(subject => ({ subject, state: 'loading', batches: [], error: '' })); busy.value = true;
  let cursor = 0;
  async function worker() {
    while (cursor < companies.value.length && current()) {
      const index = cursor++, entry = companies.value[index]!;
      try {
        const batches = await payrollApi.batches(entry.subject.id, period);
        if (!current()) return;
        if (!Array.isArray(batches) || batches.some(batch => batch.subjectId !== entry.subject.id || batch.month !== period)) throw new Error('返回的公司或工资月份不一致，请刷新核对');
        companies.value[index] = { ...entry, state: 'ready', batches };
      } catch (cause) {
        const message = await payrollError(cause);
        if (current()) companies.value[index] = { ...entry, state: 'error', error: message, batches: [] };
      }
    }
  }
  try { await Promise.all(Array.from({ length: Math.min(4, companies.value.length) }, worker)); }
  finally { if (current()) busy.value = false; }
}
function refresh() {
  if (refreshFlight) return refreshFlight;
  refreshing.value = true; accessError.value = ''; clear();
  refreshFlight = (async () => {
    try { await auth.refreshPayrollAccess(); await nextTick(); }
    catch (cause) { if (!disposed && (cause as { name?: string })?.name !== 'PayrollAccessSupersededError') accessError.value = await payrollError(cause); }
    finally { refreshing.value = false; refreshFlight = undefined; }
    if (!disposed) await load();
  })();
  return refreshFlight;
}
function openDetail(candidate: ApprovalQueueRow) {
  if (suspended.value || detailOpen.value || detailBusy.value || !rows.value.some(row => row.id === candidate.id && row.subjectId === candidate.subjectId)) return;
  returnQuery = { ...route.query, ...companySelectionQuery(selection.value), month: month.value, approvalScope: mode.value };
  if (selection.value.kind === 'all') { delete returnQuery.subjectId; delete returnQuery.subjectIds; }
  void router.push({ path: `/payroll/approvals/${candidate.id}`, query: { ...route.query, subjectId: candidate.subjectId, subjectIds: undefined, month: month.value } });
}
function closeDetail(value: boolean) {
  if (!value && !detailBusy.value) { const query = returnQuery ?? route.query; returnQuery = undefined; void router.push({ path: '/payroll/approvals', query }); }
}
function selectReadiness(id: string) { if (readinessSubject.value) void router.push({ path: '/payroll/approvals', query: { subjectId: readinessSubject.value, month: month.value, readiness: id || 'list' } }); }
function closeReadiness(value: boolean) { if (!value) { const query = { ...route.query }; delete query.readiness; void router.replace({ path: '/payroll/approvals', query }); } }
onMounted(refresh);
onScopeDispose(() => { disposed = true; clear(); });
</script>

<template>
  <BusinessListPage variant="workflow" :loading="loading" data-testid="payroll-approval-queue">
    <template #filters>
      <div class="approval-filters">
        <el-select v-model="companyFilter" aria-label="审批发薪公司" :disabled="refreshing || authorizing || detailOpen || readinessOpen" class="approval-company-filter">
          <el-option label="全部公司" value="__all__" />
          <el-option v-if="companyFilter === '__selection__'" :label="error ? '请重新选择' : `已选 ${visibleSubjects.length} 家公司`" value="__selection__" disabled />
          <el-option v-for="subject in subjects" :key="subject.id" :label="subject.name" :value="subject.id" />
        </el-select>
        <el-date-picker v-model="month" type="month" value-format="YYYY-MM" format="YYYY年MM月" :clearable="false" aria-label="审批工资月份" :disabled="refreshing || authorizing || detailOpen || readinessOpen" />
        <el-segmented v-model="mode" :options="[{ label: '待我审批', value: 'mine' }, { label: '我参与的记录', value: 'records' }]" :disabled="detailOpen || readinessOpen" />
        <el-button :icon="Refresh" :loading="refreshing" :disabled="detailOpen || readinessOpen" @click="refresh">刷新审批</el-button>
        <el-button v-if="returnTarget" :icon="ArrowLeft" :disabled="detailOpen || readinessOpen || loading" @click="router.push(returnTarget)">返回月度工资</el-button>
        <el-button v-if="!previewMode && !readinessOpen && readinessSubject" :disabled="detailOpen || loading" @click="selectReadiness('')">首月签收记录</el-button>
      </div>
      <p class="approval-scope" role="status">{{ scopeText }} · {{ countText }}</p>
      <p class="approval-note">本页办理工资批次审批。工资规则、个人工资标准和扣缴资料的主管审核，请在“资料审核”办理。</p>
    </template>
    <template #feedback>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <el-alert v-for="company in failures" :key="company.subject.id" type="error" :closable="false" :title="`${company.subject.name}：${company.error}，该公司待办尚未核实`" />
    </template>
    <template #desktop-list>
      <el-table :data="visibleRows" height="100%" :empty-text="emptyText">
        <el-table-column prop="companyName" label="发薪公司" min-width="155" />
        <el-table-column label="工资批次" min-width="155"><template #default="{ row }">{{ row.month }} · V{{ row.calculationVersion }}</template></el-table-column>
        <el-table-column prop="payMonth" label="发放月" width="110" />
        <el-table-column prop="purposeLabel" label="用途" width="110" />
        <el-table-column label="办理状态" min-width="155"><template #default="{ row }">{{ row.status }} <el-tag v-if="row.needsUpdate" type="warning" size="small">来源待更新</el-tag></template></el-table-column>
        <el-table-column label="操作" width="110" fixed="right"><template #default="{ row }"><el-button link type="primary" :disabled="suspended || detailOpen" @click="openDetail(row as ApprovalQueueRow)">{{ row.pendingMine ? '办理审批' : '查看记录' }}</el-button></template></el-table-column>
      </el-table>
    </template>
    <template #mobile-list>
      <MobileResultCard v-for="row in visibleRows" :key="row.id" data-testid="payroll-approval-row"><template #title>{{ row.companyName }}</template><template #status>{{ row.status }}</template><div>{{ row.month }} · V{{ row.calculationVersion }} · {{ row.purposeLabel }}</div><div>发放月：{{ row.payMonth }}</div><p v-if="row.needsUpdate">来源待更新，请打开原记录核对</p><template #actions><el-button link type="primary" :disabled="suspended || detailOpen" @click="openDetail(row)">{{ row.pendingMine ? '办理审批' : '查看记录' }}</el-button></template></MobileResultCard>
      <el-empty v-if="!visibleRows.length" :description="emptyText" />
    </template>
    <template #pagination><ListPagination v-model:current-page="page" v-model:page-size="pageSize" :total="rows.length" :disabled="loading" /></template>
    <template #detail>
      <PayrollReadinessPanel v-if="!previewMode && readinessSubject && !suspended" :model-value="readinessOpen" :subject-id="readinessSubject" :request-id="route.query.readiness === 'list' ? '' : String(route.query.readiness ?? '')" :batches="readinessBatches" :can-submit="false" @update:model-value="closeReadiness" @select="selectReadiness" @changed="load" />
      <BusinessDetailDrawer :model-value="detailOpen && !suspended" title="工资批次" variant="workflow" :saving="detailBusy" :before-close="() => closeDetail(false)" @update:model-value="closeDetail">
        <RouterView v-if="!suspended" v-slot="{ Component }"><component :is="Component" :access="access" :allow-export="false" @changed="load" @busy="detailBusy = $event" /></RouterView>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.approval-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.approval-company-filter { width: 260px; max-width: 100%; }
.approval-filters :deep(.el-date-editor) { width: 185px; max-width: 100%; }
.approval-scope, .approval-note { margin: 10px 0 0; font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
.approval-note { color: var(--el-text-color-secondary); }
@media (max-width: 768px) { .approval-company-filter { width: 100%; }.approval-filters :deep(.el-button) { min-height: 44px; } }
</style>
