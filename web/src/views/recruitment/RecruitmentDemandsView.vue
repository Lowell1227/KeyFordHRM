<script setup lang="ts">
import ConfigurationLink from '@/components/common/ConfigurationLink.vue';
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Plus, Refresh } from '@element-plus/icons-vue';
import { ElMessageBox } from 'element-plus';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import QueryFilterPanel from '@/components/common/QueryFilterPanel.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import RecruitmentDemandSeats from './components/RecruitmentDemandSeats.vue';
import RecruitmentDemandHistory from './components/RecruitmentDemandHistory.vue';
import RecruitmentDemandRename from './components/RecruitmentDemandRename.vue';
import RecruitmentDemandMerge from './components/RecruitmentDemandMerge.vue';
import { demandName, isMappableDemand } from './demand-presentation';
import RecruitmentDemandApplications from './components/RecruitmentDemandApplications.vue';
import RecruitmentDemandLifecycle from './components/RecruitmentDemandLifecycle.vue';
import RecruitmentChannelAnalysis from './components/RecruitmentChannelAnalysis.vue';
import RecruitmentPostingsPanel from './components/RecruitmentPostingsPanel.vue';
import { describeDemandSeats } from './demand-seat-presentation';
import { usePagination } from '@/composables/usePagination';
import { recruitmentDemandsApi } from '@/api/recruitment-demands.api';
import { useAuthStore } from '@/stores/auth.store';
import { useTalentPermissions } from '../talent/useTalentPermissions';
import { useRecruitmentLeaveGuard } from '../talent/useRecruitmentLeaveGuard';
import type { RecruitmentDemandDirectories, RecruitmentDemandLocalAction, RecruitmentDemandLocalCreate, RecruitmentDemandSourceState, RecruitmentDemandStatus, RecruitmentDemandTrackingState, RecruitmentDemandView } from '@/types/recruitment-demand.types';
import { DEMAND_SOURCE_LABELS, DEMAND_TRACKING_LABELS, LOCAL_DEMAND_ACTION_LABELS, demandDepartmentLabel, demandDetailIssues, demandErrorMessage, demandHeadcountLabel, demandNextStep, demandOriginLabel, demandPositionLabel, demandStateLabel, demandTrackingLabel, isLocalDemand, safeDemandSourceLink } from './demand-presentation';
import { formatDate, formatDateTime } from '@/utils/date';

const route = useRoute(), router = useRouter();
const auth = useAuthStore();
const { canRead: canReadTalent, canReadDemand: canRead, canEdit, canReviewDemand } = useTalentPermissions();
const rows = ref<RecruitmentDemandView[]>([]), current = ref<RecruitmentDemandView | null>(null);
const lifecyclePanel = ref<InstanceType<typeof RecruitmentDemandLifecycle>>();
const loading = ref(false), detailLoading = ref(false), saving = ref(false);
const loadError = ref(''), detailError = ref(''), statusError = ref(''), resultMessage = ref('');
const connection = ref<RecruitmentDemandStatus | null>(null);
const filters = reactive({ recordScope: 'current' as 'current' | 'merged' | 'deleted', keyword: '', status: '' as RecruitmentDemandSourceState | '', trackingState: '' as RecruitmentDemandTrackingState | '' });
const { page, pageSize, total, pageSizeOptions, reset } = usePagination();
const workQueue = computed(() => route.query.workQueue === 'review' || route.query.workQueue === 'returned' ? route.query.workQueue : undefined);
function queryPage(value: unknown, fallback: number) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}
function readListQuery() {
  const size = queryPage(route.query.pageSize, 20), status = route.query.status, trackingState = route.query.trackingState;
  return { recordScope: route.query.recordScope === 'deleted' ? 'deleted' as const : route.query.recordScope === 'merged' ? 'merged' as const : 'current' as const, keyword: typeof route.query.keyword === 'string' ? route.query.keyword : '',
    status: typeof status === 'string' && Object.prototype.hasOwnProperty.call(DEMAND_SOURCE_LABELS, status) ? status as RecruitmentDemandSourceState : '',
    trackingState: typeof trackingState === 'string' && Object.prototype.hasOwnProperty.call(DEMAND_TRACKING_LABELS, trackingState) ? trackingState as RecruitmentDemandTrackingState : '',
    page: queryPage(route.query.page, 1), pageSize: pageSizeOptions.includes(size) ? size : 20 };
}
const initialListQuery = readListQuery();
Object.assign(filters, { recordScope: initialListQuery.recordScope, keyword: initialListQuery.keyword, status: initialListQuery.status, trackingState: initialListQuery.trackingState });
page.value = initialListQuery.page; pageSize.value = initialListQuery.pageSize;
const drawerOpen = ref(false), mappingOpen = ref(false), mappingConflict = ref(false);
const renamePanel = ref<InstanceType<typeof RecruitmentDemandRename> | null>(null);
const mergePanel = ref<InstanceType<typeof RecruitmentDemandMerge> | null>(null);
const selectedId = ref('');
const directories = ref<RecruitmentDemandDirectories>({ departments: [], positions: [] });
const directoryLoading = ref(false), directoryError = ref('');
const mapping = reactive({ deptId: '', positionId: '', approvedHeadcount: undefined as number | undefined, reason: '' });
const mappingErrors = reactive({ deptId: '', positionId: '', approvedHeadcount: '', reason: '' });
const localOpen = ref(false), localMode = ref<'create' | 'edit'>('create');
const localForm = reactive({ deptId: '', positionId: '', headcount: undefined as number | undefined, reason: '' });
const localBaseline = ref('');
function localFormSnapshot() {
  const { deptId, positionId, headcount, reason } = localForm;
  return JSON.stringify({ deptId, positionId, headcount, reason });
}
function localDraftFields(row: RecruitmentDemandView) {
  return { deptId: row.deptId || '', positionId: row.positionId || '', headcount: row.requestedHeadcount ?? undefined, reason: row.requestReason || '' };
}
const localErrors = reactive({ deptId: '', positionId: '', headcount: '', reason: '' });
const localRevision = ref(0), localDemandId = ref(''), localRequest = ref<RecruitmentDemandLocalCreate | null>(null);
const localConflict = ref(false), localUnknown = ref(false), localError = ref('');
const reviewedEditRevision = ref<number | null>(null);
const reviewedEdit = computed(() => localOpen.value && localMode.value === 'edit' && localConflict.value && current.value?.id === localDemandId.value && current.value.revision === reviewedEditRevision.value ? current.value : null);
const formReviewers = computed(() => localMode.value === 'create' ? directories.value.reviewers : current.value?.reviewers);
const formSubmitAction = computed<'submit' | 'submit_approve' | null>(() => {
  if (localMode.value === 'edit') {
    const actions = current.value?.allowedActions || [];
    return actions.includes('submit_approve') ? 'submit_approve' : actions.includes('submit') ? 'submit' : null;
  }
  const reviewers = formReviewers.value;
  if (reviewers?.some(reviewer => reviewer.id === auth.user?.id)) return 'submit_approve';
  return reviewers?.length === 0 ? null : 'submit';
});
const formSubmitLabel = computed(() => {
  if (formSubmitAction.value === 'submit_approve') return '提交并通过';
  return '提交审核';
});
const localAction = ref<RecruitmentDemandLocalAction | null>(null), localActionReason = ref(''), localActionError = ref(''), localActionBlocked = ref(false);
const localActionRevision = ref(0), localActionDemandId = ref('');
const localActionReasonLabels: Partial<Record<RecruitmentDemandLocalAction, string>> = { return: '退回原因', withdraw: '撤销原因', restore: '恢复原因' };
const localActionReasonLabel = computed(() => (localAction.value && localActionReasonLabels[localAction.value]) || '办理意见');
const localActionNeedsReason = computed(() => localActionReasonLabel.value !== '办理意见');
const deleting = ref<RecruitmentDemandView | null>(null), deleteReason = ref(''), deleteReasonError = ref(''), deleteError = ref(''), deleteBlocked = ref(false);
let deletionSession = 0;
function canDeleteDemand(row: RecruitmentDemandView) { return canEdit.value && !row.deletedAt && !!row.allowedActions?.includes('delete'); }
const syncOpen = ref(false), syncDates = ref<[string, string] | null>(null), syncError = ref('');
interface SyncIntent { requestId: string; from: string; to: string; cursor: string | null }
const syncIntent = ref<SyncIntent | null>(null), syncRecovering = ref(false), syncStorageError = ref(''), syncBusy = ref(false);
const syncActionLabel = computed(() => !syncIntent.value ? '开始同步' : syncRecovering.value || !syncIntent.value.cursor ? '恢复本次' : '继续同步');
let listSession = 0, detailSession = 0, connectionSession = 0, syncSession = 0, localSession = 0;
const sourceLink = computed(() => safeDemandSourceLink(current.value?.sourceLink));
const detailIssues = computed(() => current.value ? demandDetailIssues(current.value) : []);
const returnReason = computed(() => current.value?.sourceState === 'rejected' && isLocalDemand(current.value)
  ? [...(current.value.events || [])].reverse().find(event => event.action === 'local_return')?.reason : null);
