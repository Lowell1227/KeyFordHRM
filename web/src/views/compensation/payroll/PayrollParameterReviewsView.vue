<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter, type LocationQueryRaw } from 'vue-router';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { useAuthStore } from '@/stores/auth.store';
import { payrollApi, payrollError } from '@/api/payroll.api';
import type { PayrollParameterRelease } from '@/types/payroll.types';
import ListPagination from '@/components/common/ListPagination.vue';
import PayrollCompanySelect from './PayrollCompanySelect.vue';
import { monthlyReturnTarget } from '../../../router/payroll-return-context';
import { parseCompanySelection, companySelectionAllowed } from './payroll-company-selection';
import { payrollBusinessMonth } from './payroll-state';
import { canReviewMaterials, canSubmitMaterials, forReviewCompanies, matchesReview, materialScope, type ReviewMode } from './payroll-material-reviews';
import PayrollDeductionSettingsForm from './PayrollDeductionSettingsForm.vue';
import { attendanceTypeLabels } from './payroll-attendance-mappings';
import PayrollParameterComparison from './PayrollParameterComparison.vue';
import { payrollTime } from './payroll-workflow-presentation';

const auth = useAuthStore();
const route = useRoute(), router = useRouter();
const note = ref(''), fieldError = ref(''), actionError = ref(''), busy = ref(false);
const labels = { pending: '待主管审核', approved: '已发布', returned: '已退回', withdrawn: '已撤回' };
const access = computed(() => auth.user?.payrollAccess);
const subjects = computed(() => access.value?.enabled ? access.value.subjects.filter(s => canSubmitMaterials(s) || canReviewMaterials(s)) : []);
const selection = computed(() => parseCompanySelection(route.query));
const ids = computed(() => selection.value.kind === 'all' ? subjects.value.map(s => s.id)
  : selection.value.kind === 'selected' ? selection.value.ids : []);
const scope = computed(() => subjects.value.filter(s => ids.value.includes(s.id)));
const month = computed(() => typeof route.query.month === 'string' ? route.query.month : payrollBusinessMonth());
const deductions = computed(() => route.query.reviewKind === 'deductions' || (!route.query.reviewKind && selected.value?.kind === 'deduction'));
const loading = ref(false), refreshing = ref(true), accessError = ref('');
const failures = ref<string[]>([]), entries = shallowRef<PayrollParameterRelease[]>([]);
const selected = ref<PayrollParameterRelease>();
const error = computed(() => accessError.value || (refreshing.value ? '' : selection.value.kind === 'invalid' ? selection.value.error
  : !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month.value) || Array.isArray(route.query.month) || route.query.month === null ? '工资月份无效，请重新选择'
  : !ids.value.length ? '请选择发薪公司'
  : !companySelectionAllowed(selection.value, subjects.value.map(s => s.id)) ? '所选公司缺少资料审核或经办权限，请重新选择' : ''));
const page = ref(1), pageSize = ref(20);
const options = computed(() => [
  ...(deductions.value && scope.value.some(canSubmitMaterials) ? [{ value: 'pending', label: scope.value.some(canReviewMaterials) ? '与我有关的待审' : '待主管审核' }] : []),
  ...(scope.value.some(canReviewMaterials) ? [{ value: 'mine', label: '待我审核' }] : []),
  ...(scope.value.some(canSubmitMaterials) ? [{ value: 'submitted', label: '我提交的' }] : []),
  { value: 'recent', label: '近期记录' },
]);
const activeOption = computed(() => options.value.find(o => o.value === route.query.reviewScope) ?? options.value[0]!);
const mode = computed(() => activeOption.value.value as ReviewMode);
const company = (row: PayrollParameterRelease) => scope.value.find(s => s.id === row.subjectId);
const matches = (row: PayrollParameterRelease, filter: ReviewMode) => {
  const subject = company(row);
  return !!subject && matchesReview(subject, row, auth.user?.id ?? '', filter);
};
const relevant = computed(() => entries.value.filter(row => (row.kind === 'deduction') === deductions.value));
const rows = computed(() => relevant.value.filter(row => matches(row, mode.value)));
const visibleRows = computed(() => rows.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value));
const scopeLabel = computed(() => (scope.value.length === 1 ? scope.value[0]!.name : scope.value.length + ' 家公司')
  + ' · ' + (deductions.value ? '扣缴资料 · 所有发薪日' : month.value + ' 适用的工资规则与标准'));
