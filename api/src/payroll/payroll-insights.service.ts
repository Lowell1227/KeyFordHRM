import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { PayrollAccessService } from './payroll-access.service';
import { validPayrollApprovalPath } from './payroll-approval-mode';
import { PAYROLL_ITEM_CODES, PayrollDomain, PayrollItemCode } from './payroll-contracts';
import { assertPayrollNetLines, PayrollNetSnapshot } from './payroll-net';
import { payrollMonth } from './payroll-transaction';

const Money = Prisma.Decimal.clone({ precision: 40 });
const batchSelect = {
  id: true, month: true, additionalMonths: true, payMonth: true,
  versions: { orderBy: { version: 'desc' }, take: 1, select: {
    id: true, version: true, status: true, createdAt: true, approvedAt: true, voidedAt: true,
    submittedById: true, approvalPath: true, reviewerCount: true, approvalStep: true,
    gross: true, issues: true, sources: true, netSnapshot: true, payDate: true,
    decisions: { orderBy: { step: 'asc' }, select: { step: true, actorId: true, action: true } },
    lines: { select: {
      id: true, employeeId: true, attributionMonth: true, itemCode: true, status: true,
      amount: true, entitlement: true, paidBefore: true, settlements: { select: { amount: true } },
      reservation: { select: { subjectId: true, domain: true, employeeId: true, attributionMonth: true, itemCode: true } },
    } },
  } },
} satisfies Prisma.PayrollBatchSelect;
const employmentSelect = {
  id: true, userId: true, updatedAt: true, effectiveFrom: true, effectiveTo: true,
  dept: { select: { id: true, name: true, updatedAt: true } },
} satisfies Prisma.EmploymentRecordSelect;
type Batch = Prisma.PayrollBatchGetPayload<{ select: typeof batchSelect }>;
type Employment = Prisma.EmploymentRecordGetPayload<{ select: typeof employmentSelect }>;
type Version = Batch['versions'][number];
type Cancellation = Pick<Prisma.PayrollEventGetPayload<{}>, 'batchId' | 'version' | 'metadata'>;
type SnapshotJob = { id: string; userId: string; contractSubjectId: string | null; effectiveFrom: string; effectiveTo: string | null };
type Source = { subjectId: string; domain: string; month: string; employments?: SnapshotJob[] };
type Items = Record<PayrollItemCode, Prisma.Decimal>;

function items(): Items {
  return { fixed: new Money(0), absence: new Money(0), overtime: new Money(0), performance: new Money(0), adjustment: new Money(0) };
}

function requireComplete(valid: unknown): asserts valid {
  if (!valid) throw new ConflictException('批准工资记录待核对');
}

// Payment actions also increment batch.version. Only the newest calculation can be effective.
function verify(batch: Batch, subjectId: string, domain: PayrollDomain) {
  const version = batch.versions[0];
  requireComplete(version && version.status === 'approved' && version.approvedAt && !version.voidedAt && version.submittedById
    && validPayrollApprovalPath(version, version.submittedById) && version.approvalStep === version.approvalPath.length
    && version.decisions.length === version.approvalStep && version.decisions.every((d, i) =>
      d.step === i && d.action === 'approve' && d.actorId === version.approvalPath[i])
    && Array.isArray(version.issues) && !version.issues.length && version.lines.length && version.gross?.isFinite());
  const periods = [batch.month, ...batch.additionalMonths];
  const frozen = (version.sources as { months?: { month: string; sources: Source }[] } | null)?.months;
  requireComplete(Array.isArray(frozen) && frozen.length === periods.length && new Set(periods).size === periods.length
    && periods.every(month => frozen.some(entry => entry?.month === month && entry.sources?.month === month
      && entry.sources.subjectId === subjectId && entry.sources.domain === domain)));
  const groups = new Map<string, Set<string>>();
  let total = new Money(0);
  for (const line of version.lines) {
    const key = line.employeeId + ':' + line.attributionMonth;
    const codes = groups.get(key) ?? new Set<string>();
    requireComplete(periods.includes(line.attributionMonth) && PAYROLL_ITEM_CODES.includes(line.itemCode as PayrollItemCode)
      && !codes.has(line.itemCode) && line.amount?.isFinite() && line.entitlement?.isFinite() && line.paidBefore?.isFinite()
      && line.entitlement.minus(line.paidBefore).eq(line.amount)
      && (line.status === 'ready' || line.status === 'not_applicable' && line.amount.isZero() && line.paidBefore.isZero()));
    codes.add(line.itemCode);
    groups.set(key, codes);
    total = total.plus(line.amount!);
  }
  requireComplete(total.eq(version.gross!) && [...groups.values()].every(codes => codes.size === PAYROLL_ITEM_CODES.length)
    && periods.every(month => version.lines.some(line => line.attributionMonth === month)));
  if (domain === 'formal' || version.netSnapshot !== null) {
    assertPayrollNetLines(version.netSnapshot, version.lines, version.gross);
    const net = version.netSnapshot as unknown as PayrollNetSnapshot;
    requireComplete(net.subjectId === subjectId && net.domain === domain && net.payDate.slice(0, 7) === batch.payMonth
      && version.payDate?.toISOString().slice(0, 10) === net.payDate);
  }
  return frozen;
}

