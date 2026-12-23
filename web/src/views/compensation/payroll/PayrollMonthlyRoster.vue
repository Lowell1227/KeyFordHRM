<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from 'vue-router';
import { ArrowRight, RefreshRight } from '@element-plus/icons-vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import { monthlyOriginQuery } from '@/router/payroll-return-context';
import { useAuthStore } from '@/stores/auth.store';
import { payrollError } from '@/api/payroll.api';
import { payrollMonthlyApi } from '@/api/payroll-monthly.api';
import type { PayrollMonthlyLink, PayrollMonthlyRosterQuery, PayrollMonthlyRosterResult, PayrollMonthlyRosterRow } from '@/types/payroll-monthly.types';
import { monthlyTarget, rosterLabels } from './payroll-monthly-presentation';
import type { WorkspaceCompany } from './payroll-workspace';

type CompanyState = {
  pending?: boolean;
  requestedPage?: number;
  data?: PayrollMonthlyRosterResult;
  readError?: string;
  confirmError?: string;
};
type DisplayRow = PayrollMonthlyRosterRow & { company: WorkspaceCompany['subject']; canConfigure: boolean; displayKey: string };
type RosterFilter = NonNullable<PayrollMonthlyRosterQuery['status']> | '';

const props = defineProps<{ companies: WorkspaceCompany[]; month: string; initialCompanyId?: string }>();
const emit = defineEmits<{ saving: [value: boolean]; recorded: [] }>();
const auth = useAuthStore(), router = useRouter();
const companyFilter = ref(''), status = ref<RosterFilter>('changes'), pageSize = ref(20);
const pendingView = ref(false);
const states = shallowRef<Record<string, CompanyState>>({});
const saving = ref(false);
const statusLabels = { ...rosterLabels, removed: '本月未纳入' };
const readable = computed(() => props.companies.filter(company => company.state === 'ready'
  && company.summary?.subjectId === company.subject.id && company.summary.month === props.month
  && company.summary.canReadRoster && company.summary.roster.canRead));
// The pending directory is common to the operator, so use just one authorized request and pager.
const pendingReader = computed(() => readable.value.find(company => company.summary?.roster.scopeCoverage === 'all_candidates'));
const displayed = computed(() => pendingView.value ? (pendingReader.value ? [pendingReader.value] : [])
  : readable.value.filter(company => !companyFilter.value || company.subject.id === companyFilter.value));
const pendingCount = computed(() => {
  const reader = pendingReader.value;
  if (!reader) return 0;
  return states.value[reader.subject.id]?.data?.pendingCount ?? reader.summary?.roster.pendingCount ?? 0;
});
const unavailable = computed(() => props.companies.filter(company => !readable.value.includes(company)));
const contextKey = computed(() => JSON.stringify([auth.token, auth.user?.id, props.month,
  readable.value.map(company => [company.subject.id, company.summary?.roster.scopeCoverage])]));
const busy = computed(() => displayed.value.some(company => states.value[company.subject.id]?.pending));
const hasRoster = computed(() => displayed.value.some(company => !!states.value[company.subject.id]?.data));
const emptyMessage = computed(() => {
  if (pendingView.value) return '没有缺少所属公司的员工';
  const partial = unavailable.value.length > 0 || displayed.value.some(company => !!states.value[company.subject.id]?.readError);
  return status.value === 'changes' ? partial ? '已读取的公司暂无变动或异常' : '当前未发现变动或异常'
    : '当前范围没有人员';
});
const confirmationCandidates = computed(() => pendingView.value ? [] : displayed.value.filter(company => {
  const state = states.value[company.subject.id];
  return state?.data?.confirmation?.canConfirm && state?.data?.confirmation.state !== 'confirmed' && !state.pending;
}));

const rows = computed<DisplayRow[]>(() => {
  const list: DisplayRow[] = [];
  for (const { subject } of displayed.value) {
    const data = states.value[subject.id]?.data;
    if (!data) continue;
    for (const row of data.rows) {
      if (!!row.sharedCandidate !== pendingView.value) continue;
      const key = `${subject.id}:${row.employeeId}:${row.status}`;
      list.push({ ...row, company: subject, canConfigure: data.canConfigure && !row.suggestedByArchive
        && (!pendingView.value || row.action?.path === '/users'), displayKey: key });
    }
  }
  return list;
});
const showActions = computed(() => rows.value.some(row => row.action && row.canConfigure));
const showDates = computed(() => rows.value.some(row => row.workDates.length));
const showReasons = computed(() => rows.value.some(row => !row.suggestedByArchive || row.changeLabels?.length));

