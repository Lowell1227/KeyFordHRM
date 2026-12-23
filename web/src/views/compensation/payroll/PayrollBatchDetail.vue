<script setup lang="ts">
import ConfigurationLink from '@/components/common/ConfigurationLink.vue';
import { configurationTargets, type ConfigurationTarget } from '@/router/configuration-targets';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import { isAxiosError } from 'axios';
import { Refresh, Download } from '@element-plus/icons-vue';
import { useAuthStore } from '@/stores/auth.store';
import { payrollApi, payrollConflictBatchId, payrollError } from '@/api/payroll.api';
import type { PayrollAccess, PayrollBatch, PayrollEmployee, PayrollNetPaymentInput, PayrollOperator } from '@/types/payroll.types';
import type { PayslipPublication } from '@/types/payslip.types';
import { batchActions, currentVersion, subjectCapabilities, statusLabels, purposeLabels, batchStatus, needsUpdate, itemLabels, isDecimal, payrollPayDateError, payrollDownloadName, cancelledNetEmployeeIds, isDirectPayrollApproval, type BatchAction } from './payroll-state';
import PayrollDeductionsPreview from './PayrollDeductionsPreview.vue';
import PayrollNetResults from './PayrollNetResults.vue';
import PayrollCalculationEvidence from './PayrollCalculationEvidence.vue';
import PayrollBusinessRecords from './PayrollBusinessRecords.vue';
import { payrollTime, payrollTracePerson } from './payroll-workflow-presentation';

const props = defineProps<{ access?: PayrollAccess; allowExport?: boolean }>();
const emit = defineEmits<{ changed: []; busy: [boolean]; correct: [batch: PayrollBatch] }>();
const auth = useAuthStore(), route = useRoute(), router = useRouter();
const batch = ref<PayrollBatch>();
const employees = ref<PayrollEmployee[]>([]), operators = ref<PayrollOperator[]>([]);
const error = ref(''), success = ref(''), loading = ref(false), actionBusy = ref(false), deductionsBusy = ref(false);
const publicationBusy = ref(false);
const busy = computed(() => actionBusy.value || deductionsBusy.value || publicationBusy.value);
const selectedVersion = ref<number>();
const action = ref<BatchAction>();
const note = ref(''), filePassword = ref(''), confirmedUnpaid = ref(false);
const lineId = ref(''), amount = ref(''), reference = ref('');
const calculationMode = ref<'gross' | 'net'>('net'), payDate = ref(''), employeeId = ref('');
const fields = ref<Record<string, string>>({});
const conflictingBatchId = ref('');
const settlementAttempt = ref<{ batchId: string; expectedVersion: number; lineId: string; amount: string; reference: string; requestId: string }>();
const netPaymentAttempt = ref<{batchId: string; body: PayrollNetPaymentInput}>();
const paymentPending = computed(() => !!settlementAttempt.value || !!netPaymentAttempt.value);
let sequence = 0, publicationSequence = 0;
onBeforeUnmount(() => { sequence++; publicationSequence++; });
const capabilities = computed(() => subjectCapabilities(props.access, batch.value?.subjectId ?? ''));
const readable = computed(() => capabilities.value.some(cap => ['payroll_edit', 'payroll_view', 'payroll_review', 'payroll_approve', 'payroll_export', 'payroll_settle'].includes(cap)));
const version = computed(() => batch.value?.versions.find(value => value.version === selectedVersion.value));
type PayrollSourceSetting = Extract<ConfigurationTarget, 'payroll-attendance-close' | 'payroll-rules' | 'payroll-standards'>;
const sourceSettings = new Map<string, PayrollSourceSetting>([
  ['考勤尚未完成核对封账', 'payroll-attendance-close'],
  ['正式发薪人员范围待配置或当月没有已审有效任职人员', 'payroll-rules'],
  ['复核与审批路径未配置或存在冲突', 'payroll-rules'],
  ['工资审批路径未配置或存在冲突', 'payroll-rules'],
  ['必须明确配置独立工资审批路径，不得重复或自行审批', 'payroll-rules'],
  ['复核与审批身份存在重复，需核对回避规则', 'payroll-rules'],
  ['工资标准或规则缺失/生效区间冲突', 'payroll-standards'],
  ['固定工资须配置已确认的工作日折算依据', 'payroll-rules'],
  ['完整月工作日日历、来源版本或确认依据待配置', 'payroll-rules'],
  ['当月计薪单位、启用切点或舍入规则待配置', 'payroll-rules'],
  ['统一绩效系数表版本与确认依据待配置', 'payroll-rules'],
  ['个人绩效计薪周期未登记或存在多个来源', 'payroll-rules'],
  ['个人绩效来源待核对：考核期间与工资归属月不一致', 'payroll-rules'],
  ['个人绩效来源待核对：须使用正式月度考核结果，不能使用季度过程评分', 'payroll-rules'],
  ['薪酬侧等级系数待配置', 'payroll-rules'],
  ['工资结构待配置', 'payroll-standards'],
  ['假勤待遇或正常计薪单位价待配置', 'payroll-rules'],
  ['加班性质、应付小时基数或倍率待配置', 'payroll-rules'],
]);
const sourceIssues = computed(() => (version.value?.issues ?? []).map(message => {
  const employeeId = message.match(/^([\w-]+)：/)?.[1];
  const parts = message.replace(/^[\w-]+：/, '').split('；');
  const settings = parts.flatMap(part => {
    const setting = sourceSettings.get(part);
    return setting ? [setting] : [];
  });
  return { message: employeeId ? `${employeeName(employeeId)}：${parts.join('；')}` : message, employeeId, settings: [...new Set(settings)] };
}));
const exportRecords = computed(() => (version.value?.exports ?? []).map(record => ({ ...record as object, action: 'exported' })));
const reconciliation = computed(() => batch.value?.purpose === 'reconciliation');
const scopeQuery = computed(() => ({ subjectId: batch.value?.subjectId, month: batch.value?.month }));
function sourceEntry(setting: PayrollSourceSetting, employeeId?: string) {
  const target = configurationTargets[setting];
  return {path:target.path,query:{...scopeQuery.value,...('query' in target ? target.query : {}),...(employeeId ? {employeeId} : {})}};
}
const isCurrent = computed(() => selectedVersion.value === (batch.value ? currentVersion(batch.value)?.version : undefined));
const publication = ref<PayslipPublication>();
const publicationLoading = ref(false), publicationError = ref('');
const showPayslips = computed(() => Boolean(batch.value && version.value?.netSnapshot
  && (batch.value.purpose === 'formal' || batch.value.purpose === 'validation')
  && ['approved', 'closed', 'voided'].includes(version.value.status)
  && capabilities.value.some(cap => cap === 'payroll_edit' || cap === 'payroll_view')));
