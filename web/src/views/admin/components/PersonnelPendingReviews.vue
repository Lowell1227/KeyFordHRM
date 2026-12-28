<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox, type TableInstance } from 'element-plus';
import { QuestionFilled } from '@element-plus/icons-vue';
import {
  employeeArchivesApi,
  type EmployeeDataReview,
  type EmployeeReviewStatus,
} from '@/api/employee-archives.api';
import {
  departmentsApi,
  type DepartmentChangeAction,
  type DepartmentChangeRequest,
} from '@/api/departments.api';
import UserSelect from '@/components/common/UserSelect.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { positionsApi, type PositionChangeRequest } from '@/api/positions.api';
import { usersApi } from '@/api/users.api';
import { contractSubjectsApi } from '@/api/contract-subjects.api';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import EmployeeReviewDifferences from './EmployeeReviewDifferences.vue';
import { employeeReviewDifferences, type ReviewNames } from './employee-review-differences';

const props = defineProps<{
  canReviewEmployee: boolean;
  canReviewDepartment: boolean;
  canReviewPosition?: boolean;
  initialCategory?: 'all' | 'employee' | 'department' | 'position';
}>();

const emit = defineEmits<{
  changed: [];
  application: [requestId: string];
}>();

function notifyPersonnelChanged() {
  emit('changed');
  window.dispatchEvent(new CustomEvent('personnel-data-changed'));
}

const activeCategory = ref<'all' | 'employee' | 'department' | 'position'>('all');
watch(() => props.initialCategory, category => { activeCategory.value = category ?? 'all'; }, { immediate: true });
const employeeItems = ref<EmployeeDataReview[]>([]);
const employeeTotal = ref(0);
const employeePage = ref(1);
const employeePageSize = ref(10);
const employeeLoading = ref(false);
const employeeLoadError = ref('');
let employeeLoadGeneration = 0;
const selectedEmployees = ref<EmployeeDataReview[]>([]);
const employeeRejectReasons = new Map<string, string>();
const departmentItems = ref<DepartmentChangeRequest[]>([]);
const departmentTotal = ref(0);
const departmentPage = ref(1);
const departmentPageSize = ref(10);
const departmentLoading = ref(false);
const selectedDepartments = ref<DepartmentChangeRequest[]>([]);
const positionItems = ref<PositionChangeRequest[]>([]);
const positionTotal = ref(0);
const positionPage = ref(1);
const positionPageSize = ref(10);
const positionLoading = ref(false);
const selectedPositions = ref<PositionChangeRequest[]>([]);
const departmentTable = ref<TableInstance>();
const positionTable = ref<TableInstance>();
type ChangeCategory = 'department' | 'position';
type ChangeReviewRow = DepartmentChangeRequest | PositionChangeRequest;
type ChangeReviewResult = { requestId: string; name: string; status: 'succeeded' | 'failed' | 'unknown'; message: string };
const changeReviewResults = ref<Record<ChangeCategory, ChangeReviewResult[]>>({ department: [], position: [] });
const changeReviewBusy = ref({ department: false, position: false });
const changeReviewRefreshError = ref({ department: false, position: false });
const changeRejectReasons = { department: new Map<string, string>(), position: new Map<string, string>() };
const reviewTableColumns = Object.freeze({
  selection: 48,
  index: 70,
  changeType: 120,
  subject: 180,
  content: 360,
  submitter: 140,
  submittedAt: 170,
  actions: 230,
});
const employeeReviewDrawer = ref({
  visible: false,
  row: null as EmployeeDataReview | null,
});
const managerDialog = ref({
  visible: false,
  requestId: '',
  employeeName: '',
  managerId: null as string | null,
  saving: false,
});

const visible = computed(() => props.canReviewEmployee || props.canReviewDepartment || props.canReviewPosition);
const reviewTotal = computed(() => (
  (props.canReviewEmployee ? employeeTotal.value : 0)
  + (props.canReviewDepartment ? departmentTotal.value : 0)
  + (props.canReviewPosition ? positionTotal.value : 0)
));
const allLoading = computed(() => employeeLoading.value || departmentLoading.value || positionLoading.value);
const showEmployeeReviews = computed(() => props.canReviewEmployee && (
  activeCategory.value === 'employee'
  || (activeCategory.value === 'all' && employeeTotal.value > 0)
));
const showDepartmentReviews = computed(() => props.canReviewDepartment && (
  activeCategory.value === 'department'
  || (activeCategory.value === 'all' && departmentTotal.value > 0)
));
const showPositionReviews = computed(() => props.canReviewPosition && (
  activeCategory.value === 'position'
  || (activeCategory.value === 'all' && positionTotal.value > 0)
));

const reviewNames = ref<ReviewNames>({});
const reviewGroups = computed(() => employeeReviewDrawer.value.row
  ? employeeReviewDifferences(employeeReviewDrawer.value.row, reviewNames.value) : []);

function openOriginalEmployeeReview() {
  const row = employeeReviewDrawer.value.row;
  if (!props.canReviewEmployee || !row) return;
  employeeReviewDrawer.value.visible = false;
  emit('application', row.id);
}

