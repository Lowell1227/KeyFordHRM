<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import { ArrowLeft, ArrowRight, Check, DocumentCopy } from '@element-plus/icons-vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import PayrollDeductionSettingsForm from './PayrollDeductionSettingsForm.vue';
import { payrollApi, payrollError } from '@/api/payroll.api';
import type { PayrollDeductionProfile, PayrollDeductionProfileInput, PayrollEmployee } from '@/types/payroll.types';
import { emptyDeductionSettings, applyApprovedDeductionRules, deductionDraftErrors, deductionErrorStep, deductionAmountColumns, deductionAmountValue, withDeductionAmount, pasteDeductionAmounts, saveDeductionDrafts, validDeductionDate, type DeductionAmountGroup, type DeductionSaveResult, type DeductionStep } from './payroll-deduction-form';

const props = defineProps<{ modelValue: boolean; subjectId: string; subjectName?: string; month: string; initialPayDate?: string; employees: PayrollEmployee[]; profiles: PayrollDeductionProfile[] }>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; changed: []; busy: [value: boolean] }>();
const phase = ref<'people' | 'entry' | 'preview' | 'result'>('people'), busy = ref(false), error = ref('');
const chosen = ref<string[]>([]), drafts = ref<PayrollDeductionProfileInput[]>([]), results = ref<DeductionSaveResult[]>([]);
const preparation = reactive({ payDate: props.initialPayDate || '', socialDate: '', housingDate: '', ledgerDate: '', sourceId: '', ruleEvidence: '' });
const preparationErrors = ref<Record<string, string>>({}), rowErrors = ref<Record<string, string>[]>([]);
const group = ref<DeductionAmountGroup>('contributions'), paste = ref(''), pasteOpen = ref(false), pasteErrors = ref<string[]>([]);
const activeIndex = ref(-1), activeDraft = ref<PayrollDeductionProfileInput>(), rowSection = ref<DeductionStep>('contributions'), rowRoot = ref<HTMLElement>();
let rowBaseline = '';
const confirmationCleared = ref(false);
const checkedProfiles = ref<PayrollDeductionProfile[]>([]);
const checkedEmployeeIds = ref<Set<string>>();
const employeesById = computed(() => new Map(props.employees.map(person => [person.id, person])));
const eligibleEmployees = computed(() => Array.from(employeesById.value.values())
  .filter(person => !checkedEmployeeIds.value || checkedEmployeeIds.value.has(person.id)));
