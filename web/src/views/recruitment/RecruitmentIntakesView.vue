<script setup lang="ts">
import IntakeMailAttachments from './components/IntakeMailAttachments.vue';
import IntakeMergeDialog from './components/IntakeMergeDialog.vue';
import IntakeUndoMergeDialog from './components/IntakeUndoMergeDialog.vue';
import { intakeCanMerge,intakeMatchHint } from './intake-presentation';
import ConfigurationLink from '@/components/common/ConfigurationLink.vue';
import RecruitmentMailboxProgress from './components/RecruitmentMailboxProgress.vue';
import MailboxRunHistory from './components/MailboxRunHistory.vue';
import RecruitmentMailReviewPanel from './components/RecruitmentMailReviewPanel.vue';
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import { Refresh, Upload } from '@element-plus/icons-vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import QueryFilterPanel from '@/components/common/QueryFilterPanel.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import RecruitmentIntakeDraftForm from './components/RecruitmentIntakeDraftForm.vue';
import RecruitmentIntakeResume from './components/RecruitmentIntakeResume.vue';
import { usePagination } from '@/composables/usePagination';
import { useAuthStore } from '@/stores/auth.store';
import { useTalentPermissions } from '@/views/talent/useTalentPermissions';
import { useRecruitmentLeaveGuard } from '@/views/talent/useRecruitmentLeaveGuard';
import { useRecruitmentIntake } from './useRecruitmentIntake';
import { useRecruitmentMailbox } from './useRecruitmentMailbox';
import { recruitmentIntakesApi } from '@/api/recruitment-intakes.api';
import { talentResumeApi } from '@/api/talent-resume.api';
import { recruitmentPostingsApi } from '@/api/recruitment-postings.api';
import { recruitmentDemandsApi } from '@/api/recruitment-demands.api';
import { talentRecruitmentApi } from '@/api/talent-recruitment.api';
import { TALENT_SOURCE_CHANNELS, TALENT_SOURCE_LABELS, APPLICATION_STAGE_LABELS, type TalentRecruitmentOwner } from '@/types/talent.types';
import type { IntakeConfirm, IntakeFields, IntakePendingReason, IntakeState, IntakeUndoKind, RecruitmentIntake, RecruitmentPosting } from '@/types/recruitment-intake.types';
import type { RecruitmentDemandDirectories, RecruitmentDemandView } from '@/types/recruitment-demand.types';
import { INTAKE_FIELD_LABELS, INTAKE_PARSE_LABELS, INTAKE_PENDING_REASON_LABELS, INTAKE_STATE_LABELS, INTAKE_UNDO_LABELS, intakeUndoKind, intakeError, intakeEventLabel, intakeIssueLabel, intakeMappingHistory, intakeResultTarget, intakeListName, intakeListTime, intakeListMaterial, intakeHasMaterial, intakeListParse, intakeListState, intakeListAction, intakeListDemand } from './intake-presentation';
import { formatDate } from '@/utils/date';
import { formatInterviewTime as formatFollowUpTime } from '@/views/talent/interview-time';
import { demandName, demandOptionLabel } from './demand-presentation';
import { formatRecruitmentTime } from './recruitment-time';

const auth = useAuthStore(), route = useRoute(), router = useRouter(), { canEdit } = useTalentPermissions();
const rows = ref<RecruitmentIntake[]>([]), loading = ref(false), listError = ref(''), referenceError = ref('');
const processingScope=ref<'pending'|'processed'|'all'>(['completed','closed'].includes(String(route.query.state))?'processed':'pending'),selectedIds=ref<string[]>([]),mergeOpen=ref(false),mergeBusy=ref(false),mergeRows=ref<RecruitmentIntake[]>([]);
const extraFilters=ref(!!route.query.ownerId||route.query.recordScope==='deleted');
const undoOpen = ref(false), undoBusy = ref(false), undoId = ref(''), undoLabel = ref(''), undoKind = ref<IntakeUndoKind>('merge');
function undoActionLabel(row: RecruitmentIntake) {
  const kind = intakeUndoKind(row);
  return kind ? INTAKE_UNDO_LABELS[kind] : '';
}
function startUndo(row: RecruitmentIntake) {
  const kind = intakeUndoKind(row);
  if (!kind || !canEdit.value || busy.value || mergeBusy.value || undoBusy.value) return;
  undoId.value = row.id;
  undoLabel.value = intakeListName(row).text;
  undoKind.value = kind;
  undoOpen.value = true;
}
async function undone(kind: IntakeUndoKind) {
  review.reset();
  processingScope.value = 'pending';
  filters.state = '';
  filters.pendingReason = '';
  filters.recordScope = 'current';
  page.value = 1;
  await loadList();
  rowNotice.value = kind === 'filing' ? '已撤销入库，收件已恢复到待处理。' : '已撤销本次合并，投递和原附件已恢复到待处理。';
}
function changeProcessingScope() {
  if (processingScope.value === 'pending' && ['completed', 'closed'].includes(filters.state)
    || processingScope.value === 'processed' && ['awaiting_resume', 'pending_review', 'needs_material'].includes(filters.state)) filters.state = '';
  changeListFilter();
}
function changeState() {
  if (filters.state) processingScope.value = ['completed', 'closed'].includes(filters.state) ? 'processed' : 'pending';
  changeListFilter();
}
function changeListFilter() {
  if (!showPendingReasonFilter.value) filters.pendingReason = '';
  page.value = 1;
  void loadList();
}
const selectedRows=computed(()=>rows.value.filter(row=>selectedIds.value.includes(row.id)));
const selectableRows=computed(()=>rows.value.filter(intakeCanMerge));
function selectRow(row:RecruitmentIntake,value:unknown){if(!canEdit.value||mergeBusy.value||!intakeCanMerge(row))return;if(value===true&&selectedIds.value.length>=20){listError.value='单次最多合并20条，请分批处理。';return;}selectedIds.value=value===true?[...new Set([...selectedIds.value,row.id])]:selectedIds.value.filter(id=>id!==row.id);}
function selectPage(value:unknown){selectedIds.value=value===true?selectableRows.value.slice(0,20).map(row=>row.id):[];}
const mailReviewTab=ref<'uncertain'|'other'|''>(''),mailReviewRefresh=ref(0),mailReviewBusy=ref(false);
const pendingMailCount=ref<number|null>(null),pendingMailError=ref(false);
let mailCountEpoch=0;
async function loadPendingMailCount(){
  if(!canEdit.value)return;const epoch=++mailCountEpoch,actor=auth.user?.id;pendingMailError.value=false;
  try{const result=await recruitmentIntakesApi.mailReviews({page:1,pageSize:1,classification:'uncertain'});
    if(epoch!==mailCountEpoch||actor!==auth.user?.id||!canEdit.value)return;
    if(!Number.isInteger(result.total)||result.total<0)throw new Error('Invalid mail count');pendingMailCount.value=result.total;
  }catch{if(epoch===mailCountEpoch){pendingMailCount.value=null;pendingMailError.value=true;}}
}
async function refreshIntakes(){if(mailReviewTab.value)mailReviewRefresh.value++;await Promise.all([loadList(),loadPendingMailCount()]);}
async function afterMailSynced(){await refreshIntakes();}
async function openClassifiedIntake(id:string){await loadList();await open(id);}
const { page, pageSize, total, pageSizeOptions } = usePagination();
function routeState(): IntakeState | '' { const value = route.query.state; return typeof value === 'string' && Object.prototype.hasOwnProperty.call(INTAKE_STATE_LABELS, value) ? value as IntakeState : ''; }
function routeWorkQueue(): 'review' | 'assignment' | '' { return route.query.workQueue === 'review' || route.query.workQueue === 'assignment' ? route.query.workQueue : ''; }
const filters = reactive({ state: routeState(), pendingReason: '' as IntakePendingReason | '', workQueue: routeWorkQueue(), keyword: typeof route.query.keyword==='string'?route.query.keyword:'', ownerId: typeof route.query.ownerId === 'string' ? route.query.ownerId : '', sourceChannel: '', recordScope:route.query.recordScope==='deleted'?'deleted' as const:'current' as const });
const showPendingReasonFilter = computed(() => processingScope.value === 'pending' && filters.recordScope === 'current');
const workQueueLabel = computed(() => filters.workQueue === 'assignment' ? '待归岗位' : filters.workQueue === 'review' ? '待核对简历' : '');
const contextScopeName = ref('');
const hasContextScope = computed(() => typeof route.query.demandId === 'string' || typeof route.query.postingId === 'string');
const { mailboxes, selectedMailboxId, mailboxConfigured, mailboxError, syncing, mailMessage, mailboxesLoading,
  loadMailboxes, syncMailbox,readMailboxStatus,readAutomationStatus,progress,lastSyncedAt,reading,automation,automationError } = useRecruitmentMailbox(canEdit, afterMailSynced);
