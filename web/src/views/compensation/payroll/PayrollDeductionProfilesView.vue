<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router';
import { useAuthStore } from '@/stores/auth.store';
import { ElMessageBox } from 'element-plus';
import { Plus, ArrowLeft, ArrowRight, DocumentCopy } from '@element-plus/icons-vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import PayrollScope from './PayrollScope.vue';
import PayrollDeductionSettingsForm from './PayrollDeductionSettingsForm.vue';
import PayrollDeductionBatchEditor from './PayrollDeductionBatchEditor.vue';
import { usePayrollScope } from './usePayrollScope';
import { emptyDeductionSettings, deductionDraftErrors, deductionErrorStep, copyDeductionForPayDate, canCarryDeductionOpening, applyApprovedDeductionRules, deductionSaveUncertain, validDeductionDate, type DeductionStep } from './payroll-deduction-form';
import { payrollApi, payrollError } from '@/api/payroll.api';
import { deductionCalculationDates, deductionContextRows } from './payroll-deduction-context';
import { monthlyRosterTarget } from './payroll-monthly-presentation';
import type { PayrollDeductionProfile, PayrollDeductionProfileInput, PayrollEmployee } from '@/types/payroll.types';

const route = useRoute(), auth = useAuthStore();
const draftLink = computed(() => typeof route.query.draftId === 'string' ? route.query.draftId : '');
const personalLink = computed(() => route.query.employeeId !== undefined || route.query.payDate !== undefined);
const linkError = computed(() => {
  if (!personalLink.value) return '';
  const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (typeof route.query.subjectId !== 'string' || !id.test(route.query.subjectId)) return '个人资料链接的公司参数无效，请返回月度工资重新选择';
  if (typeof route.query.month !== 'string' || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(route.query.month)) return '个人资料链接的月份参数无效，请返回月度工资重新选择';
  if (typeof route.query.employeeId !== 'string' || !id.test(route.query.employeeId)) return '个人资料链接的员工参数无效，请返回月度工资重新选择';
  if (typeof route.query.payDate !== 'string' || !validDeductionDate(route.query.payDate)) return '个人资料链接的发薪日期无效，请返回月度工资重新选择';
  return '';
});
const {subjects,subjectId,month,error,loading,refreshAccess} = usePayrollScope(['payroll_edit'], {
  persistQuery: true, strictRequestedSubject: () => personalLink.value || !!draftLink.value,
});
const router = useRouter(), rows = ref<PayrollDeductionProfile[]>([]), employees = ref<PayrollEmployee[]>([]);
const draftLinkError = ref('');
const personalScopeVerified = ref(false);
const loadedFor = ref(''), actualPayDate = ref(typeof route.query.payDate === 'string' ? route.query.payDate : ''), versionRange = ref<'all' | 'applicable'>('applicable');
const calculationDates = ref<string[]>([]), calculationDatesComplete = ref(false), payDateContextError = ref('');
const employeeFilter = ref(typeof route.query.employeeId === 'string' ? route.query.employeeId : '');
const contextKey = () => JSON.stringify([subjectId.value, month.value]);
const ready = computed(() => !!subjectId.value && loadedFor.value === contextKey() && !loading.value && !error.value && (!personalLink.value || personalScopeVerified.value && !linkError.value));
const visibleRows = computed(() => deductionContextRows(rows.value, versionRange.value, actualPayDate.value, employeeFilter.value));
const dateContext = computed(() => personalLink.value
  ? '已按原链接的员工和发薪日定位。此日期用于扣缴核算，不代表已经付款。'
  : payDateContextError.value || (calculationDates.value.length > 1
    ? `本月有不同发薪日（${calculationDates.value.join('、')}），请按本次发薪日核对。`
    : calculationDatesComplete.value && calculationDates.value.length === 1
      ? actualPayDate.value === calculationDates.value[0]
        ? '已按核算发薪日匹配，不代表已经付款。'
        : `核算发薪日为 ${calculationDates.value[0]}，请选择本次核对的日期。`
      : '请先核实发薪日，在工资计算记录中填写。这里选择的日期仅用于匹配资料，不会修改核算记录。'));
