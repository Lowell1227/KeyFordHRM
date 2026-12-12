<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import { Delete, Plus, Refresh } from '@element-plus/icons-vue';
import { payrollReconciliationApi } from '@/api/payroll-reconciliation.api';
import { payrollError } from '@/api/payroll.api';
import type { PayrollNetSnapshot } from '@/types/payroll.types';
import type { ComparisonEditorState, HistoricalComparison, HistoricalComparisonDetail } from '@/types/payroll-reconciliation.types';
import { emptyHistoricalPayment, historicalDateDifference, historicalDraft, historicalErrors, historicalRows, type HistoricalDraft } from './payroll-historical-comparison-form';

const props = defineProps<{ subjectId: string; batchId?: string; frozen?: HistoricalComparison | null; snapshot?: PayrollNetSnapshot; readonly?: boolean; disabled?: boolean }>();
const emit = defineEmits<{ state: [state: ComparisonEditorState]; saved: [] }>();
const data = ref<HistoricalComparisonDetail>(), rows = ref<HistoricalDraft[]>([]), reason = ref(''), error = ref('');
const loading = ref(false), saving = ref(false), forbidden = ref(false), fields = ref<Record<string, string>>({}), baseline = ref('');
const saved = computed(() => props.readonly ? props.frozen : data.value?.comparison);
const snapshot = computed(() => props.snapshot ?? data.value?.netSnapshot);
const canEdit = computed(() => !props.readonly && !!data.value?.canEdit && !forbidden.value && !props.disabled);
const signature = () => JSON.stringify([rows.value, reason.value]);
const dirty = computed(() => !props.readonly && !!baseline.value && signature() !== baseline.value);
const summary = computed(() => data.value?.summary);
const names = { missing: '待补事实', matched: '已匹配', difference: '有差异' };
const deductions = [{ key: 'socialInsurance', label: '个人社保' }, { key: 'housingFund', label: '个人公积金' }, { key: 'incomeTax', label: '个人所得税' }] as const;
let sequence = 0, mounted = true, attempt = { signature: '', requestId: '' };
const valid = (n: number) => mounted && n === sequence;
const status = (index: number) => saved.value?.rows[index]?.status;
const person = (index: number) => snapshot.value?.rows[index];
const field = (index: number, key: string) => fields.value[`${index}.${key}`];
const amount = (value: string | null | undefined) => value ?? '待提供';
const responseStatus = (cause: unknown) => (cause as { response?: { status?: number } })?.response?.status;