const emptyText = computed(() => refreshing.value || loading.value ? '正在读取资料审核记录…'
  : error.value ? '请先核对工资月份和发薪公司'
  : failures.value.length ? '部分公司读取失败，待办尚未核实'
  : scopeLabel.value + '，' + ({ mine: '暂无待我审核的资料', submitted: '近期没有我提交的资料', pending: '暂无与我有关的待审申请', recent: '暂无近期记录' }[mode.value])
    + (relevant.value.length ? '。可查看近期记录（' + relevant.value.length + '）' : ''));
const canEdit = computed(() => !!selected.value && !!company(selected.value) && canSubmitMaterials(company(selected.value)!));
const mayDecide = computed(() => !!selected.value && matches(selected.value, 'mine'));
const mayWithdraw = computed(() => selected.value?.status === 'pending' && matches(selected.value, 'submitted'));
const subjectId = computed(() => selected.value?.subjectId ?? '');
function filter(values: LocationQueryRaw) {
  if (busy.value || selected.value) return;
  void router.replace({ path: route.path, query: { ...route.query, releaseId: undefined, ...values } });
}
function returnToMonthly() {
  const saved = monthlyReturnTarget({ userId: auth.user?.id ?? null, expiresAt: auth.expiresAt, access: access.value });
  void router.push(saved ?? { path: '/payroll/monthly', query: { month: month.value, subjectIds: scope.value.map(s => s.id).join(','), stage: 'prepare' } });
}
const redoTarget = computed(() => {
  const row = selected.value;
  if (!row || !['withdrawn', 'returned'].includes(row.status) || !matches(row, 'submitted')) return undefined;
  const draftId = row.kind === 'rule' ? row.ruleId : row.kind === 'standard' ? row.standardId : row.deductionId;
  if (!draftId) return undefined;
  return row.kind === 'deduction' ? { path: '/payroll/deductions', query: { subjectId: row.subjectId, month: month.value, draftId } }
    : { path: '/payroll/standards', query: { subjectId: row.subjectId, month: month.value, draftId, tab: row.kind === 'rule' ? 'rules' : 'standards' } };
});
const redoLabel = computed(() => selected.value?.kind === 'rule' ? '修改工资规则并重送' : selected.value?.kind === 'standard' ? '修改工资标准并重送' : '修改扣缴资料并重送');
function title(value: unknown) {
  const row = value as PayrollParameterRelease;
  const label = row.kind === 'standard' ? (row.standard?.employee.name ?? '员工') + ' 工资标准'
    : row.kind === 'deduction' ? (row.deduction?.employee.name ?? '员工') + ' 扣缴资料' : '工资规则';
  return label + ' · V' + row.parameterVersion;
}
const directEntry = shallowRef<PayrollParameterRelease>();
let sequence = 0, disposed = false;
function clear() {
  sequence++; directEntry.value = undefined; selected.value = undefined; entries.value = []; failures.value = []; loading.value = false;
  fieldError.value = ''; actionError.value = ''; note.value = '';
}
function resolveSelection() {
  const id = route.query.releaseId;
  selected.value = typeof id === 'string' ? entries.value.find(row => row.id === id) ?? (directEntry.value?.id === id ? directEntry.value : undefined) : undefined;
}
async function load() {
  if (disposed || refreshing.value || error.value || !scope.value.length) return;
  const request = ++sequence, period = month.value;
  const current = () => !disposed && request === sequence;
  const results: PayrollParameterRelease[] = [], rejected: string[] = [];
  loading.value = true; directEntry.value = undefined;
  await forReviewCompanies(scope.value, current, async subject => {
    try {
      const values = await payrollApi.parameterReleases(subject.id);
      if (!current()) return;
      // 从资料页直达的申请可能在所选月份之后生效。保留详情入口，不并入本月清单。
      const monthly = materialScope(subject, values, period);
      const direct = values.find(row => row.id === route.query.releaseId);
      if (direct && !monthly.includes(direct)) directEntry.value = direct;
      results.push(...monthly);
    } catch (cause) { rejected.push(subject.name + ' · ' + await payrollError(cause)); }
  });
  if (!current()) return;
  entries.value = results.sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
  failures.value = rejected;
  loading.value = false;
  resolveSelection();
}
async function refresh() {
  refreshing.value = true; accessError.value = ''; clear();
  try { await auth.refreshPayrollAccess(); await nextTick(); }
  catch (cause) { if (!disposed) accessError.value = await payrollError(cause); }
  finally { refreshing.value = false; }
  await load();
}
const range = [month, () => JSON.stringify(scope.value), error, access, () => auth.user?.id, () => auth.token] as const;
watch(range, clear, { flush: 'sync' });
watch(range, () => { if (!refreshing.value && !loading.value) void load(); });
watch(() => auth.payrollAccessSequence, clear, { flush: 'sync' });
watch([month, () => JSON.stringify(ids.value), mode, deductions], () => { page.value = 1; });
watch(() => rows.value.length, n => { page.value = Math.min(page.value, Math.max(1, Math.ceil(n / pageSize.value))); });
watch(() => route.query.releaseId, () => { resolveSelection(); note.value = ''; fieldError.value = ''; actionError.value = ''; });
onMounted(refresh);
onScopeDispose(() => { disposed = true; clear(); });
function view(value: PayrollParameterRelease) {
  if (!busy.value && !loading.value && rows.value.some(row => row.id === value.id && row.subjectId === value.subjectId)) void router.push({ path: route.path, query: { ...route.query, month: month.value, releaseId: value.id } });
}
async function mayClose() {
  if (busy.value) return false;
  if (!note.value.trim()) return true;
  try { await ElMessageBox.confirm('放弃尚未提交的办理意见？', '离开审核', { confirmButtonText: '放弃修改', cancelButtonText: '继续办理' }); return true; }
  catch { return false; }
}
async function close(value: boolean) {
  if (value || !await mayClose()) return;
  note.value = '';
  const { releaseId: _, ...query } = route.query;
  if (deductions.value) query.reviewKind = 'deductions';
  await router.push({ query });
}
onBeforeRouteLeave(mayClose);
onBeforeRouteUpdate(async (to, from) => to.fullPath === from.fullPath || await mayClose());
function beforeClose() { void close(false); }
function returnToDraft() { if (!busy.value && redoTarget.value) void router.push(redoTarget.value); }
async function decide(action: 'approve' | 'return' | 'withdraw') {
  const row = selected.value; if (!row || busy.value || loading.value || refreshing.value) return;
  if (action === 'withdraw' ? !mayWithdraw.value : !mayDecide.value) return;
  fieldError.value = ''; actionError.value = '';
  if (action !== 'approve' && !note.value.trim()) { fieldError.value = '请填写办理原因'; return; }
  busy.value = true;
  try {
    const before = sequence;
    const result = action === 'withdraw' ? await payrollApi.withdrawParameter(row.id, row.attempt, note.value.trim())
      : await payrollApi.decideParameter(row.id, row.attempt, action, note.value.trim());
    if (before !== sequence) return;
    if (result.id !== row.id || result.subjectId !== row.subjectId) throw new Error('返回的申请与当前资料不符，请刷新核实');
    selected.value = result; note.value = ''; await load();
  } catch (cause) { actionError.value = await payrollError(cause); }
  finally { busy.value = false; }
}
const dates = (row: PayrollParameterRelease) => row.kind === 'deduction' ? row.snapshot.payDate ?? '待核实'
  : row.snapshot.effectiveFrom + ' 至 ' + (row.snapshot.effectiveTo ?? '长期');
