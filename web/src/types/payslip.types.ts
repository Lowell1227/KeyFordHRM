import type { PayrollDeductionsAmounts, PayrollItemCode } from './payroll.types';

export interface PayslipSummary {
  id: string;
  subjectName: string;
  month: string;
  version: number;
  isCorrection?: boolean;
  publishedAt: string;
  paymentStatus: 'pending' | 'paid' | 'cancelled';
  viewedAt: string | null;
}

export interface PayslipDetail extends PayslipSummary, PayrollDeductionsAmounts {
  plannedPayDate: string;
  paidDate: string | null;
  lines: Array<{ code: PayrollItemCode; attributionMonth: string; amount: string }>;
  attendance?: Array<{
    month: string;
    monthUnits: string | null;
    employmentUnits: string | null;
    absenceHours: string | null;
    overtimeHours: string | null;
  }>;
}

export interface PayslipPage {
  items: PayslipSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PayslipPublication {
  canPublish: boolean;
  versionId: string | null;
  publishedAt: string | null;
  publicationStatus: 'unpublished' | 'published' | 'voided';
  receipts: Array<{ employeeId: string; viewedAt: string | null }>;
}