let disposed = false, runId = 0, loadGeneration = 0;
const requests = new Map<string, number>();
function patchState(id: string, state: CompanyState) {
  states.value = { ...states.value, [id]: { ...states.value[id], ...state } };
}
function currentRead(subjectId: string, request: number, context: string) {
  return !disposed && requests.get(subjectId) === request && context === contextKey.value;
}
async function loadCompany(company: WorkspaceCompany, page = 1) {
  const id = company.subject.id, period = props.month;
  if (!auth.token || !displayed.value.some(row => row.subject.id === id)) return;
  const scope = pendingView.value ? 'pending' : 'company';
  const context = contextKey.value, request = ++runId;
  requests.set(id, request);
  patchState(id, { pending: true, requestedPage: page, data: undefined, readError: '', confirmError: '' });
  try {
    const data = await payrollMonthlyApi.roster({ subjectId: id, month: period, scope, page, pageSize: pageSize.value,
      ...(scope === 'company' && status.value ? { status: status.value } : {}) });
    if (!currentRead(id, request, context)) return;
    if (data.subjectId !== id || data.month !== period || data.scope !== scope) throw new Error('名单范围已变化，请刷新月度工资');
    patchState(id, { data });
  } catch (cause) {
    const message = await payrollError(cause);
    if (currentRead(id, request, context)) patchState(id, { readError: message });
  } finally {
    if (currentRead(id, request, context)) patchState(id, { pending: false });
  }
}
async function reload() {
  const generation = ++loadGeneration;
  requests.clear();
  states.value = {};
  const companies = [...displayed.value];
  for (const company of companies) patchState(company.subject.id, { pending: true });
  for (let start = 0; start < companies.length && !disposed && generation === loadGeneration; start += 4) {
    await Promise.all(companies.slice(start, start + 4).map(company => loadCompany(company)));
  }
}
watch([contextKey, () => props.initialCompanyId], () => {
  requests.clear();
  states.value = {};
  companyFilter.value = props.initialCompanyId ?? '';
  pendingView.value = false;
}, { flush: 'sync', immediate: true });
watch([contextKey, companyFilter, status, pageSize, pendingView], () => { void reload(); }, { immediate: true });
watch(saving, value => emit('saving', value), { flush: 'sync' });
onBeforeRouteLeave(() => !saving.value);
onBeforeRouteUpdate(() => !saving.value);
onScopeDispose(() => {
  disposed = true;
  requests.clear();
  if (saving.value) emit('saving', false);
});
async function confirmList(companies: WorkspaceCompany[]) {
  if (pendingView.value || saving.value || !companies.length) return;
  const context = contextKey.value, period = props.month;
  saving.value = true;
  try {
    await Promise.all(companies.map(async company => {
      const id = company.subject.id, before = states.value[id]?.data;
      if (!before?.confirmation?.canConfirm || before.confirmation.state === 'confirmed') return;
      patchState(id, { confirmError: '' });
      try {
        const confirmation = await payrollMonthlyApi.confirmRoster({ subjectId: id, month: period, sourceHash: before.sourceHash });
        if (!disposed && context === contextKey.value && states.value[id]?.data?.sourceHash === before.sourceHash) {
          patchState(id, { data: { ...before, confirmation } });
          emit('recorded');
        }
      } catch (cause) {
        const message = await payrollError(cause);
        if (!disposed && context === contextKey.value) patchState(id, { confirmError: message });
      }
    }));
  } finally { saving.value = false; }
}
function openLink(link: PayrollMonthlyLink, subjectId: string) {
  if (saving.value) return;
  const target = monthlyTarget(link, subjectId, props.month);
  if (link.path === '/payroll/standards') Object.assign(target.query, { tab: 'rules' });
  if (target.path.startsWith('/payroll/')) Object.assign(target.query, monthlyOriginQuery(props.month, 'prepare', props.companies.map(row => row.subject.id)));
  window.open(router.resolve(target).href, '_blank', 'noopener,noreferrer');
}
function workPeriod(row: PayrollMonthlyRosterRow) {
  const start = row.workDates[0], end = row.workDates[row.workDates.length - 1];
  return !start ? '—' : start === end ? start : `${start} 至 ${end}（${row.workDates.length}天）`;
}
function companyName(row: DisplayRow) {
  if (row.sharedCandidate) return '归属待核定';
  if (row.suggestedByArchive) return `${row.company.name}（待核）`;
  if (row.status === 'removed') return `${row.company.name}（上月）`;
  return row.company.name;
}
function statusLabel(row: PayrollMonthlyRosterRow) {
  return row.suggestedByArchive ? '档案匹配' : statusLabels[row.status];
}
function changeSummary(data?: PayrollMonthlyRosterResult) {
  if (!data || typeof data.changeCount !== 'number') return '';
  if (typeof data.personnelChanges === 'number') {
    const issues = data.summary.unassigned + data.summary.conflict;
    return [data.personnelChanges ? `人员变动 ${data.personnelChanges} 人` : '', issues ? `归属待核 ${issues} 人` : ''].filter(Boolean).join(' · ');
  }
  const suggestions = data.suggestedCount ?? 0;
  const remaining = data.changeCount - suggestions;
  if (suggestions && remaining <= 0) return '';
  return `${suggestions ? '另有 ' : ''}${remaining} 条变动或异常`;
}
function confirmedAt(value: string | null) {
  return value ? new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value)) : '';
}
</script>