watch(() => [dirty.value, loading.value, saving.value, forbidden.value, summary.value, saved.value, canEdit.value], () => {
  emit('state', { ready: !!summary.value?.ready && !dirty.value && !loading.value && !saving.value && !forbidden.value,
    revision: saved.value?.revision ?? 0, hash: saved.value?.hash ?? null, dirty: dirty.value,
    busy: loading.value || saving.value, forbidden: forbidden.value });
}, { immediate: true, deep: true });
async function load() {
  const n = ++sequence;
  data.value = undefined; rows.value = []; reason.value = ''; error.value = ''; baseline.value = ''; fields.value = {}; forbidden.value = false;
  loading.value = false; saving.value = false;
  attempt = { signature: '', requestId: '' };
  if (props.readonly) return;
  if (!props.batchId) return;
  loading.value = true;
  try {
    const result = await payrollReconciliationApi.comparison(props.batchId);
    if (!valid(n)) return;
    if (result.subjectId !== props.subjectId || result.batchId !== props.batchId) throw new Error('历史实付对账不属于当前公司或批次');
    data.value = result; rows.value = historicalDraft(result.netSnapshot, result.comparison); reason.value = result.comparison?.reason ?? '';
    baseline.value = signature();
  } catch (cause) {
    const message = await payrollError(cause); if (valid(n)) { error.value = message; forbidden.value = responseStatus(cause) === 403; }
  } finally { if (valid(n)) loading.value = false; }
}
watch(() => [props.subjectId, props.batchId, props.readonly], () => { void load(); }, { immediate: true });
onBeforeUnmount(() => { mounted = false; sequence++; });
async function reload() {
  if (dirty.value) {
    const context = sequence;
    try { await ElMessageBox.confirm('重新读取会放弃尚未保存的财务事实，继续？', '重新读取对账', { confirmButtonText: '放弃并读取', cancelButtonText: '保留输入' }); } catch { return; }
    if (!valid(context)) return;
  }
  await load();
}
async function save() {
  if (!canEdit.value || saving.value || loading.value || !data.value || !props.batchId) return;
  fields.value = historicalErrors(rows.value, reason.value); error.value = '';
  if (Object.keys(fields.value).length) return;
  const body = { expectedVersion: data.value.batchVersion, versionId: data.value.versionId,
    expectedRevision: data.value.summary.revision, reason: reason.value.trim(), rows: historicalRows(rows.value) };
  const content = JSON.stringify(body);
  if (attempt.signature !== content) attempt = { signature: content, requestId: crypto.randomUUID() };
  const n = ++sequence; saving.value = true;
  try {
    const result = await payrollReconciliationApi.save(props.batchId, { ...body, requestId: attempt.requestId });
    if (!valid(n)) return;
    if (result.subjectId !== props.subjectId || result.batchId !== props.batchId) throw new Error('保存结果不属于当前公司或批次');
    data.value = result; rows.value = historicalDraft(result.netSnapshot, result.comparison); reason.value = result.comparison?.reason ?? '';
    baseline.value = signature(); emit('saved');
  } catch (cause) {
    const message = await payrollError(cause); if (valid(n)) { error.value = message; forbidden.value = responseStatus(cause) === 403; }
  } finally { if (valid(n)) saving.value = false; }
}
</script>
<template>
  <section class="historical-comparison" v-loading="loading" aria-label="逐人历史实付对账">
    <header><h3>逐人历史实付对账</h3><el-button v-if="!readonly" :icon="Refresh" aria-label="重新读取历史对账" :disabled="saving || loading || disabled" @click="reload" /></header>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <el-alert v-if="data?.blockedReason" :title="data.blockedReason" type="warning" :closable="false" />
    <p v-if="readonly && !frozen" class="comparison-warning">此为历史签收，未记录逐人实付证据。不可据此补签，须重新核对后提交。</p>
    <p v-if="summary" class="comparison-counts" role="status">共 {{ summary.total }} 人 · 待补 {{ summary.missing }} · 已匹配 {{ summary.matched }} · 有差异 {{ summary.differences }}<span v-if="summary.unexplained"> · 缺差异依据 {{ summary.unexplained }}</span><span v-if="dirty"> · 有未保存修改</span></p>
    <p v-if="saved" class="comparison-meta">财务证据 R{{ saved.revision }} · 核算 V{{ saved.calculationVersion }} · 保存依据：{{ saved.reason }}</p>
    <template v-if="readonly && frozen">
      <details v-for="row in frozen.rows" :key="row.employeeId" class="comparison-person" :open="frozen.rows.length === 1">
        <summary><strong>{{ row.employeeName }} <small>{{ row.employeeNo }}</small></strong><span>系统实发 {{ row.calculated.net }}</span><span>财务实付 {{ amount(row.actualNet) }}</span><el-tag :type="row.status === 'matched' ? 'success' : 'warning'">{{ names[row.status] }}</el-tag></summary>
        <p>核算发放日期：{{ snapshot?.payDate ?? '待核对' }}</p>
        <p v-if="row.dateDifference || historicalDateDifference(snapshot?.payDate, row.payments)" class="comparison-warning">实际发放日期与核算发放日期不同。跨税期需财务核对扣缴依据，不自动认可税期；差异说明与凭证随本次签收交独立审批人核对。</p>
        <dl class="comparison-facts"><div><dt>实付差额（财务－系统）</dt><dd>{{ amount(row.difference.net) }}</dd></div><div v-for="item in deductions" :key="item.key"><dt>{{ item.label }} · 系统 / 实扣 / 差额</dt><dd>{{ row.calculated[item.key] }} / {{ amount(row[item.key]) }} / {{ amount(row.difference[item.key]) }}</dd></div></dl>
        <ul class="comparison-payments"><li v-for="(payment, index) in row.payments ?? []" :key="index">{{ payment.paidOn }} · {{ payment.amount }} · {{ payment.reference }}</li><li v-if="row.payments === null">实际发放事实待提供</li></ul>
        <p>扣缴凭证：{{ row.deductionReference || '待提供' }}</p><p v-if="row.differenceReason || row.differenceReference">差异说明：{{ row.differenceReason }} · 依据：{{ row.differenceReference }}</p>
      </details>
    </template>
    <template v-else-if="snapshot">
      <details v-for="(row, index) in rows" :key="row.employeeId" class="comparison-person" :open="rows.length === 1">
        <summary><strong>{{ person(index)?.employeeName }} <small>{{ person(index)?.employeeNo }}</small></strong><span>系统实发 {{ person(index)?.result.net }}</span><span>财务实付 {{ amount(saved?.rows[index]?.actualNet) }}</span><el-tag :type="status(index) === 'matched' ? 'success' : 'warning'">{{ dirty ? '修改待保存' : names[status(index) ?? 'missing'] }}</el-tag></summary>
        <div class="comparison-edit" :aria-label="`历史实付 ${person(index)?.employeeName}`">
          <p>核算发放日期：{{ snapshot.payDate }}</p>
          <p v-if="historicalDateDifference(snapshot.payDate, row.paymentsProvided ? row.payments : null)" class="comparison-warning">实际发放日期与核算发放日期不同，请填写差异说明及凭证。跨税期需财务核对扣缴依据，不自动认可税期。</p>
          <el-checkbox v-model="row.paymentsProvided" :disabled="!canEdit || saving">已有财务确认的实际发放记录</el-checkbox>
          <div v-if="row.paymentsProvided" class="comparison-payment-list">
            <div v-for="(payment, p) in row.payments" :key="p" class="comparison-payment">
              <el-form-item label="实际发放日期" :error="field(index, `payments.${p}.paidOn`)"><el-date-picker v-model="payment.paidOn" type="date" value-format="YYYY-MM-DD" :disabled="!canEdit || saving" /></el-form-item>
              <el-form-item label="实际发放金额" :error="field(index, `payments.${p}.amount`)"><el-input v-model="payment.amount" inputmode="decimal" :disabled="!canEdit || saving" /></el-form-item>
              <el-form-item label="凭证引用" :error="field(index, `payments.${p}.reference`)"><el-input v-model="payment.reference" maxlength="200" :disabled="!canEdit || saving" /></el-form-item>
              <el-button :icon="Delete" aria-label="移除此笔实付" :disabled="!canEdit || saving || row.payments.length === 1" @click="row.payments.splice(p, 1)" />
            </div>
            <el-button :icon="Plus" :disabled="!canEdit || saving || row.payments.length >= 100" @click="row.payments.push(emptyHistoricalPayment())">增加一笔实付</el-button>
          </div>
          <div class="comparison-deductions"><el-form-item v-for="item in deductions" :key="item.key" :label="`${item.label}实扣（系统 ${person(index)?.result[item.key]}）`" :error="field(index, item.key)"><el-input v-model="row[item.key]" inputmode="decimal" placeholder="待提供" :disabled="!canEdit || saving" /></el-form-item></div>
          <el-form-item label="实际扣缴凭证引用"><el-input v-model="row.deductionReference" maxlength="200" :disabled="!canEdit || saving" /></el-form-item>
          <dl v-if="saved?.rows[index]" class="comparison-facts"><div><dt>实付差额（财务－系统）</dt><dd>{{ amount(saved.rows[index]?.difference.net) }}</dd></div><div v-for="item in deductions" :key="item.key"><dt>{{ item.label }}差额</dt><dd>{{ amount(saved.rows[index]?.difference[item.key]) }}</dd></div></dl>
          <el-form-item label="金额或日期差异说明"><el-input v-model="row.differenceReason" type="textarea" :rows="2" maxlength="500" :disabled="!canEdit || saving" /></el-form-item>
          <el-form-item label="差异依据引用"><el-input v-model="row.differenceReference" maxlength="200" :disabled="!canEdit || saving" /></el-form-item>
        </div>
      </details>
      <el-form-item label="本次保存依据" :error="fields.reason"><el-input v-model="reason" type="textarea" :rows="2" maxlength="500" :disabled="!canEdit || saving" /></el-form-item>
      <el-button v-if="data?.canEdit" type="primary" :loading="saving" :disabled="!canEdit || loading" @click="save">保存历史实付对账</el-button>
      <p v-if="summary && !summary.ready" class="comparison-warning">补齐实际发放、个人扣缴及凭证；金额或日期有差异需填写说明和依据，再按已配置流程提交独立审批。</p>
    </template>
  </section>