const isApproved = computed(() => current.value?.sourceState === 'approved');
const canMap = computed(() => canEdit.value && connection.value?.configured && !!current.value && isMappableDemand(current.value));
const editingMapping = computed(() => canMap.value && mappingOpen.value);
const hasRecruitingHistory = computed(() => !!current.value && (isApproved.value
  || Boolean(current.value.approvedAt && current.value.approvedHeadcount != null)
  || (current.value.occupiedCount || 0) > 0 || (current.value.acceptedCount || 0) > 0 || (current.value.hiredCount || 0) > 0));
const returnTarget = computed(() => {
  const candidateId = route.query.candidateId, applicationId = route.query.applicationId;
  return typeof candidateId === 'string' && candidateId && typeof applicationId === 'string' && applicationId
    ? { path: '/talents', query: { candidateId, applicationId } } : null;
});
const leave = useRecruitmentLeaveGuard({
  dirty: () => deleting.value !== null || (localOpen.value && localFormSnapshot() !== localBaseline.value) || !!(localRequest.value && localUnknown.value) || (localAction.value !== null && !!localActionReason.value) || mappingOpen.value || (syncOpen.value && !syncIntent.value && !!syncDates.value),
  busy: () => saving.value,
  discard: () => { deleting.value = null; ++deletionSession; mappingOpen.value = false; syncOpen.value = false; localOpen.value = false; localAction.value = null; },
});

async function loadList() {
  if (!canRead.value) return;
  const token = ++listSession;
  loading.value = true; loadError.value = '';
  try {
    const result = await recruitmentDemandsApi.list({ ...(filters.recordScope !== 'current' ? { recordScope: filters.recordScope } : {}), keyword: filters.keyword.trim() || undefined,
      status: filters.status || undefined, ...(filters.trackingState ? { trackingState: filters.trackingState } : {}), workQueue: workQueue.value, page: page.value, pageSize: pageSize.value });
    if (token !== listSession) return;
    rows.value = result.items; total.value = result.total;
  } catch (cause) { if (token === listSession) { rows.value = []; total.value = 0; loadError.value = demandErrorMessage(cause); } }
  finally { if (token === listSession) loading.value = false; }
}
async function loadConnection() {
  if (!canRead.value) return;
  const token = ++connectionSession;
  statusError.value = '';
  try { const result = await recruitmentDemandsApi.status(); if (token === connectionSession) connection.value = result; }
  catch (cause) { if (token === connectionSession) { connection.value = null; statusError.value = demandErrorMessage(cause); } }
}
async function changePage(clearWorkQueue = false) {
  await router.replace({ query: { ...route.query, ...(clearWorkQueue ? { workQueue: undefined } : {}), recordScope: filters.recordScope === 'current' ? undefined : filters.recordScope, keyword: filters.keyword.trim() || undefined, status: filters.status || undefined, trackingState: filters.trackingState || undefined,
    page: String(page.value), pageSize: String(pageSize.value) } });
  await loadList();
}
async function search() { page.value = 1; await changePage(); }
async function resetFilters() { filters.recordScope = 'current'; filters.keyword = ''; filters.status = ''; filters.trackingState = ''; reset(); await changePage(); }
async function changeRecordScope() {
  page.value = 1; await changePage(true);
}