const mailboxHistory=ref(false);
const hasUsableMailbox = computed(() => mailboxes.value.some(row => row.enabled && row.configured));
const mailboxReadLabel=computed(()=>reading.value?'收取邮件':progress.value&&['partial','failed','interrupted'].includes(progress.value.status)?'重试读取':progress.value?.hasMore?'继续读取':'收取邮件');
const resumeConfigurationMissing = ref(false),rowActionBusy=ref(''),rowNotice=ref('');
let trashEpoch=0;
const owners = ref<TalentRecruitmentOwner[]>([]), postings = ref<RecruitmentPosting[]>([]), demands = ref<RecruitmentDemandView[]>([]);
const selectedDemand = ref<RecruitmentDemandView | null>(null);
let demandLabelEpoch = 0;
const directories = ref<RecruitmentDemandDirectories>({ departments: [], positions: [] });
let listEpoch = 0, refsEpoch = 0;
let selectionEpoch = 0, ownerQuery = 0, postingQuery = 0, demandQuery = 0, awaitingQuery = 0;
async function loadList() {
  if (!canEdit.value) return;
  const token = ++listEpoch; loading.value = true; listError.value = '';selectedIds.value=[];
  try {
    const result = await recruitmentIntakesApi.list({ page: page.value, pageSize: pageSize.value, state: filters.state || undefined,
      processingScope:filters.recordScope==='deleted'?'all':processingScope.value,grouped:filters.recordScope!=='deleted',recordScope:filters.recordScope,workQueue: filters.workQueue || undefined,
      pendingReason: showPendingReasonFilter.value ? filters.pendingReason || undefined : undefined,
      keyword: filters.keyword.trim() || undefined, ownerId: filters.ownerId || undefined, sourceChannel: filters.sourceChannel || undefined,
      ...(typeof route.query.demandId === 'string' ? { demandId: route.query.demandId } : {}), ...(typeof route.query.postingId === 'string' ? { postingId: route.query.postingId } : {}) });
    if (token !== listEpoch || !canEdit.value) return; const lastPage=Math.max(1,Math.ceil(result.total/pageSize.value));if(page.value>lastPage){page.value=lastPage;await loadList();return;}rows.value = result.items; total.value = result.total;
  } catch (cause) { if (token === listEpoch) { rows.value = []; total.value = 0; listError.value = intakeError(cause); } }
  finally { if (token === listEpoch) loading.value = false; }
}
async function clearWorkQueue() {
  filters.workQueue = ''; filters.ownerId = ''; page.value = 1;
  const query = { ...route.query }; delete query.workQueue; delete query.ownerId;
  await router.replace({ query });
}
async function resetFilters() {
  processingScope.value='pending';extraFilters.value=false;
  Object.assign(filters, { state: '', pendingReason: '', workQueue: '', keyword: '', ownerId: '', sourceChannel: '',recordScope:'current' }); page.value = 1;
  const query = { ...route.query }; delete query.state; delete query.workQueue; delete query.ownerId;delete query.recordScope;delete query.keyword;
  if (route.query.state || route.query.workQueue || route.query.ownerId || route.query.recordScope || route.query.keyword) await router.replace({ query }); else await loadList();
}
async function loadContextScope() {
  const demandId = route.query.demandId, postingId = route.query.postingId;
  contextScopeName.value = typeof postingId === 'string' ? '指定外部职位' : typeof demandId === 'string' ? '指定招聘需求' : '';
  try {
    if (typeof postingId === 'string') { const row = await recruitmentPostingsApi.detail(postingId); if (route.query.postingId === postingId) contextScopeName.value = `外部职位：${row.name}`; }
    else if (typeof demandId === 'string') { const row = await recruitmentDemandsApi.detail(demandId); if (route.query.demandId === demandId) contextScopeName.value = `招聘需求：${[row.departmentName, demandName(row)].filter(Boolean).join(' / ')}`; }
  } catch { /* Keep the visible context when its label cannot be loaded. */ }
}
async function clearContextScope() {
  const query = { ...route.query }; delete query.demandId; delete query.postingId; page.value = 1;
  await router.replace({ query });
}
async function viewAllIntakes() {
  processingScope.value='all';
  Object.assign(filters, { state: '', pendingReason: '', workQueue: '', keyword: '', ownerId: '', sourceChannel: '',recordScope:'current' }); page.value = 1;
  const query = { ...route.query }; for (const key of ['state', 'workQueue', 'ownerId', 'demandId', 'postingId']) delete query[key];
  await router.replace({ query }); await loadList();
}
const review = useRecruitmentIntake(loadList);
const { current, opened, loading: detailLoading, busy, editable, error, result, blocked, unknown, draft, form, application,
  fieldErrors, phone, reuseExisting, existingProfile, existingApplications, existingApplicationId, existingLoading, existingError,
  chosenSuggestions, closeReason, followUpPlanAction, existingFollowUpPlan,
  followUpSources, followUpSourceIntakeId, selectedFollowUpSource, followUpSourceError } = review;
const leave = useRecruitmentLeaveGuard({ dirty: () => (opened.value && (review.dirty.value||review.mergeSources.value.length>0)) || unknown.value, busy: () => busy.value || mergeBusy.value || syncing.value || !!rowActionBusy.value,
  discard: () => { if (!unknown.value) review.reset(); } });
const completedTarget = computed(() => current.value?.deletedAt?null:intakeResultTarget(current.value));
const selectedExistingApplication = computed(() => existingApplications.value.find(item => item.id === existingApplicationId.value));
const existingTarget = computed(() => intakeResultTarget({ candidateId: existingProfile.value?.id, applicationId: selectedExistingApplication.value?.id }));
const existingSourceLabel = computed(() => selectedExistingApplication.value?.sourceChannel ? TALENT_SOURCE_LABELS[selectedExistingApplication.value.sourceChannel] : '待核对');
const matchingApplications = computed(() => existingApplications.value.filter(row => row.deptId === application.deptId && row.positionName === application.positionName));
const terminal = computed(() => !!current.value && (!!current.value.deletedAt || !!current.value.associatedToId || ['completed', 'closed'].includes(current.value.state)));
const suggestions = computed(() => Object.entries(current.value?.parseResult?.fields || {}).filter(([field]) => Object.prototype.hasOwnProperty.call(INTAKE_FIELD_LABELS, field)));
const uploadedFileId = ref('');
const detailMode = ref<'resume' | 'review'>('review');
const hasMaterialPane = computed(() => !!current.value || form.state !== 'awaiting_resume');
const materialIssues = computed(() => [...new Set(current.value?.issues || [])].filter(issue => !['source_unverified', 'posting_unverified'].includes(issue)));
const awaitingRows = ref<RecruitmentIntake[]>([]), awaitingId = ref(''), awaitingError = ref(''), associating = ref(false);
const closing = ref(false);
const unverifiedPosting = computed(() => postings.value.some(row => row.id === form.postingId && !row.verifiedIdentity));
const destination = ref<IntakeConfirm['mode']>('candidate_only');
const starting = ref(false);
const receiptSettings = ref<string[]>([]);
const contextError = ref('');
const finalMode = computed(() => review.confirmIntent.value?.mode || destination.value);
const finalLabel = computed(() => {
  if (unknown.value) return '核对入库结果';
  if (finalMode.value === 'candidate_only') return '存入人才库';
  return existingApplicationId.value ? '关联已有应聘' : '入库并建立应聘';
});
function handleRow(row: RecruitmentIntake) { if(row.deletedAt){void open(row.id);return;}if(intakeCanMerge(row)&&row.filingCheck&&row.state!=='awaiting_resume'||intakeListAction(row)==='核对合并'){void openMerge([row]);return;}const target = row.state === 'completed'||row.associatedToId&&row.candidateId ? intakeResultTarget(row) : null; if (target) void router.push(target); else void open(row.associatedToId || row.id); }
async function openMerge(sources:RecruitmentIntake[]=selectedRows.value){
  if(sources.length>20){listError.value='单次最多合并20条，请分批处理。';return;}
  if(!canEdit.value||mergeBusy.value||!sources.length||sources.length>20||sources.some(row=>!intakeCanMerge(row)))return;
  if(!await leave.prepareToLeave())return;
  if(opened.value)return;
  mergeRows.value=sources;mergeOpen.value=true;
}
async function merged(count:number){selectedIds.value=[];await loadList();rowNotice.value=`已将 ${count} 条投递归入同一人才，原资料和各次投递记录保留。`;}

async function changeTrash(row:RecruitmentIntake,restore=false){
  if(!canEdit.value||busy.value||rowActionBusy.value)return;
  if(opened.value&&!await leave.prepareToLeave())return;
  const epoch=++trashEpoch,actor=auth.user?.id;rowActionBusy.value=row.id;rowNotice.value='';
  try{
    if(!restore)await ElMessageBox.confirm('仅删除HRM收件记录，可在已删除中恢复；不会删除原邮件、人才或应聘。','删除收件',{confirmButtonText:'删除',cancelButtonText:'取消',type:'warning',closeOnClickModal:false});
    if(epoch!==trashEpoch||actor!==auth.user?.id||!canEdit.value)return;
    const result=await (restore?recruitmentIntakesApi.restore(row.id,row.revision):recruitmentIntakesApi.remove(row.id,row.revision));
    if(epoch!==trashEpoch||actor!==auth.user?.id||!canEdit.value)return;
    if(opened.value&&current.value?.id===row.id){await review.open(result.id);detailMode.value=restore?'review':'resume';}
    await loadList();rowNotice.value=restore?'收件已恢复。':'收件已删除，可在已删除中恢复。';
  }catch(cause){if(epoch===trashEpoch&&cause!=='cancel'&&cause!=='close')listError.value=intakeError(cause)+' 请刷新列表核对结果，不会自动重试删除或恢复。';}
  finally{if(epoch===trashEpoch)rowActionBusy.value='';}
}