async function openEmployeeReview(row: EmployeeDataReview) {
  employeeReviewDrawer.value = { visible: true, row };
  reviewNames.value = {};
  const managers = [...new Set(['baseValue', 'proposedValue'].flatMap(side =>
    ['employee', 'performance'].map(section => row[side as 'baseValue' | 'proposedValue'][section]?.managerId)
  ).filter((id): id is string => typeof id === 'string' && Boolean(id)))];
  await Promise.allSettled([
    departmentsApi.findAll().then(items => {
      const names: Record<string, string> = {};
      function collect(departments: typeof items) {
        departments.forEach(item => { names[item.id] = item.name; if (item.children?.length) collect(item.children); });
      }
      collect(items);
      reviewNames.value.deptId = names;
    }),
    positionsApi.findAll({ includeInactive: true }).then(items => { reviewNames.value.positionId = Object.fromEntries(items.map(item => [item.id, item.name])); }),
    contractSubjectsApi.findAll(true).then(items => { reviewNames.value.contractSubjectId = Object.fromEntries(items.map(item => [item.id, item.name])); }),
    ...managers.map(id => usersApi.findOne(id).then(user => {
      reviewNames.value.managerId = { ...reviewNames.value.managerId, [id]: user.name };
    })),
  ]);
}

function reviewHasPerformanceBlocker(row: EmployeeDataReview): boolean {
  return row.performanceReviewStatus === 'pending'
    && row.validationErrors.some((error) => error.includes('绩效直属上级'));
}

function reviewIsPending(row: EmployeeDataReview): boolean {
  return row.profileReviewStatus === 'pending' || row.performanceReviewStatus === 'pending';
}

function reviewStatusLabel(row: EmployeeDataReview, scope: 'profile' | 'performance'): string {
  const status = scope === 'profile' ? row.profileReviewStatus : row.performanceReviewStatus;
  if (scope === 'performance' && reviewHasPerformanceBlocker(row)) return '需补充';
  return ({
    not_required: '无变更',
    pending: '待审核',
    approved: '已通过',
    rejected: '已退回',
    cancelled: '已取消',
  } as Record<EmployeeReviewStatus, string>)[status];
}

function reviewStatusType(
  row: EmployeeDataReview,
  scope: 'profile' | 'performance',
): 'success' | 'warning' | 'danger' | 'info' {
  const status = scope === 'profile' ? row.profileReviewStatus : row.performanceReviewStatus;
  if (scope === 'performance' && reviewHasPerformanceBlocker(row)) return 'danger';
  if (status === 'approved') return 'success';
  if (status === 'pending') return 'warning';
  if (status === 'rejected') return 'danger';
  return 'info';
}

function employeeChangeSummary(row: EmployeeDataReview): string {
  const groups = employeeReviewDifferences(row);
  const changes = [...new Set(groups.flatMap(group => group.kind ? [`合同${group.kind}`] : group.fields.map(field => field.label)))];
  if (reviewHasPerformanceBlocker(row)) changes.push('绩效直属上级待补充');
  const intake = row.intakeType === 'reentry' ? '再入职' : row.intakeType === 'new_hire' ? '新增员工' : '';
  return [intake, changes.join('、')].filter(Boolean).join(' · ') || '员工档案信息复核';
}

function employeeChangeType(row: EmployeeDataReview): string {
  if (row.intakeType === 'reentry') return '再入职';
  if (row.intakeType === 'new_hire') return '新增员工';
  const profilePending = row.profileReviewStatus === 'pending';
  const performancePending = row.performanceReviewStatus === 'pending';
  if (profilePending && performancePending) return '档案及关系';
  if (performancePending) return '绩效关系';
  return '档案变更';
}

function reviewWarningText(warning: string | { field: string; message: string }): string {
  const text = typeof warning === 'string' ? warning : warning.message;
  return text.includes('仅作提醒') ? text : `${text}，仅作提醒，不影响审核`;
}

function formatDateTime(value?: string | null): string {
  if (!value) return '-';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(value));
}

function departmentActionLabel(action: DepartmentChangeAction): string {
  return ({
    create: '新建部门',
    update_structure: '调整部门',
    update_leader: '调整负责人',
    merge: '合并部门',
    delete: '停用部门',
  })[action];
}

function departmentChangeSummary(row: DepartmentChangeRequest): string {
  if (row.action === 'create') {
    return `新建 ${String(row.proposedValue.name ?? row.departmentName)}`;
  }
  if (row.action === 'update_structure') {
    const beforeName = String(row.baseValue.name ?? row.departmentName);
    const afterName = String(row.proposedValue.name ?? row.departmentName);
    const beforeParent = row.baseValue.parentId ?? null;
    const afterParent = row.proposedValue.parentId ?? null;
    const changes: string[] = [];
    if (beforeName !== afterName) changes.push(`名称：${beforeName} → ${afterName}`);
    if (beforeParent !== afterParent) changes.push(`上级：${String(row.proposedValue.parentName ?? '公司根节点')}`);
    if ((row.baseValue.leaderId ?? null) !== (row.proposedValue.leaderId ?? null)) changes.push('部门负责人');
    if ((row.baseValue.approverId ?? null) !== (row.proposedValue.approverId ?? null)) changes.push('分管领导');
    return changes.length ? changes.join('；') : `${beforeName} 组织信息调整`;
  }
  if (row.action === 'merge') {
    return `${row.departmentName} → ${String(row.proposedValue.targetDepartmentName ?? '目标部门')}`;
  }
  if (row.action === 'update_leader') {
    return `${row.departmentName}负责人变更`;
  }
  const directMembers = Array.isArray(row.baseValue.directMemberIds) ? row.baseValue.directMemberIds.length : 0;
  const childDepartments = Array.isArray(row.baseValue.childDepartmentIds) ? row.baseValue.childDepartmentIds.length : 0;
  return directMembers || childDepartments
    ? `停用 ${row.departmentName}；需先处理 ${directMembers} 人和 ${childDepartments} 个下级部门`
    : `停用 ${row.departmentName}`;
}