function cancellationsFor(batch: Batch, version: Version, cancellations: Cancellation[]) {
  const lines = new Set<string>();
  for (const event of cancellations) {
    if (event.batchId !== batch.id || event.version !== version.version) continue;
    const value = event.metadata as { lineId?: string; versionId?: string; employeeId?: string } | null;
    const affected = version.lines.filter(line => version.netSnapshot
      ? value?.versionId === version.id && value.employeeId === line.employeeId : value?.lineId === line.id);
    requireComplete(affected.length);
    for (const line of affected) lines.add(line.id);
  }
  return lines;
}

// Older calculation snapshots retain the employment record ID but no department name.
// A changed record, a transfer or a renamed department must never reassign past wages.
function department(jobs: SnapshotJob[], records: Map<string, Employment>, subjectId: string, calculated: Date) {
  let found: Employment['dept'] = null;
  for (const job of jobs) {
    const record = records.get(job.id);
    if (!record?.dept || job.contractSubjectId !== subjectId || record.userId !== job.userId
      || record.updatedAt > calculated || record.dept.updatedAt > calculated
      || record.effectiveFrom.toISOString() !== job.effectiveFrom || (record.effectiveTo?.toISOString() ?? null) !== job.effectiveTo
      || found && found.id !== record.dept.id) return null;
    found = record.dept;
  }
  return found;
}

function summarize(month: string, subjectId: string, domain: PayrollDomain, batches: Batch[],
  cancellations: Cancellation[], records: Map<string, Employment>) {
  const people = new Map<string, { dept: Employment['dept']; items: Items }>();
  const paid = new Map<string, Prisma.Decimal>();
  const pending = new Set<string>();
  let included = 0;
  for (const batch of batches) {
    if (batch.month !== month && !batch.additionalMonths.includes(month)) continue;
    const source = verify(batch, subjectId, domain).find(entry => entry.month === month)!.sources;
    const version = batch.versions[0], cancelled = cancellationsFor(batch, version, cancellations);
    const jobs = new Map<string, SnapshotJob[]>();
    if (Array.isArray(source.employments)) for (const job of source.employments) {
      if (!job?.userId) continue;
      const list = jobs.get(job.userId) ?? [];
      list.push(job);
      jobs.set(job.userId, list);
    }
    const active = new Set<string>();
    const period = version.lines.filter(line => line.attributionMonth === month);
    const removed = new Set(period.filter(line => cancelled.has(line.id)).map(line => line.employeeId));
    const amounts = period.map(line => {
      const { employeeId, itemCode, reservation } = line;
      const key = employeeId + ':' + itemCode;
      const amount = line.amount!, before = line.paidBefore!;
      const settled = line.settlements.reduce((sum, entry) => sum.plus(entry.amount), new Money(0));
      // Corrections contain the approved difference. Follow the paid balance per item,
      // never add cumulative entitlements or a cancelled outstanding remainder.
      requireComplete(!pending.has(key) && (!paid.has(key) || paid.get(key)!.eq(before))
        && settled.abs().lte(amount.abs()) && (settled.isZero() || settled.isPositive() === amount.isPositive()));
      paid.set(key, before.plus(settled));
      if (reservation) {
        requireComplete(!cancelled.has(line.id) && reservation.subjectId === subjectId && reservation.domain === domain
          && reservation.itemCode === itemCode && reservation.employeeId === employeeId
          && reservation.attributionMonth === month && !settled.eq(amount));
        pending.add(key);
      } else requireComplete(cancelled.has(line.id) || settled.eq(amount));
      if (!removed.has(employeeId) || !settled.isZero() || reservation) active.add(employeeId);
      return cancelled.has(line.id) ? settled : amount;
    });
    if (active.size) included++;
    for (const employeeId of active) {
      const dept = department(jobs.get(employeeId) ?? [], records, subjectId, version.createdAt);
      const person = people.get(employeeId);
      if (!person) people.set(employeeId, { dept, items: items() });
      else if (person.dept?.id !== dept?.id) person.dept = null;
    }
    period.forEach((line, i) => {
      if (!active.has(line.employeeId)) return;
      const row = people.get(line.employeeId)!.items, code = line.itemCode as PayrollItemCode;
      row[code] = row[code].plus(amounts[i]);
    });
  }
  if (!included) return null;
  const totals = items();
  const departments = new Map<string, { name: string | null; people: number; gross: Prisma.Decimal }>();
  let overtimePeople = 0;
  for (const person of people.values()) {
    const key = person.dept?.id ?? '';
    const group = departments.get(key) ?? { name: person.dept?.name ?? null, people: 0, gross: new Money(0) };
    group.people++;
    if (!person.items.overtime.isZero()) overtimePeople++;
    for (const code of PAYROLL_ITEM_CODES) {
      totals[code] = totals[code].plus(person.items[code]);
      group.gross = group.gross.plus(person.items[code]);
    }
    departments.set(key, group);
  }
  const gross = Object.values(totals).reduce((sum, value) => sum.plus(value), new Money(0));
  return {
    people: people.size, batches: included, gross: gross.toFixed(2), overtimePeople,
    items: PAYROLL_ITEM_CODES.map(code => ({ code, amount: totals[code].toFixed(2) })),
    departments: [...departments.values()].sort((a, b) => b.gross.cmp(a.gross))
      .map(row => ({ ...row, gross: row.gross.toFixed(2) })),
  };
}

