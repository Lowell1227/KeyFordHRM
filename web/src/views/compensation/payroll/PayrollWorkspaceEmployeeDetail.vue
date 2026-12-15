<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { monthlyOriginQuery } from '@/router/payroll-return-context';
import { useAuthStore } from '@/stores/auth.store';
import { payrollApi, payrollError } from '@/api/payroll.api';
import type { PayrollBatch } from '@/types/payroll.types';
import PayrollCalculationEvidence from './PayrollCalculationEvidence.vue';
import { itemLabels } from './payroll-state';
import { companySelectionAllowed, parseCompanySelection } from './payroll-company-selection';
import { monthlyCapabilities } from './payroll-monthly-presentation';
import { canReadWorkspaceResults, workspaceBatchTarget, workspaceDeductionTarget, workspaceMoney, workspaceMoneyFields, workspaceResultRows, type PayrollWorkspaceResultRow } from './payroll-workspace-results';

const emit = defineEmits<{ context: [value: { subjectId: string; month: string }] }>();
const auth = useAuthStore(), route = useRoute(), router = useRouter();
const person = ref<PayrollWorkspaceResultRow>();
const batch = ref<PayrollBatch>();
const error = ref(''), loading = ref(false);
let sequence = 0, disposed = false;
const access = computed(() => auth.user?.payrollAccess);
const subjects = computed(() => access.value?.enabled ? access.value.subjects.filter(canReadWorkspaceResults) : []);
const handlingTarget = computed(() => {
  const subject = subjects.value.find(row => row.id === batch.value?.subjectId);
  return batch.value && subject ? workspaceBatchTarget(batch.value, subject.capabilities) : null;
});
const deductionTarget = computed(() => {
  const subject = subjects.value.find(row => row.id === person.value?.subjectId);
  return !loading.value && person.value && subject ? workspaceDeductionTarget(person.value, subject) : null;
});
function clear() { sequence++; person.value = undefined; batch.value = undefined; error.value = ''; loading.value = false; }
const scope = [() => route.params.batchId, () => route.params.employeeId, () => route.query.month, () => route.query.subjectId, () => route.query.subjectIds,
  () => auth.token, () => auth.user?.id, () => auth.user?.payrollAccess, () => JSON.stringify(auth.user?.payrollAccess)] as const;
