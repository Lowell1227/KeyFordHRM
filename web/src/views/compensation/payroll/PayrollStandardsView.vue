<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, reactive, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { Plus, Delete } from '@element-plus/icons-vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { payrollApi, payrollError } from '@/api/payroll.api';
import { payrollMonthlyApi } from '@/api/payroll-monthly.api';
import { useAuthStore } from '@/stores/auth.store';
import type { PayrollStandard, PayrollStandardInput, PayrollRule, PayrollRuleInput, PayrollEmployee, PayrollScopeCandidate, PayrollOperator, PayrollCycle, PayrollPerformanceMapping, PayrollParameterRelease, PayrollMaterialUsage, PayrollMaterialUsageSegment } from '@/types/payroll.types';
import type { PayrollMonthlySummary } from '@/types/payroll-monthly.types';
import PayrollScope from './PayrollScope.vue';
import PayrollWorkCalendarEditor from './PayrollWorkCalendarEditor.vue';
import PayrollManualPerformanceEditor from './PayrollManualPerformanceEditor.vue';
import PayrollEmployeeScopeEditor from './PayrollEmployeeScopeEditor.vue';
import PayrollAttendanceMappingsEditor from './PayrollAttendanceMappingsEditor.vue';
import PayrollParameterComparison from './PayrollParameterComparison.vue';
import PayrollRuleSection from './PayrollRuleSection.vue';
import { attendanceMappingPayload, type AttendanceMappingDraft } from './payroll-attendance-mappings';
import { employeeScopeErrors, isInPayrollScope } from './payroll-employee-scope-form';
import { isLocalPreview } from '@/utils/preview-mode';
import { newPerformanceMapping, manualPerformanceErrors, performanceMappingsPayload } from './payroll-manual-performance-form';
import { usePayrollScope } from './usePayrollScope';
import { isDecimal, parameterAppliesInMonth } from './payroll-state';
import { preparationCompanyState } from './payroll-preparation';
import { monthlyRosterTarget } from './payroll-monthly-presentation';
import { materialRecordUsage, ownPendingMaterialRelease, ruleMonthEvidence } from './payroll-materials-state';
import { prefillRuleDraft, previousPayrollMonth, ruleDraftDateCoverage, shouldReadPreviousRule, verifiedMonthlyRule } from './payroll-rule-draft';

const { subjects, subjectId, month, has, error, loading, refreshAccess } = usePayrollScope(['payroll_edit'], { persistQuery: true });
const route = useRoute();
const tab = ref(route.query.tab === 'rules' ? 'rules' : 'standards');
const employeeFilter = ref(typeof route.query.employeeId === 'string' ? String(route.query.employeeId) : '');
const versionRange = ref('published');
const router = useRouter(), auth = useAuthStore();
const parameterStatus = (value: string) => ({ active: '已发布', draft: '草稿', pending: '待主管审核', returned: '已退回', disabled: '历史' }[value] ?? value);
const parameterTone = (value: string) => value === 'active' ? 'success' : value === 'pending' ? 'warning' : value === 'returned' ? 'danger' : 'info';
const standards = ref<PayrollStandard[]>([]), rules = ref<PayrollRule[]>([]);
const employees = ref<PayrollEmployee[]>([]), operators = ref<PayrollOperator[]>([]), cycles = ref<PayrollCycle[]>([]);
const open = ref(false), busy = ref(false), kind = ref<'standard' | 'rule'>('standard');
const draftMonth = ref('');
const formError = ref('');
const fields = reactive<Record<string, string>>({});
const ruleSectionLabels = { validity: '适用日期', scope: '人员范围', calendar: '工作日日历', approval: '工资审批',
  pricing: '假勤与加班', performance: '个人绩效' } as const;
type RuleSection = keyof typeof ruleSectionLabels;
const activeRuleSection = ref<RuleSection | null>('scope');
const failedRuleSections = computed(() => {
  const failed = new Set<RuleSection>();
  for (const [key, message] of Object.entries(fields)) {
    if (!message) continue;
    if (key.startsWith('effective')) failed.add('validity');
    else if (key.startsWith('employeeScope.')) failed.add('scope');
    else if (key === 'calendar' || key === 'monthlyUnits') failed.add('calendar');
    else if (key === 'approvers') failed.add('approval');
    else if (key.startsWith('performance.')) failed.add('performance');
    else failed.add('pricing');
  }
  return (Object.keys(ruleSectionLabels) as RuleSection[]).filter(section => failed.has(section));
});
const firstRuleIssue = computed(() => failedRuleSections.value[0]);
const standard = ref<PayrollStandardInput>(emptyStandard());
const rule = ref<PayrollRuleInput>(emptyRule());
const newRuleDraft = ref(false);
const prefill = ref<Omit<ReturnType<typeof prefillRuleDraft>, 'rule'>>();
const previousRule = ref<{ row: PayrollRule; month: string }>();
const archiveScopeEvidence = '来源为 HRM 员工档案有效任职，经办确认由本发薪公司统一发放。';
const dateCoverage = computed(() => ruleDraftDateCoverage(draftMonth.value, rule.value.effectiveFrom, rule.value.effectiveTo));
const directApproval = computed(() => rule.value.config.approvalMode === 'approval_only');
function useDirectApproval() { rule.value.config.approvalMode = 'approval_only'; rule.value.config.reviewers = []; }
const history = ref<PayrollStandard | PayrollRule>();
const savedDraft = ref<{ kind: 'standard' | 'rule'; row: PayrollStandard | PayrollRule }>();
const redoSource = ref<PayrollStandard | PayrollRule>();
const releases = ref<PayrollParameterRelease[]>([]), releaseError = ref(''), draftLinkError = ref('');
const monthSummary = ref<PayrollMonthlySummary>();
const usage = ref<PayrollMaterialUsage>(), usageError = ref(''), usageExpanded = ref(false), usagePanel = ref<HTMLElement>();
const currentUsage = computed(() => usage.value?.subjectId === subjectId.value && usage.value.month === month.value ? usage.value : undefined);
const usageTimelines = computed(() => currentUsage.value?.timelines.filter(row => row.kind === (tab.value === 'rules' ? 'rule' : 'standard')
  && (tab.value === 'rules' || !employeeFilter.value || row.employeeId === employeeFilter.value)) ?? []);
const usageLabel = computed(() => {
  if (usageError.value || !currentUsage.value) return '待核实';
  const segments = usageTimelines.value.flatMap(row => row.segments);
  if (segments.some(row => row.status === 'conflict')) return '存在适用冲突';
  if (segments.some(row => ['invalid', 'unverified'].includes(row.status))) return '审核依据待核实';
  if (segments.some(row => row.status === 'missing')) return '存在未覆盖日期';
  const ids = new Set(segments.filter(row => row.status === 'selected').flatMap(row => row.parameterIds));
  return ids.size ? `${ids.size} 个版本` : '暂无适用区段';
});
watch([subjectId, month, tab], () => { usageExpanded.value = false; });
function adoption(value: unknown) { return materialRecordUsage(currentUsage.value, value as PayrollStandard | PayrollRule); }
const usageStatus = (value: PayrollMaterialUsageSegment['status']) => ({ selected: '适用', conflict: '适用冲突', missing: '未覆盖', unverified: '依据待核实', invalid: '关系待核实' }[value]);
function segmentVersions(segment: PayrollMaterialUsageSegment) {
  return segment.parameterIds.map(id => { const record = currentUsage.value?.records.find(row => row.id === id); return record ? `第 ${record.version} 版` : '版本待核实'; }).join('、') || '无可适用版本';
}
async function showUsage() { usageExpanded.value = true; await nextTick(); usagePanel.value?.scrollIntoView({ block: 'nearest' }); }
async function revealRuleSection(section: RuleSection, focusField = false) {
  activeRuleSection.value = section;
  await nextTick();
  if (typeof document === 'undefined') return;
  const container = document.getElementById(`payroll-rule-${section}`);
  const field = focusField ? container?.querySelector<HTMLElement>(
    '.el-form-item.is-error input:not([disabled]), .el-form-item.is-error textarea:not([disabled]), .el-form-item.is-error button:not([disabled])',
  ) : undefined;
  (field ?? container?.querySelector('button'))?.scrollIntoView({ block: 'nearest' });
  if (focusField) (field ?? container?.querySelector('button'))?.focus({ preventScroll: true });
}
function toggleRuleSection(section: RuleSection) {
  if (activeRuleSection.value === section) activeRuleSection.value = null;
  else void revealRuleSection(section);
}
async function showDraftError() {
  await nextTick();
  if (typeof document !== 'undefined') document.getElementById('payroll-draft-error')?.scrollIntoView({ block: 'nearest' });
}
async function revealStandardIssue() {
  await nextTick();
  if (typeof document === 'undefined') return;
  const field = document.getElementById('payroll-standard-form')?.querySelector<HTMLElement>(
    '.el-form-item.is-error input:not([disabled]), .el-form-item.is-error textarea:not([disabled])',
  );
  field?.scrollIntoView({ block: 'nearest' });
  field?.focus({ preventScroll: true });
}
const recordTitle = computed(() => tab.value === 'standards' ? '工资标准记录' : '工资规则记录');
const historyPresentation = computed(() => history.value ? { kind: 'config' in history.value ? 'rule' as const : 'standard' as const, snapshot: { ...history.value, effectiveTo: history.value.effectiveTo ?? null }, previousParameterId: null, scopeEmployees: employees.value, manualEmployees: employees.value } : undefined);
const tabRecords = computed<Array<PayrollStandard | PayrollRule>>(() => tab.value === 'standards' ? standards.value : rules.value);
function canSubmitDraft(row: PayrollStandard | PayrollRule) {
  return has('payroll_edit') && row.subjectId === subjectId.value && !!auth.user?.id && row.createdById === auth.user.id && ['draft', 'returned'].includes(row.status);
}
const mine = computed(() => tabRecords.value.filter(row => parameterAppliesInMonth(row, month.value) && canSubmitDraft(row)));
const waitingRecords = computed(() => tabRecords.value.filter(row => row.status === 'pending' && parameterAppliesInMonth(row, month.value)));
const waiting = computed(() => waitingRecords.value.length);
const rows = computed(() => {
  const records = versionRange.value === 'all' ? tabRecords.value : versionRange.value === 'mine' ? mine.value
    : versionRange.value === 'waiting' ? waitingRecords.value
      : tabRecords.value.filter(row => row.status === 'active' && parameterAppliesInMonth(row, month.value));
  return records.filter(row => tab.value !== 'standards' || !employeeFilter.value || 'employeeId' in row && row.employeeId === employeeFilter.value);
});
const emptyText = computed(() => versionRange.value === 'mine' && !mine.value.length ? '本月暂无待我送审资料'
  : versionRange.value === 'waiting' && !waiting.value ? '本月暂无待主管审核资料'
    : employeeFilter.value ? '该员工暂无符合条件的资料'
      : versionRange.value === 'published' ? '本月暂无已发布资料' : '暂无资料记录');