const selectedPublication = computed(() => publication.value?.versionId === version.value?.id ? publication.value : undefined);
const payslipReceipts = computed(() => {
  const state = selectedPublication.value;
  if (!state?.publishedAt) return undefined;
  return new Map(state.receipts.map(receipt => [receipt.employeeId, receipt.viewedAt]));
});
const publicationNeedsUpdate = computed(() => Boolean(batch.value && isCurrent.value && needsUpdate(batch.value)));
const canPublish = computed(() => showPayslips.value && isCurrent.value && !publicationNeedsUpdate.value
  && selectedPublication.value?.canPublish === true && capabilities.value.includes('payroll_edit'));
const showDeductionsPreview = computed(() => import.meta.env.VITE_PREVIEW_MODE === 'true' && capabilities.value.includes('payroll_edit')
  && batch.value && batch.value.purpose !== 'formal' && isCurrent.value && ['calculated', 'pending', 'approved'].includes(batch.value.status)
  && !needsUpdate(batch.value) && version.value && version.value.gross !== null && !version.value.issues.length
  && !version.value.netSnapshot
  && version.value.lines.length > 0 && version.value.lines.every(line => ['ready', 'not_applicable'].includes(line.status) && (line.status === 'not_applicable' || line.amount !== null)));
const formalSession = computed(() => auth.user?.loginMode === 'formal');
const actions = computed(() => batch.value && isCurrent.value && readable.value
  ? batchActions(batch.value, capabilities.value, auth.user?.id ?? '').filter(value => value !== 'export' || formalSession.value) : []);
const showReleaseOverview = computed(() => props.allowExport && batch.value && version.value
  && ['formal', 'validation'].includes(batch.value.purpose)
  && ['approved', 'closed', 'voided'].includes(version.value.status));
const handoffActions: BatchAction[] = ['export', 'net-payment', 'settle'];
const otherActions = computed(() => actions.value.filter(value => (!showReleaseOverview.value || !handoffActions.includes(value))
  && (value !== 'export' || props.allowExport)));
const actionPanel = ref<HTMLElement>();
const exportStatus = computed(() => {
  if (version.value?.status === 'voided') return '已作废';
  if (!isCurrent.value) return '历史版本';
  if (batch.value && (needsUpdate(batch.value) || cancelledNetIds.value.length)) return '下载暂停';
  if (version.value?.exports?.length) return '有下载记录';
  return '已批准';
});
watch(formalSession, formal => { if (!formal && action.value === 'export') clearAction(); }, { flush: 'sync' });
const currentActor = computed(() => version.value?.approvalPath[version.value.approvalStep]);
const candidates = computed(() => (version.value?.lines ?? []).filter(line => line.status === 'ready' && line.amount !== null && line.reservation !== null));
const cancelledNetIds = computed(() => batch.value ? cancelledNetEmployeeIds(batch.value, version.value) : []);
const unpaidNetRows = computed(() => (version.value?.netSnapshot?.rows ?? []).filter(row => !cancelledNetIds.value.includes(row.employeeId)
  && !version.value?.netPayments?.some(payment => payment.employeeId === row.employeeId)));
const netCandidates = computed(() => unpaidNetRows.value.filter(row => row.result.status === 'ready'));
const paymentStatus = computed(() => {
  if (version.value?.status === 'voided') return '已作废';
  if (!version.value?.netSnapshot) return batch.value?.status === 'closed' ? '已结清' : '查看入薪记录';
  const registered = new Set((version.value.netPayments ?? []).map(row => row.employeeId)).size;
  if (netCandidates.value.length) return registered ? `已登记 ${registered} 人，待登记 ${netCandidates.value.length} 人` : `待登记 ${netCandidates.value.length} 人`;
  if (registered && cancelledNetIds.value.length) return `已登记 ${registered} 人，撤销 ${cancelledNetIds.value.length} 人`;
  if (registered) return `已登记 ${registered} 人`;
  return cancelledNetIds.value.length ? '未付安排已撤销' : '查看办理记录';
});
const selectedNetRow = computed(() => version.value?.netSnapshot?.rows.find(row => row.employeeId === employeeId.value));
const employeeName = (id: string) => {
  const evidence = version.value?.lines.find(line => line.employeeId === id)?.evidence as { employeeName?: string; employeeNo?: string } | undefined;
  const net = version.value?.netSnapshot?.rows.find(row => row.employeeId === id), person = employees.value.find(person => person.id === id);
  const name = net?.employeeName ?? evidence?.employeeName ?? person?.name, no = net?.employeeNo ?? evidence?.employeeNo ?? person?.employeeNo;
  return name && name !== id ? `${name}${no ? ` · ${no}` : ''}` : '历史人员资料待核对';
};
const operatorName = (id: string) => batch.value?.actors?.find(person => person.id === id)?.name ?? operators.value.find(person => person.id === id)?.name ?? (id === auth.user?.id ? auth.user.name : payrollTracePerson(id));
const lineStatus = (status: string) => (({ not_applicable: '不适用', ready: '已核算', needs_configuration: '待配置', needs_review: '待核对', blocked_batch: '本批待核对' } as Record<string, string>)[status] ?? status);
function amountText(value: unknown) { const line = value as { status: string; amount: string | null }; return line.status === 'not_applicable' ? '不适用' : line.amount ?? '待核对 / 待配置'; }
const approvalDetail = computed(() => route.name === 'PayrollApprovalDetail');
const actionLabels = computed<Record<BatchAction, string>>(() => ({ calculate: calculationMode.value === 'net' ? '核算' : '自动核算', submit: isDirectPayrollApproval(version.value) ? '提交审批' : '提交复核', approve: (version.value?.approvalStep ?? 0) < (version.value?.reviewerCount ?? 0) ? '复核通过' : '审批通过', return: '退回经办', withdraw: '撤回重算', export: '下载加密工资表', settle: '确认入薪', 'net-payment': '确认实发与扣缴', 'cancel-net-remainder': '撤销未付安排', 'cancel-remainder': '取消剩余支付安排', void: '作废未付款版本', correct: approvalDetail.value ? '前往计算记录更正' : '发起更正 / 补差' }));