</template>
<style scoped>
.historical-comparison {margin:20px 0;min-width:0;}
header {display:flex;align-items:center;justify-content:space-between;gap:12px;} h3 {font-size:15px;margin:0;}
.comparison-counts,.comparison-meta {font-size:13px;overflow-wrap:anywhere;line-height:1.6;}
.comparison-meta,small {color:var(--el-text-color-secondary);font-weight:400;}
.comparison-person {border-top:1px solid var(--el-border-color-lighter);margin:12px 0;padding:12px 0;}
summary {display:grid;grid-template-columns:minmax(140px,1fr) repeat(2,minmax(100px,1fr)) 100px;align-items:center;gap:10px;cursor:pointer;list-style-position:inside;}
summary strong {overflow-wrap:anywhere;} summary span {font-size:13px;} summary small {display:block;font-size:12px;}
.comparison-edit {padding-top:16px;} .comparison-payment {display:grid;grid-template-columns:minmax(140px,1fr) minmax(120px,1fr) minmax(140px,2fr) 32px;gap:10px;align-items:center;}
.comparison-payment-list {margin:12px 0 18px;} .comparison-deductions {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;}
.historical-comparison :deep(.el-form-item) {display:flex;flex-direction:column;align-items:stretch;}
.historical-comparison :deep(.el-form-item__label) {height:auto;line-height:1.5;padding:0 0 6px;text-align:left;}
.historical-comparison :deep(.el-form-item__content) {margin-left:0!important;min-width:0;} .historical-comparison :deep(.el-date-editor) {width:100%;}
.comparison-facts {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;font-size:13px;}
dt {color:var(--el-text-color-secondary);} dd {margin:4px 0;overflow-wrap:anywhere;} .comparison-payments {padding-left:18px;font-size:13px;line-height:1.8;}
.comparison-person p,.comparison-payments li {overflow-wrap:anywhere;} .comparison-warning {font-size:13px;color:var(--el-color-warning-dark-2);line-height:1.6;}
@media(max-width:768px){summary{grid-template-columns:minmax(0,1fr) 100px;}summary strong{grid-column:1;}summary .el-tag{grid-column:2;grid-row:1;}summary span{grid-column:1/-1;}.comparison-payment{grid-template-columns:minmax(0,1fr) 32px;}.comparison-payment .el-form-item{grid-column:1;}.comparison-payment .el-button{grid-column:2;grid-row:1;}.comparison-deductions,.comparison-facts{grid-template-columns:minmax(0,1fr);}}
</style>