const ruleEvidence = computed(() => ruleMonthEvidence(rules.value.filter(row => row.subjectId === subjectId.value), month.value, currentUsage.value));
const monthTask = computed(() => {
  if (tab.value === 'rules') return { ...ruleEvidence.value, needsRoster: false };
  const subject = subjects.value.find(row => row.id === subjectId.value), summary = monthSummary.value;
  if (!subject || !summary || summary.subjectId !== subjectId.value || summary.month !== month.value) return null;
  const company = { subject, state: 'ready' as const, summary };
  const roster = preparationCompanyState(company, 'roster');
  if (tab.value === 'standards' && summary.roster.included === 0 && roster.decision === 'you') {
    return { title: '先核对发薪名单', detail: '打开本月名单核对归属。范围审核通过后，再录入个人工资标准。', ready: false, needsRoster: true };
  }
  const item = preparationCompanyState(company, 'standards');
  const ready = item.decision === 'complete';
  const title = ready ? '本月工资标准与绩效已齐' : '本月工资标准与绩效待核对';
  return { title, detail: item.detail, ready, needsRoster: false };
});
const currentSavedDraft = computed(() => {
  const receipt = savedDraft.value;
  if (!receipt || receipt.kind !== (tab.value === 'rules' ? 'rule' : 'standard')) return;
  const row = tabRecords.value.find(item => item.id === receipt.row.id && item.version === receipt.row.version && item.status === 'draft');
  if (!row || !canSubmitDraft(row) || !parameterAppliesInMonth(row, month.value)
    || ('employeeId' in row && employeeFilter.value && row.employeeId !== employeeFilter.value)) return;
  return { kind: receipt.kind, row };
});
const taskPresentation = computed(() => {
  if (currentSavedDraft.value) {
    const row = currentSavedDraft.value.row;
    const object = 'employeeId' in row ? employeeName(row.employeeId) : '公司工资规则';
    return { title: '草稿已保存，待送审', detail: `${object} · 主管审核发布后生效。`, action: 'saved' };
  }
  if (mine.value.length) {
    const returned = mine.value.filter(row => row.status === 'returned').length;
    return { title: returned ? `${returned} 份资料已退回` : `${mine.value.length} 份草稿待送审`,
      detail: returned ? '查看退回资料，修改并重新送审。' : '核对草稿，送主管审核。', action: 'mine' };
  }
  if (waiting.value) {
    const published = tabRecords.value.some(row => row.status === 'active' && parameterAppliesInMonth(row, month.value));
    return { title: `${waiting.value} 份资料待主管审核`,
      detail: published ? '新资料审核发布后生效；本月仍按适用的已发布资料办理。' : '主管审核发布后方可用于算薪，请等待审核。', action: 'waiting' };
  }
  if (monthTask.value?.needsRoster) return { ...monthTask.value, action: 'roster' };
  if (tab.value === 'rules') {
    if (usageError.value && ruleEvidence.value.records.length) return { title: '本月适用情况读取失败',
      detail: '请重新读取，核实适用规则后再办理。', action: 'retry' };
    return { ...ruleEvidence.value, detail: ruleEvidence.value.action === 'standards'
      ? '工资制度未变时，按生效日期沿用。下一步核对个人工资标准。' : ruleEvidence.value.detail };
  }
  if (monthTask.value?.ready) return { ...monthTask.value, detail: '本月可沿用有效的个人工资标准，返回月度工资继续办理。调薪时仅维护变动人员。', action: 'monthly' };
  if (monthTask.value) {
    const missing = usageTimelines.value.some(row => row.segments.some(segment => segment.status === 'missing'));
    const published = standards.value.some(row => row.status === 'active' && parameterAppliesInMonth(row, month.value));
    return { ...monthTask.value, action: missing || !published ? 'standard' : 'reviewStandards' };
  }
  return { title: '本月办理状态待核实', detail: '已保存的资料可查看；请重新读取本月核对结果。', action: 'retry' };
});
const showCreateInRecords = computed(() => has('payroll_edit') && !monthTask.value?.needsRoster
  && tab.value === 'standards' && taskPresentation.value.action !== 'standard');
const missingRuleSegment = computed(() => {
  const timeline = currentUsage.value?.timelines.find(row => row.kind === 'rule');
  if (!timeline || timeline.issue || timeline.segments.some(row => !['selected', 'missing'].includes(row.status))) return;
  return timeline.segments.find(row => row.status === 'missing');
});
const canChangeRule = computed(() => has('payroll_edit') && tab.value === 'rules'
  && (taskPresentation.value.action === 'standards' || taskPresentation.value.action === 'inspect' && !!missingRuleSegment.value));
function changeRule() {
  if (!canChangeRule.value) return;
  edit('rule');
  if (taskPresentation.value.action === 'inspect' && missingRuleSegment.value) {
    rule.value.effectiveFrom = missingRuleSegment.value.from;
    rule.value.effectiveTo = missingRuleSegment.value.to;
    baseline = serialized();
    void revealRuleSection('validity');
  }
}
function showQueue(view: 'mine' | 'waiting') {
  employeeFilter.value = '';
  versionRange.value = view;
}
const mappings = ref<Array<PayrollPerformanceMapping & { month: string }>>([]);
const manualPeople = reactive<Record<string, { employees: PayrollScopeCandidate[]; loading: boolean; error: string }>>({});
const scopePeople = ref<PayrollScopeCandidate[]>([]), scopeLoading = ref(false), scopeError = ref('');
const attendanceMappings = ref<AttendanceMappingDraft[]>([]);
const attendanceMappingErrors = computed(() => Object.fromEntries(Object.entries(fields).filter(([key]) => key.startsWith('attendanceMappings.')).map(([key, value]) => [key.slice('attendanceMappings.'.length), value])));
let baseline = '', sequence = 0, scopeSequence = 0;
let resolvedDraftLink = '';
const formDirty = computed(() => open.value && serialized() !== baseline);
const scopeLoadedFor = ref('');
function scopeRequestKey() { return JSON.stringify([subjectId.value, month.value, rule.value.effectiveFrom, rule.value.effectiveTo]); }
onScopeDispose(() => { ++scopeSequence; });
const legacyReviewerNames = computed(() => rule.value.config.reviewers.map(id => operators.value.find(person => person.id === id)?.name ?? '历史复核人信息待核实').join(' → ') || '待配置');
const approverOptions = computed(() => operators.value.filter(person => person.capabilities.includes('payroll_approve')));
const eligibleApprovers = computed(() => approverOptions.value.filter(person => person.id !== auth.user?.id));
const hasOwnArchivePeople = computed(() => scopePeople.value.some(person => !person.unavailableReason
  && person.affiliationCompanyIds?.includes(rule.value.subjectId)));
const scopeCandidatesReady = computed(() => !scopeLoading.value && !scopeError.value && scopeLoadedFor.value === scopeRequestKey());
const canApplyCompanyScope = computed(() => scopeCandidatesReady.value && hasOwnArchivePeople.value
  && !hasScopeSelection(rule.value.config.employeeScope));
const companyScopeSuggested = computed(() => isOwnArchiveScope(rule.value.config.employeeScope)
  && !rule.value.config.employeeScope?.evidenceRef.trim());
