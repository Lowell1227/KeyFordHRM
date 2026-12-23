export type PayrollCapability = 'attendance_edit' | 'attendance_seal' | 'payroll_view' | 'payroll_edit' | 'payroll_review' | 'payroll_approve' | 'payroll_export' | 'payroll_settle' | 'payroll_parameter_review';
export interface PayrollSubject { id: string; name: string; capabilities: string[] }
export interface PayrollAccess { enabled: boolean; subjects: PayrollSubject[] }
export interface PayrollEmployee { id: string; name: string; employeeNo: string }
export interface PayrollScopeCandidate extends PayrollEmployee { affiliationCompanyIds?: string[]; unavailableReason?: string }
export interface PayrollOperator { id: string; name: string; capabilities: string[] }
export interface PayrollCycle { id: string; name: string; type?: string; startDate?: string; endDate?: string }
export interface AttendanceIssue { employeeId?: string; workDate?: string; code: string; message: string }
export interface AttendanceDay { employeeId: string; workDate: string; units: unknown; required: unknown; records: unknown[]; issues: Array<AttendanceIssue | string> }
export interface PayrollAttendanceCorrection {
  key: string; employeeId: string; workDate: string; originalSnapshotId: string; finishedAt: string; processHash: string;
  approvalReference?: string;
  status: 'approved' | 'rejected' | 'cancelled';
}
export interface PayrollAttendancePendingMakeup {
  employeeId: string; workDate: string; processHash: string; approvalReference?: string;
}
export interface PayrollAttendance { id: string; month: string; version: number; status: string; payload: {
  month: string; days: AttendanceDay[]; issues: AttendanceIssue[]; version: string;
  cutoff?: { pendingMakeups: PayrollAttendancePendingMakeup[] };
  corrections?: PayrollAttendanceCorrection[];
}; review: unknown[]; sealedAt: string | null }
export interface PayrollAttendanceSources {
  makeupLink: string | null; remindersEnabled: boolean;
  overtime: null | { compensationComponent: string; payValue: string; timeOffValue: string; finalHoursField: string;
    finalUnit: 'hour' | 'minute'; finalStartsAtField?: string; finalEndsAtField?: string };
}
export interface PayrollAttendanceWindow {
  subjectId: string; month: string; revision: number;
  default: { day: number; time: string | null; reminderDays: number };
  override: null | { date: string; time: string; reminderDays: number };
  cutoffAt: string | null; reminderStartsAt: string | null; sealed: boolean;
  cutoffRevision?: number | null; originSnapshotId?: string | null; frozenPendingMakeups?: PayrollAttendancePendingMakeup[];
  recordedCorrections?: PayrollAttendanceCorrection[];
  phase: 'unconfigured' | 'before_reminders' | 'reminders' | 'closed';
  makeup: { monthlyLimit: 3; linkAvailable: boolean; quotaStatus: 'unverified' };
  sources: PayrollAttendanceSources;
}
export interface PayrollAttendanceReminder {
  id: string; employeeId: string; channel: string; status: string; acceptedAt: string | null; createdAt: string;
}
export interface PayrollSourceInput { sourceKey: string; input: Record<string, unknown>; complete?: boolean; scope?: { employeeIds: string[]; from: string; to: string } }
export interface AttendanceSyncPlan {
  checkType: 'OnDuty' | 'OffDuty';
  schedule?: string; punch?: string; daily?: string; original?: string;
}
export interface AttendanceSyncIssue extends AttendanceIssue {
  mappingKey?: string; kind?: 'fetch' | 'review'; plan?: AttendanceSyncPlan;
}
export interface PayrollAttendanceSyncJob {
  id: string; subjectId: string; month: string; domain: 'formal';
  status: 'queued' | 'processing' | 'completed' | 'blocked' | 'failed' | 'cancelled';
  observationVersion: number; totalCells: number; completedCells: number; pendingCells: number; attempts: number;
  issues: AttendanceSyncIssue[];
  createdAt: string; updatedAt: string; finishedAt: string | null; canCancel: boolean; canRetry: boolean;
}
export interface PayrollStandardInput { subjectId: string; employeeId: string; effectiveFrom: string; effectiveTo?: string; fixedMonthly: string | null; performanceBase: string | null; performanceMode: 'included' | 'included_fixed' | 'additional' | 'none' | null; evidence: string }
export interface PayrollStandard extends PayrollStandardInput { id: string; version: number; status: string; createdById?: string | null; employee?: {name: string; employeeNo: string | null} }
export interface PayrollPerformanceMapping { cycleIds: string[]; coefficients: Partial<Record<'A' | 'B' | 'C' | 'D', string>>; sourceKind?: 'manual' | 'official' | 'fictional' | null; manualAmounts?: Record<string, string>; coefficientVersion?: string | null; evidenceRef?: string | null }
export interface PayrollWorkCalendar { sourceVersion: string; evidenceRef: string; days: Array<{ workDate: string; units: string }> }
export interface PayrollRuleConfig {
  employeeScope?: { employeeIds: string[]; evidenceRef: string; affiliationCompanyIds?: string[]; excludedEmployeeIds?: string[] };
  attendanceMappings?: Record<string, { type: 'paid_leave' | 'unpaid_leave' | 'sick_leave' | 'business_trip' | 'outing' | 'makeup' | 'overtime'; overtimeKind?: 'weekday' | 'restday' | 'holiday' }>;
  missingPunch?: { mode: 'no_deduction'; evidenceRef: string };
  fixedSalaryBasis?: 'monthly_workdays' | null;
  workCalendars?: Record<string, PayrollWorkCalendar>;
  monthlyUnits: Record<string, string>;
  rounding: 'item_half_up' | null;
  normalHourly: string | null;
  paidHourly: { unpaid_leave?: string; sick_leave?: string; absence?: string; late?: string; early?: string };
  overtime: { hourlyBase: string | null; weekday: string | null; restday: string | null; holiday: string | null };
  approvalMode?: 'approval_only' | 'review_then_approval';
  reviewers: string[]; approvers: string[]; cutoverMonth: string | null;
  performance: Record<string, PayrollPerformanceMapping>;
}
export interface PayrollRuleInput { subjectId: string; effectiveFrom: string; effectiveTo?: string; config: PayrollRuleConfig }
export interface PayrollRule extends PayrollRuleInput { id: string; version: number; status: string; createdById?: string | null }
export interface PayrollMaterialUsageSegment { from: string; to: string; status: 'selected' | 'conflict' | 'missing' | 'unverified' | 'invalid'; parameterIds: string[] }
export interface PayrollMaterialUsage {
  subjectId: string; month: string;
  records: Array<{ id: string; kind: 'rule' | 'standard'; employeeId?: string; version: number; effectiveFrom: string; effectiveTo: string | null; status: 'used' | 'unused' | 'conflict' | 'unverified' }>;
  timelines: Array<{ kind: 'rule' | 'standard'; employeeId?: string; segments: PayrollMaterialUsageSegment[]; issue?: string }>;
}
export interface PayrollContributionSettings { status: string; ruleVersion: string; evidenceRef: string; contributionDate: string; effectiveFrom: string; effectiveTo: string | null; items: Array<{code: string; base: string; rate: string}> }
export type PayrollTaxAmount = 'exemptIncome' | 'standardDeduction' | 'specialDeduction' | 'additionalDeduction' | 'otherDeduction' | 'taxRelief';
export interface PayrollDeductionLedgerSettings {
  startDate: string;
  priorInPayMonth: Record<PayrollTaxAmount, string>;
  priorSocialInsurance: string;
  priorHousingFund: string;
}
export interface PayrollDeductionSettings {
  rounding: string; socialInsurance: PayrollContributionSettings; housingFund: PayrollContributionSettings;
  ledger?: PayrollDeductionLedgerSettings;
  tax: { method: string; ruleVersion: string; evidenceRef: string; effectiveFrom: string; effectiveTo: string | null;
    brackets: Array<{upTo: string | null; rate: string; quickDeduction: string}>;
    opening: Record<PayrollTaxAmount | 'income' | 'taxPaid', string> & {confirmed: boolean; sourceVersion: string; evidenceRef: string};
    current: Record<PayrollTaxAmount, string> };
}
export interface PayrollDeductionProfileInput { subjectId: string; employeeId: string; payDate: string; settings: PayrollDeductionSettings }
export interface PayrollDeductionProfile extends PayrollDeductionProfileInput { id: string; version: number; status: string; createdById?: string | null; employee: {name: string; employeeNo: string | null} }
export interface PayrollParameterRelease {
  id: string; subjectId: string; kind: 'standard' | 'rule' | 'deduction'; standardId: string | null; ruleId: string | null; deductionId?: string | null;
  attempt: number; parameterVersion: number; previousParameterId: string | null;
  status: 'pending' | 'approved' | 'returned' | 'withdrawn'; submittedById: string; reviewerId: string;
  submittedBy: { id: string; name: string }; reviewer: { id: string; name: string };
  standard?: { employee: { name: string; employeeNo: string | null } } | null;
  deduction?: { employee: { name: string; employeeNo: string | null } } | null;
  manualEmployees?: Array<{ id: string; name: string; employeeNo: string | null }>;
  scopeEmployees?: Array<{ id: string; name: string; employeeNo: string | null }>;
  scopeCompanies?: Array<{ id: string; name: string }>;
  snapshot: { effectiveFrom: string; effectiveTo: string | null; fixedMonthly?: string | null; performanceBase?: string | null;
    performanceMode?: string | null; evidence?: string; config?: PayrollRuleConfig; payDate?: string; settings?: PayrollDeductionSettings };
  previousSnapshot?: PayrollParameterRelease['snapshot'];
  comparisonUnavailable?: string;
  submittedAt: string; decidedAt: string | null; note: string;
}
export type PayrollPurpose = 'trial' | 'validation' | 'formal' | 'reconciliation';
export type PayrollStatus = 'draft' | 'calculated' | 'blocked' | 'pending' | 'approved' | 'returned' | 'withdrawn' | 'voided' | 'closed';
export type PayrollItemCode = 'fixed' | 'absence' | 'overtime' | 'performance' | 'adjustment';
export interface PayrollLine { id: string; employeeId: string; attributionMonth: string; itemCode: string; status: string; entitlement: string | null; paidBefore: string | null; amount: string | null; evidence: unknown; reservation?: object | null; settlements?: Array<{ id: string; amount: string; reference: string; createdAt?: string }> }
export interface PayrollVersion { id: string; version: number; status: PayrollStatus; needsUpdate?: boolean; submittedById?: string | null; sourceHash: string; sources: unknown; issues: string[]; approvalPath: string[]; reviewerCount: number; approvalStep: number; gross: string | null; lines: PayrollLine[]; decisions: unknown[]; exports: unknown[]; payDate: string | null; netSnapshot: PayrollNetSnapshot | null; netPayments: PayrollNetPayment[] }
export interface PayrollBatch { id: string; subjectId: string; month: string; payMonth: string; purpose: PayrollPurpose; status: PayrollStatus; version: number; needsUpdate?: boolean; versions: PayrollVersion[]; events?: unknown[]; actors?: Array<{id: string; name: string}>; correctionOfId?: string | null; additionalMonths?: string[] }
export interface PayrollBatchInput { subjectId: string; month: string; payMonth: string; purpose: PayrollPurpose; correctionOfId?: string; additionalMonths?: string[] }
export type PayrollDeductionsPreviewMode = 'complete' | 'missing' | 'saved';
export interface PayrollDeductionsPreviewInput { expectedVersion: number; payDate: string; mode: PayrollDeductionsPreviewMode }
export interface PayrollDeductionsAmounts { gross: string; socialInsurance: string; housingFund: string; incomeTax: string; net: string }
export interface PayrollDeductionsResult {
  status: 'ready' | 'needs_configuration' | 'needs_review'; issues: string[];
  gross: string | null; socialInsurance: string | null; housingFund: string | null; incomeTax: string | null; net: string | null;
  evidence: {sourceHash: string | null; input: unknown; [key: string]: unknown};
}
export interface PayrollNetRow {
  employeeId: string; employeeName: string; employeeNo: string | null; result: PayrollDeductionsResult;
  ledger?: {openingDate: string; openingHash: string; factIds: string[]; taxDeductions: Record<PayrollTaxAmount, string>;
    socialMonth: string; housingMonth: string; sourceHash: string};
}
export interface PayrollNetSnapshot {
  schema: 1; payDate: string; sourceHash: string; rows: PayrollNetRow[]; totals: PayrollDeductionsAmounts | null;
}
export interface PayrollNetPayment { id: string; employeeId: string; payDate: string; reference: string; createdAt: string }
export interface PayrollNetPaymentInput { expectedVersion: number; employeeId: string; requestId: string; reference: string; payDate: string }
export interface PayrollCancelNetRemainderInput { expectedVersion: number; employeeId: string; reference: string }
export interface PayrollDeductionsPreviewRow {
  employeeId: string; employeeName: string; status: 'ready' | 'needs_configuration' | 'needs_review'; issues: string[];
  gross: string | null; socialInsurance: string | null; housingFund: string | null; incomeTax: string | null; net: string | null;
  evidence: { sourceHash: string | null; input: unknown; [key: string]: unknown };
}
export interface PayrollDeductionsPreviewResult {
  batchId: string; batchVersion: number; calculationVersion: number; calculationVersionId: string; subjectId: string; sourceHash: string;
  payDate: string; payMonth: string; mode: PayrollDeductionsPreviewMode; basis: 'fictional'; approvalStatus: 'not_submitted';
  rows: PayrollDeductionsPreviewRow[]; totals: PayrollDeductionsAmounts | null;
}
export interface PayrollAdjustmentInput {
  subjectId: string; employeeId: string; month: string; itemCode: PayrollItemCode; amount: string;
  reason: string; reference: string; sourceKey: string; requestId: string;
}
export interface PayrollAdjustment extends Omit<PayrollAdjustmentInput, 'sourceKey' | 'requestId'> {
  id: string; createdAt?: string; sourceKey: string | null;
}
export interface PayrollOpeningInput { subjectId: string; employeeId: string; month: string; itemCode: PayrollItemCode; amount: string; reference: string }
export interface PayrollOpening extends Omit<PayrollOpeningInput, 'amount' | 'month'> { id: string; month?: string; attributionMonth?: string; amount: string | null; confirmedAt?: string | null; createdAt?: string }