<template>
  <section class="monthly-roster" aria-label="发薪名单明细" data-testid="monthly-roster" :aria-busy="busy || saving">
    <p v-if="companyFilter && !displayed.length" role="alert">当前无法查看所选公司的名单。<el-button link type="primary" @click="companyFilter = ''">查看可见公司</el-button></p>
    <template v-else-if="readable.length">
      <header class="roster-toolbar">
        <el-select v-if="!pendingView" v-model="companyFilter" :empty-values="[null, undefined]" aria-label="名单发薪公司" class="roster-filter" :disabled="saving">
          <el-option label="全部所选公司" value="" />
          <el-option v-for="{ subject } in readable" :key="subject.id" :label="subject.name" :value="subject.id" />
        </el-select>
        <el-select v-if="!pendingView" v-model="status" :empty-values="[null, undefined]" aria-label="名单状态" class="roster-filter" :disabled="saving">
          <el-option label="变动和异常" value="changes" />
          <el-option label="完整当月名单" value="" />
          <el-option v-for="(label, key) in rosterLabels" :key="key" :value="key" :label="label" />
        </el-select>
        <strong v-if="pendingView">所属公司待补 · {{ pendingCount }} 人</strong>
        <el-button :icon="RefreshRight" :disabled="busy || saving" @click="reload">刷新名单</el-button>
        <el-button v-if="pendingReader" type="primary" link :disabled="saving" data-testid="roster-scope-toggle"
          @click="pendingView = !pendingView">{{ pendingView ? '返回公司名单' : `所属公司待补（${pendingCount}）` }}</el-button>
        <el-button v-if="confirmationCandidates.length > 1" type="primary" :loading="saving" :disabled="busy" @click="confirmList(confirmationCandidates)">
          记录 {{ confirmationCandidates.length }} 家已核对
        </el-button>
      </header>
      <p v-if="!pendingView && confirmationCandidates.length" class="roster-muted">核对记录用于留痕。名单按员工档案生成，无归属冲突时可继续办理。</p>
      <p v-if="unavailable.length" class="roster-feedback" role="status">部分所选公司尚无法查看名单，请核对公司授权或刷新月度工资。</p>
      <ul class="roster-companies" :aria-label="pendingView ? '所属公司待补人员' : '各公司名单确认状态'">
        <li v-for="company in displayed" :key="company.subject.id" class="roster-company">
          <div v-if="pendingView" class="roster-company-status">
            <span>请核对员工档案中的所属公司和任职日期，再刷新名单。</span>
          </div>
          <div v-else class="roster-company-status">
            <strong>{{ company.subject.name }}</strong>
            <template v-if="states[company.subject.id]?.data">
              <span>{{ states[company.subject.id]?.data?.summary.included ?? 0 }} 人已纳入</span>
              <el-tag v-if="states[company.subject.id]?.data?.suggestedCount" type="warning">档案匹配 {{ states[company.subject.id]?.data?.suggestedCount }} 人待核</el-tag>
              <span v-if="changeSummary(states[company.subject.id]?.data)">{{ changeSummary(states[company.subject.id]?.data) }}</span>
              <el-tag v-if="states[company.subject.id]?.data?.confirmation?.state === 'confirmed'" type="success">
                已核对 {{ confirmedAt(states[company.subject.id]?.data?.confirmation?.confirmedAt ?? null) }}
              </el-tag>
              <el-tag v-else-if="states[company.subject.id]?.data?.confirmation?.state === 'changed'" type="warning">名单已变动，请重新查看</el-tag>
              <el-tag v-else-if="states[company.subject.id]?.data?.confirmation?.canConfirm" type="info">核对记录可选</el-tag>
            </template>
            <span v-else-if="states[company.subject.id]?.pending">读取名单中</span>
          </div>
          <div class="roster-company-actions">
            <el-button v-if="!pendingView && states[company.subject.id]?.data?.confirmation?.canConfirm && states[company.subject.id]?.data?.confirmation?.state !== 'confirmed'"
              type="primary" plain :disabled="saving" @click="confirmList([company])">记录已核对</el-button>
            <RouterLink v-if="!pendingView && states[company.subject.id]?.data?.canConfigure" to="/users" target="_blank" rel="noopener noreferrer">核对员工档案</RouterLink>
            <el-button v-if="states[company.subject.id]?.readError" :disabled="saving" @click="loadCompany(company, states[company.subject.id]?.requestedPage)">重试名单</el-button>
          </div>
          <p v-if="states[company.subject.id]?.readError || states[company.subject.id]?.confirmError" class="roster-error" role="alert">
            {{ states[company.subject.id]?.readError || states[company.subject.id]?.confirmError }}
          </p>
          <p v-else-if="!pendingView && states[company.subject.id]?.data?.suggestedCount && !states[company.subject.id]?.data?.summary.included
              && !states[company.subject.id]?.data?.summary.conflict" class="roster-muted">请核对员工档案中的所属公司和任职日期。</p>
          <p v-else-if="!pendingView && states[company.subject.id]?.data?.confirmation?.reason" class="roster-muted">{{ states[company.subject.id]?.data?.confirmation?.reason }}</p>
          <ListPagination v-if="(states[company.subject.id]?.data?.total ?? 0) > pageSize" :current-page="states[company.subject.id]?.data?.page ?? 1"
            :page-size="pageSize" :total="states[company.subject.id]?.data?.total ?? 0" :show-page-size="false" :disabled="busy || saving"
            @update:current-page="page => loadCompany(company, page)" />
        </li>
      </ul>
      <p v-if="busy && !rows.length" class="roster-feedback" role="status">正在读取名单…</p>
      <div v-else-if="hasRoster && !pendingView && status === 'changes' && !rows.length" class="roster-feedback">
        {{ emptyMessage }}
        <el-button link type="primary" :disabled="saving || busy" @click="status = ''">查看完整名单</el-button>
      </div>
      <template v-else-if="hasRoster">
        <div class="desktop-result-table">
          <el-table :data="rows" row-key="displayKey" :empty-text="emptyMessage" data-testid="monthly-roster-table">
            <el-table-column label="发薪公司" min-width="130"><template #default="{ row }">{{ companyName(row as DisplayRow) }}</template></el-table-column>
            <el-table-column label="员工" min-width="135"><template #default="{ row }"><strong>{{ row.name }}</strong><div class="roster-muted">{{ row.employeeNo || '工号待核' }}</div></template></el-table-column>
            <el-table-column label="状态" min-width="110"><template #default="{ row }">
              <el-tag :type="row.status === 'included' ? 'success' : row.status === 'excluded' ? 'info' : 'warning'">{{ statusLabel(row as DisplayRow) }}</el-tag>
            </template></el-table-column>
            <el-table-column v-if="showReasons" label="变动或待核原因" min-width="230">
              <template #default="{ row }"><strong v-if="row.changeLabels?.length">{{ row.changeLabels.join('、') }}</strong><div v-if="!row.suggestedByArchive" class="roster-muted">{{ row.reason }}</div></template>
            </el-table-column>
            <el-table-column v-if="showDates" label="适用日期" min-width="135"><template #default="{ row }">{{ workPeriod(row as PayrollMonthlyRosterRow) }}</template></el-table-column>
            <el-table-column v-if="showActions" label="办理" min-width="130">
              <template #default="{ row }">
                <el-button v-if="row.action && row.canConfigure" link type="primary" :icon="ArrowRight" :disabled="saving" title="在新标签页打开" @click="openLink(row.action, row.company.id)">{{ row.action.label }}</el-button>
                <span v-else-if="row.sharedCandidate" class="roster-muted">待确定发薪公司</span>
              </template>
            </el-table-column>
          </el-table>
        </div>
        <div class="mobile-result-list" data-testid="monthly-roster-mobile">
          <MobileResultCard v-for="row in rows" :key="row.displayKey">
            <template #title>{{ row.name }} <span class="roster-muted">{{ row.employeeNo || '工号待核' }}</span></template>
            <template #status><el-tag :type="row.status === 'included' ? 'success' : row.status === 'excluded' ? 'info' : 'warning'">{{ statusLabel(row) }}</el-tag></template>
            <div class="mobile-result-field"><span class="mobile-result-field__label">发薪公司</span><span class="mobile-result-field__value">{{ companyName(row) }}</span></div>
            <div v-if="!row.suggestedByArchive || row.changeLabels?.length" class="mobile-result-field"><span class="mobile-result-field__label">变动或待核原因</span><span class="mobile-result-field__value">{{ row.suggestedByArchive ? row.changeLabels?.join('、') : [...(row.changeLabels ?? []), row.reason].join(' · ') }}</span></div>
            <div v-if="row.workDates.length" class="mobile-result-field"><span class="mobile-result-field__label">适用日期</span><span class="mobile-result-field__value">{{ workPeriod(row) }}</span></div>
            <template v-if="row.action && row.canConfigure" #actions><el-button link type="primary" :icon="ArrowRight" :disabled="saving" title="在新标签页打开" @click="openLink(row.action!, row.company.id)">{{ row.action.label }}</el-button></template>
          </MobileResultCard>
          <p v-if="!rows.length" class="roster-feedback">{{ emptyMessage }}</p>
        </div>
      </template>
    </template>
    <el-empty v-else description="当前选择没有可查阅发薪名单的公司" />
  </section>
