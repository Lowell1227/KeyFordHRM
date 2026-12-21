<script setup lang="ts">
import { ref, computed, nextTick, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { isAxiosError } from 'axios';
import { talentPoolApi } from '@/api/talent-pool.api';
import {
  TALENT_STATUS_LABELS,
  TALENT_EMPLOYMENT_STATUS_LABELS,
  TALENT_SOURCE_LABELS,
  TALENT_TAG_LABELS,
  EDUCATION_LABELS,
  TALENT_GENDER_LABELS,
  TALENT_RESERVE_REASON_LABELS,
  type TalentCandidateDetail,
  type TalentTag,
  type TalentDeleteImpact,
  type TalentApplicationMatch,
  type TalentApplicationView,
  INTERVIEW_STATUS_LABELS,
  type TalentInterviewView,
} from '@/types/talent.types';
import { formatDate, formatDateTime } from '@/utils/date';
import { talentActivities } from '../talent-detail-presentation';
import { applicationStageLabel } from '../application-presentation';
import { formatRecruitmentTime } from '@/views/recruitment/recruitment-time';
import { formatTalentSalary } from '@/utils/talent-salary';
import { formatTalentBirth, formatReportedTalentAge } from '@/utils/talent-demographics';
import { useAuthStore } from '@/stores/auth.store';
import { hasModuleCapability } from '@/utils/module-permissions';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import TalentFileList from './TalentFileList.vue';
import TalentReceiptHistory from './TalentReceiptHistory.vue';
import TalentFollowUpTimeline from './TalentFollowUpTimeline.vue';
import TalentShareDrawer from './TalentShareDrawer.vue';
import TalentInterviewPanel from './TalentInterviewPanel.vue';
import TalentApplicationPanel from './TalentApplicationPanel.vue';
import { useTalentPermissions } from '../useTalentPermissions';
import { useRecruitmentLeaveGuard } from '../useRecruitmentLeaveGuard';
import { formatInterviewTime } from '../interview-time';

const { canEdit, canDelete, canShare, canOnboard } = useTalentPermissions();
const auth = useAuthStore();
const canViewEmployeeArchive = computed(() => hasModuleCapability(auth.user, 'employee_archive_view'));

/**
 * 候选人详情抽屉（需求 §5.3）。
 * 概览、应聘、资料与简历、办理记录复用同一份详情与现有办理组件。
 */

const props = defineProps<{
  modelValue: boolean;
  candidateId: string | null;
  applicationMatch?: TalentApplicationMatch;
  startApplication?: boolean;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  edit: [candidateId: string];
  removed: [candidateId: string];
  changed: [];
}>();

const router = useRouter(), route = useRoute();
const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
});

const loading = ref(false);
const loadError = ref(''), actionError = ref(''), rejecting = ref(false), impactLoading = ref(false);
const unavailable = ref(false);
const detail = ref<TalentCandidateDetail | null>(null);
const employmentStatusLabel = computed(() => TALENT_EMPLOYMENT_STATUS_LABELS[detail.value?.employmentStatus ?? 'unknown']);
const applicationPanel = ref<InstanceType<typeof TalentApplicationPanel>>();
const currentApplication = ref<TalentApplicationView | null>(null);
const applications = ref<TalentApplicationView[]>([]);
const nextInterview = ref<TalentInterviewView | null>(null);
const tabs = [{ id: 'overview', label: '概览' }, { id: 'applications', label: '应聘' },
  { id: 'profile', label: '资料与简历' }, { id: 'records', label: '办理记录' }] as const;