async function beginDelete(row: RecruitmentDemandView) {
  if (!canDeleteDemand(row) || saving.value) return;
  if (lifecyclePanel.value && !await lifecyclePanel.value.prepareToLeave()) return;
  if (!await leave.prepareToLeave() || !canDeleteDemand(row)) return;
  ++deletionSession; deleting.value = { ...row }; deleteReason.value = ''; deleteReasonError.value = ''; deleteError.value = ''; deleteBlocked.value = false;
}
async function closeDelete(done?: () => void) {
  if (saving.value) return;
  if (deleting.value?.deletedAt) { deleting.value = null; ++deletionSession; done?.(); return; }
  if (await leave.prepareToLeave()) { deleting.value = null; ++deletionSession; done?.(); }
}
async function refreshDeletion() {
  const row = deleting.value;
  if (!row || saving.value || !canRead.value) return;
  const token = deletionSession; saving.value = true;
  try {
    const fresh = await recruitmentDemandsApi.detail(row.id);
    if (token !== deletionSession) return;
    deleting.value = fresh; deleteBlocked.value = !canDeleteDemand(fresh);
    deleteError.value = fresh.deletedAt ? '该需求已经删除，无需再次提交。' : deleteBlocked.value ? '当前无删除权限，已填写原因保留。' : '';
    if (fresh.deletedAt) {
      if (current.value?.id === fresh.id) current.value = fresh;
      await loadList();
    }
  } catch (cause) { if (token === deletionSession) { deleteBlocked.value = true; deleteError.value = demandErrorMessage(cause); } }
  finally { if (token === deletionSession) saving.value = false; }
}
async function submitDelete() {
  const row = deleting.value;
  if (!row || !canDeleteDemand(row) || saving.value || deleteBlocked.value) return;
  const reason = deleteReason.value.trim();
  deleteReasonError.value = !reason ? '请填写删除原因' : reason.length > 1000 ? '删除原因最多1000字' : '';
  if (deleteReasonError.value) return;
  const token = deletionSession; saving.value = true; deleteError.value = '';
  try {
    const result = await recruitmentDemandsApi.remove(row.id, { expectedRevision: row.revision, reason });
    if (token !== deletionSession) return;
    deleting.value = null; deleteReason.value = ''; resultMessage.value = '招聘需求已删除，原应聘、面试和入职记录保留。';
    if (current.value?.id === row.id) {
      current.value = { ...current.value, ...result, deletedByName: auth.user?.name || null, allowedActions: [], usable: false };
      try { const fresh = await recruitmentDemandsApi.detail(row.id); if (token === deletionSession && current.value?.id === row.id) current.value = fresh; }
      catch { if (token === deletionSession) detailError.value = '需求已删除，详情暂未刷新，请重新读取历史记录。'; }
    }
    await loadList();
    if (token === deletionSession && page.value > 1 && !rows.value.length && total.value) { page.value = Math.ceil(total.value / pageSize.value); await changePage(); }
  } catch (cause) {
    if (token !== deletionSession) return;
    const status = (cause as { response?: { status?: number } }).response?.status;
    deleteBlocked.value = !status || status >= 500 || status === 409 || status === 403 || status === 404;
    deleteError.value = !status || status >= 500 ? '暂不能确认删除结果，原因已保留。请先重新核对，不要重复发起。' : demandErrorMessage(cause);
  } finally { if (token === deletionSession) saving.value = false; }
}
function changeWorkQueue(value: string) {
  void router.replace({ query: { ...route.query, workQueue: value === 'review' || value === 'returned' ? value : undefined,
    recordScope: value === 'review' || value === 'returned' ? undefined : route.query.recordScope,
    keyword: filters.keyword.trim() || undefined, status: filters.status || undefined, trackingState: filters.trackingState || undefined, page: '1', pageSize: String(pageSize.value) } });
}
async function openDetail(row: Pick<RecruitmentDemandView, 'id'>) {
  if (lifecyclePanel.value && !await lifecyclePanel.value.prepareToLeave()) return;
  if (!canRead.value || !await leave.prepareToLeave()) return;
  if (route.query.demandId !== row.id) {
    await router.push({ query: { ...route.query, demandId: row.id } });
    return;
  }
  await loadDetail(row.id);
}
async function loadDetail(id: string) {
  const token = ++detailSession;
  drawerOpen.value = true; selectedId.value = id; current.value = null; detailError.value = ''; mappingConflict.value = false; detailLoading.value = true;
  try { const result = await recruitmentDemandsApi.detail(id); if (token === detailSession && result.id === id) current.value = result; }
  catch (cause) { if (token === detailSession) detailError.value = demandErrorMessage(cause); }
  finally { if (token === detailSession) detailLoading.value = false; }
}
async function closeDetail(done?: () => void) {
  if (renamePanel.value && !await renamePanel.value.prepareToLeave()) return;
  if (mergePanel.value && !await mergePanel.value.prepareToLeave()) return;
  if (lifecyclePanel.value && !await lifecyclePanel.value.prepareToLeave()) return;
  if (!await leave.prepareToLeave()) return;
  const failure = await router.push({ query: { ...route.query, demandId: undefined } });
  if (!failure) done?.();
}
async function reloadDetail() {
  const id = selectedId.value;
  if (!canRead.value || !id || saving.value) return;
  const token = ++detailSession;
  detailLoading.value = true; detailError.value = '';
  try {
    const result = await recruitmentDemandsApi.detail(id);
    if (token !== detailSession || !canRead.value || selectedId.value !== id || result.id !== id) return;
    current.value = result;
    if (mappingConflict.value) void loadList();
    mappingConflict.value = false; return result;
  } catch (cause) { if (token === detailSession) detailError.value = demandErrorMessage(cause); }
  finally { if (token === detailSession) detailLoading.value = false; }
}
async function reloadLifecycle() { await Promise.all([reloadDetail(), loadList()]); }
async function onMergeCompleted(id: string, unmerged: boolean) {
  resultMessage.value = unmerged ? '已取消归并，两条需求分别统计。' : '已归并，主单汇总两条需求的进度。';
  if (id !== selectedId.value) await router.replace({ query: { ...route.query, demandId: id } });
  else await reloadDetail();
  await loadList();
}
async function beginMapping() {
  if (!canMap.value || !current.value || saving.value || detailLoading.value) return;
  mappingOpen.value = true; mappingConflict.value = false; directoryError.value = ''; detailError.value = '';
  Object.assign(mapping, { deptId: current.value.deptId || '', positionId: current.value.positionId || '', approvedHeadcount: current.value.approvedHeadcount ?? undefined, reason: '' });
  Object.keys(mappingErrors).forEach(key => { mappingErrors[key as keyof typeof mappingErrors] = ''; });
  await loadDirectories();
}
async function loadDirectories() {
  if (!canEdit.value) return;
  const token = detailSession;
  directoryLoading.value = true; directoryError.value = '';
  try { const result = await recruitmentDemandsApi.directories(localOpen.value ? { includeReviewers: true } : undefined); if (token === detailSession) directories.value = result; }
  catch (cause) { if (token === detailSession) directoryError.value = demandErrorMessage(cause); }
  finally { if (token === detailSession) directoryLoading.value = false; }
}
async function saveMapping() {
  const row = current.value;
  if (!editingMapping.value || !row || saving.value || detailLoading.value || directoryLoading.value || directoryError.value || mappingConflict.value) return;
  mappingErrors.deptId = directories.value.departments.some(item => item.id === mapping.deptId) ? '' : '请选择有效的 HRM 部门';
  mappingErrors.positionId = directories.value.positions.some(item => item.id === mapping.positionId) ? '' : '请选择有效的 HRM 岗位';
  mappingErrors.approvedHeadcount = Number.isSafeInteger(mapping.approvedHeadcount) && mapping.approvedHeadcount! > 0 ? '' : '请核对并填写批准人数（正整数）';
  mappingErrors.reason = mapping.reason.trim() ? '' : '请填写核对依据';
  if (Object.values(mappingErrors).some(Boolean)) return;
  const token = detailSession;
  saving.value = true; detailError.value = ''; resultMessage.value = '';
  try {
    const result = await recruitmentDemandsApi.mapping(row.id, { expectedRevision: row.revision, deptId: mapping.deptId,
      positionId: mapping.positionId, approvedHeadcount: mapping.approvedHeadcount!, reason: mapping.reason.trim() });
    if (token !== detailSession) return;
    current.value = result; mappingOpen.value = false; resultMessage.value = '部门、岗位和人数已核对。';
    try {
      const detail = await recruitmentDemandsApi.detail(row.id);
      if (token !== detailSession) return;
      current.value = detail;
    } catch {
      if (token === detailSession) detailError.value = '核对结果已保存，但时间线读取失败，请刷新详情。';
    }
    await loadList();
  } catch (cause) {
    if (token === detailSession) { detailError.value = demandErrorMessage(cause); mappingConflict.value = (cause as { response?: { status?: number } }).response?.status === 409; }
  } finally { if (token === detailSession) saving.value = false; }
}
async function refreshSource() {
  const row = current.value;
  if (!canEdit.value || !row || row.deletedAt || isLocalDemand(row) || saving.value || detailLoading.value || editingMapping.value || !connection.value?.configured) return;
  const token = detailSession;
  saving.value = true; detailError.value = ''; resultMessage.value = '';
  try {
    await recruitmentDemandsApi.refresh(row.id);
    const result = await recruitmentDemandsApi.detail(row.id);
    if (token !== detailSession) return;
    current.value = result; resultMessage.value = `钉钉原单已刷新：${demandStateLabel(result)}。`; await loadList();
  } catch (cause) { if (token === detailSession) detailError.value = demandErrorMessage(cause); }
  finally { if (token === detailSession) saving.value = false; }
}
function canLocalAction(action: string) {
  return canRead.value && isLocalDemand(current.value) && !!current.value?.allowedActions?.includes(action);
}
function resetLocalForm() {
  localConflict.value = false; localUnknown.value = false; localError.value = ''; localRequest.value = null; reviewedEditRevision.value = null;
  for (const key of Object.keys(localErrors)) localErrors[key as keyof typeof localErrors] = '';
}
async function beginLocalCreate() {
  if (!canEdit.value || !canRead.value || saving.value) return;
  if (localRequest.value && localUnknown.value) {
    ++localSession; localMode.value = 'create'; localOpen.value = true;
    Object.assign(localForm, localRequest.value); await loadDirectories(); return;
  }
  if (!await leave.prepareToLeave()) return;
  if (!canEdit.value || !canRead.value || saving.value) return;
  ++localSession; localMode.value = 'create'; localDemandId.value = ''; resetLocalForm();
  Object.assign(localForm, { deptId: '', positionId: '', headcount: undefined, reason: '' });
  localBaseline.value = localFormSnapshot();
  localOpen.value = true; await loadDirectories();
}
async function beginLocalEdit() {
  if (localRequest.value && localUnknown.value) { await beginLocalCreate(); return; }
  if (!canEdit.value || !canLocalAction('edit') || saving.value || detailLoading.value || !await leave.prepareToLeave()) return;
  if (!canEdit.value || !canLocalAction('edit') || saving.value) return;
  const row = current.value!;
  ++localSession; localMode.value = 'edit'; localDemandId.value = row.id; localRevision.value = row.revision; resetLocalForm();
  Object.assign(localForm, localDraftFields(row));
  localBaseline.value = localFormSnapshot();
  localOpen.value = true; await loadDirectories();
}
async function closeLocal(done?: () => void) {
  if (await leave.prepareToLeave()) { ++localSession; localOpen.value = false; localAction.value = null; done?.(); }
}
async function reviewLocalEdit() {
  const id = localDemandId.value, session = localSession;
  if (!id || id !== selectedId.value || !canRead.value || !localOpen.value || localMode.value !== 'edit' || !localConflict.value || saving.value || detailLoading.value) return;
  reviewedEditRevision.value = null;
  const latest = await reloadDetail();
  if (session !== localSession || !localOpen.value || selectedId.value !== id || !canRead.value) return;
  if (!latest) { localError.value = detailError.value || '暂时无法读取最新需求，请重试。'; return; }
  reviewedEditRevision.value = latest.revision;
  const saved = localDraftFields(latest);
  if (saved.deptId === localForm.deptId && saved.positionId === localForm.positionId && saved.headcount === localForm.headcount && saved.reason === localForm.reason.trim()) {
    localBaseline.value = localFormSnapshot(); localOpen.value = false; resetLocalForm();
    resultMessage.value = '已核对，当前需求内容与本次输入一致。'; await loadList();
  } else {
    localError.value = latest.deletedAt || !canEdit.value || !canLocalAction('edit') ? '当前需求无法继续修改，可核对最新详情。' : '';
  }
}
function continueLocalEdit() {
  const row = reviewedEdit.value;
  if (!row || row.deletedAt || saving.value || detailLoading.value || !canEdit.value || !canLocalAction('edit')) return;
  const original = JSON.parse(localBaseline.value) as typeof localForm;
  const latest = localDraftFields(row);
  const edited = Object.entries(localForm).filter(([key, value]) => key in latest && value !== original[key as keyof typeof localForm]);
  Object.assign(localForm, latest); localBaseline.value = localFormSnapshot();
  Object.assign(localForm, Object.fromEntries(edited));
  localRevision.value = row.revision; resetLocalForm();
}
async function applyLocalResult(result: RecruitmentDemandView, message: string, token: number) {
  if (token !== localSession) return;
  ++detailSession; selectedId.value = result.id; current.value = result; drawerOpen.value = true; detailError.value = ''; resultMessage.value = message;
  try {
    const detail = await recruitmentDemandsApi.detail(result.id);
    if (token === localSession) current.value = detail;
  } catch { if (token === localSession) detailError.value = '操作已保存，但详情时间线读取失败，请刷新详情。'; }
  if (token === localSession) await loadList();
}
async function saveLocal(submitAction: 'submit' | 'submit_approve' | null = null) {
  if (!localOpen.value || !canEdit.value || !canRead.value || saving.value || directoryLoading.value || directoryError.value || localConflict.value) return;
  if (submitAction && (submitAction !== formSubmitAction.value || localUnknown.value)) return;
  const editing = localMode.value === 'edit';
  if (editing && (!canLocalAction('edit') || current.value?.id !== localDemandId.value || current.value?.revision !== localRevision.value)) {
    localConflict.value = true; localError.value = '需求已变化，请核对最新记录。'; return;
  }
  localErrors.deptId = directories.value.departments.some(row => row.id === localForm.deptId) ? '' : '请选择有效的 HRM 部门';
  localErrors.positionId = directories.value.positions.some(row => row.id === localForm.positionId) ? '' : '请选择有效的 HRM 岗位';
  localErrors.headcount = Number.isSafeInteger(localForm.headcount) && localForm.headcount! > 0 && localForm.headcount! <= 2147483647 ? '' : '请填写申请人数（正整数）';
  localErrors.reason = localForm.reason.trim() && localForm.reason.trim().length <= 1000 ? '' : '请填写招聘原因（最多1000字）';
  if (Object.values(localErrors).some(Boolean)) return;
  const fields = { deptId: localForm.deptId, positionId: localForm.positionId, headcount: localForm.headcount!, reason: localForm.reason.trim() };
  if (!editing && !localRequest.value) localRequest.value = { requestId: crypto.randomUUID(), ...fields };
  const token = localSession;
  saving.value = true; localError.value = ''; resultMessage.value = '';
  try {
    const draft = editing ? await recruitmentDemandsApi.updateLocal(localDemandId.value, { expectedRevision: localRevision.value, ...fields })
      : await recruitmentDemandsApi.createLocal({ ...localRequest.value! });
    if (token !== localSession) return;
    localOpen.value = false; localUnknown.value = false; localRequest.value = null;
    let result = draft, message = draft.sourceState === 'draft' || draft.sourceState === 'rejected' ? '草稿已保存。' : `需求已恢复 · ${demandStateLabel(draft)}`;
    let submissionError = '';
    if (submitAction && draft.allowedActions?.includes(submitAction)) {
      try {
        result = await recruitmentDemandsApi.localAction(draft.id, { expectedRevision: draft.revision, action: submitAction });
        message = submitAction === 'submit_approve' ? '需求已提交并通过。' : '需求已提交审核。';
      } catch (cause) { submissionError = demandErrorMessage(cause); }
    } else if (submitAction) {
      submissionError = '提交条件已变化，请核对当前需求。';
    }
    await applyLocalResult(result, submissionError ? '' : message, token);
    if (token !== localSession || !submissionError) return;
    if (!detailError.value && (current.value?.sourceState === 'approved' || current.value?.sourceState === 'pending')) {
      resultMessage.value = `需求已提交 · ${demandStateLabel(current.value)}`;
    } else {
      detailError.value = detailError.value ? '草稿已保存，提交结果待核对，请刷新详情。' : `草稿已保存。${submissionError}`;
    }
  } catch (cause) {
    if (token !== localSession) return;
    const status = (cause as { response?: { status?: number } }).response?.status;
    localConflict.value = status === 409;
    localUnknown.value = !status || status >= 500;
    localError.value = localUnknown.value ? editing ? '保存结果待核对，本次输入已保留。' : '暂不能确认草稿保存结果。本次内容和请求编号已保留，请核对本次保存结果，不要另建重复需求。' : demandErrorMessage(cause);
    if (editing && (localUnknown.value || status === 403 || status === 404)) localConflict.value = true;
    if (!editing && !localUnknown.value && status !== 409) localRequest.value = null;
  } finally { if (token === localSession) saving.value = false; }
}
function receiveResume(row: RecruitmentDemandView) {
  if (canEdit.value && row.usable && !row.deletedAt)
    void router.push({ path: '/recruitment/intakes', query: { demandId: row.id, action: 'receive' } });
}
async function beginLocalAction(action: RecruitmentDemandLocalAction) {
  if (localRequest.value && localUnknown.value) { await beginLocalCreate(); return; }
  if (!canLocalAction(action) || saving.value || detailLoading.value || !await leave.prepareToLeave()) return;
  if (!canLocalAction(action) || saving.value) return;
  ++localSession; localAction.value = action; localActionReason.value = ''; localActionError.value = ''; localActionBlocked.value = false;
  localActionRevision.value = current.value!.revision; localActionDemandId.value = current.value!.id;
}
async function reviewLocalAction() {
  const action = localAction.value, token = localSession;
  const latest = await reloadDetail();
  if (action !== 'restore' || token !== localSession || latest?.id !== localActionDemandId.value) return;
  if (latest.allowedActions?.includes('restore')) {
    localActionRevision.value = latest.revision;
    localActionBlocked.value = false;
    localActionError.value = '';
  } else {
    localActionError.value = '已刷新详情，当前需求无法再次恢复。';
  }
}
async function submitLocalAction() {
  const action = localAction.value;
  if (!action || saving.value || localActionBlocked.value || !canLocalAction(action)) return;
  if (current.value?.id !== localActionDemandId.value || current.value?.revision !== localActionRevision.value) {
    localActionBlocked.value = true; localActionError.value = '需求已更新，意见已保留。请核对最新详情后重新发起操作。'; return;
  }
  const reason = localActionReason.value.trim();
  localActionError.value = localActionNeedsReason.value && !reason ? `请填写${localActionReasonLabel.value}` : reason.length > 1000 ? '原因最多1000字' : '';
  if (localActionError.value) return;
  const token = localSession;
  saving.value = true; resultMessage.value = '';
  try {
    const result = await recruitmentDemandsApi.localAction(localActionDemandId.value, { expectedRevision: localActionRevision.value, action, ...(reason ? { reason } : {}) });
    if (token !== localSession) return;
    localAction.value = null;
    await applyLocalResult(result, ({ submit: '需求已提交审核。', submit_approve: '需求已提交并通过，可供录用选用。', approve: '需求已审核通过，可供提交录用时选用。', return: '需求已退回修改。', withdraw: '需求已撤销，历史录用依据和已占名额保留。',
      restore: result.sourceState === 'draft' ? '需求已恢复为草稿，请核对后提交审核。' : '需求已恢复，原审批和办理记录可在详情中查看。' })[action], token);
  } catch (cause) {
    if (token !== localSession) return;
    const status = (cause as { response?: { status?: number } }).response?.status;
    localActionBlocked.value = status === 409 || !status || status >= 500;
    localActionError.value = !status || status >= 500 ? '暂不能确认操作结果，意见已保留。请刷新详情核对后重新办理。' : demandErrorMessage(cause);
  } finally { if (token === localSession) saving.value = false; }
}
function syncStorageKey(actorId: string) { return `recruitment-demand-sync:${actorId}`; }
function persistSyncIntent(actorId: string, intent: SyncIntent | null) {
  try {
    if (intent) localStorage.setItem(syncStorageKey(actorId), JSON.stringify({ requestId: intent.requestId, from: intent.from, to: intent.to, cursor: intent.cursor }));
    else localStorage.removeItem(syncStorageKey(actorId));
    syncStorageError.value = '';
  } catch { syncStorageError.value = '浏览器无法保存或清理本次恢复记录。请勿刷新或关闭页面，先在当前页面核对本次同步。'; }
}
function businessDate(value: string) { return new Date(Date.parse(value) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10); }
function restoreSyncIntent(actorId: string) {
  try {
    const raw = localStorage.getItem(syncStorageKey(actorId));
    if (!raw) return;
    const value = JSON.parse(raw) as Partial<SyncIntent>;
    if (!value || typeof value.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)
      || typeof value.from !== 'string' || typeof value.to !== 'string' || !Number.isFinite(Date.parse(value.from)) || !Number.isFinite(Date.parse(value.to))
      || Date.parse(value.from) > Date.parse(value.to) || !(value.cursor === null || (typeof value.cursor === 'string' && value.cursor.length > 0))) {
      syncStorageError.value = '本次同步恢复记录不可用，请核对已有同步结果，再显式另开一批。'; return;
    }
    syncIntent.value = { requestId: value.requestId, from: value.from, to: value.to, cursor: value.cursor };
    syncDates.value = [businessDate(value.from), businessDate(value.to)]; syncRecovering.value = true;
  } catch { syncStorageError.value = '无法读取本次同步恢复记录，请先核对已有同步结果。'; }
}
async function startNewSync() {
  const actorId = auth.user?.id, previousId = syncIntent.value?.requestId;
  if (!canEdit.value || !actorId || saving.value) return;
  if (syncIntent.value) {
    try { await ElMessageBox.confirm('另开一批将替换本机的恢复入口，不撤销已经同步的结果。要更换日期并另开一批吗？', '另开一批同步', { confirmButtonText: '另开一批', cancelButtonText: '保留本次', type: 'warning' }); }
    catch { return; }
  }
  if (auth.user?.id !== actorId || syncIntent.value?.requestId !== previousId || saving.value || !canEdit.value) return;
  persistSyncIntent(actorId, null); syncIntent.value = null; syncRecovering.value = false; syncDates.value = null; syncError.value = '';
}
async function syncSource() {
  const actorId = auth.user?.id;
  if (!canEdit.value || !actorId || saving.value || !connection.value?.configured) return;
  const dates = syncDates.value;
  syncError.value = dates?.length === 2 ? '' : '请选择原单创建时间范围';
  if (!dates || syncError.value) return;
  const from = new Date(`${dates[0]}T00:00:00+08:00`), to = new Date(`${dates[1]}T23:59:59.999+08:00`);
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from > to) { syncError.value = '请选择有效的同步日期范围'; return; }
  if (syncIntent.value && (syncIntent.value.from !== from.toISOString() || syncIntent.value.to !== to.toISOString())) {
    syncError.value = '本批日期已固定，请先选择“另开一批同步”，不要沿用原批次。'; return;
  }
  const intent = syncIntent.value || { requestId: crypto.randomUUID(), from: from.toISOString(), to: to.toISOString(), cursor: null };
  syncIntent.value = intent; persistSyncIntent(actorId, intent);
  const token = ++syncSession;
  saving.value = true; syncBusy.value = true; resultMessage.value = '';
  try {
    const result = await recruitmentDemandsApi.sync({ requestId: intent.requestId, from: intent.from, to: intent.to, ...(intent.cursor ? { cursor: intent.cursor } : {}) });
    if (token !== syncSession || auth.user?.id !== actorId) return;
    if (result?.complete && result.failed === 0 && result.remaining === 0 && result.cursor === null) {
      syncOpen.value = false; syncIntent.value = null; syncRecovering.value = false; persistSyncIntent(actorId, null);
      resultMessage.value = `同步已完成，共 ${result.synced} 单，请核对审批状态、部门、岗位和人数。`;
    } else {
      syncIntent.value = { ...intent, cursor: typeof result?.cursor === 'string' && result.cursor ? result.cursor : result?.cursor === null ? null : intent.cursor };
      persistSyncIntent(actorId, syncIntent.value); syncRecovering.value = !syncIntent.value.cursor;
      syncError.value = result ? `同步未完成：已读取 ${result.synced} 单，失败 ${result.failed} 单，尚有 ${result.remaining} 单未处理。请核对后点击“${syncActionLabel.value}”。` : '未取得完整同步回执，请点击“恢复本次”核对并继续。';
    }
    await loadList();
  } catch (cause) {
    if (token === syncSession && auth.user?.id === actorId) { syncRecovering.value = true; syncError.value = `${demandErrorMessage(cause)} 本次批次已保留，请点击“恢复本次”，不要重复新建。`; }
  }
  finally { if (token === syncSession) { saving.value = false; syncBusy.value = false; } }
}
watch(() => [localForm.deptId, localForm.positionId, localForm.headcount, localForm.reason], (values, previous) => {
  (['deptId', 'positionId', 'headcount', 'reason'] as const).forEach((key, index) => { if (values[index] !== previous[index]) localErrors[key] = ''; });
});
watch(() => auth.user?.id, actorId => {
  ++deletionSession; deleting.value = null; deleteReason.value = '';
  ++localSession; ++detailSession; localOpen.value = false; localAction.value = null; localRequest.value = null; current.value = null; drawerOpen.value = false;
  saving.value = false; detailLoading.value = false; directoryLoading.value = false;
  ++syncSession;
  if (syncBusy.value) { saving.value = false; syncBusy.value = false; }
  syncOpen.value = false; syncIntent.value = null; syncDates.value = null; syncRecovering.value = false; syncError.value = ''; syncStorageError.value = '';
  if (actorId) restoreSyncIntent(actorId);
}, { immediate: true });
watch(canRead, allowed => {
  if (allowed) { void loadList(); void loadConnection(); }
  else { ++listSession; ++detailSession; ++connectionSession; ++localSession; rows.value = []; total.value = 0; current.value = null; drawerOpen.value = false; mappingOpen.value = false; syncOpen.value = false; localOpen.value = false; localAction.value = null; localRequest.value = null; connection.value = null; }
}, { immediate: true });
watch(() => [route.query.workQueue, route.query.keyword, route.query.status, route.query.page, route.query.pageSize, route.query.trackingState, route.query.recordScope], (values, previous) => {
  const next = readListQuery();
  if (values[0] === previous[0] && filters.recordScope === next.recordScope && filters.keyword === next.keyword && filters.status === next.status && filters.trackingState === next.trackingState && page.value === next.page && pageSize.value === next.pageSize) return;
  Object.assign(filters, { recordScope: next.recordScope, keyword: next.keyword, status: next.status, trackingState: next.trackingState });
  page.value = next.page; pageSize.value = next.pageSize; void loadList();
});
watch(() => [route.query.demandId, auth.user?.id, canRead.value] as const, ([id, , allowed]) => {
  if (allowed && typeof id === 'string' && id.trim()) { if (selectedId.value !== id || current.value?.id !== id) void loadDetail(id); }
  else { ++detailSession; drawerOpen.value = false; current.value = null; selectedId.value = ''; detailLoading.value = false; }
}, { immediate: true });
watch([drawerOpen, selectedId, saving], () => {
  if (drawerOpen.value && !saving.value && current.value?.id === selectedId.value && route.query.demandId !== selectedId.value) {
    void router.replace({ query: { ...route.query, demandId: selectedId.value } });
  }
});
onBeforeUnmount(() => { ++deletionSession; ++listSession; ++detailSession; ++connectionSession; ++syncSession; ++localSession; });
</script>