</template>

<style scoped>
.monthly-roster { min-width: 0; }
.roster-toolbar, .roster-company-status, .roster-company-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.roster-toolbar { margin-bottom: 14px; }
.roster-toolbar :deep(.el-button), .roster-company-actions :deep(.el-button) { margin: 0; }
.roster-filter { width: 180px; max-width: 100%; }
.roster-companies { display: grid; gap: 0; margin: 0 0 14px; padding: 0; list-style: none; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; }
.roster-company { display: flex; justify-content: space-between; gap: 8px 16px; flex-wrap: wrap; padding: 8px 12px; min-width: 0; }
.roster-company + .roster-company { border-top: 1px solid var(--el-border-color-lighter); }
.roster-company .roster-muted, .roster-error { flex-basis: 100%; margin: 0; }
.roster-company-status > span, .roster-muted { font-size: 13px; color: var(--el-text-color-secondary); line-height: 20px; }
.roster-feedback { margin: 12px 0; font-size: 14px; }
.roster-error { color: var(--el-color-danger-dark-2); }
.monthly-roster :deep(.cell) { overflow-wrap: anywhere; }
.monthly-roster :deep(.el-button > span) { white-space: normal; overflow-wrap: anywhere; text-align: left; }
@media (max-width: 768px) {
  .roster-filter { width: calc(50% - 4px); }
  .mobile-result-list { display: grid; gap: 10px; }
  .monthly-roster :deep(.el-button), .roster-filter :deep(.el-select__wrapper) { min-height: 44px; }
}
</style>