async function loadPublication() {
  const request = ++publicationSequence;
  publication.value = undefined;
  publicationError.value = '';
  publicationLoading.value = false;
  const id = batch.value?.id;
  const selected = version.value?.id;
  const token = auth.token;
  const actor = auth.user?.id;
  if (!id || !selected || route.params.id !== id || !showPayslips.value || !token || !actor) return;

  publicationLoading.value = true;
  const isCurrentRequest = () => request === publicationSequence
    && route.params.id === id && version.value?.id === selected && auth.token === token && auth.user?.id === actor;
  try {
    const result = await payrollApi.payslipPublication(id, selected);
    if (isCurrentRequest()) publication.value = result;
  } catch {
    if (isCurrentRequest()) publicationError.value = '暂时无法读取工资条发布与回执，请重试。';
  } finally {
    if (isCurrentRequest()) publicationLoading.value = false;
  }
}

watch([() => route.params.id, () => batch.value?.id, () => batch.value?.version, () => version.value?.id,
  showPayslips, () => auth.token, () => auth.user?.id], () => { void loadPublication(); });

async function publishPayslips() {
  const target = batch.value;
  const selected = version.value;
  const token = auth.token;
  const actor = auth.user?.id;
  if (!target || !selected || !token || !actor || !canPublish.value || busy.value
    || loading.value || publicationLoading.value || action.value || paymentPending.value) return;

  const request = publicationSequence;
  const isCurrentRequest = () => request === publicationSequence && route.params.id === target.id
    && auth.token === token && auth.user?.id === actor && version.value?.id === selected.id;
  publicationBusy.value = true;
  try {
    try {
      await ElMessageBox.confirm(`发布 ${target.month} 第 ${selected.version} 版工资条后，本批员工可查看本人的工资明细。实际付款与财务登记按原流程办理。`, '发布工资条', {
        confirmButtonText: '发布给员工',
        cancelButtonText: '暂不发布',
        type: 'warning',
      });
    } catch { return; }
    if (!isCurrentRequest() || !canPublish.value) return;
    publicationError.value = '';
    try {
      const result = await payrollApi.publishPayslips(target.id, selected.id);
      if (isCurrentRequest()) publication.value = result;
    } catch (cause) {
      if (!isCurrentRequest()) return;
      const response = isAxiosError<{ message?: unknown }>(cause) ? cause.response : undefined;
      const businessReason = response?.status === 409 && typeof response.data?.message === 'string'
        && response.data.message.trim() ? await payrollError(cause) : '';
      if (!isCurrentRequest()) return;
      await loadPublication();
      if (route.params.id === target.id && auth.token === token && auth.user?.id === actor
        && version.value?.id === selected.id && !selectedPublication.value?.publishedAt)
        publicationError.value = businessReason || '暂未能确认工资条已发布，请刷新核对后重试。';
    }
  } finally {
    publicationBusy.value = false;
  }
}

