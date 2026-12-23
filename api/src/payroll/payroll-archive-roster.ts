import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { payrollDate } from './payroll-transaction';
import type { PayrollDomain, PayrollPolicyConfig } from './payroll-contracts';
import { readPayrollScopeEmployments, readReviewedPayrollScopePolicies } from './payroll-employment-scope';
import { MonthlyRosterRow, projectPayrollMonthlyRoster } from './payroll-monthly-roster';

type Reviewed = Awaited<ReturnType<typeof readReviewedPayrollScopePolicies>>;

// Resolve candidates first, then check their entire month for concurrent jobs
// and transfers. Only the HR-only missing-company queue needs unlinked records.
export async function readArchivePayrollRosterSource(tx: Prisma.TransactionClient, subjectId: string, month: string,
  domain: PayrollDomain, includeUnassigned = false, reviewed?: Reviewed) {
  const { policies, releases } = reviewed ?? await readReviewedPayrollScopePolicies(tx, undefined, domain);
  const candidates = await readPayrollScopeEmployments(tx, month, undefined,
    [{ contractSubjectId: subjectId }, ...(includeUnassigned ? [{ contractSubjectId: null }] : [])], domain);
  const ids = [...new Set(candidates.map(row => row.userId))];
  const employments = ids.length ? await readPayrollScopeEmployments(tx, month, ids, undefined, domain) : [];
  const projected = projectPayrollMonthlyRoster({ subjectId, month, includeUnassigned, policies, releases, employments });
  return { rows: projected.filter(row => row.relevantToSubject), pendingRows: projected.filter(row => !row.relevantToSubject),
    employments: employments.filter(row => row.contractSubjectId === subjectId),
    policies: policies.filter(row => row.subjectId === subjectId), releases };
}

export async function readArchivePayrollRoster(tx: Prisma.TransactionClient, subjectId: string, month: string,
  domain: PayrollDomain): Promise<MonthlyRosterRow[]> {
  return (await readArchivePayrollRosterSource(tx, subjectId, month, domain)).rows;
}

export async function readArchivePayrollEmployments(tx: Prisma.TransactionClient, subjectId: string, month: string, domain: PayrollDomain,
  issues?: string[]) {
  const { rows, employments } = await readArchivePayrollRosterSource(tx, subjectId, month, domain);
  const blocked = rows.find(row => row.status !== 'included');
  if (blocked) {
    const message = `本月人员归属待核，${blocked.reason}`;
    if (!issues) throw new ConflictException(message);
    issues.push(message);
  }
  const dates = new Map(rows.filter(row => row.status === 'included').map(row => [row.employeeId, row.workDates]));
  return employments.filter(row => dates.has(row.userId))
    .map(row => ({ ...row, payrollAssignment: { subjectId, workDates: dates.get(row.userId)! } }));
}

export async function readFormalPayrollEmployments(tx: Prisma.TransactionClient, subjectId: string, month: string) {
  return readArchivePayrollEmployments(tx, subjectId, month, 'formal');
}

export async function assertManualPayrollEmployments(tx: Prisma.TransactionClient, subjectId: string, domain: PayrollDomain,
  config: PayrollPolicyConfig, from: Date, to: Date | null) {
  for (const [month, mapping] of Object.entries(config.performance ?? {})) {
    if (mapping.sourceKind !== 'manual') continue;
    const rows = await readArchivePayrollRoster(tx, subjectId, month, domain);
    const eligible = new Set(rows.filter(row => row.status === 'included' && row.workDates.some(day =>
      payrollDate(day) >= from && (!to || payrollDate(day) <= to))).map(row => row.employeeId));
    if (Object.keys(mapping.manualAmounts ?? {}).some(id => !eligible.has(id))) {
      throw new ConflictException('人工绩效人员不在本公司当月有效任职范围，请核对所属公司和生效日期');
    }
  }
}
