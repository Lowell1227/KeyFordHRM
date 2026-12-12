import { Prisma } from '@prisma/client';
import type { PayrollWorkCalendar } from './payroll-work-calendar';
import type { PayrollOvertimeKind } from './payroll-attendance-normalizer';

export type PayrollDomain = 'validation' | 'formal';
export type PayrollPurpose = 'trial' | 'reconciliation' | PayrollDomain;
export const PAYROLL_ITEM_CODES = ['fixed', 'absence', 'overtime', 'performance', 'adjustment'] as const;
export type PayrollItemCode = typeof PAYROLL_ITEM_CODES[number];
export type PayrollEmployeeScope = { employeeIds: string[]; evidenceRef: string; affiliationCompanyIds?: string[]; excludedEmployeeIds?: string[] };
export interface PayrollPolicyConfig {
  approvalMode?: 'approval_only' | 'review_then_approval';
  employeeScope?: PayrollEmployeeScope;
  attendanceMappings?: Record<string, { type: 'paid_leave' | 'unpaid_leave' | 'sick_leave' | 'business_trip' | 'outing' | 'makeup' | 'overtime'; overtimeKind?: PayrollOvertimeKind }>;
  missingPunch?: { mode: 'no_deduction'; evidenceRef: string };
  fixedSalaryBasis?: 'monthly_workdays' | null;
  workCalendars?: Record<string, PayrollWorkCalendar>;
  rounding: 'item_half_up' | null;
  monthlyUnits: Record<string, string>;
  normalHourly: string | null;
  paidHourly: Partial<Record<'unpaid_leave' | 'sick_leave' | 'absence' | 'late' | 'early', string>>;
  overtime: { hourlyBase: string | null; weekday: string | null; restday: string | null; holiday: string | null };
  reviewers: string[];
  approvers: string[];
  cutoverMonth: string | null;
  performance: Record<string, { cycleIds: string[]; sourceKind?: 'official' | 'fictional' | 'manual' | null;
    manualAmounts?: Record<string, string>;
    coefficientVersion?: string | null; evidenceRef?: string | null;
    coefficients: Partial<Record<'A' | 'B' | 'C' | 'D', string>> }>;
}
export interface PayrollCapturedLine {
  employeeId: string;
  attributionMonth: string;
  itemCode: PayrollItemCode;
  status: string;
  entitlement: string | null;
  paidBefore: string | null;
  amount: string | null;
  evidence: Prisma.InputJsonValue;
}
export interface PayrollCapture {
  sourceHash: string;
  sources: Prisma.InputJsonValue;
  issues: string[];
  lines: PayrollCapturedLine[];
  approvalPath: string[];
  reviewerCount: number;
  gross: string | null;
}
export interface PayrollSourceReader {
  capture(tx: Prisma.TransactionClient, subjectId: string, month: string, domain: PayrollDomain): Promise<PayrollCapture>;
}