const emptyText = computed(() => versionRange.value === 'applicable' && !actualPayDate.value ? '请先选择本次扣缴使用的发薪日' : '暂无对应扣缴资料');
const filterEmployees = computed(() => {
  const people = new Map(employees.value.map(person => [person.id, person]));
  for(const row of rows.value)if(!people.has(row.employeeId))people.set(row.employeeId,{id:row.employeeId,name:row.employee.name,employeeNo:row.employee.employeeNo ?? ''});
  if(employeeFilter.value && !people.has(employeeFilter.value))people.set(employeeFilter.value,{id:employeeFilter.value,name:'历史人员资料待核对',employeeNo:''});
  return [...people.values()];
});
const open = ref(false), readonly = ref(false), busy = ref(false), formError = ref(''), fields = ref<Record<string,string>>({});
const bulkOpen = ref(false), bulkBusy = ref(false), unknownSave = ref(false);
const copySource = ref<PayrollDeductionProfile>(), commonSourceId = ref(''), carryReference = ref(''), copyDate = ref('');
const redoSource = ref<PayrollDeductionProfile>();
const payDateConfirmed = ref(false), step = ref<DeductionStep>('identity'), editorRoot = ref<HTMLElement>();
const viewedEmployee = ref('');
const approvedSources = computed(() => rows.value.filter(row => row.subjectId === subjectId.value && row.status === 'active'));
const mayCarry = computed(() => !!copySource.value && canCarryDeductionOpening(copySource.value, form.value.payDate));
const steps: Array<{ value: DeductionStep; label: string }> = [{ value: 'identity', label: '人员与发薪日' }, { value: 'contributions', label: '个人缴费' }, { value: 'tax', label: '个税与累计' }];
const stepOptions = computed(() => steps.map(item => { const count = Object.keys(fields.value).filter(key => deductionErrorStep(key) === item.value).length; return { value: item.value, label: count ? `${item.label} · ${count}` : item.label }; }));
const blank = (): PayrollDeductionProfileInput => ({subjectId:subjectId.value,employeeId:'',payDate:'',settings:emptyDeductionSettings()});
const form = ref(blank()), baseline = ref('');
const hasChanges = computed(() => baseline.value !== JSON.stringify(form.value) ||
  !!(commonSourceId.value || carryReference.value || payDateConfirmed.value));