const availablePeople = computed(() => new Set(eligibleEmployees.value.map(person => person.id)));
const allSelected = computed(() => {
  const ids = availablePeople.value;
  return ids.size > 0 && chosen.value.length === ids.size && chosen.value.every(id => ids.has(id));
});
const selectedCount = computed(() => phase.value === 'people' ? chosen.value.length : drafts.value.length);
const targetDates = computed(() => {
  const dates = phase.value === 'people' ? [preparation.payDate] : drafts.value.map((draft, index) => index === activeIndex.value && activeDraft.value ? activeDraft.value.payDate : draft.payDate);
  return [...new Set(dates.map(date => date || '待选择'))].join('、') || '待选择';
});
const issueSections: { value: DeductionStep; label: string }[] = [
  { value: 'identity', label: '人员与发薪日' }, { value: 'contributions', label: '个人缴费' }, { value: 'tax', label: '个税与累计' },
];
const sources = computed(() => props.profiles.filter(row => row.subjectId === props.subjectId && row.status === 'active'));
const columns = computed(() => deductionAmountColumns(drafts.value, group.value));
const columnHelp = computed(() => ['工号', ...columns.value.map(column => column.label)].join('\t'));
const activeErrors = computed(() => rowErrors.value[activeIndex.value] ?? {});
const rowReadonly = computed(() => phase.value === 'result');
watch(() => {
  const draft = activeDraft.value;
  if (!draft) return undefined;
  const { confirmed: _, ...opening } = draft.settings.tax.opening;
  return { draft, values: JSON.stringify({ ...draft, settings: { ...draft.settings, tax: { ...draft.settings.tax, opening } } }) };
}, (current, previous) => {
  if (!current || !previous || current.draft !== previous.draft || rowReadonly.value) {
    confirmationCleared.value = false;
    return;
  }
  if (current.values !== previous.values && current.draft.settings.tax.opening.confirmed) {
    confirmationCleared.value = true;
    current.draft.settings.tax.opening.confirmed = false;
  }
}, { flush: 'sync' });
const issueCount = computed(() => rowErrors.value.reduce((total, fields) => total + Object.keys(fields).length, 0));
const outcomeLabels = { not_sent: '未发送', saving: '正在保存', saved: '已保存草稿', failed: '保存失败', unknown: '结果待核实' };
const groupOptions = [{ value: 'contributions', label: '个人缴费基数' }, { value: 'opening', label: '累计期初' }, { value: 'ledger', label: '接管前已扣' }, { value: 'current', label: '本月扣除' }];
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const name = (id: string) => { const person = employeesById.value.get(id); return person ? `${person.name} ${person.employeeNo}` : '本月人员信息已变化'; };
const issuesBySection = computed(() => rowErrors.value.map(errors => {
  const keys = Object.keys(errors);
  return issueSections.map(section => ({ ...section, count: keys.filter(key => deductionErrorStep(key) === section.value).length }))
    .filter(section => section.count);
}));
watch(busy, value => emit('busy', value), { flush: 'sync' });
watch(() => props.modelValue, value => {
  if (!value) return;
  phase.value = 'people'; chosen.value = []; drafts.value = []; results.value = []; rowErrors.value = []; error.value = ''; paste.value = ''; pasteOpen.value = false; pasteErrors.value = []; group.value = 'contributions'; activeDraft.value = undefined; activeIndex.value = -1;
  checkedProfiles.value = []; checkedEmployeeIds.value = undefined; preparationErrors.value = {}; Object.assign(preparation, { payDate: props.initialPayDate || '', socialDate: '', housingDate: '', ledgerDate: '', sourceId: '', ruleEvidence: '' });
});
async function mayClose() {
  if (!props.modelValue) return true;
  if (busy.value) return false;
  if (phase.value === 'result') {
    if (!results.value.some(row => row.status === 'unknown')) return true;
    try { await ElMessageBox.confirm('有保存结果待核实的人员。关闭后先按员工和发薪日核对列表，不要重复创建。', '核对保存结果', { confirmButtonText: '返回列表核对', cancelButtonText: '留在此页' }); return true; } catch { return false; }
  }
  if (!drafts.value.length && !chosen.value.length && !Object.values(preparation).some(Boolean)) return true;
  try { await ElMessageBox.confirm('放弃尚未保存的扣缴草稿？', '离开批量准备', { confirmButtonText: '放弃修改', cancelButtonText: '继续填写' }); return true; } catch { return false; }
}
onBeforeRouteLeave(mayClose); onBeforeRouteUpdate(mayClose);
async function close(value: boolean) { if (!value && await mayClose()) { activeDraft.value = undefined; if (phase.value === 'result') emit('changed'); emit('update:modelValue', false); } }
function prepare() {
  preparationErrors.value = {};
  if (new Set(chosen.value).size !== chosen.value.length) preparationErrors.value.people = '人员重复，请重新选择';
  if (!chosen.value.length) preparationErrors.value.people = '请选择本主体本月已核定的人员';
  if (!validDeductionDate(preparation.payDate)) preparationErrors.value.payDate = '请选择目标发薪日';
  for (const key of ['socialDate', 'housingDate', 'ledgerDate'] as const) if (preparation[key] && !validDeductionDate(preparation[key])) preparationErrors.value[key] = '请选择有效日期';
  if (chosen.value.some(id => !availablePeople.value.has(id))) preparationErrors.value.people = '人员范围已变化，请重新选择';
  if (Object.keys(preparationErrors.value).length) return;
  const source = sources.value.find(row => row.id === preparation.sourceId);
  drafts.value = chosen.value.map(employeeId => {
    let settings = emptyDeductionSettings();
    if (source) settings = applyApprovedDeductionRules(settings, source, props.subjectId);
    settings.socialInsurance.contributionDate = preparation.socialDate;
    settings.housingFund.contributionDate = preparation.housingDate;
    settings.ledger!.startDate = preparation.ledgerDate;
    if (preparation.ruleEvidence.trim()) {
      settings.socialInsurance.evidenceRef = preparation.ruleEvidence.trim(); settings.housingFund.evidenceRef = preparation.ruleEvidence.trim(); settings.tax.evidenceRef = preparation.ruleEvidence.trim();
    }
    return { subjectId: props.subjectId, employeeId, payDate: preparation.payDate, settings };
  });
  rowErrors.value = drafts.value.map(() => ({})); phase.value = 'entry';
}
async function restartPreparation() {
  if (busy.value || !['entry', 'preview'].includes(phase.value)) return;
  try {
    await ElMessageBox.confirm('返回人员与日期，已填写的个人资料会清除。', '重做本次草稿',
      { confirmButtonText: '返回重做', cancelButtonText: '继续填写' });
  } catch { return; }
  if (!props.modelValue || busy.value || !['entry', 'preview'].includes(phase.value)) return;
  drafts.value = []; rowErrors.value = []; error.value = ''; paste.value = ''; pasteOpen.value = false; pasteErrors.value = [];
  phase.value = 'people';
}
function cell(index: number, key: string, value: string) {
  try { drafts.value[index]!.settings = withDeductionAmount(drafts.value[index]!.settings, key, value); rowErrors.value[index] = {}; }
  catch (cause) { error.value = (cause as Error).message; }
}
function applyPaste() {
  const parsed = pasteDeductionAmounts(drafts.value, props.employees, paste.value);
  pasteErrors.value = parsed.errors;
  if (!parsed.errors.length) { drafts.value = parsed.drafts; rowErrors.value = drafts.value.map(() => ({})); pasteOpen.value = false; paste.value = ''; }
}
async function editRow(index: number, section?: DeductionStep) {
  if (busy.value || activeDraft.value || !drafts.value[index]) return;
  activeIndex.value = index; activeDraft.value = clone(drafts.value[index]!); rowBaseline = JSON.stringify(activeDraft.value);
  const first = Object.keys(rowErrors.value[index] ?? {})[0];
  rowSection.value = section ?? (first ? deductionErrorStep(first) : 'contributions');
  await focusRowError();
}
async function focusRowError() {
  await nextTick(); await nextTick();
  const field = rowRoot.value?.querySelector<HTMLElement>('.el-form-item.is-error');
  field?.scrollIntoView({ block: 'center' });
  field?.querySelector<HTMLElement>('input,textarea,button')?.focus();
}
watch(rowSection, focusRowError);
async function closeRow(value: boolean) {
  if (value) return;
  if (!rowReadonly.value && activeDraft.value && JSON.stringify(activeDraft.value) !== rowBaseline) {
    try { await ElMessageBox.confirm('放弃该员工尚未应用的填写？', '离开员工资料', { confirmButtonText: '放弃修改', cancelButtonText: '继续填写' }); } catch { return; }
  }
  activeDraft.value = undefined; activeIndex.value = -1;
}
function keepRow() {
  if (!activeDraft.value || rowReadonly.value) return;
  drafts.value[activeIndex.value] = clone(activeDraft.value);
  if (phase.value === 'preview') validate();
  else rowErrors.value[activeIndex.value] = deductionDraftErrors(activeDraft.value);
  activeDraft.value = undefined; activeIndex.value = -1;
}
const rowChanged = computed(() => !!activeDraft.value && JSON.stringify(activeDraft.value) !== rowBaseline);
function resetRow() {
  if (rowReadonly.value || !rowChanged.value) return;
  activeDraft.value = JSON.parse(rowBaseline) as PayrollDeductionProfileInput;
}
function unavailable(input: PayrollDeductionProfileInput) {
  return input.subjectId !== props.subjectId || !availablePeople.value.has(input.employeeId);
}
async function removeUnavailable(index: number) {
  const draft = drafts.value[index];
  if (!draft || busy.value || phase.value !== 'preview' || activeDraft.value || !unavailable(draft)) return;
  try {
    await ElMessageBox.confirm(`移除${name(draft.employeeId)}的本次未保存草稿？其他人员的填写和员工档案不受影响。`, '移除本批草稿',
      { confirmButtonText: '从本批移除', cancelButtonText: '继续核对' });
  } catch { return; }
  if (busy.value || phase.value !== 'preview' || drafts.value[index] !== draft || !unavailable(draft)) return;
  drafts.value.splice(index, 1);
  chosen.value = chosen.value.filter(id => id !== draft.employeeId);
  validate();
  if (!drafts.value.length) {
    phase.value = 'people';
    preparationErrors.value = { people: '本批已无人员，请重新选择仍在发薪范围的人员，或关闭后刷新名单' };
  }
}
function validate(existing = [...props.profiles, ...checkedProfiles.value]) {
  const existingDates = new Set(existing.filter(row => row.subjectId === props.subjectId)
    .map(row => row.employeeId + ':' + row.payDate.slice(0, 10)));
  const seen = new Set<string>(), duplicateIds = new Set<string>();
  for (const { employeeId } of drafts.value) {
    if (seen.has(employeeId)) duplicateIds.add(employeeId);
    seen.add(employeeId);
  }
  rowErrors.value = drafts.value.map(input => {
    const errors = deductionDraftErrors(input);
    if (unavailable(input)) errors.employeeId = '本月人员范围已变化，请重新核对';
    if (duplicateIds.has(input.employeeId)) errors.employeeId = '本次存在重复员工，请重新选择人员';
    if (existingDates.has(input.employeeId + ':' + input.payDate)) errors.payDate = '该员工在此发薪日已有资料，请回列表核对原版本';
    return errors;
  });
}
function preview() { validate(); phase.value = 'preview'; error.value = ''; }
async function saveAll() {
  if (busy.value || activeDraft.value || phase.value !== 'preview' || !drafts.value.length) return;
  busy.value = true; error.value = '';
  try {
    const [latest, latestPeople] = await Promise.all([
      payrollApi.deductionProfiles(props.subjectId), payrollApi.employees(props.subjectId, props.month),
    ]);
    checkedProfiles.value = latest;
    checkedEmployeeIds.value = new Set(latestPeople.map(person => person.id));
    validate(latest); if (issueCount.value) return;
    phase.value = 'result';
    results.value = await saveDeductionDrafts(clone(drafts.value), input => payrollApi.createDeductionProfile(input), rows => { results.value = rows; });
    emit('changed');
  } catch (cause) { error.value = await payrollError(cause); }
  finally { busy.value = false; }
}
</script>
<template>
  <BusinessDetailDrawer :model-value="modelValue" title="批量准备扣缴草稿" variant="wide" :saving="busy" :before-close="() => close(false)" @update:model-value="close">
    <div class="batch-editor">
      <h3>{{ { people: '准备人员与日期', entry: '填写个人金额', preview: '保存前核对', result: '保存结果' }[phase] }}</h3>
      <div class="batch-context" data-testid="deduction-batch-context">
        <span>发薪公司 <strong>{{ subjectName || '公司待核对' }}</strong></span>
        <span>工资归属月 <strong>{{ month }}</strong></span>
        <span>本次人数 <strong>{{ selectedCount }} 人</strong></span>
        <span>目标发薪日 <strong>{{ targetDates }}</strong></span>
      </div>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <template v-if="activeDraft">
        <section ref="rowRoot" class="row-editor" data-testid="deduction-batch-person">
          <h4 class="row-context">
            {{ name(activeDraft.employeeId) }}
            <span>发薪日 {{ activeDraft.payDate || '待选择' }}</span>
          </h4>
          <el-alert v-if="confirmationCleared && !activeDraft.settings.tax.opening.confirmed" title="本员工的日期、金额或资料依据已变更，请在个税与累计重新核对累计期初及其依据。" type="warning" :closable="false" />
          <el-segmented v-model="rowSection" :options="issueSections" />
          <el-form v-if="rowSection === 'identity'" label-position="top" :disabled="rowReadonly">
            <el-form-item label="员工" :error="activeErrors.employeeId"><span>{{ name(activeDraft.employeeId) }}</span></el-form-item>
            <el-form-item label="目标发薪日" :error="activeErrors.payDate"><el-date-picker v-model="activeDraft.payDate" type="date" value-format="YYYY-MM-DD" /></el-form-item>
          </el-form>
          <PayrollDeductionSettingsForm v-else v-model="activeDraft.settings" :section="rowSection" :disabled="rowReadonly" :errors="activeErrors" />
        </section>
      </template>
      <el-form v-else-if="phase === 'people'" label-position="top">
        <el-form-item label="目标发薪日" :error="preparationErrors.payDate"><el-date-picker v-model="preparation.payDate" type="date" value-format="YYYY-MM-DD" /></el-form-item>
        <el-form-item label="本月发薪人员" :error="preparationErrors.people"><el-select v-model="chosen" multiple filterable fit-input-width><el-option v-for="person in eligibleEmployees" :key="person.id" :value="person.id" :label="`${person.name} ${person.employeeNo}`" /></el-select></el-form-item>
        <el-form-item><el-checkbox :model-value="allSelected" :indeterminate="chosen.length > 0 && !allSelected" @update:model-value="chosen = $event ? Array.from(availablePeople) : []">选择本公司本归属月全部已核定人员（{{ availablePeople.size }} 人）</el-checkbox></el-form-item>
        <el-form-item label="已批准公共规则（可选）"><el-select v-model="preparation.sourceId" filterable clearable><el-option v-for="source in sources" :key="source.id" :value="source.id" :label="`${source.settings.tax.ruleVersion} · ${source.payDate.slice(0, 10)} · V${source.version}`" /></el-select></el-form-item>
        <el-form-item label="本次规则确认依据（可选，同一依据适用于所选人员）"><el-input v-model="preparation.ruleEvidence" maxlength="200" /></el-form-item>
        <div class="date-grid"><el-form-item label="社保缴费归属日（可选）" :error="preparationErrors.socialDate"><el-date-picker v-model="preparation.socialDate" type="date" value-format="YYYY-MM-DD" /></el-form-item><el-form-item label="公积金缴费归属日（可选）" :error="preparationErrors.housingDate"><el-date-picker v-model="preparation.housingDate" type="date" value-format="YYYY-MM-DD" /></el-form-item><el-form-item label="台账基准日（可选，须逐人核对）" :error="preparationErrors.ledgerDate"><el-date-picker v-model="preparation.ledgerDate" type="date" value-format="YYYY-MM-DD" /></el-form-item></div>
      </el-form>
      <template v-else-if="phase === 'entry'">
        <div class="entry-toolbar"><el-select v-model="group" aria-label="金额分组"><el-option v-for="item in groupOptions" :key="item.value" :value="item.value" :label="item.label" /></el-select><el-button :icon="DocumentCopy" @click="pasteOpen = !pasteOpen">从表格粘贴金额</el-button></div>
        <section v-if="pasteOpen" class="paste-panel"><label for="deduction-paste">工号及金额</label><pre>{{ columnHelp }}</pre><el-input id="deduction-paste" v-model="paste" type="textarea" :rows="5" /><ul v-if="pasteErrors.length" role="alert"><li v-for="message in pasteErrors" :key="message">{{ message }}</li></ul><el-button @click="applyPaste">校验并填入</el-button></section>
        <div class="batch-desktop"><el-table :data="drafts" row-key="employeeId" max-height="480"><el-table-column label="员工" width="180" fixed><template #default="{ row }">{{ name(row.employeeId) }}</template></el-table-column><el-table-column v-for="column in columns" :key="column.key" :label="column.label" min-width="160"><template #default="{ row, $index }"><el-input :model-value="deductionAmountValue(row.settings, column.key)" inputmode="decimal" :aria-label="`${name(row.employeeId)} ${column.label}`" placeholder="待核对" @update:model-value="cell($index, column.key, $event)" /></template></el-table-column><el-table-column label="其他资料" width="130" fixed="right"><template #default="{ $index }"><el-button link type="primary" @click="editRow($index)">逐人补齐资料</el-button></template></el-table-column></el-table></div>
        <div class="batch-mobile"><MobileResultCard v-for="(draft, index) in drafts" :key="draft.employeeId"><template #title>{{ name(draft.employeeId) }}</template><div>发薪日：{{ draft.payDate }}</div><div>累计期初：{{ draft.settings.tax.opening.confirmed ? '已核对' : '待逐人核对' }}</div><template #actions><el-button link type="primary" @click="editRow(index)">填写个人资料</el-button></template></MobileResultCard></div>
        <p class="batch-note">{{ drafts.length }}人 · 金额留空为待核对。个人适用性、期初依据和确认须逐人补齐。</p>
      </template>
      <template v-else>
        <el-alert v-if="phase === 'preview'" :type="issueCount ? 'warning' : 'info'" :title="issueCount ? `仍有${issueCount}项待核对，尚未保存` : `${drafts.length}人资料校验通过，保存后仍须提交主管审核`" :closable="false" />
        <el-alert v-if="phase === 'result' && results.some(row => row.status === 'unknown')" title="部分保存结果待核实；后续人员未再发送，请先回列表核对。" type="warning" :closable="false" />
        <div class="preview-rows">
          <section v-for="(draft, index) in drafts" :key="draft.employeeId" class="preview-row">
            <strong>{{ name(draft.employeeId) }}</strong>
            <span>发薪日：{{ draft.payDate || '待选择' }}</span>
            <span>个税规则：{{ draft.settings.tax.ruleVersion || '待配置' }}</span>
            <span>累计收入：{{ draft.settings.tax.opening.income || '待核对' }} · 已扣个税：{{ draft.settings.tax.opening.taxPaid || '待核对' }}</span>
            <template v-if="phase === 'result'">
              <strong>{{ outcomeLabels[results[index]?.status ?? 'not_sent'] }}</strong>
              <span>{{ results[index]?.message ?? '尚未发送' }}</span>
            </template>
            <template v-else>
              <div v-if="issuesBySection[index]?.length" class="row-issues">
                <el-button v-for="section in issuesBySection[index]" :key="section.value" link type="danger"
                  :disabled="busy" @click="editRow(index, section.value)">修正{{ section.label }}（{{ section.count }}项）</el-button>
              </div>
              <span v-else>资料已校验</span>
              <el-button v-if="unavailable(draft)" link type="danger" :disabled="busy" @click="removeUnavailable(index)">从本批移除</el-button>
            </template>
            <el-button link type="primary" :disabled="busy" @click="editRow(index)">{{ phase === 'result' ? '查看本次资料' : '编辑本次资料' }}</el-button>
          </section>
        </div>
      </template>
    </div>
    <template #footer>
      <template v-if="activeDraft">
        <el-button @click="closeRow(false)">{{ phase === 'preview' ? '返回预览' : phase === 'result' ? '返回结果' : '返回批量填写' }}</el-button>
        <el-button v-if="!rowReadonly && rowChanged" @click="resetRow">撤销填写</el-button>
        <el-button v-if="!rowReadonly" type="primary" @click="keepRow">{{ phase === 'preview' ? '应用修改并重新校验' : '应用到本次草稿' }}</el-button>
      </template>
      <template v-else><el-button :disabled="busy" @click="close(false)">{{ phase === 'result' ? '返回列表核对' : '关闭' }}</el-button><el-button v-if="phase === 'entry' || phase === 'preview'" :disabled="busy" @click="restartPreparation">重做本次草稿</el-button><el-button v-if="phase === 'preview'" :icon="ArrowLeft" :disabled="busy" @click="phase = 'entry'">返回批量填写</el-button><el-button v-if="phase === 'people'" type="primary" :icon="ArrowRight" @click="prepare">准备个人草稿</el-button><el-button v-if="phase === 'entry'" type="primary" :icon="Check" @click="preview">校验并预览</el-button><el-button v-if="phase === 'preview'" type="primary" :disabled="!!issueCount || !drafts.length" :loading="busy" @click="saveAll">逐条保存草稿</el-button></template>
    </template>
  </BusinessDetailDrawer>