watch(scope, clear, { flush: 'sync' });
watch(() => auth.payrollAccessSequence, clear, { flush: 'sync' });
onScopeDispose(() => { disposed = true; clear(); });
async function load() {
  const request = ++sequence;
  person.value = undefined; batch.value = undefined; error.value = '';
  if (disposed) return;
  if (!auth.token || !auth.user?.id || !subjects.value.length) { error.value = '当前账号没有工资金额查看权限'; return; }
  const id = route.params.batchId, employeeId = route.params.employeeId, month = route.query.month, selection = parseCompanySelection(route.query);
  if (typeof id !== 'string' || typeof employeeId !== 'string' || !id || !employeeId) { error.value = '人员明细地址不完整，请返回工资总表'; return; }
  if (month !== undefined && (typeof month !== 'string' || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month))) { error.value = '工资月份无效，请返回工资总表'; return; }
  if (selection.kind === 'invalid' || selection.kind === 'selected' && !selection.ids.length) { error.value = '发薪公司范围无效，请返回工资总表'; return; }
  const authorizedIds = access.value?.enabled ? access.value.subjects.filter(subject => monthlyCapabilities.some(capability => subject.capabilities.includes(capability))).map(subject => subject.id) : [];
  if (!companySelectionAllowed(selection, authorizedIds) || selection.kind === 'selected' && !selection.ids.some(id => subjects.value.some(subject => subject.id === id))) { error.value = '当前账号没有所选公司工资金额查看权限'; return; }
  const current = () => !disposed && request === sequence;
  loading.value = true;
  try {
    const value = await payrollApi.batch(id);
    if (!current()) return;
    if (value.id !== id) throw new Error('返回的工资记录与明细地址不一致，请重新打开');
    const subject = subjects.value.find(row => row.id === value.subjectId);
    if (!subject) throw new Error('当前账号没有该公司工资金额查看权限');
    if (selection.kind === 'selected' && !selection.ids.includes(value.subjectId)) throw new Error('发薪公司与当前工作区不一致，请返回对应公司核对');
    if (month !== undefined && value.month !== month) throw new Error('工资月份与当前工作区不一致，请返回对应月份核对');
    const selected = workspaceResultRows(subject, [value]).find(row => row.employeeId === employeeId);
    if (!selected) throw new Error('当前可见核算版本没有该员工，请返回工资总表重新选择');
    if (month === undefined) emit('context', { subjectId: value.subjectId, month: value.month });
    if (!current()) return;
    batch.value = value; person.value = selected;
  } catch (cause) {
    const message = await payrollError(cause);
    if (current()) { person.value = undefined; batch.value = undefined; error.value = message; }
  } finally { if (current()) loading.value = false; }
}
watch(scope, () => { void load(); }, { immediate: true });
function openRecord(target: { path: string; query: Record<string, string> } | null) {
  if (!target || !person.value || loading.value) return;
  const selection = parseCompanySelection(route.query);
  const visible = access.value?.subjects.filter(subject => monthlyCapabilities.some(key => subject.capabilities.includes(key))) ?? [];
  const ids = visible.map(subject => subject.id);
  if (!companySelectionAllowed(selection, ids)) return;
  const selectedIds = selection.kind === 'selected' ? selection.ids : ids;
  if (!selectedIds.includes(person.value.subjectId)) return;
  const origin = monthlyOriginQuery(person.value.batchMonth, route.query.stage === 'check' ? 'check' : 'calculate', selectedIds);
  const href = router.resolve({ path: target.path, query: { ...target.query, ...origin } }).href;
  window.open(href, '_blank', 'noopener,noreferrer');
}
function openHandling() { openRecord(handlingTarget.value); }
function openDeductions() { openRecord(deductionTarget.value); }
</script>

