import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { approvedEmploymentSourceWhere } from '@/employee-archives/employment-timeline';
import { PayrollAccess, PayrollCapability } from './payroll-access';
import type { PayrollDomain } from './payroll-contracts';
import { payrollEmployeeWhere } from './payroll-employment-scope';
import { payrollMonth } from './payroll-transaction';

type Company = PayrollAccess['subjects'][number];
export const canReadMonthlyRoster = (capabilities: PayrollCapability[]) => capabilities.some(value =>
  ['payroll_edit', 'payroll_view', 'attendance_edit', 'attendance_seal', 'payroll_settle'].includes(value));

function priorities(directory: { id: string; name: string; internalCompany: string | null }[], configured: unknown) {
  const ranks = new Map<string, number>();
  if (Array.isArray(configured) && configured.length && configured.length <= 4
    && configured.every(id => typeof id === 'string' && isUUID(id))) {
    configured.forEach((id, rank) => ranks.set(id.toLowerCase(), rank));
    return ranks;
  }
  const names = ['孚德', '凡思堡', '北京孚德', '协程'];
  const codes = ['fuede', 'fansibao', 'beijing_fuede'];
  for (const row of directory) {
    const shortName = names.indexOf(row.name.trim());
    const rank = shortName >= 0 ? shortName : codes.indexOf(row.internalCompany ?? '');
    if (rank >= 0) ranks.set(row.id, rank);
  }
  return ranks;
}

// Only look for month-specific records when a company has no archive staff.
// A role with assigned-only tasks must never infer an empty company from a
// partial view. Its entry stays available without querying hidden records.
async function activeCompanies(tx: Prisma.TransactionClient, empty: Company[], month: string, domain: PayrollDomain) {
  const { start, end } = payrollMonth(month);
  const idsFor = (...caps: PayrollCapability[]) => empty.filter(row => row.capabilities.some(c => caps.includes(c))).map(row => row.id);
  const full = idsFor('payroll_edit', 'payroll_view'), editors = idsFor('payroll_edit');
  const attendance = idsFor('attendance_edit', 'attendance_seal'), settlement = idsFor('payroll_settle');
  const visible = [...new Set([...attendance, ...full])];
  const read = { select: { subjectId: true }, distinct: ['subjectId' as const] };
  const interval = { effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: start } }] };
  const records = await Promise.all([
    full.length ? tx.payrollBatch.findMany({ ...read, where: { subjectId: { in: full },
      purpose: { in: domain === 'formal' ? ['formal', 'reconciliation'] : ['validation', 'trial'] },
      OR: [{ month }, { additionalMonths: { has: month } }] } }) : [],
    visible.length ? tx.payrollAttendanceSnapshot.findMany({ ...read, where: { subjectId: { in: visible }, domain, month } }) : [],
    attendance.length ? tx.payrollScheduleDay.findMany({ ...read, where: { subjectId: { in: attendance }, domain, month } }) : [],
    attendance.length && domain === 'formal' ? tx.payrollAttendanceSyncJob.findMany({ ...read, where: { subjectId: { in: attendance }, domain, month } }) : [],
    settlement.length ? tx.payrollOpeningBalance.findMany({ ...read, where: { subjectId: { in: settlement }, domain, attributionMonth: month } }) : [],
    editors.length ? tx.payrollAdjustment.findMany({ ...read, where: { subjectId: { in: editors }, domain, month } }) : [],
    editors.length ? tx.payrollParameterRelease.findMany({ ...read, where: { subjectId: { in: editors }, domain, status: 'pending',
      OR: [{ rule: { is: interval } }, { standard: { is: interval } }, { kind: 'deduction' }] } }) : [],
  ]);
  return new Set([...records.flat().map(row => row.subjectId),
    ...idsFor('payroll_parameter_review').filter(id => !editors.includes(id)),
    ...idsFor('payroll_review', 'payroll_approve', 'payroll_export', 'payroll_settle').filter(id => !full.includes(id))]);
}

export async function monthlyCompanies(tx: Prisma.TransactionClient, subjects: Company[], month: string, domain: PayrollDomain) {
  const { start, end } = payrollMonth(month);
  const people = new Map(subjects.filter(row => canReadMonthlyRoster(row.capabilities)).map(row => [row.id, new Set<string>()]));
  const [directory, config, records] = await Promise.all([
    tx.contractSubject.findMany({ where: { id: { in: subjects.map(row => row.id) } }, select: { id: true, name: true, internalCompany: true } }),
    tx.systemConfig.findUnique({ where: { key: 'payroll_monthly_priority_subject_ids' }, select: { value: true } }),
    people.size ? tx.employmentRecord.findMany({ where: { user: payrollEmployeeWhere(domain), AND: [approvedEmploymentSourceWhere,
      { contractSubjectId: { in: [...people.keys()] }, employeeStatus: { in: ['active', 'probation', 'resigned'] },
        effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: start } }] }] },
      select: { userId: true, contractSubjectId: true, effectiveFrom: true, effectiveTo: true, entryDate: true, leaveDate: true } }) : [],
  ]);
  // Count each employee once per company, including transfers and conflicting
  // records. Intersect both intervals so a pre-arrival or past leaver is not counted.
  for (const row of records) {
    if (row.contractSubjectId && Math.max(+start, +row.effectiveFrom, +(row.entryDate ?? start))
      <= Math.min(+end, +(row.effectiveTo ?? end), +(row.leaveDate ?? end))) people.get(row.contractSubjectId)?.add(row.userId);
  }
  const ranks = priorities(directory, config?.value);
  const active = await activeCompanies(tx, subjects.filter(row => people.get(row.id)?.size === 0), month, domain);
  return subjects.map(({ id }) => {
    const headcount = people.get(id)?.size ?? null;
    return { id, headcount, selectable: headcount !== 0 || active.has(id), priority: ranks.get(id) ?? null };
  });
}