async function references(keyword = '') {
  if (!canEdit.value) return;
  const token = ++refsEpoch, peopleToken = ++ownerQuery, jobsToken = ++postingQuery; referenceError.value = '';
  try {
    const [people, catalog, jobs] = await Promise.all([talentRecruitmentApi.owners({ keyword, pageSize: 50 }), recruitmentDemandsApi.directories(), recruitmentPostingsApi.list({ page: 1, pageSize: 20 })]);
    if (token !== refsEpoch || !canEdit.value) return;
    if (peopleToken === ownerQuery) owners.value = people.items;
    directories.value = catalog;
    if (jobsToken === postingQuery) postings.value = jobs.items;
  } catch (cause) { if (token === refsEpoch) referenceError.value = intakeError(cause); }
}
async function searchOwners(keyword: string) {
  const token = ++ownerQuery, context = refsEpoch;
  try { const result = await talentRecruitmentApi.owners({ keyword, pageSize: 50 }); if (token === ownerQuery && context === refsEpoch && canEdit.value) owners.value = result.items; }
  catch (cause) { if (token === ownerQuery && context === refsEpoch) referenceError.value = intakeError(cause); }
}
async function searchPostings(keyword = '') {
  const token = ++postingQuery, context = refsEpoch;
  try { const result = await recruitmentPostingsApi.list({ keyword: keyword || undefined, page: 1, pageSize: 20 }); if (token === postingQuery && context === refsEpoch && canEdit.value) postings.value = result.items; }
  catch (cause) { if (token === postingQuery && context === refsEpoch) referenceError.value = intakeError(cause); }
}
async function searchDemands(keyword = '') {
  const token = ++demandQuery, context = refsEpoch;
  try { const result = await recruitmentDemandsApi.intentOptions({ keyword: keyword || undefined, page: 1, pageSize: 20 }); if (token === demandQuery && context === refsEpoch && canEdit.value) {
    const items = result.items.filter(row => row.usable);
    demands.value = selectedDemand.value?.id === form.demandId && !items.some(row => row.id === form.demandId) ? [selectedDemand.value, ...items] : items;
  } }
  catch (cause) { if (token === demandQuery && context === refsEpoch) referenceError.value = intakeError(cause); }
}
async function hydrateDemandLabel() {
  const id = form.demandId, token = ++demandLabelEpoch, actor = auth.user?.id;
  selectedDemand.value = null;
  if (!id || !opened.value || !canEdit.value) return;
  try {
    const row = await recruitmentDemandsApi.detail(id);
    if (token !== demandLabelEpoch || actor !== auth.user?.id || !canEdit.value || !opened.value || form.demandId !== id || row.id !== id) return;
    selectedDemand.value = row;
    demands.value = [row, ...demands.value.filter(item => item.id !== id)];
  } catch { /* The saved association remains; never guess a missing business label. */ }
}
async function useDemand(id: string) {
  const token = ++selectionEpoch;
  if (id) await resolveDemand(id, token); else form.demandId = '';
}
async function resolveDemand(id: string, token: number) {
  try { const row = await recruitmentDemandsApi.detail(id); if (token !== selectionEpoch || !canEdit.value || !opened.value) return;
    if (!row.usable || row.sourceState !== 'approved' || !row.deptId || !row.positionName) { referenceError.value = '该需求当前不可用，请重新核对。'; return; }
    const before = JSON.stringify([form.demandId, form.positionName, application.deptId, application.positionName]);
    if ((application.deptId && application.deptId !== row.deptId) || (application.positionName.trim() && application.positionName.trim() !== row.positionName) || (form.positionName.trim() && form.positionName.trim() !== row.positionName)) {
      try { await ElMessageBox.confirm(`所选需求为“${row.departmentName || '已核对部门'} / ${demandName(row)}”，本次应聘沿用获批岗位“${row.positionName}”。是否使用该需求的部门和岗位？`, '核对收件归属', { confirmButtonText: '使用该需求部门和岗位', cancelButtonText: '保留原输入', type: 'warning' }); }
      catch { return; }
    }
    if (token !== selectionEpoch || !canEdit.value || !opened.value || before !== JSON.stringify([form.demandId, form.positionName, application.deptId, application.positionName])) return;
    demands.value = [row, ...demands.value.filter(item => item.id !== row.id)]; form.demandId = row.id;
    form.positionName = row.positionName || ''; application.positionName = row.positionName || ''; application.deptId = row.deptId || '';
    referenceError.value = '';
  } catch (cause) { if (token === selectionEpoch) referenceError.value = intakeError(cause); }
}
async function choosePosting(id: string) {
  const token = ++selectionEpoch; form.postingId = id;
  if (!id) return;
  try { const row = await recruitmentPostingsApi.detail(id); if (token !== selectionEpoch || !canEdit.value || !opened.value || form.postingId !== id) return;
    postings.value = [row, ...postings.value.filter(item => item.id !== row.id)];
    if (row.active && row.verifiedIdentity) { form.ownerId = row.ownerId; application.ownerId = row.ownerId; await resolveDemand(row.demandId, token); }
    else referenceError.value = '外部职位身份尚未核实，仅保留来源线索；岗位和需求请经办确认。';
  } catch (cause) { if (token === selectionEpoch) referenceError.value = intakeError(cause); }
}
async function start(state: 'awaiting_resume' | 'pending_review') {
  if (!canEdit.value || busy.value || starting.value) return;
  if (unknown.value) { opened.value = true; return; }
  if (!await leave.prepareToLeave()) return;
  if (route.query.intakeId) {
    const query = { ...route.query }; delete query.intakeId;
    if (await router.push({ query })) return;
  }
  const token = ++selectionEpoch;
  const { postingId, demandId } = route.query;
  starting.value = true; contextError.value = ''; referenceError.value = '';
  try {
    if (!directories.value.departments.length) await references();
    const context: Partial<IntakeFields> = {};
    const posting = typeof postingId === 'string' ? await recruitmentPostingsApi.detail(postingId) : null;
    if (token !== selectionEpoch || !canEdit.value) return;
    if (posting && (!posting.active || (typeof demandId === 'string' && posting.demandId !== demandId))) {
      contextError.value = '职位已停用或归属已变更，请返回需求核对。'; return;
    }
    const linkedId = posting ? (posting.verifiedIdentity ? posting.demandId : null) : demandId;
    const demand = typeof linkedId === 'string' ? await recruitmentDemandsApi.detail(linkedId) : null;
    if (token !== selectionEpoch || !canEdit.value) return;
    if (posting) {
      context.postingId = posting.id; postings.value = [posting, ...postings.value.filter(row => row.id !== posting.id)];
      if (posting.verifiedIdentity) context.ownerId = posting.ownerId;
    }
    if (demand) {
      if (!demand.usable || demand.sourceState !== 'approved' || !demand.positionName || !demand.deptId) {
        contextError.value = '该需求当前不可收件，请返回需求核对。'; return;
      }
      context.demandId = demand.id; context.positionName = demand.positionName;
      context.applicationDraft = { deptId: demand.deptId, positionName: demand.positionName, ownerId: context.ownerId || auth.user?.id };
      demands.value = [demand, ...demands.value.filter(row => row.id !== demand.id)];
    }
    destination.value = demand ? 'candidate_application' : 'candidate_only';
    receiptSettings.value = state === 'awaiting_resume' ? ['settings'] : [];
    review.start(state, context); detailMode.value = 'review'; uploadedFileId.value = ''; closing.value = false; awaitingId.value = '';
  } catch {
    if (token === selectionEpoch) contextError.value = '无法读取关联岗位，请重试收简历。';
  } finally { starting.value = false; }
}
async function open(id: string) {
  if (unknown.value) { opened.value = true; return; }
  if (route.query.intakeId !== id) {
    await router.push({ query: { ...route.query, intakeId: id } });
    return;
  }
  if (opened.value && current.value?.id === id) return;
  if (!await leave.prepareToLeave()) return;
  await showIntake(id);
}
async function showIntake(id: string) {
  ++selectionEpoch;
  closing.value = false; awaitingId.value = ''; uploadedFileId.value = ''; await review.open(id); detailMode.value = current.value ? 'resume' : 'review';
  destination.value = current.value?.demandId || current.value?.applicationDraft?.deptId ? 'candidate_application' : 'candidate_only';
  if(review.mergeSources.value.length)destination.value='candidate_only';
  receiptSettings.value = current.value?.state === 'awaiting_resume' ? ['settings'] : [];
}
async function addNewMaterial() {
  if (!current.value?.materialExpiredAt || terminal.value || !canEdit.value) return;
  await start('pending_review');
  if (opened.value && !current.value) await router.replace({ query: { ...route.query, intakeId: undefined } });
}
async function closeDrawer(done?: () => void) {
  if (!opened.value) { done?.(); return; }
  if (busy.value) return;
  if (route.query.intakeId) {
    const query = { ...route.query }; delete query.intakeId;
    if (!await router.push({ query })) done?.();
    return;
  }
  if (await leave.prepareToLeave()) { opened.value = false; done?.(); }
}
function updateDrawer(value: boolean) {
  // beforeClose owns closing; Element Plus also emits false after the old drawer leaves.
  if (value) opened.value = true;
}
async function selectedFile(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = '';
  if (file) await review.upload(file);
}
async function findAwaiting(keyword = '') {
  const token = ++awaitingQuery, context = selectionEpoch;
  try { const response = await recruitmentIntakesApi.list({ state: 'awaiting_resume', keyword: keyword || undefined, page: 1, pageSize: 20 }); if (token === awaitingQuery && context === selectionEpoch && canEdit.value) awaitingRows.value = response.items.filter(row => row.id !== current.value?.id); }
  catch (cause) { if (token === awaitingQuery && context === selectionEpoch) awaitingError.value = intakeError(cause); }
}
async function associate() {
  const row = awaitingRows.value.find(item => item.id === awaitingId.value);
  if (!row) { awaitingError.value = '请选择原待收简历记录'; return; }
  associating.value = true; try { await review.associate(row); } finally { associating.value = false; }
}
watch([() => current.value?.parseStatus, () => current.value?.id, opened, canEdit], async ([status, , drawerOpen, editable], _, onCleanup) => {
  resumeConfigurationMissing.value = false;
  if (!drawerOpen || !editable || status !== 'failed') return;
  let currentCheck = true;
  onCleanup(() => { currentCheck = false; });
  try {
    const result = await talentResumeApi.status();
    if (currentCheck) resumeConfigurationMissing.value = result.enabled === false || result.configured === false;
  } catch {
    // Preserve the original parsing error when the status is unavailable.
  }
});
watch([canEdit, () => auth.user?.id], () => {
  selectedIds.value=[];mergeOpen.value=false;mergeRows.value=[];
  ++trashEpoch;rowActionBusy.value='';rowNotice.value='';++mailCountEpoch;pendingMailCount.value=null;pendingMailError.value=false;mailReviewTab.value='';
  ++listEpoch; ++refsEpoch; ++selectionEpoch; ++ownerQuery; ++postingQuery; ++demandQuery; ++awaitingQuery; rows.value = []; total.value = 0; owners.value = []; postings.value = []; demands.value = []; awaitingRows.value = [];
  page.value = 1;
  if (canEdit.value) { void refreshIntakes(); void references(); }
}, { immediate: true });
watch([() => route.query.keyword, () => route.query.state, () => route.query.workQueue, () => route.query.ownerId, () => route.query.recordScope, () => route.query.demandId, () => route.query.postingId], () => { ++selectionEpoch; filters.recordScope=route.query.recordScope==='deleted'?'deleted':'current';filters.keyword=typeof route.query.keyword==='string'?route.query.keyword:'';filters.state = routeState();if(filters.state)processingScope.value=['completed','closed'].includes(filters.state)?'processed':'pending';if(!showPendingReasonFilter.value)filters.pendingReason='';if(filters.recordScope==='deleted'||route.query.ownerId)extraFilters.value=true; filters.workQueue = routeWorkQueue(); filters.ownerId = typeof route.query.ownerId === 'string' ? route.query.ownerId : ''; page.value = 1; if (canEdit.value) { void loadList(); void loadContextScope(); } });
watch(canEdit, allowed => { if (allowed) void loadContextScope(); }, { immediate: true });
watch([() => route.query.action, canEdit, () => auth.user?.id], async ([action, allowed]) => {
  if (action !== 'receive' || !allowed || route.query.intakeId) return;
  const { action: _, ...query } = route.query;
  const failure = await router.replace({ query });
  if (!failure && canEdit.value && route.query.demandId === query.demandId && route.query.postingId === query.postingId) await start('pending_review');
}, { immediate: true });
watch([() => route.query.intakeId, canEdit, () => auth.user?.id], ([id, allowed]) => {
  if (!allowed) return;
  if (typeof id === 'string' && id) {
    if (!opened.value || current.value?.id !== id) void showIntake(id);
  } else if (opened.value) {
    if (unknown.value) opened.value = false;
    else review.reset();
  }
}, { immediate: true });
watch(opened, value => { if (!value) ++selectionEpoch; });
watch([() => form.demandId, () => current.value?.id, opened, () => auth.user?.id, canEdit], () => { void hydrateDemandLabel(); });
watch(fieldErrors, value => { if (Object.keys(value).length) detailMode.value = 'review'; });
onBeforeUnmount(() => { ++demandLabelEpoch; ++listEpoch; ++refsEpoch; ++selectionEpoch; ++mailCountEpoch;++trashEpoch; });
</script>