const statusText = (row: PayrollParameterRelease) => matches(row, 'mine') ? '待我审核' : labels[row.status];
const workdays = (days: Array<{ units: string }>) => days.reduce((total, day) => total + Math.round(Number(day.units) * 10000), 0) / 10000;
function manualEmployeeLabel(id: string) {
  const person = selected.value?.manualEmployees?.find(employee => employee.id === id);
  return person ? `${person.name}${person.employeeNo ? ` · ${person.employeeNo}` : ''}` : `记录不可用（${id.slice(-8)}）`;
}
function scopeEmployeeLabel(id: string) {
  const person = selected.value?.scopeEmployees?.find(employee => employee.id === id);
  return person ? `${person.name}${person.employeeNo ? ` · ${person.employeeNo}` : ''}` : `记录不可用（${id.slice(-8)}）`;
}
function scopeCompanyLabel(id: string) {
  return selected.value?.scopeCompanies?.find(company => company.id === id)?.name ?? `原公司记录（${id.slice(-8)}）`;
}
const time = payrollTime;
function goToStandards() { void router.push({ path: '/payroll/standards', query: { subjectId: subjectId.value, month: month.value, tab: 'standards' } }); }
</script>
<template>
  <BusinessListPage variant="workflow" :loading="loading || refreshing" data-testid="payroll-material-review">
    <template #filters>
      <div class="review-filters">
        <PayrollCompanySelect :model-value="ids" :subjects="subjects" :disabled="refreshing || busy || !!selected"
          class="company-select" @update:model-value="filter({ subjectId: undefined, subjectIds: $event.join(',') })" />
        <el-date-picker v-if="!deductions" :model-value="month" type="month" value-format="YYYY-MM" format="YYYY年MM月" aria-label="工资归属月"
          :disabled="refreshing || busy || !!selected" :clearable="false" @update:model-value="filter({ month: $event })" />
        <el-segmented :model-value="deductions ? 'deductions' : 'monthly'" :disabled="busy || !!selected"
          :options="[{ label: '工资规则与标准', value: 'monthly' }, { label: '扣缴资料', value: 'deductions' }]"
          @change="filter({ reviewKind: $event, reviewScope: undefined })" />
        <el-button :disabled="busy || !!selected" :loading="refreshing" @click="refresh">刷新</el-button>
        <el-button :disabled="busy || !!selected" @click="returnToMonthly">返回月度工资</el-button>
      </div>
      <div class="review-filters">
        <el-segmented :model-value="mode" :options="options" :disabled="busy || !!selected" @change="filter({ reviewScope: $event })" />
        <span role="status" class="review-caption">{{ scopeLabel }} · {{ refreshing || loading ? '读取中' : error ? '待核实' : (failures.length ? '已读取 ' : '') + rows.length + ' 条' }}</span>
      </div>
      <p class="review-caption" v-if="deductions || mode === 'recent' || mode === 'submitted'">
        <template v-if="deductions">扣缴资料按发薪日列出，未按工资月筛选。</template>
        <template v-if="mode === 'recent' || mode === 'submitted'">每家公司从全部待审和最近 100 条已办理申请中筛选。</template>
      </p>
    </template>
    <template #feedback>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <el-alert v-for="failure in failures" :key="failure" :title="failure" type="error" :closable="false" />
      <el-alert v-if="!loading && !refreshing && !error && route.query.releaseId && !selected" type="warning" :closable="false" title="当前公司可见的近期申请中未找到这条记录，请核对公司或刷新。" />
    </template>
    <template #desktop-list>
      <el-table :data="visibleRows" height="100%" :empty-text="emptyText">
        <el-table-column label="发薪公司" min-width="135"><template #default="{ row }">{{ company(row as PayrollParameterRelease)?.name }}</template></el-table-column>
        <el-table-column label="审核资料" min-width="170"><template #default="{ row }">{{ title(row as PayrollParameterRelease) }}</template></el-table-column>
        <el-table-column :label="deductions ? '发薪日' : '适用日期'" :min-width="deductions ? 118 : 190"><template #default="{ row }">{{ dates(row as PayrollParameterRelease) }}</template></el-table-column>
        <el-table-column label="提交人" min-width="100"><template #default="{ row }">{{ row.submittedBy.name }}</template></el-table-column>
        <el-table-column label="直属主管" min-width="100"><template #default="{ row }">{{ row.reviewer.name }}</template></el-table-column>
        <el-table-column label="状态" min-width="110"><template #default="{ row }">{{ statusText(row as PayrollParameterRelease) }}</template></el-table-column>
        <el-table-column label="操作" width="95" fixed="right"><template #default="{ row }"><el-button link type="primary" @click="view(row as PayrollParameterRelease)">{{ matches(row as PayrollParameterRelease, 'mine') ? '审核' : '查看' }}</el-button></template></el-table-column>
      </el-table>
    </template>
    <template #mobile-list>
      <MobileResultCard v-for="row in visibleRows" :key="row.id">
        <template #title>{{ title(row) }}</template><template #status>{{ statusText(row) }}</template>
        <div>{{ company(row)?.name }}</div>
        <div>{{ deductions ? '发薪日' : '适用日期' }} {{ dates(row) }}</div>
        <div>{{ row.submittedBy.name }} 提交 → {{ row.reviewer.name }} 审核</div>
        <template #actions><el-button link type="primary" @click="view(row)">{{ matches(row, 'mine') ? '审核' : '查看' }}</el-button></template>
      </MobileResultCard>
      <el-empty v-if="!visibleRows.length" :description="emptyText" />
    </template>
    <template #pagination><ListPagination v-model:current-page="page" v-model:page-size="pageSize" :total="rows.length" :disabled="loading || refreshing" /></template>
    <template #detail>
      <BusinessDetailDrawer :model-value="!!selected" title="工资资料审核" variant="wide" :saving="busy" :before-close="beforeClose" @update:model-value="close">
        <template v-if="selected">
          <h3>{{ company(selected)?.name }} · {{ title(selected) }}</h3>
          <p v-if="selected.kind === 'deduction'" class="review-path">发薪日 {{ selected.snapshot.payDate ?? '待核实' }}。请核对扣缴对应的发放日期。</p>
          <el-alert v-else-if="selected.id === directEntry?.id" type="warning" :closable="false" :title="`这份资料不适用于 ${month} 工资，请核对生效日期。`" />
          <dl class="parameter-grid"><div><dt>状态</dt><dd>{{ labels[selected.status] }}</dd></div><div><dt>生效日期</dt><dd>{{ selected.snapshot.effectiveFrom }}</dd></div><div><dt>结束日期</dt><dd>{{ selected.snapshot.effectiveTo ?? '长期' }}</dd></div><div><dt>替代版本</dt><dd>{{ selected.previousParameterId ? '替代前一已发布版本' : '首次发布' }}</dd></div></dl>
          <p class="review-path">{{ selected.submittedBy.name }} 提交 → 直属主管 {{ selected.reviewer.name }} 审核资料；工资批次另走已配置的审批流程。</p>
          <el-alert v-if="mayWithdraw" title="填写撤回原因后，可将本次申请撤回到草稿重做，原审核记录保留。" type="info" :closable="false" />
          <el-alert v-else-if="redoTarget" :title="selected.status === 'withdrawn' ? '申请已撤回到草稿。请回原资料修改后重新提交主管审核。' : '资料已退回。请回原资料修改后重新提交主管审核。'" type="info" :closable="false" />
          <PayrollParameterComparison :release="selected" />
          <p v-if="selected.kind === 'standard' && selected.snapshot.performanceMode === 'included_fixed'" class="review-path">绩效已含在月薪，随固定工资折算计发。</p>
          <p v-else-if="selected.kind === 'standard' && selected.snapshot.performanceBase == null" class="review-path">个人绩效基数：未配置（人工金额不使用）</p>
          <template v-if="selected.snapshot.config">
            <section v-if="selected.snapshot.config.employeeScope" class="parameter-section">
              <h4>发薪归属</h4>
              <p>{{ selected.snapshot.config.employeeScope.evidenceRef }}</p>
              <p v-if="selected.snapshot.config.employeeScope.affiliationCompanyIds?.length">按归属公司纳入 · {{ selected.snapshot.config.employeeScope.affiliationCompanyIds.map(scopeCompanyLabel).join('、') }}</p>
              <p v-if="selected.snapshot.config.employeeScope.employeeIds.length">指定人员 · {{ selected.snapshot.config.employeeScope.employeeIds.map(scopeEmployeeLabel).join('、') }}</p>
              <p v-if="selected.snapshot.config.employeeScope.excludedEmployeeIds?.length">从归属公司范围排除 · {{ selected.snapshot.config.employeeScope.excludedEmployeeIds.map(scopeEmployeeLabel).join('、') }}</p>
            </section>
            <section v-if="Object.keys(selected.snapshot.config.attendanceMappings ?? {}).length" class="parameter-section">
              <h4>钉钉假勤分类</h4><dl class="manual-amounts"><div v-for="(mapping, key) in selected.snapshot.config.attendanceMappings" :key="key"><dt>{{ key }}</dt><dd>{{ attendanceTypeLabels[mapping.type] }}{{ mapping.overtimeKind ? ` · ${{ weekday: '工作日', restday: '休息日', holiday: '节假日' }[mapping.overtimeKind]}` : '' }}</dd></div></dl>
            </section>
            <section v-for="(calendar, key) in selected.snapshot.config.workCalendars" :key="key" class="parameter-section">
              <h4>{{ key }} 工作日日历 · {{ workdays(calendar.days) }}天</h4><p>{{ calendar.sourceVersion }} · {{ calendar.evidenceRef }}</p>
              <p>应出勤：{{ calendar.days.filter(day => Number(day.units) > 0).map(day => `${day.workDate.slice(-2)}日${day.units !== '1' ? `(${day.units})` : ''}`).join('、') }}</p>
            </section>
            <section v-for="(mapping, key) in selected.snapshot.config.performance" :key="key" class="parameter-section">
              <template v-if="mapping.sourceKind === 'manual'">
                <h4>{{ key }} 绩效工资</h4><p>确认依据：{{ mapping.evidenceRef }}</p>
                <dl class="manual-amounts" data-testid="payroll-manual-review">
                  <div v-for="(amount, employeeId) in mapping.manualAmounts" :key="employeeId"><dt>{{ manualEmployeeLabel(employeeId) }}</dt><dd>{{ amount }} 元</dd></div>
                </dl>
                <p v-if="!Object.keys(mapping.manualAmounts ?? {}).length">金额待确认</p>
              </template>
              <template v-else>
                <h4>{{ key }} 绩效系数</h4><p>{{ mapping.coefficientVersion }} · {{ mapping.evidenceRef }}</p>
                <dl class="parameter-grid"><div v-for="(value, grade) in mapping.coefficients" :key="grade"><dt>{{ grade }}等</dt><dd>{{ value }}</dd></div></dl>
              </template>
            </section>
            <el-collapse><el-collapse-item title="高级追溯 · 完整参数" name="parameters"><pre>{{ JSON.stringify(selected.snapshot.config, null, 2) }}</pre></el-collapse-item></el-collapse>
          </template>
          <details v-if="selected.snapshot.settings"><summary>完整扣缴资料 · 发薪日 {{selected.snapshot.payDate}}</summary><PayrollDeductionSettingsForm :model-value="selected.snapshot.settings" disabled/></details>
          <h4>办理记录</h4>
          <el-timeline><el-timeline-item :timestamp="time(selected.submittedAt)">{{ selected.submittedBy.name }} · 提交主管审核</el-timeline-item><el-timeline-item v-if="selected.decidedAt" :timestamp="time(selected.decidedAt)">{{ selected.status === 'withdrawn' ? selected.submittedBy.name : selected.reviewer.name }} · {{ labels[selected.status] }}<p v-if="selected.note">{{ selected.note }}</p></el-timeline-item></el-timeline>
          <p v-if="selected.kind === 'rule' && selected.status === 'approved'" class="review-path">名单及规则已发布，由工资经办人核对工资标准、绩效和扣缴资料。<el-button v-if="canEdit" link type="primary" @click="goToStandards">录入个人工资标准</el-button></p>
          <el-form v-if="mayDecide || mayWithdraw" label-position="top" class="action-panel">
            <el-form-item label="办理意见" :error="fieldError"><el-input v-model="note" type="textarea" :rows="3" maxlength="500" :disabled="busy" /></el-form-item>
            <el-alert v-if="actionError" :title="actionError" type="error" :closable="false" />
          </el-form>
        </template>
        <template #footer>
          <el-button :disabled="busy" @click="close(false)">关闭</el-button>
          <el-button v-if="mayWithdraw" :loading="busy" @click="decide('withdraw')">撤回到草稿</el-button>
          <el-button v-if="redoTarget" type="primary" :disabled="busy" @click="returnToDraft">{{ redoLabel }}</el-button>
          <el-button v-if="mayDecide" :disabled="busy" @click="decide('return')">退回修改</el-button>
          <el-button v-if="mayDecide" type="primary" :loading="busy" @click="decide('approve')">审核并发布</el-button>
        </template>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>