</template>
<style scoped>
.batch-editor, .row-editor { display:grid;gap:14px;min-width:0; }
h3, h4 { font-size:16px;margin:0; }
.row-context {
  position: sticky; top: 0; z-index: 3;
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 16px;
  padding: 10px 0; border-bottom: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color); font-size: 14px; overflow-wrap: anywhere;
}
.row-context span { color: var(--el-text-color-regular); font-size: 13px; font-weight: normal; }
.row-editor :deep(.el-form-item) { scroll-margin-top: 64px; }
.batch-context { display:flex;flex-wrap:wrap;gap:8px 20px;padding:12px;background:var(--el-fill-color-light);border-radius:var(--el-border-radius-base);font-size:13px;overflow-wrap:anywhere; }
.batch-context span { min-width:0; }
.row-issues { display:flex;flex-wrap:wrap;gap:8px; }
.row-issues :deep(.el-button+.el-button) { margin-left:0; }
@media(max-width:768px){.batch-context {display:grid;grid-template-columns:minmax(0,1fr);gap:6px;}.row-issues :deep(.el-button){min-height:44px;}}
.date-grid { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 16px; }
.entry-toolbar { display:flex;gap:10px;flex-wrap:wrap; }.entry-toolbar :deep(.el-select) { width:200px; }
.batch-editor :deep(.el-date-editor), .batch-editor :deep(.el-select), .row-editor :deep(.el-date-editor) { max-width:100%; }
.date-grid :deep(.el-date-editor), .batch-editor > .el-form :deep(.el-select) { width:100%; }
.batch-mobile { display:none; }.batch-note { font-size:13px;line-height:1.6;color:var(--el-text-color-secondary); }
.paste-panel { display:grid;gap:10px;min-width:0; }.paste-panel pre { white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;margin:0; }
.paste-panel ul { color:var(--el-color-danger); }
.preview-rows { display:grid;gap:0; }.preview-row { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:16px 0;border-bottom:1px solid var(--el-border-color-light);font-size:14px;overflow-wrap:anywhere; }
.preview-row ul { grid-column:1/-1;margin:0;font-size:13px;color:var(--el-color-danger); }.preview-row .el-button { justify-self:start; }
:deep(.el-form-item__error) { position:static;line-height:1.5;overflow-wrap:anywhere; }
@media(max-width:768px){.batch-desktop{display:none;}.batch-mobile{display:grid;gap:10px;}.date-grid,.preview-row{grid-template-columns:minmax(0,1fr);}}
</style>