async function loadEmployeeReviews() {
  if (!props.canReviewEmployee) return;
  const generation = ++employeeLoadGeneration;
  employeeLoading.value = true;
  employeeLoadError.value = '';
  try {
    const result = await employeeArchivesApi.listReviews({ status: 'pending', page: employeePage.value, pageSize: employeePageSize.value });
    if (generation !== employeeLoadGeneration) return;
    employeeItems.value = result.items;
    employeeTotal.value = result.total;
    selectedEmployees.value = [];
  } catch {
    if (generation !== employeeLoadGeneration) return;
    employeeItems.value = [];
    selectedEmployees.value = [];
    employeeLoadError.value = '待审核列表读取失败，请重试。';
  } finally {
    if (generation === employeeLoadGeneration) employeeLoading.value = false;
  }
}

async function loadDepartmentReviews() {
  if (!props.canReviewDepartment) return;
  departmentLoading.value = true;
  try {
    const result = await departmentsApi.listChangeRequests({ status: 'pending', page: departmentPage.value, pageSize: departmentPageSize.value });
    departmentItems.value = result.items;
    departmentTotal.value = result.total;
    selectedDepartments.value = [];
  } finally {
    if (!changeReviewBusy.value.department) departmentLoading.value = false;
  }
}

async function loadPositionReviews() {
  if (!props.canReviewPosition) return;
  positionLoading.value = true;
  try {
    const result = await positionsApi.listChangeRequests({ status: 'pending', page: positionPage.value, pageSize: positionPageSize.value });
    positionItems.value = result.items;
    positionTotal.value = result.total;
    selectedPositions.value = [];
  } finally {
    if (!changeReviewBusy.value.position) positionLoading.value = false;
  }
}

async function approveEmployeeReviews(rows: EmployeeDataReview[]) {
  if (!rows.length) return;
  employeeLoading.value = true;
  try {
    const result = await employeeArchivesApi.approveReviews(
      rows.map((row) => row.id),
      ['profile', 'performance'],
      Object.fromEntries(rows.map(row => [row.id, row.requestVersion])),
    );
    if (result.failed.length > 0) {
      const failedIds = new Set(result.failed.map((item) => item.requestId));
      const partialCount = result.succeeded.filter((item) => failedIds.has(item.requestId)).length;
      const passedCount = result.succeeded.length - partialCount;
      const failedCount = result.failed.length - partialCount;
      const names = new Map(rows.map((row) => [row.id, row.employeeName || '未命名员工']));
      const reasons = result.failed
        .map((item) => `${names.get(item.requestId) ?? '员工'}—${item.reason}`)
        .join('；');
      const summary = [
        `已通过 ${passedCount} 人`,
        ...(partialCount > 0 ? [`${partialCount} 人部分通过`] : []),
        `未通过 ${failedCount || result.failed.length} 人`,
      ].join('；');
      ElMessage.warning(`${summary}：${reasons}`);
    } else {
      ElMessage.success(`已通过 ${result.succeeded.length} 人`);
    }
    await loadEmployeeReviews();
    notifyPersonnelChanged();
  } catch (error) {
    if ((error as { response?: { status?: number } })?.response?.status !== 409) throw error;
  } finally {
    employeeLoading.value = false;
  }
}

async function rejectEmployeeReviews(rows: EmployeeDataReview[]) {
  if (!rows.length) return;
  const requestIds = rows.map(row => row.id);
  const requestVersions = Object.fromEntries(rows.map(row => [row.id, row.requestVersion]));
  const draftKey = JSON.stringify(requestVersions);
  try {
    const result = await ElMessageBox.prompt('请填写退回原因。', '退回员工变更', {
      confirmButtonText: '确认退回', cancelButtonText: '取消', inputPattern: /\S{2,}/, inputErrorMessage: '请至少填写 2 个字',
      inputValue: employeeRejectReasons.get(draftKey) ?? '',
    });
    employeeRejectReasons.set(draftKey, result.value);
    employeeLoading.value = true;
    const review = await employeeArchivesApi.rejectReviews(requestIds, result.value, requestVersions);
    if (review.failed.length) {
      const names = new Map(rows.map(row => [row.id, row.employeeName || '未命名员工']));
      ElMessage.warning(`已退回 ${review.succeeded.length} 项；未退回 ${review.failed.length} 项：${review.failed
        .map(item => `${names.get(item.requestId) ?? '员工'}—${item.reason}`).join('；')}`);
    } else {
      employeeRejectReasons.delete(draftKey);
      ElMessage.success(`已退回 ${review.succeeded.length} 项`);
    }
    await loadEmployeeReviews();
    notifyPersonnelChanged();
  } catch (error) {
    if ((error as { response?: { status?: number } })?.response?.status === 409) return;
    if (error !== 'cancel' && error !== 'close') throw error;
  } finally { employeeLoading.value = false; }
}

async function approveSelectedEmployees() {
  await approveEmployeeReviews(selectedEmployees.value);
}

async function rejectSelectedEmployees() {
  await rejectEmployeeReviews(selectedEmployees.value);
}

async function approveEmployee(row: EmployeeDataReview) {
  await approveEmployeeReviews([row]);
}

async function rejectEmployee(row: EmployeeDataReview) {
  await rejectEmployeeReviews([row]);
}

function openManagerDialog(row: EmployeeDataReview) {
  managerDialog.value = {
    visible: true,
    requestId: row.id,
    employeeName: row.employeeName,
    managerId: null,
    saving: false,
  };
}