@Injectable()
export class PayrollInsightsService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService) {}

  async read(subjectId: string, month: string, actor: AuthUser) {
    const { start } = payrollMonth(month);
    const previousMonth = new Date(+start - 1).toISOString().slice(0, 7);
    const months = [month, previousMonth];
    return this.prisma.$transaction(async tx => {
      await this.access.assert(tx, actor, subjectId, 'payroll_view');
      const domain = await this.access.assertDomain(tx, this.access.maintenancePurpose());
      if (domain === 'formal' && actor.loginMode !== 'formal') throw new ForbiddenException('请使用正式账号查看薪酬分析');
      const batches = await tx.payrollBatch.findMany({ where: {
        subjectId, purpose: domain, status: 'approved', OR: [{ month: { in: months } }, { additionalMonths: { hasSome: months } }],
      }, select: batchSelect });
      batches.sort((a, b) => (a.versions[0]?.approvedAt?.getTime() ?? 0) - (b.versions[0]?.approvedAt?.getTime() ?? 0));
      const cancellations = batches.length ? await tx.payrollEvent.findMany({ where: {
        subjectId, batchId: { in: batches.map(batch => batch.id) }, action: 'remainder_cancelled',
      }, select: { batchId: true, version: true, metadata: true } }) : [];
      const ids = new Set<string>();
      for (const batch of batches) {
        const frozen = (batch.versions[0]?.sources as { months?: { sources?: Source }[] } | null)?.months;
        if (Array.isArray(frozen)) for (const entry of frozen) {
          const source = entry?.sources;
          if (source?.subjectId !== subjectId || source.domain !== domain || !months.includes(source.month)) continue;
          if (Array.isArray(source.employments)) for (const job of source.employments) if (isUUID(job?.id)) ids.add(job.id);
        }
      }
      const jobs = ids.size ? await tx.employmentRecord.findMany({
        where: { contractSubjectId: subjectId, id: { in: [...ids] } }, select: employmentSelect,
      }) : [];
      const records = new Map(jobs.map(job => [job.id, job]));
      function period(value: string) {
        try {
          const summary = summarize(value, subjectId, domain, batches, cancellations, records);
          return { month: value, review: false, summary };
        } catch (error) {
          if (!(error instanceof ConflictException)) throw error;
          return { month: value, review: true, summary: null };
        }
      }
      const current = period(month), previous = period(previousMonth);
      const change = current.summary && previous.summary
        ? new Money(current.summary.gross).minus(previous.summary.gross).toFixed(2) : null;
      return { subjectId, month, domain, current, previous, change };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
}