<template>
  <BusinessListPage variant="record" :loading="loading" class="recruitment-demands">
    <template #primary-action>
      <el-button v-if="returnTarget && canReadTalent" @click="router.push(returnTarget)">返回当前应聘</el-button>
      <el-button v-if="canEdit" type="primary" :icon="Plus" :disabled="saving" @click="beginLocalCreate">{{ localRequest && localUnknown ? '恢复本次草稿' : '新建招聘需求' }}</el-button>
      <el-button v-if="canEdit" :disabled="!connection?.configured || saving" @click="syncOpen = true">{{ syncIntent ? '恢复本次同步' : '同步钉钉需求' }}</el-button>
      <el-tooltip content="刷新招聘需求"><el-button :icon="Refresh" aria-label="刷新招聘需求" :loading="loading" @click="loadList(); loadConnection()" /></el-tooltip>
    </template>
    <template #filters>
      <QueryFilterPanel>
        <el-form :inline="true" @submit.prevent="search">
          <el-form-item label="记录范围"><el-select v-model="filters.recordScope" aria-label="招聘需求记录范围" @change="changeRecordScope"><el-option label="当前记录" value="current" /><el-option label="已归并" value="merged" /><el-option label="已删除" value="deleted" /></el-select></el-form-item>
          <el-form-item label="办理范围"><el-select :model-value="workQueue || ''" aria-label="招聘需求办理范围" @change="changeWorkQueue"><el-option label="全部需求" value="" /><el-option v-if="canReviewDemand || workQueue === 'review'" label="待我审核" value="review" /><el-option v-if="canEdit || workQueue === 'returned'" label="退回待我修改" value="returned" /></el-select></el-form-item>
          <el-form-item label="关键字"><el-input v-model="filters.keyword" clearable placeholder="部门、岗位或单号" /></el-form-item>
          <el-form-item label="审核状态"><el-select v-model="filters.status" clearable placeholder="全部状态" aria-label="招聘需求状态"><el-option v-for="(label, key) in DEMAND_SOURCE_LABELS" :key="key" :value="key" :label="label" /></el-select></el-form-item>
          <el-form-item label="招聘进度"><el-select v-model="filters.trackingState" clearable placeholder="全部进度" aria-label="招聘进度"><el-option v-for="(label, key) in DEMAND_TRACKING_LABELS" :key="key" :value="key" :label="label" /></el-select></el-form-item>
          <el-form-item><el-button type="primary" @click="search">查询</el-button><el-button @click="resetFilters">重置</el-button></el-form-item>
        </el-form>
      </QueryFilterPanel>
    </template>
    <template #feedback>
      <el-alert v-if="!canRead" title="当前无招聘查看权限" type="error" :closable="false" />
      <el-alert v-if="connection && !connection.configured" title="钉钉需求未接通，HRM需求可继续办理" type="info" :closable="false">
        <ConfigurationLink setting="recruitment-demand" />
      </el-alert>
      <el-alert v-if="statusError" :title="statusError" type="error" :closable="false"><el-button link type="primary" @click="loadConnection">重试接入检查</el-button></el-alert>
      <el-alert v-if="loadError" :title="loadError" type="error" :closable="false"><el-button link type="primary" @click="loadList">重试列表</el-button></el-alert>
      <el-alert v-if="canEdit && syncIntent && !syncOpen" title="有一批招聘需求同步尚未完成或未取得回执，请恢复本次核对后继续。" type="warning" :closable="false" />
      <el-alert v-if="canEdit && syncStorageError" :title="syncStorageError" type="warning" :closable="false" />
      <el-alert v-if="canEdit && localRequest && localUnknown && !localOpen" title="有一笔草稿保存结果待核对，请恢复本次草稿，不要另建重复需求。" type="warning" :closable="false" />
      <el-alert v-if="resultMessage" :title="resultMessage" type="success" :closable="false" />
    </template>
    <template #desktop-list>
      <el-table v-loading="loading" :data="rows" height="100%" class="app-table" :empty-text="loadError ? '列表读取失败' : '暂无招聘需求'">
        <el-table-column label="招聘岗位" min-width="210"><template #default="{ row }"><strong>{{ demandName(row) }}</strong><div class="muted">{{ demandOriginLabel(row) }}</div></template></el-table-column>
        <el-table-column label="部门" min-width="170"><template #default="{ row }">{{ demandDepartmentLabel(row as RecruitmentDemandView) }}</template></el-table-column>
        <el-table-column label="招聘人数" min-width="110"><template #default="{ row }">{{ demandHeadcountLabel(row as RecruitmentDemandView) }}</template></el-table-column>
        <el-table-column label="剩余名额" width="100"><template #default="{ row }">{{ row.sourceState === 'approved' ? describeDemandSeats(row).remaining : '—' }}</template></el-table-column>
        <el-table-column label="审核状态" width="110"><template #default="{ row }"><el-tag :type="!row.deletedAt && row.sourceState === 'approved' ? 'success' : 'info'" size="small">{{ demandStateLabel(row as RecruitmentDemandView) }}</el-tag></template></el-table-column>
        <el-table-column label="招聘进度" width="110"><template #default="{ row }">{{ demandTrackingLabel(row as RecruitmentDemandView) }}</template></el-table-column>
        <el-table-column label="下一步" min-width="170"><template #default="{ row }">{{ demandNextStep(row as RecruitmentDemandView) }}</template></el-table-column>
        <el-table-column label="操作" width="164" fixed="right"><template #default="{ row }"><el-button v-if="canEdit && row.usable && !row.deletedAt" link type="primary" @click="receiveResume(row as RecruitmentDemandView)">添加简历</el-button><el-button link :type="row.allowedActions?.includes('approve') ? 'primary' : 'default'" @click="openDetail(row as RecruitmentDemandView)">{{ row.allowedActions?.includes('approve') ? '审核' : '查看' }}</el-button><el-button v-if="canDeleteDemand(row as RecruitmentDemandView)" link type="danger" :disabled="saving" @click="beginDelete(row as RecruitmentDemandView)">删除</el-button></template></el-table-column>
      </el-table>
    </template>
    <template #mobile-list>
      <div v-loading="loading" class="mobile-result-list-stack">
        <el-empty v-if="!loading && !rows.length && !loadError" description="暂无招聘需求" />
        <MobileResultCard v-for="row in rows" :key="row.id">
          <template #title>{{ demandName(row) }}</template>
          <template #status><el-tag :type="row.deletedAt ? 'info' : undefined" size="small">{{ demandStateLabel(row) }}</el-tag></template>
          <p class="muted">{{ demandOriginLabel(row) }}</p>
          <dl><dt>部门</dt><dd>{{ demandDepartmentLabel(row) }}</dd><dt>招聘人数</dt><dd>{{ demandHeadcountLabel(row) }}</dd><template v-if="row.sourceState === 'approved'"><dt>剩余名额</dt><dd>{{ describeDemandSeats(row).remaining }}</dd><dt>招聘进度</dt><dd>{{ demandTrackingLabel(row) }}</dd></template><dt>下一步</dt><dd>{{ demandNextStep(row) }}</dd></dl>
          <template #actions><el-button v-if="canEdit && row.usable && !row.deletedAt" link type="primary" @click="receiveResume(row)">添加简历</el-button><el-button link :type="row.allowedActions?.includes('approve') ? 'primary' : 'default'" @click="openDetail(row)">{{ row.allowedActions?.includes('approve') ? '审核' : '查看' }}</el-button><el-button v-if="canDeleteDemand(row)" link type="danger" :disabled="saving" @click="beginDelete(row)">删除</el-button></template>
        </MobileResultCard>
      </div>
    </template>
    <template #pagination><ListPagination v-model:current-page="page" v-model:page-size="pageSize" :page-sizes="pageSizeOptions" :total="total" @change="changePage()" /></template>
    <template #detail>
      <BusinessDetailDrawer v-model="drawerOpen" title="招聘需求详情" :variant="hasRecruitingHistory && canReadTalent ? 'workflow' : 'standard'" :loading="detailLoading" :saving="saving" :before-close="closeDetail">
        <el-alert v-if="detailError" :title="detailError" type="error" :closable="false"><el-button v-if="selectedId" link type="primary" :disabled="saving" @click="reloadDetail">刷新详情，保留核对输入</el-button></el-alert>
        <template v-if="current">
          <el-alert v-if="current.mergedIntoId" title="此需求已归并，主单汇总两条需求的名额与进度" type="info" :closable="false">
            <el-button link type="primary" @click="router.push({ query: { ...route.query, demandId: current.mergedIntoId } })">查看主单</el-button>
          </el-alert>
          <el-alert v-else-if="current.mergedSourceId" title="已归并为同一招聘需求" type="info" :closable="false">
            <el-button link type="primary" @click="router.push({ query: { ...route.query, demandId: current.mergedSourceId } })">查看来源需求</el-button>
          </el-alert>
          <el-alert v-if="current.deletedAt" data-testid="demand-deleted-notice" title="招聘需求已删除，以下为历史记录" type="info" :closable="false"><p>{{ current.deletedByName || '—' }} · {{ formatDate(current.deletedAt) }}</p><p class="event-reason">{{ current.deletionReason }}</p></el-alert>
          <section class="demand-summary" aria-label="招聘需求概要" data-testid="demand-summary">
            <header><div class="demand-name"><h2>{{ demandName(current) }}</h2><RecruitmentDemandRename ref="renamePanel" :demand="current" :editable="canEdit && !saving && !detailLoading" @updated="reloadLifecycle" /></div><el-tag :type="!current.deletedAt && isApproved ? 'success' : 'info'">{{ demandStateLabel(current) }}</el-tag></header>
            <dl><dt>申请部门</dt><dd>{{ demandDepartmentLabel(current) }}</dd><dt>招聘人数</dt><dd>{{ demandHeadcountLabel(current) }}</dd><dt>下一步</dt><dd>{{ demandNextStep(current) }}</dd>
              <template v-if="isLocalDemand(current) && current.sourceState === 'pending'"><dt>提交人</dt><dd>{{ current.submittedByName || '—' }}<span v-if="current.submittedAt"> · {{ formatDate(current.submittedAt) }}</span></dd><dt>{{ (current.reviewers?.length || 0) > 1 ? '可审核人员' : '审核人' }}</dt><dd>{{ current.reviewers?.map(reviewer => reviewer.name).join('、') || '未设置审核人' }}</dd></template>
              <template v-if="isApproved"><dt>招聘进度</dt><dd>{{ demandTrackingLabel(current) }}</dd></template>
              <template v-if="isLocalDemand(current)"><dt>招聘原因</dt><dd class="event-reason">{{ current.requestReason || '—' }}</dd></template>
            </dl>
            <p v-if="returnReason" class="return-reason"><strong>退回意见：</strong>{{ returnReason }}</p>
          </section>
          <el-alert v-if="detailIssues.length && !current.deletedAt" title="需处理的异常" type="warning" :closable="false"><ul class="issues"><li v-for="issue in detailIssues" :key="issue">{{ issue }}</li></ul></el-alert>
          <RecruitmentDemandHistory :demand="current" />
          <section v-if="!current.deletedAt && !isLocalDemand(current)" class="mapping-section" aria-labelledby="demand-source-heading">
            <h3 id="demand-source-heading">{{ canMap ? '部门、岗位和人数核对' : '钉钉原单信息' }}</h3>
            <dl><dt>来源部门</dt><dd>{{ current.rawDepartment || '—' }}</dd><dt>来源岗位</dt><dd>{{ current.rawPosition || '—' }}</dd><dt>来源人数</dt><dd>{{ current.rawHeadcount || '—' }}</dd></dl>
            <el-button v-if="canMap && !mappingOpen" :disabled="saving || detailLoading" @click="beginMapping">核对部门、岗位和人数</el-button>
            <p v-if="mappingOpen && !canMap && canEdit">原单当前不可核对，本次输入已保留，未保存。</p>
            <el-skeleton v-if="editingMapping && directoryLoading" :rows="3" animated aria-label="正在读取部门和岗位目录" />
            <el-form v-else-if="editingMapping" label-position="top" :disabled="saving || detailLoading" @submit.prevent="saveMapping">
              <el-alert v-if="directoryError" :title="directoryError" type="error" :closable="false"><el-button link type="primary" @click="loadDirectories">重试目录</el-button></el-alert>
              <el-form-item label="HRM 部门" required :error="mappingErrors.deptId"><el-select v-model="mapping.deptId" filterable fit-input-width aria-label="HRM 部门"><el-option v-for="dept in directories.departments" :key="dept.id" :value="dept.id" :label="dept.fullPath || dept.name" /></el-select></el-form-item>
              <el-form-item label="HRM 岗位" required :error="mappingErrors.positionId"><el-select v-model="mapping.positionId" filterable fit-input-width aria-label="HRM 岗位" placeholder="搜索岗位名称"><el-option v-for="job in directories.positions" :key="job.id" :value="job.id" :label="demandPositionLabel(job, directories.positions)" /></el-select></el-form-item>
              <el-form-item label="批准人数" required :error="mappingErrors.approvedHeadcount"><el-input-number v-model="mapping.approvedHeadcount" :min="1" :precision="0" :max="2147483647" aria-label="批准人数" /></el-form-item>
              <el-form-item label="核对依据" required :error="mappingErrors.reason"><el-input v-model="mapping.reason" type="textarea" :rows="3" maxlength="1000" show-word-limit /></el-form-item>
            </el-form>
          </section>
          <RecruitmentDemandSeats v-if="hasRecruitingHistory" :value="current" />
          <RecruitmentPostingsPanel v-if="canEdit && (current.deletedAt || current.sourceState === 'approved')" :demand="current" />
          <RecruitmentDemandApplications v-if="canReadTalent && hasRecruitingHistory" :demand-id="current.id" :revision="current.revision" />
          <el-collapse v-if="canReadTalent && hasRecruitingHistory" class="demand-detail-sections">
            <el-collapse-item title="招聘结案与外部职位处理" name="lifecycle"><RecruitmentDemandLifecycle ref="lifecyclePanel" :demand-id="current.id" :revision="current.revision" @updated="reloadLifecycle" /></el-collapse-item>
            <el-collapse-item title="本岗位渠道转化" name="channels"><RecruitmentChannelAnalysis :demand-id="current.id" /></el-collapse-item>
          </el-collapse>
          <el-collapse class="demand-more-information">
            <el-collapse-item title="更多信息" name="metadata">
              <dl>
                <dt>需求来源</dt><dd>{{ demandOriginLabel(current) }}</dd>
                <template v-if="current.createdAt"><dt>创建时间</dt><dd>{{ formatDateTime(current.createdAt) }}</dd></template>
                <template v-if="current.createdByName"><dt>创建人</dt><dd>{{ current.createdByName }}</dd></template>
                <template v-if="current.events?.length"><dt>最近办理</dt><dd>{{ formatDateTime(current.events[current.events.length - 1]?.createdAt) }}</dd></template>
                <template v-if="current.approvedAt"><dt>审核通过</dt><dd>{{ current.approvedByName || '—' }} · {{ formatDateTime(current.approvedAt) }}</dd></template>
                <template v-if="!isLocalDemand(current)">
                  <dt>最近同步</dt><dd>{{ current.lastSyncedAt ? formatDateTime(current.lastSyncedAt) : '尚未同步' }}</dd>
                  <dt>钉钉原单</dt><dd><a v-if="sourceLink" :href="sourceLink" target="_blank" rel="noopener noreferrer">查看钉钉原单</a><span v-else>未提供可用链接</span></dd>
                </template>
              </dl>
            </el-collapse-item>
          </el-collapse>
        </template>
        <template #footer>
          <RecruitmentDemandMerge v-if="current && canEdit" ref="mergePanel" :demand="current" :disabled="saving || detailLoading" @completed="onMergeCompleted" />
          <el-button :disabled="saving" @click="closeDetail()">关闭</el-button>
          <el-button v-if="current && canDeleteDemand(current)" type="danger" plain :disabled="saving || detailLoading" @click="beginDelete(current)">删除</el-button>
          <el-button v-if="canEdit && current?.usable && !current.deletedAt && !mappingOpen" type="primary" :disabled="saving || detailLoading" @click="receiveResume(current)">添加简历</el-button>
          <el-button v-if="canEdit && canLocalAction('edit')" :disabled="saving || detailLoading" @click="beginLocalEdit">修改需求</el-button>
          <template v-for="action in (['submit', 'submit_approve', 'approve', 'return', 'withdraw', 'restore'] as const)" :key="action"><el-button v-if="canLocalAction(action)" :type="['approve', 'submit', 'submit_approve', 'restore'].includes(action) ? 'primary' : 'default'" :disabled="saving || detailLoading" @click="beginLocalAction(action)">{{ LOCAL_DEMAND_ACTION_LABELS[action] }}</el-button></template>
          <el-button v-if="canEdit && current && !current.deletedAt && !isLocalDemand(current) && !editingMapping" :loading="saving" :disabled="!connection?.configured || detailLoading" @click="refreshSource">刷新钉钉原单</el-button>
          <el-button v-if="editingMapping" type="primary" :loading="saving" :disabled="mappingConflict || detailLoading || directoryLoading || !!directoryError" @click="saveMapping">保存核对结果</el-button>
        </template>
      </BusinessDetailDrawer>
      <el-dialog :model-value="deleting !== null" title="删除招聘需求" width="min(480px, 96vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" :before-close="closeDelete">
        <p v-if="deleting" class="event-reason">{{ deleting.departmentName || deleting.rawDepartment }} / {{ demandName(deleting) }}</p>
        <el-alert title="删除后不再供新流程选用；原应聘、面试、入职和审批历史保留，不会一并终止。" type="warning" :closable="false" />
        <el-alert v-if="deleteError" :title="deleteError" type="error" :closable="false"><el-button v-if="deleteBlocked && canRead" link type="primary" :disabled="saving" @click="refreshDeletion">重新核对</el-button></el-alert>
        <el-form label-position="top" :disabled="saving" @submit.prevent="submitDelete"><el-form-item label="删除原因" required :error="deleteReasonError"><el-input v-model="deleteReason" aria-label="删除原因" type="textarea" :rows="3" maxlength="1000" show-word-limit /></el-form-item></el-form>
        <template #footer><el-button :disabled="saving" @click="closeDelete()">取消</el-button><el-button type="danger" :loading="saving" :disabled="deleteBlocked || !deleting || !canDeleteDemand(deleting)" @click="submitDelete">删除需求</el-button></template>
      </el-dialog>
      <el-dialog v-model="localOpen" class="local-demand-dialog" :title="localMode === 'create' ? '新建招聘需求' : '修改招聘需求'" width="min(520px, 96vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" :before-close="closeLocal">
        <el-alert v-if="localError" :title="localError" type="error" :closable="false" />
        <section v-if="reviewedEdit" aria-label="最新需求详情" class="reviewed-demand">
          <strong>最新需求详情 · {{ demandStateLabel(reviewedEdit) }}</strong>
          <p>{{ reviewedEdit.departmentName || '部门未指定' }} · {{ reviewedEdit.positionName || '岗位未指定' }} · 申请 {{ reviewedEdit.requestedHeadcount ?? '—' }} 人</p>
          <p class="event-reason">{{ reviewedEdit.requestReason || '未填写招聘原因' }}</p>
        </section>
        <strong v-if="reviewedEdit">本次输入</strong>
        <el-alert v-if="directoryError" :title="directoryError" type="error" :closable="false"><el-button link type="primary" @click="loadDirectories">重试目录</el-button></el-alert>
        <el-skeleton v-if="directoryLoading" :rows="4" animated />
        <el-form v-else label-position="top" :disabled="saving || localConflict || localUnknown" @submit.prevent>
          <el-form-item label="申请部门" required :error="localErrors.deptId"><el-select v-model="localForm.deptId" filterable fit-input-width aria-label="申请部门"><el-option v-for="dept in directories.departments" :key="dept.id" :value="dept.id" :label="dept.fullPath || dept.name" /></el-select></el-form-item>
          <el-form-item label="申请岗位" required :error="localErrors.positionId"><el-select v-model="localForm.positionId" filterable fit-input-width aria-label="申请岗位" placeholder="搜索岗位名称"><el-option v-for="job in directories.positions" :key="job.id" :value="job.id" :label="demandPositionLabel(job, directories.positions)" /></el-select></el-form-item>
          <el-form-item label="申请人数" required :error="localErrors.headcount"><el-input-number v-model="localForm.headcount" :min="1" :max="2147483647" :precision="0" aria-label="申请人数" /></el-form-item>
          <el-form-item label="招聘原因" required :error="localErrors.reason"><el-input v-model="localForm.reason" type="textarea" :rows="3" maxlength="1000" show-word-limit aria-label="招聘原因" /></el-form-item>
        </el-form>
        <p v-if="!directoryLoading && !directoryError && !formSubmitAction && !localUnknown && !localConflict" class="muted">{{ current?.id === localDemandId && current?.submissionIssue || '尚无可用审核人，可先存草稿。' }}</p>
        <template #footer>
          <el-button :disabled="saving" @click="closeLocal()">{{ localUnknown ? '关闭' : '取消' }}</el-button>
          <template v-if="localMode === 'edit' && localConflict">
            <el-button :type="reviewedEdit ? 'default' : 'primary'" :disabled="!canRead || saving" :loading="detailLoading" @click="reviewLocalEdit">核对最新记录</el-button>
            <el-button v-if="reviewedEdit && !reviewedEdit.deletedAt && canEdit && canLocalAction('edit')" type="primary" :disabled="saving || detailLoading" @click="continueLocalEdit">继续修改</el-button>
          </template>
          <template v-else>
            <el-button :type="localUnknown || !formSubmitAction ? 'primary' : 'default'" :loading="saving" :disabled="!canEdit || localConflict || directoryLoading || !!directoryError" @click="saveLocal()">{{ localUnknown ? '核对保存结果' : '存草稿' }}</el-button>
            <el-button v-if="!localUnknown && formSubmitAction" type="primary" :loading="saving" :disabled="!canEdit || localConflict || directoryLoading || !!directoryError" @click="saveLocal(formSubmitAction)">{{ formSubmitLabel }}</el-button>
          </template>
        </template>
      </el-dialog>
      <el-dialog :model-value="localAction !== null" :title="localAction ? LOCAL_DEMAND_ACTION_LABELS[localAction] : ''" width="min(480px, 96vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" :before-close="closeLocal">
        <p v-if="current" class="event-reason">{{ current.departmentName }} / {{ demandName(current) }} · 申请 {{ current.requestedHeadcount }} 人</p>
        <el-alert v-if="localAction === 'withdraw'" title="撤销后不再供新录用选用；历史录用依据及已占名额保留。" type="warning" :closable="false" />
        <el-alert v-if="localAction === 'restore'" :title="current?.approvedAt ? '恢复后沿用原审批、招聘进度和已占名额。' : '恢复为草稿，核对后重新提交审核。'" type="info" :closable="false" />
        <el-alert v-if="localActionError && (localAction !== 'restore' || localActionBlocked)" :title="localActionError" type="error" :closable="false"><el-button v-if="localActionBlocked" link type="primary" :disabled="saving || detailLoading" @click="reviewLocalAction">刷新详情，保留意见</el-button></el-alert>
        <el-form label-position="top" :disabled="saving || localActionBlocked" @submit.prevent="submitLocalAction"><el-form-item :label="localActionReasonLabel" :required="localActionNeedsReason" :error="localActionBlocked ? '' : localActionError"><el-input v-model="localActionReason" :aria-label="localActionReasonLabel" type="textarea" :rows="3" maxlength="1000" show-word-limit @input="localActionError = ''" /></el-form-item></el-form>
        <template #footer><el-button :disabled="saving" @click="closeLocal()">取消</el-button><el-button type="primary" :loading="saving" :disabled="localActionBlocked || !localAction || !canLocalAction(localAction)" @click="submitLocalAction">{{ localAction ? LOCAL_DEMAND_ACTION_LABELS[localAction] : '' }}</el-button></template>
      </el-dialog>
      <el-dialog v-model="syncOpen" title="同步钉钉招聘需求" width="min(480px, 96vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" :before-close="async (done: () => void) => { if (await leave.prepareToLeave()) done(); }">
        <el-form label-position="top" :disabled="saving" @submit.prevent="syncSource"><el-form-item label="原单创建日期范围" required :error="syncError"><el-date-picker v-model="syncDates" :disabled="!!syncIntent" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" /></el-form-item></el-form>
        <el-button v-if="syncIntent || syncStorageError" link type="primary" :disabled="saving" @click="startNewSync">另开一批同步</el-button>
        <el-alert v-if="syncStorageError" :title="syncStorageError" type="warning" :closable="false" />
        <template #footer><el-button :disabled="saving" @click="async () => { if (await leave.prepareToLeave()) syncOpen = false; }">{{ syncIntent ? '关闭，保留本次' : '取消' }}</el-button><el-button type="primary" :loading="saving" :disabled="!canEdit || !connection?.configured" @click="syncSource">{{ syncActionLabel }}</el-button></template>
      </el-dialog>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.recruitment-demands { min-width: 0; }
