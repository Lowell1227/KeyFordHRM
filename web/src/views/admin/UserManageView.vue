<script setup lang="ts">
import { isHistoricalFirstHire } from '@/utils/onboarding-validation';
import { hasModuleCapability } from '@/utils/module-permissions';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router';
import { isAxiosError } from 'axios';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  ArrowRight,
  QuestionFilled,
  Search,
  Setting,
  Warning,
} from '@element-plus/icons-vue';
import { departmentsApi } from '@/api/departments.api';
import {
  employeeArchivesApi,
  type EmployeeArchive,
  type EmployeeDataReview,
  type ArchiveBatchResult,
  type EmployeeArchiveIssue,
  type EmployeeOnboardingResult,
} from '@/api/employee-archives.api';
import { usersApi } from '@/api/users.api';
import { talentPoolApi } from '@/api/talent-pool.api';
import { talentRecruitmentApi } from '@/api/talent-recruitment.api';
import { positionsApi } from '@/api/positions.api';
import { onboardingRecruitmentPrefill, type RecruitmentOnboardingPrefill } from '@/views/talent/application-presentation';
import { uploadApi } from '@/api/upload.api';
import ChartCard from '@/components/common/ChartCard.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import EmployeeArchiveIssues from '@/components/common/EmployeeArchiveIssues.vue';
import { archiveMaintenanceHint } from '@/utils/employee-archive-maintenance';
import type { EmployeeArchiveIssueExemption } from '@/api/employee-archives.api';
import QueryFilterPanel from '@/components/common/QueryFilterPanel.vue';
import UserSelect from '@/components/common/UserSelect.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import EmployeeArchiveInlineEditor from './components/EmployeeArchiveInlineEditor.vue';
import DepartmentEditDrawer from './components/DepartmentEditDrawer.vue';
import DirectReportsPopover from './components/DirectReportsPopover.vue';
import RosterExportDialog from './components/RosterExportDialog.vue';
import DepartmentCreateDrawer from './components/DepartmentCreateDrawer.vue';
import EmployeeCreateDrawer from './components/EmployeeCreateDrawer.vue';
import EmployeeReentryDrawer from './components/EmployeeReentryDrawer.vue';
import EmploymentRecordDrawer from './components/EmploymentRecordDrawer.vue';
import { employmentChangeLabels } from './components/employment-presentation';
import EmployeeIntakeCancelDialog from './components/EmployeeIntakeCancelDialog.vue';
import EmployeeApplicationDetail from './components/EmployeeApplicationDetail.vue';
import ReturnedPerformanceEditor from './components/ReturnedPerformanceEditor.vue';
import DepartmentAssignmentDialog from './components/DepartmentAssignmentDialog.vue';
import EmployeeArrivalConfirmation from './components/EmployeeArrivalConfirmation.vue';
import EmployeeChangeHistory from './components/EmployeeChangeHistory.vue';
import PersonnelPendingReviews from './components/PersonnelPendingReviews.vue';
import PersonnelMoreActions from './components/PersonnelMoreActions.vue';
import EmployeeAccountPanel from './components/EmployeeAccountPanel.vue';
import ModulePermissionsPanel from './components/ModulePermissionsPanel.vue';
import EmployeeAccountSourcesDrawer from './components/EmployeeAccountSourcesDrawer.vue';
import { accountAccessLabels } from '@/utils/account-access';
import OnboardingHandoffList from './components/OnboardingHandoffList.vue';
import { applicationProgress, applicationType, archiveSubmissionMessage, canReviseArrivalDate, isCancelledNewHireArrival, isPendingArrival, isPersonnelLifecycleRequest } from '@/utils/employee-lifecycle';
import { formatBusinessIdentityLabel } from '@/components/layout/business-identity';
import { useAuthStore } from '@/stores/auth.store';
import type { AccountAccessState, Attachment, BusinessIdentity, Department, HrCapability, SystemPermission, UpdateDepartmentStructureBody, User as ManagedUser, UserQuery } from '@/types/api.types';
import type { SysRole, UserStatus } from '@/types/enums';
import { formatDate, formatDateTime } from '@/utils/date';
import { isTopLevelDepartmentLeader } from '@/utils/organization-relations';
import { formatPersonnelIdentityLabel } from '@/utils/personnel-identity';
import { employeeContractStatus, formatEmployeeContractDate } from '@/utils/employee-contract-status';
import { contractCompany, contractTitle, groupEmployeeContracts, overlappingContractIds } from '@/utils/employee-contract-presentation';

type PersonnelView = 'org' | 'users' | 'processing';

const props = withDefaults(defineProps<{ mode?: PersonnelView }>(), { mode: 'users' });
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const dingtalkStateLabels = {
  unbound: '未关联',
  enabled: '已关联·启用',
  disabled: '已关联·停用',
} as const;

const dingtalkStateTagType = {
  unbound: 'info',
  enabled: 'success',
  disabled: 'warning',
} as const;

const companyLabels: Record<string, string> = {
  fuede: '孚德',
  beijing_fuede: '北京孚德',
  fuede_sports: '孚德体育文化',
  fansibao: '凡思堡',
};

const contractTypeLabels: Record<string, string> = {
  contract: '首签',
  renewal: '续签',
  transfer: '转签',
};

const employmentTypeLabels: Record<string, string> = {
  full_time: '全职',
  part_time: '兼职',
  internship: '实习',
  rehire: '返聘',
  external: '外部',
};

const activeView = ref<PersonnelView>(props.mode);
const isSystemAdmin = computed(() => auth.user?.sysRole === 'system_admin' && !auth.user.isAssessorOnly);
const canManageEmployeeAccounts = computed(() => auth.user?.loginMode === 'formal' && auth.user.canManageEmployeeAccounts === true);
const accountSourcesVisible = ref(false);
const accountSaving = ref(false);
const hasHrCapability = (capability: HrCapability) => hasModuleCapability(auth.user, capability);
const canEditArchive = computed(() => hasHrCapability('employee_archive_edit'));
const canReviewArchive = computed(() => hasHrCapability('employee_archive_review'));
const canViewArchive = computed(() => hasHrCapability('employee_archive_view'));
const canManageLifecycle = computed(() => hasHrCapability('employee_lifecycle_manage'));
const canManageContracts = computed(() => hasHrCapability('employee_contract_manage'));
const canExportRoster = computed(() => hasHrCapability('employee_archive_export') || hasHrCapability('employee_directory_export'));
const canViewPersonnelWorkflow = computed(() => canViewArchive.value || canManageLifecycle.value || canReviewArchive.value);
const canEditOrganization = computed(() => hasHrCapability('organization_edit'));
const canReviewDepartmentChanges = computed(() => hasHrCapability('organization_review'));
const accountManagementOnly = computed(() => canManageEmployeeAccounts.value && !canViewPersonnelWorkflow.value && !canEditOrganization.value && !canReviewDepartmentChanges.value && !isSystemAdmin.value);

const roleLabels: Record<SysRole, string> = {
  system_admin: '系统管理员',
  hr: 'HR 管理员',
  hr_user: '普通 HR',
  chairman: '标准用户',
  vp: '标准用户',
  dept_head: '标准用户',
  manager: '标准用户',
  employee: '标准用户',
};

const systemPermissionLabels: Record<SystemPermission, string> = {
  system_admin: '系统管理员',
  hr_admin: 'HR 管理员',
  hr_user: '普通 HR',
  standard_user: '标准用户',
};

const statusLabels: Record<UserStatus, string> = {
  active: '在职',
  probation: '试用期',
  pending_entry: '待入职',
  resigned: '已离职',
};

const statusTagType: Record<UserStatus, 'success' | 'warning' | 'info'> = {
  active: 'success',
  probation: 'warning',
  pending_entry: 'warning',
  resigned: 'info',
};

const sysRoleOptions: { label: string; value: SysRole }[] = [
  { label: '系统管理员', value: 'system_admin' },
  { label: 'HR 管理员', value: 'hr' },
  { label: '普通 HR', value: 'hr_user' },
  { label: '标准用户', value: 'employee' },
];

function normalizeSystemRole(user: Pick<ManagedUser, 'sysRole' | 'systemPermission'>): SysRole {
  if (user.systemPermission === 'system_admin' || user.sysRole === 'system_admin') return 'system_admin';
  if (user.systemPermission === 'hr_admin' || user.sysRole === 'hr') return 'hr';
  if (user.systemPermission === 'hr_user' || user.sysRole === 'hr_user') return 'hr_user';
  return 'employee';
}

function systemPermissionLabel(user: Pick<ManagedUser, 'sysRole' | 'systemPermission' | 'hrCapabilities'>): string {
  if (normalizeSystemRole(user) === 'hr_user'
    && user.hrCapabilities?.includes('cycle_plan_edit') && user.hrCapabilities.includes('performance_publish')) return '绩效专员';
  return user.systemPermission
    ? systemPermissionLabels[user.systemPermission]
    : roleLabels[user.sysRole];
}

function businessIdentityText(identity: BusinessIdentity): string {
  return formatBusinessIdentityLabel(identity);
}

function directoryStatus(person: { status: UserStatus; cancelledOnboardingId?: string }) {
  return person.cancelledOnboardingId ? '入职已取消' : statusLabels[person.status];
}

function directoryEmployeeNo(person: { employeeNo?: string | null; cancelledOnboardingId?: string }) {
  return person.employeeNo || (person.cancelledOnboardingId ? '未分配工号' : '工号待补充');
}

type EmployeeDirectoryCategory = 'all' | UserStatus | 'archived' | 'cancelled_onboarding';
type PersonnelProcessingCategory = 'applications' | 'arrivals' | 'reviews' | 'draft' | 'handoff';

const employeeCategoryOptions: { label: string; value: EmployeeDirectoryCategory }[] = [
  { label: '全部', value: 'all' },
  { label: '在职', value: 'active' },
  { label: '试用期', value: 'probation' },
  { label: '待入职', value: 'pending_entry' },
  { label: '已离职', value: 'resigned' },
  { label: '历史记录', value: 'archived' },
];

const processingCategoryOptions: { label: string; value: PersonnelProcessingCategory }[] = [
  { label: '办理中', value: 'applications' },
  { label: '待人事接收', value: 'handoff' },
  { label: '待确认到岗', value: 'arrivals' },
  { label: '待我审核', value: 'reviews' },
  { label: '草稿', value: 'draft' },
];

const departments = ref<Department[]>([]);
const deptLoading = ref(false);
const selectedDeptId = ref('');
const UNASSIGNED_DEPARTMENT_ID = '__unassigned__';

const flattenedDepartments = computed<Department[]>(() => {
  const result: Department[] = [];
  const walk = (items: Department[]) => {
    items.forEach((item) => {
      result.push(item);
      if (item.children?.length) walk(item.children);
    });
  };
  walk(departments.value);
  return result;
});

const selectedDept = computed<Department | null>(() => {
  if (selectedDeptId.value === UNASSIGNED_DEPARTMENT_ID) {
    return {
      id: UNASSIGNED_DEPARTMENT_ID,
      name: '未分配人员',
      fullPath: '组织根节点 / 未分配人员',
      parentId: null,
      company: 'fuede',
      sortOrder: -1,
      isActive: true,
      directMemberCount: orgMemberTotal.value,
      memberCount: orgMemberTotal.value,
      children: [],
    };
  }
  return flattenedDepartments.value.find((dept) => dept.id === selectedDeptId.value) ?? null;
});

const childDeptCount = computed(() => selectedDept.value?.children?.length ?? 0);
const selectedDeptIssueBadges = computed(() => getDeptIssueBadges(selectedDept.value));

const orgMembers = ref<ManagedUser[]>([]);
const orgMemberTotal = ref(0);
const unassignedMemberTotal = ref(0);
const orgMemberLoading = ref(false);
const orgMemberPage = ref(1);
const selectedOrgMembers = ref<ManagedUser[]>([]);
const assignmentDialog = ref({ visible: false, targetDepartmentId: '', userIds: [] as string[] });
const assignmentMessage = ref('');
const assignmentNeedsRefresh = ref(false);
const assignmentRefreshing = ref(false);
let memberRequest = 0;
const draggedUserIds = ref<string[]>([]);
const selectedOrgIsUnassigned = computed(() => selectedDeptId.value === UNASSIGNED_DEPARTMENT_ID);
const canAssignMembers = computed(() => canEditArchive.value && selectedOrgIsUnassigned.value && !assignmentNeedsRefresh.value && !assignmentRefreshing.value);
const assignmentMembers = computed(() => orgMembers.value.filter(row => assignmentDialog.value.userIds.includes(row.id)));

const userList = ref<ManagedUser[]>([]);
const userTotal = ref(0);
const userLoading = ref(false);
const userLoadError = ref('');
const appliedUserQuery = ref<UserQuery | null>(null);
let userLoadGeneration = 0;
const employeeCategory = ref<EmployeeDirectoryCategory>('active');
const processingCategory = ref<PersonnelProcessingCategory>('applications');
const userArchiveView = computed(() => employeeCategory.value === 'archived');
const isHistoryCategory = computed(() => userArchiveView.value || employeeCategory.value === 'cancelled_onboarding');
const isResignedCategory = computed(() => employeeCategory.value === 'resigned');
const isDraftCategory = computed(() => activeView.value === 'processing' && processingCategory.value === 'draft');
const isArchiveApplications = computed(() => !accountManagementOnly.value && activeView.value === 'users' && route.query.tab === 'changes');
const isApplicationsCategory = computed(() => isArchiveApplications.value || (activeView.value === 'processing' && ['applications', 'arrivals'].includes(processingCategory.value)));
const isReviewsCategory = computed(() => activeView.value === 'processing' && processingCategory.value === 'reviews');
const visibleProcessingCategoryOptions = computed(() => processingCategoryOptions.filter((item) => (
  item.value === 'applications' || item.value === 'arrivals'
    ? canViewPersonnelWorkflow.value
    : item.value === 'reviews'
      ? canReviewArchive.value || canReviewDepartmentChanges.value
      : (canEditArchive.value || canManageLifecycle.value)
)));
const canSelectEmployeesForArchive = computed(() => (
  canEditArchive.value && (isResignedCategory.value || userArchiveView.value)
));
const selectedUsers = ref<ManagedUser[]>([]);
const userQuery = ref<UserQuery>({
  page: 1,
  pageSize: 20,
  keyword: '',
  deptId: undefined,
  sysRole: undefined,
  status: undefined,
});
const userPage = computed({
  get: () => userQuery.value.page ?? 1,
  set: (value: number) => { userQuery.value.page = value; },
});
const userPageSize = computed({
  get: () => userQuery.value.pageSize ?? 20,
  set: (value: number) => { userQuery.value.pageSize = value; },
});
const checkUsers = ref<ManagedUser[]>([]);
const checkLoading = ref(false);
const issueLevelFilter = ref<'all' | 'danger' | 'warning' | 'info'>('all');

type IssueItem = {
  key: string;
  type: '部门' | '人员';
  title: string;
  detail: string;
  level: 'warning' | 'danger' | 'info';
  deptId?: string;
  userId?: string;
  keyword?: string;
  targetView: 'org' | 'users';
  action?: 'open-leader' | 'open-approver';
};

type DeptIssueBadge = {
  label: string;
  level: 'danger' | 'warning' | 'info';
};

const departmentIssueItems = computed<IssueItem[]>(() =>
  flattenedDepartments.value.flatMap((dept) => {
    const items: IssueItem[] = [];
    const directMemberCount = dept.directMemberCount ?? 0;
    const hasActiveWorkload = directMemberCount > 0;

    if (!dept.leaderId) {
      items.push({
        key: `${dept.id}-leader`,
        type: '部门',
        title: `${dept.name} 未设置部门负责人`,
        detail: '部门负责人负责本部门管理和绩效复核。',
        level: 'warning',
        deptId: dept.id,
        targetView: 'org',
        action: 'open-leader',
      });
    }
    if (hasActiveWorkload && !dept.effectiveApproverId) {
      items.push({
        key: `${dept.id}-approver`,
        type: '部门',
        title: `${dept.name} 未设置分管领导`,
        detail: '当前部门有在职员工，但没有可自动匹配的业务上级。请补齐部门负责人及其绩效直属上级；最高层级可手动设置。',
        level: 'danger',
        deptId: dept.id,
        targetView: 'org',
        action: 'open-approver',
      });
    }
    if ((dept.memberCount ?? 0) === 0 && !dept.children?.length) {
      items.push({
        key: `${dept.id}-empty`,
        type: '部门',
        title: `${dept.name} 暂无在职人员`,
        detail: '如果是临时部门可以保留，否则请核对 HRM 组织和员工任职归属。',
        level: 'info',
        deptId: dept.id,
        targetView: 'org',
      });
    }
    return items;
  }),
);

const userIssueItems = computed<IssueItem[]>(() =>
  checkUsers.value.flatMap((user) => {
    const items: IssueItem[] = [];
    const isTopLeader = isTopLevelDepartmentLeader(user, flattenedDepartments.value);
    if (user.status !== 'resigned' && !user.directManagerId && !isTopLeader) {
      items.push({
        key: `${user.id}-manager`,
        type: '人员',
        title: `${user.name} 未设置绩效直属上级`,
        detail: `${user.deptName || '未分配部门'} · ${user.position || '岗位待补充'}`,
        level: 'warning',
        userId: user.id,
        keyword: user.name,
        targetView: 'users',
      });
    }
    if (!user.deptId && user.status !== 'resigned') {
      items.push({
        key: `${user.id}-dept`,
        type: '人员',
        title: `${user.name} 未分配部门`,
        detail: '绩效模板匹配和部门统计都依赖部门归属。',
        level: 'danger',
        userId: user.id,
        keyword: user.name,
        targetView: 'users',
      });
    }
    if (user.status === 'resigned' && ['hr', 'system_admin'].includes(user.sysRole)) {
      items.push({
        key: `${user.id}-role`,
        type: '人员',
        title: `${user.name} 已离职但仍保留 ${systemPermissionLabel(user)}权限`,
        detail: '建议确认是否需要清理系统权限。',
        level: 'warning',
        userId: user.id,
        keyword: user.name,
        targetView: 'users',
      });
    }
    return items;
  }),
);

const issueItems = computed(() => [...departmentIssueItems.value, ...userIssueItems.value]);
const dangerIssueCount = computed(() => issueItems.value.filter((item) => item.level === 'danger').length);
const warningIssueCount = computed(() => issueItems.value.filter((item) => item.level === 'warning').length);
const infoIssueCount = computed(() => issueItems.value.filter((item) => item.level === 'info').length);
const filteredDepartmentIssueItems = computed(() => filterIssueItems(departmentIssueItems.value));
const filteredUserIssueItems = computed(() => filterIssueItems(userIssueItems.value));

async function loadDepartments() {
  deptLoading.value = true;
  try {
    departments.value = await departmentsApi.findAll({ isActive: true });
    if (!selectedDeptId.value && flattenedDepartments.value.length > 0) {
      selectedDeptId.value = flattenedDepartments.value[0].id;
    }
    return true;
  } catch {
    departments.value = [];
    return false;
  } finally {
    deptLoading.value = false;
  }
}

async function loadUnassignedMemberTotal() {
  try {
    const res = await usersApi.findAll({ page: 1, pageSize: 1, unassigned: true });
    unassignedMemberTotal.value = res.total;
  } catch {
    unassignedMemberTotal.value = 0;
  }
}

async function loadOrgMembers(): Promise<boolean> {
  const current = ++memberRequest;
  if (!selectedDeptId.value) {
    orgMembers.value = [];
    orgMemberTotal.value = 0;
    orgMemberLoading.value = false;
    return false;
  }
  orgMemberLoading.value = true;
  try {
    const res = await usersApi.findAll({
      page: orgMemberPage.value,
      pageSize: 8,
      deptId: selectedOrgIsUnassigned.value ? undefined : selectedDeptId.value,
      unassigned: selectedOrgIsUnassigned.value || undefined,
    });
    if (current !== memberRequest) return false;
    if (!res.items.length && orgMemberPage.value > 1 && res.total <= (orgMemberPage.value - 1) * 8) {
      orgMemberPage.value = Math.max(1, Math.ceil(res.total / 8));
      return await loadOrgMembers();
    }
    orgMembers.value = res.items;
    orgMemberTotal.value = res.total;
    if (selectedOrgIsUnassigned.value) unassignedMemberTotal.value = res.total;
    return true;
  } catch {
    if (current !== memberRequest) return false;
    orgMembers.value = [];
    orgMemberTotal.value = 0;
    return false;
  } finally {
    if (current === memberRequest) orgMemberLoading.value = false;
  }
}

async function loadUsers() {
  const generation = ++userLoadGeneration;
  userLoading.value = true;
  userLoadError.value = '';
  try {
    const categoryStatus = ['active', 'probation', 'pending_entry', 'resigned'].includes(employeeCategory.value)
      ? employeeCategory.value as UserStatus
      : undefined;
    const query: UserQuery = {
      ...userQuery.value,
      status: employeeCategory.value === 'cancelled_onboarding' ? 'pending_entry' : categoryStatus,
      cancelledOnboarding: canViewArchive.value && ['pending_entry', 'cancelled_onboarding'].includes(employeeCategory.value)
        ? employeeCategory.value === 'cancelled_onboarding' : undefined,
      archived: userArchiveView.value || undefined,
      includeResigned: employeeCategory.value === 'all' || undefined,
      keyword: userQuery.value.keyword?.trim() || undefined,
    };
    const res = await usersApi.findAll(query);
    if (generation !== userLoadGeneration) return;
    const lastPage = Math.max(1, Math.ceil(res.total / (query.pageSize ?? 20)));
    if (res.items.length === 0 && res.total > 0 && (query.page ?? 1) > lastPage) {
      userQuery.value.page = lastPage;
      await loadUsers();
      return;
    }
    userList.value = res.items;
    userTotal.value = res.total;
    appliedUserQuery.value = query;
    selectedUsers.value = [];
  } catch (error) {
    if (generation !== userLoadGeneration) return;
    userList.value = [];
    userTotal.value = 0;
    selectedUsers.value = [];
    appliedUserQuery.value = null;
    userLoadError.value = isAxiosError(error) && error.response?.status === 403
      ? '没有查看员工列表的权限，请联系管理员。'
      : '员工列表加载失败，请重试。';
  } finally {
    if (generation === userLoadGeneration) userLoading.value = false;
  }
}

async function changeEmployeeCategory(category: EmployeeDirectoryCategory) {
  if (route.query.tab === 'changes') await router.replace({ query: { ...route.query, tab: undefined, requestId: undefined, applicationId: undefined, assistantRequestId: undefined } });
  employeeCategory.value = category;
  if (category === 'archived') userQuery.value.needsMaintenance = undefined;
  selectedUsers.value = [];
  userQuery.value.page = 1;
  await loadUsers();
}

const rosterExportVisible = ref(false);
const rosterExportQuery = ref<UserQuery>({});
const rosterExportTotal = ref(0);

function openRosterExport() {
  if (!canExportRoster.value || !appliedUserQuery.value || userLoading.value || userLoadError.value || isApplicationsCategory.value) return;
  rosterExportQuery.value = { ...appliedUserQuery.value };
  rosterExportTotal.value = userTotal.value;
  rosterExportVisible.value = true;
}

async function changeProcessingCategory(category: PersonnelProcessingCategory, syncRoute = true) {
  processingCategory.value = category;
  if (syncRoute && route.query.tab !== category) {
    await router.replace({ query: { ...route.query, tab: category, requestId: undefined, assistantRequestId: undefined } });
    return;
  }
  userQuery.value.page = 1;
  if (category === 'applications' || category === 'arrivals') {
    await loadApplications();
    return;
  }
  if (category === 'draft') {
    draftDialog.value.page = 1;
    await loadDrafts();
  }
}

function canSelectEmployeeForArchive(row: ManagedUser) {
  return canSelectEmployeesForArchive.value && (userArchiveView.value ? Boolean(row.archivedAt) : canArchiveEmployee(row));
}

function canArchiveEmployee(row: ManagedUser) {
  return row.status === 'resigned' && !row.archivedAt && currentApplications(row).length === 0;
}

function archiveBlockedByApplication(row: ManagedUser) {
  return isResignedCategory.value && row.status === 'resigned' && currentApplications(row).length > 0;
}

function onEmployeeSelectionChange(rows: ManagedUser[]) {
  selectedUsers.value = rows;
}

async function archiveSelectedEmployees() {
  if (!selectedUsers.value.length) return;
  const names = selectedUsers.value.map((item) => item.name).join('、');
  try {
    await ElMessageBox.confirm(
      `确认归档 ${selectedUsers.value.length} 名已离职员工（${names}）？档案和历史业务记录会保留，可在“已归档”中查看。`,
      '归档离职员工',
      { confirmButtonText: '确认归档', cancelButtonText: '取消', type: 'warning' },
    );
    const result = await employeeArchivesApi.archiveEmployees(selectedUsers.value.map((item) => item.id));
    showArchiveResult(result, '归档');
    selectedUsers.value = [];
    await loadUsers();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') throw error;
  }
}

function archiveEmployee(row: ManagedUser) {
  selectedUsers.value = [row];
  void archiveSelectedEmployees();
}

