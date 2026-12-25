import http from './http';
import type { AxiosResponse } from 'axios';

export type EmployeeRosterImportMode = 'full' | 'incremental';

export interface EmployeeRosterPreviewSummary {
  totalRows: number;
  createCount: number;
  updateCount: number;
  blockingErrorCount: number;
  warningCount: number;
  missingFromFullRosterCount: number;
  desiredDepartmentCount: number;
}

export interface EmployeeRosterPreviewResult {
  batchId: string;
  canConfirm: boolean;
  summary: EmployeeRosterPreviewSummary;
}

export interface EmployeeRosterConfirmResult {
  batchId: string;
  status: 'pending_review' | 'completed';
  submitted: number;
}

export type EmployeeReviewStatus = 'not_required' | 'pending' | 'applying' | 'approved' | 'rejected' | 'cancelled';
export type EmployeeReviewScope = 'profile' | 'performance';

export interface EmployeeArchiveEvent {
  id: string;
  entityId?: string;
  action: string;
  createdAt: string;
  user?: { id?: string; name: string } | null;
  oldValue?: Record<string, any> | null;
  newValue?: Record<string, any> | null;
  changedFields?: string[];
}

export interface EmployeeReviewRevision {
  version: number;
  proposedValue: Record<string, any>;
  baseValue?: Record<string, any>;
  changedFields?: string[];
  sourceRequestId?: string;
  action?: string;
}

export interface EmployeeArchiveIssue {
  details?: Array<{ title: string; records: string; reason: string; suggestion: string }>;
  origin?: 'current' | 'import';
  canExplain?: boolean;
  contractIds?: string[];
  exemptionVersion?: number;
  fields?: string[];
  id: string;
  requestId: string;
  employeeId: string | null;
  field: string;
  kind: 'conflict' | 'identity' | 'missing' | 'invalid_date' | 'review';
  message: string;
  reason: string;
  source: { sheetName?: string; rowNumber?: number; cell?: string; value: string | null };
  current: { value: string | null };
  status: 'open';
  canConfirmCurrent: boolean;
  confirmBlockedReason?: string;
  fingerprint: string;
  maintenance: { employeeId?: string; requestId: string; draft: boolean };
}

export interface EmployeeArchiveIssueExemption {
  issueId: string; fingerprint: string; version: number; message: string; field: string;
  currentValue?: string | null; reason?: string | null; isExempt: boolean; noLongerApplies: boolean; contractIds?: string[];
}

export interface EmployeeDataReview {
  reviewOutcome?: 'approved' | 'pending' | 'not_required';
  id: string;
  userId: string | null;
  employeeNo: string | null;
  employeeName: string;
  sourceType: string;
  profileReviewStatus: EmployeeReviewStatus;
  performanceReviewStatus: EmployeeReviewStatus;
  validationErrors: string[];
  validationWarnings?: Array<string | { field: string; message: string }>;
  archiveIssueCount?: number;
  baseValue: Record<string, any>;
  proposedValue: Record<string, any>;
  createdBy?: { id: string; name: string; sysRole: string };
  profileReviewedBy?: { id: string; name: string } | null;
  performanceReviewedBy?: { id: string; name: string } | null;
  rejectedReason?: string | null;
  profileReviewedAt?: string | null;
  performanceReviewedAt?: string | null;
  appliedAt?: string | null;
  cancelledAt?: string | null;
  createdAt: string;
  updatedAt: string;
  recordStatus?: 'draft' | 'submitted' | 'cancelled' | 'archived';
  archivedAt?: string | null;
  intakeType?: 'new_hire' | 'reentry' | null;
  onboardingStatus?: 'draft' | 'submitted' | 'pending_entry' | 'effective' | 'cancelled' | null;
  requiresArrivalConfirmation?: boolean;
  arrivalDate?: string | null;
  arrivalConfirmedAt?: string | null;
  arrivalConfirmedById?: string | null;
  talentCandidateId?: string | null;
  talentApplicationId?: string | null;
  talentCandidate?: { id: string; name: string; deletedAt: string | null } | null;
  requestVersion?: number;
  changedFields?: string[];
  revisionHistory?: EmployeeReviewRevision[];
  reopenBlock?: { message: string; requestId?: string };
  canResume?: boolean;
  canCancel?: boolean;
  user?: { id: string; name: string; employeeNo: string | null; status: string; archivedAt?: string | null; dept?: { name: string } | null; position?: string | null } | null;
  events?: EmployeeArchiveEvent[];
}