.recruitment-demands :deep(.el-alert) { margin-bottom: 10px; }
.recruitment-demands :deep(.el-select) { min-width: 170px; max-width: 100%; }
.recruitment-demands :deep(.el-alert p) { margin: 6px 0; overflow-wrap: anywhere; }
.muted { font-size: 12px; color: var(--el-text-color-secondary); overflow-wrap: anywhere; }
.mobile-result-list-stack { display: grid; gap: 10px; }
dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 10px 12px; font-size: 13px; overflow-wrap: anywhere; }
dt { color: var(--el-text-color-secondary); } dd { margin: 0; }
h3 { font-size: 14px; margin: 0 0 12px; }
section { border-top: 1px solid var(--el-border-color-lighter); margin-top: 18px; padding-top: 16px; }
.issues { padding-left: 18px; font-size: 13px; color: var(--el-color-warning-dark-2); overflow-wrap: anywhere; }
.mapping-section :deep(.el-select) { width: 100%; }
.event-reason { white-space: pre-wrap; overflow-wrap: anywhere; }
.demand-summary { margin: 0 0 16px; padding: 0; border: 0; }
.demand-summary header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.demand-summary h2 { margin: 0; font-size: 18px; line-height: 1.5; overflow-wrap: anywhere; }
.demand-name { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; min-width: 0; }
.demand-summary header :deep(.el-tag) { flex-shrink: 0; }
.demand-summary dd { color: var(--el-text-color-primary); }
.return-reason { padding: 10px 12px; background: var(--el-color-warning-light-9); border-radius: 4px; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
.demand-more-information { margin-top: 16px; }
.demand-more-information section { border: 0; margin: 0; padding: 4px 0; }
.demand-reference { user-select: all; overflow-wrap: anywhere; margin-right: 8px; }
.local-demand-dialog :deep(.el-select) { width: 100%; min-width: 0; }
.reviewed-demand { margin: 0 0 12px; padding: 10px 12px; border: 0; background: var(--el-fill-color-light); overflow-wrap: anywhere; }
.reviewed-demand p { margin: 4px 0 0; }
@media (max-width: 768px) {
  .recruitment-demands :deep(.el-form--inline .el-form-item) { display: flex; margin-right: 0; }
  .recruitment-demands :deep(.el-select), .recruitment-demands :deep(.el-date-editor) { width: 100%; min-width: 0; }
}
</style>