let sequence = 0, personalSequence = 0, editorContext = '';
onScopeDispose(() => { ++sequence; ++personalSequence; });
const status = (value: string) => ({draft:'草稿',pending:'待主管审核',returned:'已退回',active:'已发布',disabled:'历史'}[value] ?? value);
async function load() {
  const request = ++sequence, subject = subjectId.value, period = month.value, context = contextKey();
  const current = () => request === sequence && context === contextKey();
  rows.value = []; employees.value = []; loadedFor.value = '';
  calculationDates.value = []; calculationDatesComplete.value = false; payDateContextError.value = '';
  if (personalLink.value) {
    const reason = linkError.value || (personalScopeVerified.value && (subject !== route.query.subjectId || period !== route.query.month) ? '个人资料链接的公司或月份已改变，请返回月度工资重新选择' : '');
    if (reason) { subjectId.value = ''; error.value = reason; return; }
    if (!personalScopeVerified.value || error.value) return;
  }
  if (!subject || !period) { loading.value = false; return; }
  loading.value = true; error.value = '';
  try {
    const dates = personalLink.value ? Promise.resolve(undefined) : payrollApi.batches(subject, period)
      .then(batches => ({ batches, error: '' })).catch(() => ({ batches: undefined, error: '核算发薪日读取失败。请刷新，或按已核实的日期选择；历史记录仍可查看。' }));
    const values = await Promise.all([payrollApi.deductionProfiles(subject), payrollApi.employees(subject,period), dates]);
    if (!current()) return;
    if (values[0].some(row => row.subjectId !== subject)) throw new Error('扣缴资料所属公司不一致，请刷新核对');
    [rows.value,employees.value] = values;
    if (values[2]) {
      payDateContextError.value = values[2].error;
      const known = deductionCalculationDates(values[2].batches ?? [], subject, period);
      calculationDates.value = known.dates; calculationDatesComplete.value = known.complete;
      if (!actualPayDate.value && known.complete && known.dates.length === 1) actualPayDate.value = known.dates[0]!;
    }
    loadedFor.value = context;
  } catch (cause) { const message = await payrollError(cause); if(current()) error.value = message; }
  finally {if(current()) loading.value = false;}
}
async function refresh() {
  if (!personalLink.value) { const before=subjectId.value;await refreshAccess();if(before===subjectId.value)await load();return; }
  const request = ++personalSequence;
  personalScopeVerified.value = false; sequence++; rows.value=[]; employees.value=[]; loadedFor.value='';
  open.value=false; bulkOpen.value=false; copySource.value=undefined; redoSource.value=undefined; form.value=blank(); editorContext='';actualPayDate.value='';employeeFilter.value='';
  if (linkError.value) { subjectId.value=''; error.value=linkError.value; loading.value=false; return; }
  await refreshAccess();
  if (request !== personalSequence || !personalLink.value) {
    if (personalLink.value && linkError.value) { subjectId.value=''; error.value=linkError.value; loading.value=false; }
    return;
  }
  if (error.value || !subjectId.value || subjectId.value !== route.query.subjectId) return;
  personalScopeVerified.value=true;
  actualPayDate.value=String(route.query.payDate);employeeFilter.value=String(route.query.employeeId);versionRange.value='applicable';
  await load();
}
watch([() => route.query.subjectId, () => route.query.month, () => route.query.employeeId, () => route.query.payDate], () => {
  if (personalLink.value) void refresh();
}, { flush: 'sync' });
watch([subjectId,month],()=>{
  open.value=false;bulkOpen.value=false;copySource.value=undefined;redoSource.value=undefined;form.value=blank();editorContext='';actualPayDate.value='';employeeFilter.value='';
  versionRange.value='applicable';
  void load();
},{flush:'sync'}); onMounted(refresh);
function validRow(row: PayrollDeductionProfile) {
  return ready.value && row.subjectId === subjectId.value && rows.value.some(current => current.id === row.id
    && current.subjectId === row.subjectId && current.version === row.version && current.status === row.status && current.employeeId === row.employeeId && current.payDate === row.payDate);
}
const owns = (row: unknown) => !!auth.user?.id && (row as PayrollDeductionProfile).createdById === auth.user.id;
// Summarize only the current roster at the selected date. Published rows and
// pending changes may coexist. Neither the list nor a date filter confirms a payroll run.
const work = computed(() => {
  if (!ready.value || versionRange.value === 'all' || !actualPayDate.value) return undefined;
  const people = new Set(employees.value.filter(person => !employeeFilter.value || person.id === employeeFilter.value).map(person => person.id));
  if (!people.size) return undefined;
  const profiles = visibleRows.value.filter(row => people.has(row.employeeId));
  const missing = people.size - new Set(profiles.map(row => row.employeeId)).size;
  const published = new Set(profiles.filter(row => row.status === 'active').map(row => row.employeeId)).size;
  const pending = profiles.filter(row => row.status === 'pending').length;
  const drafts = profiles.filter(row => row.status === 'draft' || row.status === 'returned');
  const mine = drafts.filter(owns).length;
  const heading = employeeFilter.value ? '所选员工' : `本月名单 ${people.size} 人`;
  const counts = [heading, `已发布 ${published} 人`, missing && `待录入 ${missing} 人`, mine && `待我送审 ${mine} 份`,
    pending && `待主管审核 ${pending} 份`, drafts.length > mine && `他人草稿 ${drafts.length - mine} 份`].filter(Boolean).join(' · ');
  const action = mine ? '核对草稿后提交主管审核。'
    : missing ? '为缺少资料的人员录入扣缴信息。'
    : pending ? '等待主管审核。'
    : drafts.length ? '等待草稿经办人送审。'
    : '点「查看」核对明细，返回月度工资查看进度。';
  return { counts, action, missing };
});
const canRedo = (row: unknown) => owns(row) && ['draft', 'returned'].includes((row as PayrollDeductionProfile).status);
function edit(value?: unknown, viewOnly=false, redo=false) {
  const row = value as PayrollDeductionProfile | undefined;
  if(busy.value || !ready.value || row && !validRow(row)){error.value='公司、月份或资料已变化，请刷新后再办理';return;}
  if (redo && (!row || !canRedo(row))) return;
  editorContext=contextKey();
  copySource.value = viewOnly || redo ? undefined : row;
  redoSource.value = redo ? row : undefined;
  viewedEmployee.value = row ? `${row.employee.name} ${row.employee.employeeNo ?? ''}` : '';
  if (row && (viewOnly || redo)) {
    form.value = { subjectId: row.subjectId, employeeId: row.employeeId, payDate: row.payDate.slice(0, 10),
      settings: JSON.parse(JSON.stringify(row.settings)) };
  } else {
    form.value = row ? copyDeductionForPayDate(row, '') : blank();
  }
  if(!row){if(employees.value.some(person=>person.id===employeeFilter.value))form.value.employeeId=employeeFilter.value;form.value.payDate=actualPayDate.value;}
  readonly.value=viewOnly;fields.value={};formError.value='';unknownSave.value=false;step.value='identity';
  commonSourceId.value='';carryReference.value='';copyDate.value='';payDateConfirmed.value=false;
  baseline.value=JSON.stringify(form.value);open.value=true;
}
watch([ready, draftLink], async ([loaded, id]) => {
  draftLinkError.value = '';
  if (!loaded || !id || open.value || personalLink.value || route.query.subjectId !== subjectId.value) return;
  const row = rows.value.find(item => item.id === id);
  if (!row || !canRedo(row)) {
    draftLinkError.value = '原草稿已变化，请在扣缴资料记录中核对';
    return;
  }
  edit(row, false, true);
  const { draftId: _, ...query } = route.query;
  await router.replace({ query });
});
async function resetFilling() {
  if (!hasChanges.value || busy.value || readonly.value || unknownSave.value) return;
  const context = editorContext;
  try {
    await ElMessageBox.confirm('恢复打开时的内容？本次未保存的填写将清除。', '撤销填写',
      { confirmButtonText: '恢复内容', cancelButtonText: '继续填写' });
  } catch { return; }
  if (!open.value || busy.value || context !== contextKey() || context !== editorContext) return;
  form.value = JSON.parse(baseline.value) as PayrollDeductionProfileInput;
  commonSourceId.value = ''; carryReference.value = ''; copyDate.value = ''; payDateConfirmed.value = false;
  fields.value = {}; formError.value = ''; step.value = 'identity';
}
async function mayClose() {
  if(busy.value)return false;
  if(!open.value)return true;
  if(unknownSave.value){try{await ElMessageBox.confirm('保存结果待核实。关闭后请先在列表核对该员工和发薪日，不要重复创建。','核对保存结果',{confirmButtonText:'返回列表核对',cancelButtonText:'留在此页'});return true;}catch{return false;}}
  if(readonly.value || !hasChanges.value)return true;
  try {await ElMessageBox.confirm('放弃尚未保存的修改？','离开编辑',{confirmButtonText:'放弃修改',cancelButtonText:'继续编辑'});return true;}catch{return false;}
}
async function close(value:boolean){if(!value&&await mayClose()){open.value=false;if(unknownSave.value)await load();}}
onBeforeRouteLeave(mayClose);
async function focusError(path?: string) {
  const key = path ?? Object.keys(fields.value)[0]; if (key) step.value = deductionErrorStep(key);
  await nextTick();
  const field = editorRoot.value?.querySelector<HTMLElement>('.el-form-item.is-error');
  field?.scrollIntoView({block:'center'}); field?.querySelector<HTMLElement>('input,textarea,button')?.focus();
}
function validate() {
  fields.value=deductionDraftErrors(form.value);
  if(copySource.value && !payDateConfirmed.value)fields.value.payDateConfirmed='请核对目标发薪日';
}
async function advance() {
  validate();
  const own = Object.keys(fields.value).find(key=>deductionErrorStep(key)===step.value);
  if(own){await focusError(own);return;}
  fields.value={};step.value=step.value==='identity'?'contributions':'tax';
}
async function targetDateChanged() {
  if(!copySource.value)return;
  const date=form.value.payDate||'';
  if(copyDate.value && date!==copyDate.value){
    try{await ElMessageBox.confirm('变更发薪日将重新准备本次扣缴资料，尚未保存的个人填写需重新核对。','变更目标发薪日',{confirmButtonText:'重新准备',cancelButtonText:'保留原日期'});}catch{form.value.payDate=copyDate.value;return;}
  }
  form.value=copyDeductionForPayDate(copySource.value,date);copyDate.value=date;payDateConfirmed.value=false;carryReference.value='';fields.value={};
}
function carryOpening() {
  if(!copySource.value || !mayCarry.value || !carryReference.value.trim()){fields.value.carryReference='请填写本次沿用的台账核对依据';return;}
  const copied=copyDeductionForPayDate(copySource.value,form.value.payDate,carryReference.value);
  form.value.settings.tax.opening=copied.settings.tax.opening;form.value.settings.ledger=copied.settings.ledger;
  delete fields.value.carryReference;
}
function applyCommonRules() {
  const source=approvedSources.value.find(row=>row.id===commonSourceId.value);if(!source)return;
  form.value.settings=applyApprovedDeductionRules(form.value.settings,source,subjectId.value);
  formError.value='';fields.value={};
}
async function save() {
  if(busy.value||readonly.value||unknownSave.value)return;
  if(!open.value || !ready.value || editorContext!==contextKey() || form.value.subjectId!==subjectId.value
    || copySource.value && !validRow(copySource.value)
    || redoSource.value && (!validRow(redoSource.value) || !canRedo(redoSource.value))){formError.value='公司、月份或来源资料已变化，请返回列表重新核对';return;}
  validate();formError.value='';
  if(!employees.value.some(person=>person.id===form.value.employeeId))fields.value.employeeId='该员工不在本月已审核发薪范围内，请核对本月发薪名单';
  if(copySource.value && form.value.employeeId!==copySource.value.employeeId){fields.value.employeeId='个人复制不能更换员工，请另建资料并套用公共规则';}
  if(Object.keys(fields.value).length){await focusError();return;}
  busy.value=true;
  try {
    const redo = redoSource.value;
    await payrollApi.createDeductionProfile(form.value, redo && { replacesDraftId: redo.id, expectedVersion: redo.version });
    open.value=false;await load();
  }
  catch(cause) {
    formError.value=await payrollError(cause);
    if(deductionSaveUncertain(cause)){unknownSave.value=true;formError.value='保存结果待核实，请先返回列表核对；本页不会重复创建。';}
    const issues=(cause as {response?:{data?:{data?:{issues?:unknown}}}})?.response?.data?.data?.issues;
    if(Array.isArray(issues))for(const issue of issues)if(typeof issue==='string'){
      const key=issue.split(':')[0]!.replace(/\[(\d+)\]/g,'.$1');
      for(const path of key.split('/').map((part,i)=>i===0?part:`${key.slice(0,key.lastIndexOf('.')+1)}${part}`)) fields.value[path]='请核对该项的值、格式或适用日期';
    }
    if(Object.keys(fields.value).length)await focusError();
  } finally {busy.value=false;}
}
async function submit(value:unknown) {
  const row=value as PayrollDeductionProfile;
  if(busy.value || !validRow(row) || !canRedo(row)){error.value='公司、月份或资料已变化，请刷新后再提交';return;}
  const subject=subjectId.value,period=month.value,context=contextKey();
  busy.value=true;error.value='';let releaseId='';
  try {releaseId=(await payrollApi.submitParameter('deduction',row.id,row.version)).id;}
  catch(cause){const message=await payrollError(cause);if(context===contextKey())error.value=message;}finally{busy.value=false;}
  if(releaseId && context===contextKey())await router.push({path:'/payroll/parameter-reviews',query:{subjectId:subject,month:period,releaseId}});
}
async function openPendingReview(value: unknown) {
  const row = value as PayrollDeductionProfile;
  if (busy.value || !owns(row) || row.status !== 'pending' || !validRow(row)) return;
  const subject = subjectId.value, period = month.value, user = auth.user?.id, context = contextKey();
  busy.value = true; draftLinkError.value = '';
  try {
    const releases = await payrollApi.parameterReleases(subject);
    if (context !== contextKey() || user !== auth.user?.id) return;
    const release = releases.find(item => item.kind === 'deduction' && item.status === 'pending'
      && item.deductionId === row.id && item.parameterVersion === row.version && item.submittedById === user);
    if (release) await router.push({ path: '/payroll/parameter-reviews', query: { subjectId: subject, month: period, releaseId: release.id } });
    else { await load(); draftLinkError.value = '该申请状态已变化，请核对最新记录'; }
  } catch (cause) {
    const message = await payrollError(cause);
    if (context === contextKey() && user === auth.user?.id) draftLinkError.value = message;
  } finally { busy.value = false; }
}
</script>
<template>
  <BusinessListPage variant="record" :loading="loading">
    <template #filters>
      <PayrollScope v-model:subject="subjectId" v-model:month="month" :subjects="subjects" :disabled="busy||open||bulkOpen" @refresh="refresh">
        <el-button :type="work?.missing ? 'primary' : 'default'" :icon="Plus" :disabled="busy||open||bulkOpen||!ready" @click="edit()">新增扣缴资料</el-button>
        <el-button :icon="DocumentCopy" :disabled="busy||open||bulkOpen||!ready||!employees.length" @click="bulkOpen=true">批量准备草稿</el-button>
      </PayrollScope>
      <div v-if="ready" class="deduction-context" data-testid="deduction-date-context">
        <strong>工资归属月：{{ month }}<span v-if="actualPayDate && versionRange === 'applicable'"> · 扣缴使用发薪日：{{ actualPayDate }}</span></strong>
        <p v-if="versionRange === 'all'">正在查看全部记录（含历史），不表示本月资料已齐。</p>
        <p v-else-if="!employees.length && !personalLink">本月暂无已审发薪人员。 <RouterLink class="el-link el-link--primary" :to="monthlyRosterTarget(subjectId, month)" target="_blank" rel="noopener noreferrer">核对发薪范围</RouterLink></p>
        <template v-else>
          <p>{{ dateContext }}</p>
          <div v-if="work" class="deduction-work" data-testid="deduction-work" aria-live="polite">
            <strong>{{ work.counts }}</strong>
            <span>{{ work.action }}</span>
          </div>
        </template>
      </div>
      <div class="deduction-filters"><el-segmented v-model="versionRange" :options="[{label:'本次适用及待办',value:'applicable'},{label:'全部记录（含历史）',value:'all'}]" /><el-date-picker v-if="versionRange==='applicable'" v-model="actualPayDate" type="date" value-format="YYYY-MM-DD" aria-label="本次扣缴使用的发薪日" placeholder="选择已核实的发薪日" clearable /><el-select v-model="employeeFilter" aria-label="扣缴资料员工" placeholder="全部员工" clearable filterable><el-option v-for="person in filterEmployees" :key="person.id" :value="person.id" :label="`${person.name} ${person.employeeNo ?? ''}`" /></el-select></div>
    </template>
    <template #feedback><el-alert v-if="error || draftLinkError" type="error" :title="error || draftLinkError" :closable="false"/></template>
    <template #desktop-list><el-table :data="visibleRows" height="100%" :empty-text="emptyText">
      <el-table-column label="员工" min-width="140"><template #default="{row}">{{row.employee.name}}</template></el-table-column>
      <el-table-column label="发薪日" width="120"><template #default="{row}">{{row.payDate.slice(0,10)}}</template></el-table-column>
      <el-table-column prop="version" label="版本" width="70"/><el-table-column label="状态" width="125"><template #default="{row}">{{status(row.status)}}</template></el-table-column>
      <el-table-column label="个税规则" min-width="150"><template #default="{row}">{{row.settings.tax.ruleVersion}}</template></el-table-column>
      <el-table-column label="操作" min-width="260" fixed="right">
        <template #default="{row}">
          <el-button link type="primary" :disabled="busy || !ready" @click="edit(row, true)">查看</el-button>
          <el-button v-if="canRedo(row)" link type="primary" :disabled="busy || !ready" @click="edit(row, false, true)">重做草稿</el-button>
          <el-button v-else link type="primary" :disabled="busy || !ready" @click="edit(row)">复制草稿</el-button>
          <el-button v-if="canRedo(row)" link type="primary" :disabled="busy || !ready" @click="submit(row)">提交主管审核</el-button>
          <el-button v-else-if="owns(row) && row.status === 'pending'" link type="primary" :disabled="busy || !ready" @click="openPendingReview(row)">查看待审申请</el-button>
        </template>
      </el-table-column>
    </el-table></template>
    <template #mobile-list>
      <MobileResultCard v-for="row in visibleRows" :key="row.id">
        <template #title>{{row.employee.name}} · V{{row.version}}</template>
        <template #status>{{status(row.status)}}</template>
        <div>发薪日：{{row.payDate.slice(0,10)}}</div>
        <div>个税规则：{{row.settings.tax.ruleVersion}}</div>
        <template #actions>
          <el-button link type="primary" :disabled="busy || !ready" @click="edit(row, true)">查看</el-button>
          <el-button v-if="canRedo(row)" link type="primary" :disabled="busy || !ready" @click="edit(row, false, true)">重做草稿</el-button>
          <el-button v-else link type="primary" :disabled="busy || !ready" @click="edit(row)">复制草稿</el-button>
          <el-button v-if="canRedo(row)" link type="primary" :disabled="busy || !ready" @click="submit(row)">提交主管审核</el-button>
          <el-button v-else-if="owns(row) && row.status === 'pending'" link type="primary" :disabled="busy || !ready" @click="openPendingReview(row)">查看待审申请</el-button>
        </template>
      </MobileResultCard>
      <el-empty v-if="!visibleRows.length" :description="emptyText"/>
    </template>
    <template #detail>
      <PayrollDeductionBatchEditor :key="contextKey()" v-model="bulkOpen" :subject-id="subjectId" :subject-name="subjects.find(subject => subject.id === subjectId)?.name" :month="month" :initial-pay-date="actualPayDate" :employees="employees" :profiles="rows" @changed="load" @busy="bulkBusy=$event" />
      <BusinessDetailDrawer :model-value="open" :title="readonly?'扣缴资料':redoSource?'重做扣缴草稿':copySource?'复制本员工扣缴草稿':'扣缴资料草稿'" variant="wide" :saving="busy" :before-close="()=>close(false)" @update:model-value="close">
        <div ref="editorRoot" class="deduction-editor">
          <el-segmented v-model="step" :options="stepOptions" :disabled="busy||unknownSave" class="deduction-steps" />
          <el-alert v-if="formError" :title="formError" type="error" :closable="false" />
          <p v-if="redoSource" class="deduction-note">新草稿保存后，原草稿转为历史记录。</p>
          <el-form v-if="step==='identity'" label-position="top" :disabled="busy||readonly||unknownSave">
            <el-form-item label="员工" :error="fields.employeeId"><span v-if="copySource||readonly" data-testid="deduction-copy-employee">{{viewedEmployee}}{{copySource?' · 仅复制本员工':''}}</span><el-select v-else v-model="form.employeeId" filterable><el-option v-for="person in employees" :key="person.id" :value="person.id" :label="`${person.name} ${person.employeeNo}`"/></el-select></el-form-item>
            <el-form-item label="目标发薪日" :error="fields.payDate"><el-date-picker v-model="form.payDate" type="date" value-format="YYYY-MM-DD" @change="targetDateChanged" /></el-form-item>
            <template v-if="copySource">
              <p class="deduction-note">复制来源：{{copySource.payDate.slice(0,10)}} · V{{copySource.version}}。本次缴费归属日、月度扣除和累计依据待核对。</p>
              <el-form-item :error="fields.payDateConfirmed"><el-checkbox v-model="payDateConfirmed">已核对本员工的目标发薪日</el-checkbox></el-form-item>
              <div v-if="mayCarry" class="carry-opening"><el-form-item label="沿用本年已审台账的核对依据" :error="fields.carryReference"><el-input v-model="carryReference" maxlength="140" placeholder="不沿用时留空，下一步重新填写期初" /></el-form-item><el-button :disabled="!carryReference.trim()" @click="carryOpening">按此依据沿用期初</el-button></div>
              <p v-else class="deduction-note">未沿用累计期初；跨年或没有已审台账依据时须重新填写，不能默认0。</p>
            </template>
            <template v-if="!readonly">
              <el-form-item label="套用已批准的公共规则"><el-select v-model="commonSourceId" clearable filterable placeholder="可选，仅套用本主体规则"><el-option v-for="source in approvedSources" :key="source.id" :value="source.id" :label="`${source.settings.tax.ruleVersion} · ${source.payDate.slice(0,10)} · V${source.version}`" /></el-select></el-form-item>
              <el-button :disabled="!commonSourceId" @click="applyCommonRules">套用税表与缴费规则</el-button>
              <p class="deduction-note">个人基数、累计、扣除和确认依据仍须核对填写。</p>
            </template>
          </el-form>
          <PayrollDeductionSettingsForm v-else v-model="form.settings" :section="step==='contributions'?'contributions':'tax'" :disabled="busy||readonly||unknownSave" :errors="fields" />
        </div>
        <template #footer><el-button :disabled="busy" @click="close(false)">{{unknownSave?'返回列表核对':'关闭'}}</el-button><el-button v-if="!readonly && hasChanges && !unknownSave" :disabled="busy" @click="resetFilling">撤销填写</el-button><el-button v-if="step!=='identity'" :icon="ArrowLeft" :disabled="busy||unknownSave" @click="step=step==='tax'?'contributions':'identity'">上一步</el-button><el-button v-if="step!=='tax'" :icon="ArrowRight" :disabled="busy||unknownSave" @click="readonly?(step=step==='identity'?'contributions':'tax'):advance()">下一步</el-button><el-button v-if="!readonly&&step==='tax'" type="primary" :loading="busy" :disabled="unknownSave" @click="save">保存草稿</el-button></template>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>