export interface EmployeeIdentityCandidate {
  id: string;
  maskedName: string;
  currentEmployeeNo: string | null;
  matchedHistoricalEmployeeNo: string | null;
  status: 'active' | 'probation' | 'pending_entry' | 'resigned';
  archived: boolean;
  departmentName: string | null;
  matchBasis: 'id_number' | 'phone';
  requestId?: string;
  nextAction: 'reentry' | 'view_profile' | 'edit_profile' | 'view_onboarding' | 'confirm_phone' | 'view_application';
}

export type EmployeeOnboardingResult = Omit<EmployeeDataReview, 'sourceType' | 'baseValue' | 'validationErrors'>;

export interface EmployeeIdentityLookupResult {
  outcome: 'none' | 'phone_candidates' | 'identity_match' | 'conflict';
  candidates: EmployeeIdentityCandidate[];
}

export interface EmployeeCreatePayload {
  plannedRegularDateMode?: 'auto' | 'manual';
  talentCandidateId?: string;
  talentApplicationId?: string;
  draftId?: string;
  expectedVersion?: number;
  name: string;
  phone?: string | null;
  idNumber?: string | null;
  phoneDuplicateAcknowledged?: boolean;
  company?: string | null;
  deptId: string;
  positionId?: string | null;
  entryDate: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  employmentType: string;
  employeeStatus: string;
  rosterManagerId?: string | null;
  performanceManagerId?: string | null;
  employee: Record<string, unknown>;
  profile: Record<string, unknown>;
  contracts: Record<string, unknown>[];
  performance: Record<string, unknown>;
}

export type EmployeeCreateDraftPayload = Omit<Partial<EmployeeCreatePayload>, 'company' | 'employmentType' | 'employeeStatus'> & {
  plannedRegularDateMode?: 'auto' | 'manual';
  company?: string | null;
  employmentType?: string | null;
  employeeStatus?: string | null;
  draftStep?: number;
  completedSteps?: number[];
  saveMode?: 'auto' | 'manual';
  draftLayoutVersion?: number;
};

export interface EmployeeReentryBody {
  plannedRegularDateMode?: 'auto' | 'manual';
  talentCandidateId?: string;
  talentApplicationId?: string;
  contractSubjectId?: string | null;
  companyText?: string | null;
  company?: string | null;
  deptId?: string | null;
  positionId?: string | null;
  position?: string | null;
  jobFamily?: string | null;
  jobFamilyId?: string | null;
  rosterManagerId?: string | null;
  performanceManagerId?: string | null;
  effectiveDate: string;
  effectiveTo?: string | null;
  employeeStatus: 'active' | 'probation';
  employmentType: string;
  plannedRegularDate?: string | null;
  probationMonths?: number | null;
  contractReferences?: Array<{ kind: string; reference: string }>;
}

export interface EmployeeDataReviewPage {
  total: number;
  page: number;
  pageSize: number;
  items: EmployeeDataReview[];
}

export type EmployeeDraftPage = EmployeeDataReviewPage;

export interface EmployeeReviewBatchResult {
  succeeded: Array<{ requestId: string; scopes: EmployeeReviewScope[] }>;
  failed: Array<{ requestId: string; reason: string }>;
}

export interface EmployeeRosterImportRow {
  rowNumber: number;
  action: 'create' | 'update' | 'blocked' | 'possible_resignation';
  normalizedValue: {
    name?: string | null;
    employeeNo?: string | null;
    employee?: {
      name?: string | null;
      employeeNo?: string | null;
      companyText?: string | null;
      departmentPath?: string[];
    };
  };
  errors: string[];
  warnings: string[];
}

export interface EmployeeRosterImportBatch {
  id: string;
  status: string;
  rows: EmployeeRosterImportRow[];
}