const canConfirmCompanyScope = computed(() => scopeCandidatesReady.value && hasOwnArchivePeople.value && companyScopeSuggested.value);
const ruleValiditySummary = computed(() => {
  const { effectiveFrom, effectiveTo } = rule.value;
  if (!effectiveFrom) return '请选择生效日期';
  return effectiveTo ? `${effectiveFrom} 至 ${effectiveTo}` : `${effectiveFrom} 起持续适用`;
});
const ruleScopeSummary = computed(() => {
  const scope = rule.value.config.employeeScope;
  if (scopeLoading.value) return '读取员工档案中';
  if (scopeError.value) return '员工档案读取失败';
  if (!hasScopeSelection(scope)) return '待核对发薪范围';
  if (!scope?.evidenceRef.trim()) return '待确认发薪范围';
  return scope.affiliationCompanyIds?.length ? '按员工档案纳入' : '按指定人员纳入';
});
const draftCalendar = computed(() => rule.value.config.workCalendars?.[draftMonth.value]);
const calendarFilled = computed(() => {
  const calendar = draftCalendar.value;
  return Boolean(calendar?.sourceVersion.trim() && calendar.evidenceRef.trim() && calendar.days.some(day => Number(day.units) > 0));
});
const ruleCalendarSummary = computed(() => {
  if (rule.value.config.fixedSalaryBasis !== 'monthly_workdays') return '待设置折算方式';
  if (!calendarFilled.value) return '待核对本月日历';
  return rule.value.config.rounding ? '本月日历及依据已填写' : '送审前补填舍入规则';
});
const ruleApprovalSummary = computed(() => {
  if (!rule.value.config.approvers.length) return '待确认审批人';
  return rule.value.config.cutoverMonth ? `终审 ${rule.value.config.approvers.length} 人` : '送审前补填正式启用月份';
});
const rulePricingSummary = computed(() => {
  const config = rule.value.config;
  return config.normalHourly || config.missingPunch || attendanceMappings.value.length
    || Object.values(config.paidHourly).some(Boolean) || Object.values(config.overtime).some(Boolean) ? '已填写' : undefined;
});
function ruleReviewSection(row: PayrollRule | PayrollStandard): RuleSection | undefined {
  if (!('config' in row)) return;
  const config = row.config;
  if (config.fixedSalaryBasis !== 'monthly_workdays' || !config.rounding || !Object.keys(config.workCalendars ?? {}).length) return 'calendar';
  if (!config.cutoverMonth) return 'approval';
}
function completeRuleDraft(row: PayrollRule | PayrollStandard) {
  const section = ruleReviewSection(row);
  if (!section || !canSubmitDraft(row)) return;
  redoDraft('rule', row);
  void revealRuleSection(section);
}
const employeeName = (id: string) => {
  const person = employees.value.find(person => person.id === id) ?? standards.value.find(row => row.employeeId === id)?.employee;
  return person ? `${person.name}${person.employeeNo ? ` · ${person.employeeNo}` : ''}` : '历史人员资料待核对';
};
const filterEmployees = computed(() => {
  const people = new Map(employees.value.map(person => [person.id, person]));
  for(const row of standards.value)if(row.employee && !people.has(row.employeeId))people.set(row.employeeId,{id:row.employeeId,name:row.employee.name,employeeNo:row.employee.employeeNo ?? ''});
  if(employeeFilter.value && !people.has(employeeFilter.value))people.set(employeeFilter.value,{id:employeeFilter.value,name:'历史人员资料待核对',employeeNo:''});
  return [...people.values()];
});
function emptyStandard(): PayrollStandardInput { return { subjectId: '', employeeId: '', effectiveFrom: '', fixedMonthly: null, performanceBase: null, performanceMode: null, evidence: '' }; }
function emptyRule(): PayrollRuleInput { return { subjectId: '', effectiveFrom: '', config: { fixedSalaryBasis: 'monthly_workdays', workCalendars: {}, monthlyUnits: {}, rounding: null, normalHourly: null, paidHourly: {}, overtime: { hourlyBase: null, weekday: null, restday: null, holiday: null }, approvalMode: 'approval_only', reviewers: [], approvers: [], cutoverMonth: null, performance: {} } }; }
function serialized() { return JSON.stringify({ standard: standard.value, rule: rule.value, mappings: mappings.value, attendanceMappings: attendanceMappings.value }); }
async function mayClose() {
  if (busy.value) return false;
  if (!open.value || serialized() === baseline) return true;
  try { await ElMessageBox.confirm('放弃尚未保存的修改？', '离开编辑', { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }); return true; } catch { return false; }
}
async function closeForm(value: boolean) { if (value || await mayClose()) { open.value = value; if (!value) { ++scopeSequence; scopeLoading.value = false; } } }
async function restoreForm() {
  if (busy.value || !open.value || !formDirty.value) return;
  try { await ElMessageBox.confirm('撤销本次尚未保存的修改，恢复打开编辑器时的内容。已保存的记录不受影响。', '恢复打开时内容', { confirmButtonText: '恢复内容', cancelButtonText: '继续填写' }); }
  catch { return; }
  const initial = JSON.parse(baseline) as { standard: PayrollStandardInput; rule: PayrollRuleInput; mappings: typeof mappings.value; attendanceMappings: AttendanceMappingDraft[] };
  standard.value = initial.standard; rule.value = initial.rule; mappings.value = initial.mappings; attendanceMappings.value = initial.attendanceMappings;
  formError.value = ''; Object.keys(fields).forEach(key => delete fields[key]);
}
function beforeCloseForm() { void closeForm(false); }
onBeforeRouteLeave(mayClose);
async function load() {
  const request = ++sequence;
  const subject = subjectId.value, period = month.value;
  monthSummary.value = undefined;
  previousRule.value = undefined;
  usage.value = undefined; usageError.value = '';
  standards.value = []; rules.value = []; employees.value = []; operators.value = []; cycles.value = []; releases.value = []; releaseError.value = ''; draftLinkError.value = '';
  if (!subject || !period) return;
  error.value = '';
  loading.value = true;
  try {
    const [s, r, people, summary, adoptionResult] = await Promise.all([
      payrollApi.standards(subject),
      payrollApi.rules(subject),
      payrollApi.employees(subject, period),
      payrollMonthlyApi.monthly(subject, period).catch(() => undefined),
      Promise.resolve().then(() => payrollApi.materialUsage(subject, period)).then(value => ({ value, error: '' }))
        .catch(async cause => ({ value: undefined, error: await payrollError(cause) })),
    ]);
    if (request !== sequence) return;
    standards.value = s; rules.value = r; employees.value = people;
    monthSummary.value = summary;
    usage.value = adoptionResult.value; usageError.value = adoptionResult.error;
    if ([...s, ...r].some(row => row.status === 'pending' && row.createdById === auth.user?.id)) {
      try {
        const applications = await payrollApi.parameterReleases(subject);
        if (request !== sequence) return;
        releases.value = applications;
      } catch (cause) {
        const message = await payrollError(cause);
        if (request !== sequence) return;
        releaseError.value = `审核申请读取失败：${message}`;
      }
    }
    if (has('payroll_edit')) {
      const [o, c] = await Promise.all([payrollApi.operators(subjectId.value), payrollApi.cycles(subjectId.value)]);
      if (request !== sequence) return;
      operators.value = o; cycles.value = c;
    }
    const priorMonth = previousPayrollMonth(period);
    if (priorMonth && shouldReadPreviousRule(adoptionResult.value, subject, period)
      && r.some(row => row.subjectId === subject && row.status === 'active' && parameterAppliesInMonth(row, priorMonth))) {
      const prior = await payrollApi.materialUsage(subject, priorMonth).catch(() => undefined);
      if (request !== sequence) return;
      const row = verifiedMonthlyRule(r, prior, subject, priorMonth);
      if (row) previousRule.value = { row, month: priorMonth };
    }
    resolveDraftLink();
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === sequence) error.value = message;
  }
  finally { if (request === sequence) loading.value = false; }
}
async function refresh() { const before = subjectId.value; await refreshAccess(); if (before === subjectId.value) await load(); }
watch([subjectId, month], () => { savedDraft.value = undefined; history.value = undefined; employeeFilter.value=''; resolvedDraftLink = ''; if (!open.value) void load(); });
onMounted(refresh);
function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)); }
function showHistory(row: unknown) { history.value = row as PayrollStandard | PayrollRule; }
function edit(type: 'standard' | 'rule', row?: unknown) {
  ++scopeSequence;
  activeRuleSection.value = 'scope';
  kind.value = type; formError.value = ''; savedDraft.value = undefined; redoSource.value = undefined; scopeLoadedFor.value = ''; scopePeople.value = []; Object.keys(fields).forEach(key => delete fields[key]);
  standard.value = type === 'standard' && row ? clone(row as PayrollStandard) : emptyStandard();
  rule.value = type === 'rule' && row ? clone(row as PayrollRule) : emptyRule();
  standard.value.subjectId = subjectId.value; rule.value.subjectId = subjectId.value;
  if(type === 'standard' && !row && employees.value.some(person => person.id === employeeFilter.value))standard.value.employeeId=employeeFilter.value;
  draftMonth.value = month.value;
  newRuleDraft.value = type === 'rule' && !row;
  prefill.value = undefined;
  if (newRuleDraft.value) {
    rule.value.effectiveFrom = ruleDraftDateCoverage(draftMonth.value).first ?? '';
    const approved = verifiedMonthlyRule(rules.value, currentUsage.value, subjectId.value, draftMonth.value);
    const source = approved ? { row: approved, month: draftMonth.value } : previousRule.value;
    if (source?.row.subjectId === subjectId.value && (approved || source.month === previousPayrollMonth(draftMonth.value))) {
      const { rule: initialized, ...details } = prefillRuleDraft(rule.value, source.row, source.month, draftMonth.value, operators.value, auth.user?.id);
      rule.value = initialized; prefill.value = details;
    }
    if (rule.value.config.approvalMode === 'approval_only' && !rule.value.config.approvers.length
      && auth.user?.id && eligibleApprovers.value.length === 1) {
      rule.value.config.approvers = [eligibleApprovers.value[0]!.id];
    }
  }
  for (const value of [standard.value, rule.value]) {
    value.effectiveFrom = value.effectiveFrom.slice(0, 10);
    value.effectiveTo = value.effectiveTo?.slice(0, 10);
  }
  rule.value.config.monthlyUnits ??= {};
  rule.value.config.workCalendars ??= {};
  mappings.value = Object.entries(rule.value.config.performance).map(([key, value]) => ({ ...clone(value), month: key }));
  attendanceMappings.value = Object.entries(rule.value.config.attendanceMappings ?? {}).map(([key, value]) => ({ key, type: value.type, overtimeKind: value.overtimeKind ?? '' }));
  Object.keys(manualPeople).forEach(key => delete manualPeople[key]);
  baseline = serialized(); open.value = true;
}
function redoDraft(type: 'standard' | 'rule', value: unknown) {
  const row = value as PayrollStandard | PayrollRule;
  if (busy.value || !canSubmitDraft(row) || ('config' in row ? 'rule' : 'standard') !== type) return;
  edit(type, row); redoSource.value = clone(row);
}
function resolveDraftLink() {
  if (typeof route.query.draftId !== 'string' || open.value || loading.value && !rules.value.length && !standards.value.length) return;
  const type = route.query.tab === 'rules' ? 'rule' : 'standard';
  const key = JSON.stringify([subjectId.value, month.value, type, route.query.draftId]);
  if (resolvedDraftLink === key) return;
  resolvedDraftLink = key;
  const row = (type === 'rule' ? rules.value : standards.value).find(item => item.id === route.query.draftId);
  if (!row || route.query.subjectId !== subjectId.value || !canSubmitDraft(row)) {
    draftLinkError.value = '该草稿当前不可重做，请在记录中核对状态和本人权限。';
    return;
  }
  tab.value = type === 'rule' ? 'rules' : 'standards';
  redoDraft(type, row);
  const { draftId: _, ...query } = route.query;
  void router.replace({ query });
}
watch(() => [route.query.draftId, route.query.tab], () => { if (!loading.value) resolveDraftLink(); });
function ownApplication(value: unknown) {
  const row = value as PayrollStandard | PayrollRule;
  return has('payroll_edit') && row.subjectId === subjectId.value ? ownPendingMaterialRelease(releases.value, row, auth.user?.id) : undefined;
}
async function openOwnApplication(value: unknown) {
  if (busy.value || open.value) return;
  const release = ownApplication(value);
  if (release) await router.push({ path: '/payroll/parameter-reviews', query: { subjectId: subjectId.value, month: month.value, releaseId: release.id } });
}
watch([open, kind, () => rule.value.effectiveFrom, () => rule.value.effectiveTo], () => {
  if (!open.value || kind.value !== 'rule') return;
  delete fields.effectiveFrom;
  delete fields.effectiveTo;
  void loadScopePeople();
});
async function loadScopePeople() {
  scopeError.value = ''; scopePeople.value = []; scopeLoadedFor.value = '';
  const requestKey = scopeRequestKey();
  const request = ++scopeSequence, subject = subjectId.value, period = draftMonth.value;
  const from = rule.value.effectiveFrom, to = rule.value.effectiveTo;
  if (dateCoverage.value.error || to && to < from || month.value !== period || subject !== rule.value.subjectId) {
    scopeLoading.value = false;
    return;
  }
  scopeLoading.value = true;
  const current = () => request === scopeSequence && open.value && kind.value === 'rule' && subject === subjectId.value && period === month.value && from === rule.value.effectiveFrom && to === rule.value.effectiveTo;
  try {
    const people = await payrollApi.employeeScopeCandidates(subject, period, { effectiveFrom: from || undefined, effectiveTo: to || undefined });
    if (!current()) return;
    scopePeople.value = people; scopeLoadedFor.value = requestKey;
    if (newRuleDraft.value && serialized() === baseline && !rule.value.config.employeeScope && hasOwnArchivePeople.value
      && !rules.value.some(row => row.subjectId === subject && ['active', 'pending'].includes(row.status)
        && hasScopeSelection(row.config.employeeScope))) {
      rule.value.config.employeeScope = ownArchiveScope(subject);
      baseline = serialized();
    }
  } catch (cause) { const message = await payrollError(cause); if (current()) scopeError.value = message; }
  finally { if (current()) scopeLoading.value = false; }
}
type EmployeeScope = NonNullable<PayrollRuleInput['config']['employeeScope']>;
function hasScopeSelection(scope?: EmployeeScope) {
  return Boolean(scope?.employeeIds.length || scope?.affiliationCompanyIds?.length || scope?.excludedEmployeeIds?.length);
}
function ownArchiveScope(id: string): EmployeeScope {
  return { employeeIds: [], affiliationCompanyIds: [id], evidenceRef: '' };
}
function isOwnArchiveScope(scope?: EmployeeScope) {
  return Boolean(scope?.affiliationCompanyIds?.length === 1 && scope.affiliationCompanyIds[0] === rule.value.subjectId
    && !scope.employeeIds.length && !scope.excludedEmployeeIds?.length);
}
function applyCompanyScope() {
  if (canApplyCompanyScope.value) updateEmployeeScope(ownArchiveScope(rule.value.subjectId));
}
function confirmCompanyScope() {
  const scope = rule.value.config.employeeScope;
  if (scope && canConfirmCompanyScope.value) updateEmployeeScope({ ...scope, evidenceRef: archiveScopeEvidence });
}
function updateEmployeeScope(value: NonNullable<PayrollRuleInput['config']['employeeScope']>) {
  rule.value.config.employeeScope = value.evidenceRef === archiveScopeEvidence && !isOwnArchiveScope(value)
    ? { ...value, evidenceRef: '' } : value;
  for (const key of Object.keys(fields)) if (key.startsWith('employeeScope.')) delete fields[key];
}
const scopeErrors = computed(() => Object.fromEntries(Object.entries(fields).filter(([key]) => key.startsWith('employeeScope.'))
  .map(([key, message]) => [key.slice('employeeScope.'.length), message])));