<style scoped>
.deduction-editor { display:grid;gap:16px;min-width:0; }
.deduction-context { margin-top:12px; min-width:0; font-size:13px; line-height:1.7; }
.deduction-work { display:flex; flex-wrap:wrap; align-items:center; gap:4px 16px; margin-top:8px; padding:8px 12px; background:var(--el-fill-color-light); border-radius:var(--el-border-radius-base); }
.deduction-context p { margin:4px 0 0; color:var(--el-text-color-regular); }
.deduction-context strong, .deduction-context p { overflow-wrap:anywhere; }
.deduction-filters { display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:8px; }
.deduction-filters :deep(.el-select),.deduction-filters :deep(.el-date-editor) {width:220px;max-width:100%;}
.deduction-steps { max-width:100%; }
.deduction-note { font-size:13px;color:var(--el-text-color-secondary);line-height:1.6;overflow-wrap:anywhere; }
.carry-opening { margin:16px 0; }
:deep(.el-form-item__error) { position:static;line-height:1.5;overflow-wrap:anywhere; }
.deduction-editor :deep(.el-select), .deduction-editor :deep(.el-date-editor) { width:100%; }
@media(max-width:600px){.deduction-steps :deep(.el-segmented__group){flex-wrap:wrap;}.deduction-steps :deep(.el-segmented__item-label){white-space:normal;}.deduction-steps :deep(.el-segmented__item){flex:1;}}
@media(max-width:768px){.deduction-filters :deep(.el-segmented__item),.deduction-filters :deep(.el-input__wrapper){min-height:44px;}.deduction-filters :deep(.el-input__wrapper){box-sizing:border-box;}:deep(.payroll-scope .el-button){min-height:44px;}}
</style>