function onDeptSelect(deptId: string) {
  selectedDeptId.value = deptId;
  orgMemberPage.value = 1;
  loadOrgMembers();
}

function onUserQueryChange() {
  userQuery.value.page = 1;
  if (isApplicationsCategory.value) loadApplications();
  else loadUsers();
}

function resetUserFilters() {
  userQuery.value = {
    page: 1,
    pageSize: userQuery.value.pageSize,
    keyword: '',
    deptId: undefined,
    sysRole: undefined,
  };
  if (isApplicationsCategory.value) loadApplications();
  else loadUsers();
}

function getFinalApproverRule(dept: Department | null): string {
  if (!dept) return '';
  if (!dept.effectiveApproverId) {
    return '没有可自动匹配的业务上级，请手动设置';
  }

  if (dept.effectiveApproverSource === 'manual_override') {
    return '已手动设置；HR 只负责校准';
  }

  if (dept.effectiveApproverSource === 'leader_manager') {
    return '自动取部门负责人的绩效直属上级；HR 只负责校准';
  }

  if (dept.effectiveApproverSource === 'parent_leader') {
    return '自动取上一级部门负责人；HR 只负责校准';
  }

  if (dept.effectiveApproverSource === 'ancestor_chain') {
    return `自动取${dept.effectiveApproverDeptName || '上级部门'}负责人；HR 只负责校准`;
  }

  return '由业务负责人审批；HR 只负责校准';
}

function getDeptIssueBadges(dept: Department | null): DeptIssueBadge[] {
  if (!dept) return [];

  const badges: DeptIssueBadge[] = [];
  const directMemberCount = dept.directMemberCount ?? 0;

  if (directMemberCount > 0 && !dept.effectiveApproverId) {
    badges.push({ label: '缺分管领导', level: 'danger' });
  }
  if (!dept.leaderId) {
    badges.push({ label: '缺负责人', level: 'warning' });
  }
  if ((dept.memberCount ?? 0) === 0 && !dept.children?.length) {
    badges.push({ label: '空部门', level: 'info' });
  }
  return badges;
}

function getTreeDeptBadge(dept: Department): DeptIssueBadge | null {
  const [badge] = getDeptIssueBadges(dept);
  return badge ?? null;
}

function filterIssueItems(items: IssueItem[]): IssueItem[] {
  if (issueLevelFilter.value === 'all') return items;
  return items.filter((item) => item.level === issueLevelFilter.value);
}

async function jumpToIssue(item: IssueItem) {
  if (item.targetView === 'org' && item.deptId) {
    activeView.value = 'org';
    selectedDeptId.value = item.deptId;
    orgMemberPage.value = 1;
    await loadOrgMembers();
    const dept = flattenedDepartments.value.find((row) => row.id === item.deptId) ?? null;
    if (dept && item.action === 'open-leader' && canEditOrganization.value) {
      openLeaderDialog(dept);
    }
    if (dept && item.action === 'open-approver' && canEditOrganization.value) {
      openApproverDialog(dept);
    }
    return;
  }

  activeView.value = 'users';
  employeeCategory.value = 'all';
  userQuery.value.page = 1;
  userQuery.value.keyword = item.keyword ?? '';
  await loadUsers();
}

function refreshCurrentView() {
  if (isApplicationsCategory.value) {
    void loadApplications();
    return;
  }
  if (activeView.value === 'org') {
    Promise.all([loadDepartments(), loadUnassignedMemberTotal()]).then(() => loadOrgMembers());
    return;
  }
  if (activeView.value === 'users') {
    loadUsers();
    return;
  }
  if (isDraftCategory.value) loadDrafts();
  else if (isApplicationsCategory.value) loadApplications();
  else if (isReviewsCategory.value) reviewWorkspaceKey.value += 1;
}

const employeeArchiveDrawer = ref({
  visible: false,
  loading: false,
  data: null as EmployeeArchive | null,
});
const archiveCurrentEmployment = computed(() => (
  employeeArchiveDrawer.value.data?.currentEmployment
  ?? null
));
const archiveResignationDates = computed(() => {
  const archive = employeeArchiveDrawer.value.data;
  const source = archive?.latestResignationReview?.profileReviewStatus === 'approved'
    ? archive.latestResignationReview.proposedValue?.employee : archive?.currentEmployment;
  return { lastWorkingDate: typeof source?.lastWorkingDate === 'string' ? source.lastWorkingDate : null,
    leaveDate: typeof source?.leaveDate === 'string' ? source.leaveDate : null };
});
const archiveReadOnly = computed(() => Boolean(employeeArchiveDrawer.value.data?.archivedAt));
const archiveEditing = ref(false);
const archiveContractOnly = ref(false);
const archiveSection = ref('current');
const expandedContractGroups = ref<string[]>([]);
const expandedContractDetails = ref<string[]>([]);
const archiveContractOverlaps = computed(() => new Set([...overlappingContractIds(employeeArchiveDrawer.value.data?.employeeContracts ?? [])].filter(id => !archiveExemptedContractIds.value.includes(id))));
const contractGroups = computed(() => {
  const contracts = (employeeArchiveDrawer.value.data?.employeeContracts ?? [])
    .map(contract => ({ ...contract, dateStatus: employeeContractStatus(contract) }));
  const groups = groupEmployeeContracts(contracts);
  return [
    { name: '期限内合同', contracts: groups.withinTerm, collapsed: false },
    { name: '待生效合同', contracts: groups.upcoming, collapsed: false },
    { name: '待核实合同', contracts: groups.needsReview, collapsed: false },
    { name: '已到期合同', contracts: groups.history, collapsed: true },
    { name: '历史保留记录', contracts: groups.retained, collapsed: true },
  ].filter((group) => group.contracts.length);
});
const employmentGroups = computed(() => {
  const groups = new Map<string, { id: string; label: string; records: EmployeeArchive['employmentHistory'] }>();
  for (const record of employeeArchiveDrawer.value.data?.employmentHistory ?? []) {
    const key = record.employeeNo || record.employeeNumberAssignmentId || record.id;
    if (!groups.has(key)) groups.set(key, { id: key, label: record.employeeNo ? `工号 ${record.employeeNo}` : `历史任职 · ${formatDate(record.entryDate || record.effectiveFrom)}（经历关联待确认）`, records: [] });
    groups.get(key)!.records.push(record);
  }
  return [...groups.values()];
});
const archiveEditSaving = ref(false);
const activeArchiveDraft = ref<EmployeeDataReview | null>(null);
const archiveEditorRef = ref<InstanceType<typeof EmployeeArchiveInlineEditor> | null>(null);
const archiveDraftSaving = ref(false);
const archiveSaveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle');
const archiveSaveBlocked = ref(false);
const archiveEntryLoading = ref(false);
const archivePendingRequest = ref<EmployeeDataReview | null>(null);
const archiveIssueContext = ref<EmployeeArchiveIssue | null>(null);
const archiveCurrentIssues = ref<EmployeeArchiveIssue[]>([]);
const archiveExemptedContractIds = ref<string[]>([]);
const archiveIssueRefresh = ref(0);
function archiveIssuesLoaded(value: { employeeId?: string; items: EmployeeArchiveIssue[]; exemptions: EmployeeArchiveIssueExemption[] }) {
  if (value.employeeId !== employeeArchiveDrawer.value.data?.id) return;
  archiveCurrentIssues.value = value.items.filter(i => i.origin === 'current');
  archiveExemptedContractIds.value = value.exemptions.filter(i => i.issueId === 'current:contract-overlap').flatMap(i => i.contractIds ?? []);
  if (archiveIssueContext.value?.origin === 'current') archiveIssueContext.value = archiveCurrentIssues.value.find(i => i.id === archiveIssueContext.value?.id) ?? null;
}
const archiveHint = (field: string) => archiveMaintenanceHint(archiveCurrentIssues.value, field);
const archiveNotice = ref('');
const archiveSubmitError = ref('');
const archiveLoadError = ref('');
type ArchiveTarget = Pick<ManagedUser, 'id'> & Partial<ManagedUser>;
const archiveRequestedPerson = ref<ArchiveTarget | null>(null);
const archiveQueue = ref<ManagedUser[]>([]);
let archiveLoadGeneration = 0;
const nextArchivePerson = computed(() => {
  const index = archiveQueue.value.findIndex(person => person.id === employeeArchiveDrawer.value.data?.id);
  return index >= 0 ? archiveQueue.value[index + 1] : undefined;
});

function archiveDisplayValue(value: unknown, emptyText = '未填写') {
  return value === null || value === undefined || value === '' ? emptyText : String(value);
}

function unfinishedArchiveChange(archive: EmployeeArchive) {
  return archive.changeHistory?.find(request => request.sourceType === 'manual_archive_change'
    && !request.archivedAt && ['draft', 'submitted'].includes(request.recordStatus ?? '')
    && (request.recordStatus === 'draft' || [request.profileReviewStatus, request.performanceReviewStatus]
      .some(status => ['pending', 'applying', 'rejected'].includes(status)))) ?? null;
}

async function startArchiveEdit(reload = false) {
  const current = employeeArchiveDrawer.value.data;
  if (!current || !(archiveContractOnly.value ? canManageContracts.value : canEditArchive.value) || archiveReadOnly.value || archiveEntryLoading.value || archiveEditSaving.value
    || (archiveEditing.value && !reload)) return;
  const generation = ++archiveLoadGeneration;
  archiveEntryLoading.value = true;
  archiveSubmitError.value = '';
  try {
    // Detail may have been open while another HR saved or submitted the original record.
    const archive = await employeeArchivesApi.getArchive(current.id);
    if (generation !== archiveLoadGeneration || !employeeArchiveDrawer.value.visible) return;
    const request = unfinishedArchiveChange(archive);
    archiveEditing.value = false;
    await nextTick();
    if (generation !== archiveLoadGeneration || !employeeArchiveDrawer.value.visible) return;
    employeeArchiveDrawer.value.data = archive;
    activeArchiveDraft.value = null;
    archivePendingRequest.value = null;
    archiveSaveBlocked.value = false;
    archiveSaveState.value = 'idle';
    if (archive.archivedAt) return;
    if (request && request.recordStatus !== 'draft' && !request.canResume) {
      archivePendingRequest.value = request;
      return;
    }
    activeArchiveDraft.value = request;
    archiveEditing.value = true;
  } catch {
    if (generation === archiveLoadGeneration) {
      if (archiveEditing.value) archiveEditorRef.value?.showReloadError();
      else archiveSubmitError.value = '暂时无法加载最新档案，请重试。';
    }
  } finally {
    if (generation === archiveLoadGeneration) archiveEntryLoading.value = false;
  }
}

async function reloadArchiveEdit() {
  if (archiveEntryLoading.value || archiveDraftSaving.value || archiveEditSaving.value) return;
  if (archiveEditorRef.value?.isDirty()) {
    try {
      await ElMessageBox.confirm('重新加载会替换本次未保存的输入。需要保留的内容，请先复制。', '加载最新记录', {
        confirmButtonText: '放弃修改并加载', cancelButtonText: '保留当前输入', type: 'warning',
      });
    } catch { return; }
  }
  await startArchiveEdit(true);
  if (archiveContractOnly.value && archiveEditing.value) {
    await nextTick();
    await archiveEditorRef.value?.beginContractAction('edit');
  }
}

async function startContractAction(action: 'create' | 'renew' | 'transfer' | 'historical' | 'materials' | 'edit' | 'remove', contractId?: string) {
  if (!canManageContracts.value) return;
  archiveContractOnly.value = true;
  await startArchiveEdit();
  if (!archiveEditing.value) return;
  await nextTick();
  await archiveEditorRef.value?.beginContractAction(action, contractId);
}

async function openEmployeeArchive(row: ArchiveTarget, keepQueue = false) {
  if (!canViewArchive.value) return;
  const generation = ++archiveLoadGeneration;
  if (!keepQueue) {
    const rows = activeView.value === 'org' ? orgMembers.value : userList.value;
    archiveQueue.value = row.archiveIssueCount ? rows.filter(person => person.archiveIssueCount) : [...rows];
  }
  archiveIssueContext.value = null;
  archiveCurrentIssues.value = [];
  archiveExemptedContractIds.value = [];
  archiveNotice.value = '';
  archiveSubmitError.value = '';
  archiveLoadError.value = '';
  archiveRequestedPerson.value = row;
  archiveDraftSaving.value = false;
  archiveSaveState.value = 'idle';
  archiveSaveBlocked.value = false;
  archiveEntryLoading.value = false;
  archivePendingRequest.value = null;
  archiveSection.value = 'current';
  expandedContractGroups.value = [];
  expandedContractDetails.value = [];
  archiveContractOnly.value = false;
  employeeArchiveDrawer.value.visible = true;
  archiveEditing.value = false;
  activeArchiveDraft.value = null;
  employeeArchiveDrawer.value.loading = true;
  employeeArchiveDrawer.value.data = null;
  try {
    const archive = await employeeArchivesApi.getArchive(row.id);
    if (generation !== archiveLoadGeneration) return;
    employeeArchiveDrawer.value.data = archive;
    activeArchiveDraft.value = archive.changeHistory?.find(request => request.sourceType === 'manual_archive_change'
      && (request.recordStatus === 'draft' || request.canResume) && !request.archivedAt) ?? null;
  } catch (error) {
    if (generation !== archiveLoadGeneration) return;
    const status = isAxiosError(error) ? error.response?.status : undefined;
    archiveLoadError.value = status === 403 ? '没有查看该员工档案的权限，请联系管理员。'
      : status === 404 ? '员工档案不存在或已不可访问。' : '档案加载失败，请重试。';
  } finally {
    if (generation === archiveLoadGeneration) employeeArchiveDrawer.value.loading = false;
  }
}

async function maintainArchiveIssue(issue: EmployeeArchiveIssue, row?: ManagedUser, draft?: EmployeeDataReview) {
  const target = issue.maintenance;
  if (target.draft) {
    if (!canEditArchive.value) { await openApplication(target.requestId); return; }
    const request = draft?.id === target.requestId ? draft : await employeeArchivesApi.getApplication(target.requestId);
    if (await continueDraft(request)) archiveIssueContext.value = issue;
    return;
  }
  const employeeId = target.employeeId || row?.id;
  if (!employeeId) return;
    if (archiveEditing.value && employeeArchiveDrawer.value.data?.id === employeeId) {
      archiveIssueContext.value = issue;
      await archiveEditorRef.value?.focusField(issue.field);
      return;
    }
  await openEmployeeArchive(row?.id === employeeId ? row : { id: employeeId } as ManagedUser);
  if (!employeeArchiveDrawer.value.visible || employeeArchiveDrawer.value.data?.id !== employeeId) return;
  archiveIssueContext.value = issue;
  await startArchiveEdit();
}

async function submitArchiveDraft(value: {
  draftId?: string;
  expectedVersion?: number;
  baseVersion?: string;
  employee: Record<string, unknown>;
  profile: Record<string, unknown>;
  contracts: Record<string, unknown>[];
  performance: Record<string, unknown>;
}) {
  const data = employeeArchiveDrawer.value.data;
  if (!data || archiveEditSaving.value) return;
  const generation = archiveLoadGeneration;
  archiveEditSaving.value = true;
  try {
    const result = await employeeArchivesApi.submitDraft(data.id, value);
    if (generation !== archiveLoadGeneration) return;
    archiveNotice.value = archiveSubmissionMessage(result);
    ElMessage.success(archiveNotice.value);
    archiveEditing.value = false;
    activeArchiveDraft.value = null;
    archiveSubmitError.value = '';
    // 重新拉取档案详情，查看模式立即展示生效后的最新数据。
    try {
      const archive = await employeeArchivesApi.getArchive(data.id);
      if (employeeArchiveDrawer.value.visible && employeeArchiveDrawer.value.data?.id === data.id && !archiveEditing.value) {
        employeeArchiveDrawer.value.data = archive;
        activeArchiveDraft.value = archive.changeHistory?.find(request => request.sourceType === 'manual_archive_change'
          && (request.recordStatus === 'draft' || request.canResume) && !request.archivedAt) ?? null;
      }
    } catch {
      // 详情刷新失败不阻断提交结果，用户重新打开详情即可看到最新数据。
    }
    archiveIssueRefresh.value++;
    refreshCurrentView();
  } catch (error) {
    if (generation !== archiveLoadGeneration) return;
    archiveEditorRef.value?.showWriteError(error, true);
  } finally {
    if (generation === archiveLoadGeneration) archiveEditSaving.value = false;
  }
}

function archiveDraftSaved(value: EmployeeDataReview) {
  activeArchiveDraft.value = value;
}

async function prepareArchiveLeave(): Promise<boolean> {
  if (archiveEditSaving.value || archiveDraftSaving.value || archiveEntryLoading.value) return false;
  if (!archiveEditing.value || !archiveEditorRef.value?.isDirty()) return true;
  archiveEditorRef.value.pauseAutosave();
  if (await archiveEditorRef.value.saveDraft()) return true;
  try {
    await ElMessageBox.confirm('草稿暂存失败，关闭会丢失本次未保存内容。', '未保存的内容', {
      confirmButtonText: '放弃未保存内容',
      cancelButtonText: '继续编辑',
      type: 'warning',
    });
    return true;
  } catch {
    archiveEditorRef.value?.resumeAutosave();
    return false;
  }
}

async function openNextArchive() {
  const next = nextArchivePerson.value;
  if (!next || !await prepareArchiveLeave()) return;
  await openEmployeeArchive(next, true);
}

async function beforeCloseEmployeeArchive(done: () => void) {
  if (await prepareArchiveLeave()) {
    archiveEditing.value = false;
    archiveLoadGeneration++;
    done();
    if (route.query.employeeId) void router.replace({ query: { ...route.query, employeeId: undefined } });
  }
}

async function preparePersonnelLeave() {
  if (!await preparePersonSettingsLeave()) return false;
  if (applicationSaving.value) return false;
  if (performanceEditor.value && !await performanceEditor.value.prepareToLeave()) return false;
  if (employeeArchiveDrawer.value.visible && !await prepareArchiveLeave()) return false;
  if (employeeCreateDrawerVisible.value && !await employeeCreateRef.value?.prepareToLeave()) return false;
  if (employeeReentryDrawerVisible.value && !await employeeReentryRef.value?.prepareToLeave()) return false;
  if (employmentRecordDrawerVisible.value && !await employmentRecordRef.value?.prepareToLeave()) return false;
  return true;
}
onBeforeRouteLeave(preparePersonnelLeave);
onBeforeRouteUpdate(async (to, from) => {
  if (applicationSaving.value || accountSaving.value) return false;
  if (to.path !== from.path || to.query.talentId !== from.query.talentId || to.query.employeeId !== from.query.employeeId
    || (performanceEditor.value && to.query.requestId !== from.query.requestId)
    || (employmentRecordDrawerVisible.value && to.fullPath !== from.fullPath)) {
    if (!await preparePersonnelLeave()) return false;
    employeeCreateDrawerVisible.value = false;
    employeeReentryDrawerVisible.value = false;
    employmentArchiveReturn.value = null;
    pendingEmploymentOpen.value = false;
    employmentRecordDrawerVisible.value = false;
    employeeArchiveDrawer.value.visible = false;
    await nextTick();
  }
  return true;
});

function selectUnassignedPeople() {
  selectedDeptId.value = UNASSIGNED_DEPARTMENT_ID;
  orgMemberPage.value = 1;
  selectedOrgMembers.value = [];
  void loadOrgMembers();
}

function openBatchAssignment() {
  openAssignment(selectedOrgMembers.value.map(item => item.id));
}

function openAssignment(userIds: string[], targetDepartmentId = '') {
  if (!canAssignMembers.value || orgMemberLoading.value || assignmentDialog.value.visible || !userIds.length
    || userIds.some(id => !orgMembers.value.some(item => item.id === id))) return;
  assignmentMessage.value = '';
  assignmentDialog.value = { visible: true, userIds, targetDepartmentId };
}

function startPersonDrag(row: ManagedUser, event: DragEvent) {
  if (!canAssignMembers.value || orgMemberLoading.value) { event.preventDefault(); return; }
  const ids = selectedOrgMembers.value.some(item => item.id === row.id)
    ? selectedOrgMembers.value.map(item => item.id) : [row.id];
  draggedUserIds.value = ids;
  event.dataTransfer?.setData('application/x-kayford-personnel', ids.join(','));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
}

function dropPeopleOnDepartment(event: DragEvent, department: Department) {
  const ids = draggedUserIds.value;
  draggedUserIds.value = [];
  if (!ids.length || event.dataTransfer?.getData('application/x-kayford-personnel') !== ids.join(',')) return;
  openAssignment(ids, department.id);
}

async function refreshAssignment(message: string) {
  if (assignmentRefreshing.value) return;
  selectedOrgMembers.value = [];
  assignmentMessage.value = message;
  assignmentRefreshing.value = true;
  try {
    const [tree, members] = await Promise.all([loadDepartments(), loadOrgMembers()]);
    assignmentNeedsRefresh.value = !tree || !members;
  } finally {
    assignmentRefreshing.value = false;
  }
}

function assignmentSaved({ submitted }: { submitted: number }) {
  void refreshAssignment(submitted ? `已更新 ${submitted} 人的部门归属。` : '人员已在目标部门，无需重复更新。');
}

const departmentEditDrawer = ref({ visible: false, department: null as Department | null, saving: false });
const departmentCreateDrawer = ref({ visible: false, parent: null as Department | null });
const employeeCreateDrawerVisible = ref(false);
const employeeCreateDraft = ref<EmployeeDataReview | null>(null);
const employeeCreateRef = ref<InstanceType<typeof EmployeeCreateDrawer> | null>(null);
const createDraftQueue = ref<EmployeeDataReview[]>([]);
const nextCreateDraft = computed(() => {
  const index = createDraftQueue.value.findIndex(request => request.id === employeeCreateDraft.value?.id);
  return index >= 0 ? createDraftQueue.value[index + 1] : undefined;
});
const employeeReentryDrawerVisible = ref(false);
const employeeReentryRef = ref<InstanceType<typeof EmployeeReentryDrawer> | null>(null);
const employeeReentryEmployee = ref<ManagedUser | null>(null);
const reentryTalentCandidateId = ref<string>();
const reentryTalentApplicationId = ref<string>();
const employmentRecordDrawerVisible = ref(false);
const employmentRecordRef = ref<InstanceType<typeof EmploymentRecordDrawer> | null>(null);
const employmentRecordDrawerArchive = ref<EmployeeArchive | null>(null);
const employmentRecordDrawerMode = ref<'default' | 'resignation'>('default');
const employmentArchiveReturn = ref<{ employeeId: string; section: string; generation: number } | null>(null);
const pendingEmploymentOpen = ref(false);
const resignationDraft = ref<{ lastWorkingDate: string; leaveDate: string; reason: string } | null>(null);
const resignationDepartmentEmployeeId = ref<string | null>(null);
const refreshingResignationDepartment = ref(false);
const draftDialog = ref({
  loading: false,
  page: 1,
  pageSize: 20,
  items: [] as EmployeeDataReview[],
  total: 0,
});
const draftDeletingId = ref('');
const applications = ref<EmployeeDataReview[]>([]);
const applicationsLoading = ref(false);
const applicationsError = ref('');
const reviewWorkspaceKey = ref(0);
const applicationDetail = ref<EmployeeDataReview | null>(null);
const applicationDetailVisible = ref(false);
const applicationSaving = ref(false);
const lifecycleAction = ref({ visible: false, kind: 'resignation' as 'resignation' | 'reentry', userId: undefined as string | undefined, loading: false, error: '' });
const applicationOpenedFromList = ref(false);
const performanceEditor = ref<InstanceType<typeof ReturnedPerformanceEditor>>();
const performanceReread = ref(0);
const submittedPerformance = ref<string>();
const fromPersonnelWorkbench = computed(() => !!route.query.requestId
  && window.history.state?.personnelRequest === route.query.requestId
  && window.history.state?.back?.split('?')[0] === '/dashboard');

function editablePerformanceReturn(request: EmployeeDataReview) {
  return canManageLifecycle.value && request.canResume && request.intakeType === 'new_hire'
    && request.profileReviewStatus === 'approved' && request.performanceReviewStatus === 'rejected'
    && !request.archivedAt && !request.cancelledAt
    && (request.onboardingStatus === 'pending_entry' || request.onboardingStatus === 'effective');
}
const correctingPerformance = computed(() => applicationDetail.value && editablePerformanceReturn(applicationDetail.value));

function afterPerformanceSubmitted(result: EmployeeDataReview) {
  if (applicationDetail.value?.id !== result.id) return;
  submittedPerformance.value = result.id;
  applicationDetail.value = { ...applicationDetail.value, ...result, canResume: false, canCancel: false };
  void openApplication(result.id, () => applicationDetailVisible.value && applicationDetail.value?.id === result.id, false)
    .catch(() => ElMessage.warning('绩效关系已提交，详情刷新失败，请重新打开原单核对。'));
  void loadApplications();
}