<style scoped>
.review-filters {display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:10px;min-width:0;}
.company-select {width:260px;max-width:100%;}
.review-filters :deep(.el-date-editor) {width:180px;max-width:100%;}
.review-filters :deep(.el-button + .el-button) {margin-left:0;}
.review-filters :deep(.el-segmented) {max-width:100%;overflow-x:auto;}
.review-caption {font-size:13px;line-height:1.6;margin:0;color:var(--el-text-color-regular);overflow-wrap:anywhere;}
@media(max-width:768px) {.company-select{width:100%;}.review-filters :deep(.el-button){min-height:40px;}}
h3 { font-size: 18px; margin: 0 0 18px; }
h4 { font-size: 15px; margin: 18px 0 10px; }
.parameter-grid { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 14px; margin: 0 0 20px; }
.parameter-grid dt { color: var(--el-text-color-secondary); font-size: 13px; }
.parameter-grid dd { margin: 5px 0 0; overflow-wrap: anywhere; font-size: 14px; }
.parameter-section { border-top: 1px solid var(--el-border-color-lighter); padding-bottom: 12px; }
.parameter-section p, .el-timeline p { font-size: 14px; overflow-wrap: anywhere; line-height: 1.7; }
.manual-amounts { margin: 0 0 14px; font-size: 14px; }
.manual-amounts > div { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.manual-amounts dt { overflow-wrap: anywhere; }
.manual-amounts dd { margin: 0; font-variant-numeric: tabular-nums; }
.action-panel { border-top: 1px solid var(--el-border-color-lighter); padding-top: 16px; }
.review-path {font-size:13px;line-height:1.7;overflow-wrap:anywhere;}
pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
@media(max-width:480px) { .parameter-grid { gap: 14px 12px; } }
</style>