watch(busy, value => emit('busy', value), { flush: 'sync' });
async function mayLeave() {
  if (busy.value) return false;
  if (paymentPending.value) {
    try { await ElMessageBox.confirm(`${netPaymentAttempt.value ? '实发与扣缴' : '入薪'}请求结果尚未核实。离开会丢失本次重试标识，请先核对结算记录。仍要离开？`, netPaymentAttempt.value ? '待核实实发与扣缴请求' : '待核实入薪请求', { confirmButtonText: '已核对并离开', cancelButtonText: '继续核对' }); return true; } catch { return false; }
  }
  if (!note.value && !amount.value && !reference.value && !payDate.value && !employeeId.value) return true;
  try { await ElMessageBox.confirm('放弃尚未提交的办理内容？', '离开办理', { confirmButtonText: '放弃修改', cancelButtonText: '继续办理' }); return true; } catch { return false; }
}
onBeforeRouteLeave(mayLeave); onBeforeRouteUpdate(mayLeave);
async function load() {
  const request = ++sequence, id = String(route.params.id ?? '');
  batch.value = undefined; employees.value = []; operators.value = []; error.value = ''; success.value = '';
  if (!id) return;
  loading.value = true;
  try {
    const value = await payrollApi.batch(id);
    if (request !== sequence) return;
    batch.value = value; selectedVersion.value = currentVersion(value)?.version;
    const caps = subjectCapabilities(props.access, value.subjectId);
    const [people, actors, profiles] = await Promise.all([
      caps.some(cap => ['payroll_view', 'payroll_edit'].includes(cap)) ? payrollApi.employees(value.subjectId, value.month) : Promise.resolve([]),
      caps.includes('payroll_edit') ? payrollApi.operators(value.subjectId) : Promise.resolve([]),
      caps.includes('payroll_edit') ? payrollApi.deductionProfiles(value.subjectId) : Promise.resolve([]),
    ]);
    if (request !== sequence) return;
    employees.value = people; operators.value = actors;
    if (!paymentPending.value) calculationMode.value = route.query.focus === 'payDate' || value.purpose === 'formal' || value.purpose === 'reconciliation' || currentVersion(value)?.netSnapshot
      || profiles.some(profile => profile.status === 'active' && profile.settings.ledger && profile.payDate.slice(0, 7) === value.payMonth) ? 'net' : 'gross';
  } catch (cause) { const message = await payrollError(cause); if (request === sequence) error.value = message; }
  finally { if (request === sequence) loading.value = false; }
}
watch([() => route.params.id, () => props.access], ([id, access], previous) => {
  if (id !== previous?.[0]) clearAction();
  if (access && !busy.value && !action.value && !paymentPending.value) void load();
}, { immediate: true });
function clearAction() { action.value = undefined; note.value = ''; filePassword.value = ''; confirmedUnpaid.value = false; lineId.value = ''; amount.value = ''; reference.value = ''; payDate.value = ''; employeeId.value = ''; settlementAttempt.value = undefined; netPaymentAttempt.value = undefined; fields.value = {}; conflictingBatchId.value = ''; }
async function openConflictingBatch() {
  const id = conflictingBatchId.value;
  if (!id || !await mayLeave()) return;
  clearAction();
  await router.push({ path: `/payroll/batches/${encodeURIComponent(id)}`, query: route.query });
}
async function selectAction(value: BatchAction) {
  if (paymentPending.value || busy.value || loading.value || !actions.value.includes(value)) return;
  if (value === 'correct') {
    const current = batch.value;
    if (!current) return;
    if (approvalDetail.value) await router.push({ name: 'PayrollBatchDetail', params: { id: current.id }, query: scopeQuery.value });
    else emit('correct', current);
    return;
  }
  if (action.value && !await mayLeave()) return;
  clearAction(); error.value = ''; success.value = '';
  if ((value === 'calculate' && calculationMode.value === 'gross' && batch.value?.purpose !== 'formal') || value === 'submit') { action.value = value; await run(); }
  else {
    action.value = value;
    if (showReleaseOverview.value && handoffActions.includes(value)) {
      await nextTick();
      actionPanel.value?.focus();
    }
  }
}
async function selectNetPayment(id: string) {
  await selectAction('net-payment');
  if (action.value === 'net-payment' && !paymentPending.value) employeeId.value = id;
}
async function cancelAction() { if (await mayLeave()) clearAction(); }
async function refresh() { if (!paymentPending.value) { if (!await mayLeave()) return; clearAction(); } await load(); }
async function download(id: string, expectedVersion: number, password: string) {
  if (!formalSession.value) return;
  const response = await payrollApi.export(id, expectedVersion, password);
  if (String(response.headers['content-type']).includes('application/json')) throw { response: { data: response.data } };
  const blob = response.data;
  if (!(blob instanceof Blob) || blob.size === 0) throw new Error('导出文件为空，请重试');
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  try {
    link.href = url;
    link.download = payrollDownloadName(batch.value!);
    document.body.appendChild(link); link.click();
  } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
async function run() {
  const target = batch.value, selectedAction = action.value;
  if (selectedAction === 'export' && !formalSession.value) return;
  if (!target || !selectedAction || busy.value || loading.value) return;
  const retryNet = selectedAction === 'net-payment' && netPaymentAttempt.value?.batchId === target.id && capabilities.value.includes('payroll_settle');
  if (!actions.value.includes(selectedAction) && !settlementAttempt.value && !retryNet) { error.value = '当前版本或授权已变化，请刷新核对'; return; }
  fields.value = {}; error.value = ''; success.value = '';
  if (['return', 'withdraw', 'void'].includes(selectedAction) && !note.value.trim()) fields.value.note = '请填写办理原因和依据';
  if (selectedAction === 'void' && !confirmedUnpaid.value) fields.value.confirmedUnpaid = '请先核实该版本未付款';
  if (selectedAction === 'export' && (filePassword.value.length < 4 || filePassword.value.length > 64)) fields.value.filePassword = '请设置 4 至 64 位的独立文件密码';
  if (selectedAction === 'calculate' && (calculationMode.value === 'net' || target.purpose === 'formal')) {
    const message = payrollPayDateError(payDate.value, target.payMonth);
    if (message) fields.value.payDate = message;
  }
  if (selectedAction === 'net-payment' && !netPaymentAttempt.value) {
    if (!netCandidates.value.some(row => row.employeeId === employeeId.value)) fields.value.employeeId = '请选择尚未确认付款的员工';
    if (!reference.value.trim()) fields.value.reference = '请填写财务凭证';
  }
  if (selectedAction === 'cancel-net-remainder') {
    if (!unpaidNetRows.value.some(row => row.employeeId === employeeId.value)) fields.value.employeeId = '请选择本版本尚未付款且未撤销安排的员工';
    if (!reference.value.trim()) fields.value.reference = '请填写财务凭证与撤销原因';
  }
  if (['settle', 'cancel-remainder'].includes(selectedAction) && !settlementAttempt.value) {
    if (!lineId.value) fields.value.lineId = '请选择工资行';
    if (!reference.value.trim()) fields.value.reference = '请填写付款或取消凭证';
    if (selectedAction === 'settle' && !isDecimal(amount.value, true)) fields.value.amount = '请填写明确的入薪金额';
  }
  if (Object.keys(fields.value).length) return;
  if (selectedAction === 'cancel-remainder') {
    try { await ElMessageBox.confirm('取消所选工资行的剩余支付安排？已确认入薪记录将保留。', '取消剩余安排', { confirmButtonText: '取消剩余安排', cancelButtonText: '返回' }); } catch { return; }
  }
  actionBusy.value = true;
  try {
    let updated: PayrollBatch | undefined;
    switch (selectedAction) {
      case 'calculate': updated = await payrollApi.calculate(target.id, target.version, calculationMode.value === 'net' || target.purpose === 'formal' ? payDate.value : undefined); break;
      case 'submit': updated = await payrollApi.submit(target.id, target.version); break;
      case 'approve': updated = await payrollApi.decide(target.id, target.version, 'approve', note.value.trim()); break;
      case 'return': updated = await payrollApi.decide(target.id, target.version, 'return', note.value.trim()); break;
      case 'withdraw': updated = await payrollApi.withdraw(target.id, target.version, note.value.trim()); break;
      case 'void':
        await payrollApi.void(target.id, target.version, note.value.trim(), confirmedUnpaid.value);
        batch.value = undefined;
        break;
      case 'settle': {
        settlementAttempt.value ??= { batchId: target.id, expectedVersion: target.version, lineId: lineId.value, amount: amount.value, reference: reference.value.trim(), requestId: crypto.randomUUID() };
        const attempt = settlementAttempt.value;
        updated = await payrollApi.settle(attempt.batchId, attempt.expectedVersion, { lineId: attempt.lineId, amount: attempt.amount, reference: attempt.reference, requestId: attempt.requestId });
        break;
      }
      case 'net-payment': {
        if (!netPaymentAttempt.value) {
          const row = selectedNetRow.value, approvedDate = version.value?.payDate?.slice(0, 10);
          if (!row || !approvedDate) throw new Error('当前批准实发结果不完整，请刷新核对');
          try { await ElMessageBox.confirm(`已按批准发薪日 ${approvedDate} 向 ${row.employeeName} 实际发放全部实发 ${row.result.net} 元，且社保、公积金及个税的实际扣缴情形与批准一致？`, '确认实发与扣缴', {confirmButtonText:'已实际发放且扣缴一致',cancelButtonText:'返回核对'}); } catch { return; }
          if (!actions.value.includes('net-payment')) throw new Error('当前版本或授权已变化，请刷新核对');
          netPaymentAttempt.value = {batchId: target.id, body: {expectedVersion:target.version, employeeId:row.employeeId, requestId:crypto.randomUUID(), reference:reference.value.trim(), payDate:approvedDate}};
        }
        const attempt = netPaymentAttempt.value;
        updated = await payrollApi.netPayment(attempt.batchId, attempt.body);
        break;
      }
      case 'cancel-net-remainder': {
        const row = unpaidNetRows.value.find(value => value.employeeId === employeeId.value);
        if (!row) throw new Error('该员工的未付安排已变化，请刷新核对');
        try { await ElMessageBox.confirm(`已核实 ${row.employeeName}（${row.employeeNo ?? ''}）尚未实际发放？仅撤销该员工未付的实发、扣缴及税前工资行安排，已付记录保持不变，原整表停止导出。`, '撤销未付安排', {confirmButtonText:'已核实未付，撤销安排',cancelButtonText:'返回核对'}); } catch { return; }
        if (!actions.value.includes('cancel-net-remainder') || !unpaidNetRows.value.some(value => value.employeeId === row.employeeId)) throw new Error('当前版本、人员安排或授权已变化，请刷新核对');
        updated = await payrollApi.cancelNetRemainder(target.id, {expectedVersion:target.version, employeeId:row.employeeId, reference:reference.value.trim()});
        break;
      }
      case 'cancel-remainder': updated = await payrollApi.cancelRemainder(target.id, target.version, lineId.value, reference.value.trim()); break;
      case 'export': await download(target.id, target.version, filePassword.value); break;
    }
    if (updated) { batch.value = updated; selectedVersion.value = currentVersion(updated)?.version; }
    success.value = selectedAction === 'export' ? (version.value?.netSnapshot ? '已下载批准版本；实发与扣缴记录未改变' : '已下载当前批准版本，尚未确认入薪') : `${actionLabels.value[selectedAction]}已完成`;
    clearAction(); emit('changed');
  } catch (cause) {
    error.value = await payrollError(cause);
    conflictingBatchId.value = selectedAction === 'submit' ? payrollConflictBatchId(cause) : '';
  } finally { filePassword.value = ''; actionBusy.value = false; }
}
</script>
<template>
  <div v-loading="loading" class="payroll-detail" :aria-busy="busy">
    <el-alert v-if="error" :title="error" type="error" :closable="false" data-testid="payroll-action-error" />
    <el-button v-if="conflictingBatchId" link type="primary" :disabled="busy" @click="openConflictingBatch">查看冲突批次</el-button>
    <el-alert v-if="success" :title="success" type="success" :closable="false" />
    <div class="detail-toolbar"><el-tooltip content="刷新批次与来源状态"><el-button :icon="Refresh" aria-label="刷新批次" :disabled="busy || loading" @click="refresh" /></el-tooltip><el-select v-if="batch && readable" v-model="selectedVersion" aria-label="计算版本" :disabled="busy || !!action || paymentPending"><el-option v-for="row in batch.versions" :key="row.id" :value="row.version" :label="`第 ${row.version} 版 · ${statusLabels[row.status]}`" /></el-select></div>
    <template v-if="batch && readable">
      <dl class="summary-grid"><div><dt>发薪主体</dt><dd>{{ access?.subjects.find(subject => subject.id === batch?.subjectId)?.name || batch.subjectId }}</dd></div><div><dt>工资归属月</dt><dd>{{ batch.month }}</dd></div><div><dt>发放月</dt><dd>{{ batch.payMonth }}</dd></div><div><dt>用途</dt><dd>{{ purposeLabels[batch.purpose] }}</dd></div><div><dt>状态</dt><dd>{{ batchStatus(batch) }}</dd></div><div><dt>{{ reconciliation ? '税前全额对账' : '本批税前待结' }}</dt><dd>{{ version?.gross ?? '待核算' }}</dd></div><div v-if="batch.status === 'pending'"><dt>当前办理人</dt><dd>{{ currentActor ? operatorName(currentActor) : '待分配' }}</dd></div></dl>
      <el-alert v-if="reconciliation" title="历史全额对账，不是待发工资" type="info" :closable="false" description="对照该归属月完整应发、实际发薪日及扣缴依据核对税后实发。对账不审批、不生成最终工资表、不确认付款、不写计税累计；仅税前结果不能完成首月签收。" />
      <p v-if="!version && capabilities.includes('payroll_edit')" class="form-note" role="status">下一步：核对已审核工资资料和已封账考勤，再核算本月工资。<ConfigurationLink setting="payroll-standards" v-bind="scopeQuery" label="工资资料" /> · <ConfigurationLink setting="payroll-rules" v-bind="scopeQuery" label="工资规则" /> · <ConfigurationLink setting="payroll-deductions" v-bind="scopeQuery" label="社保、公积金与个税" /> · <ConfigurationLink setting="payroll-attendance-close" v-bind="scopeQuery" label="考勤核对" /></p>
      <el-alert v-if="needsUpdate(batch)" :title="batch.status === 'approved'
        ? version?.netSnapshot ? '核算来源已变化或存在归属冲突，下载和新增实发与扣缴确认已暂停。请核对来源及实际已发已扣差异，原批准记录保留。' : '核算来源已变化或存在归属冲突，下载和新增入薪已暂停。请核对原月及已入薪差异，原批准记录保留。'
        : '来源已更新，当前审批暂停。经办撤回或当前办理人退回后，重新核算并提交新版。'" type="warning" :closable="false" />
      <el-alert v-if="!isCurrent" title="历史版本，只读" type="info" :closable="false" />
      <ul v-if="sourceIssues.length" class="issue-list">
        <li v-for="(issue, index) in sourceIssues" :key="index">
          {{ issue.message }}
          <template v-for="setting in issue.settings" :key="setting"><RouterLink v-if="capabilities.includes('payroll_edit')" class="configuration-link" :to="sourceEntry(setting,issue.employeeId)">{{configurationTargets[setting].name}}</RouterLink><ConfigurationLink v-else :setting="setting" v-bind="scopeQuery" :label="configurationTargets[setting].name" /></template>
        </li>
      </ul>
      <el-alert v-if="cancelledNetIds.length" title="部分未付安排已撤销，原整表停止导出，其余未撤销安排保留。" type="warning" :closable="false" />
      <div v-if="showReleaseOverview || showPayslips" :class="{ 'release-grid': showReleaseOverview }">
        <section v-if="showReleaseOverview" class="release-item" aria-label="批准工资表">
          <div class="release-item__heading"><h3>批准工资表</h3><el-tag size="small" type="info">{{ exportStatus }}</el-tag></div>
          <p class="form-note">由有导出权限的人员下载，交给财务办理付款。</p>
          <el-button v-if="actions.includes('export')" :icon="Download" :disabled="busy || loading || !!action || paymentPending"
            @click="selectAction('export')">{{ actionLabels.export }}</el-button>
          <p v-else-if="capabilities.includes('payroll_export') && !formalSession && exportStatus === '已批准'" class="form-note">使用正式登录可办理下载。</p>
        </section>
        <section v-if="showReleaseOverview" class="release-item" aria-label="实际付款登记">
          <div class="release-item__heading"><h3>实际付款登记</h3><el-tag size="small" type="info">{{ paymentStatus }}</el-tag></div>
          <p class="form-note">财务在线下付款。有实发登记权限的人员按实际凭证逐人登记。</p>
          <el-button v-if="actions.includes('net-payment')" type="primary" :disabled="busy || loading || !!action || paymentPending"
            @click="selectAction('net-payment')">登记实发与扣缴</el-button>
          <el-button v-else-if="actions.includes('settle')" :disabled="busy || loading || !!action || paymentPending"
            @click="selectAction('settle')">{{ actionLabels.settle }}</el-button>
        </section>
        <section v-if="showPayslips" class="payslip-publication" :class="{ 'release-item': showReleaseOverview }"
          aria-label="工资条发布" :aria-busy="publicationLoading || publicationBusy">
        <div class="payslip-publication__row">
          <h3>工资条发布</h3>
          <el-tag v-if="selectedPublication?.publicationStatus === 'voided'" type="info" size="small">已作废</el-tag>
          <el-tag v-else-if="selectedPublication?.publishedAt" type="success" size="small">已发布</el-tag>
          <el-tag v-else-if="selectedPublication" type="info" size="small">未发布</el-tag>
          <span v-if="selectedPublication?.publishedAt" class="form-note">{{ payrollTime(selectedPublication.publishedAt) }}</span>
          <el-tag v-else-if="!selectedPublication" type="info" size="small">{{ publicationLoading ? '读取中' : '状态待核实' }}</el-tag>
        </div>
        <p v-if="showReleaseOverview" class="form-note">工资经办人发布后，员工在「我的工资条」查看本人明细。</p>
        <div class="release-item__actions">
          <el-button v-if="canPublish" type="primary" :loading="publicationBusy" :disabled="publicationLoading || busy || loading || !!action || paymentPending" @click="publishPayslips">发布工资条</el-button>
          <el-button :disabled="publicationLoading || busy || loading" @click="loadPublication">刷新发布与回执</el-button>
        </div>
        <p v-if="selectedPublication?.publishedAt" class="form-note">首次打开时间见下方工资明细的查看回执。</p>
        <el-alert v-if="publicationNeedsUpdate && selectedPublication && !selectedPublication.publishedAt && capabilities.includes('payroll_edit')"
          title="工资来源已变化，请刷新批次并核对后再发布工资条。" type="warning" :closable="false" />
        <el-alert v-if="publicationError" :title="publicationError" type="error" :closable="false" />
        </section>
        <section v-else-if="showReleaseOverview" class="release-item" aria-label="工资条发布">
          <div class="release-item__heading"><h3>工资条发布</h3><el-tag size="small" type="info">由经办人核对</el-tag></div>
          <p class="form-note">工资经办人可核对本版是否符合发布条件。</p>
        </section>
      </div>
      <PayrollNetResults v-if="version?.netSnapshot" :snapshot="version.netSnapshot" :purpose="batch.purpose" :payments="version.netPayments ?? []" :cancelled-ids="cancelledNetIds" :can-pay="isCurrent && actions.includes('net-payment')" :disabled="busy || loading || !!action || paymentPending" :subject-id="batch.subjectId" :month="batch.month" :can-configure="capabilities.includes('payroll_edit')" :payslip-receipts="payslipReceipts" @pay="selectNetPayment" />
      <details :key="version?.id" :open="!version?.netSnapshot" class="gross-details"><summary>税前工资明细</summary>
      <div class="payroll-lines-desktop"><el-table :data="version?.lines ?? []" row-key="id" empty-text="尚未核算"><el-table-column type="expand"><template #default="{ row }"><h4>入薪记录</h4><div v-for="record in row.settlements ?? []" :key="record.id" class="settlement-record">{{ record.amount }} 元 · {{ record.reference }} · {{ payrollTime(record.createdAt) }}</div><h4>计算与调整依据</h4><PayrollCalculationEvidence :evidence="row.evidence" /></template></el-table-column><el-table-column label="员工" min-width="130"><template #default="{ row }">{{ employeeName(row.employeeId) }}</template></el-table-column><el-table-column prop="attributionMonth" label="归属月" width="105" /><el-table-column label="工资项" width="110"><template #default="{ row }">{{ itemLabels[row.itemCode] || row.itemCode }}</template></el-table-column><el-table-column label="状态" min-width="110"><template #default="{ row }">{{ lineStatus(row.status) }}</template></el-table-column><el-table-column prop="entitlement" label="核定全额应发" min-width="130"><template #default="{ row }">{{ row.entitlement ?? '待配置' }}</template></el-table-column><el-table-column label="历史已确认入薪" min-width="130"><template #default="{ row }">{{ row.paidBefore ?? '待确认' }}</template></el-table-column><el-table-column :label="reconciliation ? '历史差额（非待付）' : '本批待结余额'" min-width="150"><template #default="{ row }">{{ amountText(row) }}</template></el-table-column></el-table></div>
      <div class="payroll-lines-mobile"><section v-for="line in version?.lines ?? []" :key="line.id" class="mobile-line"><strong>{{ employeeName(line.employeeId) }}</strong><span>{{ line.attributionMonth }} · {{ itemLabels[line.itemCode] || line.itemCode }}</span><span>{{ lineStatus(line.status) }} · {{ reconciliation ? '历史差额（非待付）' : '本批待结余额' }} {{ amountText(line) }}</span><span>全额应发 {{ line.entitlement ?? '待配置' }} · 历史已入薪 {{ line.paidBefore ?? '待确认' }}</span><div v-for="record in line.settlements ?? []" :key="record.id">已确认入薪 {{ record.amount }} · {{ record.reference }} · {{ payrollTime(record.createdAt) }}</div><details><summary>计算与调整依据</summary><PayrollCalculationEvidence :evidence="line.evidence" /></details></section></div>
      </details>
      <section><h3>实际办理记录</h3><PayrollBusinessRecords :records="batch.events ?? []" :person="operatorName" :versions="batch.versions" /></section>
      <el-collapse class="trace-details"><el-collapse-item title="高级追溯 · 来源快照" name="sources"><div>校验标识：{{ version?.sourceHash }}</div><pre>{{ JSON.stringify(version?.sources, null, 2) }}</pre></el-collapse-item><el-collapse-item :title="isDirectPayrollApproval(version) ? '本版审批记录' : '本版复核与审批记录'" name="decisions"><ol><li v-for="(id, index) in version?.approvalPath ?? []" :key="index">{{ index < (version?.reviewerCount ?? 0) ? '复核' : '审批' }}：{{ operatorName(id) }}</li></ol><PayrollBusinessRecords :records="version?.decisions ?? []" :person="operatorName" /></el-collapse-item><el-collapse-item title="下载记录（不代表付款）" name="exports"><PayrollBusinessRecords :records="exportRecords" :person="operatorName" /></el-collapse-item><el-collapse-item title="高级追溯 · 原始办理记录" name="events"><pre>{{ JSON.stringify(batch.events ?? [], null, 2) }}</pre></el-collapse-item></el-collapse>
      <PayrollDeductionsPreview v-if="showDeductionsPreview" :batch="batch" :disabled="actionBusy || loading || !!action || paymentPending" @busy="deductionsBusy = $event" />
      <p v-if="route.query.focus === 'payDate' && actions.includes('calculate') && !action" class="form-note">点「核算」填写本批发薪日。日期随核算结果保存，实际付款另行登记。</p>
      <el-radio-group v-if="actions.includes('calculate') && !action && batch.purpose !== 'formal'" v-model="calculationMode" aria-label="核算方式" :disabled="busy || loading"><el-radio-button value="gross">仅税前{{ reconciliation ? '（预核对）' : '' }}</el-radio-button><el-radio-button value="net">含扣缴实发</el-radio-button></el-radio-group>
      <section v-if="action" ref="actionPanel" tabindex="-1" class="action-form" :data-testid="action === 'net-payment' ? 'payroll-net-payment-form' : action === 'cancel-net-remainder' ? 'payroll-net-cancel-form' : action === 'calculate' ? 'payroll-net-calculation-form' : undefined">
        <h3>{{ actionLabels[action] }}</h3>
        <el-form label-position="top">
          <template v-if="action === 'calculate'">
            <el-form-item :label="reconciliation ? '历史实际发薪日' : '核算发薪日'" :error="fields.payDate"><el-date-picker v-model="payDate" type="date" value-format="YYYY-MM-DD" aria-label="核算发薪日" :disabled="busy" /></el-form-item>
            <p class="form-note">{{ reconciliation ? '以核实的历史实际发薪日及扣缴来源核对全额税后实发，不以常规计划发薪日代替历史事实。对账结果不进入工资审批或付款。' : '扣缴资料须已审核并设置累计台账；本次结果将随工资按已配置流程一同审批。' }}</p>
          </template>
          <el-form-item v-if="['approve','return','withdraw','void'].includes(action)" label="办理意见与依据" :error="fields.note"><el-input v-model="note" type="textarea" :rows="3" maxlength="500" :disabled="busy" /></el-form-item>
          <el-form-item v-if="action === 'void'" :error="fields.confirmedUnpaid"><el-checkbox v-model="confirmedUnpaid" :disabled="busy">已核实此版本尚未付款</el-checkbox></el-form-item>
          <el-form-item v-if="action === 'export'" label="Excel 独立文件密码" :error="fields.filePassword"><el-input v-model="filePassword" type="password" show-password autocomplete="new-password" :disabled="busy" /></el-form-item>
          <template v-if="action === 'settle' || action === 'cancel-remainder'">
            <el-form-item label="工资行" :error="fields.lineId"><el-select v-model="lineId" filterable :disabled="busy || !!settlementAttempt"><el-option v-for="line in candidates" :key="line.id" :value="line.id" :label="`${employeeName(line.employeeId)} · ${line.attributionMonth} · ${itemLabels[line.itemCode] || line.itemCode} · ${line.amount}`" /></el-select></el-form-item>
            <el-form-item v-if="action === 'settle'" label="本次实际税前入薪金额" :error="fields.amount"><el-input v-model="amount" inputmode="decimal" :disabled="busy || !!settlementAttempt" /></el-form-item>
            <el-form-item label="财务凭证" :error="fields.reference"><el-input v-model="reference" maxlength="200" :disabled="busy || !!settlementAttempt" /></el-form-item>
            <el-alert v-if="settlementAttempt" title="本次请求结果待核实。重试将使用同一入薪请求标识与原始金额。" type="warning" :closable="false" />
          </template>
          <template v-if="action === 'net-payment'">
            <el-form-item label="员工" :error="fields.employeeId"><el-select v-if="!netPaymentAttempt" v-model="employeeId" aria-label="实发与扣缴员工" filterable :disabled="busy"><el-option v-for="row in netCandidates" :key="row.employeeId" :value="row.employeeId" :label="`${row.employeeName} ${row.employeeNo ?? ''}`"/></el-select><span v-else>{{ selectedNetRow?.employeeName }} {{ selectedNetRow?.employeeNo }}</span></el-form-item>
            <dl class="summary-grid"><div><dt>批准发薪日</dt><dd>{{ netPaymentAttempt?.body.payDate ?? version?.payDate?.slice(0, 10) }}</dd></div><div><dt>本次全部实发（元）</dt><dd>{{ selectedNetRow?.result.net ?? '请先选择员工' }}</dd></div></dl>
            <el-form-item label="财务凭证" :error="fields.reference"><el-input v-model="reference" maxlength="200" :disabled="busy || paymentPending"/></el-form-item>
            <p class="form-note">审批或导出不代表已发已扣；发薪日变化时，未付款版本须先作废重算，已付款差额走更正。</p>
            <el-alert v-if="netPaymentAttempt" title="实发与扣缴请求结果待核实。请刷新核对；重试保留同一请求标识、批准日期与完整实发金额。" type="warning" :closable="false"/>
          </template>
          <template v-if="action === 'cancel-net-remainder'">
            <el-form-item label="撤销未付员工" :error="fields.employeeId"><el-select v-model="employeeId" aria-label="撤销未付员工" filterable :disabled="busy"><el-option v-for="row in unpaidNetRows" :key="row.employeeId" :value="row.employeeId" :label="`${row.employeeName} ${row.employeeNo ?? ''}`"/></el-select></el-form-item>
            <el-form-item label="财务凭证与撤销原因" :error="fields.reference"><el-input v-model="reference" maxlength="200" :disabled="busy"/></el-form-item>
          </template>
          <div class="form-actions"><el-button :disabled="busy || loading" @click="cancelAction">取消办理</el-button><el-button type="primary" :loading="busy" :disabled="loading" @click="run">{{ netPaymentAttempt ? '重试同一实发与扣缴请求' : settlementAttempt ? '重试同一入薪请求' : actionLabels[action] }}</el-button></div>
        </el-form>
      </section>
      <div v-else-if="otherActions.length" class="batch-actions">
        <el-button v-for="item in otherActions" :key="item" :type="['calculate','submit','approve'].includes(item) ? 'primary' : 'default'" :icon="item === 'export' ? Download : undefined" :disabled="busy || loading" @click="selectAction(item)">{{ actionLabels[item] }}</el-button>
      </div>
    </template>
    <el-empty v-else-if="!loading && !error" description="当前主体无工资查看权限" />
  </div>
</template>
<style scoped>
.payroll-detail { display: grid; gap: 14px; min-width: 0; }
.detail-toolbar, .batch-actions, .form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.detail-toolbar :deep(.el-select) { width: 250px; max-width: calc(100% - 50px); }
.batch-actions { position: sticky; bottom: 0; background: var(--el-bg-color); border-top: 1px solid var(--el-border-color-light); padding: 12px 0; z-index: 2; }
.batch-actions :deep(.el-button + .el-button), .form-actions :deep(.el-button + .el-button) { margin-left: 0; }
.summary-grid { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 16px; margin: 0; }
dt { color: var(--el-text-color-secondary); font-size: 12px; } dd { margin: 5px 0 0; overflow-wrap: anywhere; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; background: var(--el-fill-color-light); padding: 12px; border-radius: 4px; }
.issue-list { padding: 12px 12px 12px 30px; color: var(--el-color-warning-dark-2); overflow-wrap: anywhere; margin: 0; }
.issue-list .configuration-link { margin-inline-start: 8px; }
.payroll-lines-desktop { min-width: 0; } .payroll-lines-mobile { display: none; }
.trace-details { min-width: 0; overflow-wrap: anywhere; }
.action-form { border-top: 1px solid var(--el-border-color-light); padding-top: 12px; }
.gross-details {min-width:0;} .gross-details > summary {cursor:pointer;font-size:13px;margin-bottom:10px;}
.payslip-publication { border-top: 1px solid var(--el-border-color-light); padding-top: 14px; }
.payslip-publication__row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.payslip-publication__row h3, .payslip-publication__row :deep(.el-button + .el-button) { margin: 0; }
.payslip-publication > .form-note { margin: 8px 0 0; }
.payslip-publication > .el-alert { margin-top: 8px; }
.release-grid { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 10px; }
.release-item { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; min-width: 0; padding: 12px; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; }
.release-item__heading, .release-item__actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.release-item__heading h3, .release-item > .form-note { margin: 0; }
.release-item :deep(.el-tag) { height: auto; min-height: 22px; white-space: normal; }
.release-item :deep(.el-button + .el-button), .release-item__actions :deep(.el-button + .el-button) { margin-left: 0; }
.payslip-publication:not(.release-item) .release-item__actions { margin: 8px 0; }
@media (max-width: 900px) {
  .release-grid { grid-template-columns: 1fr; }
  .release-item :deep(.el-button) { min-height: 44px; }
}
@media (max-width: 768px) { .payslip-publication__row :deep(.el-button) { min-height: 44px; } }
.form-note {font-size:13px;color:var(--el-text-color-secondary);line-height:1.6;overflow-wrap:anywhere;}
.action-form :deep(.el-form-item__error) {position:static;line-height:1.5;overflow-wrap:anywhere;}
.form-actions {margin-top:12px;}
h3 { font-size: 16px; margin: 0 0 16px; } h4 { font-size: 14px; margin: 8px 12px; }
@media(max-width:768px) { .summary-grid { grid-template-columns: repeat(2,minmax(0,1fr)); } .payroll-lines-desktop { display: none; } .payroll-lines-mobile { display: grid; gap: 12px; } .mobile-line { display: grid; gap: 6px; border-bottom: 1px solid var(--el-border-color-lighter); padding-bottom: 12px; font-size: 13px; overflow-wrap: anywhere; } .batch-actions :deep(.el-button) { white-space: normal; height: auto; min-height: 44px; } }
</style>