function addMapping() { mappings.value.push(newPerformanceMapping(mappings.value.some(mapping => mapping.month === month.value) ? '' : month.value)); }
const companyScope = computed(() => !!rule.value.config.employeeScope?.affiliationCompanyIds?.length);
function peopleKey(attributionMonth: string) {
  return JSON.stringify([subjectId.value, attributionMonth, companyScope.value ? [rule.value.effectiveFrom, rule.value.effectiveTo] : null]);
}
async function loadManualPeople(attributionMonth: string, retry = false) {
  if (!subjectId.value || !/^\d{4}-(0[1-9]|1[0-2])$/.test(attributionMonth)) return;
  const key = peopleKey(attributionMonth);
  if (!retry && manualPeople[key]) return;
  const state = reactive({ employees: [] as PayrollScopeCandidate[], loading: true, error: '' });
  manualPeople[key] = state;
  try {
    state.employees = companyScope.value
      ? await payrollApi.employeeScopeCandidates(subjectId.value, attributionMonth, { effectiveFrom: rule.value.effectiveFrom || undefined, effectiveTo: rule.value.effectiveTo || undefined })
      : await payrollApi.employees(subjectId.value, attributionMonth);
  }
  catch (cause) { state.error = await payrollError(cause); }
  finally { state.loading = false; }
}
function manualPeopleState(attributionMonth: string) {
  if (attributionMonth === month.value && rule.value.config.employeeScope) {
    return { employees: scopePeople.value.filter(person => isInPayrollScope(person, rule.value.config.employeeScope) && !person.unavailableReason),
      loading: scopeLoading.value || scopeLoadedFor.value !== scopeRequestKey(), error: scopeError.value };
  }
  const state = manualPeople[peopleKey(attributionMonth)];
  if (!state) return { employees: [], loading: true, error: '' };
  return companyScope.value ? { ...state, employees: state.employees.filter(person => !person.unavailableReason && isInPayrollScope(person, rule.value.config.employeeScope)) } : state;
}
function manualStructureConflicts(attributionMonth: string): Record<string, string> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(attributionMonth)) return {};
  const lastDay = new Date(Date.UTC(Number(attributionMonth.slice(0, 4)), Number(attributionMonth.slice(5)), 0)).toISOString().slice(0, 10);
  const first = rule.value.effectiveFrom > `${attributionMonth}-01` ? rule.value.effectiveFrom : `${attributionMonth}-01`;
  const last = rule.value.effectiveTo && rule.value.effectiveTo < lastDay ? rule.value.effectiveTo : lastDay;
  if (first > last) return {};
  if (currentUsage.value?.month !== attributionMonth) return {};
  const selectedIds = new Set(currentUsage.value.timelines.filter(row => row.kind === 'standard').flatMap(row => row.segments
    .filter(segment => segment.status === 'selected' && segment.from <= last && segment.to >= first).flatMap(segment => segment.parameterIds)));
  const modes = { included_fixed: '绩效已含在月薪，请清除人工绩效金额', included: '历史含薪结构不支持另填人工绩效', none: '该员工的工资标准不适用绩效，请清除人工绩效金额' };
  return Object.fromEntries(standards.value.filter(row => selectedIds.has(row.id)).flatMap(row => {
    const mode = row.performanceMode;
    return mode && mode !== 'additional' ? [[row.employeeId, modes[mode]]] : [];
  }));
}
watch(() => [subjectId.value, companyScope.value, rule.value.effectiveFrom, rule.value.effectiveTo,
  ...mappings.value.filter(mapping => mapping.sourceKind === 'manual').map(mapping => mapping.month)], () => {
  for (const mapping of mappings.value) if (mapping.sourceKind === 'manual') void loadManualPeople(mapping.month);
});
function mappingErrors(index: number) {
  const prefix = `performance.${index}.`;
  return Object.fromEntries(Object.entries(fields).filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key.slice(prefix.length), value]));
}
function clearMappingErrors(index: number) {
  Object.keys(fields).filter(key => key.startsWith(`performance.${index}.`)).forEach(key => delete fields[key]);
}
function updateMapping(index: number, value: PayrollPerformanceMapping) {
  mappings.value[index] = { ...value, month: mappings.value[index]!.month };
  clearMappingErrors(index);
}
function removeMapping(index: number) {
  mappings.value.splice(index, 1);
  Object.keys(fields).filter(key => key.startsWith('performance.')).forEach(key => delete fields[key]);
}
function setMissingPunchNoDeduction(enabled: boolean) {
  if (enabled) rule.value.config.missingPunch ??= { mode: 'no_deduction', evidenceRef: '' };
  else delete rule.value.config.missingPunch;
  delete fields['missingPunch.evidenceRef'];
}
async function save() {
  if (busy.value) return;
  Object.keys(fields).forEach(key => delete fields[key]); formError.value = '';
  const value = kind.value === 'standard' ? standard.value : rule.value;
  if (value.subjectId !== subjectId.value || draftMonth.value !== month.value) {
    formError.value = '发薪公司或归属月已切换，请关闭草稿并在目标月份重新打开';
    await showDraftError();
    return;
  }
  if (!value.effectiveFrom) fields.effectiveFrom = '请选择生效日期';
  if (value.effectiveTo && value.effectiveTo < value.effectiveFrom) fields.effectiveTo = '结束日期不能早于生效日期';
  if (kind.value === 'standard') {
    if (!standard.value.employeeId) fields.employeeId = '请选择员工';
    if (!standard.value.evidence.trim()) fields.evidence = '请填写确认依据';
    for (const key of ['fixedMonthly', 'performanceBase'] as const) {
      if (key === 'performanceBase' && standard.value.performanceMode === 'included_fixed') continue;
      const amount = standard.value[key];
      if (amount && !isDecimal(amount)) fields[key] = '请填写非负十进制金额';
    }
  } else {
    if (dateCoverage.value.error) {
      const { field, message } = dateCoverage.value.error;
      fields[field] = message;
      await revealRuleSection('validity', true);
      return;
    }
    const config = rule.value.config;
    if ((directApproval.value || prefill.value) && (!config.approvers.length || config.approvers.some(id => !id))) fields.approvers = '请选择最终审批人';
    if (auth.user?.id && config.approvers.includes(auth.user.id)) fields.approvers = '请选择另一位有权终审的人员';
    if (prefill.value && !directApproval.value && !config.reviewers.length) fields.approvers = '原复核路径已不可用，请核对后选用直接审批';
    if (config.missingPunch) {
      const evidence = config.missingPunch.evidenceRef.trim();
      if (!evidence || evidence.length > 200) fields['missingPunch.evidenceRef'] = '请填写缺卡不扣款的制度依据，最多 200 字';
    }
    const classification = attendanceMappingPayload(attendanceMappings.value);
    for (const [key, message] of Object.entries(classification.errors)) fields[`attendanceMappings.${key}`] = message;
    config.attendanceMappings = classification.value;
    if (!isLocalPreview || config.employeeScope) {
      if (scopeLoading.value || scopeError.value || scopeLoadedFor.value !== scopeRequestKey()) fields['employeeScope.employeeIds'] = '请先完成发薪人员读取与核对';
      else {
        for (const [key, message] of Object.entries(employeeScopeErrors(config.employeeScope, scopePeople.value.filter(person => !person.unavailableReason).map(person => person.id)))) fields[`employeeScope.${key}`] = message;
        if (companyScopeSuggested.value) fields['employeeScope.evidenceRef'] = '请核对发薪范围后确认，或填写对应依据';
      }
    }
    if (config.fixedSalaryBasis === 'monthly_workdays' && !calendarFilled.value) fields.calendar = '请填写日历来源编号、确认依据并选择应出勤日期';
    if (config.monthlyUnits[month.value] && !isDecimal(config.monthlyUnits[month.value])) fields.monthlyUnits = '请填写非负十进制计薪单位';
    const prices = { normalHourly: config.normalHourly, ...Object.fromEntries(Object.entries(config.paidHourly).map(([key, value]) => [`paidHourly.${key}`, value])), ...Object.fromEntries(Object.entries(config.overtime).map(([key, value]) => [`overtime.${key}`, value])) };
    for (const [key, value] of Object.entries(prices)) if (value && !isDecimal(value)) fields[key] = '请填写非负十进制数，未确认项请留空';
    for (const [key, value] of Object.entries(config.monthlyUnits)) if (value && !isDecimal(value)) fields.monthlyUnits = `${key} 计薪单位应为非负十进制数`;
    const seen = new Set<string>();
    for (const [index, mapping] of mappings.value.entries()) {
      const prefix = `performance.${index}.`;
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mapping.month) || seen.has(mapping.month)) fields[`${prefix}month`] = '请选择不重复的绩效归属月';
      seen.add(mapping.month);
      if (mapping.sourceKind === 'manual') {
        const people = manualPeopleState(mapping.month);
        if (!people || people.loading || people.error) fields[`${prefix}people`] = '请先完成本月人员核对，读取失败时可重新读取';
        for (const [key, message] of Object.entries(manualPerformanceErrors(mapping, people?.employees.map(person => person.id) ?? []))) fields[`${prefix}${key}`] = message;
        const conflicts = manualStructureConflicts(mapping.month);
        for (const [id, amount] of Object.entries(mapping.manualAmounts ?? {})) {
          if (amount.trim() && conflicts[id]) fields[`${prefix}manualAmounts.${id}`] = conflicts[id];
        }
        continue;
      }
      if (Object.values(mapping.coefficients).some(value => value && !isDecimal(value))) fields[`${prefix}coefficients`] = '绩效系数应为非负十进制数';
      if (config.fixedSalaryBasis === 'monthly_workdays') {
        if (!mapping.coefficientVersion?.trim()) fields[`${prefix}coefficientVersion`] = '请填写统一系数表版本';
        if (!mapping.evidenceRef?.trim()) fields[`${prefix}evidenceRef`] = '请填写系数确认依据';
        if (mapping.cycleIds.length !== 1 || !cycles.value.some(cycle => cycle.id === mapping.cycleIds[0] && cycle.type === 'monthly'
          && cycle.startDate?.slice(0, 7) === mapping.month && cycle.endDate?.slice(0, 7) === mapping.month)) fields[`${prefix}cycleIds`] = '请选择该归属月唯一的月度考核周期';
      }
    }
  }
  if (Object.keys(fields).length || formError.value) {
    if (kind.value === 'rule' && firstRuleIssue.value) await revealRuleSection(firstRuleIssue.value, true);
    else if (kind.value === 'standard') await revealStandardIssue();
    return;
  }
  busy.value = true;
  try {
    if (kind.value === 'standard') {
      const s = standard.value;
      savedDraft.value = { kind: 'standard', row: await payrollApi.createStandard({ subjectId: subjectId.value, employeeId: s.employeeId, effectiveFrom: s.effectiveFrom, effectiveTo: s.effectiveTo || undefined, fixedMonthly: s.fixedMonthly || null, performanceBase: s.performanceMode === 'included_fixed' ? null : s.performanceBase || null, performanceMode: s.performanceMode || null, evidence: s.evidence.trim() }, redoSource.value ? { replacesDraftId: redoSource.value.id, expectedVersion: redoSource.value.version } : undefined) };
    } else {
      const r = rule.value, config = clone(r.config);
      if (config.missingPunch) config.missingPunch.evidenceRef = config.missingPunch.evidenceRef.trim();
      config.normalHourly ||= null; config.cutoverMonth ||= null; config.rounding ||= null;
      config.monthlyUnits = Object.fromEntries(Object.entries(config.monthlyUnits).filter(([, value]) => value !== ''));
      if (config.fixedSalaryBasis === 'monthly_workdays' && config.workCalendars?.[draftMonth.value]) {
        config.monthlyUnits[draftMonth.value] = String(config.workCalendars[draftMonth.value]!.days.reduce((sum, day) => sum + Math.round(Number(day.units) * 10000), 0) / 10000);
      }
      config.paidHourly = Object.fromEntries(Object.entries(config.paidHourly).filter(([, value]) => value !== ''));
      for (const key of ['hourlyBase', 'weekday', 'restday', 'holiday'] as const) config.overtime[key] ||= null;
      config.performance = performanceMappingsPayload(mappings.value);
      savedDraft.value = { kind: 'rule', row: await payrollApi.createRule({ subjectId: subjectId.value, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo || undefined, config }, redoSource.value ? { replacesDraftId: redoSource.value.id, expectedVersion: redoSource.value.version } : undefined) };
    }
    open.value = false;
    if (savedDraft.value?.row && parameterAppliesInMonth(savedDraft.value.row, month.value)) versionRange.value = 'mine';
    await load();
  } catch (cause) {
    formError.value = await payrollError(cause);
    await showDraftError();
  }
  finally { busy.value = false; }
}
async function submit(type: 'standard' | 'rule', value: unknown) {
  const row = value as PayrollStandard | PayrollRule;
  const subject = subjectId.value, period = month.value;
  busy.value = true; error.value = '';
  let releaseId: string | undefined;
  try {
    releaseId = (await payrollApi.submitParameter(type, row.id, row.version)).id;
  }
  catch (cause) { error.value = await payrollError(cause); }
  finally { busy.value = false; }
  if (releaseId && subject === subjectId.value && period === month.value) {
    await router.push({ path: '/payroll/parameter-reviews', query: { subjectId: subject, month: period, releaseId } });
  }
}
</script>
<template>
  <BusinessListPage variant="record" :loading="loading">
    <template #filters>
      <div class="materials-header">
        <PayrollScope v-model:subject="subjectId" v-model:month="month" :subjects="subjects" :disabled="busy || open" return-to-current-company @refresh="refresh" />
      <el-tabs v-model="tab" class="materials-tabs">
          <el-tab-pane label="工资规则" name="rules" />
          <el-tab-pane label="工资标准" name="standards" />
        </el-tabs>
        <section class="materials-task" data-testid="payroll-material-task" aria-labelledby="materials-task-title">
          <h2 id="materials-task-title">{{ tab === 'rules' ? '公司计薪与发薪规则' : '个人工资标准与绩效' }}</h2>
          <template v-if="error">
            <el-alert :title="error" type="error" :closable="false" />
            <div><el-button :disabled="loading || busy || open" @click="refresh">重新读取</el-button></div>
          </template>
          <p v-else-if="loading || !subjectId" role="status">{{ loading ? '正在核对本月资料' : '请选择发薪公司' }}</p>
          <div v-else class="materials-task-content">
            <div class="materials-task-status" role="status" :data-ready="!currentSavedDraft && monthTask?.ready">
              <strong>{{ taskPresentation.title }}</strong>
              <p v-if="taskPresentation.detail">{{ taskPresentation.detail }}</p>
            </div>
            <div class="materials-task-actions">
              <el-button v-if="currentSavedDraft && ruleReviewSection(currentSavedDraft.row)" type="primary" :disabled="busy || open" @click="completeRuleDraft(currentSavedDraft.row)">补齐送审资料</el-button>
              <el-button v-else-if="currentSavedDraft" type="primary" :disabled="busy || open" @click="submit(currentSavedDraft.kind, currentSavedDraft.row)">提交主管审核</el-button>
              <el-button v-else-if="taskPresentation.action === 'mine'" type="primary" :disabled="busy || open" @click="showQueue('mine')">{{ mine.some(row => row.status === 'returned') ? '处理退回资料' : '查看待送审' }}</el-button>
              <el-button v-else-if="taskPresentation.action === 'waiting'" type="primary" :disabled="busy || open" @click="showQueue('waiting')">查看待审核</el-button>
              <template v-else-if="taskPresentation.action === 'roster'">
                <RouterLink class="el-button el-button--primary" :to="monthlyRosterTarget(subjectId, month)" target="_blank" rel="noopener noreferrer">核对发薪范围</RouterLink>
              </template>
              <el-button v-else-if="taskPresentation.action === 'create' && has('payroll_edit')" type="primary" :disabled="loading || busy || open" @click="edit('rule')">新增规则</el-button>
              <el-button v-else-if="taskPresentation.action === 'supplement' && has('payroll_edit')" type="primary" :disabled="busy || open" @click="edit('rule', ruleEvidence.source); revealRuleSection('calendar')">补本月日历</el-button>
              <el-button v-else-if="taskPresentation.action === 'inspect'" type="primary" @click="showUsage">查看适用情况</el-button>
              <el-button v-else-if="taskPresentation.action === 'standards'" type="primary" @click="tab = 'standards'; versionRange = 'published'">查看工资标准</el-button>
              <el-button v-else-if="taskPresentation.action === 'standard' && has('payroll_edit')" type="primary" :disabled="busy || open" @click="edit('standard')">新增工资标准</el-button>
              <el-button v-else-if="taskPresentation.action === 'reviewStandards'" type="primary" @click="showUsage">核对适用情况</el-button>
              <el-button v-else-if="taskPresentation.action === 'retry'" type="primary" :disabled="busy || open" @click="refresh">重新读取</el-button>
            </div>
            <dl v-if="waiting && taskPresentation.action !== 'waiting'" class="materials-queues">
              <div>
                <dt>待主管审核</dt>
                <dd><el-button link type="primary" @click="showQueue('waiting')">查看 {{ waiting }} 份</el-button></dd>
              </div>
            </dl>
          </div>
        </section>
      </div>
    </template>
    <template #feedback>
      <div class="materials-records" data-testid="payroll-material-records">
        <el-alert v-if="draftLinkError || releaseError" :title="draftLinkError || releaseError" type="warning" :closable="false" class="materials-record-alert" />
        <div class="materials-record-heading">
          <h2>{{ recordTitle }}</h2>
          <el-button v-if="showCreateInRecords" :icon="Plus" :disabled="loading || open || busy || !!error" @click="edit('standard')">新增工资标准</el-button>
          <el-button v-else-if="canChangeRule" :disabled="loading || open || busy || !!error" @click="changeRule">{{ taskPresentation.action === 'inspect' ? '补齐缺失日期' : '变更规则' }}</el-button>
        </div>
        <div class="version-filters">
          <el-segmented v-model="versionRange" :options="[{label:'本月已发布',value:'published'},{label:'待我送审',value:'mine'},{label:'待主管审核',value:'waiting'},{label:'全部记录',value:'all'}]" />
          <el-select v-if="tab==='standards'" v-model="employeeFilter" aria-label="工资标准员工" placeholder="全部员工" filterable clearable><el-option v-for="person in filterEmployees" :key="person.id" :value="person.id" :label="`${person.name} ${person.employeeNo ?? ''}`" /></el-select>
        </div>
        <details ref="usagePanel" class="materials-usage" data-testid="payroll-material-usage" :open="usageExpanded" @toggle="usageExpanded = ($event.target as HTMLDetailsElement).open">
          <summary>本月适用版本 <span>{{ usageLabel }}</span></summary>
          <p class="revision-note">按当前已审资料推算本月适用。已核算工资实际采用的版本，请以对应工资计算记录中的冻结依据为准。</p>
          <p v-if="usageError" role="alert">本月适用情况读取失败：{{ usageError }}</p>
          <template v-else-if="currentUsage">
            <div v-for="(timeline, index) in usageTimelines" :key="index" class="usage-timeline">
              <strong>{{ timeline.kind === 'rule' ? '公司工资规则' : employeeName(timeline.employeeId!) }}</strong>
              <p v-if="timeline.issue" role="alert">{{ timeline.issue }}</p>
              <div v-for="segment in timeline.segments" :key="segment.from" class="usage-segment" :data-status="segment.status">
                <span>{{ segment.from }} 至 {{ segment.to }}</span><span>{{ segmentVersions(segment) }}</span><span>{{ usageStatus(segment.status) }}</span>
              </div>
              <p v-if="!timeline.segments.length">本月暂无可核实的有效任职日期。</p>
            </div>
            <p v-if="!usageTimelines.length">本月暂无可显示的适用区段，请先核对发薪名单和已审资料。</p>
          </template>
          <p v-else>适用情况待核实，请刷新重试。</p>
        </details>
      </div>
    </template>
    <template #desktop-list>
      <el-table :data="rows" height="100%" :empty-text="emptyText">
        <el-table-column v-if="tab === 'standards'" label="员工" min-width="140"><template #default="{ row }">{{ employeeName(row.employeeId) }}</template></el-table-column>
        <el-table-column label="状态" width="116"><template #default="{ row }"><el-tag class="material-record-status" :type="parameterTone(row.status)" size="small">{{ parameterStatus(row.status) }}</el-tag></template></el-table-column>
        <el-table-column label="生效期间" min-width="210"><template #default="{ row }">{{ row.effectiveFrom.slice(0, 10) }} 至 {{ row.effectiveTo?.slice(0, 10) || '长期' }}</template></el-table-column>
        <el-table-column v-if="tab === 'standards'" label="月标准" min-width="120"><template #default="{ row }">{{ row.fixedMonthly ?? '待配置' }}</template></el-table-column>
        <el-table-column label="修订版本" width="100"><template #default="{ row }">第 {{ row.version }} 版</template></el-table-column>
        <el-table-column label="本月适用" min-width="128"><template #default="{ row }"><el-tag :type="adoption(row).tone" size="small">{{ adoption(row).label }}</el-tag></template></el-table-column>
        <el-table-column label="操作" min-width="250" fixed="right"><template #default="{ row }">
          <el-button link type="primary" @click="showHistory(row)">查看依据</el-button>
          <template v-if="canSubmitDraft(row as PayrollStandard | PayrollRule)">
            <template v-if="row.status === 'returned'">
              <el-button link type="primary" :disabled="busy" @click="redoDraft(tab === 'standards' ? 'standard' : 'rule', row)">修改退回资料</el-button>
              <el-dropdown v-if="!ruleReviewSection(row as PayrollStandard | PayrollRule)" :disabled="busy" @command="submit(tab === 'standards' ? 'standard' : 'rule', row)">
                <el-button link>更多</el-button><template #dropdown><el-dropdown-menu><el-dropdown-item command="submit">提交主管审核</el-dropdown-item></el-dropdown-menu></template>
              </el-dropdown>
            </template>
            <el-button v-else-if="ruleReviewSection(row as PayrollStandard | PayrollRule)" link type="primary" :disabled="busy" @click="completeRuleDraft(row as PayrollStandard | PayrollRule)">补齐送审资料</el-button>
            <template v-else>
              <el-button link type="primary" :disabled="busy" @click="submit(tab === 'standards' ? 'standard' : 'rule', row)">提交主管审核</el-button>
              <el-dropdown :disabled="busy" @command="redoDraft(tab === 'standards' ? 'standard' : 'rule', row)">
                <el-button link>更多</el-button><template #dropdown><el-dropdown-menu><el-dropdown-item command="edit">修改草稿</el-dropdown-item></el-dropdown-menu></template>
              </el-dropdown>
            </template>
          </template>
          <el-button v-else-if="ownApplication(row)" link type="primary" :disabled="busy" @click="openOwnApplication(row)">查看待审申请</el-button>
          <el-button v-else-if="has('payroll_edit')" link type="primary" :disabled="busy" @click="edit(tab === 'standards' ? 'standard' : 'rule', row)">复制草稿</el-button>
        </template></el-table-column>
      </el-table>
    </template>
    <template #mobile-list>
      <MobileResultCard v-for="row in rows" :key="row.id"><template #title>{{ 'employeeId' in row ? employeeName(row.employeeId) : '工资规则' }} · 第 {{ row.version }} 版</template><template #status><el-tag class="material-record-status" :type="parameterTone(row.status)" size="small">{{ parameterStatus(row.status) }}</el-tag></template><div>生效期间：{{ row.effectiveFrom.slice(0, 10) }} 至 {{ row.effectiveTo?.slice(0, 10) || '长期' }}</div><div>本月适用：<el-tag :type="adoption(row).tone" size="small">{{ adoption(row).label }}</el-tag></div><div v-if="'fixedMonthly' in row">月标准：{{ row.fixedMonthly ?? '待配置' }}</div><template #actions>
        <el-button link type="primary" @click="showHistory(row)">查看依据</el-button>
        <template v-if="canSubmitDraft(row)">
          <template v-if="row.status === 'returned'">
            <el-button link type="primary" :disabled="busy" @click="redoDraft(tab === 'standards' ? 'standard' : 'rule', row)">修改退回资料</el-button>
            <el-dropdown v-if="!ruleReviewSection(row)" :disabled="busy" @command="submit(tab === 'standards' ? 'standard' : 'rule', row)">
              <el-button link>更多</el-button><template #dropdown><el-dropdown-menu><el-dropdown-item command="submit">提交主管审核</el-dropdown-item></el-dropdown-menu></template>
            </el-dropdown>
          </template>
          <el-button v-else-if="ruleReviewSection(row)" link type="primary" :disabled="busy" @click="completeRuleDraft(row)">补齐送审资料</el-button>
          <template v-else>
            <el-button link type="primary" :disabled="busy" @click="submit(tab === 'standards' ? 'standard' : 'rule', row)">提交主管审核</el-button>
            <el-dropdown :disabled="busy" @command="redoDraft(tab === 'standards' ? 'standard' : 'rule', row)">
              <el-button link>更多</el-button><template #dropdown><el-dropdown-menu><el-dropdown-item command="edit">修改草稿</el-dropdown-item></el-dropdown-menu></template>
            </el-dropdown>
          </template>
        </template>
        <el-button v-else-if="ownApplication(row)" link type="primary" :disabled="busy" @click="openOwnApplication(row)">查看待审申请</el-button>
        <el-button v-else-if="has('payroll_edit')" link type="primary" :disabled="busy" @click="edit(tab === 'standards' ? 'standard' : 'rule', row)">复制草稿</el-button>
      </template></MobileResultCard>
      <el-empty v-if="!rows.length" :description="emptyText" />
    </template>
    <template #detail>
      <BusinessDetailDrawer :model-value="open" :title="redoSource ? (kind === 'standard' ? '重做工资标准' : '重做工资规则') : (kind === 'standard' ? '工资标准草稿' : '工资规则草稿')" variant="wide" :saving="busy" :before-close="beforeCloseForm" @update:model-value="closeForm">
        <div v-if="open" class="material-draft-context">
          <strong>{{ subjects.find(subject => subject.id === subjectId)?.name }} · {{ draftMonth }}</strong>
          <p>{{ redoSource ? '新草稿保存后替换原草稿。' : kind === 'rule' ? '公司发薪范围、日历、计薪口径及审批适用于生效期间。须主管审核发布。' : '仅适用于所选员工及生效期间。须主管审核发布。' }}</p>
        </div>
        <div v-if="open && newRuleDraft" class="rule-prefill-note" data-testid="payroll-rule-prefill" role="status">
          <template v-if="prefill">
            <strong>已带入 {{ prefill.month }} 已审核规则（第 {{ prefill.version }} 版）的计薪口径</strong>
          </template>
          <span v-else>已带入建议生效日期，请按实际适用期间核对。</span>
        </div>
        <p class="form-note" data-testid="payroll-draft-requirements">{{ kind === 'standard' ? '带 * 项为保存草稿必填。月薪金额和绩效工资结构可先留空，算薪前须核实并审核发布。' : '带 * 项为保存草稿必填。标明“送审前填写”的项目可存草稿后再补。' }}</p>
        <el-form label-position="top">
          <el-alert v-if="formError" id="payroll-draft-error" :title="formError" type="error" :closable="false" class="form-feedback" />
          <div v-else-if="kind === 'rule' && firstRuleIssue" class="rule-validation-feedback" role="alert">
            <span>请核对{{ failedRuleSections.map(section => ruleSectionLabels[section]).join('、') }}。</span>
            <el-button link type="primary" @click="revealRuleSection(firstRuleIssue!, true)">查看第一处</el-button>
          </div>
          <section v-if="kind === 'standard'" id="payroll-standard-form">
            <div class="form-grid">
              <el-form-item label="生效日期" required :error="fields.effectiveFrom"><el-date-picker v-model="standard.effectiveFrom" type="date" value-format="YYYY-MM-DD" @change="delete fields.effectiveFrom" /></el-form-item>
              <el-form-item label="结束日期" :error="fields.effectiveTo"><el-date-picker v-model="standard.effectiveTo" type="date" value-format="YYYY-MM-DD" clearable placeholder="长期有效" @change="delete fields.effectiveTo" /></el-form-item>
            </div>
            <p v-if="!isLocalPreview && !employees.length" class="form-note" role="status">本月暂无已审核发薪人员。请先提交工资规则中的名单，由直属主管审核发布后再录个人标准。</p>
            <el-form-item label="员工" required :error="fields.employeeId"><el-select v-model="standard.employeeId" filterable @change="delete fields.employeeId"><el-option v-for="person in employees" :key="person.id" :value="person.id" :label="`${person.name} ${person.employeeNo}`" /></el-select></el-form-item>
            <el-form-item label="绩效工资结构">
              <el-select v-model="standard.performanceMode" clearable>
                <el-option label="含在月薪" value="included_fixed" />
                <el-option label="另计" value="additional" />
                <el-option label="不适用" value="none" />
                <el-option v-if="standard.performanceMode === 'included'" label="含薪（历史配置）" value="included" />
              </el-select>
            </el-form-item>
            <p class="form-note">绩效工资结构与固定月标准须在算薪前核实；选择“另计”后，人工绩效金额在公司工资规则中按月填写。</p>
            <div class="form-grid">
              <el-form-item :label="standard.performanceMode === 'included_fixed' ? '固定月标准（已含绩效）' : '固定月标准'" :error="fields.fixedMonthly">
                <el-input v-model="standard.fixedMonthly" inputmode="decimal" placeholder="未确认" @input="delete fields.fixedMonthly" />
              </el-form-item>
              <el-form-item v-if="standard.performanceMode !== 'included_fixed'" label="个人绩效基数（自动关联时使用）" :error="fields.performanceBase">
                <el-input v-model="standard.performanceBase" inputmode="decimal" placeholder="人工填写绩效金额时可留空" @input="delete fields.performanceBase" />
              </el-form-item>
            </div>
            <el-form-item label="确认依据" required :error="fields.evidence"><el-input v-model="standard.evidence" type="textarea" :rows="3" maxlength="500" @input="delete fields.evidence" /></el-form-item>
          </section>
          <div v-else class="rule-sections" role="group" aria-label="工资规则填写分区">
            <PayrollRuleSection section-id="payroll-rule-validity" :title="ruleSectionLabels.validity" :detail="ruleValiditySummary"
              :expanded="activeRuleSection === 'validity'" :has-error="failedRuleSections.includes('validity')" @toggle="toggleRuleSection('validity')">
              <section data-testid="payroll-rule-validity" class="rule-validity">
                <h4>公司算薪规则</h4>
                <p>结束日期留空会持续适用，直到新版生效。没有有效规则的日期会提示缺规则。</p>
              </section>
              <div class="form-grid">
                <el-form-item label="生效日期" required :error="fields.effectiveFrom"><el-date-picker v-model="rule.effectiveFrom" type="date" value-format="YYYY-MM-DD" /></el-form-item>
                <el-form-item label="结束日期" :error="fields.effectiveTo"><el-date-picker v-model="rule.effectiveTo" type="date" value-format="YYYY-MM-DD" clearable /></el-form-item>
              </div>
              <p v-if="dateCoverage.partial" class="form-note rule-date-warning" role="status">
                此规则只覆盖 {{ draftMonth }} 的部分日期。其他日期仍需有适用规则。
              </p>
            </PayrollRuleSection>
            <PayrollRuleSection section-id="payroll-rule-scope" :title="ruleSectionLabels.scope" :detail="ruleScopeSummary"
              :expanded="activeRuleSection === 'scope'" :has-error="failedRuleSections.includes('scope')" @toggle="toggleRuleSection('scope')">
              <PayrollEmployeeScopeEditor :model-value="rule.config.employeeScope" :employees="scopePeople" :loading="scopeLoading" :load-error="scopeError" :errors="scopeErrors"
                :payer-id="rule.subjectId" :payer-name="subjects.find(item => item.id === rule.subjectId)?.name" :month="draftMonth"
                :candidates-loaded="scopeCandidatesReady"
                :can-apply-company-scope="canApplyCompanyScope" :can-confirm-company-scope="canConfirmCompanyScope" :company-scope-suggested="companyScopeSuggested"
                @apply-company-scope="applyCompanyScope" @confirm-company-scope="confirmCompanyScope"
                @retry="loadScopePeople" @update:model-value="updateEmployeeScope" />
            </PayrollRuleSection>
            <PayrollRuleSection section-id="payroll-rule-calendar" :title="ruleSectionLabels.calendar" :detail="ruleCalendarSummary"
              :expanded="activeRuleSection === 'calendar'" :has-error="failedRuleSections.includes('calendar')" @toggle="toggleRuleSection('calendar')">
              <p v-if="rule.config.fixedSalaryBasis === 'monthly_workdays'" class="form-note">固定工资按当月应出勤工作日折算。</p>
              <div v-else class="form-grid">
                <el-form-item label="固定工资折算"><el-select v-model="rule.config.fixedSalaryBasis"><el-option label="按当月应出勤工作日" value="monthly_workdays" /></el-select></el-form-item>
                <el-form-item :label="`${draftMonth} 计薪单位`" :error="fields.monthlyUnits"><el-input v-model="rule.config.monthlyUnits[draftMonth]" inputmode="decimal" placeholder="未确认" /></el-form-item>
              </div>
              <PayrollWorkCalendarEditor v-if="rule.config.fixedSalaryBasis === 'monthly_workdays'" v-model="rule.config.workCalendars![draftMonth]" :month="draftMonth" :error="fields.calendar" @update:model-value="fields.calendar = ''" />
              <el-alert v-if="fields.monthlyUnits && rule.config.fixedSalaryBasis === 'monthly_workdays'" :title="fields.monthlyUnits" type="error" :closable="false" />
              <el-form-item label="舍入规则">
                <el-select v-model="rule.config.rounding" clearable placeholder="送审前填写"><el-option label="按员工工资项汇总后四舍五入到分" value="item_half_up" /></el-select>
              </el-form-item>
            </PayrollRuleSection>
            <PayrollRuleSection section-id="payroll-rule-approval" :title="ruleSectionLabels.approval" :detail="ruleApprovalSummary"
              :expanded="activeRuleSection === 'approval'" :has-error="failedRuleSections.includes('approval')" @toggle="toggleRuleSection('approval')">
              <p v-if="directApproval" class="form-note">工资批次由指定人员直接终审。多人按选择顺序办理。</p>
              <p v-else class="form-note">原规则：先复核后审批。复核人：{{ legacyReviewerNames }} <el-button link type="primary" @click="useDirectApproval">改为直接审批</el-button></p>
              <div class="form-grid">
                <el-form-item label="最终审批人" :required="directApproval" :error="fields.approvers">
                  <el-select v-model="rule.config.approvers" aria-label="最终审批人" multiple filterable placeholder="请选择有权终审的其他人员"
                    @change="delete fields.approvers">
                    <el-option v-for="person in approverOptions" :key="person.id" :value="person.id" :label="person.name" :disabled="person.id === auth.user?.id" />
                  </el-select>
                </el-form-item>
                <el-form-item label="正式启用月份">
                  <el-date-picker v-model="rule.config.cutoverMonth" type="month" value-format="YYYY-MM" clearable placeholder="送审前填写" />
                </el-form-item>
              </div>
              <p class="form-note">正式启用月份指首个正式核算的工资归属月，启用须通过首月签收。</p>
            </PayrollRuleSection>
            <h3 class="rule-extra-label">按需设置</h3>
            <PayrollRuleSection section-id="payroll-rule-pricing" :title="ruleSectionLabels.pricing" :detail="rulePricingSummary"
              :expanded="activeRuleSection === 'pricing'" :has-error="failedRuleSections.includes('pricing')" @toggle="toggleRuleSection('pricing')">
            <p class="form-note">按适用制度填写。未确认项可先留空；实际出现对应假勤或加班时，系统会检查是否具备核算口径。</p>
            <el-form-item label="正常工资小时单价" :error="fields.normalHourly"><el-input v-model="rule.config.normalHourly" inputmode="decimal" placeholder="未确认" /></el-form-item>
            <h3>假勤小时待遇</h3><div class="form-grid"><el-form-item v-for="(label, key) in ({ unpaid_leave: '事假', sick_leave: '病假', absence: '确认旷工', late: '迟到时段小时待遇', early: '早退时段小时待遇' } as const)" :key="key" :label="label" :error="fields[`paidHourly.${key}`]"><el-input v-model="rule.config.paidHourly[key]" inputmode="decimal" placeholder="未确认" /></el-form-item></div>
            <el-form-item label="缺卡计薪口径">
              <el-checkbox :model-value="!!rule.config.missingPunch" @change="setMissingPunchNoDeduction($event === true)">
                经批准的制度允许缺卡不扣款
              </el-checkbox>
            </el-form-item>
            <el-form-item v-if="rule.config.missingPunch" label="缺卡不扣款制度依据" :error="fields['missingPunch.evidenceRef']">
              <el-input v-model="rule.config.missingPunch.evidenceRef" maxlength="200" />
            </el-form-item>
            <PayrollAttendanceMappingsEditor v-model="attendanceMappings" :errors="attendanceMappingErrors" />
            <h3>加班</h3><div class="form-grid"><el-form-item v-for="(label, key) in ({ hourlyBase: '小时基数', weekday: '工作日倍率', restday: '休息日倍率', holiday: '节假日倍率' } as const)" :key="key" :label="label" :error="fields[`overtime.${key}`]"><el-input v-model="rule.config.overtime[key]" inputmode="decimal" placeholder="未确认" /></el-form-item></div>
            </PayrollRuleSection>
            <PayrollRuleSection section-id="payroll-rule-performance" :title="ruleSectionLabels.performance"
              :detail="mappings.length ? `已填写 ${mappings.length} 个归属月` : '绩效另计时填写'"
              :expanded="activeRuleSection === 'performance'" :has-error="failedRuleSections.includes('performance')" @toggle="toggleRuleSection('performance')">
            <p class="form-note">仅工资标准选择“另计”的人员填写人工绩效金额。“含在月薪”或“不适用”的人员不重复填写。</p>
            <section v-for="(mapping, index) in mappings" :key="index" class="mapping-row">
              <div class="form-grid"><el-form-item label="归属月" :error="fields[`performance.${index}.month`]"><el-date-picker v-model="mapping.month" type="month" value-format="YYYY-MM" @update:model-value="clearMappingErrors(index)" /></el-form-item><el-form-item label="来源类型"><el-select v-model="mapping.sourceKind" clearable @update:model-value="clearMappingErrors(index)"><el-option label="HR填写金额" value="manual" /><el-option label="正式公示结果" value="official" /><el-option label="虚构验收来源" value="fictional" /></el-select></el-form-item></div>
              <PayrollManualPerformanceEditor v-if="mapping.sourceKind === 'manual'" :model-value="mapping" :month="mapping.month"
                :employees="manualPeopleState(mapping.month).employees" :loading="manualPeopleState(mapping.month).loading"
                :load-error="manualPeopleState(mapping.month).error" :errors="mappingErrors(index)" :structure-conflicts="manualStructureConflicts(mapping.month)"
                @retry="mapping.month === month && rule.config.employeeScope ? loadScopePeople() : loadManualPeople(mapping.month, true)" @update:model-value="updateMapping(index, $event)" />
              <template v-else>
                <el-form-item label="绩效周期" :error="fields[`performance.${index}.cycleIds`]"><el-select v-model="mapping.cycleIds" multiple filterable><el-option v-for="cycle in cycles" :key="cycle.id" :value="cycle.id" :label="cycle.name" :disabled="rule.config.fixedSalaryBasis === 'monthly_workdays' && (cycle.type !== 'monthly' || cycle.startDate?.slice(0, 7) !== mapping.month || cycle.endDate?.slice(0, 7) !== mapping.month)" /></el-select></el-form-item>
                <div class="form-grid"><el-form-item label="统一系数表版本" :error="fields[`performance.${index}.coefficientVersion`]"><el-input v-model="mapping.coefficientVersion" maxlength="200" /></el-form-item><el-form-item label="系数确认依据" :error="fields[`performance.${index}.evidenceRef`]"><el-input v-model="mapping.evidenceRef" maxlength="200" /></el-form-item></div>
                <div class="coefficient-grid"><el-form-item v-for="grade in (['A','B','C','D'] as const)" :key="grade" :label="`${grade} 等系数`" :error="fields[`performance.${index}.coefficients`]"><el-input v-model="mapping.coefficients[grade]" inputmode="decimal" placeholder="未确认" /></el-form-item></div>
              </template>
              <div class="mapping-actions"><el-tooltip content="删除归属月"><el-button :icon="Delete" aria-label="删除归属月" @click="removeMapping(index)" /></el-tooltip></div>
            </section>
            <el-button :icon="Plus" @click="addMapping">添加绩效归属月</el-button>
            </PayrollRuleSection>
          </div>
        </el-form>
        <template #footer>
          <el-button :disabled="busy" @click="closeForm(false)">取消</el-button>
          <el-button v-if="formDirty" :disabled="busy" @click="restoreForm">撤销填写</el-button>
          <el-button type="primary" :loading="busy" @click="save">保存草稿</el-button>
        </template>
      </BusinessDetailDrawer>
      <BusinessDetailDrawer :model-value="!!history" title="版本依据" @update:model-value="history = undefined">
        <div v-if="history" class="material-draft-context">
          <strong>第 {{ history.version }} 版</strong>
          <el-tag class="material-record-status" :type="parameterTone(history.status)" size="small">{{ parameterStatus(history.status) }}</el-tag>
        </div>
        <section v-if="history" class="history-usage">
          <h3>本月适用情况 · {{ month }}</h3>
          <el-tag :type="adoption(history).tone">{{ adoption(history).label }}</el-tag>
          <p>{{ adoption(history).detail }}</p>
          <p v-for="range in adoption(history).ranges" :key="range.from">{{ range.from }} 至 {{ range.to }}</p>
          <p class="form-note">此处按当前资料推算；原批次的实际采用依据以工资计算记录为准。</p>
        </section>
        <PayrollParameterComparison v-if="historyPresentation" :release="historyPresentation" current-only />
        <details><summary>高级追溯 · 完整版本</summary><pre>{{ JSON.stringify(history, null, 2) }}</pre></details>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>
