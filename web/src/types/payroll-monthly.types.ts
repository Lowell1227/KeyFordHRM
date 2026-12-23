export type PayrollMonthlyDomain = 'formal' | 'validation';
export type PayrollMonthlyPurpose = 'reconciliation' | 'formal' | 'validation';
export type PayrollRosterStatus = 'included' | 'unassigned' | 'conflict' | 'excluded';
export type PayrollMonthlyStatus = 'complete' | 'pending' | 'blocked' | 'waiting' | 'unavailable';
export type PayrollRosterCoverage = 'all_candidates' | 'subject_only';

export interface PayrollCompanyInfo {
  id: string;
  headcount: number | null;
  selectable: boolean;
  priority: number | null;
}

export interface PayrollMonthlyLink {
  path: string;
  query: Record<string, string>;
  label: string;
}
export interface PayrollMonthlyStep {
  resultScope?: { batchId: string; versionId: string; people: number; status: string };
  standardEmployeeIds?: string[];
  key: string;
  label: string;
  status: PayrollMonthlyStatus;
  count: number | null;
  detail: string;
  handler: string | null;
  to: PayrollMonthlyLink | null;
}
export interface PayrollBatchProgress {
  batchId: string;
  purpose: 'formal' | 'validation';
  version: number | null;
  correction: boolean;
  approval: PayrollMonthlyStep;
  payslip: PayrollMonthlyStep | null;
  payment: PayrollMonthlyStep | null;
}
export interface PayrollMonthlySummary {
  subjectId: string;
  month: string;
  domain: PayrollMonthlyDomain;
  purpose: PayrollMonthlyPurpose;
  roster: Record<PayrollRosterStatus, number | null> & { scopeCoverage: PayrollRosterCoverage; canRead: boolean; confirmation?: PayrollRosterConfirmation; personnelChanges?: number; pendingCount?: number; suggestedCount?: number };
  steps: PayrollMonthlyStep[];
  batchProgress?: PayrollBatchProgress[];
  nextAction: PayrollMonthlyLink | null;
  blockedReasons: string[];
  canReadRoster: boolean;
}
export interface PayrollMonthlyRosterQuery {
  scope?: 'company' | 'pending';
  subjectId: string;
  month: string;
  page: number;
  pageSize: number;
  status?: PayrollRosterStatus | 'changes';
}
export interface PayrollMonthlyRosterRow {
  employeeId: string;
  name: string;
  employeeNo: string | null;
  status: PayrollRosterStatus | 'removed';
  reason: string;
  workDates: string[];
  assignmentSource: 'company' | 'individual' | null;
  action: PayrollMonthlyLink | null;
  changeLabels?: string[];
  sharedCandidate?: boolean;
  suggestedByArchive?: boolean;
}
export interface PayrollRosterConfirmation {
  state: 'pending' | 'confirmed' | 'changed';
  canConfirm: boolean;
  confirmedAt: string | null;
  reason: string | null;
}
export interface PayrollMonthlyRosterResult {
  scope: 'company' | 'pending';
  pendingCount?: number;
  suggestedCount?: number;
  subjectId: string;
  month: string;
  domain: PayrollMonthlyDomain;
  sourceHash: string;
  scopeCoverage: PayrollRosterCoverage;
  summary: Record<PayrollRosterStatus, number>;
  total: number;
  page: number;
  pageSize: number;
  rows: PayrollMonthlyRosterRow[];
  canConfigure: boolean;
  changeCount: number;
  personnelChanges?: number;
  confirmation: PayrollRosterConfirmation;
}