async function rereadApplication() {
  const id = applicationDetail.value?.id;
  if (!id || applicationSaving.value) return;
  applicationSaving.value = true;
  try {
    await openApplication(id, () => applicationDetailVisible.value && applicationDetail.value?.id === id, false);
    performanceReread.value++;
  } catch {
    ElMessage.error('原单暂不可用，请返回列表核对记录和权限。');
  } finally { applicationSaving.value = false; }
}
let applicationLoadGeneration = 0;
let reentryOpenGeneration = 0;
watch([
  employeeCreateDrawerVisible, employeeReentryDrawerVisible, employmentRecordDrawerVisible,
  applicationDetailVisible, () => employeeArchiveDrawer.value.visible,
  () => lifecycleAction.value.visible, () => route.fullPath,
], () => { reentryOpenGeneration++; }, { flush: 'sync' });
const applicationGroups = computed(() => {
  const groups = new Map<string, { id: string; name: string; employeeNo: string | null; requests: EmployeeDataReview[] }>();
  for (const request of applications.value) {
    if (isArchiveApplications.value ? isPersonnelLifecycleRequest(request) : !isPersonnelLifecycleRequest(request)) continue;
    if (!isArchiveApplications.value && processingCategory.value === 'arrivals' && !isPendingArrival(request)) continue;
    const id = request.userId ?? request.id;
    if (!groups.has(id)) groups.set(id, { id, name: request.user?.name ?? request.employeeName, employeeNo: request.user?.employeeNo ?? request.employeeNo, requests: [] });
    groups.get(id)!.requests.push(request);
  }
  return [...groups.values()];
});
const pagedApplicationGroups = computed(() => applicationGroups.value.slice((userPage.value - 1) * userPageSize.value, userPage.value * userPageSize.value));

async function loadApplications() {
  if (!canViewPersonnelWorkflow.value) return;
  applicationsLoading.value = true;
  applicationsError.value = '';
  try {
    const items: EmployeeDataReview[] = [];
    let page = 1;
    let total = 0;
    do {
      const result = await employeeArchivesApi.listApplications({ page, pageSize: 100, keyword: userQuery.value.keyword || undefined, departmentId: userQuery.value.deptId || undefined });
      items.push(...result.items);
      total = result.total;
      page += 1;
      if (!result.items.length) break;
    } while (items.length < total);
    applications.value = items;
  } catch { applicationsError.value = '办理记录加载失败，请刷新重试。'; }
  finally { applicationsLoading.value = false; }
}

function applicationEffectiveDate(request: EmployeeDataReview) {
  const employee = request.proposedValue?.employee ?? {};
  const value = employee.effectiveDate || employee.effectiveFrom || employee.entryDate || employee.leaveDate;
  return value ? formatDate(value) : '';
}

function applicationActionLabel(request: EmployeeDataReview) {
  if (editablePerformanceReturn(request)) return '修改绩效关系';
  return canManageLifecycle.value && isPendingArrival(request) ? '确认到岗' : '查看办理详情';
}

function currentApplications(row: ManagedUser): EmployeeDataReview[] {
  return (row as ManagedUser & { currentApplications?: EmployeeDataReview[] }).currentApplications ?? [];
}

async function openApplication(requestId: string, isCurrent = () => true, syncRoute = true, loaded?: EmployeeDataReview) {
  if (syncRoute && employeeArchiveDrawer.value.visible) {
    if (!await prepareArchiveLeave()) return;
    archiveEditing.value = false;
    employeeArchiveDrawer.value.visible = false;
  }
  const generation = ++applicationLoadGeneration;
  const result = loaded ?? await employeeArchivesApi.getApplication(requestId);
  if (!isCurrent() || generation !== applicationLoadGeneration) return;
  if (result.id !== requestId) throw new Error('原单不匹配');
  if (!applicationDetailVisible.value || result.id !== applicationDetail.value?.id) submittedPerformance.value = undefined;
  applicationDetail.value = result;
  applicationDetailVisible.value = true;
  if (syncRoute && route.query.requestId !== requestId) {
    applicationOpenedFromList.value = true;
    await router.push({ path: isPersonnelLifecycleRequest(result) ? '/entry-exit' : '/users', query: {
      ...route.query, employeeId: undefined, talentId: undefined, talentApplicationId: undefined, assistantRequestId: undefined, applicationId: undefined,
      requestId, tab: isPersonnelLifecycleRequest(result) ? route.query.tab === 'arrivals' ? 'arrivals' : 'applications' : 'changes',
    } });
  }
}

async function openReviewApplication(requestId: string) {
  if (!canReviewArchive.value) return;
  await openApplication(requestId, undefined, false);
  if (!applicationDetailVisible.value || applicationDetail.value?.id !== requestId) return;
  applicationOpenedFromList.value = true;
  await router.push({ query: { ...route.query, requestId } });
}

function closeApplication() {
  if (applicationSaving.value) return;
  if (fromPersonnelWorkbench.value || applicationOpenedFromList.value) {
    router.back();
  } else if (route.query.requestId || route.query.applicationId || route.query.assistantRequestId) {
    void router.replace({ query: { ...route.query, requestId: undefined, applicationId: undefined, assistantRequestId: undefined } });
  } else {
    applicationDetailVisible.value = false;
    applicationLoadGeneration++;
  }
}

function chooseLifecycleEmployee(kind: 'resignation' | 'reentry') {
  if (!canManageLifecycle.value) return;
  lifecycleAction.value = { visible: true, kind, userId: undefined, loading: false, error: '' };
}

async function startLifecycleAction() {
  const action = lifecycleAction.value;
  if (!canManageLifecycle.value || !action.userId || action.loading) return;
  action.loading = true;
  action.error = '';
  try {
    const user = await usersApi.findOne(action.userId);
    if (action.kind === 'reentry') {
      if (user.status !== 'resigned' && !user.archivedAt) { action.error = '请选择已离职人员办理再入职。'; return; }
      openEmployeeReentry(user);
    } else {
      if (!['active', 'probation'].includes(user.status)) { action.error = '仅在职或试用期人员可办理离职。'; return; }
      const archive = await lifecycleProfile(user.id);
      openEmploymentRecord(archive, 'resignation');
    }
    action.visible = false;
  } catch { action.error = '人员资料加载失败，请核对后重试。'; }
  finally { action.loading = false; }
}

function afterArrivalConfirmed(request: EmployeeOnboardingResult) {
  if (!applicationDetail.value || applicationDetail.value.id !== request.id) return;
  applicationDetail.value = { ...applicationDetail.value, ...request, canResume: undefined, canCancel: undefined };
  void openApplication(request.id, () => applicationDetailVisible.value && applicationDetail.value?.id === request.id, false)
    .catch(() => { ElMessage.warning('办理已完成，详情刷新失败，请重新打开核对。'); });
  window.dispatchEvent(new CustomEvent('personnel-data-changed'));
}

function canEditApplication(request: EmployeeDataReview) {
  return isPersonnelLifecycleRequest(request) ? canManageLifecycle.value : canEditArchive.value;
}

async function resumeApplication(request: EmployeeDataReview) {
  if (!canEditApplication(request) || applicationSaving.value) return;
  if (editablePerformanceReturn(request) || (canReviseArrivalDate(request) && (request.profileReviewStatus === 'rejected' || isCancelledNewHireArrival(request)))) {
    await openApplication(request.id);
    return;
  }
  applicationDetailVisible.value = false;
  if (request.userId && request.intakeType === 'reentry') { await openEmployeeReentryById(request.userId); return; }
  if (request.sourceType === 'manual_employee_create' && request.profileReviewStatus === 'approved' && request.userId) {
    await openExistingEmployeeById(request.userId);
    return;
  }
  await continueDraft(request);
}

/** 办理详情是否处于待审核状态（审核人可直接在抽屉内办理）。 */
function applicationReviewPending(request: EmployeeDataReview | null): boolean {
  return Boolean(request && request.recordStatus === 'submitted' && !request.archivedAt && !request.cancelledAt
    && request.onboardingStatus !== 'cancelled' && (request.profileReviewStatus === 'pending' || request.performanceReviewStatus === 'pending'));
}

const applicationRejectReasons = new Map<string, string>();

async function reviewApplicationFromDetail(action: 'approve' | 'reject') {
  const detail = applicationDetail.value;
  if (!detail || !applicationReviewPending(detail) || applicationSaving.value) return;
  const requestVersions = { [detail.id]: detail.requestVersion };
  const draftKey = JSON.stringify(requestVersions);
  let reason = '';
  if (action === 'reject') {
    try {
      const prompt = await ElMessageBox.prompt('请填写退回原因，提交人可据此重新修改。', '退回员工变更', {
        confirmButtonText: '确认退回', cancelButtonText: '取消', inputPattern: /\S{2,}/, inputErrorMessage: '请至少填写 2 个字',
        inputValue: applicationRejectReasons.get(draftKey) ?? '',
      });
      reason = prompt.value;
      applicationRejectReasons.set(draftKey, reason);
    } catch { return; }
  }
  applicationSaving.value = true;
  try {
    const result = action === 'approve'
      ? await employeeArchivesApi.approveReviews([detail.id], ['profile', 'performance'], requestVersions)
      : await employeeArchivesApi.rejectReviews([detail.id], reason, requestVersions);
    if (result.failed.length > 0) {
      ElMessage.warning(`办理未完成：${result.failed.map(item => item.reason).join('；')}`);
      return;
    } else {
      applicationRejectReasons.delete(draftKey);
      ElMessage.success(action === 'approve'
        ? detail.requiresArrivalConfirmation && detail.onboardingStatus !== 'effective' ? '审核已通过，确认到岗后入职生效' : '审核已通过，变更进入生效处理'
        : '已退回，提交人可修改后重新提交');
    }
    await openApplication(detail.id, () => true, false);
    refreshCurrentView();
    window.dispatchEvent(new CustomEvent('personnel-data-changed'));
  } catch (error) {
    if ((error as { response?: { status?: number } })?.response?.status === 409) return;
    ElMessage.error('办理未完成，请稍后重试');
  } finally {
    applicationSaving.value = false;
  }
}

const cancellingIntakeId = ref<string | null>(null);

async function cancelApplication(request: EmployeeDataReview, selectedReason?: string) {
  if (applicationSaving.value) return;
  const onboarding = Boolean(request.intakeType && request.onboardingStatus !== 'effective');
  if (onboarding && !selectedReason) {
    cancellingIntakeId.value = request.id;
    return;
  }
  try {
    const reason = selectedReason ?? (await ElMessageBox.prompt('请填写撤回原因，已生效内容不会回退。', '撤回未生效变更', {
      confirmButtonText: '确认撤回', cancelButtonText: '返回', inputPattern: /\S{2,}/, inputErrorMessage: '请至少填写两个字',
    })).value;
    applicationSaving.value = true;
    applicationDetail.value = await employeeArchivesApi.cancelApplication(request.id, reason);
    cancellingIntakeId.value = null;
    ElMessage.success(onboarding ? '本次入职已取消' : '未生效变更已撤回');
    // The command response omits cancellation metadata needed by recovery actions.
    try {
      await openApplication(request.id, () => applicationDetailVisible.value && applicationDetail.value?.id === request.id, false);
    } catch {
      ElMessage.warning('取消已完成，详情刷新失败，请重新打开核对。');
    }
    refreshCurrentView();
  } catch (error) { if (error !== 'cancel' && error !== 'close') { /* API 提示，保持详情 */ } }
  finally { applicationSaving.value = false; }
}

function cancelApplicationLabel(request: EmployeeDataReview) {
  return request.intakeType && request.onboardingStatus !== 'effective'
    ? '取消本次入职'
    : '撤回未生效变更';
}

function showArchiveResult(result: ArchiveBatchResult, action: string) {
  const count = action === '归档' ? result.archived : result.restored;
  if (result.failed?.length) {
    ElMessage.warning(`${action}成功 ${count ?? result.succeeded?.length ?? 0} 条；${result.failed.length} 条未完成`);
    void ElMessageBox.alert(result.failed.map((item) => item.reason).join('\n'), `${action}未完成事项`, { confirmButtonText: '知道了' });
  } else ElMessage.success(`已${action} ${count ?? result.succeeded?.length ?? 0} 条`);
}

async function restoreSelection(id?: string) {
  const ids = id ? [id] : selectedUsers.value.map((item) => item.id);
  if (!ids.length) return;
  try {
    await ElMessageBox.confirm('取消归档后恢复列表展示；不会改变离职状态，也不会恢复登录。', '取消归档', { confirmButtonText: '取消归档', cancelButtonText: '返回' });
    const result = await employeeArchivesApi.restoreEmployees(ids);
    showArchiveResult(result, '取消归档');
    await loadUsers();
  } catch { /* 取消或请求失败，保留列表 */ }
}
const draftPage = computed({
  get: () => draftDialog.value.page,
  set: (value: number) => { draftDialog.value.page = value; },
});
const draftPageSize = computed({
  get: () => draftDialog.value.pageSize,
  set: (value: number) => { draftDialog.value.pageSize = value; },
});
const selectedArchiveCount = computed(() => selectedUsers.value.length);
const departmentMergeDialog = ref({ visible: false, source: null as Department | null, targetId: '', saving: false });
const departmentContextMenu = ref({ visible: false, x: 0, y: 0, department: null as Department | null });
const orgDragEnabled = ref(false);
let orgLongPressTimer: ReturnType<typeof setTimeout> | null = null;

function openEmployeeCreate() {
  if (!canManageLifecycle.value) return;
  talentPrefillGeneration++;
  talentCreatePrefill.value = null;
  archiveIssueContext.value = null;
  createDraftQueue.value = [];
  employeeCreateDraft.value = null;
  employeeCreateDrawerVisible.value = true;
}

const talentCreatePrefill = ref<{ id: string; name: string; phone: string; applicationId: string; recruitment: RecruitmentOnboardingPrefill } | null>(null);
const talentPrefillError = ref('');
let talentPrefillGeneration = 0;

async function applyTalentCreatePrefill() {
  const generation = ++talentPrefillGeneration;
  const id = route.query.talentId;
  const applicationId = route.query.talentApplicationId;
  talentPrefillError.value = '';
  if (props.mode !== 'processing' || !canManageLifecycle.value || typeof id !== 'string' || !id) return;
  try {
    const candidate = await talentPoolApi.detail(id);
    if (typeof applicationId !== 'string' || !applicationId) throw new Error('Missing recruitment application');
    const application = await talentRecruitmentApi.detail(applicationId);
    if (application.candidateId !== id || application.stage !== 'accepted') throw new Error('Application not accepted');
    const positions = await positionsApi.findAll().catch(() => []);
    if (generation !== talentPrefillGeneration || route.query.talentId !== id) return;
    if (employeeCreateDrawerVisible.value) return;
    openEmployeeCreate();
    talentCreatePrefill.value = { id: candidate.id, name: candidate.name, phone: candidate.phone, applicationId,
      recruitment: onboardingRecruitmentPrefill(application, flattenedDepartments.value, positions) };
  } catch {
    if (generation === talentPrefillGeneration) talentPrefillError.value = '无法办理入职，请在人才的应聘记录中核对已接受录用的申请，或打开原入职申请。';
  }
}

function afterEmployeeDraftSaved() {
  if (isDraftCategory.value) void loadDrafts();
}

function openNextCreateDraft() {
  if (!nextCreateDraft.value) return;
  archiveIssueContext.value = null;
  employeeCreateDraft.value = nextCreateDraft.value;
}

function openEmployeeReentry(row: ManagedUser) {
  if (!canManageLifecycle.value) return;
  reentryTalentCandidateId.value = undefined;
  reentryTalentApplicationId.value = undefined;
  employeeReentryEmployee.value = row;
  employeeReentryDrawerVisible.value = true;
}

async function openPendingOnboarding(row: ManagedUser) {
  if (row.cancelledOnboardingId) {
    await openApplication(row.cancelledOnboardingId);
    return;
  }
  let request = currentApplications(row).find((item) => item.intakeType);
  if (!request) request = await employeeArchivesApi.getCurrentReentry(row.id) ?? undefined;
  if (!request) {
    const archive = await lifecycleProfile(row.id);
    request = archive.changeHistory?.find((item) => item.intakeType && item.onboardingStatus === 'pending_entry');
  }
  if (request) await openApplication(request.id);
  else ElMessage.info('未找到待生效申请，请刷新列表后重试');
}

async function openEmployeeReentryById(userId: string, talentCandidateId?: string, talentApplicationId?: string) {
  const generation = ++reentryOpenGeneration;
  try {
    const user = await usersApi.findOne(userId);
    if (generation !== reentryOpenGeneration) return;
    openEmployeeReentry(user);
    reentryTalentCandidateId.value = talentCandidateId;
    reentryTalentApplicationId.value = talentApplicationId;
  } catch {
    if (generation === reentryOpenGeneration) ElMessage.error('暂时无法打开再入职申请，已填写内容保留在草稿中，请重试');
  }
}

async function openExistingEmployeeById(userId: string) {
  const user = await usersApi.findOne(userId);
  await openEmployeeArchive(user);
}

async function openSubmittedApplication(requestId: string) {
  try {
    await openApplication(requestId);
    applicationOpenedFromList.value = false;
  } catch {
    ElMessage.warning('申请已提交，详情暂时无法加载，请在办理中查看。');
  }
}

function afterEmployeeSubmitted(requestId: string) {
  employeeCreateDraft.value = null;
  void Promise.all([loadUsers(), loadDrafts(), loadApplications()]);
  void openSubmittedApplication(requestId);
}

function afterEmploymentSubmitted(requestId?: string) {
  employmentArchiveReturn.value = null;
  if (employmentRecordDrawerMode.value !== 'resignation') {
    employeeArchiveDrawer.value.visible = false;
    employmentRecordDrawerArchive.value = null;
    employmentRecordDrawerMode.value = 'default';
  }
  void Promise.all([loadUsers(), loadApplications()]);
  if (requestId) void openSubmittedApplication(requestId);
}

function afterReentrySubmitted(requestId?: string) {
  void Promise.all([loadUsers(), loadApplications()]);
  if (requestId) void openSubmittedApplication(requestId);
}

async function loadDrafts() {
  draftDialog.value.loading = true;
  try {
    const result = await employeeArchivesApi.listDrafts({
      page: draftDialog.value.page,
      pageSize: draftDialog.value.pageSize,
    });
    draftDialog.value.items = result.items;
    draftDialog.value.total = result.total;
  } finally {
    draftDialog.value.loading = false;
  }
}

function draftTypeLabel(draft: EmployeeDataReview) {
  return draft.sourceType === 'manual_employee_create' ? '新增员工' : '档案修改';
}

function draftObjectLabel(draft: EmployeeDataReview) {
  return draft.employeeName || draft.proposedValue?.employee?.name || '未命名员工草稿';
}

const draftStepTitles = ['基本信息', '本次任职', '档案', '检查并提交'];
const legacyDraftStepMap = [0, 1, 1, 2, 2, 2, 3];

function draftStepIndex(draft: EmployeeDataReview) {
  const meta = draft.proposedValue?.draftMeta ?? {};
  const savedStep = Number.isInteger(meta.currentStep) ? Number(meta.currentStep) : 0;
  const mappedStep = meta.layoutVersion === 2 ? savedStep : (legacyDraftStepMap[savedStep] ?? 0);
  return Math.max(0, Math.min(mappedStep, draftStepTitles.length - 1));
}

function draftProgressLabel(draft: EmployeeDataReview) {
  if (draft.sourceType !== 'manual_employee_create') return '待继续填写';
  const step = draftStepIndex(draft);
  return `第 ${step + 1}/4 步 · ${draftStepTitles[step]}`;
}

function draftMissingLabel(draft: EmployeeDataReview) {
  if (draft.sourceType !== 'manual_employee_create') return '';
  const employee = draft.proposedValue?.employee ?? {};
  const historical = isHistoricalFirstHire(employee);
  const missing = [
    [employee.name, '姓名'],
    [employee.deptId, '部门'],
    ...(historical ? [[employee.entryDate, '入职日期'], [employee.effectiveFrom, '任职开始']] : [
      [(employee.entryDate || employee.effectiveFrom) && (!employee.entryDate || !employee.effectiveFrom
        || String(employee.entryDate).slice(0, 10) === String(employee.effectiveFrom).slice(0, 10)), '拟到岗日期'],
    ]),
    [employee.contractSubjectId || employee.companyText || employee.company, '所属公司'],
    [employee.employmentType === null ? null : true, '用工类型'],
    [employee.employeeStatus === null ? null : true, '员工状态'],
  ].filter(([value]) => !value).map(([, label]) => label);
  return missing.length ? `待补充：${missing.join('、')}` : '';
}

async function deleteDraft(draft: EmployeeDataReview) {
  if (!canEditApplication(draft)) return;
  try {
    await ElMessageBox.confirm(
      `确认删除“${draftObjectLabel(draft)}”草稿？删除后将从草稿列表移除，不影响正式员工档案。`,
      '删除草稿',
      { confirmButtonText: '确认删除', cancelButtonText: '取消', type: 'warning' },
    );
    draftDeletingId.value = draft.id;
    const result = await employeeArchivesApi.archiveDrafts([draft.id]);
    if (result.failed?.length) {
      ElMessage.warning(result.failed[0].reason || '删除失败，请刷新后重试');
      return;
    }
    if (draftDialog.value.items.length === 1 && draftDialog.value.page > 1) draftDialog.value.page -= 1;
    await loadDrafts();
    ElMessage.success('草稿已删除');
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') throw error;
  } finally {
    draftDeletingId.value = '';
  }
}

async function continueDraft(draft: EmployeeDataReview): Promise<boolean> {
  if (!canEditApplication(draft) || applicationSaving.value) return false;
  if (canReviseArrivalDate(draft) && (draft.profileReviewStatus === 'rejected' || isCancelledNewHireArrival(draft))) {
    await openApplication(draft.id);
    return true;
  }
  const generation = ++archiveLoadGeneration;
  if (draft.recordStatus === 'archived' || draft.archivedAt) {
    const result = await employeeArchivesApi.restoreDrafts([draft.id]);
    if (generation !== archiveLoadGeneration) return false;
    if (result.failed?.length) {
      ElMessage.warning(result.failed[0].reason || '草稿暂时无法继续编辑，请刷新后重试');
      await loadDrafts();
      return false;
    }
    draft.recordStatus = 'draft';
    draft.archivedAt = null;
  }
  if (draft.sourceType === 'manual_employee_create') {
    archiveIssueContext.value = null;
    createDraftQueue.value = draftDialog.value.items.filter(request => request.sourceType === 'manual_employee_create');
    employeeCreateDraft.value = draft;
    employeeCreateDrawerVisible.value = true;
    return true;
  }
  if (draft.userId && isPersonnelLifecycleRequest(draft)) {
    if (draft.intakeType === 'reentry' || draft.sourceType === 'manual_reentry') await openEmployeeReentryById(draft.userId);
    else { const archive = await lifecycleProfile(draft.userId); await openEmploymentRecord(archive, 'resignation'); }
    return true;
  }
  if (!draft.userId) {
    ElMessage.warning('该草稿没有关联员工，无法继续编辑');
    return false;
  }
  employeeArchiveDrawer.value.visible = true;
  archiveEditing.value = false;
  archiveIssueContext.value = null;
  archiveNotice.value = '';
  archiveSubmitError.value = '';
  archiveDraftSaving.value = false;
  archiveSaveState.value = 'idle';
  employeeArchiveDrawer.value.loading = true;
  employeeArchiveDrawer.value.data = null;
  try {
    const archive = await employeeArchivesApi.getArchive(draft.userId);
    if (generation !== archiveLoadGeneration) return false;
    employeeArchiveDrawer.value.data = archive;
    const latest = draft.sourceType === 'manual_archive_change' ? unfinishedArchiveChange(archive) : draft;
    archivePendingRequest.value = null;
    archiveSaveBlocked.value = false;
    archiveEntryLoading.value = false;
    if (archive.archivedAt) { activeArchiveDraft.value = null; return false; }
    if (latest && latest.recordStatus !== 'draft' && !latest.canResume) {
      activeArchiveDraft.value = null;
      archivePendingRequest.value = latest;
      return false;
    }
    activeArchiveDraft.value = latest;
    archiveEditing.value = true;
    return true;
  } catch {
    if (generation === archiveLoadGeneration) employeeArchiveDrawer.value.visible = false;
    return false;
  } finally {
    if (generation === archiveLoadGeneration) employeeArchiveDrawer.value.loading = false;
  }
}

function archiveCurrentSelection() {
  void archiveSelectedEmployees();
}

async function openEmploymentRecord(archive: EmployeeArchive, mode: 'default' | 'resignation' = 'default') {
  if (!canManageLifecycle.value) return;
  const fromArchive = employeeArchiveDrawer.value.visible;
  const generation = archiveLoadGeneration;
  if (fromArchive && !await prepareArchiveLeave()) return;
  if (generation !== archiveLoadGeneration) return;
  employmentArchiveReturn.value = fromArchive ? { employeeId: archive.id, section: archiveSection.value, generation } : null;
  resignationDraft.value = null;
  employmentRecordDrawerArchive.value = archive;
  employmentRecordDrawerMode.value = mode;
  if (fromArchive) {
    archiveEditing.value = false;
    pendingEmploymentOpen.value = true;
    employeeArchiveDrawer.value.visible = false;
  } else employmentRecordDrawerVisible.value = true;
}