type DetailTab = typeof tabs[number]['id'];
const activeTab = ref<DetailTab>('overview');
const followTimeline = ref<InstanceType<typeof TalentFollowUpTimeline>>();
const fileList = ref<InstanceType<typeof TalentFileList>>();
const recordPage = ref(1);
const activities = computed(() => talentActivities(detail.value?.followUps || [], applications.value));
const visibleActivities = computed(() => activities.value.slice((recordPage.value - 1) * 10, recordPage.value * 10));
const interviewPanel = ref<InstanceType<typeof TalentInterviewPanel>>();
const shareVisible = ref(false);
const shareContext = ref<{ candidateId: string; session: number } | null>(null);
const deleteImpact = ref<TalentDeleteImpact | null>(null);
const deleteVisible = ref(false), deleting = ref(false), deleteError = ref('');
let requestId = 0;
let session = 0;
const leave = useRecruitmentLeaveGuard({ dirty: () => false, busy: () => deleting.value || rejecting.value, discard: () => {} }, true);
async function changeTab(tab: DetailTab) {
  if (activeTab.value === tab) return true;
  const id = detail.value?.id, token = session;
  if (!id || !await leave.prepareToLeave() || !active(id, token)) return false;
  activeTab.value = tab;
  return true;
}
async function recordFollowUp() {
  if (await changeTab('overview')) { await nextTick(); await followTimeline.value?.recordFollowUp(); }
}
async function openApplicationRecord(id?: string) {
  if (!await changeTab('applications')) return;
  await nextTick();
  if (id) await applicationPanel.value?.selectApplication(id);
}
async function openResume() {
  if (!await changeTab('profile')) return;
  await nextTick();
  try {
    if (detail.value?.files.length === 1) await fileList.value?.previewFirst();
    else if (canEdit.value || detail.value?.files.length) fileList.value?.focusFiles();
  }
  catch { actionError.value = '简历读取失败，请在资料与简历中重试。'; }
}
async function moveTab(event: KeyboardEvent, index: number) {
  const targets: Record<string, number> = { ArrowRight: (index + 1) % tabs.length,
    ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
  const target = targets[event.key], tablist = (event.currentTarget as HTMLElement).parentElement;
  if (target === undefined) return;
  event.preventDefault();
  if (await changeTab(tabs[target]!.id)) tablist?.querySelectorAll<HTMLButtonElement>('button')[target]?.focus();
}
const overviewOperation = computed(() => {
  if (applicationPanel.value?.loadFailed || applicationPanel.value?.loading || applicationPanel.value?.selectionError) return null;
  if (!currentApplication.value) return canEdit.value ? { label: '建立应聘', run: async () => {
    if (await changeTab('applications')) { await nextTick(); await applicationPanel.value?.openNewApplication(); }
  } } : null;
  if (nextInterview.value?.applicationId === currentApplication.value.id && currentApplication.value.stage === 'interviewing') return { label: '查看面试', run: async () => {
    if (await changeTab('applications')) { await nextTick(); interviewPanel.value?.openNextInterview(); }
  } };
  const operation = applicationPanel.value?.primaryOperation;
  if (operation && !['screening', 'reserve'].includes(currentApplication.value.stage)) return {
    label: operation.label, run: async () => {
      const id = currentApplication.value?.id;
      if (await changeTab('applications') && id === currentApplication.value?.id) await applicationPanel.value?.primaryOperation?.run();
    },
  };
  if (['hiring_review', 'accepted', 'hired', 'offered'].includes(currentApplication.value.stage)) return {
    label: currentApplication.value.stage === 'hiring_review' ? '查看审核进度' : currentApplication.value.stage === 'accepted' ? '查看入职进度' : '查看应聘',
    run: () => openApplicationRecord(),
  };
  return canEdit.value ? { label: '记录跟进', run: recordFollowUp } : null;
});
function candidateCommand(command: string) {
  if (command === 'edit') void startEdit();
  if (command === 'share') openShare();
  if (command === 'reject') void markRejected();
  if (command === 'delete') void removeCandidate();
}
async function beforeClose(done: () => void) { if (await leave.prepareToLeave()) done(); }
async function prepareInterviewSwitch() { return await interviewPanel.value?.prepareToLeave() ?? true; }
defineExpose({ prepareToLeave: leave.prepareToLeave });
watch([() => props.startApplication, () => detail.value?.id], async () => {
  if (props.startApplication && detail.value && props.modelValue && await changeTab('applications')) { await nextTick(); await applicationPanel.value?.openNewApplication(); }
});

watch(() => [props.modelValue, props.candidateId], () => {
  ++session; ++requestId;
  detail.value = null; currentApplication.value = null;
  applications.value = []; nextInterview.value = null; recordPage.value = 1;
  activeTab.value = props.startApplication || typeof route.query.applicationId === 'string' ? 'applications' : 'overview';
  shareVisible.value = false; shareContext.value = null;
  deleteVisible.value = false; deleteImpact.value = null; impactLoading.value = false;
  deleting.value = false; rejecting.value = false; actionError.value = ''; loadError.value = ''; unavailable.value = false;
  if (props.modelValue) void loadDetail();
}, { immediate: true });
onBeforeUnmount(() => { ++requestId; ++session; });
function active(recordId: string, token: number) { return props.modelValue && props.candidateId === recordId && token === session; }

async function loadDetail() {
  if (!props.candidateId) return;
  const id = ++requestId;
  const recordId = props.candidateId, token = session;
  loading.value = true;
  loadError.value = '';
  unavailable.value = false;
  try {
    const result = await talentPoolApi.detail(recordId);
    if (id !== requestId || !active(recordId, token)) return;
    detail.value = result;
  } catch (error) {
    if (id !== requestId || !active(recordId, token)) return;
    const status = isAxiosError(error) ? error.response?.status : undefined;
    unavailable.value = status === 403 || status === 404;
    if (unavailable.value) detail.value = null;
    loadError.value = status === 404 ? '人才记录已删除或不存在，请返回列表重新选择。'
      : status === 403 ? '当前账号无权查看这份人才资料，请返回列表。'
      : isAxiosError(error) && ['ECONNABORTED', 'ETIMEDOUT'].includes(error.code || '') ? '人才详情读取超时，请重试。'
      : '人才详情读取失败，请重试。';
  } finally {
    if (id === requestId) loading.value = false;
  }
}

async function returnToList() {
  if (!await leave.prepareToLeave()) return;
  visible.value = false;
  emit('changed');
}

function field(value: string | number | null | undefined): string {
  return value == null || value === '' ? '—' : String(value);
}

function salaryText(item: TalentCandidateDetail): string {
  return formatTalentSalary(item);
}

function tagLabel(tag: string): string {
  return TALENT_TAG_LABELS[tag as TalentTag] ?? tag;
}

async function startEdit() {
  if (!detail.value || !canEdit.value || !await leave.prepareToLeave()) return;
  emit('edit', detail.value.id);
}

async function markRejected() {
  if (!detail.value || !canEdit.value || rejecting.value || !await leave.prepareToLeave()) return;
  const target = detail.value;
  const token = session;
  try { await ElMessageBox.confirm(
    `将「${target.name}」的人才库状态设为已淘汰？各条应聘记录分别处理。`,
    '设置人才状态',
    { confirmButtonText: '设为已淘汰', cancelButtonText: '取消', type: 'warning' },
  ); } catch { return; }
  if (!active(target.id, token)) return;
  rejecting.value = true; actionError.value = '';
  try {
    await talentPoolApi.update(target.id, { status: 'rejected', editVersion: target.editVersion });
    if (!active(target.id, token)) return;
    ElMessage.success('人才库状态已设为已淘汰'); emit('changed'); await loadDetail();
  } catch { if (active(target.id, token)) actionError.value = '设置人才状态失败，请核对当前记录后重试。'; }
  finally { if (active(target.id, token)) rejecting.value = false; }
}

async function removeCandidate() {
  if (!detail.value || !canDelete.value || impactLoading.value || !await leave.prepareToLeave() || !canDelete.value) return;
  const id = detail.value.id, token = session;
  deleteError.value = ''; actionError.value = ''; impactLoading.value = true;
  try {
    const impact = await talentPoolApi.deleteImpact(id);
    if (!active(id, token) || !canDelete.value) return;
    deleteImpact.value = impact; deleteVisible.value = true;
  } catch { if (active(id, token)) actionError.value = '删除影响读取失败，请点击删除重试。'; }
  finally { if (active(id, token)) impactLoading.value = false; }
}

async function confirmDelete() {
  if (!detail.value || !deleteImpact.value || !canDelete.value || deleting.value) return;
  const id = detail.value.id, token = session;
  deleting.value = true; deleteError.value = '';
  try {
    await talentPoolApi.remove(id, { impactVersion: deleteImpact.value.version, force: deleteImpact.value.requiresForce });
    if (!active(id, token)) return;
    ElMessage.success('已删除');
    deleteVisible.value = false; visible.value = false; emit('removed', id);
  } catch (error) {
    if (!active(id, token)) return;
    const latest = (error as { response?: { data?: { data?: { impact?: TalentDeleteImpact } } } }).response?.data?.data?.impact;
    if (latest) deleteImpact.value = latest;
    deleteError.value = latest ? '关联影响已变化，请重新核对后点击仍然删除' : '删除失败，请刷新关联影响后重试';
  } finally { if (active(id, token)) deleting.value = false; }
}

function openEmployeeArchive() {
  if (!canViewEmployeeArchive.value || !detail.value?.convertedUserId) return;
  void router.push({ path: '/users', query: { employeeId: detail.value.convertedUserId } });
}

/** Only source ID is handed to onboarding; personal data never enters the URL. */
function goOnboarding() {
  if (!canOnboard.value || !detail.value?.onboardingRequest) return;
  void router.push({
    path: '/entry-exit',
    query: { applicationId: detail.value.onboardingRequest.id },
  });
}

function onInterviewChanged() {
  onFollowUpChanged();
  void applicationPanel.value?.refreshSelected();
}
function onFollowUpChanged() {
  emit('changed');
  void loadDetail();
}

/** 分享创建/撤销后刷新详情（历史分享列表与查看次数）。 */
function openShare() { if (canShare.value && detail.value) { shareContext.value = { candidateId: detail.value.id, session }; shareVisible.value = true; } }
function onShareChanged(context: { candidateId: string; session: number }) {
  if (!active(context.candidateId, context.session) || shareContext.value !== context || !shareVisible.value) return;
  emit('changed');
  void loadDetail();
}
</script>

<template>
  <BusinessDetailDrawer v-model="visible" :title="detail?.name ?? '人才详情'" :loading="loading"
    :before-close="beforeClose" :saving="leave.saving.value" variant="workflow" class="talent-detail-drawer">
    <el-alert v-if="loadError" :title="loadError" type="error" :closable="false"><el-button v-if="unavailable" link type="primary" @click="returnToList">返回列表</el-button><el-button v-else link type="primary" @click="loadDetail">重试</el-button></el-alert>
    <div v-if="detail" class="talent-detail">
      <div class="talent-detail__top">
        <section class="talent-detail__summary" aria-label="人才摘要">
          <dl>
            <dt>手机</dt><dd><a :href="'tel:' + detail.phone">{{ detail.phone }}</a></dd>
            <dt>意向岗位</dt><dd>{{ field(detail.appliedPosition) }}</dd>
            <dt>工作年限</dt><dd>{{ detail.yearsOfExperience == null ? '—' : detail.yearsOfExperience + ' 年' }}</dd>
            <dt>期望薪资</dt><dd>{{ salaryText(detail) }}</dd>
            <template v-if="detail.employmentStatus"><dt>任职</dt><dd data-testid="talent-current-employment">{{ employmentStatusLabel }}</dd></template>
          </dl>
          <div class="talent-detail__tools">
            <el-button :disabled="leave.saving.value" @click="openResume">{{ detail.files.length ? '查看简历' : canEdit ? '添加简历' : '查看资料' }}</el-button>
            <el-dropdown v-if="canEdit" trigger="click" :disabled="leave.saving.value" @command="candidateCommand">
              <el-button :disabled="leave.saving.value">更多</el-button>
              <template #dropdown><el-dropdown-menu>
                <el-dropdown-item command="edit">编辑资料</el-dropdown-item>
                <el-dropdown-item v-if="canShare" command="share">转发简历</el-dropdown-item>
                <el-dropdown-item v-if="detail.status !== 'rejected' && detail.status !== 'hired'" command="reject" divided>人才库标记淘汰</el-dropdown-item>
                <el-dropdown-item v-if="canDelete" command="delete" divided>删除人才</el-dropdown-item>
              </el-dropdown-menu></template>
            </el-dropdown>
          </div>
        </section>
        <nav class="talent-detail__tabs" role="tablist" aria-label="人才详情">
          <button v-for="(tab, index) in tabs" :id="'talent-detail-tab-' + tab.id" :key="tab.id" type="button" role="tab"
            :aria-selected="activeTab === tab.id" :tabindex="activeTab === tab.id ? 0 : -1" :aria-controls="'talent-detail-' + tab.id" @click="changeTab(tab.id)" @keydown="moveTab($event, index)">{{ tab.label }}</button>
        </nav>
      </div>
      <el-alert v-if="actionError" :title="actionError" type="error" :closable="false" />
      <section v-show="activeTab === 'overview'" id="talent-detail-overview" role="tabpanel" aria-labelledby="talent-detail-tab-overview" class="talent-detail__overview">
        <el-alert v-if="applicationPanel?.loadFailed" title="应聘记录读取失败，请到应聘页重试。" type="error" :closable="false" />
        <el-alert v-if="applicationPanel?.selectionError" :title="applicationPanel.selectionError" type="warning" :closable="false"><el-button link type="primary" @click="openApplicationRecord()">选择应聘</el-button></el-alert>
        <div class="talent-detail__current">
          <header><h3>当前应聘</h3><el-button v-if="currentApplication && overviewOperation?.label !== '查看应聘'" link type="primary" @click="openApplicationRecord()">查看应聘</el-button></header>
          <p v-if="applicationPanel?.loading" class="muted">正在读取应聘</p>
          <template v-else-if="currentApplication">
            <strong>{{ currentApplication.positionName }}</strong>
            <el-tag size="small" effect="plain">本次应聘：{{ applicationStageLabel(currentApplication) }}</el-tag>
            <p v-if="currentApplication.departmentNameSnapshot" class="muted">{{ currentApplication.departmentNameSnapshot }}</p>
          </template>
          <p v-else-if="!applicationPanel?.loadFailed && !applicationPanel?.selectionError" class="muted">尚无应聘记录</p>
          <p v-if="nextInterview && currentApplication && nextInterview.applicationId === currentApplication.id" class="talent-detail__next"><span>最近面试</span><strong>{{ formatInterviewTime(nextInterview.startsAt) }}</strong></p>
          <p v-if="currentApplication?.expectedEntryDate" class="talent-detail__next"><span>预计到岗</span><strong>{{ formatDate(currentApplication.expectedEntryDate) }}</strong></p>
          <div v-if="canEdit && !followTimeline?.editing" class="talent-detail__main-actions">
            <el-button v-if="overviewOperation" type="primary" :disabled="leave.saving.value" @click="overviewOperation.run()">{{ overviewOperation.label }}</el-button>
            <el-button v-if="overviewOperation?.label !== '记录跟进'" :disabled="leave.saving.value" @click="recordFollowUp">记录跟进</el-button>
            <el-button v-if="overviewOperation?.label === '记录跟进' && applicationPanel?.primaryOperation?.label === '安排面试'" :disabled="leave.saving.value" @click="async () => { if (await changeTab('applications')) applicationPanel?.primaryOperation?.run(); }">安排面试</el-button>
          </div>
        </div>
        <TalentFollowUpTimeline ref="followTimeline" :key="detail.id" :candidate-id="detail.id" :editable="canEdit" compact @changed="onFollowUpChanged" />
      </section>
      <section v-show="activeTab === 'applications'" id="talent-detail-applications" role="tabpanel" aria-labelledby="talent-detail-tab-applications">
        <TalentApplicationPanel ref="applicationPanel" :key="detail.id" :candidate-id="detail.id" :application-match="applicationMatch"
          :editable="canEdit" :converted-user-id="detail.convertedUserId" :before-switch="prepareInterviewSwitch" compact
          @applications="applications = $event" @selected="currentApplication = $event" @changed="onFollowUpChanged"
          @interview="async application => { activeTab = 'applications'; await nextTick(); interviewPanel?.openForApplication(application); }" />
        <TalentInterviewPanel v-show="!applicationPanel?.selectionError && !applicationPanel?.loadFailed && !applicationPanel?.loading" ref="interviewPanel" :key="detail.id" :candidate-id="detail.id" :candidate-name="detail.name"
          :application="currentApplication" :editable="canEdit" @next-interview="nextInterview = $event" @changed="onInterviewChanged" />
      </section>
      <section v-show="activeTab === 'profile'" id="talent-detail-profile" role="tabpanel" aria-labelledby="talent-detail-tab-profile">
        <div class="talent-detail__profile-actions"><el-button v-if="canEdit" @click="startEdit">编辑资料</el-button><el-button v-if="canOnboard && detail.onboardingRequest" @click="goOnboarding">查看入职申请</el-button><el-button v-if="canViewEmployeeArchive && detail.convertedUserId" @click="openEmployeeArchive">查看员工档案</el-button></div>
        <dl class="talent-detail__metadata"><dt>人才库标记</dt><dd>{{ TALENT_STATUS_LABELS[detail.status] }}</dd><dt>来源</dt><dd>{{ TALENT_SOURCE_LABELS[detail.sourceChannel] }}</dd><dt>人才经办人</dt><dd>{{ detail.ownerName || '未指定' }}</dd><dt>最近更新</dt><dd>{{ formatDateTime(detail.updatedAt) }}</dd></dl>
      <h4 class="talent-detail__section-title">基本信息</h4>
      <div class="talent-detail__grid">
        <div class="talent-detail__field"><span class="talent-detail__label">手机</span><span>{{ detail.phone }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">邮箱</span><span>{{ field(detail.email) }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">性别</span><span>{{ TALENT_GENDER_LABELS[detail.gender] }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">出生年月</span><span>{{ formatTalentBirth(detail) }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">简历年龄</span><span>{{ formatReportedTalentAge(detail) }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">当前公司</span><span>{{ field(detail.currentCompany) }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">当前职位</span><span>{{ field(detail.currentPosition) }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">工作年限</span><span>{{ detail.yearsOfExperience == null ? '—' : `${detail.yearsOfExperience} 年` }}</span></div>

      </div>

      <h4 class="talent-detail__section-title">求职意向</h4>
      <div class="talent-detail__grid">
        <div class="talent-detail__field"><span class="talent-detail__label">意向岗位</span><span>{{ field(detail.appliedPosition) }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">期望城市</span><span>{{ field(detail.expectCity) }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">期望薪资</span><span>{{ salaryText(detail) }}</span></div>
        </div><h4 class="talent-detail__section-title">教育经历</h4><div class="talent-detail__grid"><div class="talent-detail__field"><span class="talent-detail__label">学历</span><span>{{ detail.education ? EDUCATION_LABELS[detail.education as keyof typeof EDUCATION_LABELS] ?? detail.education : '—' }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">院校</span><span>{{ field(detail.school) }}</span></div>
        <div class="talent-detail__field"><span class="talent-detail__label">专业</span><span>{{ field(detail.major) }}</span></div>
        <div class="talent-detail__field talent-detail__field--wide">
          <span class="talent-detail__label">标签</span>
          <span v-if="detail.tags.length" class="talent-detail__tags">
            <el-tag v-for="tag in detail.tags" :key="tag" size="small" effect="plain">{{ tagLabel(tag) }}</el-tag>
          </span>
          <span v-else>—</span>
        </div>
      </div>

      <div v-if="detail.note" class="talent-detail__note">
        <h4 class="talent-detail__section-title">备注</h4>
        <p class="talent-detail__note-text">{{ detail.note }}</p>
      </div>

      <h4 class="talent-detail__section-title">简历文件（{{ detail.files.length }}）</h4>
      <TalentFileList ref="fileList" :candidate-id="detail.id" :files="detail.files" :editable="canEdit" :active="activeTab === 'profile' && visible" @changed="loadDetail" />
      <TalentReceiptHistory :key="detail.id" :candidate-id="detail.id" :enabled="canEdit"/>


      </section>
      <section v-show="activeTab === 'records'" id="talent-detail-records" role="tabpanel" aria-labelledby="talent-detail-tab-records">
        <section aria-label="办理记录">
          <el-alert v-if="applicationPanel?.loadFailed" title="应聘记录读取失败，当前仅显示已取得的记录。" type="warning" :closable="false" />
          <ol v-if="visibleActivities.length" class="talent-detail__records">
            <li v-for="event in visibleActivities" :key="event.id">
              <header><strong>{{ event.title }}</strong><span>{{ event.scope }}</span><span v-if="event.actor">{{ event.actor }}</span></header>
              <time :datetime="event.at">{{ formatRecruitmentTime(event.at) }}</time>
              <p v-if="event.reserveReasons?.length">储备原因：{{ event.reserveReasons.map(reason => TALENT_RESERVE_REASON_LABELS[reason] || reason).join('、') }}</p>
              <p v-if="event.note">{{ event.note }}</p>
              <el-button v-if="event.applicationId" link type="primary" @click="openApplicationRecord(event.applicationId)">查看应聘</el-button>
            </li>
          </ol>
          <p v-else class="muted">暂无办理记录</p>
          <el-pagination v-if="activities.length > 10" v-model:current-page="recordPage" small layout="prev, pager, next" :page-size="10" :total="activities.length" />
        </section>
      </section>
      <slot name="extra" />
    </div>
    <template v-for="context in shareContext ? [shareContext] : []" :key="`${context.candidateId}:${context.session}`">
      <TalentShareDrawer v-if="detail && canShare && shareVisible" v-model="shareVisible" :candidate-id="context.candidateId" :candidate-name="detail.name"
        :shares="detail.shares" @changed="onShareChanged(context)" />
    </template>
  </BusinessDetailDrawer>
  <el-dialog v-if="canDelete" v-model="deleteVisible" title="删除人才记录" width="min(560px, 94vw)" append-to-body :close-on-click-modal="false">
    <template v-if="deleteImpact">
      <p>删除后候选人将不再出现在人才库。关联面试、钉钉日程和入职申请不会自动取消，需分别处理。</p>
      <p>未结束面试 {{ deleteImpact.interviews.length }} 条，未结束入职申请 {{ deleteImpact.requests.length }} 条。</p>
      <ul class="talent-delete-impact">
        <li v-for="item in deleteImpact.interviews" :key="item.id">面试：{{ formatInterviewTime(item.startsAt) }}（北京时间） · {{ INTERVIEW_STATUS_LABELS[item.status] }}</li>
        <li v-for="item in deleteImpact.requests" :key="item.id">申请 {{ item.id.slice(0, 8) }}：{{ ({ draft: '草稿', submitted: '审核中', pending_entry: '待到岗' } as Record<string, string>)[item.onboardingStatus] ?? item.recordStatus }}</li>
      </ul>
      <el-alert v-if="deleteError" :title="deleteError" type="error" :closable="false" />
    </template>
    <template #footer><el-button :disabled="deleting" @click="deleteVisible = false">取消</el-button><el-button type="danger" :loading="deleting" @click="confirmDelete">仍然删除</el-button></template>
  </el-dialog>
</template>

<style scoped>
.talent-detail__top { position: sticky; top: 0; z-index: 5; background: var(--el-bg-color); padding-top: 2px; }
.talent-detail :deep(.interview-panel) { scroll-margin-top: 150px; }
.talent-detail__summary { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; padding: 4px 0 14px; }
.talent-detail__summary dl { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content minmax(0, 1fr); gap: 8px 10px; flex: 1; min-width: 0; margin: 0; font-size: 13px; }
.talent-detail__summary dt, .talent-detail__metadata dt { color: var(--el-text-color-secondary); }
.talent-detail__summary dd, .talent-detail__metadata dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.talent-detail__summary a { color: var(--el-text-color-primary); text-decoration: none; }
.talent-detail__tools, .talent-detail__main-actions, .talent-detail__profile-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: start; }
.talent-detail__tools :deep(.el-button), .talent-detail__main-actions :deep(.el-button), .talent-detail__profile-actions :deep(.el-button) { margin-left: 0; }
.talent-detail__tabs { display: flex; border-bottom: 1px solid var(--el-border-color); margin-bottom: 16px; }
.talent-detail__tabs button { flex: 1; background: none; border: 0; border-bottom: 2px solid transparent; padding: 12px 4px; cursor: pointer; color: var(--el-text-color-regular); font: inherit; font-size: 14px; }
.talent-detail__tabs button[aria-selected='true'] { border-bottom-color: var(--el-color-primary); color: var(--el-color-primary); font-weight: 500; }
.talent-detail__current { padding: 0 0 16px; border-bottom: 1px solid var(--el-border-color-lighter); margin-bottom: 16px; font-size: 14px; }
.talent-detail__current header { display: flex; justify-content: space-between; align-items: center; }
.talent-detail__current h3 { font-size: 14px; font-weight: 600; margin: 0 0 12px; }
.talent-detail__current :deep(.el-tag) { margin-left: 10px; }
.talent-detail__next { display: flex; flex-wrap: wrap; gap: 12px; margin: 12px 0; }
.talent-detail__next span, .muted { color: var(--el-text-color-secondary); }
.talent-detail__next strong { font-weight: 500; }
.talent-detail__metadata { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 12px; margin: 16px 0; font-size: 13px; }
.talent-detail__records { list-style: none; margin: 0; padding: 0 0 0 16px; border-left: 1px solid var(--el-border-color-lighter); }
.talent-detail__records li { position: relative; padding: 0 0 20px 8px; overflow-wrap: anywhere; font-size: 13px; }
.talent-detail__records li::before { content: ''; position: absolute; left: -20px; top: 5px; width: 7px; height: 7px; border-radius: 50%; background: var(--el-border-color-darker); }
.talent-detail__records header { display: flex; flex-wrap: wrap; gap: 8px; }
.talent-detail__records strong { font-weight: 500; }
.talent-detail__records header span, .talent-detail__records time { color: var(--el-text-color-secondary); }
.talent-detail__records time { display: block; margin-top: 4px; font-size: 12px; }
.talent-detail__records p { white-space: pre-wrap; margin: 8px 0; }
.talent-detail__section-title {
  margin: 18px 0 8px;
  font-size: 14px;
  color: var(--el-text-color-primary);
}
.talent-detail__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 16px;
}
.talent-detail__field {
  display: flex;
  gap: 8px;
  font-size: 13px;
  line-height: 20px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.talent-delete-impact { max-height: 240px; overflow: auto; padding-left: 20px; }
.talent-detail__field--wide { grid-column: 1 / -1; }
.talent-detail__label {
  flex: 0 0 auto;
  width: 64px;
  color: var(--el-text-color-secondary);
}
.talent-detail__tags {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}
.talent-detail__note-text {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  white-space: pre-wrap;
}
@media (max-width: 768px) {
  .talent-detail__grid { grid-template-columns: 1fr; }
  .talent-detail__summary { flex-direction: column; gap: 10px; }
  .talent-detail__summary dl { grid-template-columns: max-content minmax(0, 1fr); width: 100%; gap: 6px 10px; }
  .talent-detail__tabs button { font-size: 13px; }
  .talent-detail :deep(.interview-panel) { scroll-margin-top: 270px; }
}
</style>