export interface EmployeeArchive {
  cancelledOnboardingId?: string;
  firstHireArrivalUnconfirmed?: boolean;
  id: string;
  archiveVersion: string;
  name: string;
  phone?: string | null;
  companyTenure?: string;
  employeeNo: string | null;
  status: 'active' | 'probation' | 'pending_entry' | 'resigned';
  position: string | null;
  entryDate: string | null;
  positionId?: string | null;
  employmentType?: string | null;
  plannedRegularDate?: string | null;
  actualRegularDate?: string | null;
  leaveDate?: string | null;
  dept: { id: string; name: string; fullPath: string | null; company: string } | null;
  performanceManager: { id: string; name: string; employeeNo: string | null } | null;
  rosterManager: { id: string; name: string; employeeNo: string | null } | null;
  pendingEmployment?: EmployeeArchive['currentEmployment'];
  currentEmployment: {
    id: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    company: string | null;
    companyText?: string | null;
    contractSubjectId?: string | null;
    deptId: string | null;
    positionId: string | null;
    position: string | null;
    jobGrade: string | null;
    jobGradeId?: string | null;
    jobFamily: string | null;
    jobFamilyId?: string | null;
    directManagerId: string | null;
    directManager?: { id: string; name: string; employeeNo: string | null } | null;
    workLocation: string | null;
    workLocationId?: string | null;
    employmentType: string;
    employeeStatus: 'active' | 'probation' | 'resigned';
    entryDate: string | null;
    plannedRegularDate: string | null;
    actualRegularDate: string | null;
    leaveDate: string | null;
    lastWorkingDate?: string | null;
    probationMonths: number | null;
  } | null;
  employmentWarnings?: string[];
  employeeProfile: {
    phone: string | null;
    gender: string | null;
    birthDate: string | null;
    ethnicity: string | null;
    education: string | null;
    educationId?: string | null;
    professionalTitle: string | null;
    school: string | null;
    graduationDate: string | null;
    major: string | null;
    maritalStatus: string | null;
    maritalStatusId?: string | null;
    childrenStatus: string | null;
    childrenCount: number | null;
    politicalStatus: string | null;
    politicalStatusId?: string | null;
    nativePlace: string | null;
    householdType: string | null;
    householdTypeId?: string | null;
    idAddress: string | null;
    idNumberConfigured: boolean;
    currentAddress: string | null;
    emergencyContactName: string | null;
    emergencyContactRelation: string | null;
    emergencyContactRelationId?: string | null;
    emergencyContactPhone: string | null;
    socialSecurityStatus: string | null;
    socialSecurityStartDate: string | null;
    housingFundStatus: string | null;
    housingFundStartDate: string | null;
    bankName: string | null;
    bankBranch: string | null;
    bankAccountConfigured: boolean;
  } | null;
  employmentHistory: Array<{
    id: string;
    sourceRequestId?: string | null;
    employeeNumberAssignmentId?: string | null;
    employeeNo?: string | null;
    company: string | null;
    companyText?: string | null;
    contractSubjectId?: string | null;
    deptId: string | null;
    positionId?: string | null;
    position: string | null;
    jobGrade: string | null;
    jobGradeId?: string | null;
    jobFamily: string | null;
    jobFamilyId?: string | null;
    workLocation: string | null;
    workLocationId?: string | null;
    employmentType: string;
    directManagerId: string | null;
    employeeStatus: 'active' | 'probation' | 'resigned';
    entryDate: string | null;
    plannedRegularDate: string | null;
    actualRegularDate: string | null;
    leaveDate: string | null;
    lastWorkingDate?: string | null;
    probationMonths: number | null;
    effectiveFrom: string;
    effectiveTo: string | null;
    changeType: string;
    dept: { id: string; name: string; fullPath: string | null } | null;
    directManager: { id: string; name: string; employeeNo: string | null } | null;
  }>;
  employeeContracts: Array<{
    id: string;
    contractType: string;
    name: string | null;
    signingCompany: string | null;
    contractSubjectId?: string | null;
    signedAt: string | null;
    expiresAt: string | null;
    termType: string | null;
    sequence: number;
    effectiveFrom: string | null;
    originalCompany: string | null;
    newCompany: string | null;
    confidentialityAgreement: string | null;
    nonCompeteAgreement: string | null;
    portraitAgreement: string | null;
    isActive: boolean;
    endedAt: string | null;
    recordState?: 'active' | 'removed' | 'retained';
    recordStateLabel?: string;
    recordStateAt?: string | null;
    images: Array<{ name: string; url: string; size: number; mimeType: string }>;
    attachments: Array<{ name: string; url: string; size: number; mimeType: string }>;
  }>;
  dingtalkBindingState: 'unbound' | 'enabled' | 'disabled';
  archivedAt?: string | null;
  dingtalkBinding: {
    id: string;
    status: 'enabled' | 'disabled';
    boundAt: string;
    disabledAt: string | null;
    disabledReason: string | null;
    lastLoginAt: string | null;
  } | null;
  latestResignationReview?: EmployeeDataReview | null;
  changeHistory?: EmployeeDataReview[];
  employeeNumberAssignments?: Array<{ id: string; employeeNo: string; status: string; assignedAt?: string; endedAt?: string | null; sourceRequestId?: string | null }>;
  archiveEvents?: EmployeeArchiveEvent[];
}