async function afterEmployeeArchiveClosed() {
  if (pendingEmploymentOpen.value) {
    pendingEmploymentOpen.value = false;
    const target = employmentArchiveReturn.value;
    if (target?.generation === archiveLoadGeneration && target.employeeId === employeeArchiveDrawer.value.data?.id) {
      employmentRecordDrawerVisible.value = true;
    }
    return;
  }
  await resumeResignationAfterDepartment();
}

async function afterEmploymentClosed() {
  if (resignationDepartmentEmployeeId.value) { await openResignationDepartmentEditor(); return; }
  const target = employmentArchiveReturn.value;
  employmentArchiveReturn.value = null;
  if (target?.generation !== archiveLoadGeneration || target.employeeId !== employeeArchiveDrawer.value.data?.id
    || employmentRecordDrawerVisible.value || applicationDetailVisible.value) return;
  archiveSection.value = target.section;
  employeeArchiveDrawer.value.visible = true;
}

function completeResignationDepartment(draft: { lastWorkingDate: string; leaveDate: string; reason: string }) {
  if (!canEditArchive.value || !employmentRecordDrawerArchive.value || employmentRecordDrawerArchive.value.archivedAt) return;
  resignationDraft.value = draft;
  resignationDepartmentEmployeeId.value = employmentRecordDrawerArchive.value.id;
  employmentRecordDrawerVisible.value = false;
}

async function openResignationDepartmentEditor() {
  const employeeId = resignationDepartmentEmployeeId.value;
  if (!employeeId) return;
  const generation = archiveLoadGeneration + 1;
  await openEmployeeArchive({ id: employeeId } as ManagedUser);
  if (generation !== archiveLoadGeneration || resignationDepartmentEmployeeId.value !== employeeId) return;
  if (employeeArchiveDrawer.value.data?.id === employeeId && !archiveReadOnly.value) await startArchiveEdit();
  else if (!employeeArchiveDrawer.value.data) ElMessage.warning('档案读取未完成，已保留离职信息，请重试补充部门。');
}

async function refreshResignationDepartment() {
  const employeeId = employmentRecordDrawerArchive.value?.id;
  if (!employeeId || refreshingResignationDepartment.value) return;
  const generation = archiveLoadGeneration;
  refreshingResignationDepartment.value = true;
  try {
    const archive = await employeeArchivesApi.getArchive(employeeId);
    if (generation === archiveLoadGeneration && employmentRecordDrawerArchive.value?.id === employeeId) employmentRecordDrawerArchive.value = archive;
  } catch { ElMessage.warning('部门信息未刷新，已保留离职信息，请稍后重试。'); }
  finally { refreshingResignationDepartment.value = false; }
}

async function resumeResignationAfterDepartment() {
  const employeeId = resignationDepartmentEmployeeId.value;
  if (!employeeId) return;
  const generation = archiveLoadGeneration;
  resignationDepartmentEmployeeId.value = null;
  await refreshResignationDepartment();
  if (generation === archiveLoadGeneration && employmentRecordDrawerArchive.value?.id === employeeId
    && !employeeArchiveDrawer.value.visible && !employmentRecordDrawerVisible.value) employmentRecordDrawerVisible.value = true;
}

async function lifecycleProfile(id: string) {
  return canViewArchive.value ? employeeArchivesApi.getArchive(id) : employeeArchivesApi.getLifecycleProfile(id);
}

async function openResignation(row: ManagedUser) {
  if (!canManageLifecycle.value) return;
  const generation = ++archiveLoadGeneration;
  try {
    const archive = await lifecycleProfile(row.id);
    if (generation !== archiveLoadGeneration) return;
    openEmploymentRecord(archive, 'resignation');
  } catch {
    // 由 HTTP 拦截器展示错误
  }
}

function openDepartmentEdit(row: Department) {
  departmentContextMenu.value.visible = false;
  departmentEditDrawer.value = { visible: true, department: row, saving: false };
}

function openDepartmentCreate(parent: Department | null) {
  departmentCreateDrawer.value = { visible: true, parent };
}

function openDepartmentMerge(source: Department) {
  departmentContextMenu.value.visible = false;
  departmentMergeDialog.value = { visible: true, source, targetId: '', saving: false };
}

async function confirmDepartmentMerge() {
  const dialog = departmentMergeDialog.value;
  if (!dialog.source || !dialog.targetId) { ElMessage.warning('请选择合并后的目标部门'); return; }
  dialog.saving = true;
  try {
    const result = await departmentsApi.merge(dialog.source.id, dialog.targetId);
    ElMessage.success(result.status === 'approved' ? '部门合并已审核通过' : '部门合并已提交 HR 管理员审核');
    dialog.visible = false;
    await loadDepartments();
  } finally { dialog.saving = false; }
}

async function saveDepartment(value: UpdateDepartmentStructureBody) {
  const department = departmentEditDrawer.value.department;
  if (!department) return;
  departmentEditDrawer.value.saving = true;
  try {
    const result = await departmentsApi.updateStructure(department.id, value);
    ElMessage.success(result.status === 'approved' ? '部门变更已审核通过' : '部门变更已提交 HR 管理员审核');
    departmentEditDrawer.value.visible = false;
    await loadDepartments();
    activeView.value = 'org';
  } finally {
    departmentEditDrawer.value.saving = false;
  }
}

function onDepartmentContextMenu(rawEvent: Event, row: Department) {
  if (!canEditOrganization.value) return;
  const event = rawEvent as MouseEvent;
  event.preventDefault();
  selectedDeptId.value = row.id;
  departmentContextMenu.value = {
    visible: true,
    x: Math.min(event.clientX, window.innerWidth - 170),
    y: Math.min(event.clientY, window.innerHeight - 110),
    department: row,
  };
}

async function removeDepartment(row: Department) {
  departmentContextMenu.value.visible = false;
  const memberCount = row.directMemberCount ?? 0;
  const childCount = row.children?.length ?? 0;
  try {
    await ElMessageBox.confirm(
      memberCount || childCount
        ? `“${row.name}”仍有 ${memberCount} 名直属人员、${childCount} 个下级部门。可以提交停用，但审核通过前需先处理这些归属。`
        : `停用“${row.name}”？停用后不再用于新的人员归属，历史记录继续保留。`,
      '停用部门',
      { confirmButtonText: '提交停用审核', cancelButtonText: '取消', type: 'warning' },
    );
    const result = await departmentsApi.remove(row.id);
    ElMessage.success(result.status === 'approved' ? '部门已停用' : '停用部门申请已提交 HR 管理员审核');
    await loadDepartments();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') throw error;
  }
}

function closeDepartmentContextMenu() {
  departmentContextMenu.value.visible = false;
}

function startOrgLongPress() {
  if (!canEditOrganization.value) return;
  if (orgLongPressTimer) clearTimeout(orgLongPressTimer);
  orgLongPressTimer = setTimeout(() => { orgDragEnabled.value = true; }, 450);
}

function endOrgLongPress() {
  if (orgLongPressTimer) clearTimeout(orgLongPressTimer);
  orgLongPressTimer = null;
  setTimeout(() => { orgDragEnabled.value = false; }, 250);
}

function allowDepartmentDrop(draggingNode: any, dropNode: any, type: string) {
  if (!canEditOrganization.value) return false;
  if (draggingNode.data.company !== dropNode.data.company) return false;
  return type !== 'inner' || draggingNode.data.id !== dropNode.data.id;
}

async function onDepartmentDrop(draggingNode: any, dropNode: any, type: 'before' | 'after' | 'inner') {
  const department = draggingNode.data as Department;
  const target = dropNode.data as Department;
  const parentId = type === 'inner' ? target.id : (target.parentId ?? null);
  try {
    await ElMessageBox.confirm(
      `确认将“${department.name}”挂靠到${parentId ? `“${flattenedDepartments.value.find((item) => item.id === parentId)?.name ?? target.name}”` : '组织根节点'}？`,
      '调整组织层级',
      { confirmButtonText: '确认调整', cancelButtonText: '取消', type: 'warning' },
    );
    const result = await departmentsApi.updateStructure(department.id, { parentId });
    ElMessage.success(result.status === 'approved' ? '组织层级变更已审核通过' : '组织层级变更已提交 HR 管理员审核');
    activeView.value = 'org';
  } catch {
    // 取消时重新加载正式结构；接口错误由拦截器展示。
  } finally {
    orgDragEnabled.value = false;
    await loadDepartments();
  }
}

async function openContractMaterial(item: Attachment) {
  const blob = await uploadApi.download(item.url);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  if (item.mimeType?.startsWith('image/') || item.mimeType === 'application/pdf') {
    anchor.target = '_blank';
    anchor.rel = 'noopener';
  } else {
    anchor.download = item.name;
  }
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function openArchiveAccountSettings() {
  const archive = employeeArchiveDrawer.value.data;
  if (!archive || !canManageEmployeeAccounts.value) return;
  try {
    const person = await usersApi.findOne(archive.id);
    if (employeeArchiveDrawer.value.data?.id === archive.id) openPersonSettingsDialog(person);
  } catch { /* HTTP interceptor shows the error. */ }
}

const personSettingsDialog = ref({
  visible: false,
  userId: '',
  userName: '',
  employeeNo: '',
  accountAccessState: null as AccountAccessState | null,
  deptName: '',
  position: '',
  status: 'active' as UserStatus,
  originalDirectManagerId: undefined as string | undefined,
  directManagerId: undefined as string | undefined,
  originalSysRole: 'employee' as SysRole,
  sysRole: 'employee' as SysRole,
  originalHrCapabilities: [] as HrCapability[],
  hrCapabilities: [] as HrCapability[],
  businessIdentities: [] as BusinessIdentity[],
  canViewAll: false,
  isTopLevelLeader: false,
  selectedManager: null as ManagedUser | null,
  saving: false,
});
let managerLookupRequestId = 0;

function toggleOrgMemberSelection(item: ManagedUser, checked: boolean) {
  selectedOrgMembers.value = checked
    ? [...selectedOrgMembers.value.filter((row) => row.id !== item.id), item]
    : selectedOrgMembers.value.filter((row) => row.id !== item.id);
}

async function openPersonSettingsDialog(row: ManagedUser) {
  if (personSettingsDialog.value.visible && !await preparePersonSettingsLeave()) return;
  personSettingsError.value = '';
  accountFormDirty.value = false;
  moduleFormDirty.value = false;
  personSettingsTab.value = canManageEmployeeAccounts.value ? 'account' : isSystemAdmin.value ? 'permissions' : 'performance';
  personSettingsDialog.value = {
    visible: true,
    userId: row.id,
    userName: row.name,
    employeeNo: row.employeeNo || '未分配工号',
    accountAccessState: row.accountAccessState ?? null,
    deptName: row.deptName || '未分配部门',
    position: row.position || '未设置岗位',
    status: row.status,
    originalDirectManagerId: row.directManagerId ?? undefined,
    directManagerId: row.directManagerId ?? undefined,
    originalSysRole: normalizeSystemRole(row),
    sysRole: normalizeSystemRole(row),
    originalHrCapabilities: [...(row.hrCapabilities ?? [])],
    hrCapabilities: [...(row.hrCapabilities ?? [])],
    businessIdentities: row.businessIdentities ?? [],
    canViewAll: row.canViewAll,
    isTopLevelLeader: isTopLevelDepartmentLeader(row, flattenedDepartments.value),
    selectedManager: null,
    saving: false,
  };
}

async function loadSelectedManager(managerId: string | undefined) {
  const requestId = ++managerLookupRequestId;
  personSettingsDialog.value.selectedManager = null;
  if (!managerId || !personSettingsDialog.value.visible) return;
  try {
    const manager = await usersApi.findOne(managerId);
    if (requestId === managerLookupRequestId) {
      personSettingsDialog.value.selectedManager = manager;
    }
  } catch {
    // 由 HTTP 拦截器展示错误
  }
}

watch(
  () => [personSettingsDialog.value.visible, personSettingsDialog.value.directManagerId] as const,
  ([visible, managerId]) => {
    if (visible && !accountManagementOnly.value && auth.user?.loginMode === 'formal') void loadSelectedManager(managerId);
  },
);

const selectedManagerRelationChanged = computed(() =>
  personSettingsDialog.value.directManagerId !== personSettingsDialog.value.originalDirectManagerId,
);

const personSettingsTab = ref('account');
const personSettingsError = ref('');
const accountFormDirty = ref(false);
const moduleFormDirty = ref(false);
const moduleSaving = ref(false);
const personPermissionsDirty = computed(() => isSystemAdmin.value && personSettingsDialog.value.sysRole !== personSettingsDialog.value.originalSysRole);
const personSettingsDirtyLabels = computed(() => [
  ...(personPermissionsDirty.value ? ['系统管理员身份'] : []),
  ...(moduleFormDirty.value ? ['模块权限'] : []),
  ...(selectedManagerRelationChanged.value ? ['绩效关系'] : []),
  ...(accountFormDirty.value ? ['账号操作'] : []),
]);

async function preparePersonSettingsLeave(): Promise<boolean> {
  if (accountSaving.value || moduleSaving.value || personSettingsDialog.value.saving) return false;
  if (!personSettingsDialog.value.visible || !personSettingsDirtyLabels.value.length) return true;
  try {
    await ElMessageBox.confirm(`尚有未保存内容：${personSettingsDirtyLabels.value.join('、')}。离开将放弃这些修改。`, '有未保存的修改', {
      confirmButtonText: '放弃未保存修改', cancelButtonText: '继续编辑', type: 'warning',
    });
    return true;
  } catch { return false; }
}
async function closePersonSettings(done?: () => void) {
  if (!await preparePersonSettingsLeave()) return;
  personSettingsDialog.value.visible = false;
  done?.();
}
function beforePersonSettingsUnload(event: BeforeUnloadEvent) {
  if (!personSettingsDialog.value.visible || (!personSettingsDirtyLabels.value.length && !accountSaving.value && !moduleSaving.value && !personSettingsDialog.value.saving)) return;
  event.preventDefault(); event.returnValue = '';
}
onMounted(() => window.addEventListener('beforeunload', beforePersonSettingsUnload));
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforePersonSettingsUnload));

async function confirmPersonSettings() {
  if (auth.user?.loginMode !== 'formal' || !isSystemAdmin.value || personSettingsDialog.value.saving || accountSaving.value || moduleSaving.value) return;
  if (!personSettingsDialog.value.userId || !personPermissionsDirty.value) return;
  personSettingsDialog.value.saving = true;
  personSettingsError.value = '';
  try {
    await usersApi.updateSettings(personSettingsDialog.value.userId, { sysRole: personSettingsDialog.value.sysRole });
    personSettingsDialog.value.originalSysRole = personSettingsDialog.value.sysRole;
    ElMessage.success('系统管理员身份已保存');
    await Promise.allSettled([loadUsers(), loadOrgMembers()]);
  } catch {
    personSettingsError.value = '系统管理员身份未保存，请核对错误提示后重试。本次输入已保留。';
  } finally { personSettingsDialog.value.saving = false; }
}
async function savePersonPerformance() {
  if (auth.user?.loginMode !== 'formal' || accountManagementOnly.value || personSettingsDialog.value.saving || accountSaving.value) return;
  if (!personSettingsDialog.value.userId || !selectedManagerRelationChanged.value) return;
  if (!personSettingsDialog.value.directManagerId && !personSettingsDialog.value.isTopLevelLeader) {
    personSettingsError.value = '请选择绩效直属上级'; return;
  }
  personSettingsDialog.value.saving = true;
  personSettingsError.value = '';
  try {
    await employeeArchivesApi.proposePerformanceManager(personSettingsDialog.value.userId, personSettingsDialog.value.directManagerId ?? null);
    personSettingsDialog.value.originalDirectManagerId = personSettingsDialog.value.directManagerId;
    ElMessage.success('绩效关系已保存');
    await Promise.allSettled([loadUsers(), loadOrgMembers()]);
  } catch {
    personSettingsError.value = '绩效关系未保存，请核对错误提示后重试。本次输入已保留。';
  } finally { personSettingsDialog.value.saving = false; }
}

const leaderDialog = ref({
  visible: false,
  deptId: '',
  deptName: '',
  leaderId: undefined as string | undefined,
  originalLeaderId: undefined as string | undefined,
});

function openLeaderDialog(row: Department) {
  leaderDialog.value = {
    visible: true,
    deptId: row.id,
    deptName: row.name,
    leaderId: row.leaderId ?? undefined,
    originalLeaderId: row.leaderId ?? undefined,
  };
}

async function confirmLeader() {
  if (!leaderDialog.value.deptId) return;
  if ((leaderDialog.value.leaderId ?? null) === (leaderDialog.value.originalLeaderId ?? null)) {
    ElMessage.info('未检测到变更，无需提交审核');
    return;
  }
  try {
    await departmentsApi.updateLeader(leaderDialog.value.deptId, {
      leaderId: leaderDialog.value.leaderId ?? null,
    });
    ElMessage.success('部门负责人已更新');
    leaderDialog.value.visible = false;
    await Promise.all([loadDepartments(), loadOrgMembers()]);
  } catch {
    // 由 HTTP 拦截器展示错误
  }
}

const approverDialog = ref({
  visible: false,
  deptId: '',
  deptName: '',
  approverId: undefined as string | undefined,
  originalApproverId: undefined as string | undefined,
});

function openApproverDialog(row: Department) {
  approverDialog.value = {
    visible: true,
    deptId: row.id,
    deptName: row.name,
    approverId: row.approverId ?? undefined,
    originalApproverId: row.approverId ?? undefined,
  };
}

async function confirmApprover() {
  if (!approverDialog.value.deptId) return;
  if ((approverDialog.value.approverId ?? null) === (approverDialog.value.originalApproverId ?? null)) {
    ElMessage.info('未检测到变更，无需提交审核');
    return;
  }
  try {
    await departmentsApi.updateApprover(approverDialog.value.deptId, {
      approverId: approverDialog.value.approverId ?? null,
    });
    ElMessage.success('分管领导已更新');
    approverDialog.value.visible = false;
    await loadDepartments();
  } catch {
    // 由 HTTP 拦截器展示错误
  }
}

watch(() => [route.query.requestId || route.query.applicationId || route.query.assistantRequestId, canViewArchive.value || (props.mode === 'processing' && canManageLifecycle.value), route.query.category] as const, ([id, allowed, category], _previous, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  if (!allowed || !id || (route.query.tab === 'reviews' && ['department', 'position'].includes(String(category)))) {
    applicationLoadGeneration++;
    applicationDetailVisible.value = false;
    applicationOpenedFromList.value = false;
    return;
  }
  if (applicationDetail.value?.id !== id) applicationDetailVisible.value = false;
  if (typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    void openApplication(id, () => current, false).then(() => {
      if (!current || !applicationDetail.value || props.mode !== 'processing' || route.query.tab === 'reviews' || isPersonnelLifecycleRequest(applicationDetail.value)) return;
      void router.replace({ path: '/users', query: { ...route.query, tab: 'changes', requestId: id } });
    }).catch(() => {
      if (current) ElMessage.error('档案记录暂无法读取，请核对权限后重试。');
    });
}, { immediate: true });

watch(() => [route.query.employeeId, props.mode, canViewArchive.value] as const, ([id, mode, allowed], previous) => {
  if (mode !== 'users' || !id || !allowed) {
    if (previous?.[0]) {
      archiveLoadGeneration++;
      employeeArchiveDrawer.value.visible = false;
      employeeArchiveDrawer.value.data = null;
    }
    return;
  }
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    archiveLoadGeneration++;
    employeeArchiveDrawer.value.data = null;
    employeeArchiveDrawer.value.loading = false;
    employeeArchiveDrawer.value.visible = true;
    archiveRequestedPerson.value = null;
    archiveLoadError.value = '员工档案链接无效，请重新打开关联档案。';
    return;
  }
  void openEmployeeArchive({ id });
}, { immediate: true });

watch(() => [route.query.talentId, route.query.talentApplicationId, props.mode, canManageLifecycle.value], () => { void applyTalentCreatePrefill(); }, { immediate: true });

watch(() => [route.query.tab, props.mode], () => {
  if (props.mode === 'processing') {
    const tab = visibleProcessingCategoryOptions.value.find(item => item.value === route.query.tab)?.value
      ?? visibleProcessingCategoryOptions.value[0]?.value ?? 'applications';
    void changeProcessingCategory(tab, false);
  } else if (isArchiveApplications.value) void loadApplications();
});

watch(() => props.mode, async (mode) => {
  activeView.value = mode;
  if (mode === 'org') {
    await Promise.all([loadDepartments(), loadUnassignedMemberTotal()]);
    await loadOrgMembers();
    return;
  }
  if (mode === 'users') {
    employeeCategory.value = 'active';
    await loadUsers();
    return;
  }
  if (mode === 'processing') {
    processingCategory.value = visibleProcessingCategoryOptions.value.find(item => item.value === route.query.tab)?.value
      ?? visibleProcessingCategoryOptions.value[0]?.value ?? 'applications';
    await changeProcessingCategory(processingCategory.value, false);
  }
});

function refreshAfterPersonnelReview() {
  if (accountManagementOnly.value) { void loadUsers(); return; }
  void Promise.all([loadDepartments(), loadUsers(), loadApplications(), loadOrgMembers(), loadUnassignedMemberTotal()]);
}

onMounted(async () => {
  document.addEventListener('click', closeDepartmentContextMenu);
  window.addEventListener('personnel-data-changed', refreshAfterPersonnelReview);
  if (accountManagementOnly.value) { await loadUsers(); return; }
  const initialLoads: Promise<unknown>[] = activeView.value === 'users' ? [loadUsers()] : [];
  initialLoads.push(loadDepartments(), loadUnassignedMemberTotal());
  if (activeView.value === 'processing') {
    processingCategory.value = visibleProcessingCategoryOptions.value.find(item => item.value === route.query.tab)?.value
      ?? visibleProcessingCategoryOptions.value[0]?.value ?? 'applications';
    initialLoads.push(changeProcessingCategory(processingCategory.value, false));
  }
  if (isArchiveApplications.value) initialLoads.push(loadApplications());
  await Promise.all(initialLoads);
  if (activeView.value === 'org') await loadOrgMembers();
});

onBeforeUnmount(() => {
  reentryOpenGeneration++;
  talentPrefillGeneration++;
  applicationLoadGeneration++;
  userLoadGeneration++;
  archiveLoadGeneration++;
  document.removeEventListener('click', closeDepartmentContextMenu);
  window.removeEventListener('personnel-data-changed', refreshAfterPersonnelReview);
});
</script>

