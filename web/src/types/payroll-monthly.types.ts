export type PayrollMonthlyDomain = 'formal' | 'validation';
export type PayrollMonthlyPurpose = 'reconciliation' | 'formal' | 'validation';
export type PayrollRosterStatus = 'included' | 'unassigned' | 'conflict' | 'excluded';
export type PayrollMonthlyStatus = 'complete' | 'pending' | 'blocked' | 'waiting' | 'unavailable';
export type PayrollRosterCoverage = 'all_candidates' | 'subject_only';

export interface PayrollMonthlyLink {
  path: string;
  query: Record<string, string>;
  label: string;
}
export interface PayrollMonthlyStep {
  key: string;
  label: string;
  status: PayrollMonthlyStatus;
  count: number | null;
  detail: string;
  handler: string | null;
  to: PayrollMonthlyLink | null;
}
export interface PayrollMonthlySummary {
  subjectId: string;
  month: string;
  domain: PayrollMonthlyDomain;
  purpose: PayrollMonthlyPurpose;
  roster: Record<PayrollRosterStatus, number | null> & { scopeCoverage: PayrollRosterCoverage; canRead: boolean };
  steps: PayrollMonthlyStep[];
  nextAction: PayrollMonthlyLink | null;
  blockedReasons: string[];
  canReadRoster: boolean;
}
export interface PayrollMonthlyRosterQuery {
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
}
export interface PayrollRosterConfirmation {
  state: 'pending' | 'confirmed' | 'changed';
  canConfirm: boolean;
  confirmedAt: string | null;
  reason: string | null;
}
export interface PayrollMonthlyRosterResult {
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
  confirmation: PayrollRosterConfirmation;
}