async function confirmManager() {
  const dialog = managerDialog.value;
  if (!dialog.managerId) {
    ElMessage.warning('请选择绩效直属上级');
    return;
  }
  dialog.saving = true;
  try {
    await employeeArchivesApi.setPendingPerformanceManager(dialog.requestId, dialog.managerId);
    ElMessage.success('绩效直属上级已补充，可继续审核');
    dialog.visible = false;
    await loadEmployeeReviews();
    notifyPersonnelChanged();
  } finally {
    dialog.saving = false;
  }
}

function changeReviewable(category: ChangeCategory, row: ChangeReviewRow) {
  return row.status === 'pending' && !changeReviewRefreshError.value[category]
    && !changeReviewResults.value[category].some(result => result.requestId === row.id && result.status !== 'failed');
}

function changeReviewSummary(category: ChangeCategory) {
  const results = changeReviewResults.value[category];
  return `成功 ${results.filter(row => row.status === 'succeeded').length} 项；失败 ${results.filter(row => row.status === 'failed').length} 项；结果待核实 ${results.filter(row => row.status === 'unknown').length} 项`;
}

async function refreshChangeReviews(category: ChangeCategory) {
  if (changeReviewBusy.value[category]) return;
  try {
    await (category === 'department' ? loadDepartmentReviews() : loadPositionReviews());
    changeReviewRefreshError.value[category] = false;
    changeReviewResults.value[category] = [];
  } catch {
    changeReviewRefreshError.value[category] = true;
    ElMessage.warning('待审核列表读取失败，请刷新核对后再办理。');
  }
}

async function reviewChanges(category: ChangeCategory, rows: ChangeReviewRow[], decision: 'approve' | 'reject') {
  const loading = category === 'department' ? departmentLoading : positionLoading;
  if (loading.value || changeReviewBusy.value[category]
    || !(category === 'department' ? props.canReviewDepartment : props.canReviewPosition)) return;
  const requests = rows.filter(row => changeReviewable(category, row));
  if (!requests.length) return;
  const selectedIds = new Set((category === 'department' ? selectedDepartments : selectedPositions).value.map(row => row.id));
  changeReviewBusy.value[category] = true;
  loading.value = true;
  try {
    let reason = '';
    if (decision === 'reject') {
      const result = await ElMessageBox.prompt('请填写退回原因，提交人可据此重新调整。', category === 'department' ? '退回部门变更' : '退回岗位变更', {
        confirmButtonText: '确认退回', cancelButtonText: '取消', inputPattern: /\S{2,}/, inputErrorMessage: '请至少填写 2 个字',
        inputValue: requests.map(row => changeRejectReasons[category].get(row.id)).find(Boolean) ?? '',
      });
      reason = result.value;
      requests.forEach(row => changeRejectReasons[category].set(row.id, reason));
    }
    const settled = await Promise.allSettled(requests.map(async row => {
      if (category === 'department') return decision === 'approve' ? departmentsApi.approveChange(row.id) : departmentsApi.rejectChange(row.id, reason);
      return decision === 'approve' ? positionsApi.approve(row.id) : positionsApi.reject(row.id, reason);
    }));
    const results = settled.map((item, index): ChangeReviewResult => {
      const row = requests[index]!;
      const name = 'departmentName' in row ? row.departmentName : row.positionName;
      if (item.status === 'fulfilled') {
        changeRejectReasons[category].delete(row.id);
        return { requestId: row.id, name, status: 'succeeded', message: decision === 'approve' ? '已通过' : '已退回' };
      }
      const status = item.reason?.response?.status;
      const unknown = !status || status === 408 || status >= 500;
      const message = item.reason?.response?.data?.message;
      return { requestId: row.id, name, status: unknown ? 'unknown' : 'failed', message: unknown
        ? '结果待核实，请刷新核对，不会自动重试'
        : Array.isArray(message) ? message.join('；') : typeof message === 'string' ? message : '未办理，请核对最新申请状态' };
    });
    const requestIds = new Set(requests.map(row => row.id));
    changeReviewResults.value[category] = [...changeReviewResults.value[category].filter(row => !requestIds.has(row.requestId)), ...results];
    const summary = `${changeReviewSummary(category)}：${results.map(row => `${row.name}—${row.message}`).join('；')}`;
    if (results.every(row => row.status === 'succeeded')) ElMessage.success(summary);
    else ElMessage.warning(summary);
    try {
      await (category === 'department' ? loadDepartmentReviews() : loadPositionReviews());
      changeReviewRefreshError.value[category] = false;
      const retryIds = new Set([...selectedIds].filter(id => !results.some(row => row.requestId === id && row.status !== 'failed')));
      await nextTick();
      if (category === 'department') {
        const remaining = departmentItems.value.filter(row => retryIds.has(row.id) && changeReviewable(category, row));
        departmentTable.value?.clearSelection();
        remaining.forEach(row => departmentTable.value?.toggleRowSelection(row, true));
        selectedDepartments.value = remaining;
      } else {
        const remaining = positionItems.value.filter(row => retryIds.has(row.id) && changeReviewable(category, row));
        positionTable.value?.clearSelection();
        remaining.forEach(row => positionTable.value?.toggleRowSelection(row, true));
        selectedPositions.value = remaining;
      }
    } catch {
      changeReviewRefreshError.value[category] = true;
      if (category === 'department') selectedDepartments.value = [];
      else selectedPositions.value = [];
      ElMessage.warning('办理结果已保留，待审核列表读取失败。请刷新核对后再办理，不会自动重试。');
    }
    notifyPersonnelChanged();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') throw error;
  } finally {
    changeReviewBusy.value[category] = false;
    loading.value = false;
  }
}

async function approveDepartments(rows: DepartmentChangeRequest[]) { await reviewChanges('department', rows, 'approve'); }
async function rejectDepartments(rows: DepartmentChangeRequest[]) { await reviewChanges('department', rows, 'reject'); }