<template>
  <BusinessListPage :variant="activeView === 'org' ? 'split-master' : activeView === 'processing' ? 'workflow' : 'record'" :loading="deptLoading || userLoading" class="user-manage-view">
    <template #workspace>
    <ChartCard>
      <template #extra>
          <div class="page-title__actions">
            <template v-if="activeView === 'org'">
              <el-button v-if="canEditOrganization" type="primary" @click="openDepartmentCreate(selectedOrgIsUnassigned ? null : selectedDept)">新增部门</el-button>
            </template>
            <template v-else-if="activeView === 'users'">
              <el-button v-if="canViewArchive && !isArchiveApplications" @click="router.replace({ query: { tab: 'changes' } })">档案变更待办</el-button>
              <el-button
                v-if="canEditArchive && isResignedCategory"
                :disabled="selectedArchiveCount === 0"
                @click="archiveCurrentSelection"
              >归档</el-button>
              <el-button v-if="canEditArchive && userArchiveView" :disabled="selectedArchiveCount === 0" @click="restoreSelection()">取消归档</el-button>
            </template>
            <template v-else-if="canManageLifecycle">
              <el-button type="primary" @click="openEmployeeCreate">办理入职</el-button>
              <el-button @click="chooseLifecycleEmployee('resignation')">办理离职</el-button>
            </template>
            <el-button v-if="activeView !== 'processing' && (canReviewArchive || canReviewDepartmentChanges)" @click="router.push({ path: '/entry-exit', query: { tab: 'reviews', category: activeView === 'org' || !canReviewArchive ? 'department' : 'employee' } })">待我审核</el-button>
            <el-button :icon="Search" @click="refreshCurrentView">刷新</el-button>
            <el-button v-if="activeView === 'users' && canManageEmployeeAccounts" @click="accountSourcesVisible = true">测试来源</el-button>
          </div>
      </template>

      <section v-if="activeView === 'org'" class="org-layout">
        <aside class="org-tree-panel">
          <div class="panel-head">
            <strong>部门架构</strong>
            <span>{{ flattenedDepartments.length }} 个部门</span>
          </div>
          <el-tree
            v-loading="deptLoading"
            :data="departments"
            node-key="id"
            :props="{ label: 'name', children: 'children' }"
            default-expand-all
            highlight-current
            :current-node-key="selectedDeptId"
            :draggable="orgDragEnabled"
            :allow-drop="allowDepartmentDrop"
            @node-click="(data: Department) => onDeptSelect(data.id)"
            @node-contextmenu="onDepartmentContextMenu"
            @node-drop="onDepartmentDrop"
            @node-drag-end="endOrgLongPress"
          >
            <template #default="{ data }">
              <div
                class="dept-node"
                @pointerdown="startOrgLongPress"
                @pointerup="endOrgLongPress"
                @dragover.stop.prevent
                @drop.stop.prevent="dropPeopleOnDepartment($event, data as Department)"
              >
                <div class="dept-node__content">
                  <span class="dept-node__name">{{ data.name }}</span>
                  <div v-if="getTreeDeptBadge(data)" class="dept-node__badges">
                    <span :class="['dept-node__badge', `is-${getTreeDeptBadge(data)?.level}`]">
                      {{ getTreeDeptBadge(data)?.label }}
                    </span>
                  </div>
                </div>
                <div class="dept-node__meta">
                  <em>{{ data.memberCount ?? 0 }}</em>
                  <span v-if="getDeptIssueBadges(data).length" class="dept-node__issue-count">
                    {{ getDeptIssueBadges(data).length }}
                  </span>
                </div>
              </div>
            </template>
          </el-tree>
          <button
            v-if="unassignedMemberTotal > 0 || selectedOrgIsUnassigned"
            type="button"
            :class="['unassigned-node', { active: selectedOrgIsUnassigned }]"
            @click="selectUnassignedPeople"
          >
            <span>未分配人员</span>
            <small>{{ unassignedMemberTotal }} 人</small>
          </button>
        </aside>

        <main class="org-detail" v-if="selectedDept">
          <div class="dept-summary">
            <div>
              <span class="eyebrow">当前部门</span>
              <h3>{{ selectedDept.name }}</h3>
              <div v-if="!selectedOrgIsUnassigned && selectedDeptIssueBadges.length" class="dept-summary__chips">
                <span
                  v-for="badge in selectedDeptIssueBadges"
                  :key="badge.label"
                  :class="['dept-summary__chip', `is-${badge.level}`]"
                >
                  {{ badge.label }}
                </span>
              </div>
            </div>
            <div class="dept-summary__side">
              <span class="dept-path">{{ selectedDept.fullPath || '未维护完整路径' }}</span>
              <div v-if="canEditOrganization && !selectedOrgIsUnassigned" class="dept-summary__actions">
                <el-button v-if="canEditOrganization" type="primary" size="small" @click="openDepartmentEdit(selectedDept)">编辑</el-button>
                <el-button v-if="canEditOrganization" plain type="danger" size="small" @click="removeDepartment(selectedDept)">停用</el-button>
              </div>
            </div>
          </div>

          <div v-if="!selectedOrgIsUnassigned" class="relation-grid">
            <div class="relation-card">
              <span class="relation-card__label">部门人数</span>
              <strong>{{ orgMemberTotal }} 人</strong>
            </div>
            <div class="relation-card">
              <span class="relation-card__label">下级部门</span>
              <strong>{{ childDeptCount }} 个</strong>
            </div>
            <div class="relation-card">
              <span class="relation-card__label">部门负责人</span>
              <strong>{{ selectedDept.leaderName || '未设置' }}</strong>
              <small>{{ selectedDept.leaderName ? '负责本部门管理和绩效复核' : '未设置将影响部门复核' }}</small>
            </div>
            <div class="relation-card">
              <span class="relation-card__label">分管领导</span>
              <strong>{{ selectedDept.effectiveApproverName || '未设置' }}</strong>
              <small>{{ getFinalApproverRule(selectedDept) }}</small>
            </div>
          </div>

          <div class="section-head">
            <div><h3>{{ selectedOrgIsUnassigned ? '未分配人员' : '部门人员' }}</h3><span>{{ selectedOrgIsUnassigned ? '尚未归属有效部门的人员' : '含当前部门及下级部门' }}</span></div>
            <el-button v-if="canAssignMembers && selectedOrgMembers.length" type="primary" @click="openBatchAssignment">批量归属部门（{{ selectedOrgMembers.length }}）</el-button>
          </div>
          <el-alert v-if="assignmentMessage && (selectedOrgIsUnassigned || assignmentNeedsRefresh)"
            :type="assignmentNeedsRefresh ? 'warning' : 'info'" :closable="false">
            {{ assignmentMessage }}
            <template v-if="assignmentNeedsRefresh">列表刷新失败，请勿重复更新。
              <el-button link type="primary" :loading="assignmentRefreshing" @click="refreshAssignment(assignmentMessage)">重新读取列表</el-button>
            </template>
          </el-alert>
          <div class="desktop-result-table">
          <el-table v-loading="orgMemberLoading" :data="orgMembers" row-key="id" class="app-table compact-table" @selection-change="selectedOrgMembers = $event">
            <el-table-column v-if="canAssignMembers" type="selection" width="48" />
            <el-table-column label="人员" min-width="180">
              <template #default="{ row }">
                <div class="person-cell" :draggable="canAssignMembers" @dragstart="startPersonDrag(row as ManagedUser, $event)" @dragend="draggedUserIds = []">
                  <span class="avatar">{{ (row as ManagedUser).name.slice(0, 1) }}</span>
                  <div>
                    <strong>{{ (row as ManagedUser).name }}</strong>
                    <small>{{ directoryEmployeeNo(row as ManagedUser) }}</small>
                  </div>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="岗位" min-width="140" show-overflow-tooltip>
              <template #default="{ row }">{{ (row as ManagedUser).position || '未设置' }}</template>
            </el-table-column>
            <el-table-column label="系统权限" width="150">
              <template #default="{ row }">
                <div>{{ systemPermissionLabel(row as ManagedUser) }}</div>
                <el-tag v-if="(row as ManagedUser).canViewAll" size="small" type="info" effect="plain">全量只读</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="直属下属" width="110">
              <template #default="{ row }">
                <DirectReportsPopover :user-id="row.id" :user-name="row.name" :count="row.directReportCount" />
              </template>
            </el-table-column>
            <el-table-column label="绩效直属上级" min-width="140">
              <template #default="{ row }">{{ (row as ManagedUser).directManagerName || '未设置' }}</template>
            </el-table-column>
            <el-table-column label="状态" width="110">
              <template #default="{ row }">
                <el-tag :type="(row as ManagedUser).cancelledOnboardingId ? 'info' : statusTagType[(row as ManagedUser).status]" size="small">
                  {{ directoryStatus(row as ManagedUser) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="220" fixed="right">
              <template #default="{ row }">
                <el-button v-if="canViewArchive" link type="primary" size="small" @click="openEmployeeArchive(row as ManagedUser)">查看档案</el-button>
                <PersonnelMoreActions :user="row as ManagedUser" :permission-label="systemPermissionLabel(row as ManagedUser)" :dingtalk-label="dingtalkStateLabels[(row as ManagedUser).dingtalkBindingState ?? 'unbound']" :can-edit="canEditArchive" @settings="openPersonSettingsDialog(row as ManagedUser)" />
              </template>
            </el-table-column>
          </el-table>
          </div>
          <div v-loading="orgMemberLoading" class="mobile-result-list org-member-mobile-list">
            <MobileResultCard v-for="item in orgMembers" :key="item.id">
              <template #title>
                <el-checkbox v-if="canAssignMembers" :model-value="selectedOrgMembers.some((row) => row.id === item.id)" @change="toggleOrgMemberSelection(item, Boolean($event))">{{ item.name }} · {{ directoryEmployeeNo(item) }}</el-checkbox>
                <span v-else>{{ item.name }} · {{ directoryEmployeeNo(item) }}</span>
              </template>
              <template #status><el-tag :type="item.cancelledOnboardingId ? 'info' : statusTagType[item.status]" size="small">{{ directoryStatus(item) }}</el-tag></template>
              <div class="mobile-result-field"><span class="mobile-result-field__label">岗位</span><span class="mobile-result-field__value">{{ item.position || '未设置' }}</span></div>
              <div class="mobile-result-field"><span class="mobile-result-field__label">绩效上级</span><span class="mobile-result-field__value">{{ item.directManagerName || '未设置' }}</span></div>
              <div class="mobile-result-field"><span class="mobile-result-field__label">系统权限</span><span class="mobile-result-field__value">{{ systemPermissionLabel(item) }}</span></div>
              <div class="mobile-result-field"><span class="mobile-result-field__label">直属下属</span><span class="mobile-result-field__value"><DirectReportsPopover :user-id="item.id" :user-name="item.name" :count="item.directReportCount" /></span></div>
              <template #actions><el-button v-if="canViewArchive" link type="primary" @click="openEmployeeArchive(item)">查看档案</el-button><PersonnelMoreActions :user="item" :permission-label="systemPermissionLabel(item)" :dingtalk-label="dingtalkStateLabels[item.dingtalkBindingState ?? 'unbound']" :can-edit="canEditArchive" @settings="openPersonSettingsDialog(item)" /></template>
            </MobileResultCard>
          </div>
          <ListPagination
            :current-page="orgMemberPage"
            :page-size="8"
            :total="orgMemberTotal"
            :show-page-size="false"
            @update:current-page="orgMemberPage = $event; loadOrgMembers()"
          />
        </main>
      </section>

      <section v-else class="directory-view">
        <el-alert v-if="talentPrefillError" :title="talentPrefillError" type="error" :closable="false"><el-button link @click="applyTalentCreatePrefill">重试读取</el-button></el-alert>
        <section v-if="isArchiveApplications" class="archive-tasks-context" aria-label="档案变更待办说明">
          <div><h2>档案变更待办</h2><p>查看待审核、待生效或退回待补充的档案与任职变更；入离职事项仍在入离职页面办理。</p></div>
          <el-button @click="changeEmployeeCategory('active')">返回员工列表</el-button>
        </section>
        <QueryFilterPanel v-if="activeView === 'users' || isApplicationsCategory" class="roster-filter-panel">
          <div class="light-filter" :class="{ 'light-filter--with-accounts': activeView === 'users' && canManageEmployeeAccounts, 'light-filter--accounts-only': accountManagementOnly }">
            <el-input
              v-model="userQuery.keyword"
              :prefix-icon="Search"
              placeholder="搜索姓名、当前工号或历史工号"
              clearable
              class="filter-keyword"
              @keyup.enter="onUserQueryChange"
            />
            <el-select v-if="!accountManagementOnly" v-model="userQuery.deptId" aria-label="部门" placeholder="全部部门" clearable filterable>
              <el-option
                v-for="dept in flattenedDepartments"
                :key="dept.id"
                :label="dept.fullPath || dept.name"
                :value="dept.id"
              />
            </el-select>
            <el-select v-if="activeView === 'users' && !accountManagementOnly" v-model="userQuery.sysRole" placeholder="全部系统权限" clearable>
              <el-option v-for="opt in sysRoleOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
            </el-select>
            <el-select v-if="activeView === 'users' && canManageEmployeeAccounts" v-model="userQuery.accountAccessState" aria-label="账号状态" placeholder="全部账号状态" clearable>
              <el-option v-for="(label, value) in accountAccessLabels" :key="value" :label="label" :value="value" />
            </el-select>
            <el-button type="primary" @click="onUserQueryChange">查询</el-button>
            <el-button @click="resetUserFilters">重置</el-button>
            <el-button
              v-if="activeView === 'users' && !isApplicationsCategory && canExportRoster"
              :disabled="userLoading || !!userLoadError || !appliedUserQuery"
              @click="openRosterExport"
            >导出花名册</el-button>
          </div>
          <el-checkbox v-if="activeView === 'users' && canViewArchive && !userArchiveView" v-model="userQuery.needsMaintenance" @change="onUserQueryChange">仅看待完善</el-checkbox>
        </QueryFilterPanel>

        <nav v-if="activeView === 'users'" class="employee-category-tabs" role="tablist" aria-label="员工档案分类">
          <button
            v-for="item in employeeCategoryOptions.filter(option => accountManagementOnly ? ['active', 'all'].includes(option.value) : canViewArchive || option.value !== 'cancelled_onboarding')"
            :key="item.value"
            type="button"
            role="tab"
            :class="{ active: !isArchiveApplications && (employeeCategory === item.value || (item.value === 'archived' && isHistoryCategory)) }"
            :aria-selected="!isArchiveApplications && (employeeCategory === item.value || (item.value === 'archived' && isHistoryCategory))"
            @click="changeEmployeeCategory(item.value)"
          >
            {{ item.label }}
          </button>
        </nav>

        <nav v-else class="employee-category-tabs" role="tablist" aria-label="入离职分类">
          <button
            v-for="item in visibleProcessingCategoryOptions"
            :key="item.value"
            type="button"
            role="tab"
            :class="{ active: processingCategory === item.value }"
            :aria-selected="processingCategory === item.value"
            @click="changeProcessingCategory(item.value)"
          >
            {{ item.label }}
          </button>
        </nav>

        <div v-if="activeView === 'users' && isHistoryCategory && !isArchiveApplications" class="history-records">
          <nav class="employee-category-tabs employee-history-tabs" role="tablist" aria-label="历史记录分类">
            <button type="button" role="tab" :class="{ active: userArchiveView }" :aria-selected="userArchiveView" @click="changeEmployeeCategory('archived')">已归档员工</button>
            <button v-if="canViewArchive" type="button" role="tab" :class="{ active: employeeCategory === 'cancelled_onboarding' }" :aria-selected="employeeCategory === 'cancelled_onboarding'" @click="changeEmployeeCategory('cancelled_onboarding')">取消入职记录</button>
          </nav>
          <p v-if="employeeCategory === 'cancelled_onboarding'" class="history-records__note">未实际入职，不计为离职</p>
        </div>

        <OnboardingHandoffList v-if="activeView === 'processing' && processingCategory === 'handoff'" />
        <template v-else-if="isApplicationsCategory">
          <el-alert v-if="applicationsError" :title="applicationsError" type="error" :closable="false" />
          <div class="directory-table-region desktop-result-table">
            <el-table v-loading="applicationsLoading" :data="pagedApplicationGroups" row-key="id" height="100%" class="app-table compact-table" empty-text="暂无办理中的申请">
              <el-table-column type="expand"><template #default="{ row }"><div class="application-items"><div v-for="request in row.requests" :key="request.id" class="application-item"><span>{{ applicationType(request) }} · {{ applicationProgress(request) }}</span><span>{{ formatDateTime(request.updatedAt) }}</span><el-button link type="primary" @click="openApplication(request.id)">{{ applicationActionLabel(request) }}</el-button></div></div></template></el-table-column>
              <el-table-column label="员工" min-width="180"><template #default="{ row }"><strong>{{ row.name }}</strong><small class="application-number">{{ row.employeeNo ? `工号 ${row.employeeNo}` : '尚未建立正式档案' }}</small></template></el-table-column>
              <el-table-column label="办理事项" min-width="200"><template #default="{ row }">{{ [...new Set(row.requests.map((request: EmployeeDataReview) => applicationType(request)))].join('、') }}</template></el-table-column>
              <el-table-column label="办理进度" min-width="200"><template #default="{ row }">{{ [...new Set(row.requests.map((request: EmployeeDataReview) => applicationProgress(request)))].join('；') }}</template></el-table-column>
              <el-table-column label="操作" width="160" fixed="right"><template #default="{ row }"><el-button link type="primary" @click="openApplication(row.requests[0].id)">{{ applicationActionLabel(row.requests[0]) }}</el-button></template></el-table-column>
            </el-table>
          </div>
          <div v-loading="applicationsLoading" class="mobile-result-list">
            <MobileResultCard v-for="group in pagedApplicationGroups" :key="group.id"><template #title>{{ group.name }}</template><template #status>{{ group.employeeNo || '新增申请' }}</template><div v-for="request in group.requests" :key="request.id" class="application-item"><span>{{ applicationType(request) }} · {{ applicationProgress(request) }}</span><el-button link type="primary" @click="openApplication(request.id)">{{ applicationActionLabel(request) }}</el-button></div></MobileResultCard>
            <el-empty v-if="!applicationsLoading && !applicationGroups.length" description="暂无办理中的申请" />
          </div>
          <ListPagination v-model:current-page="userPage" v-model:page-size="userPageSize" :total="applicationGroups.length" :page-sizes="[10, 20, 50, 100]" />
        </template>

        <PersonnelPendingReviews
          v-else-if="isReviewsCategory"
          :key="reviewWorkspaceKey"
          :can-review-employee="canReviewArchive"
          :can-review-department="canReviewDepartmentChanges"
          :can-review-position="canReviewDepartmentChanges"
          :initial-category="['employee', 'department', 'position'].includes(String(route.query.category)) ? route.query.category as 'employee' | 'department' | 'position' : 'all'"
          @application="openReviewApplication"
        />

        <template v-else-if="activeView === 'users'">
          <div v-if="userLoadError" class="archive-query-error" role="alert">
            <span>{{ userLoadError }}</span>
            <el-button link type="primary" @click="loadUsers">重试</el-button>
          </div>
          <div class="directory-table-region desktop-result-table">
            <el-table
              v-loading="userLoading"
              :data="userList"
              :empty-text="userLoadError ? '列表暂不可用' : '暂无匹配员工'"
              row-key="id"
              height="100%"
              class="app-table compact-table"
              @selection-change="onEmployeeSelectionChange"
            >
              <el-table-column
                v-if="canSelectEmployeesForArchive"
                type="selection"
                width="48"
                fixed="left"
                :selectable="canSelectEmployeeForArchive"
              />
              <el-table-column label="人员" min-width="200">
                <template #default="{ row }">
                  <div class="person-cell roster-person-cell">
                    <span class="avatar">{{ (row as ManagedUser).name.slice(0, 1) }}</span>
                    <div class="roster-person-details">
                      <div class="roster-person-heading">
                        <strong>{{ (row as ManagedUser).name }}</strong>
                        <EmployeeArchiveIssues v-if="canViewArchive" :employee-id="row.id" :count="(row as ManagedUser).archiveIssueCount ?? (row as ManagedUser).archiveWarnings?.length ?? 0"
                          @maintain="maintainArchiveIssue($event, row as ManagedUser)" @changed="loadUsers" />
                        <el-tag :type="(row as ManagedUser).cancelledOnboardingId ? 'info' : statusTagType[(row as ManagedUser).status]" size="small">
                          {{ directoryStatus(row as ManagedUser) }}
                        </el-tag>
                      </div>
                      <small>{{ directoryEmployeeNo(row as ManagedUser) }}</small>
                      <small v-if="(row as ManagedUser).matchedHistoricalEmployeeNo" class="historical-match">历史工号命中：{{ (row as ManagedUser).matchedHistoricalEmployeeNo }}</small>
                    </div>
                  </div>
                </template>
              </el-table-column>
              <el-table-column prop="deptName" label="部门" min-width="160" show-overflow-tooltip />
              <el-table-column label="岗位" min-width="140" show-overflow-tooltip>
                <template #default="{ row }">{{ (row as ManagedUser).position || '未设置' }}</template>
              </el-table-column>
              <el-table-column v-if="!accountManagementOnly" label="绩效直属上级" min-width="140">
                <template #default="{ row }">{{ (row as ManagedUser).directManagerName || '未设置' }}</template>
              </el-table-column>
              <el-table-column v-if="canManageEmployeeAccounts" label="账号状态" min-width="125">
                <template #default="{ row }">{{ (row as ManagedUser).accountAccessState ? accountAccessLabels[(row as ManagedUser).accountAccessState!] : '独立账号' }}</template>
              </el-table-column>
              <el-table-column label="操作" width="270" fixed="right">
                <template #default="{ row }">
                  <el-button v-if="canViewArchive" link type="primary" size="small" @click="openEmployeeArchive(row as ManagedUser)">查看档案</el-button>
                  <el-button
                    v-if="canManageLifecycle && !userArchiveView && ['active', 'probation'].includes((row as ManagedUser).status)"
                    link
                    type="primary"
                    size="small"
                    @click="openResignation(row as ManagedUser)"
                  >办理离职</el-button>
                  <el-button v-if="canManageLifecycle && ((row as ManagedUser).status === 'resigned' || (row as ManagedUser).archivedAt)" link type="primary" size="small" @click="openEmployeeReentry(row as ManagedUser)">办理再入职</el-button>
                  <el-button v-else-if="(canManageLifecycle || (canViewArchive && (row as ManagedUser).cancelledOnboardingId)) && (row as ManagedUser).status === 'pending_entry'" link type="primary" size="small" @click="openPendingOnboarding(row as ManagedUser)">{{ (row as ManagedUser).cancelledOnboardingId ? '查看取消记录' : '查看入职流程' }}</el-button>
                  <el-button v-if="canEditArchive && isResignedCategory && canArchiveEmployee(row as ManagedUser)" link type="primary" size="small" @click="archiveEmployee(row as ManagedUser)">归档</el-button>
                  <span v-else-if="canEditArchive && archiveBlockedByApplication(row as ManagedUser)" class="muted-text">完成办理后可归档</span>
                  <el-button v-if="canEditArchive && userArchiveView" link type="primary" size="small" @click="restoreSelection(row.id)">取消归档</el-button>
                  <PersonnelMoreActions :user="row as ManagedUser" :permission-label="systemPermissionLabel(row as ManagedUser)" :dingtalk-label="dingtalkStateLabels[(row as ManagedUser).dingtalkBindingState ?? 'unbound']"
                    :can-edit="(canEditArchive || canManageEmployeeAccounts || isSystemAdmin) && !userArchiveView && ['active', 'probation'].includes((row as ManagedUser).status)"
                    :can-view-relations="!accountManagementOnly"
                    @settings="openPersonSettingsDialog(row as ManagedUser)" />
                </template>
              </el-table-column>
            </el-table>
          </div>
          <div v-loading="userLoading" class="mobile-result-list roster-mobile-list">
            <el-empty v-if="!userLoading && !userLoadError && !userList.length" description="暂无匹配员工" :image-size="64" />
            <MobileResultCard v-for="item in userList" :key="item.id">
              <template #title>
                <el-checkbox v-if="canSelectEmployeeForArchive(item)" :model-value="selectedUsers.some((row) => row.id === item.id)" @change="selectedUsers = $event ? [...selectedUsers.filter((row) => row.id !== item.id), item] : selectedUsers.filter((row) => row.id !== item.id)">{{ item.name }} · {{ item.employeeNo }}</el-checkbox><span v-else>{{ item.name }} · {{ directoryEmployeeNo(item) }}</span><small v-if="item.matchedHistoricalEmployeeNo"> · 历史工号命中 {{ item.matchedHistoricalEmployeeNo }}</small>
                <EmployeeArchiveIssues v-if="canViewArchive" :employee-id="item.id" :count="item.archiveIssueCount ?? item.archiveWarnings?.length ?? 0"
                  @maintain="maintainArchiveIssue($event, item)" @changed="loadUsers" />
              </template>
              <template #status><el-tag :type="item.cancelledOnboardingId ? 'info' : statusTagType[item.status]" size="small">{{ directoryStatus(item) }}</el-tag></template>
              <div class="mobile-result-field"><span class="mobile-result-field__label">部门 / 岗位</span><span class="mobile-result-field__value">{{ item.deptName || '未分配部门' }} · {{ item.position || '未设置' }}</span></div>
              <div v-if="!accountManagementOnly" class="mobile-result-field"><span class="mobile-result-field__label">绩效上级</span><span class="mobile-result-field__value">{{ item.directManagerName || '未设置' }}</span></div>
              <div v-if="canManageEmployeeAccounts" class="mobile-result-field"><span class="mobile-result-field__label">账号状态</span><span class="mobile-result-field__value">{{ item.accountAccessState ? accountAccessLabels[item.accountAccessState] : '独立账号' }}</span></div>
              <template #actions>
                <el-button v-if="canViewArchive" link type="primary" @click="openEmployeeArchive(item)">查看档案</el-button>
                <el-button v-if="canManageLifecycle && !userArchiveView && ['active', 'probation'].includes(item.status)" link type="primary" @click="openResignation(item)">办理离职</el-button>
                <el-button v-if="canManageLifecycle && (item.status === 'resigned' || item.archivedAt)" link type="primary" @click="openEmployeeReentry(item)">办理再入职</el-button>
                <el-button v-else-if="(canManageLifecycle || (canViewArchive && item.cancelledOnboardingId)) && item.status === 'pending_entry'" link type="primary" @click="openPendingOnboarding(item)">{{ item.cancelledOnboardingId ? '查看取消记录' : '查看入职流程' }}</el-button>
                <el-button v-if="canEditArchive && isResignedCategory && canArchiveEmployee(item)" link type="primary" @click="archiveEmployee(item)">归档</el-button>
                <span v-else-if="canEditArchive && archiveBlockedByApplication(item)" class="muted-text">完成办理后可归档</span>
                <el-button v-if="canEditArchive && userArchiveView" link type="primary" @click="restoreSelection(item.id)">取消归档</el-button>
                <PersonnelMoreActions :user="item" :permission-label="systemPermissionLabel(item)" :dingtalk-label="dingtalkStateLabels[item.dingtalkBindingState ?? 'unbound']"
                  :can-edit="(canEditArchive || canManageEmployeeAccounts || isSystemAdmin) && !userArchiveView && ['active', 'probation'].includes(item.status)"
                  :can-view-relations="!accountManagementOnly"
                  @settings="openPersonSettingsDialog(item)" />
              </template>
            </MobileResultCard>
          </div>
          <ListPagination
            v-model:current-page="userPage"
            v-model:page-size="userPageSize"
            :total="userTotal"
            :page-sizes="[10, 20, 50, 100]"
            @change="loadUsers"
          />
        </template>

        <div v-else class="draft-workspace">
          <div class="directory-table-region desktop-result-table">
            <el-table
              v-loading="draftDialog.loading"
              :data="draftDialog.items"
              row-key="id"
              height="100%"
              class="app-table compact-table"
            >
              <el-table-column label="草稿" min-width="160">
                <template #default="{ row }">
                  <div class="draft-cell">
                    <strong>{{ draftObjectLabel(row as EmployeeDataReview) }}</strong>
                    <el-tag size="small" effect="plain">{{ draftTypeLabel(row as EmployeeDataReview) }}</el-tag>
                    <EmployeeArchiveIssues v-if="canViewArchive" :request-id="row.id" :count="(row as EmployeeDataReview).archiveIssueCount ?? 0"
                      @maintain="maintainArchiveIssue($event, undefined, row as EmployeeDataReview)" @changed="loadDrafts" />
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="填写情况" min-width="260">
                <template #default="{ row }">
                  <div class="draft-cell">
                    <span>{{ draftProgressLabel(row as EmployeeDataReview) }}</span>
                    <small v-if="draftMissingLabel(row as EmployeeDataReview)">{{ draftMissingLabel(row as EmployeeDataReview) }}</small>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="最后更新" min-width="180">
                <template #default="{ row }">
                  <div class="draft-cell">
                    <span>{{ formatDateTime(row.updatedAt) }}</span>
                    <small>创建人：{{ row.createdBy?.name || '未知' }}</small>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="150" fixed="right">
                <template #default="{ row }">
                  <el-button v-if="canEditApplication(row as EmployeeDataReview)" link type="primary" @click="continueDraft(row as EmployeeDataReview)">继续编辑</el-button>
                  <el-button v-if="canEditApplication(row as EmployeeDataReview)" link type="danger" :loading="draftDeletingId === row.id" @click="deleteDraft(row as EmployeeDataReview)">删除</el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>
          <div v-loading="draftDialog.loading" class="mobile-result-list draft-mobile-list">
            <MobileResultCard v-for="item in draftDialog.items" :key="item.id">
              <template #title>
                <span>{{ draftObjectLabel(item) }}</span>
                <EmployeeArchiveIssues v-if="canViewArchive" :request-id="item.id" :count="item.archiveIssueCount ?? 0"
                  @maintain="maintainArchiveIssue($event, undefined, item)" @changed="loadDrafts" />
              </template>
              <template #status><el-tag size="small" effect="plain">{{ draftTypeLabel(item) }}</el-tag></template>
              <div class="mobile-result-field"><span class="mobile-result-field__label">填写情况</span><span class="mobile-result-field__value">{{ draftProgressLabel(item) }}</span></div>
              <div v-if="draftMissingLabel(item)" class="mobile-result-field"><span class="mobile-result-field__label">待补充</span><span class="mobile-result-field__value">{{ draftMissingLabel(item).replace('待补充：', '') }}</span></div>
              <div class="mobile-result-field"><span class="mobile-result-field__label">最后更新</span><span class="mobile-result-field__value">{{ formatDateTime(item.updatedAt) }}</span></div>
              <div class="mobile-result-field"><span class="mobile-result-field__label">创建人</span><span class="mobile-result-field__value">{{ item.createdBy?.name || '未知' }}</span></div>
              <template v-if="canEditApplication(item)" #actions>
                <el-button link type="primary" @click="continueDraft(item)">继续编辑</el-button>
                <el-button link type="danger" :loading="draftDeletingId === item.id" @click="deleteDraft(item)">删除</el-button>
              </template>
            </MobileResultCard>
          </div>
          <el-empty v-if="!draftDialog.loading && draftDialog.items.length === 0" description="暂无草稿" :image-size="64" />
          <ListPagination
            v-model:current-page="draftPage"
            v-model:page-size="draftPageSize"
            :total="draftDialog.total"
            :page-sizes="[10, 20, 50, 100]"
            @change="loadDrafts"
          />
        </div>
      </section>

    </ChartCard>

    <RosterExportDialog v-model="rosterExportVisible" :query="rosterExportQuery" :total="rosterExportTotal" />

    <el-drawer
      v-model="employeeArchiveDrawer.visible"
      title="员工档案"
      size="min(1080px, 100vw)"
      class="employee-archive-drawer"
      destroy-on-close
      :close-on-click-modal="false"
      :close-on-press-escape="!archiveEditSaving && !archiveDraftSaving"
      :before-close="beforeCloseEmployeeArchive"
      @opened="archiveEditorRef?.focusField(archiveIssueContext?.field)"
      @closed="afterEmployeeArchiveClosed"
    >
      <div v-loading="employeeArchiveDrawer.loading" class="employee-archive">
        <div v-if="archiveLoadError" class="archive-query-error" role="alert">
          <span>{{ archiveLoadError }}</span>
          <el-button v-if="archiveRequestedPerson" link type="primary" :disabled="employeeArchiveDrawer.loading"
            @click="openEmployeeArchive(archiveRequestedPerson, true)">重新加载</el-button>
        </div>
        <template v-if="employeeArchiveDrawer.data">
          <div class="employee-archive__hero">
            <span class="avatar">{{ employeeArchiveDrawer.data.name.slice(0, 1) }}</span>
            <div>
              <div class="employee-archive__name">
                <h3>{{ employeeArchiveDrawer.data.name }}</h3>
                <el-tag :type="employeeArchiveDrawer.data.cancelledOnboardingId ? 'info' : statusTagType[employeeArchiveDrawer.data.status]" size="small">
                  {{ directoryStatus(employeeArchiveDrawer.data) }}
                </el-tag>
              </div>
              <p>
                {{ directoryEmployeeNo(employeeArchiveDrawer.data) }}
                · {{ employeeArchiveDrawer.data.dept?.name || '未分配部门' }}
                · {{ employeeArchiveDrawer.data.position || '未设置岗位' }}
              </p>
            </div>
            <EmployeeArchiveIssues v-if="canViewArchive" :employee-id="employeeArchiveDrawer.data.id" :count="archiveCurrentIssues.length" settings :refresh-key="archiveIssueRefresh"
              @loaded="archiveIssuesLoaded" @maintain="maintainArchiveIssue($event)" @changed="loadUsers" />
            <div v-if="canEditArchive && !archiveReadOnly && !archiveEditing && !archivePendingRequest" class="employee-archive__global-actions">
              <el-button type="primary" :loading="archiveEntryLoading" :disabled="archiveEditSaving" @click="archiveContractOnly = false; startArchiveEdit()">编辑档案</el-button>
            </div>
          </div>
          <aside v-if="archiveIssueContext" class="archive-issue-context" role="note" aria-label="正在核实事项">
            <strong>{{ archiveIssueContext.message }}</strong><span>{{ archiveIssueContext.reason }}</span>
            <span v-if="archiveIssueContext.origin === 'current'">当前记录：{{ archiveIssueContext.current.value ?? '未提供' }}</span>
            <span v-else>原资料：{{ archiveIssueContext.source.value ?? '未提供' }} · 当前资料：{{ archiveIssueContext.current.value ?? '未提供' }}</span>
            <small>草稿暂存不生效，提交后更新档案。</small>
          </aside>
          <el-alert v-if="archiveNotice" :title="archiveNotice" type="success" :closable="false" />
          <el-alert v-if="archiveSubmitError" :title="archiveSubmitError" type="error" :closable="false" />
          <div v-if="employeeArchiveDrawer.data.cancelledOnboardingId && !archiveEditing" class="archive-pending-record">
            <el-button link type="primary" @click="openApplication(employeeArchiveDrawer.data.cancelledOnboardingId)">查看取消记录</el-button>
          </div>
          <div v-if="archivePendingRequest && !archiveEditing" class="archive-pending-record" role="status"><span>已有待处理的档案变更</span><el-button link type="primary" @click="openApplication(archivePendingRequest.id)">查看原申请</el-button></div>

          <el-tabs v-if="!archiveEditing" v-model="archiveSection" class="archive-section-tabs"><el-tab-pane name="current" label="当前档案" /><el-tab-pane name="employment" label="任职历史" /><el-tab-pane name="contracts" label="合同材料" /><el-tab-pane name="changes" label="变更记录" /></el-tabs>

          <EmployeeArchiveInlineEditor
            ref="archiveEditorRef"
            :editing="archiveEditing"
            :contract-only="archiveContractOnly"
            :archive="employeeArchiveDrawer.data"
            :draft="activeArchiveDraft"
            :departments="departments"
            :busy="archiveEditSaving || archiveEntryLoading"
            :focus-field="archiveIssueContext?.field"
            :focus-contract-id="archiveIssueContext?.contractIds?.[0]"
            :current-issues="archiveCurrentIssues"
            :exempted-contract-ids="archiveExemptedContractIds"
            @saved="archiveDraftSaved"
            @busy="archiveDraftSaving = $event"
            @state="archiveSaveState = $event"
            @blocked="archiveSaveBlocked = $event"
            @reload="reloadArchiveEdit"
            @submit="submitArchiveDraft"
            @whole-archive="archiveContractOnly = false"
          />

          <section v-if="!archiveEditing && archiveSection === 'current'" class="employee-archive__section">
            <div class="section-head">
              <div>
                <h3>基本与任职</h3>
                <span>员工身份、当前组织和绩效关系</span>
              </div>
            </div>
            <div class="employee-archive__facts">
              <div><span>姓名</span><strong>{{ employeeArchiveDrawer.data.name }}</strong></div>
              <div><span>工号</span><strong>{{ directoryEmployeeNo(employeeArchiveDrawer.data) }}</strong></div>
              <div><span>所属公司</span><strong>{{ archiveDisplayValue(archiveCurrentEmployment?.companyText, '待补充') }}</strong><small v-if="archiveCurrentEmployment?.contractSubjectId">已关联合同主体</small><small v-else-if="archiveCurrentEmployment?.companyText">历史名称，尚未关联主体</small></div>
              <div><span>所属部门</span><strong>{{ employeeArchiveDrawer.data.dept?.fullPath || employeeArchiveDrawer.data.dept?.name || '未设置' }}</strong><small v-if="archiveHint('employee.deptId')" class="maintenance-hint">{{ archiveHint('employee.deptId') }}</small></div>
              <div><span>岗位</span><strong>{{ employeeArchiveDrawer.data.position || '未设置' }}</strong></div>
              <div><span>本次司龄 <el-tooltip content="从本次入职日期计算，再入职重新起算。在职截至今天；离职截至约定离职日期。" placement="top"><el-icon aria-label="本次司龄说明"><QuestionFilled /></el-icon></el-tooltip></span><strong>{{ employeeArchiveDrawer.data.firstHireArrivalUnconfirmed ? '—' : employeeArchiveDrawer.data.companyTenure || '待完善' }}</strong></div>
              <div><span>职级</span><strong>{{ archiveDisplayValue(archiveCurrentEmployment?.jobGrade) }}</strong></div>
              <div><span>职系</span><strong>{{ archiveDisplayValue(archiveCurrentEmployment?.jobFamily) }}</strong></div>
              <div><span>花名册直属主管</span><strong>{{ employeeArchiveDrawer.data.rosterManager?.name || '未设置' }}</strong></div>
              <div><span>绩效直属上级</span><strong>{{ employeeArchiveDrawer.data.performanceManager?.name || '未设置' }}</strong></div>
              <div><span>工作地点</span><strong>{{ archiveDisplayValue(archiveCurrentEmployment?.workLocation) }}</strong></div>
              <div><span>用工类型</span><strong>{{ employmentTypeLabels[archiveCurrentEmployment?.employmentType || ''] || '未填写' }}</strong></div>
              <div><span>当前状态</span><strong>{{ directoryStatus(employeeArchiveDrawer.data) }}</strong></div>
              <div>
                <span>{{ employeeArchiveDrawer.data.firstHireArrivalUnconfirmed ? '实际入职日期' : '入职日期' }}</span>
                <strong>{{ employeeArchiveDrawer.data.firstHireArrivalUnconfirmed ? '未确认到岗' : formatDate(employeeArchiveDrawer.data.entryDate) }}</strong>
                <small v-if="employeeArchiveDrawer.data.firstHireArrivalUnconfirmed && employeeArchiveDrawer.data.entryDate">原登记入职日期 {{ formatDate(employeeArchiveDrawer.data.entryDate) }}</small>
                <small v-else-if="!employeeArchiveDrawer.data.firstHireArrivalUnconfirmed && archiveHint('employee.entryDate')" class="maintenance-hint">{{ archiveHint('employee.entryDate') }}</small>
              </div>
              <div><span>试用期（月）</span><strong>{{ archiveDisplayValue(archiveCurrentEmployment?.probationMonths) }}</strong></div>
              <div><span>预计转正日期</span><strong>{{ formatDate(archiveCurrentEmployment?.plannedRegularDate) }}</strong></div>
              <div><span>实际转正日期</span><strong>{{ formatDate(archiveCurrentEmployment?.actualRegularDate) }}</strong><small v-if="archiveHint('employee.actualRegularDate')" class="maintenance-hint">{{ archiveHint('employee.actualRegularDate') }}</small></div>
              <div><span>最后工作日</span><strong>{{ formatDate(archiveResignationDates.lastWorkingDate) }}</strong></div>
              <div><span>离职日期</span><strong>{{ formatDate(archiveResignationDates.leaveDate) }}</strong></div>
            </div>
          </section>

          <details v-if="!archiveEditing && archiveSection === 'current'" class="employee-archive__section archive-secondary">
            <summary class="section-head">
              <div>
                <h3>个人与教育</h3>
                <span>基础身份和教育经历</span>
              </div>
            </summary>
            <div class="employee-archive__facts">
              <div><span>手机号</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.phone || '未填写' }}</strong></div>
              <div><span>性别</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.gender || '未填写' }}</strong></div>
              <div><span>出生日期</span><strong>{{ formatDate(employeeArchiveDrawer.data.employeeProfile?.birthDate) }}</strong></div>
              <div><span>民族</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.ethnicity || '未填写' }}</strong></div>
              <div><span>学历</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.education || '未填写' }}</strong></div>
              <div><span>职称</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.professionalTitle || '未填写' }}</strong></div>
              <div><span>毕业院校</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.school || '未填写' }}</strong></div>
              <div><span>毕业日期</span><strong>{{ formatDate(employeeArchiveDrawer.data.employeeProfile?.graduationDate) }}</strong></div>
              <div><span>专业</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.major || '未填写' }}</strong></div>
              <div><span>婚姻状况</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.maritalStatus || '未填写' }}</strong></div>
              <div><span>子女状况</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.childrenStatus || '未填写' }}</strong></div>
              <div><span>子女数量</span><strong>{{ archiveDisplayValue(employeeArchiveDrawer.data.employeeProfile?.childrenCount) }}</strong></div>
              <div><span>政治面貌</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.politicalStatus || '未填写' }}</strong></div>
              <div><span>籍贯</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.nativePlace || '未填写' }}</strong></div>
              <div><span>户籍类型</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.householdType || '未填写' }}</strong></div>
            </div>
          </details>

          <details v-if="!archiveEditing && archiveSection === 'current'" class="employee-archive__section archive-secondary">
            <summary class="section-head">
              <div>
                <h3>联系与保障</h3>
                <span>敏感号码仅显示保存状态，不返回具体内容</span>
              </div>
            </summary>
            <div class="employee-archive__facts">
              <div class="span-2"><span>身份证地址</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.idAddress || '未填写' }}</strong></div>
              <div>
                <span>{{ employeeArchiveDrawer.data.employeeProfile?.idNumberConfigured ? '身份证号（已保存，留空不变）' : '身份证号' }}</span>
                <strong>{{ employeeArchiveDrawer.data.employeeProfile?.idNumberConfigured ? '已保存' : '未填写' }}</strong>
              </div>
              <div class="span-2"><span>现住址</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.currentAddress || '未填写' }}</strong></div>
              <div><span>紧急联系人</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.emergencyContactName || '未填写' }}</strong></div>
              <div><span>与联系人关系</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.emergencyContactRelation || '未填写' }}</strong></div>
              <div><span>紧急联系电话</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.emergencyContactPhone || '未填写' }}</strong></div>
              <div><span>社保状态</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.socialSecurityStatus || '未填写' }}</strong></div>
              <div><span>社保起始日期</span><strong>{{ formatDate(employeeArchiveDrawer.data.employeeProfile?.socialSecurityStartDate) }}</strong><small v-if="archiveHint('profile.socialSecurityStartDate')" class="maintenance-hint">{{ archiveHint('profile.socialSecurityStartDate') }}</small></div>
              <div><span>公积金状态</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.housingFundStatus || '未填写' }}</strong></div>
              <div><span>公积金起始日期</span><strong>{{ formatDate(employeeArchiveDrawer.data.employeeProfile?.housingFundStartDate) }}</strong><small v-if="archiveHint('profile.housingFundStartDate')" class="maintenance-hint">{{ archiveHint('profile.housingFundStartDate') }}</small></div>
              <div><span>开户行</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.bankName || '未填写' }}</strong></div>
              <div><span>开户支行</span><strong>{{ employeeArchiveDrawer.data.employeeProfile?.bankBranch || '未填写' }}</strong></div>
              <div>
                <span>{{ employeeArchiveDrawer.data.employeeProfile?.bankAccountConfigured ? '银行卡号（已保存，留空不变）' : '银行卡号' }}</span>
                <strong>{{ employeeArchiveDrawer.data.employeeProfile?.bankAccountConfigured ? '已保存' : '未填写' }}</strong>
              </div>
            </div>
          </details>

          <details v-if="!archiveEditing && archiveSection === 'current'" class="employee-archive__section archive-secondary">
            <summary class="section-head">
              <div>
                <h3>钉钉账号关联</h3>
                <span>仅展示身份关联；正式登录统一在员工账号管理中办理</span>
              </div>
            </summary>
            <div class="employee-archive__identity">
              <el-button v-if="canManageEmployeeAccounts && !archiveReadOnly" @click="openArchiveAccountSettings">前往账号使用管理</el-button>
              <el-tag :type="dingtalkStateTagType[employeeArchiveDrawer.data.dingtalkBindingState]" effect="plain">
                {{ dingtalkStateLabels[employeeArchiveDrawer.data.dingtalkBindingState] }}
              </el-tag>
              <span v-if="employeeArchiveDrawer.data.dingtalkBinding?.lastLoginAt">
                最近登录 {{ formatDateTime(employeeArchiveDrawer.data.dingtalkBinding.lastLoginAt) }}
              </span>
              <span v-else-if="employeeArchiveDrawer.data.dingtalkBinding">尚无登录记录</span>
              <span v-else>钉钉身份尚未关联；请联系账号管理员核验。</span>
            </div>
          </details>

          <section v-if="!archiveEditing && archiveSection === 'employment'" class="employee-archive__section">
            <div class="section-head">
              <div>
                <h3>任职历史</h3>
                <span>支持历史补录和未来生效；重叠只提醒，不覆盖记录</span>
              </div>
              <el-button v-if="canManageLifecycle && !archiveReadOnly" :disabled="Boolean(resignationDepartmentEmployeeId)" @click="openEmploymentRecord(employeeArchiveDrawer.data)">新增任职记录</el-button>
              <span v-if="resignationDepartmentEmployeeId" class="muted-text">请先返回离职办理，再新增其他任职记录。</span>
            </div>
            <el-tag v-if="employeeArchiveDrawer.data.employmentWarnings?.length" type="warning" effect="plain" size="small">{{ employeeArchiveDrawer.data.employmentWarnings.join('；') }}</el-tag>
            <div class="number-history"><el-tag v-for="number in employeeArchiveDrawer.data.employeeNumberAssignments ?? []" :key="number.id" effect="plain">{{ number.employeeNo }} · {{ number.status === 'current' ? '当前' : number.status === 'reserved' ? '已预留' : number.status === 'released' ? '已释放' : number.status === 'cancelled' ? '已取消' : '历史' }}</el-tag></div>
            <el-collapse>
            <el-collapse-item v-for="group in employmentGroups" :key="group.id" :name="group.id" :title="group.label">
            <div class="desktop-result-table">
            <el-table :data="group.records" size="small" class="app-table">
              <el-table-column label="生效区间" min-width="180">
                <template #default="{ row }">{{ formatDate(row.effectiveFrom) }} — {{ row.effectiveTo ? formatDate(row.effectiveTo) : '至今' }}</template>
              </el-table-column>
              <el-table-column label="部门 / 岗位" min-width="180">
                <template #default="{ row }">{{ row.dept?.name || '未设置' }} / {{ row.position || '未设置' }}</template>
              </el-table-column>
              <el-table-column label="所属公司" min-width="200">
                <template #default="{ row }"><div>{{ row.companyText || '未填写' }}</div><span class="muted-text" v-if="row.companyText">{{ row.contractSubjectId ? '已关联合同主体' : '历史名称，尚未关联主体' }}</span></template>
              </el-table-column>
              <el-table-column label="变更" width="100">
                <template #default="{ row }">{{ employmentChangeLabels[row.changeType] || row.changeType }}</template>
              </el-table-column>
              <el-table-column label="状态" width="90">
                <template #default="{ row }">{{ statusLabels[row.employeeStatus as UserStatus] }}</template>
              </el-table-column>
              <el-table-column label="最后工作日 / 离职日期" min-width="175"><template #default="{ row }"><div>{{ formatDate(row.lastWorkingDate) }}</div><div>{{ formatDate(row.leaveDate) }}</div></template></el-table-column>
              <el-table-column label="办理记录" width="120"><template #default="{ row }"><el-button v-if="row.sourceRequestId" link type="primary" @click="openApplication(row.sourceRequestId)">查看办理详情</el-button><span v-else class="muted-text">历史导入</span></template></el-table-column>
            </el-table>
            </div>
            <div class="mobile-result-list employment-mobile-list">
              <MobileResultCard v-for="record in group.records" :key="record.id">
                <template #title>{{ formatDate(record.effectiveFrom) }} 至 {{ record.effectiveTo ? formatDate(record.effectiveTo) : '至今' }}</template>
                <template #status>{{ statusLabels[record.employeeStatus as UserStatus] || '未填写' }}</template>
                <div class="mobile-result-field"><span class="mobile-result-field__label">所属公司</span><span class="mobile-result-field__value">{{ record.companyText || '未填写' }}<small v-if="record.companyText"> · {{ record.contractSubjectId ? '已关联合同主体' : '历史名称，尚未关联主体' }}</small></span></div>
                <div class="mobile-result-field"><span class="mobile-result-field__label">部门 / 岗位</span><span class="mobile-result-field__value">{{ record.dept?.name || '未设置' }} / {{ record.position || '未设置' }}</span></div>
                <div class="mobile-result-field"><span class="mobile-result-field__label">变更</span><span class="mobile-result-field__value">{{ employmentChangeLabels[record.changeType] || record.changeType }}</span></div>
                <div class="mobile-result-field"><span class="mobile-result-field__label">最后工作日</span><span class="mobile-result-field__value">{{ formatDate(record.lastWorkingDate) }}</span></div>
                <div class="mobile-result-field"><span class="mobile-result-field__label">离职日期</span><span class="mobile-result-field__value">{{ formatDate(record.leaveDate) }}</span></div>
                <template #actions><el-button v-if="record.sourceRequestId" link type="primary" @click="openApplication(record.sourceRequestId)">查看办理详情</el-button><span v-else class="muted-text">历史导入</span></template>
              </MobileResultCard>
            </div>
            </el-collapse-item>
            </el-collapse>
          </section>

          <section v-if="!archiveEditing && archiveSection === 'contracts'" class="employee-archive__section">
            <div class="section-head contract-section-heading">
              <div><h3>合同记录</h3><p>按合同日期展示，历史记录保留；修改后保存即可生效。</p></div>
              <div v-if="canManageContracts && !archiveReadOnly && !archivePendingRequest" class="contract-business-actions">
                <el-button type="primary" :disabled="archiveEntryLoading" @click="startContractAction('create')">录入合同</el-button>
                <el-button :disabled="archiveEntryLoading" @click="startContractAction('historical')">补录合同</el-button>
                <el-button v-if="activeArchiveDraft" :disabled="archiveEntryLoading" @click="startContractAction('edit')">继续草稿</el-button>
              </div>
            </div>
            <section v-for="group in contractGroups" :key="group.name" class="contract-history-group" :data-contract-group="group.name">
              <h4 v-if="!group.collapsed">{{ group.name }} <span class="contract-group-count">{{ group.contracts.length }}</span></h4>
              <el-button v-else class="contract-history-toggle" link :aria-expanded="expandedContractGroups.includes(group.name)"
                @click="expandedContractGroups = expandedContractGroups.includes(group.name) ? expandedContractGroups.filter(item => item !== group.name) : [...expandedContractGroups, group.name]">
                {{ group.name }}（{{ group.contracts.length }}） · {{ expandedContractGroups.includes(group.name) ? '收起' : '展开' }}
              </el-button>
              <template v-if="!group.collapsed || expandedContractGroups.includes(group.name)">
                <div v-for="contract in group.contracts" :key="contract.id" :data-contract-id="contract.id" class="employee-archive__contract-card">
                  <div class="employee-archive__contract-head">
                    <strong>{{ contractTitle(contract) }}</strong>
                    <el-tag :type="contract.dateStatus.type" size="small">{{ contract.dateStatus.label }}</el-tag>
                    <span v-if="contract.termType" class="contract-term-label">{{ contract.termType }}</span>
                  </div>
                  <div class="contract-quick-facts">
                    <span>{{ contractCompany(contract) || '签约公司待补充' }}</span>
                    <span>{{ formatEmployeeContractDate(contract.effectiveFrom) }} 至 {{ contract.termType?.includes('无固定期限') && !contract.expiresAt ? '无固定期限' : formatEmployeeContractDate(contract.expiresAt) }}</span>
                    <span>材料 {{ (contract.images?.length || 0) + (contract.attachments?.length || 0) }} 份</span>
                  </div>
                  <p v-if="contract.dateStatus.reason" class="contract-advisory">{{ contract.dateStatus.reason }}</p>
                  <p v-if="archiveContractOverlaps.has(contract.id)" class="contract-advisory">与其他合同的期限有重叠，请核对；不影响维护。</p>
                  <div class="contract-row-actions">
                    <el-button link :aria-expanded="expandedContractDetails.includes(contract.id)" @click="expandedContractDetails = expandedContractDetails.includes(contract.id) ? expandedContractDetails.filter(id => id !== contract.id) : [...expandedContractDetails, contract.id]">{{ expandedContractDetails.includes(contract.id) ? '收起详情' : '查看详情' }}</el-button>
                    <template v-if="canManageContracts && !archiveReadOnly && !archivePendingRequest && contract.isActive !== false">
                      <el-button v-if="['contract', 'renewal', 'transfer'].includes(contract.contractType)" link type="primary" :disabled="archiveEntryLoading" @click="startContractAction('renew', contract.id)">续签</el-button>
                      <el-button v-if="['contract', 'renewal', 'transfer'].includes(contract.contractType)" link type="primary" :disabled="archiveEntryLoading" @click="startContractAction('transfer', contract.id)">转签</el-button>
                      <el-button link type="primary" :disabled="archiveEntryLoading" @click="startContractAction('materials', contract.id)">补充材料</el-button>
                      <el-button link type="primary" :disabled="archiveEntryLoading" @click="startContractAction('edit', contract.id)">修改信息</el-button>
                      <el-button link type="danger" :disabled="archiveEntryLoading" @click="startContractAction('remove', contract.id)">删除合同</el-button>
                    </template>
                  </div>
                  <div v-if="expandedContractDetails.includes(contract.id)" class="contract-expanded-detail">
                    <div class="employee-archive__facts">
                      <div><span>类型</span><strong>{{ contractTypeLabels[contract.contractType] || contract.contractType || '未填写' }}</strong></div>
                      <div><span>合同名称</span><strong>{{ contract.name || '未填写' }}</strong></div>
                      <div><span>签约公司</span><strong>{{ contractCompany(contract) || '未填写' }}</strong></div>
                      <div><span>签订日期</span><strong>{{ formatEmployeeContractDate(contract.signedAt) }}</strong></div>
                      <div><span>生效日期</span><strong>{{ formatEmployeeContractDate(contract.effectiveFrom) }}</strong></div>
                      <div><span>到期日期</span><strong>{{ formatEmployeeContractDate(contract.expiresAt) }}</strong></div>
                      <div><span>期限类型</span><strong>{{ contract.termType || '未填写' }}</strong></div>
                      <div v-if="contract.contractType === 'transfer' || contract.originalCompany"><span>原公司</span><strong>{{ contract.originalCompany || '未填写' }}</strong></div>
                      <div v-if="contract.contractType === 'transfer' || contract.newCompany"><span>新公司</span><strong>{{ contract.newCompany || '未填写' }}</strong></div>
                      <div><span>保密协议</span><strong>{{ contract.confidentialityAgreement || '未填写' }}</strong></div>
                      <div><span>竞业协议</span><strong>{{ contract.nonCompeteAgreement || '未填写' }}</strong></div>
                      <div><span>肖像协议</span><strong>{{ contract.portraitAgreement || '未填写' }}</strong></div>
                    </div>
                    <div class="employee-archive__contract-materials">
                      <div><span>合同图片</span><strong v-if="!contract.images?.length">无图片</strong><el-button v-for="item in contract.images" :key="item.url" link type="primary" @click="openContractMaterial(item)">{{ item.name }}</el-button></div>
                      <div><span>合同附件</span><strong v-if="!contract.attachments?.length">无附件</strong><el-button v-for="item in contract.attachments" :key="item.url" link type="primary" @click="openContractMaterial(item)">{{ item.name }}</el-button></div>
                    </div>
                  </div>
                </div>
              </template>
            </section>
            <el-empty v-if="!employeeArchiveDrawer.data.employeeContracts.length" description="暂无合同记录" :image-size="80" />
            <el-button v-if="employeeArchiveDrawer.data.changeHistory?.length" link type="primary" @click="archiveSection = 'changes'">查看变更记录</el-button>
          </section>

          <section v-if="!archiveEditing && archiveSection === 'changes'" class="employee-archive__section">
            <EmployeeChangeHistory :requests="employeeArchiveDrawer.data.changeHistory ?? []" :events="employeeArchiveDrawer.data.archiveEvents ?? []" />
          </section>
        </template>
      </div>
      <template #footer>
        <div class="archive-edit-footer">
          <div v-if="archiveEditing && archiveSaveState !== 'error'" class="archive-footer-state" aria-live="polite"><span>{{ archiveSaveState === 'saving' ? '正在保存…' : archiveSaveState === 'saved' ? '草稿已保存，尚未提交' : '修改后自动保存' }}</span></div>
          <el-button v-if="resignationDepartmentEmployeeId" :disabled="archiveEditSaving || archiveDraftSaving || archiveEntryLoading" @click="beforeCloseEmployeeArchive(() => employeeArchiveDrawer.visible = false)">返回离职办理</el-button>
          <el-button v-else-if="nextArchivePerson" link :disabled="archiveEditSaving || archiveDraftSaving || archiveEntryLoading" @click="openNextArchive">下一位待处理</el-button>
          <template v-if="archiveEditing">
            <el-button :disabled="archiveEditSaving || archiveDraftSaving || archiveEntryLoading" @click="beforeCloseEmployeeArchive(() => employeeArchiveDrawer.visible = false)">关闭</el-button>
            <el-button type="primary" :loading="archiveEditSaving" :disabled="archiveDraftSaving || archiveSaveBlocked || archiveEntryLoading" @click="archiveEditorRef?.submit()">{{ archiveContractOnly ? '保存并生效' : '提交' }}</el-button>
          </template>
        </div>
      </template>
    </el-drawer>

    <BusinessDetailDrawer
      :model-value="applicationDetailVisible"
      :title="correctingPerformance ? '修改绩效关系' : applicationDetail ? `${applicationType(applicationDetail)}办理详情` : '办理详情'"
      variant="workflow"
      :saving="applicationSaving"
      :before-close="closeApplication"
      @update:model-value="!$event && closeApplication()"
    >
      <template v-if="applicationDetail" #summary>
        <div class="application-detail-summary">
          <strong>{{ applicationDetail.employeeName }}<span v-if="applicationDetail.employeeNo"> · 工号 {{ applicationDetail.employeeNo }}</span></strong>
          <el-tag size="small" effect="plain">{{ applicationProgress(applicationDetail) }}</el-tag>
          <span v-if="applicationEffectiveDate(applicationDetail)">{{ applicationDetail.onboardingStatus === 'cancelled' ? '原拟到岗' : applicationDetail.onboardingStatus === 'effective' ? '生效日期' : '预计生效' }}：{{ applicationEffectiveDate(applicationDetail) }}</span>
        </div>
      </template>
      <EmployeeIntakeCancelDialog
        v-if="applicationDetail && cancellingIntakeId === applicationDetail.id" :busy="applicationSaving"
        @close="cancellingIntakeId = null" @submit="cancelApplication(applicationDetail, $event)"
      />
      <ReturnedPerformanceEditor v-if="applicationDetailVisible && applicationDetail && correctingPerformance"
        :key="applicationDetail.id + ':' + applicationDetail.requestVersion + ':' + performanceReread"
        ref="performanceEditor" :request="applicationDetail" :busy="applicationSaving"
        @busy="applicationSaving = $event" @submitted="afterPerformanceSubmitted" @reload="rereadApplication" />
      <el-alert v-if="applicationDetail && submittedPerformance === applicationDetail.id && applicationDetail.performanceReviewStatus === 'pending'"
        type="success" title="绩效关系已重新提交，等待档案审核人员审核。" :closable="false" />
      <component :is="correctingPerformance ? 'details' : 'div'" v-if="applicationDetail">
        <summary v-if="correctingPerformance" class="approved-summary">已通过的入职资料与办理记录</summary>
        <EmployeeApplicationDetail :request="applicationDetail">
        <template #arrival-action>
          <div v-if="applicationDetail.reopenBlock" class="archive-pending-record" role="status">
            <span>{{ applicationDetail.reopenBlock.message }}</span>
            <el-button v-if="applicationDetail.reopenBlock.requestId" link type="primary" @click="openApplication(applicationDetail.reopenBlock.requestId)">处理待办</el-button>
            <small v-if="applicationDetail.reopenBlock.requestId">核对后可继续编辑，或撤回不再使用的修改，再返回本次入职。</small>
          </div>
          <EmployeeArrivalConfirmation v-else :key="applicationDetail.id" :request="applicationDetail" :can-confirm="canManageLifecycle" :can-edit="canManageLifecycle" :busy="applicationSaving || !!performanceEditor?.dirty" @confirmed="afterArrivalConfirmed" @busy="applicationSaving = $event" @refresh="openApplication(applicationDetail.id, undefined, false)" />
        </template>
        </EmployeeApplicationDetail>
        <template v-if="correctingPerformance">
          <el-button v-if="canViewArchive && applicationDetail.userId && applicationDetail.onboardingStatus === 'effective'" :disabled="applicationSaving" @click="router.push({ path: '/users', query: { employeeId: applicationDetail.userId } })">查看员工档案</el-button>
          <el-button v-if="applicationDetail.canCancel" :disabled="applicationSaving || performanceEditor?.dirty" @click="cancelApplication(applicationDetail)">{{ cancelApplicationLabel(applicationDetail) }}</el-button>
        </template>
      </component>
      <template #footer>
        <el-button :disabled="applicationSaving" @click="closeApplication">{{ fromPersonnelWorkbench ? '返回工作台' : '关闭' }}</el-button>
        <el-button v-if="correctingPerformance" type="primary" :disabled="!performanceEditor?.ready" :loading="applicationSaving" @click="performanceEditor?.submit()">重新提交绩效关系</el-button>
        <template v-else>
        <el-button v-if="canViewArchive && applicationDetail?.userId && applicationDetail.onboardingStatus === 'effective'" :disabled="applicationSaving" @click="router.push({ path: '/users', query: { employeeId: applicationDetail.userId } })">查看员工档案</el-button>
        <template v-if="canReviewArchive && applicationDetail && applicationReviewPending(applicationDetail)">
          <el-button :loading="applicationSaving" @click="reviewApplicationFromDetail('reject')">退回</el-button>
          <el-button type="primary" :loading="applicationSaving" @click="reviewApplicationFromDetail('approve')">通过</el-button>
        </template>
        <el-button v-if="applicationDetail?.canCancel && canEditApplication(applicationDetail)" :loading="applicationSaving" @click="cancelApplication(applicationDetail)">{{ cancelApplicationLabel(applicationDetail) }}</el-button><el-button v-if="applicationDetail?.canResume && canEditApplication(applicationDetail) && !(canReviseArrivalDate(applicationDetail) && (applicationDetail.profileReviewStatus === 'rejected' || isCancelledNewHireArrival(applicationDetail)))" type="primary" @click="resumeApplication(applicationDetail)">{{ (applicationDetail.recordStatus === 'draft' && applicationDetail.profileReviewStatus !== 'rejected' && applicationDetail.performanceReviewStatus !== 'rejected') || applicationDetail.sourceType === 'manual_archive_change' ? '继续编辑' : '修改后重新提交' }}</el-button>
        </template>
      </template>
    </BusinessDetailDrawer>

    <el-dialog v-model="lifecycleAction.visible" :title="lifecycleAction.kind === 'reentry' ? '选择再入职人员' : '选择离职人员'" width="min(480px, 94vw)" :close-on-click-modal="false" :show-close="!lifecycleAction.loading" :close-on-press-escape="!lifecycleAction.loading">
      <el-form label-position="top">
        <el-form-item label="员工" :error="lifecycleAction.error">
          <UserSelect v-if="lifecycleAction.visible" :key="lifecycleAction.kind" v-model="lifecycleAction.userId" :status="lifecycleAction.kind === 'reentry' ? 'resigned' : undefined" :disabled="lifecycleAction.loading" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="lifecycleAction.loading" @click="lifecycleAction.visible = false">返回</el-button>
        <el-button type="primary" :loading="lifecycleAction.loading" :disabled="!lifecycleAction.userId" @click="startLifecycleAction">{{ lifecycleAction.kind === 'reentry' ? '办理再入职' : '办理离职' }}</el-button>
      </template>
    </el-dialog>

    <DepartmentEditDrawer
      v-if="canEditOrganization"
      v-model="departmentEditDrawer.visible"
      :department="departmentEditDrawer.department"
      :departments="departments"
      :saving="departmentEditDrawer.saving"
      @save="saveDepartment"
    />

    <DepartmentCreateDrawer
      v-if="canEditOrganization"
      v-model="departmentCreateDrawer.visible"
      :parent="departmentCreateDrawer.parent"
      :departments="flattenedDepartments"
      @submitted="loadDepartments"
    />

    <EmployeeCreateDrawer
      v-if="canManageLifecycle"
      ref="employeeCreateRef"
      v-model="employeeCreateDrawerVisible"
      :departments="departments"
      :draft="employeeCreateDraft"
      :issue-context="archiveIssueContext"
      :next-available="!!nextCreateDraft"
      :initial-name="talentCreatePrefill?.name"
      :initial-phone="talentCreatePrefill?.phone"
      :initial-recruitment="talentCreatePrefill?.recruitment"
      :talent-candidate-id="talentCreatePrefill?.id"
      :talent-application-id="talentCreatePrefill?.applicationId"
      @next="openNextCreateDraft"
      @saved="afterEmployeeDraftSaved"
      @submitted="afterEmployeeSubmitted"
      @reentry="openEmployeeReentryById"
      @application="(id, loaded) => openApplication(id, undefined, true, loaded)"
      @existing="openExistingEmployeeById"
      @update:model-value="!$event && (talentCreatePrefill = null)"
    />

    <EmployeeReentryDrawer
      v-if="canManageLifecycle"
      ref="employeeReentryRef"
      v-model="employeeReentryDrawerVisible"
      :employee="employeeReentryEmployee"
      :departments="departments"
      :talent-candidate-id="reentryTalentCandidateId"
      :talent-application-id="reentryTalentApplicationId"
      @submitted="afterReentrySubmitted"
    />

    <EmploymentRecordDrawer
      v-if="canManageLifecycle"
      ref="employmentRecordRef"
      v-model="employmentRecordDrawerVisible"
      :archive="employmentRecordDrawerArchive"
      :departments="departments"
      :mode="employmentRecordDrawerMode"
      :can-edit-archive="canEditArchive"
      :resignation-draft="resignationDraft"
      :refreshing-department="refreshingResignationDepartment"
      @submitted="afterEmploymentSubmitted"
      @complete-department="completeResignationDepartment"
      @refresh-department="refreshResignationDepartment"
      @closed="afterEmploymentClosed"
    />

    <el-dialog v-model="departmentMergeDialog.visible" title="合并部门" width="520px" :close-on-click-modal="false">
      <p>将 <strong>{{ departmentMergeDialog.source?.name }}</strong> 合并到目标部门。审核通过后，人员和下级部门转入目标部门，来源部门停用，历史记录保留。</p>
      <el-select v-model="departmentMergeDialog.targetId" filterable placeholder="请选择目标部门" style="width: 100%">
        <el-option v-for="dept in flattenedDepartments.filter((item) => item.id !== departmentMergeDialog.source?.id)" :key="dept.id" :label="dept.fullPath || dept.name" :value="dept.id" />
      </el-select>
      <template #footer><el-button @click="departmentMergeDialog.visible = false">取消</el-button><el-button type="primary" :loading="departmentMergeDialog.saving" @click="confirmDepartmentMerge">提交审核</el-button></template>
    </el-dialog>

    <DepartmentAssignmentDialog v-model="assignmentDialog.visible" :members="assignmentMembers"
      :departments="departments" :initial-department-id="assignmentDialog.targetDepartmentId"
      :can-assign="canAssignMembers && assignmentMembers.length === assignmentDialog.userIds.length"
      @saved="assignmentSaved" @recheck="refreshAssignment('请核对员工当前部门和办理权限。')" />

    <div
      v-if="departmentContextMenu.visible && departmentContextMenu.department"
      class="department-context-menu"
      :style="{ left: `${departmentContextMenu.x}px`, top: `${departmentContextMenu.y}px` }"
      @click.stop
    >
      <button type="button" @click="openDepartmentEdit(departmentContextMenu.department!)">编辑</button>
      <button type="button" @click="openDepartmentCreate(departmentContextMenu.department!)">新增部门</button>
      <button type="button" @click="openDepartmentMerge(departmentContextMenu.department!)">合并到…</button>
      <button type="button" class="is-danger" @click="removeDepartment(departmentContextMenu.department!)">停用</button>
    </div>

    <EmployeeAccountSourcesDrawer v-if="canManageEmployeeAccounts" v-model="accountSourcesVisible" />
    <el-dialog v-model="personSettingsDialog.visible" title="人员设置" class="person-settings-dialog" width="min(720px, calc(100vw - 24px))" top="5vh" :close-on-click-modal="false" :before-close="closePersonSettings" :close-on-press-escape="!accountSaving && !moduleSaving && !personSettingsDialog.saving" :show-close="!accountSaving && !moduleSaving && !personSettingsDialog.saving" destroy-on-close>
      <div class="person-settings__summary">
        <span class="avatar">{{ personSettingsDialog.userName.slice(0, 1) }}</span>
        <div class="person-settings__summary-content">
          <div class="person-settings__summary-title"><strong>{{ personSettingsDialog.userName }}</strong><el-tag size="small" :type="statusTagType[personSettingsDialog.status]" effect="plain">{{ statusLabels[personSettingsDialog.status] }}</el-tag></div>
          <small>{{ personSettingsDialog.employeeNo }} · {{ personSettingsDialog.deptName }} · {{ personSettingsDialog.position }}</small>
        </div>
      </div>
      <el-alert v-if="auth.user?.loginMode === 'test'" type="warning" :closable="false" title="测试登录仅用于业务测试，不能修改人员身份、系统权限或账号设置。" />
      <el-tabs v-model="personSettingsTab" class="person-settings__tabs" :before-leave="() => !accountSaving && !moduleSaving && !personSettingsDialog.saving">
        <el-tab-pane v-if="canManageEmployeeAccounts" label="员工账号" name="account">
          <EmployeeAccountPanel v-if="personSettingsDialog.accountAccessState && personSettingsDialog.originalSysRole !== 'system_admin'" :user-id="personSettingsDialog.userId" :user-name="personSettingsDialog.userName" @changed="loadUsers" @busy="accountSaving = $event" @dirty="accountFormDirty = $event" />
          <p v-else class="dialog-tip">独立应急账号通过专用流程维护，不在员工账号流程中开通、暂停或重置。</p>
        </el-tab-pane>
        <el-tab-pane v-if="isSystemAdmin && auth.user?.loginMode === 'formal'" label="模块权限" name="permissions">
          <ModulePermissionsPanel v-if="personSettingsDialog.visible" :key="personSettingsDialog.userId" :user-id="personSettingsDialog.userId" @dirty="moduleFormDirty = $event" @busy="moduleSaving = $event" @changed="loadUsers" />
        </el-tab-pane>
        <el-tab-pane v-if="!accountManagementOnly && auth.user?.loginMode === 'formal'" label="绩效关系" name="performance">
          <el-form label-position="top" class="person-settings__form" :disabled="personSettingsDialog.saving || accountSaving">
        <el-form-item>
          <template #label>
            <span class="person-settings__label">
              绩效直属上级
              <el-tag size="small" :type="selectedManagerRelationChanged ? 'warning' : 'info'">{{ selectedManagerRelationChanged ? '未保存' : '当前关系' }}</el-tag>
              <el-tooltip placement="top">
                <template #content>
                  <div class="person-settings__tooltip-content">
                    <div class="person-settings__tooltip-line"><strong>作用：</strong>用于目标审核、主管评分和待办归属。</div>
                    <div class="person-settings__tooltip-line"><strong>区别：</strong>与花名册“直属主管”相互独立。</div>
                    <div class="person-settings__tooltip-line"><strong>生效：</strong>提交后立即更新；已启动考核任务仍使用原来的关系。</div>
                    <div class="person-settings__tooltip-line"><strong>权限：</strong>不改变岗位或系统权限。</div>
                  </div>
                </template>
                <button type="button" class="person-settings__help" aria-label="绩效直属上级说明">
                  <el-icon><QuestionFilled /></el-icon>
                </button>
              </el-tooltip>
            </span>
          </template>
          <UserSelect
            v-model="personSettingsDialog.directManagerId"
            placeholder="搜索姓名或工号选择绩效直属上级"
            :disabled-ids="[personSettingsDialog.userId]"
          />
        </el-form-item>
        <el-form-item>
          <template #label>
            <span class="person-settings__label">
              当前业务职责
              <el-tooltip placement="top">
                <template #content>
                  <div class="person-settings__tooltip-content">
                    <div class="person-settings__tooltip-line"><strong>人员身份：</strong>员工是基础人员身份，不会额外赋权。</div>
                    <div class="person-settings__tooltip-line"><strong>业务职责：</strong>根据组织关系和当前业务记录自动计算；这里只显示职责标签，具体工作和待办在工作台查看。</div>
                  </div>
                </template>
                <button type="button" class="person-settings__help" aria-label="业务职责说明">
                  <el-icon><QuestionFilled /></el-icon>
                </button>
              </el-tooltip>
            </span>
          </template>
          <div class="person-settings__readonly">
            <div v-if="personSettingsDialog.businessIdentities.length" class="business-identity-tags">
              <el-tag
                v-for="identity in personSettingsDialog.businessIdentities"
                :key="identity.type"
                size="small"
                effect="plain"
              >
                {{ businessIdentityText(identity) }}
              </el-tag>
            </div>
            <span v-else>无额外业务职责</span>
          </div>
        </el-form-item>
          </el-form>
          <p class="person-settings__hint">保存后更新当前关系；已启动考核任务仍使用原来的评价关系。</p>
        </el-tab-pane>
      </el-tabs>
      <details v-if="isSystemAdmin && auth.user?.loginMode === 'formal'" class="person-settings__advanced">
        <summary>高级设置：系统管理员身份</summary>
        <p class="person-settings__hint">仅管理系统管理员身份，业务操作仍按模块授权。当前身份：{{ roleLabels[personSettingsDialog.originalSysRole] }}。</p>
        <p v-if="['hr', 'hr_user'].includes(personSettingsDialog.originalSysRole)" class="person-settings__hint">原 HR 身份将按迁移对照转为标准员工，既有有效能力转为显式模块授权。</p>
        <el-checkbox :model-value="personSettingsDialog.sysRole === 'system_admin'" :disabled="accountSaving || moduleSaving || personSettingsDialog.saving" @change="personSettingsDialog.sysRole = $event === true ? 'system_admin' : 'employee'">系统管理员</el-checkbox>
        <el-button size="small" :disabled="accountSaving || moduleSaving || !personPermissionsDirty" :loading="personSettingsDialog.saving" @click="confirmPersonSettings">保存系统管理员身份</el-button>
      </details>
      <p v-if="personSettingsError" class="person-settings__error" role="alert">{{ personSettingsError }}</p>
      <template #footer>
        <div class="person-settings__footer">
          <span class="person-settings__draft" aria-live="polite">{{ personSettingsDirtyLabels.length ? `未保存：${personSettingsDirtyLabels.join('、')}` : '当前无未保存修改' }}</span>
          <div class="person-settings__footer-actions">
            <el-button :disabled="accountSaving || moduleSaving || personSettingsDialog.saving" @click="closePersonSettings()">关闭</el-button>

            <el-button v-if="personSettingsTab === 'performance' && !accountManagementOnly && auth.user?.loginMode === 'formal'" type="primary" :disabled="accountSaving || !selectedManagerRelationChanged" :loading="personSettingsDialog.saving" @click="savePersonPerformance">保存绩效关系</el-button>
          </div>
        </div>
      </template>
    </el-dialog>

    <el-dialog v-model="leaderDialog.visible" title="设置部门负责人" width="480px" :close-on-click-modal="false" destroy-on-close>
      <p class="dialog-tip">部门负责人负责本部门管理和绩效复核，也是下级部门分管领导的默认来源。</p>
      <UserSelect v-model="leaderDialog.leaderId" placeholder="搜索姓名或工号，留空则清空部门负责人" />
      <template #footer>
        <el-button @click="leaderDialog.visible = false">取消</el-button>
        <el-button type="primary" @click="confirmLeader">确认</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="approverDialog.visible" title="设置分管领导" width="480px" :close-on-click-modal="false" destroy-on-close>
      <p class="dialog-tip">绩效新周期优先采用本部门明确设置的审批人，未设置时向上查找。实际审批人员以发起前检查为准，已启动周期保留原审批关系。</p>
      <UserSelect v-model="approverDialog.approverId" placeholder="搜索姓名或工号，留空则恢复自动匹配" />
      <template #footer>
        <el-button @click="approverDialog.visible = false">取消</el-button>
        <el-button type="primary" @click="confirmApprover">确认</el-button>
      </template>
    </el-dialog>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.maintenance-hint { display: block; width: 100%; color: var(--el-color-warning); font-size: 12px; font-weight: normal; line-height: 1.5; }