export interface ArchiveBatchResult {
  archived?: number;
  restored?: number;
  succeeded?: Array<{ id: string }>;
  failed?: Array<{ id: string; reason: string }>;
}

export const employeeArchivesApi = {
  getEmployeeIssues(employeeId: string): Promise<{ items: EmployeeArchiveIssue[]; exemptions?: EmployeeArchiveIssueExemption[] }> {
    return http.get(`/employee-archives/issues/employee/${employeeId}`, { skipErrorMessage: true }) as unknown as Promise<{ items: EmployeeArchiveIssue[]; exemptions?: EmployeeArchiveIssueExemption[] }>;
  },

  setIssueExemption(employeeId: string, issueId: string, body: { fingerprint: string; isExempt: boolean; expectedVersion: number; reason?: string }): Promise<{ isExempt: boolean; version: number; noLongerApplies?: boolean }> {
    return http.patch(`/employee-archives/issues/employee/${employeeId}/${encodeURIComponent(issueId)}/exemption`, body, { skipErrorMessage: true }) as unknown as Promise<{ isExempt: boolean; version: number; noLongerApplies?: boolean }>;
  },

  getRequestIssues(requestId: string): Promise<{ items: EmployeeArchiveIssue[] }> {
    return http.get(`/employee-archives/issues/request/${requestId}`, { skipErrorMessage: true }) as unknown as Promise<{ items: EmployeeArchiveIssue[] }>;
  },

  confirmIssueCurrent(requestId: string, issueId: string, fingerprint: string): Promise<{ confirmed: true; alreadyConfirmed: boolean; issueId: string }> {
    return http.post(`/employee-archives/issues/${requestId}/${issueId}/confirm-current`, { fingerprint }, { skipErrorMessage: true }) as unknown as Promise<{ confirmed: true; alreadyConfirmed: boolean; issueId: string }>;
  },

  createEmployee(body: EmployeeCreatePayload): Promise<EmployeeDataReview> {
    return http.post('/employee-archives', body) as unknown as Promise<EmployeeDataReview>;
  },

  saveEmployeeCreateDraft(body: EmployeeCreateDraftPayload, options?: { skipErrorMessage: boolean }): Promise<EmployeeDataReview> {
    return http.post('/employee-archives/drafts', body, options) as unknown as Promise<EmployeeDataReview>;
  },

  listDrafts(params: { page?: number; pageSize?: number } = {}): Promise<EmployeeDraftPage> {
    return http.get('/employee-archives/drafts/list', { params }) as unknown as Promise<EmployeeDraftPage>;
  },

  archiveDrafts(ids: string[]): Promise<ArchiveBatchResult> {
    return http.post('/employee-archives/drafts/archive', { ids }) as unknown as Promise<ArchiveBatchResult>;
  },

  archiveEmployees(ids: string[]): Promise<ArchiveBatchResult> {
    return http.post('/employee-archives/archive', { ids }) as unknown as Promise<ArchiveBatchResult>;
  },

  restoreEmployees(ids: string[]): Promise<ArchiveBatchResult> {
    return http.post('/employee-archives/restore', { ids }) as unknown as Promise<ArchiveBatchResult>;
  },

  restoreDrafts(ids: string[]): Promise<ArchiveBatchResult> {
    return http.post('/employee-archives/drafts/restore', { ids }) as unknown as Promise<ArchiveBatchResult>;
  },

  listApplications(params: { page?: number; pageSize?: number; keyword?: string; departmentId?: string } = {}): Promise<EmployeeDataReviewPage> {
    return http.get('/employee-archives/applications/list', { params }) as unknown as Promise<EmployeeDataReviewPage>;
  },

  getApplication(requestId: string): Promise<EmployeeDataReview> {
    return http.get(`/employee-archives/applications/${requestId}`) as unknown as Promise<EmployeeDataReview>;
  },

  confirmArrival(requestId: string, body: { arrivalDate: string; requestVersion: number }): Promise<EmployeeOnboardingResult> {
    return http.post(`/employee-archives/applications/${requestId}/confirm-arrival`, body, { skipErrorMessage: true }) as unknown as Promise<EmployeeOnboardingResult>;
  },

  reviseArrivalDate(requestId: string, body: { arrivalDate: string; requestVersion: number; plannedRegularDateMode?: 'auto' | 'manual' }): Promise<EmployeeOnboardingResult> {
    return http.patch(`/employee-archives/applications/${requestId}/arrival-date`, body, { skipErrorMessage: true }) as unknown as Promise<EmployeeOnboardingResult>;
  },

  cancelApplication(requestId: string, reason: string): Promise<EmployeeDataReview> {
    return http.post(`/employee-archives/applications/${requestId}/cancel`, { reason }) as unknown as Promise<EmployeeDataReview>;
  },

  getDiagnostics(): Promise<{ blocking: false; total: number; items: Array<{ code: string; label: string; userIds: string[]; detail: string }> }> {
    return http.get('/employee-archives/diagnostics') as unknown as Promise<any>;
  },
  getLifecycleProfile(userId: string): Promise<EmployeeArchive> {
    return http.get(`/employee-archives/${encodeURIComponent(userId)}/lifecycle-profile`) as unknown as Promise<EmployeeArchive>;
  },
  getArchive(userId: string): Promise<EmployeeArchive> {
    return http.get(`/employee-archives/${userId}`) as unknown as Promise<EmployeeArchive>;
  },

  reviseResignationDates(requestId: string, body: { requestVersion: number; lastWorkingDate: string; leaveDate: string }): Promise<EmployeeDataReview> {
    return http.patch(`/employee-archives/applications/${requestId}/resignation-dates`, body, { skipErrorMessage: true }) as unknown as Promise<EmployeeDataReview>;
  },

  setDingtalkState(userId: string, enabled: boolean, reason?: string): Promise<unknown> {
    return http.patch(`/employee-archives/${userId}/dingtalk-binding`, { enabled, reason }) as unknown as Promise<unknown>;
  },

  updateProfile(userId: string, body: { phone?: string | null; gender?: string | null }): Promise<EmployeeDataReview> {
    return http.patch(`/employee-archives/${userId}/profile`, body) as unknown as Promise<EmployeeDataReview>;
  },

  submitDraft(userId: string, body: {
    draftId?: string;
    expectedVersion?: number;
    baseVersion?: string;
    employee: Record<string, unknown>;
    profile: Record<string, unknown>;
    contracts: Record<string, unknown>[];
    performance: Record<string, unknown>;
  }): Promise<{ request: EmployeeDataReview | null; directApplied: string[]; reviewOutcome?: 'approved' | 'pending' | 'not_required' }> {
    return http.patch(`/employee-archives/${userId}/draft`, body, { skipErrorMessage: true }) as unknown as Promise<{ request: EmployeeDataReview | null; directApplied: string[]; reviewOutcome?: 'approved' | 'pending' | 'not_required' }>;
  },

  lookupIdentity(body: { phone?: string; idNumber?: string; excludeRequestId?: string }): Promise<EmployeeIdentityLookupResult> {
    return http.post('/employee-archives/identity-lookup', body) as unknown as Promise<EmployeeIdentityLookupResult>;
  },

  createReentry(userId: string, body: EmployeeReentryBody): Promise<EmployeeDataReview> {
    return http.post(`/employee-archives/${userId}/reentry`, body) as unknown as Promise<EmployeeDataReview>;
  },

  getCurrentReentry(userId: string, talentApplicationId?: string): Promise<EmployeeDataReview | null> {
    return http.get(`/employee-archives/${userId}/reentry/current`, { params: { talentApplicationId } }) as unknown as Promise<EmployeeDataReview | null>;
  },

  reviseReentry(requestId: string, body: EmployeeReentryBody | { performanceOnly: true; performanceManagerId: string | null; expectedRequestVersion?: number }, inlineError = false): Promise<EmployeeDataReview> {
    return http.patch(`/employee-archives/reentry/${requestId}`, body, { skipErrorMessage: inlineError }) as unknown as Promise<EmployeeDataReview>;
  },

  cancelReentry(requestId: string, reason: string): Promise<EmployeeDataReview> {
    return http.post(`/employee-archives/reentry/${requestId}/cancel`, { reason }) as unknown as Promise<EmployeeDataReview>;
  },

  saveArchiveDraft(userId: string, body: {
    draftId?: string;
    expectedVersion?: number;
    baseVersion?: string;
    employee: Record<string, unknown>;
    profile: Record<string, unknown>;
    contracts: Record<string, unknown>[];
    performance: Record<string, unknown>;
  }): Promise<EmployeeDataReview | null> {
    return http.patch(`/employee-archives/${userId}/draft/save`, body, { skipErrorMessage: true }) as unknown as Promise<EmployeeDataReview | null>;
  },

  submitDepartmentAssignments(userIds: string[], departmentId: string): Promise<{ submitted: number; reviewOutcome?: 'approved' | 'pending' | 'not_required' }> {
    return http.post('/employee-archives/department-assignments', {
      userIds,
      departmentId,
      expectUnassigned: true,
    }, { skipErrorMessage: true }) as unknown as Promise<{ submitted: number }>;
  },

  createEmployment(userId: string, body: Record<string, unknown>): Promise<EmployeeDataReview> {
    return http.post(`/employee-archives/${userId}/employments`, body) as unknown as Promise<EmployeeDataReview>;
  },

  async downloadRosterTemplate(): Promise<Blob> {
    const response = await http.get('/employee-archives/imports/template', { responseType: 'blob' }) as unknown as AxiosResponse<Blob>;
    return response.data;
  },

  previewRoster(file: File, mode: EmployeeRosterImportMode): Promise<EmployeeRosterPreviewResult> {
    const form = new FormData();
    form.append('file', file);
    form.append('mode', mode);
    return http.post('/employee-archives/imports/preview', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 60_000,
    }) as unknown as Promise<EmployeeRosterPreviewResult>;
  },

  confirmRoster(batchId: string, file: File): Promise<EmployeeRosterConfirmResult> {
    const form = new FormData();
    form.append('file', file);
    return http.post(`/employee-archives/imports/${batchId}/confirm`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 120_000,
    }) as unknown as Promise<EmployeeRosterConfirmResult>;
  },

  getRosterBatch(batchId: string): Promise<EmployeeRosterImportBatch> {
    return http.get(`/employee-archives/imports/${batchId}`) as unknown as Promise<EmployeeRosterImportBatch>;
  },

  listReviews(params: {
    page?: number;
    pageSize?: number;
    status?: 'pending' | 'approved' | 'rejected' | 'all';
    keyword?: string;
  } = {}): Promise<EmployeeDataReviewPage> {
    return http.get('/employee-archives/reviews/list', { params }) as unknown as Promise<EmployeeDataReviewPage>;
  },

  approveReviews(requestIds: string[], scopes: EmployeeReviewScope[], requestVersions: Record<string, number | undefined>): Promise<EmployeeReviewBatchResult> {
    return http.post('/employee-archives/reviews/approve', { requestIds, scopes, requestVersions }) as unknown as Promise<EmployeeReviewBatchResult>;
  },

  rejectReviews(requestIds: string[], reason: string, requestVersions: Record<string, number | undefined>): Promise<EmployeeReviewBatchResult> {
    return http.post('/employee-archives/reviews/reject', { requestIds, reason, requestVersions }) as unknown as Promise<EmployeeReviewBatchResult>;
  },

  proposePerformanceManager(userId: string, managerId: string | null): Promise<EmployeeDataReview> {
    return http.post(`/employee-archives/${userId}/performance-manager-review`, { managerId }) as unknown as Promise<EmployeeDataReview>;
  },

  setPendingPerformanceManager(requestId: string, managerId: string): Promise<EmployeeDataReview> {
    return http.patch(`/employee-archives/reviews/${requestId}/performance-manager`, { managerId }) as unknown as Promise<EmployeeDataReview>;
  },
};