async function approveDepartment(row: DepartmentChangeRequest) {
  await approveDepartments([row]);
}

async function rejectDepartment(row: DepartmentChangeRequest) {
  await rejectDepartments([row]);
}

async function approvePositions(rows: PositionChangeRequest[]) {
  await reviewChanges('position', rows, 'approve');
}

async function rejectPositions(rows: PositionChangeRequest[]) {
  await reviewChanges('position', rows, 'reject');
}

async function approvePosition(row: PositionChangeRequest) {
  await approvePositions([row]);
}

async function rejectPosition(row: PositionChangeRequest) {
  await rejectPositions([row]);
}

function positionActionLabel(action: PositionChangeRequest['action']) {
  return ({ create: '新增岗位', update: '编辑岗位', deactivate: '停用岗位' })[action];
}

function toggleEmployeeSelection(item: EmployeeDataReview, checked: boolean) {
  selectedEmployees.value = checked
    ? [...selectedEmployees.value.filter((row) => row.id !== item.id), item]
    : selectedEmployees.value.filter((row) => row.id !== item.id);
}

function toggleDepartmentSelection(item: DepartmentChangeRequest, checked: boolean) {
  selectedDepartments.value = checked
    ? [...selectedDepartments.value.filter((row) => row.id !== item.id), item]
    : selectedDepartments.value.filter((row) => row.id !== item.id);
}

function togglePositionSelection(item: PositionChangeRequest, checked: boolean) {
  selectedPositions.value = checked
    ? [...selectedPositions.value.filter((row) => row.id !== item.id), item]
    : selectedPositions.value.filter((row) => row.id !== item.id);
}

onMounted(async () => {
  await Promise.all([loadEmployeeReviews(), loadDepartmentReviews(), loadPositionReviews()]);
});
</script>