.archive-query-error {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  color: var(--el-color-danger);
}

.contract-history-toggle {
  padding: 10px 0;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.employee-archive__contract-head strong { overflow-wrap: anywhere; }
.contract-section-heading { flex-wrap: wrap; gap: 10px; }
.contract-section-heading p { color: #667085; font-size: 13px; margin: 5px 0; }
.contract-business-actions, .contract-row-actions { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; }
.contract-business-actions :deep(.el-button), .contract-row-actions :deep(.el-button) { margin-left: 0; }
.contract-group-count { color: #667085; font-size: 12px; font-weight: 400; }
.contract-quick-facts { display: flex; flex-wrap: wrap; gap: 6px 20px; margin: 8px 0; font-size: 13px; color: #667085; overflow-wrap: anywhere; }
.contract-advisory { margin: 6px 0; font-size: 12px; color: #8a6116; line-height: 1.5; }
.contract-term-label { color: #667085; font-size: 12px; }
.contract-expanded-detail { border-top: 1px solid #edf0f5; margin-top: 12px; padding-top: 12px; }

.archive-issue-context { position: sticky; top: 0; z-index: 4; max-height: 150px; overflow-y: auto; display: grid; gap: 5px; padding: 12px 14px; background: var(--el-color-warning-light-9); border-left: 3px solid var(--el-color-warning); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.archive-issue-context small { color: var(--el-text-color-secondary); }
.archive-footer-state { display: flex; align-items: center; gap: 12px; margin-right: auto; align-self: center; color: var(--el-text-color-secondary); font-size: 12px; }
.archive-pending-record { display: flex; align-items: baseline; flex-wrap: wrap; gap: 12px; margin: 12px 0; color: var(--el-text-color-regular); font-size: 13px; }
@media (max-width: 768px) { .archive-footer-state { flex-basis: 100%; } }
.archive-edit-footer { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.archive-edit-footer :deep(.el-button + .el-button) { margin-left: 0; }

.person-settings__role-tip { width: 100%; margin: 4px 0 0; }
.user-manage-view :deep(.pending-review-workspace) { margin-top: 0; padding: 0; border: 0; border-radius: 0; }
@media (min-width: 769px) {
  .user-manage-view :deep(.pending-review-workspace) {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
  }
}
.application-detail-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.approved-summary { margin: 18px 0 12px; cursor: pointer; color: var(--el-color-primary); font-weight: 600; }
.application-detail-summary > span { color: var(--el-text-color-secondary); font-size: 13px; }
.application-detail-summary strong span { color: var(--el-text-color-regular); font-weight: 600; }
.page-title__actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.archive-edit-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.employee-archive__facts .el-input,
.employee-archive__facts .el-select {
  margin-top: 5px;
}

:global(.employee-archive-drawer) {
  max-width: 100%;
}

:global(.employee-archive-drawer .el-drawer__body) {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.employee-archive {
  min-height: 240px;
}

.employee-archive__hero {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 4px 0 20px;
  border-bottom: 1px solid #e8edf5;
}

.employee-archive__hero .avatar {
  width: 52px;
  height: 52px;
  font-size: 20px;
}

.employee-archive__name {
  display: flex;
  align-items: center;
  gap: 10px;
}

.employee-archive__name h3,
.employee-archive__hero p {
  margin: 0;
}

.employee-archive__hero p {
  margin-top: 6px;
  color: #6f7b91;
}

.department-context-menu {
  position: fixed;
  z-index: 5000;
  display: grid;
  min-width: 150px;
  padding: 6px;
  border: 1px solid #e5eaf2;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 12px 32px rgb(16 24 40 / 18%);
}

.department-context-menu button {
  border: 0;
  border-radius: 7px;
  padding: 9px 12px;
  background: transparent;
  color: #344054;
  text-align: left;
  cursor: pointer;
}

.department-context-menu button:hover { background: #f2f4f7; }
.department-context-menu button.is-danger { color: #d92d20; }

.unassigned-node {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: calc(100% - 16px);
  margin: 4px 8px 8px;
  border: 0;
  border-radius: 8px;
  padding: 9px 10px;
  background: #fff7ed;
  color: #9a3412;
  cursor: pointer;
}

.unassigned-node.active { background: #ffedd5; box-shadow: inset 0 0 0 1px #fdba74; }
.unassigned-node small { color: #c2410c; }

.contract-material-links { display: grid; justify-items: start; gap: 2px; }
.contract-material-links .el-button { max-width: 100%; margin-left: 0; }

.employee-archive__global-actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}

.employee-archive__section {
  padding: 22px 0;
  border-bottom: 1px solid #e8edf5;
}

.employee-archive__section:last-child {
  border-bottom: 0;
}

.archive-secondary > summary { cursor: pointer; display: list-item; list-style-position: inside; }
.archive-secondary > summary > div { display: inline-block; vertical-align: top; }
.archive-secondary:not([open]) > summary { margin-bottom: 0; }

.employee-archive__section .section-head {
  margin-bottom: 14px;
}

.employee-archive__facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px 18px;
}

.employee-archive__facts > div {
  min-width: 0;
  padding: 8px 0;
  border-bottom: 1px solid #eef1f5;
}

.employee-archive__facts span,
.employee-archive__facts strong {
  display: block;
}

.employee-archive__facts span {
  color: #8791a4;
  font-size: 12px;
}

.employee-archive__facts strong {
  margin-top: 5px;
  overflow-wrap: anywhere;
  color: #2d3850;
}

.employee-archive__facts small {
  display: block;
  margin-top: 4px;
  color: #8791a4;
  font-size: 12px;
}

.employee-archive__facts .span-2 {
  grid-column: span 2;
}

.employee-archive__contract-card {
  padding: 16px;
  margin-top: 14px;
  border: 1px solid #dfe5ee;
  border-radius: 12px;
  background: #f8fafc;
}

.employee-archive__contract-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.employee-archive__contract-materials {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin-top: 14px;
}

.employee-archive__contract-materials > div {
  display: grid;
  gap: 10px;
  padding: 14px;
  border: 1px dashed #cfd7e6;
  border-radius: 10px;
  background: #fff;
}

.employee-archive__identity {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  color: #667289;
}

.view-switch {
  display: inline-flex;
  gap: 6px;
  padding: 4px;
  margin: 18px 0;
  background: #f3f6fb;
  border: 1px solid #e5eaf4;
  border-radius: 8px;
}

.view-switch button {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #5f6b82;
  font-weight: 600;
  cursor: pointer;
}

.view-switch button.active {
  color: #2f63ff;
  background: #fff;
  box-shadow: 0 4px 12px rgba(42, 77, 158, 0.1);
}

.user-manage-view {
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.user-manage-view :deep(.chart-card),
.user-manage-view :deep(.chart-card__body) {
  min-height: 0;
}

.user-manage-view :deep(.chart-card__body) {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.view-switch {
  flex: 0 0 auto;
}

.issue-dot {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: #ff4d4f;
  color: #fff;
  font-size: 12px;
  line-height: 18px;
}

.org-layout {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: grid;
  grid-template-columns: minmax(260px, 320px) minmax(0, 1fr);
  gap: 18px;
}

.org-tree-panel,
.org-detail,
.checks-view {
  border: 1px solid #e8edf5;
  border-radius: 8px;
  background: #fff;
}

.org-tree-panel {
  padding: 14px;
  min-height: 0;
}

.org-tree-panel,
.org-detail {
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  -webkit-overflow-scrolling: touch;
}

.panel-head,
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.panel-head span,
.section-head span {
  color: #8a94a6;
  font-size: 12px;
}

.dept-node {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  width: 100%;
  gap: 8px;
  padding: 4px 8px 4px 0;
}

:deep(.el-tree-node__content) {
  align-items: flex-start;
  min-height: 38px;
  height: auto;
  padding: 2px 0;
}

:deep(.el-tree-node__expand-icon) {
  margin-top: 7px;
}

.dept-node__content {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 4px;
}

.dept-node__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: normal;
  line-height: 1.4;
  word-break: break-word;
}

.dept-node__badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.dept-node__badge {
  display: inline-flex;
  align-items: center;
  min-height: 18px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}

.dept-node__badge.is-danger {
  background: #fff1f1;
  color: #df4d4d;
}

.dept-node__badge.is-warning {
  background: #fff6e7;
  color: #c98008;
}

.dept-node__badge.is-info {
  background: #eef3ff;
  color: #5572ef;
}

.dept-node__meta {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  flex-shrink: 0;
  padding-top: 2px;
}

.dept-node em {
  min-width: 24px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #eef3ff;
  color: #5a72e8;
  font-style: normal;
  font-size: 12px;
  text-align: center;
}

.dept-node__issue-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: 999px;
  background: #fff1f1;
  color: #df4d4d;
  font-size: 11px;
  font-weight: 700;
}

.org-detail {
  padding: 18px;
}

.dept-summary {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

.dept-summary__side {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  min-width: 0;
}

.dept-summary__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.dept-path {
  max-width: 460px;
  padding: 6px 10px;
  overflow: hidden;
  color: #66738c;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid #e6ecf7;
  border-radius: 6px;
  background: #fbfcff;
}

.eyebrow {
  color: #7d8aa4;
  font-size: 12px;
}

.dept-summary h3,
.checks-summary h3,
.section-head h3 {
  margin: 4px 0;
  color: #172033;
  font-size: 18px;
}

.dept-summary__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.dept-summary__chip {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}

.dept-summary__chip.is-danger {
  background: #fff1f1;
  color: #df4d4d;
}

.dept-summary__chip.is-warning {
  background: #fff6e7;
  color: #c98008;
}

.dept-summary__chip.is-info {
  background: #eef3ff;
  color: #5572ef;
}

.dept-summary p,
.checks-summary p {
  margin: 0;
  color: #7b8497;
  font-size: 13px;
}

.relation-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  overflow: hidden;
  margin-bottom: 14px;
  border: 1px solid #e8edf5;
  border-radius: 8px;
  background: #fbfcff;
}

.relation-card {
  padding: 14px;
  border-right: 1px solid #e8edf5;
}

.relation-card:last-child {
  border-right: 0;
}

.relation-card__label,
.relation-card small {
  display: block;
  color: #8993a6;
  font-size: 12px;
}

.relation-card__label {
  font-weight: 600;
}

.relation-card strong {
  display: block;
  margin: 8px 0 4px;
  color: #1f2a44;
  font-size: 18px;
}

.light-filter {
  display: grid;
  /* 员工档案视图有 6 个子项（搜索/部门/系统权限/查询/重置/导出），列数不足会导致导出按钮换行拉伸 */
  grid-template-columns: minmax(260px, 1.5fr) minmax(180px, 1fr) minmax(160px, 1fr) auto auto auto;
  gap: 12px;
  align-items: center;
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.light-filter--with-accounts { grid-template-columns: minmax(220px, 1.5fr) repeat(3, minmax(140px, 1fr)) auto auto auto; }
.light-filter--accounts-only { grid-template-columns: minmax(220px, 1fr) minmax(160px, 240px) auto auto; }

.archive-tasks-context { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 12px; }
.archive-tasks-context h2 { margin: 0 0 6px; font-size: 16px; }
.archive-tasks-context p, .history-records__note { margin: 0 0 10px; color: var(--el-text-color-secondary); font-size: 13px; line-height: 1.6; }
.employee-history-tabs { margin-top: 0; }

.directory-view {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
}

.application-items { padding: 12px 28px; }
.application-item { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 8px 0; }
.application-number { display: block; margin-top: 4px; color: #98a2b3; }
.number-history { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; }
.archive-section-tabs { position: sticky; top: -20px; z-index: 2; background: white; padding-top: 10px; }

.employee-category-tabs {
  display: flex;
  flex: 0 0 auto;
  gap: 20px;
  padding: 0 8px;
  overflow-x: auto;
  border-bottom: 1px solid #e7ecf4;
  scrollbar-width: none;
}

.employee-category-tabs::-webkit-scrollbar {
  display: none;
}

.employee-category-tabs button {
  position: relative;
  flex: 0 0 auto;
  height: 42px;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: #667085;
  font: inherit;
  cursor: pointer;
}

.employee-category-tabs button::after {
  position: absolute;
  right: 4px;
  bottom: -1px;
  left: 4px;
  height: 2px;
  border-radius: 2px;
  background: transparent;
  content: '';
}

.employee-category-tabs button:hover,
.employee-category-tabs button.active {
  color: var(--el-color-primary);
}

.employee-category-tabs button.active {
  font-weight: 600;
}

.employee-category-tabs button.active::after {
  background: var(--el-color-primary);
}

.draft-workspace {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
}

.draft-cell {
  display: flex;
  align-items: flex-start;
  flex-direction: column;
  gap: 4px;
  line-height: 1.4;
}

.draft-cell strong {
  overflow-wrap: anywhere;
}

.draft-cell small {
  color: var(--el-text-color-secondary);
}

.directory-table-region {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.directory-table-region :deep(.el-table) {
  height: 100%;
}

.person-cell {
  display: flex;
  align-items: center;
  gap: 10px;
}

.avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: #edf3ff;
  color: #4168e8;
  font-weight: 700;
}

.person-cell strong,
.person-cell small {
  display: block;
}

.roster-person-cell .avatar {
  flex: 0 0 32px;
}

.roster-person-details {
  min-width: 0;
  overflow-wrap: anywhere;
}

.roster-person-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
}

.roster-person-heading .el-tag {
  flex: 0 0 auto;
}

.archive-warning-marker {
  height: 22px;
  padding: 0 6px;
}

.archive-warning-list {
  margin: 0 0 8px;
  padding-left: 18px;
  overflow-wrap: anywhere;
}

.archive-warning-list li + li {
  margin-top: 5px;
}

.business-identity-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.muted-text {
  color: #98a1b3;
  font-size: 12px;
}

.person-cell small {
  margin-top: 2px;
  color: #8a94a6;
}

.person-cell .historical-match {
  color: #b54708;
}

.table-pagination {
  flex: 0 0 auto;
  justify-content: flex-end;
  margin-top: 16px;
}

.checks-view {
  padding: 16px;
}

.checks-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 14px;
  margin-bottom: 12px;
  border-bottom: 1px solid #eef2f7;
}

.checks-summary strong {
  font-size: 28px;
  color: #ff7d00;
}

.checks-filter {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}

.checks-filter__label {
  color: #6f7b91;
  font-size: 13px;
  font-weight: 600;
}

.checks-overview {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}

.checks-stat {
  appearance: none;
  text-align: left;
  cursor: pointer;
  padding: 14px 16px;
  border: 1px solid #e8edf5;
  border-radius: 10px;
  background: #fbfcff;
}

.checks-stat span,
.checks-stat small {
  display: block;
}

.checks-stat span {
  color: #7b8497;
  font-size: 12px;
}

.checks-stat strong {
  display: block;
  margin: 8px 0 6px;
  color: #1f2a44;
  font-size: 28px;
  line-height: 1;
}

.checks-stat small {
  color: #98a1b3;
  font-size: 12px;
  line-height: 1.5;
}

.checks-stat.is-danger {
  border-color: #ffd6d6;
  background: #fff8f8;
}

.checks-stat.is-danger strong {
  color: #e24d4d;
}

.checks-stat.is-warning {
  border-color: #ffe4b3;
  background: #fffbf4;
}

.checks-stat.is-warning strong {
  color: #d38a0a;
}

.checks-stat.is-info strong {
  color: #4d6fff;
}

.checks-stat:hover {
  box-shadow: 0 10px 24px rgba(47, 99, 255, 0.08);
  transform: translateY(-1px);
}

.checks-groups {
  display: grid;
  gap: 16px;
}

.checks-group {
  padding: 14px;
  border: 1px solid #e8edf5;
  border-radius: 10px;
  background: #fff;
}

.checks-group__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.checks-group__head strong {
  color: #1f2a44;
  font-size: 15px;
}

.checks-group__head p {
  margin: 4px 0 0;
  color: #7b8497;
  font-size: 13px;
}

.issue-list {
  display: grid;
  gap: 10px;
}

.issue-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid #e8edf5;
  border-radius: 8px;
  background: #fff;
  width: 100%;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.2s ease, box-shadow 0.2s ease, transform 0.2s ease;
}

.issue-item:hover {
  border-color: #cdd9f5;
  box-shadow: 0 8px 20px rgba(47, 99, 255, 0.08);
  transform: translateY(-1px);
}

.issue-item:focus-visible {
  outline: 2px solid #2f63ff;
  outline-offset: 2px;
}

.issue-item.is-danger {
  border-color: #ffd6d6;
  background: #fffafa;
}

.issue-item.is-warning {
  border-color: #ffe7ba;
  background: #fffdf7;
}

.issue-item strong {
  color: #26324b;
}

.issue-item p {
  margin: 4px 0 0;
  color: #7b8497;
  font-size: 13px;
}

.dialog-tip {
  margin: 0 0 16px;
  color: #606b80;
}

.person-settings__summary {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-bottom: 16px;
  border-bottom: 1px solid #edf1f7;
}

.person-settings__summary-content {
  flex: 1;
  min-width: 0;
}

.person-settings__summary-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.person-settings__summary strong,
.person-settings__summary-content > small {
  display: block;
}

.person-settings__summary-content > small {
  margin-top: 4px;
  color: var(--el-text-color-secondary);
}

.person-settings__help {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: #98a2b3;
  cursor: help;
}

.person-settings__help:hover,
.person-settings__help:focus-visible {
  color: #2f63ff;
  background: #eef3ff;
  outline: none;
}

.person-settings__tooltip-content {
  display: grid;
  gap: 6px;
  max-width: 340px;
}

.person-settings__tooltip-line {
  line-height: 1.55;
}

.person-settings__tooltip-line strong {
  color: #fff;
}

.person-settings__label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.person-settings__form { margin-top: 12px; }
.person-settings__advanced { margin-top: 12px; border-top: 1px solid var(--el-border-color-light); padding-top: 12px; }
.person-settings__advanced summary { cursor: pointer; font-size: 13px; padding: 6px 0; }
.person-settings__advanced .el-button { margin: 8px 0 0 12px; }
:global(.person-settings-dialog) { display: flex; flex-direction: column; max-height: 90dvh; }
:global(.person-settings-dialog .el-dialog__body) { min-height: 0; overflow-y: auto; }
.person-settings__tabs { margin-top: 12px; }
.person-settings__hint { margin: 6px 0 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
.person-settings__capability-group { width: 100%; margin-bottom: 12px; }
.person-settings__capability-group h4 { margin: 0 0 4px; font-size: 13px; font-weight: 500; }
.person-settings__capability-group .hr-capability-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.person-settings__capability-group :deep(.el-checkbox) { margin-right: 0; height: auto; min-height: 32px; white-space: normal; }
.person-settings__capability-group :deep(.el-checkbox__label) { white-space: normal; }
.person-settings__footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.person-settings__footer-actions { display: flex; gap: 8px; }
.person-settings__footer-actions .el-button { margin-left: 0; }
.person-settings__draft { color: var(--el-text-color-secondary); font-size: 12px; text-align: left; }
.person-settings__error { color: var(--el-color-danger); font-size: 13px; margin: 8px 0 0; }
@media (max-width: 600px) {
  .person-settings__capability-group .hr-capability-options { grid-template-columns: 1fr; }
  .person-settings__footer-actions { margin-left: auto; }
  .person-settings__footer-actions .el-button { min-height: 44px; }
}

.person-settings__readonly {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 32px;
  color: #344054;
}

.roster-workspace-switch {
  display: inline-flex;
  align-self: flex-start;
  gap: 4px;
  padding: 4px;
  border: 1px solid #e1e7f0;
  border-radius: 10px;
  background: #f5f7fb;
}

.roster-workspace-switch button {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 8px 14px;
  border: 0;
  border-radius: 7px;
  color: #657188;
  background: transparent;
  cursor: pointer;
}

.roster-workspace-switch button.active {
  color: var(--el-color-primary);
  background: #fff;
  box-shadow: 0 2px 8px rgb(42 63 112 / 10%);
  font-weight: 600;
}

.roster-workspace-switch button span {
  min-width: 20px;
  padding: 1px 6px;
  border-radius: 999px;
  color: #fff;
  background: #ff5d68;
  font-size: 12px;
  text-align: center;
}

.review-workspace {
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr) auto;
  gap: 12px;
  min-height: 0;
  flex: 1;
}

.review-toolbar,
.review-batchbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.review-toolbar {
  padding: 14px 16px;
  border: 1px solid #e5eaf2;
  border-radius: 12px;
  background: #fff;
}

.review-toolbar strong,
.review-toolbar small {
  display: block;
}

.review-toolbar small {
  margin-top: 5px;
  color: #8993a6;
}

.review-toolbar__filters {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) 120px auto;
  gap: 10px;
  min-width: min(520px, 52%);
}

.review-batchbar {
  justify-content: flex-start;
  padding: 10px 14px;
  border: 1px solid #ccd6ff;
  border-radius: 10px;
  color: #4054a8;
  background: #f0f3ff;
}

.review-batchbar small {
  flex: 1;
  color: #76819a;
}

.review-table-region {
  min-height: 0;
  overflow: hidden;
  border: 1px solid #e5eaf2;
  border-radius: 12px;
}

.review-ready {
  color: #2f9e68;
  font-size: 13px;
}

@media (max-width: 1200px) {
  .org-layout {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(220px, 36%) minmax(0, 1fr);
  }

  .org-tree-panel {
    min-height: auto;
  }

  .relation-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .relation-card:nth-child(2) {
    border-right: 0;
  }

  .relation-card:nth-child(-n + 2) {
    border-bottom: 1px solid #e8edf5;
  }

  .light-filter {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .checks-overview {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 768px) {

  .user-manage-view {
    height: auto;
    overflow: visible;
  }

  .user-manage-view :deep(.chart-card__body) {
    display: block;
    overflow: visible;
  }

  .org-layout {
    display: grid;
    grid-template-rows: none;
    min-height: auto;
    overflow: visible;
  }

  .directory-view {
    display: block;
    overflow: visible;
  }

  .draft-workspace {
    display: block;
  }

  .review-workspace {
    display: block;
  }

  .review-toolbar,
  .review-batchbar {
    align-items: stretch;
    flex-direction: column;
  }

  .review-toolbar__filters {
    grid-template-columns: 1fr;
    min-width: 0;
  }

  .review-table-region {
    min-height: 520px;
    margin: 12px 0;
    overflow: auto;
  }

  .directory-table-region {
    overflow: visible;
  }

  .directory-table-region :deep(.el-table) {
    height: auto;
  }

  .org-tree-panel,
  .org-detail {
    overflow: visible;
    scrollbar-gutter: auto;
  }

  .dept-summary {
    flex-direction: column;
  }

  .page-title__actions {
    width: 100%;
  }

  .page-title__actions .el-button {
    flex: 1;
  }

  .employee-archive__facts {
    grid-template-columns: 1fr;
  }

  .employee-archive__facts .span-2 {
    grid-column: auto;
  }


  .employee-archive__contract-materials {
    grid-template-columns: 1fr;
  }

  .employee-archive__hero {
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .employee-archive__global-actions {
    width: 100%;
    margin-left: 0;
  }

  .employee-archive__global-actions .el-button {
    flex: 1;
  }

  .dept-summary__side {
    justify-content: flex-start;
    width: 100%;
  }

  .dept-path {
    max-width: 100%;
  }

  .view-switch {
    display: grid;
    grid-template-columns: 1fr;
    width: 100%;
  }

  .relation-grid,
  .light-filter {
    grid-template-columns: 1fr;
  }

  .relation-card,
  .relation-card:nth-child(2) {
    border-right: 0;
    border-bottom: 1px solid #e8edf5;
  }

  .relation-card:last-child {
    border-bottom: 0;
  }
}
</style>