<template>
  <div class="intake-workspace">
    <section v-if="canEdit" class="intake-mailbox-panel" aria-label="招聘邮箱">
      <div class="intake-mail-controls"><strong>招聘邮箱</strong>
        <el-select :fit-input-width="true" v-if="hasUsableMailbox && mailboxes.length > 1" v-model="selectedMailboxId" aria-label="选择招聘邮箱" placeholder="选择招聘邮箱" :loading="mailboxesLoading" :disabled="syncing || mailboxesLoading" class="intake-mailbox-select">
          <el-option v-for="mailbox in mailboxes" :key="mailbox.id" :value="mailbox.id" :label="mailbox.name + (!mailbox.enabled ? '（未启用）' : !mailbox.configured ? '（未就绪）' : '')" :disabled="!mailbox.enabled || !mailbox.configured" />
        </el-select>
        <span v-else-if="selectedMailboxId" class="mailbox-hint">{{ mailboxes.find(row=>row.id===selectedMailboxId)?.name }}</span>
        <el-button v-if="hasUsableMailbox" :disabled="!selectedMailboxId || !mailboxConfigured || reading" :loading="reading" @click="syncMailbox">{{ mailboxReadLabel }}</el-button>
      </div>
      <p v-if="hasUsableMailbox&&!selectedMailboxId" class="mailbox-hint">选择邮箱后，收取其中的新邮件。</p>
      <RecruitmentMailboxProgress v-if="canEdit && selectedMailboxId && (reading || progress || lastSyncedAt || automation || automationError)" embedded :name="mailboxes.find(row=>row.id===selectedMailboxId)?.name || '招聘邮箱'" :reading="reading" :progress="progress" :last-synced-at="lastSyncedAt" :automation="automation" :automation-error="automationError" @refresh="readMailboxStatus();readAutomationStatus()" @history="mailboxHistory=true" />
      <el-alert v-if="mailboxConfigured === false" title="招聘邮箱未配置，可手工收简历。" type="info" :closable="false">
        <ConfigurationLink setting="recruitment-mail" />
      </el-alert>
      <el-alert v-if="mailboxError" :title="mailboxError" type="warning" :closable="false"><el-button link @click="loadMailboxes">重试邮箱检查</el-button></el-alert>
      <el-alert v-if="mailMessage && !progress" :title="mailMessage" type="info" :closable="false" />
    </section>
  <BusinessListPage variant="record" :loading="loading" class="intake-page">
    <template #primary-action>
      <template v-if="canEdit"><el-button type="primary" :icon="Upload" :disabled="busy || starting" @click="start('pending_review')">{{ unknown ? '继续收件' : '添加简历' }}</el-button><el-dropdown trigger="click"><el-button aria-label="更多接收操作" :disabled="busy || unknown || starting">更多</el-button><template #dropdown><el-dropdown-menu><el-dropdown-item @click="start('awaiting_resume')">登记待收</el-dropdown-item></el-dropdown-menu></template></el-dropdown>
      </template>
      <el-tooltip content="刷新收件列表"><el-button :icon="Refresh" aria-label="刷新收件列表" :disabled="!canEdit" @click="refreshIntakes" /></el-tooltip>
    </template>
    <template #summary><el-tabs v-if="canEdit" :model-value="mailReviewTab ? 'uncertain' : 'intakes'" @tab-change="value=>mailReviewTab=value==='intakes' ? '' : 'uncertain'"><el-tab-pane label="简历列表" name="intakes" :disabled="busy||syncing||mailReviewBusy"/><el-tab-pane :label="'待确认邮件 '+(pendingMailError ? '数量待核实' : pendingMailCount??'…')" name="uncertain" :disabled="busy||syncing||mailReviewBusy"/></el-tabs></template><template #filters><div v-if="canEdit&&!mailReviewTab&&filters.recordScope!=='deleted'" class="intake-processing-tools"><el-radio-group v-model="processingScope" aria-label="简历处理范围" :disabled="busy||mergeBusy" @change="changeProcessingScope"><el-radio-button value="pending">待处理</el-radio-button><el-radio-button value="processed">已处理</el-radio-button><el-radio-button value="all">全部</el-radio-button></el-radio-group><div class="intake-batch-actions"><span v-if="selectedRows.length">已选 {{ selectedRows.length }} 条（最多20条）</span><el-button :disabled="!selectedRows.length||busy||mergeBusy||loading" @click="openMerge()">合并入库</el-button><el-button v-if="selectedRows.length" link :disabled="mergeBusy" @click="selectedIds=[]">取消选择</el-button></div></div><QueryFilterPanel v-if="!mailReviewTab" :class="{'show-advanced':extraFilters}"><el-form inline @submit.prevent="page = 1; loadList()">
      <el-form-item label="记录" class="intake-advanced-filter"><el-select :fit-input-width="true" v-model="filters.recordScope" aria-label="收件记录范围" @change="changeListFilter"><el-option label="当前收件" value="current" /><el-option label="已删除" value="deleted" /></el-select></el-form-item>
      <el-form-item label="状态"><el-select :fit-input-width="true" v-model="filters.state" clearable placeholder="全部状态" aria-label="收件状态" @change="changeState"><el-option v-for="(label, state) in INTAKE_STATE_LABELS" :key="state" :value="state" :label="label" /></el-select></el-form-item>
      <el-form-item v-if="showPendingReasonFilter" label="待办原因">
        <el-select v-model="filters.pendingReason" clearable placeholder="全部原因" aria-label="待办原因" @change="changeListFilter">
          <el-option v-for="(label, reason) in INTAKE_PENDING_REASON_LABELS" :key="reason" :value="reason" :label="label" />
        </el-select>
      </el-form-item>
      <el-form-item label="关键词"><el-input v-model="filters.keyword" clearable maxlength="100" placeholder="姓名、手机号、岗位或来源" aria-label="姓名、手机号、岗位或来源线索" /></el-form-item>
      <el-form-item label="负责人" class="intake-advanced-filter"><el-select :fit-input-width="true" v-model="filters.ownerId" clearable filterable remote :remote-method="searchOwners" aria-label="筛选负责人"><el-option v-if="filters.ownerId && !owners.some(owner => owner.id === filters.ownerId)" :value="filters.ownerId" :label="filters.ownerId === auth.user?.id ? '当前经办' : '指定经办'" /><el-option v-for="owner in owners" :key="owner.id" :value="owner.id" :label="`${owner.name}${owner.employeeNo ? ` · ${owner.employeeNo}` : ''}`" /></el-select></el-form-item>
      <el-form-item label="来源" class="intake-advanced-filter"><el-select :fit-input-width="true" v-model="filters.sourceChannel" clearable aria-label="筛选来源"><el-option v-for="source in TALENT_SOURCE_CHANNELS" :key="source" :value="source" :label="TALENT_SOURCE_LABELS[source]" /></el-select></el-form-item>
      <el-form-item><el-button type="primary" @click="page = 1; loadList()">查询</el-button><el-button @click="resetFilters">重置条件</el-button><el-button class="intake-more-filters" link @click="extraFilters=!extraFilters">{{ extraFilters?'收起筛选':'更多筛选' }}<span v-if="!extraFilters&&(filters.ownerId||filters.sourceChannel||filters.recordScope==='deleted')">（已选）</span></el-button></el-form-item>
    </el-form><div v-if="hasContextScope || workQueueLabel" class="inline-actions" aria-label="当前收件范围" data-testid="intake-context-scope"><el-tag v-if="hasContextScope" closable @close="clearContextScope">{{ contextScopeName }}</el-tag><el-tag v-if="workQueueLabel" closable aria-label="工作台收件筛选" @close="clearWorkQueue">{{ workQueueLabel }}{{ filters.ownerId === auth.user?.id ? ' · 由我经办' : '' }}</el-tag><el-button link type="primary" @click="viewAllIntakes">查看全部收件</el-button></div></QueryFilterPanel></template>
    <template #feedback>
      <el-alert v-if="rowNotice" :title="rowNotice" type="success" :closable="false" />
      <RecruitmentMailReviewPanel v-if="canEdit&&mailReviewTab" :classification="mailReviewTab" :refresh-key="mailReviewRefresh" @close="mailReviewTab=''" @busy="mailReviewBusy=$event" @changed="loadPendingMailCount" @open-intake="openClassifiedIntake" />
      <el-alert v-if="!canEdit" title="简历接收仅供招聘经办办理" type="error" :closable="false" />