<style scoped>
.rule-prefill-note { background: var(--el-color-primary-light-9); border-radius: 6px; color: var(--el-text-color-primary); padding: 10px 12px; margin-bottom: 12px; line-height: 1.5; }
.rule-prefill-note p { margin: 4px 0 0; }
.rule-validity { margin-bottom: 12px; }
.rule-validity h4 { margin: 6px 0; font-size: 14px; }
.rule-validity p { margin: 4px 0; color: var(--el-text-color-regular); line-height: 1.5; }
.rule-date-warning { color: var(--el-color-warning-dark-2); }
.materials-header { display: grid; gap: 12px; padding: 14px 16px; min-width: 0; }
.materials-tabs { min-width: 0; }
.materials-tabs :deep(.el-tabs__header) { margin-bottom: 0; }
.materials-task {
  display: grid;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-light);
  font-size: 13px;
}
h2 { margin: 0; font-size: 15px; line-height: 24px; }
.materials-task > p { margin: 0; color: var(--el-text-color-regular); }
.materials-task-content { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 16px; }
.materials-task-status { flex: 1 1 220px; min-width: 0; }
.materials-task-status strong { overflow-wrap: anywhere; }
.materials-task-status[data-ready="true"] strong { color: #1b5938; }
.materials-task-status p, .material-draft-context p { margin: 4px 0 0; color: var(--el-text-color-regular); line-height: 1.5; }
.materials-task-actions:empty { display: none; }
.materials-queues { display: flex; flex-wrap: wrap; gap: 8px 14px; margin: 0; }
.materials-queues div { display: flex; align-items: center; gap: 6px; }
.materials-queues dt { color: var(--el-text-color-regular); }
.materials-queues dd { margin: 0; font-variant-numeric: tabular-nums; }
.materials-records { padding: 12px 16px 10px; border-bottom: 1px solid var(--el-border-color-lighter); }
.materials-record-alert { margin-bottom: 8px; }
.materials-record-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; margin-bottom: 8px; }
.material-record-status { --el-tag-text-color: var(--el-text-color-regular); }
.material-record-status.el-tag--success { --el-tag-text-color: #1b5938; }
.material-record-status.el-tag--warning { --el-tag-text-color: #754313; }
.material-record-status.el-tag--danger { --el-tag-text-color: #8b3632; }
.material-draft-context { margin-bottom: 14px; padding: 10px 12px; background: var(--el-fill-color-light); border-radius: 6px; font-size: 13px; }
.material-draft-context .el-tag { margin-inline-start: 8px; }
.form-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 0 16px; }
.version-filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; min-width: 0; }
.version-filters :deep(.el-select) { width: 220px; max-width: 100%; }
.coefficient-grid { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 12px; align-items: center; }
.mapping-actions { display: flex; justify-content: flex-end; margin-bottom: 14px; }
.form-grid :deep(.el-date-editor), .form-grid :deep(.el-select) { width: 100%; }
h3 { font-size: 15px; margin: 22px 0 14px; }
.mapping-row { border-top: 1px solid var(--el-border-color-lighter); padding-top: 14px; }
.form-feedback { margin-top: 16px; }
.revision-note { margin: 8px 0 0; color: var(--el-text-color-regular); font-size: 12px; line-height: 1.6; }
.materials-usage { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--el-border-color-lighter); font-size: 13px; }
.materials-usage summary { cursor: pointer; color: var(--el-text-color-primary); line-height: 28px; }
.materials-usage summary span { margin-inline-start: 10px; color: var(--el-text-color-regular); }
.materials-usage p, .history-usage p { line-height: 1.6; overflow-wrap: anywhere; }
.usage-timeline { margin-top: 10px; }
.usage-segment { display: grid; grid-template-columns: minmax(215px,1fr) minmax(100px,1fr) minmax(90px,auto); gap: 6px 14px; padding: 7px 0; border-bottom: 1px solid var(--el-border-color-lighter); overflow-wrap: anywhere; }
.usage-segment[data-status="conflict"], .usage-segment[data-status="invalid"] { color: var(--el-color-danger-dark-2); }
.usage-segment[data-status="unverified"], .usage-segment[data-status="missing"] { color: var(--el-color-warning-dark-2); }
.rule-sections { display: grid; gap: 8px; min-width: 0; }
.rule-extra-label { font-size: 13px; color: var(--el-text-color-secondary); margin: 9px 0 0; font-weight: 600; }
.rule-validation-feedback { display: flex; align-items: center; gap: 6px 12px; flex-wrap: wrap; padding: 8px 12px; margin-bottom: 10px; background: var(--el-color-danger-light-9); color: var(--el-color-danger-dark-2); border-radius: 6px; font-size: 13px; }
.form-note {font-size:13px;color:var(--el-text-color-secondary);line-height:1.6;overflow-wrap:anywhere;}
:deep(.el-form-item__error) {position:static;line-height:1.5;overflow-wrap:anywhere;}
:deep(.el-form-item__label) {height:auto;line-height:1.5;overflow-wrap:anywhere;}
pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
@media(max-width:768px) {
  .materials-header, .materials-records { padding: 12px; }
  .materials-task-content { align-items: flex-start; flex-direction: column; }
  .materials-task-status { flex-basis: auto; }
  .materials-queues .el-button, .materials-task-actions .el-button, .materials-record-heading .el-button { min-height: 44px; }
  .version-filters :deep(.el-segmented) { width: 100%; min-height: 44px; font-size: 12px; }
  .version-filters :deep(.el-segmented__item) { min-width: 0; padding-inline: 5px; }
  .version-filters :deep(.el-segmented__item-label) { white-space: normal; }
  .form-grid { grid-template-columns: minmax(0,1fr); }
  .coefficient-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .usage-segment { grid-template-columns: minmax(0,1fr); gap: 2px; }
}
</style>