<template>
  <section class="workspace-person" data-testid="workspace-employee-detail" :aria-busy="loading">
    <p v-if="loading" role="status">正在读取该员工的核算明细…</p>
    <div v-else-if="error" class="person-feedback" role="alert"><p>{{ error }}</p><el-button @click="load">重新读取明细</el-button></div>
    <template v-else-if="person">
      <header class="person-heading"><div><h2>{{ person.employeeName }}</h2><p>{{ person.employeeNo || '工号待核实' }} · {{ person.companyName }}</p></div><el-tag :type="person.hasIssues ? 'warning' : 'info'">{{ person.calculationLabel }}</el-tag></header>
      <dl class="person-context"><div><dt>工资归属月</dt><dd>{{ person.batchMonth }}</dd></div><div><dt>用途 / 核算版本</dt><dd>{{ person.purposeLabel }} · V{{ person.calculationVersion }}</dd></div><div><dt>工资审批状态</dt><dd>{{ person.batchLabel }}</dd></div><div><dt>实发登记</dt><dd>{{ person.paymentLabel }}</dd></div><div><dt>金额范围</dt><dd>{{ person.amountBasis }}<template v-if="person.correction"> · 更正 / 补差</template></dd></div><div><dt>核算发薪日</dt><dd>{{ person.payDate || '尚未核算发薪日' }}</dd></div></dl>
      <p v-if="person.purpose === 'reconciliation'" class="person-note" role="status">历史全额对账值，不是本次待付余额；不办理再次付款或正式工资条。</p>
      <p v-if="person.attributionMonths.length > 1" class="person-note">本批涉及归属月：{{ person.attributionMonths.join('、') }}。本批实发核算不能直接当作单月完整工资。</p>
      <section aria-label="该员工核算金额"><h3>本批核算金额</h3><dl class="person-amounts"><div v-for="field in workspaceMoneyFields" :key="field.key"><dt>{{ field.label }}（元）</dt><dd :data-testid="`workspace-person-${field.key}`">{{ person.amounts[field.key] ?? '待核算 / 待核对' }}</dd></div></dl></section>
      <section v-if="person.issues.length" class="person-issues" aria-label="该员工待核问题"><h3>待核问题</h3><ul><li v-for="issue in person.issues" :key="issue">{{ issue }}</li></ul><el-button v-if="deductionTarget" link type="primary" title="在新标签页打开" @click="openDeductions">补充资料</el-button></section>
      <section v-if="person.batchIssues.length" class="person-issues" aria-label="本批办理提示"><h3>本批办理提示</h3><ul><li v-for="issue in person.batchIssues" :key="issue">{{ issue }}</li></ul></section>
      <section class="person-sources" aria-label="工资项目及来源"><h3>工资项目及来源</h3><details v-for="line in person.lines" :key="line.id"><summary>{{ itemLabels[line.itemCode] || line.itemCode }} · {{ line.attributionMonth }}</summary><dl class="line-amounts"><div><dt>核定全额</dt><dd>{{ workspaceMoney(line.entitlement) ?? '待核对' }}</dd></div><div><dt>历史已确认入薪</dt><dd>{{ workspaceMoney(line.paidBefore) ?? '待核对' }}</dd></div><div><dt>{{ person.purpose === 'reconciliation' ? '历史差额（非待付）' : '本批核算差额' }}</dt><dd>{{ workspaceMoney(line.amount) ?? '待核对' }}</dd></div></dl><PayrollCalculationEvidence :evidence="line.evidence" /></details><p v-if="!person.lines.length" class="person-note">当前版本没有可展示的税前项目明细。</p></section>
      <section v-if="person.netRow" aria-label="扣缴计算依据"><h3>扣缴计算依据</h3><PayrollCalculationEvidence :evidence="person.netRow.result.evidence" /></section>
      <footer class="person-actions"><p class="person-note">{{ deductionTarget ? '补齐资料并审核通过后，返回本批重新核算。' : '在新标签页查看本批进度和可办事项。' }}</p><el-button v-if="handlingTarget" type="primary" title="在新标签页打开" @click="openHandling">打开原工资记录</el-button></footer>
    </template>
  </section>
</template>

<style scoped>
.workspace-person{display:grid;gap:20px;min-width:0;}.person-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;}h2{margin:0;font-size:18px;line-height:1.5;}h3{margin:0 0 12px;font-size:15px;line-height:1.5;}.person-heading p,.person-note{margin:6px 0 0;color:var(--el-text-color-secondary);font-size:13px;line-height:1.7;}.person-context,.person-amounts,.line-amounts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin:0;}dt{color:var(--el-text-color-secondary);font-size:12px;line-height:1.6;}dd{margin:5px 0 0;font-size:14px;line-height:1.6;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;}.person-amounts{grid-template-columns:repeat(5,minmax(0,1fr));}.person-amounts dd{font-weight:600;}.person-issues{color:var(--el-color-warning-dark-2);}.person-issues ul{margin:0;padding-left:20px;font-size:13px;line-height:1.8;}.person-sources details{border-bottom:1px solid var(--el-border-color-lighter);padding:12px 0;}.person-sources summary{cursor:pointer;line-height:1.7;font-size:14px;}.line-amounts{margin:12px 0;}.person-actions{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;border-top:1px solid var(--el-border-color-lighter);padding-top:14px;}.person-feedback p{font-size:14px;line-height:1.7;}p,li,summary{overflow-wrap:anywhere;}summary:focus-visible{outline:2px solid var(--el-color-primary);outline-offset:3px;}
@media(max-width:768px){.person-context,.person-amounts,.line-amounts{grid-template-columns:repeat(2,minmax(0,1fr));}.person-heading{flex-wrap:wrap;}.person-actions{flex-direction:column;}.person-actions :deep(.el-button){min-height:44px;}.workspace-person{gap:18px;}}
</style>