<template>
  <section v-if="visible" class="pending-review-workspace">
    <div class="pending-review-workspace__head">
      <div class="review-title"><h3>待审核变更</h3><el-tooltip placement="bottom"><template #content>普通 HR 提交后由 HR 管理员审核。<br>HR 管理员可审核本人提交的变更。<br>审核通过前不改变正式数据。</template><el-icon><QuestionFilled /></el-icon></el-tooltip></div>
      <div class="pending-review-workspace__tabs" aria-label="审核事项分类">
        <button type="button" :class="{ active: activeCategory === 'all' }" @click="activeCategory = 'all'">
          全部 {{ reviewTotal }}
        </button>
        <button v-if="canReviewEmployee" type="button" :class="{ active: activeCategory === 'employee' }" @click="activeCategory = 'employee'">
          员工档案 {{ employeeTotal }}
        </button>
        <button v-if="canReviewDepartment" type="button" :class="{ active: activeCategory === 'department' }" @click="activeCategory = 'department'">
          组织架构 {{ departmentTotal }}
        </button>
        <button v-if="canReviewPosition" type="button" :class="{ active: activeCategory === 'position' }" @click="activeCategory = 'position'">岗位目录 {{ positionTotal }}</button>
      </div>
    </div>

    <template v-for="category in (['department', 'position'] as const)" :key="category">
      <el-alert v-if="changeReviewResults[category].length" :title="`${category === 'department' ? '部门' : '岗位'}变更：${changeReviewSummary(category)}`" type="info" :closable="false" class="review-batch-results" :data-testid="`${category}-review-results`">
        <ul><li v-for="item in changeReviewResults[category]" :key="item.requestId">{{ item.name }}：{{ item.message }}</li></ul>
        <p v-if="changeReviewRefreshError[category]">待审核列表读取失败，请刷新核对后再办理。</p>
        <el-button link :disabled="changeReviewBusy[category]" @click="refreshChangeReviews(category)">刷新待审核列表核对</el-button>
      </el-alert>
    </template>

    <div v-if="showEmployeeReviews" class="review-workspace review-category-section">
      <h4 v-if="activeCategory === 'all'" class="review-category-heading">员工档案 <span>{{ employeeTotal }}</span></h4>
      <el-alert v-if="employeeLoadError" :title="employeeLoadError" type="error" :closable="false" role="alert">
        <el-button link type="primary" :loading="employeeLoading" @click="loadEmployeeReviews">重试加载</el-button>
      </el-alert>
      <div v-if="selectedEmployees.length" class="review-batchbar">
        <span>已选择 <strong>{{ selectedEmployees.length }}</strong> 项</span>
        <el-button :loading="employeeLoading" @click="rejectSelectedEmployees">批量退回</el-button>
        <el-button type="primary" :loading="employeeLoading" @click="approveSelectedEmployees">批量通过（{{ selectedEmployees.length }}）</el-button>
      </div>
      <div class="desktop-result-table">
      <el-table
        v-loading="employeeLoading"
        :data="employeeItems"
        row-key="id"
        class="app-table compact-table review-table"
        @selection-change="selectedEmployees = $event"
      >
        <el-table-column type="selection" :width="reviewTableColumns.selection" :selectable="reviewIsPending" />
        <el-table-column type="index" label="序号" :width="reviewTableColumns.index" align="center" />
        <el-table-column label="变更类型" :width="reviewTableColumns.changeType"><template #default="{ row }"><el-tag type="warning" effect="plain">{{ employeeChangeType(row as EmployeeDataReview) }}</el-tag></template></el-table-column>
        <el-table-column prop="employeeName" label="审核对象" :width="reviewTableColumns.subject" />
        <el-table-column label="变更内容" :min-width="reviewTableColumns.content">
          <template #default="{ row }">
            <div class="employee-change-content">
              <div class="employee-change-content__summary">
                <span>{{ employeeChangeSummary(row as EmployeeDataReview) }}</span>
                <el-button link type="primary" @click="openEmployeeReview(row as EmployeeDataReview)">查看变更明细</el-button>
              </div>
              <div class="employee-change-content__statuses">
                <span v-if="(row as EmployeeDataReview).profileReviewStatus !== 'not_required'">
                  基础档案
                  <el-tag size="small" :type="reviewStatusType(row as EmployeeDataReview, 'profile')" effect="plain">{{ reviewStatusLabel(row as EmployeeDataReview, 'profile') }}</el-tag>
                </span>
                <span v-if="(row as EmployeeDataReview).performanceReviewStatus !== 'not_required'">
                  绩效关系
                  <el-tag size="small" :type="reviewStatusType(row as EmployeeDataReview, 'performance')" effect="plain">{{ reviewStatusLabel(row as EmployeeDataReview, 'performance') }}</el-tag>
                </span>
              </div>
              <div v-if="(row as EmployeeDataReview).validationWarnings?.length" class="review-warning">
                {{ (row as EmployeeDataReview).validationWarnings?.map(reviewWarningText).join('；') }}
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="提交人" :width="reviewTableColumns.submitter"><template #default="{ row }">{{ (row as EmployeeDataReview).createdBy?.name || '系统导入' }}</template></el-table-column>
        <el-table-column label="提交时间" :width="reviewTableColumns.submittedAt"><template #default="{ row }">{{ formatDateTime((row as EmployeeDataReview).createdAt) }}</template></el-table-column>
        <el-table-column label="操作" :width="reviewTableColumns.actions" fixed="right">
          <template #default="{ row }">
            <template v-if="reviewIsPending(row as EmployeeDataReview)">
              <el-button v-if="reviewHasPerformanceBlocker(row as EmployeeDataReview)" link type="primary" @click="openManagerDialog(row as EmployeeDataReview)">补充上级</el-button>
              <el-button :loading="employeeLoading" @click="rejectEmployee(row as EmployeeDataReview)">退回</el-button>
              <el-button type="primary" :loading="employeeLoading" @click="approveEmployee(row as EmployeeDataReview)">通过</el-button>
            </template>
            <span v-else>已处理</span>
          </template>
        </el-table-column>
      </el-table>
      </div>
      <div v-loading="employeeLoading" class="mobile-result-list review-mobile-list">
        <MobileResultCard v-for="item in employeeItems" :key="item.id">
          <template #title>
            <el-checkbox :model-value="selectedEmployees.some((row) => row.id === item.id)" :disabled="!reviewIsPending(item)" @change="toggleEmployeeSelection(item, Boolean($event))">{{ item.employeeName }}</el-checkbox>
          </template>
          <template #status><el-tag type="warning" effect="plain">{{ employeeChangeType(item) }}</el-tag></template>
          <div class="mobile-result-field"><span class="mobile-result-field__label">变更内容</span><span class="mobile-result-field__value">{{ employeeChangeSummary(item) }}</span></div>
          <div class="mobile-result-field"><span class="mobile-result-field__label">提交人</span><span class="mobile-result-field__value">{{ item.createdBy?.name || '系统导入' }}</span></div>
          <div class="mobile-result-field"><span class="mobile-result-field__label">提交时间</span><span class="mobile-result-field__value">{{ formatDateTime(item.createdAt) }}</span></div>
          <template #actions>
            <el-button link type="primary" @click="openEmployeeReview(item)">查看变更明细</el-button>
            <el-button v-if="reviewHasPerformanceBlocker(item)" link type="primary" @click="openManagerDialog(item)">补充上级</el-button>
            <el-button :loading="employeeLoading" @click="rejectEmployee(item)">退回</el-button>
            <el-button type="primary" :loading="employeeLoading" @click="approveEmployee(item)">通过</el-button>
          </template>
        </MobileResultCard>
      </div>
      <ListPagination v-model:current-page="employeePage" v-model:page-size="employeePageSize" :total="employeeTotal" @change="loadEmployeeReviews" />
      <el-empty v-if="activeCategory === 'employee' && !employeeLoading && !employeeItems.length" description="暂无员工档案待审核变更" />
    </div>

    <div v-if="showDepartmentReviews" class="review-category-section">
      <h4 v-if="activeCategory === 'all'" class="review-category-heading">组织架构 <span>{{ departmentTotal }}</span></h4>
      <div v-if="selectedDepartments.length" class="review-batchbar">
        <span>已选择 <strong>{{ selectedDepartments.length }}</strong> 项</span>
        <el-button :loading="departmentLoading" @click="rejectDepartments(selectedDepartments)">批量退回</el-button>
        <el-button type="primary" :loading="departmentLoading" @click="approveDepartments(selectedDepartments)">批量通过（{{ selectedDepartments.length }}）</el-button>
      </div>
      <div class="desktop-result-table">
      <el-table ref="departmentTable" v-loading="departmentLoading" :data="departmentItems" row-key="id" class="app-table compact-table review-table" @selection-change="selectedDepartments = $event">
        <el-table-column type="selection" :width="reviewTableColumns.selection" :selectable="row => changeReviewable('department', row as DepartmentChangeRequest)" />
        <el-table-column type="index" label="序号" :width="reviewTableColumns.index" align="center" />
        <el-table-column label="变更类型" :width="reviewTableColumns.changeType"><template #default="{ row }"><el-tag type="warning" effect="plain">{{ departmentActionLabel((row as DepartmentChangeRequest).action) }}</el-tag></template></el-table-column>
        <el-table-column prop="departmentName" label="审核对象" :width="reviewTableColumns.subject" />
        <el-table-column label="变更内容" :min-width="reviewTableColumns.content"><template #default="{ row }">{{ departmentChangeSummary(row as DepartmentChangeRequest) }}</template></el-table-column>
        <el-table-column label="提交人" :width="reviewTableColumns.submitter"><template #default="{ row }">{{ (row as DepartmentChangeRequest).createdBy?.name || '未知' }}</template></el-table-column>
        <el-table-column label="提交时间" :width="reviewTableColumns.submittedAt"><template #default="{ row }">{{ formatDateTime((row as DepartmentChangeRequest).createdAt) }}</template></el-table-column>
        <el-table-column label="操作" :width="reviewTableColumns.actions" fixed="right"><template #default="{ row }"><el-button :disabled="departmentLoading || !changeReviewable('department', row as DepartmentChangeRequest)" @click="rejectDepartment(row as DepartmentChangeRequest)">退回</el-button><el-button type="primary" :disabled="departmentLoading || !changeReviewable('department', row as DepartmentChangeRequest)" @click="approveDepartment(row as DepartmentChangeRequest)">通过</el-button></template></el-table-column>
      </el-table>
      </div>
      <div v-loading="departmentLoading" class="mobile-result-list review-mobile-list">
        <MobileResultCard v-for="item in departmentItems" :key="item.id">
          <template #title><el-checkbox :model-value="selectedDepartments.some((row) => row.id === item.id)" :disabled="departmentLoading || !changeReviewable('department', item)" @change="toggleDepartmentSelection(item, Boolean($event))">{{ item.departmentName }}</el-checkbox></template>
          <template #status><el-tag type="warning" effect="plain">{{ departmentActionLabel(item.action) }}</el-tag></template>
          <div class="mobile-result-field"><span class="mobile-result-field__label">变更内容</span><span class="mobile-result-field__value">{{ departmentChangeSummary(item) }}</span></div>
          <div class="mobile-result-field"><span class="mobile-result-field__label">提交人</span><span class="mobile-result-field__value">{{ item.createdBy?.name || '未知' }}</span></div>
          <div class="mobile-result-field"><span class="mobile-result-field__label">提交时间</span><span class="mobile-result-field__value">{{ formatDateTime(item.createdAt) }}</span></div>
          <template #actions><el-button :disabled="departmentLoading || !changeReviewable('department', item)" @click="rejectDepartment(item)">退回</el-button><el-button type="primary" :disabled="departmentLoading || !changeReviewable('department', item)" @click="approveDepartment(item)">通过</el-button></template>
        </MobileResultCard>
      </div>
      <ListPagination v-model:current-page="departmentPage" v-model:page-size="departmentPageSize" :total="departmentTotal" @change="loadDepartmentReviews" />
      <el-empty v-if="activeCategory === 'department' && !departmentLoading && !departmentItems.length" description="暂无部门架构待审核变更" />
    </div>

    <div v-if="showPositionReviews" class="review-category-section">
      <h4 v-if="activeCategory === 'all'" class="review-category-heading">岗位目录 <span>{{ positionTotal }}</span></h4>
      <div v-if="selectedPositions.length" class="review-batchbar">
        <span>已选择 <strong>{{ selectedPositions.length }}</strong> 项</span>
        <el-button :loading="positionLoading" @click="rejectPositions(selectedPositions)">批量退回</el-button>
        <el-button type="primary" :loading="positionLoading" @click="approvePositions(selectedPositions)">批量通过（{{ selectedPositions.length }}）</el-button>
      </div>
      <div class="desktop-result-table">
      <el-table ref="positionTable" v-loading="positionLoading" :data="positionItems" row-key="id" class="app-table compact-table review-table" @selection-change="selectedPositions = $event">
        <el-table-column type="selection" :width="reviewTableColumns.selection" :selectable="row => changeReviewable('position', row as PositionChangeRequest)" />
        <el-table-column type="index" label="序号" :width="reviewTableColumns.index" align="center" />
        <el-table-column label="变更类型" :width="reviewTableColumns.changeType"><template #default="{ row }"><el-tag type="warning" effect="plain">{{ positionActionLabel((row as PositionChangeRequest).action) }}</el-tag></template></el-table-column>
        <el-table-column prop="positionName" label="审核对象" :width="reviewTableColumns.subject" />
        <el-table-column label="变更内容" :min-width="reviewTableColumns.content"><template #default="{ row }"><div>岗位名称：{{ (row as PositionChangeRequest).proposedValue.name || '-' }}；岗位族：{{ (row as PositionChangeRequest).proposedValue.jobFamily || '未分类' }}</div><div v-if="(row as PositionChangeRequest).warnings?.length" class="review-warning">{{ (row as PositionChangeRequest).warnings.join('；') }}</div></template></el-table-column>
        <el-table-column label="提交人" :width="reviewTableColumns.submitter"><template #default="{ row }">{{ (row as PositionChangeRequest).createdBy?.name || '未知' }}</template></el-table-column>
        <el-table-column label="提交时间" :width="reviewTableColumns.submittedAt"><template #default="{ row }">{{ formatDateTime((row as PositionChangeRequest).createdAt) }}</template></el-table-column>
        <el-table-column label="操作" :width="reviewTableColumns.actions" fixed="right"><template #default="{ row }"><el-button :disabled="positionLoading || !changeReviewable('position', row as PositionChangeRequest)" @click="rejectPosition(row as PositionChangeRequest)">退回</el-button><el-button type="primary" :disabled="positionLoading || !changeReviewable('position', row as PositionChangeRequest)" @click="approvePosition(row as PositionChangeRequest)">通过</el-button></template></el-table-column>
      </el-table>
      </div>
      <div v-loading="positionLoading" class="mobile-result-list review-mobile-list">
        <MobileResultCard v-for="item in positionItems" :key="item.id">
          <template #title><el-checkbox :model-value="selectedPositions.some((row) => row.id === item.id)" :disabled="positionLoading || !changeReviewable('position', item)" @change="togglePositionSelection(item, Boolean($event))">{{ item.positionName }}</el-checkbox></template>
          <template #status><el-tag type="warning" effect="plain">{{ positionActionLabel(item.action) }}</el-tag></template>
          <div class="mobile-result-field"><span class="mobile-result-field__label">岗位信息</span><span class="mobile-result-field__value">{{ item.proposedValue.name || '-' }} · {{ item.proposedValue.jobFamily || '未分类' }}</span></div>
          <div class="mobile-result-field"><span class="mobile-result-field__label">提交人</span><span class="mobile-result-field__value">{{ item.createdBy?.name || '未知' }}</span></div>
          <div class="mobile-result-field"><span class="mobile-result-field__label">提交时间</span><span class="mobile-result-field__value">{{ formatDateTime(item.createdAt) }}</span></div>
          <template #actions><el-button :disabled="positionLoading || !changeReviewable('position', item)" @click="rejectPosition(item)">退回</el-button><el-button type="primary" :disabled="positionLoading || !changeReviewable('position', item)" @click="approvePosition(item)">通过</el-button></template>
        </MobileResultCard>
      </div>
      <ListPagination v-model:current-page="positionPage" v-model:page-size="positionPageSize" :total="positionTotal" @change="loadPositionReviews" />
      <el-empty v-if="activeCategory === 'position' && !positionLoading && !positionItems.length" description="暂无岗位待审核变更" />
    </div>

    <el-empty v-if="activeCategory === 'all' && !allLoading && reviewTotal === 0" description="暂无待审核变更" />

    <BusinessDetailDrawer v-model="employeeReviewDrawer.visible" title="员工变更明细" :subtitle="employeeReviewDrawer.row?.employeeName" variant="workflow">
      <p class="employee-review-note">仅展示本次变更。审核通过前不改变正式档案；需修改时请退回，由提交人继续修改原申请。</p>
      <EmployeeReviewDifferences :groups="reviewGroups" />
      <template #footer>
        <el-button @click="employeeReviewDrawer.visible = false">关闭</el-button>
        <el-button v-if="canReviewEmployee && employeeReviewDrawer.row" type="primary" @click="openOriginalEmployeeReview">查看原申请及办理记录</el-button>
      </template>
    </BusinessDetailDrawer>

    <el-dialog v-model="managerDialog.visible" title="补充绩效直属上级" width="480px" :close-on-click-modal="false" destroy-on-close>
      <p>为 <strong>{{ managerDialog.employeeName }}</strong> 选择系统内绩效直属上级。</p>
      <UserSelect v-model="managerDialog.managerId" placeholder="搜索姓名或工号选择绩效直属上级" />
      <template #footer><el-button @click="managerDialog.visible = false">取消</el-button><el-button type="primary" :loading="managerDialog.saving" @click="confirmManager">保存并返回审核</el-button></template>
    </el-dialog>
  </section>