<div v-if="mailReviewTab" class="inline-actions"><el-button link :disabled="mailReviewBusy" @click="mailReviewTab=mailReviewTab==='other' ? 'uncertain' : 'other'">{{ mailReviewTab==='other' ? '返回待确认邮件' : '其他邮件' }}</el-button></div>
      <el-alert v-if="contextError" :title="contextError" type="error" :closable="false" />
      <el-alert v-if="listError" :title="listError" type="error" :closable="false"><el-button link @click="loadList">重试列表</el-button></el-alert>
    </template>
    <template #desktop-list><el-table v-if="!mailReviewTab" :data="rows" height="100%" class="app-table" :empty-text="listError ? '列表读取失败' : processingScope==='pending'?'暂无待处理简历':'暂无收件'">
      <el-table-column width="46"><template #header><el-checkbox :model-value="!!selectableRows.length&&selectedIds.length===Math.min(20,selectableRows.length)" :indeterminate="selectedIds.length>0&&selectedIds.length<Math.min(20,selectableRows.length)" :disabled="mergeBusy||!selectableRows.length" aria-label="选择本页待处理收件" @change="selectPage"/></template><template #default="{row}"><el-checkbox :model-value="selectedIds.includes(row.id)" :disabled="mergeBusy||!intakeCanMerge(row as RecruitmentIntake)||selectedIds.length>=20&&!selectedIds.includes(row.id)" :aria-label="'选择收件：'+intakeListName(row as RecruitmentIntake).text" @change="value=>selectRow(row as RecruitmentIntake,value)"/></template></el-table-column>
      <el-table-column label="姓名 / 邮件主题" min-width="190"><template #default="{ row }"><strong>{{ intakeListName(row as RecruitmentIntake).text }}</strong><div v-if="intakeMatchHint(row as RecruitmentIntake)" class="row-match">{{ intakeMatchHint(row as RecruitmentIntake) }}</div><small v-if="intakeListName(row as RecruitmentIntake).identified" class="identified">识别待核对</small><div class="row-secondary">{{ intakeListMaterial(row as RecruitmentIntake) }} · {{ intakeListParse(row as RecruitmentIntake) }}</div><div class="row-secondary">{{ TALENT_SOURCE_LABELS[row.sourceChannel as keyof typeof TALENT_SOURCE_LABELS] || '来源待核实' }} · {{ row.transport === 'email' ? row.mail?.mailboxName || '邮件' : '手工登记' }}</div></template></el-table-column>
      <el-table-column label="岗位 / 需求" min-width="120"><template #default="{ row }"><span>{{ intakeListDemand(row as RecruitmentIntake).position }}</span><div class="row-secondary">{{ intakeListDemand(row as RecruitmentIntake).context }}</div></template></el-table-column>
      <el-table-column label="收件时间（北京时间）" width="154"><template #default="{ row }"><div>{{ intakeListTime(row as RecruitmentIntake).text }}</div><small v-if="row.transport !== 'email'" class="muted">登记时间</small></template></el-table-column>
      <el-table-column label="办理状态" min-width="110"><template #default="{ row }"><el-tag :type="intakeListState(row as RecruitmentIntake).type" effect="plain">{{ intakeListState(row as RecruitmentIntake).label }}</el-tag><div v-if="row.pendingReason && !row.deletedAt" class="row-secondary">{{ INTAKE_PENDING_REASON_LABELS[row.pendingReason as IntakePendingReason] }}</div><div v-if="row.parseStatus === 'failed' && ['pending_review', 'needs_material'].includes(row.state) && intakeHasMaterial(row as RecruitmentIntake)" class="row-secondary">可重试解析或手工核对</div><div v-if="row.nextFollowUpAt" class="row-secondary">跟进 {{ formatFollowUpTime(row.nextFollowUpAt).slice(0, 16) }}</div></template></el-table-column>
      <el-table-column label="操作" width="94" fixed="right"><template #default="{ row }"><div class="row-actions"><el-button link type="primary" @click="handleRow(row as RecruitmentIntake)">{{ intakeListAction(row as RecruitmentIntake) }}</el-button><el-button v-if="!row.deletedAt && row.state === 'completed' && intakeResultTarget(row as RecruitmentIntake)" link @click="open(row.id)">查看简历</el-button><el-button v-if="row.deletedAt" link type="primary" :disabled="!!rowActionBusy" @click="changeTrash(row as RecruitmentIntake,true)">恢复</el-button><el-dropdown v-else trigger="click"><el-button link :disabled="!!rowActionBusy || busy">更多</el-button><template #dropdown><el-dropdown-menu><el-dropdown-item v-if="undoActionLabel(row as RecruitmentIntake)" :disabled="undoBusy||busy||mergeBusy" @click="startUndo(row as RecruitmentIntake)">{{ undoActionLabel(row as RecruitmentIntake) }}</el-dropdown-item><el-dropdown-item v-if="intakeCanMerge(row as RecruitmentIntake)" :disabled="mergeBusy" @click="openMerge([row as RecruitmentIntake])">合并入库</el-dropdown-item><el-dropdown-item :disabled="row.parseStatus==='processing' || !!rowActionBusy" @click="changeTrash(row as RecruitmentIntake)">删除</el-dropdown-item></el-dropdown-menu></template></el-dropdown></div></template></el-table-column>
    </el-table></template>
    <template #mobile-list><div v-if="!mailReviewTab" class="intake-mobile"><el-empty v-if="!loading && !rows.length" :description="listError ? '列表读取失败' : '暂无收件'" /><MobileResultCard v-for="row in rows" :key="row.id"><template #title><el-checkbox :model-value="selectedIds.includes(row.id)" :disabled="mergeBusy||!intakeCanMerge(row)||selectedIds.length>=20&&!selectedIds.includes(row.id)" :aria-label="'选择收件：'+intakeListName(row).text" @change="value=>selectRow(row,value)"/><span>{{ intakeListName(row).text }}</span><small v-if="intakeListName(row).identified" class="identified">识别待核对</small></template><template #status><el-tag :type="intakeListState(row).type" effect="plain">{{ intakeListState(row).label }}</el-tag></template><dl><template v-if="row.pendingReason && !row.deletedAt"><dt>待办原因</dt><dd>{{ INTAKE_PENDING_REASON_LABELS[row.pendingReason] }}</dd></template><template v-if="intakeMatchHint(row)"><dt>人才关联</dt><dd class="row-match">{{ intakeMatchHint(row) }}</dd></template><dt>岗位 / 需求</dt><dd>{{ intakeListDemand(row).position }}<div class="row-secondary">{{ intakeListDemand(row).context }}</div></dd><dt>{{ intakeListTime(row).label }}</dt><dd>{{ intakeListTime(row).text }}</dd><dt>简历</dt><dd>{{ intakeListMaterial(row) }} · {{ intakeListParse(row) }}<div v-if="row.parseStatus === 'failed' && ['pending_review', 'needs_material'].includes(row.state) && intakeHasMaterial(row)" class="row-secondary">可重试解析或手工核对</div></dd><dt>来源</dt><dd>{{ TALENT_SOURCE_LABELS[row.sourceChannel as keyof typeof TALENT_SOURCE_LABELS] || '待核实' }} · {{ row.transport === 'email' ? row.mail?.mailboxName || '邮件' : '手工登记' }}</dd><template v-if="row.nextFollowUpAt"><dt>跟进</dt><dd>{{ formatFollowUpTime(row.nextFollowUpAt).slice(0, 16) }}</dd></template></dl><template #actions><el-button link type="primary" @click="handleRow(row)">{{ intakeListAction(row) }}</el-button><el-button v-if="!row.deletedAt && row.state === 'completed' && intakeResultTarget(row)" link @click="open(row.id)">查看简历</el-button><el-button v-if="row.deletedAt" link type="primary" :disabled="!!rowActionBusy" @click="changeTrash(row,true)">恢复</el-button><el-dropdown v-else trigger="click"><el-button link :disabled="!!rowActionBusy || busy">更多</el-button><template #dropdown><el-dropdown-menu><el-dropdown-item v-if="undoActionLabel(row)" :disabled="undoBusy||busy||mergeBusy" @click="startUndo(row)">{{ undoActionLabel(row) }}</el-dropdown-item><el-dropdown-item v-if="intakeCanMerge(row)" :disabled="mergeBusy" @click="openMerge([row])">合并入库</el-dropdown-item><el-dropdown-item :disabled="row.parseStatus==='processing' || !!rowActionBusy" @click="changeTrash(row)">删除</el-dropdown-item></el-dropdown-menu></template></el-dropdown></template></MobileResultCard></div></template>
    <template #pagination><ListPagination v-if="!mailReviewTab" v-model:current-page="page" v-model:page-size="pageSize" :page-sizes="pageSizeOptions" :total="total" @change="loadList" /></template>
    <template #detail><BusinessDetailDrawer :model-value="opened" @update:model-value="updateDrawer" :title="current ? '简历接收详情' : form.state === 'awaiting_resume' ? '登记待收' : '添加简历'" variant="wide" :loading="detailLoading" :saving="busy" :before-close="closeDrawer">
      <el-alert v-if="review.mergeSources.value.length" :title="'本次合并办理 '+(review.mergeSources.value.length+1)+' 条投递，核对后统一入库；各次岗位和来源保留。'" type="info" :closable="false"><el-button link :disabled="busy||unknown" @click="review.mergeSources.value=[]">取消合并</el-button></el-alert><el-alert v-if="error" :title="error" type="error" :closable="false" />
      <el-alert v-if="current?.deletedAt" :title="current.materialExpiredAt ? '收件已删除；恢复只恢复收件记录，已清理材料不会找回' : '收件已删除，可恢复后继续办理'" type="info" :closable="false" />
      <el-alert v-if="current?.materialExpiredAt" :title="current.materialRemovedAt?'原收件材料已清理，收件记录仍保留；原邮箱邮件不受影响':'原收件材料到期，正在清理；收件记录仍保留'" type="info" :closable="false" />
      <p v-else-if="current?.transport==='email'" class="muted">{{ current.materialProtected?'材料已被人才或业务记录引用，自动清理会保留':current.materialRetainUntil?'原收件材料保留至 '+formatDate(current.materialRetainUntil)+'，请在到期前完成核对入库':'此来源尚未启用有效的定期清理规则，材料随收件记录保留' }}</p>
      <el-alert v-if="result" :title="result" type="success" :closable="false" />
      <div v-if="blocked" class="inline-actions"><el-button :disabled="busy || detailLoading" @click="review.refresh">刷新记录</el-button><el-button v-if="review.canReconfirmVersion.value" :disabled="busy || detailLoading" @click="review.reconfirm">{{ review.reconfirmLabel.value }}</el-button></div>
      <el-alert v-if="referenceError" :title="referenceError" type="error" :closable="false"><el-button link @click="references()">重试目录</el-button></el-alert>
      <header v-if="current" class="intake-summary" role="region" aria-label="收件摘要"><div><strong>{{ draft.name || current.mail?.subject || '待核对简历' }}</strong><p v-if="current.mail" data-testid="intake-source-mailbox">来源邮箱：{{ current.mail.mailboxName || '原收件邮箱' }}<template v-if="current.mail.mailboxAccount && current.mail.mailboxAccount !== current.mail.mailboxName"> · {{ current.mail.mailboxAccount }}</template><template v-else-if="!current.mail.mailboxAccount">（账号待核实）</template></p><p>{{ intakeListTime(current).label }} · {{ intakeListTime(current).text }}</p></div><el-tag effect="plain">{{ intakeListState(current).label }}</el-tag></header>
      <el-alert v-for="issue in materialIssues" :key="issue" :title="intakeIssueLabel(issue)" type="warning" :closable="false" />
      <section v-if="terminal && current" aria-label="收件办理结果" data-testid="intake-terminal-result"><h3>{{ current.deletedAt ? '收件已删除' : current.state === 'completed' ? '已完成入库' : current.associatedToId ? '已关联原收件' : '收件已关闭' }}</h3><dl><dt>候选人</dt><dd>{{ current.candidateDraft?.name || '姓名待核对' }}</dd><dt>岗位</dt><dd>{{ current.positionName || '未指定' }}</dd><dt>负责人</dt><dd>{{ current.ownerName || '未指定' }}</dd><template v-if="current.closeReason"><dt>关闭原因</dt><dd>{{ current.closeReason }}</dd></template></dl><el-button v-if="current.associatedToId" type="primary" @click="open(current.associatedToId)">查看原待收简历</el-button></section>
      <section v-else-if="current?.materialExpiredAt" aria-label="收件材料状态"><h3>原材料到期，当前收件只读</h3><p class="muted">业务状态仍为{{ INTAKE_STATE_LABELS[current.state] }}。原材料无法恢复，可另行添加简历并重新核对来源与归属。</p><el-button v-if="canEdit" :disabled="busy || blocked || unknown" @click="addNewMaterial">重新添加简历</el-button></section>
      <nav v-if="editable && hasMaterialPane" class="intake-detail-tabs" aria-label="收件办理步骤"><el-button :type="detailMode === 'resume' ? 'primary' : 'default'" plain @click="detailMode = 'resume'">简历</el-button><el-button :type="detailMode === 'review' ? 'primary' : 'default'" plain @click="detailMode = 'review'">核对</el-button></nav>
      <div class="intake-layout" :class="{ 'is-single': !hasMaterialPane || !editable }">
      <section v-if="hasMaterialPane" class="intake-source" :class="{ 'is-active': detailMode === 'resume' || !editable }" aria-label="原简历资料"><h3>简历资料</h3>
        <RecruitmentIntakeResume v-if="current && opened && canEdit" :key="auth.user?.id + ':' + current.id" :intake-id="current.id" :files="current.files" :body-text="current.mail?.bodyText" :active="opened && canEdit" @select="uploadedFileId = $event" />
        <p v-else class="muted">上传简历后可直接查看。</p>
        <label v-if="editable" class="file-control el-button el-button--default"><span>上传附件</span><input type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" :disabled="busy || blocked || unknown || current?.parseStatus === 'processing'" aria-label="上传附件" @change="selectedFile" /></label>
        <IntakeMailAttachments v-if="current?.transport==='email' && editable" :intake-id="current.id" :revision="current.revision" :disabled="busy||blocked||unknown||current.parseStatus==='processing'" @extract="review.extractAttachment" /><template v-if="current"><div v-if="editable" class="inline-actions"><span>{{ INTAKE_PARSE_LABELS[current.parseStatus] || current.parseStatus }}</span><el-button :disabled="busy || blocked || unknown || current.parseStatus === 'processing' || !intakeHasMaterial(current)" @click="review.parse(uploadedFileId === 'body' ? undefined : uploadedFileId || undefined)">{{ current.parseStatus === 'failed' ? '重试解析' : uploadedFileId === 'body' && current.files.length ? '解析首份附件' : '解析简历' }}</el-button><el-button v-if="current.parseStatus === 'processing'" link @click="review.refresh">刷新解析状态</el-button></div>
        <p v-if="current.parseStatus === 'succeeded'" class="muted">已识别 {{ suggestions.length }} 项，空白信息已填入，请核对。</p>
        <el-alert v-if="resumeConfigurationMissing" title="简历解析未启用或凭据未就绪" type="info" :closable="false"><ConfigurationLink setting="ai-resume" /></el-alert>
        <el-alert v-if="current.parseMessage" :title="current.parseMessage" type="warning" :closable="false" />
        <el-collapse v-if="editable && suggestions.length"><el-collapse-item title="解析建议（逐项核对）" name="suggestions"><el-checkbox-group v-model="chosenSuggestions" :disabled="busy || unknown || blocked"><label v-for="[field, value] in suggestions" :key="field" class="suggestion"><el-checkbox :value="field">{{ INTAKE_FIELD_LABELS[field] }}</el-checkbox><span>{{ value }}</span></label></el-checkbox-group><p v-for="(item, index) in current.parseResult?.reviewItems" :key="index" class="muted">{{ INTAKE_FIELD_LABELS[item.field] || item.field }}：{{ item.reason }}</p><el-button :disabled="!chosenSuggestions.length || unknown || blocked" @click="review.applySuggestions">采用选中的建议</el-button></el-collapse-item></el-collapse></template>
      </section>
      <div class="intake-review" :class="{ 'is-active': detailMode === 'review' || !editable }">
      <section v-if="editable" aria-label="候选人资料核对" :aria-busy="review.checkingPhone.value"><h3>核对资料</h3><RecruitmentIntakeDraftForm v-model="draft" :disabled="busy || unknown || blocked || reuseExisting" :errors="fieldErrors" @check-phone="review.checkPhone" />
        <el-alert v-if="review.phoneCheckError.value" :title="review.phoneCheckError.value" type="error" :closable="false"><el-button link type="primary" :disabled="busy || blocked || unknown" @click="review.checkPhone">重新核对</el-button></el-alert>
        <el-alert v-if="phone?.exists" title="该手机号已有档案" type="warning" :closable="false"><p>{{ phone.candidate?.name }} · {{ phone.candidate?.statusLabel }}</p><el-checkbox v-model="reuseExisting" :disabled="busy || terminal || unknown">已核实为同一人，复用原档案</el-checkbox><el-button v-if="existingTarget" link type="primary" @click="router.push(existingTarget)">查看已有档案及应聘</el-button></el-alert>
        <el-form label-position="top" :disabled="busy || unknown || blocked" @submit.prevent><el-form-item label="实际来源" required :error="fieldErrors.sourceChannel"><el-select :fit-input-width="true" v-model="form.sourceChannel" clearable aria-label="实际来源"><el-option v-for="source in TALENT_SOURCE_CHANNELS" :key="source" :value="source" :label="TALENT_SOURCE_LABELS[source]" /></el-select></el-form-item></el-form>
        <el-skeleton v-if="existingLoading" :rows="2" animated /><el-alert v-if="existingError" :title="existingError" type="error" :closable="false"><el-button link @click="review.loadExisting()">重试已有档案</el-button></el-alert>
        <p v-if="existingProfile" class="muted">原人才来源：{{ TALENT_SOURCE_LABELS[existingProfile.sourceChannel] }}；已有沟通及安排历史保留。</p>
        <el-form v-if="followUpSources.length&&!review.mergeSources.value.length" label-position="top" :disabled="busy || unknown || blocked"><el-form-item label="入库后的跟进安排" :required="followUpSources.length > 1" :error="followUpSourceError"><el-select :fit-input-width="true" v-if="followUpSources.length > 1" v-model="followUpSourceIntakeId" aria-label="选择要承接的收件跟进" placeholder="选择一条约定，其他记录保留"><el-option v-for="source in followUpSources" :key="source.intakeId" :value="source.intakeId" :label="`${source.primary ? '本次收件' : '关联收件'} · ${formatFollowUpTime(source.nextFollowUpAt)}（北京时间）`" /></el-select><p v-else-if="selectedFollowUpSource" class="muted">{{ selectedFollowUpSource.primary ? '本次收件' : '关联收件' }}约定（北京时间）：{{ formatFollowUpTime(selectedFollowUpSource.nextFollowUpAt) }}</p></el-form-item></el-form>
        <div v-if="existingFollowUpPlan && selectedFollowUpSource && !review.mergeSources.value.length" class="follow-up-conflict" aria-label="核对已有跟进安排"><p>人才库已有安排：{{ existingFollowUpPlan.sourceFollowUpAt ? formatFollowUpTime(existingFollowUpPlan.sourceFollowUpAt) : formatDate(existingFollowUpPlan.nextFollowUpAt || '') }}。本次选定约定（北京时间）：{{ formatFollowUpTime(selectedFollowUpSource.nextFollowUpAt) }}。</p><el-radio-group v-model="followUpPlanAction" :disabled="busy || unknown || blocked" aria-label="已有跟进安排处理"><el-radio value="keep">保留人才库现有安排</el-radio><el-radio value="replace">改用本次收件安排</el-radio></el-radio-group><p v-if="followUpPlanAction === 'replace'" class="muted">原安排保留在历史中，当前安排替换为选定的收件约定。</p></div>
      </section>
      <section v-if="editable" aria-label="匹配与入库"><h3>匹配与入库</h3><el-form label-position="top" :disabled="busy || unknown || blocked" aria-label="匹配招聘需求"><el-form-item label="招聘需求（选填）"><el-select :fit-input-width="true" :model-value="form.demandId" clearable filterable remote :remote-method="searchDemands" aria-label="内部招聘需求" placeholder="选择已获批的招聘需求" @visible-change="value => value && searchDemands()" @change="useDemand"><el-option v-if="form.demandId && !demands.some(item => item.id === form.demandId)" :value="form.demandId" label="原关联需求名称暂不可用（请核对）" disabled /><el-option v-for="demand in demands" :key="demand.id" :value="demand.id" :label="demandOptionLabel(demand)" :disabled="!demand.usable" /></el-select></el-form-item><p class="muted">选需求可带出部门和岗位；暂无合适需求，也可先存入人才库。</p></el-form>
      <section v-if="editable && form.state !== 'awaiting_resume'" aria-label="入库方式"><h3>入库方式</h3>
        <el-radio-group v-model="destination" aria-label="入库方式" :disabled="busy || blocked || unknown">
          <el-radio-button value="candidate_only">仅入库</el-radio-button>
          <el-radio-button value="candidate_application" :disabled="review.mergeSources.value.length>0">同时建立应聘</el-radio-button>
        </el-radio-group>
      </section>
      <section v-if="editable && form.state !== 'awaiting_resume' && finalMode === 'candidate_application'" aria-label="本次应聘"><h3>本次应聘</h3><el-form label-position="top" :disabled="busy || unknown || blocked" class="form-grid"><el-form-item label="应聘部门" required :error="!application.deptId ? fieldErrors.deptId : ''"><el-select :fit-input-width="true" v-model="application.deptId" filterable clearable aria-label="应聘部门"><el-option v-for="dept in directories.departments" :key="dept.id" :value="dept.id" :label="dept.fullPath || dept.name" /></el-select></el-form-item><el-form-item label="应聘岗位" required :error="!application.positionName ? fieldErrors.positionName : ''"><el-select :fit-input-width="true" v-model="application.positionName" filterable clearable aria-label="应聘岗位"><el-option v-for="position in directories.positions" :key="position.id" :value="position.name" :label="position.name" /></el-select></el-form-item><el-form-item label="应聘负责人" required :error="!application.ownerId ? fieldErrors.ownerId : ''"><el-select :fit-input-width="true" v-model="application.ownerId" filterable remote :remote-method="searchOwners" aria-label="应聘负责人"><el-option v-if="auth.user" :value="auth.user.id" :label="auth.user.name" /><el-option v-for="owner in owners.filter(item => item.id !== auth.user?.id)" :key="owner.id" :value="owner.id" :label="owner.name" /></el-select></el-form-item><el-form-item v-if="reuseExisting && matchingApplications.length" label="同岗位已有应聘" required :error="!existingApplicationId ? fieldErrors.existingApplicationId : ''"><el-select :fit-input-width="true" v-model="existingApplicationId" clearable aria-label="复用已有应聘" placeholder="选择原应聘"><el-option v-for="item in matchingApplications" :key="item.id" :value="item.id" :label="`${item.positionName} · ${APPLICATION_STAGE_LABELS[item.stage]} · ${item.id.slice(0, 8)}`" /></el-select></el-form-item></el-form></section>
      <dl v-if="editable && form.state !== 'awaiting_resume' && finalMode === 'candidate_application' && (form.demandId || existingApplicationId)" class="intake-application-origin" aria-label="本次应聘归属核对"><dt>意向需求</dt><dd><el-button v-if="form.demandId" link type="primary" @click="router.push({ path: '/recruitment/demands', query: { demandId: form.demandId } })">{{ demands.find(item => item.id === form.demandId)?.recruitmentName || demands.find(item => item.id === form.demandId)?.positionName || '查看收件需求原单' }}</el-button><span v-else>未关联</span></dd><dt>本次收件来源</dt><dd>{{ form.sourceChannel ? TALENT_SOURCE_LABELS[form.sourceChannel] : '待核对' }}</dd><template v-if="existingApplicationId"><dt>原应聘来源</dt><dd>{{ existingSourceLabel }}</dd><dt>原应聘</dt><dd><el-button v-if="existingTarget" link type="primary" @click="router.push(existingTarget)">打开原应聘核对</el-button></dd></template></dl>
      </section>
      <el-collapse v-if="editable" v-model="receiptSettings"><el-collapse-item title="收件设置" name="settings">
      <el-form label-position="top" :disabled="busy || unknown || blocked" class="source-form" @submit.prevent>
        <div class="form-grid"><el-form-item label="收件状态"><el-select :fit-input-width="true" v-model="form.state" aria-label="办理收件状态"><el-option v-for="state in (['awaiting_resume', 'pending_review', 'needs_material'] as const)" :key="state" :value="state" :label="INTAKE_STATE_LABELS[state]" /></el-select></el-form-item>
          <el-form-item label="负责人" required><el-select :fit-input-width="true" v-model="form.ownerId" filterable remote :remote-method="searchOwners" aria-label="收件负责人"><el-option v-if="auth.user" :value="auth.user.id" :label="auth.user.name" /><el-option v-for="owner in owners.filter(item => item.id !== auth.user?.id)" :key="owner.id" :value="owner.id" :label="`${owner.name}${owner.employeeNo ? ` · ${owner.employeeNo}` : ''}`" /></el-select></el-form-item>
          <el-form-item label="下次跟进"><el-date-picker v-model="form.nextFollowUpAt" type="datetime" value-format="YYYY-MM-DDTHH:mm:ssZ" clearable aria-label="下次跟进时间" /></el-form-item>
        </div><el-form-item label="意向岗位"><el-input v-model="form.positionName" maxlength="100" aria-label="收件意向岗位" /></el-form-item><el-collapse><el-collapse-item title="关联需求与来源线索（选填）" name="source-mapping"><div class="form-grid">
          <el-form-item label="外部职位"><el-select :fit-input-width="true" :model-value="form.postingId" clearable filterable remote :remote-method="searchPostings" aria-label="外部职位" @change="choosePosting"><el-option v-for="posting in postings" :key="posting.id" :value="posting.id" :label="`${posting.name} · ${posting.channel} · ${posting.verifiedIdentity ? '已核实' : '线索待核实'}`" /></el-select></el-form-item>
        </div><el-form-item label="来源线索 / 使用依据"><el-input v-model="form.sourceNotes" type="textarea" :rows="2" maxlength="2000" show-word-limit aria-label="来源线索" /></el-form-item></el-collapse-item></el-collapse>
      </el-form>
      <el-button v-if="current" link :disabled="busy || blocked || unknown" @click="closing = !closing">关闭收件</el-button>
      <el-form v-if="closing && editable" label-position="top" @submit.prevent="review.close"><el-form-item label="关闭原因" required :error="!closeReason.trim() ? '请填写关闭原因' : ''"><el-input v-model="closeReason" type="textarea" :rows="2" maxlength="2000" aria-label="关闭原因" /></el-form-item><el-button :loading="busy" @click="review.close">确认关闭收件</el-button></el-form>
      </el-collapse-item></el-collapse>
      <el-collapse><el-collapse-item title="更多收件信息" name="more">
        <p v-if="unverifiedPosting" class="muted">外部职位线索尚未核实，请核对后选择招聘需求。</p>
        <ul v-if="current?.issues.length" class="muted"><li v-for="issue in [...new Set(current.issues)]" :key="issue">{{ intakeIssueLabel(issue) }}</li></ul>
        <el-collapse v-if="current && (current.mail || current.sourceNotes || current.associatedFromIds?.length)"><el-collapse-item title="原始来源与关联记录" name="source"><p v-if="current.mail"><strong>{{ current.mail.subject || '无邮件主题' }}</strong></p><p v-if="current.mail" class="source-text">{{ current.mail.bodyText || '无可用正文' }}</p><p class="source-text">{{ current.sourceNotes }}</p><el-button v-for="id in current.associatedFromIds" :key="id" link type="primary" @click="open(id)">查看关联收件 {{ id }}</el-button><el-button v-if="current.associatedToId" link type="primary" @click="open(current.associatedToId)">查看原待收简历</el-button></el-collapse-item></el-collapse>
      <section v-if="current?.transport === 'email' && editable" aria-label="关联原待收简历"><h3>关联原待收简历</h3><el-alert v-if="awaitingError" :title="awaitingError" type="error" :closable="false" /><div class="inline-actions"><el-select :fit-input-width="true" v-model="awaitingId" filterable remote :remote-method="findAwaiting" aria-label="原待收简历" @visible-change="value => value && findAwaiting()"><el-option v-for="item in awaitingRows" :key="item.id" :value="item.id" :label="`${item.candidateDraft?.name || '姓名待核对'} · ${item.positionName || '岗位待确认'} · ${item.ownerName || '经办待核'} · ${item.id}`" /></el-select><el-button :loading="associating" :disabled="busy || blocked || unknown" @click="associate">关联并保留原跟进</el-button></div></section>
      <el-collapse v-if="current?.events?.length" aria-label="收件时间线"><el-collapse-item title="收件记录" name="history"><el-timeline><el-timeline-item v-for="event in current.events" :key="event.id" :timestamp="formatRecruitmentTime(event.createdAt)">{{ event.actorName || '系统' }} · {{ intakeEventLabel(event.action, event.metadata) }}<p class="source-text">{{ event.reason }}</p><div v-for="mapping in intakeMappingHistory(event)" :key="mapping.label" class="mapping-history"><span>{{ mapping.label }}：</span><el-button v-if="mapping.target" link type="primary" @click="mapping.target && router.push(mapping.target)">{{ mapping.reference }}</el-button><span v-else>{{ mapping.reference }}</span><details v-if="mapping.referenceId"><summary>记录标识</summary>{{ mapping.referenceId }}</details></div></el-timeline-item></el-timeline></el-collapse-item></el-collapse>
      </el-collapse-item></el-collapse>
      </div></div>
      <template #footer>
        <el-button :disabled="busy" @click="closeDrawer()">关闭</el-button>
        <el-button v-if="current && (unknown || blocked)" :disabled="busy" @click="review.refresh">刷新记录</el-button>
        <el-button v-if="editable && hasMaterialPane && detailMode === 'resume'" class="intake-next-step" type="primary" :disabled="busy" @click="detailMode = 'review'">去核对</el-button>
        <el-button v-if="editable" :class="{ 'intake-review-action': detailMode === 'resume' && hasMaterialPane }" :type="form.state === 'awaiting_resume' || (unknown && !current) ? 'primary' : 'default'" :loading="busy" :disabled="blocked || (unknown && !!review.confirmIntent.value) || current?.parseStatus === 'processing'" @click="review.save">{{ unknown && !current ? '核对保存结果' : form.state === 'awaiting_resume' && !current ? '登记待收' : '存草稿' }}</el-button>
        <el-button v-if="editable && form.state !== 'awaiting_resume'" :class="{ 'intake-review-action': detailMode === 'resume' }" type="primary" :loading="busy" :disabled="blocked || (unknown && !review.confirmIntent.value) || current?.parseStatus === 'processing'" @click="review.confirm(finalMode)">{{ finalLabel }}</el-button>
        <el-button v-if="current?.deletedAt" type="primary" :loading="!!rowActionBusy" :disabled="!!rowActionBusy" @click="changeTrash(current,true)">恢复</el-button>
        <el-button v-if="current && canEdit && undoActionLabel(current)" :disabled="busy || undoBusy || mergeBusy" @click="startUndo(current)">{{ undoActionLabel(current) }}</el-button>
        <el-button v-if="completedTarget" type="primary" :disabled="busy || syncing" @click="router.push(completedTarget)">{{ current?.applicationId ? '查看应聘' : '查看人才' }}</el-button>
      </template>
    </BusinessDetailDrawer></template>
  </BusinessListPage>
  <IntakeMergeDialog v-model="mergeOpen" :rows="mergeRows" :enabled="canEdit" @busy="mergeBusy=$event" @completed="merged" @inspect="open"/>
  <IntakeUndoMergeDialog v-model="undoOpen" :intake-id="undoId" :label="undoLabel" :kind="undoKind" :enabled="canEdit" @busy="undoBusy=$event" @completed="undone"/>
  <MailboxRunHistory v-model="mailboxHistory" :mailbox-id="selectedMailboxId"/>
  </div>
