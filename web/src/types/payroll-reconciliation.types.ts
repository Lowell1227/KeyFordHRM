import type { PayrollNetSnapshot } from './payroll.types';
import type { PayrollReadinessDetail } from './payroll-readiness.types';

export interface HistoricalPayment { paidOn: string; amount: string; reference: string }
export interface HistoricalFacts {
  employeeId: string; payments: HistoricalPayment[] | null;
  socialInsurance: string | null; housingFund: string | null; incomeTax: string | null;
  deductionReference: string; differenceReason: string; differenceReference: string;
}
export type ComparisonAmounts = { net: string; socialInsurance: string; housingFund: string; incomeTax: string };
export interface HistoricalComparisonRow extends HistoricalFacts {
  employeeName: string; employeeNo: string; calculated: ComparisonAmounts; actualNet: string | null;
  difference: Record<keyof ComparisonAmounts, string | null>; missing: string[];
  dateDifference: boolean; status: 'missing' | 'matched' | 'difference'; explained: boolean;
}
export interface HistoricalComparison {
  schema: 1; subjectId: string; batchId: string; month: string; batchVersion: number; versionId: string;
  calculationVersion: number; sourceHash: string; netHash: string; revision: number; requestId: string;
  savedById: string; savedAt: string; reason: string; requestHash: string; rows: HistoricalComparisonRow[]; hash: string;
}
export interface ComparisonSummary {
  total: number; matched: number; missing: number; differences: number; unexplained: number;
  ready: boolean; revision: number; hash: string | null;
}
export interface HistoricalComparisonDetail {
  subjectId: string; batchId: string; month: string; batchVersion: number; versionId: string; calculationVersion: number;
  sourceHash: string; netHash: string; netSnapshot: PayrollNetSnapshot; comparison: HistoricalComparison | null;
  summary: ComparisonSummary; canEdit: boolean; blockedReason: string | null;
}
export interface HistoricalComparisonInput {
  expectedVersion: number; versionId: string; expectedRevision: number; requestId: string; reason: string; rows: HistoricalFacts[];
}
export type ReadinessComparisonDetail = PayrollReadinessDetail & { comparison: HistoricalComparison | null };
export interface ComparisonEditorState {
  ready: boolean; revision: number; hash: string | null; dirty: boolean; busy: boolean; forbidden: boolean;
}