</template>

<style scoped>
.pending-review-workspace { margin-top: 22px; padding: 20px; border: 1px solid #dfe5ee; border-radius: 16px; background: #fff; }
.pending-review-workspace__head { display: flex; align-items: flex-end; justify-content: space-between; gap: 18px; margin-bottom: 18px; }
.pending-review-workspace__head h3 { margin: 0 0 4px; }
.review-title { display: flex; align-items: center; gap: 8px; }.review-title .el-icon { color: #98a2b3; cursor: help; }
.pending-review-workspace__tabs { display: flex; gap: 8px; padding: 4px; border-radius: 10px; background: #f2f4f7; }
.pending-review-workspace__tabs button { border: 0; padding: 8px 14px; border-radius: 8px; background: transparent; color: #475467; cursor: pointer; }
.pending-review-workspace__tabs button.active { background: #fff; color: #175cd3; box-shadow: 0 1px 3px rgb(16 24 40 / 12%); }
.review-batchbar { display: flex; align-items: center; justify-content: flex-end; gap: 14px; margin-bottom: 12px; }
.review-category-section + .review-category-section { margin-top: 22px; padding-top: 22px; border-top: 1px solid #eef2f6; }
.review-category-heading { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; color: #344054; }
.review-category-heading span { min-width: 24px; padding: 1px 8px; border-radius: 999px; background: #eef4ff; color: #3563e9; font-size: 12px; text-align: center; }
.review-table :deep(.el-table__cell) { padding: 10px 0; vertical-align: middle; }
.review-table :deep(.cell) { line-height: 22px; }
.employee-review-note { margin: 0 0 18px; color: var(--el-text-color-secondary); font-size: 13px; line-height: 22px; }
.employee-change-content { display: grid; gap: 6px; }
.employee-change-content__summary { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; }
.employee-change-content__statuses { display: flex; flex-wrap: wrap; gap: 6px 12px; color: #667085; font-size: 12px; }
.employee-change-content__statuses span { display: inline-flex; align-items: center; gap: 5px; }
.review-warning { color: #b54708 !important; }
@media (max-width: 760px) {
  .pending-review-workspace { padding: 14px; }
  .pending-review-workspace__head { align-items: stretch; flex-direction: column; }
  .pending-review-workspace__tabs { width: 100%; }
  .pending-review-workspace__tabs button { flex: 1; }
  .review-mobile-list { padding: 0 0 12px; }
}
</style>