</template>

<style scoped>

.intake-workspace{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;gap:12px;overflow:hidden}
.intake-workspace>.intake-page{height:auto;flex:1;min-height:0;min-width:0}
.intake-mailbox-panel{flex:0 0 auto;min-width:0;background:var(--app-card-bg);border-radius:var(--app-radius);padding:12px 16px}
.intake-mail-controls{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:6px}
.intake-mail-controls strong{font-size:14px}.mailbox-hint{font-size:13px;color:var(--el-text-color-regular);margin:4px 0}
.intake-mailbox-panel :deep(.el-alert){margin-top:8px}
@media(max-width:768px),(max-height:600px){.intake-workspace{height:auto;min-height:100%;overflow:visible}.intake-workspace>.intake-page{flex:0 0 auto}.intake-mail-controls .el-button{min-height:44px}.intake-mailbox-panel{padding:12px}.intake-mail-controls{gap:8px}.intake-mail-controls strong{width:100%}}

.intake-summary { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 18px; }
.intake-summary strong { font-size: 16px; overflow-wrap: anywhere; }
.intake-summary p { font-size: 12px; color: var(--el-text-color-secondary); margin: 6px 0 0; }
.intake-layout { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 24px; align-items: start; }
.intake-layout.is-single { grid-template-columns: minmax(0, 1fr); }
.intake-source { min-width: 0; position: sticky; top: 0; margin: 0; padding: 0; border: 0; }
.intake-review { min-width: 0; }
.intake-review > section:first-child { border: 0; padding-top: 0; margin-top: 0; }
.intake-detail-tabs, .intake-next-step { display: none; }
.intake-source .file-control { margin-top: 12px; }
.intake-mailbox-select { width: 220px; max-width: 100%; }
.intake-page :deep(.el-alert) { margin-bottom: 10px; }
.intake-page :deep(.cell), .source-text { overflow-wrap: anywhere; white-space: pre-wrap; }
.intake-more-filters{display:none}.intake-processing-tools{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:12px}.intake-batch-actions{display:flex;align-items:center;gap:10px;font-size:13px}.row-match{font-size:12px;line-height:1.6;color:var(--el-color-primary);margin:4px 0;overflow-wrap:anywhere}.intake-page :deep(.el-form--inline .el-form-item .el-select){min-width:140px}.intake-page :deep(.el-checkbox){min-height:32px}.intake-mobile { display: grid; gap: 10px; }
.row-secondary { color: var(--el-text-color-regular); font-size: 12px; line-height: 1.6; margin-top: 3px; }
.identified { display: inline-block; color: var(--el-color-primary); font-size: 12px; font-weight: normal; margin-left: 8px; }
.mail-count { margin-left: 6px; font-variant-numeric: tabular-nums; }
.row-actions { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
.row-actions :deep(.el-button + .el-button) { margin-left: 0; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 16px; }
.form-grid :deep(.el-select), .source-form :deep(.el-select), .source-form :deep(.el-date-editor) { width: 100%; min-width: 0; }
dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 12px; font-size: 13px; }
dt, .muted { color: var(--el-text-color-secondary); } dd { margin: 0; overflow-wrap: anywhere; }
section { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--el-border-color-lighter); }
h3 { margin: 0 0 12px; font-size: 14px; }
.inline-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 10px 0; }
.files { list-style: none; padding: 0; }.files li { display: flex; align-items: center; justify-content: space-between; gap: 8px; overflow-wrap: anywhere; }
.file-control { display: inline-flex; gap: 8px; font-size: 13px; position: relative; }.file-control input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.suggestion { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(0, 1fr); gap: 12px; padding: 8px 0; border-bottom: 1px solid var(--el-border-color-lighter); overflow-wrap: anywhere; }
@media (max-width: 768px) { .intake-mobile :deep(.el-checkbox){min-width:44px;margin-right:8px}.intake-processing-tools :deep(.el-radio-button__inner){min-height:44px;display:flex;align-items:center;justify-content:center;padding:10px 12px} .intake-page :deep(.query-filter-panel:not(.show-advanced) .intake-advanced-filter){display:none!important}.intake-more-filters{display:inline-flex}.intake-page :deep(.el-form--inline .el-form-item:last-child .el-form-item__content){flex-wrap:wrap;gap:8px}.intake-page :deep(.el-form--inline .el-form-item:last-child .el-button){margin-left:0;flex:1}  .intake-page :deep(.el-button),.intake-page :deep(.el-checkbox){min-height:44px}.intake-layout { grid-template-columns: minmax(0, 1fr); gap: 0; }.intake-source, .intake-review { display: none; position: static; }.intake-source.is-active, .intake-review.is-active, .intake-layout.is-single .intake-review { display: block; }.intake-detail-tabs { display: flex; gap: 8px; margin-bottom: 14px; }.intake-next-step { display: inline-flex; }.intake-review-action { display: none; }.form-grid, .suggestion { grid-template-columns: minmax(0, 1fr); }.intake-page :deep(.el-form--inline .el-form-item) { display: flex; margin-right: 0; }.intake-page :deep(.el-select) { width: 100%; min-width: 0; } }
</style>
