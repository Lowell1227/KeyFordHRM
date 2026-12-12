import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PayrollLine, Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { PayrollActor } from './payroll-access';
import { PayrollAccessService } from './payroll-access.service';
import { assertPayrollApprovedPerformance } from './payroll-approved-performance';
import { PAYROLL_ITEM_CODES, PayrollDomain } from './payroll-contracts';
import { assertPayrollFrozenAttendance } from './payroll-data.service';
import { requireFictionalPayrollEmployees } from './payroll-fictional-employees';
import { assertPayrollNetFresh, assertPayrollNetLines, assertPayrollNetShape } from './payroll-net';
import { lockPayrollAuthorization, lockPayrollSubject } from './payroll-transaction';
import { hydratePayrollApprovalModes, validPayrollApprovalPath } from './payroll-approval-mode';

const receiptSelect = { employeeId: true, viewedAt: true } satisfies Prisma.PayrollPayslipSelect;
const publicationSelect = {
  publishedAt: true,
  receipts: { orderBy: { employeeId: 'asc' }, select: receiptSelect },
} satisfies Prisma.PayrollPayslipPublicationSelect;
const approvalSelect = {
  id: true, version: true, status: true, approvedAt: true, voidedAt: true, submittedById: true,
  approvalPath: true, reviewerCount: true, approvalStep: true, payDate: true,
  decisions: { orderBy: { step: 'asc' }, select: { step: true, action: true, actorId: true } },
} satisfies Prisma.PayrollVersionSelect;
const batchSelect = {
  id: true, subjectId: true, purpose: true, status: true, month: true, payMonth: true, additionalMonths: true,
} satisfies Prisma.PayrollBatchSelect;
type Batch = Prisma.PayrollBatchGetPayload<{ select: typeof batchSelect }>;
type ApprovedVersion = Prisma.PayrollVersionGetPayload<{ select: typeof approvalSelect }> & { approvalOnly?: boolean };
type Publication = Prisma.PayrollPayslipPublicationGetPayload<{ select: typeof publicationSelect }>;
type PaymentStatus = 'paid' | 'pending' | 'cancelled';
type Slip = Prisma.PayrollPayslipGetPayload<{ select: ReturnType<typeof employeeSelect> }>;
type NetAmounts = Record<'gross' | 'socialInsurance' | 'housingFund' | 'incomeTax' | 'net', string>;
type AttendanceLine = Pick<PayrollLine, 'itemCode' | 'attributionMonth' | 'status' | 'evidence' | 'amount'>;
type PayslipActor = PayrollActor & { loginMode?: string; authVersion?: number };
const Units = Prisma.Decimal.clone({ precision: 40 });

const isoDate = (date: Date) => date.toISOString().slice(0, 10);

function employeeSelect(employeeId: string) {
  return {
    id: true, viewedAt: true,
    publication: { select: { publishedAt: true, version: { select: {
      id: true, version: true, payDate: true,
      batch: { select: { id: true, subjectId: true, month: true, correctionOfId: true, subject: { select: { name: true } } } },
      netPayments: { where: { employeeId }, select: { subjectId: true, domain: true, payDate: true } },
    } } } },
  } satisfies Prisma.PayrollPayslipSelect;
}

function effectiveApproval(batch: Batch, version: ApprovedVersion) {
  const path = version.approvalPath;
  return batch.status === 'approved' && version.status === 'approved' && !!version.approvedAt && !version.voidedAt
    && !!version.submittedById && !path.includes(version.submittedById) && new Set(path).size === path.length
    && validPayrollApprovalPath(version, version.submittedById) && version.approvalStep === path.length
    && version.decisions.length === path.length && version.decisions.every((decision, step) =>
      decision.step === step && decision.actorId === path[step] && decision.action === 'approve');
}

function managementResult(version: ApprovedVersion | null, publication: Publication | null, canPublish = false) {
  const voided = version?.voidedAt || version?.status === 'voided';
  const publicationStatus = !publication ? 'unpublished' : voided ? 'voided' : 'published';
  return {
    canPublish, versionId: version?.id ?? null, publicationStatus,
    publishedAt: publication?.publishedAt.toISOString() ?? null,
    receipts: publication?.receipts.map(({ employeeId, viewedAt }) => ({ employeeId, viewedAt: viewedAt?.toISOString() ?? null })) ?? [],
  };
}

function calculatedInputs(line: AttendanceLine | undefined) {
  const calculated = (line?.evidence as { calculated?: { code?: unknown; evidence?: { entries?: unknown } } } | null | undefined)?.calculated;
  const entries = calculated?.evidence?.entries;
  if (line?.status !== 'ready' || calculated?.code !== line?.itemCode || !Array.isArray(entries) || !entries.length) return [];
  return entries.map(entry => (entry as { input?: Record<string, unknown> } | null)?.input);
}

function quantity(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,12})?$/.test(value)) return null;
  return new Units(value);
}

function sumQuantities(values: Array<Prisma.Decimal | null>) {
  if (!values.length || values.some(value => value === null)) return null;
  return values.reduce<Prisma.Decimal>((sum, value) => sum.plus(value!), new Units(0));
}

function attendanceHours(line: AttendanceLine | undefined) {
  if (line?.status === 'not_applicable' && line.amount?.isZero()
    && (line.evidence as { applicability?: string } | null)?.applicability === 'not_applicable') return '0';
  return sumQuantities(calculatedInputs(line).map(input => quantity(input?.hours)))?.toFixed() ?? null;
}

function attendanceBasis(lines: AttendanceLine[]) {
  const months = new Map<string, AttendanceLine[]>();
  for (const line of lines) {
    const group = months.get(line.attributionMonth) ?? [];
    group.push(line);
    months.set(line.attributionMonth, group);
  }
  return [...months].map(([month, group]) => {
    const fixed = calculatedInputs(group.find(line => line.itemCode === 'fixed'));
    const denominators = fixed.map(input => quantity(input?.monthUnits));
    const denominator = denominators[0];
    const units = sumQuantities(fixed.map(input => quantity(input?.units)));
    const consistent = denominator && units && denominator.gt(0) && denominators.every(value => value?.eq(denominator)) && units.lte(denominator);
    return { month, monthUnits: consistent ? denominator.toFixed() : null, employmentUnits: consistent ? units.toFixed() : null,
      absenceHours: attendanceHours(group.find(line => line.itemCode === 'absence')),
      overtimeHours: attendanceHours(group.find(line => line.itemCode === 'overtime')) };
  }).filter(({ monthUnits, absenceHours, overtimeHours }) => monthUnits !== null || absenceHours !== null || overtimeHours !== null);
}

@Injectable()
export class PayrollPayslipsService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService) {}

  metadata(id: string, actor: PayrollActor, selectedVersionId?: string) {
    return this.prisma.$transaction(async tx => {
      const batch = await this.batch(tx, id);
      const canEdit = await this.editAllowed(tx, batch.subjectId, actor);
      if (!canEdit) await this.access.assert(tx, actor, batch.subjectId, 'payroll_view');
      if (batch.purpose !== this.access.maintenancePurpose()) return managementResult(null, null);
      const domain = await this.purposeDomain(tx, batch);
      const version = await tx.payrollVersion.findFirst({
        where: { batchId: id, ...(selectedVersionId ? { id: selectedVersionId } : {}) }, orderBy: { version: 'desc' },
        select: { ...approvalSelect, payslipPublication: { select: publicationSelect } },
      });
      if (!version && selectedVersionId) throw new NotFoundException('该工资版本不存在');
      if (!version) return managementResult(null, null);
      await hydratePayrollApprovalModes(tx, [version]);
      const publication = version.payslipPublication;
      if (publication || !canEdit || !effectiveApproval(batch, version) || !version.payDate || isoDate(version.payDate).slice(0, 7) !== batch.payMonth) {
        return managementResult(version, publication);
      }
      if (selectedVersionId) {
        const latest = await tx.payrollVersion.findFirst({ where: { batchId: id }, orderBy: { version: 'desc' }, select: { id: true } });
        if (latest?.id !== version.id) return managementResult(version, null);
      }
      try { await this.assertPublicationPeriod(tx, batch, domain); }
      catch (error) {
        if (error instanceof ConflictException) return managementResult(version, null);
        throw error;
      }
      const complete = await tx.payrollVersion.findFirst({ where: { id: version.id, issues: { equals: [] }, netSnapshot: { not: Prisma.AnyNull } }, select: { id: true } });
      return managementResult(version, null, !!complete);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  publish(id: string, expectedVersionId: string, actor: PayrollActor) {
    return this.prisma.$transaction(async tx => {
      const header = await this.batch(tx, id);
      await this.access.assert(tx, actor, header.subjectId, 'payroll_edit');
      const domain = await this.purposeDomain(tx, header);
      await lockPayrollSubject(tx, header.subjectId, domain);
      await lockPayrollAuthorization(tx, header.subjectId);
      await tx.$queryRaw`SELECT "id" FROM "payroll_batches" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const batch = await this.batch(tx, id);
      if (batch.subjectId !== header.subjectId || batch.purpose !== header.purpose) {
        throw new ConflictException('工资批次归属已变更，请重新读取后办理');
      }
      await this.access.assert(tx, actor, batch.subjectId, 'payroll_edit');
      await this.purposeDomain(tx, batch);
      const version = await tx.payrollVersion.findFirst({ where: { batchId: id }, orderBy: { version: 'desc' }, select: {
        ...approvalSelect, payslipPublication: { select: publicationSelect },
      } });
      if (version?.id === expectedVersionId) await hydratePayrollApprovalModes(tx, [version]);
      if (!version || version.id !== expectedVersionId || !effectiveApproval(batch, version)) {
        throw new ConflictException('仅可发布当前有效且全部审批通过的工资条，请刷新后核对');
      }
      if (version.payslipPublication) return managementResult(version, version.payslipPublication);
      await this.assertPublicationPeriod(tx, batch, domain);
      const approved = await tx.payrollVersion.findFirst({ where: { id: version.id, batchId: id }, select: {
        id: true, version: true, issues: true, sources: true, gross: true, netSnapshot: true, lines: { select: {
          id: true, employeeId: true, attributionMonth: true, itemCode: true, status: true, amount: true,
          entitlement: true, paidBefore: true, evidence: true,
        } },
      } });
      if (!approved || !Array.isArray(approved.issues) || approved.issues.length || !approved.netSnapshot) {
        throw new ConflictException('缺少完整的批准工资和扣缴结果，无法发布工资条');
      }
      const net = approved.netSnapshot;
      assertPayrollNetShape(net);
      const months = [batch.month, ...batch.additionalMonths];
      if (net.subjectId !== batch.subjectId || net.domain !== domain || net.payDate.slice(0, 7) !== batch.payMonth
        || !version.payDate || net.payDate !== isoDate(version.payDate)
        || approved.lines.some(line => !this.validLine(line, months))) {
        throw new ConflictException('批准工资的归属、计划发薪日或工资项目不一致，无法发布工资条');
      }
      assertPayrollNetLines(net, approved.lines, approved.gross);
      const employeeIds = net.rows.map(row => row.employeeId);
      if (domain === 'validation') await requireFictionalPayrollEmployees(tx, batch.subjectId, employeeIds);
      await assertPayrollFrozenAttendance(tx, batch.subjectId, domain, approved.sources);
      await assertPayrollApprovedPerformance(tx, batch, approved, domain);
      await assertPayrollNetFresh(tx, batch, net, domain, version.id);
      const publication = await tx.payrollPayslipPublication.create({ data: {
        versionId: version.id, publishedById: actor.id,
        receipts: { createMany: { data: employeeIds.map(employeeId => ({ employeeId })) } },
      }, select: publicationSelect });
      await tx.payrollEvent.create({ data: { subjectId: batch.subjectId, batchId: id, version: version.version,
        actorId: actor.id, action: 'payslips_published', metadata: { versionId: version.id, receiptCount: employeeIds.length } } });
      return managementResult(version, publication);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5_000, timeout: 60_000 });
  }

  listMine(page: number, pageSize: number, actor: PayslipActor) {
    return this.prisma.$transaction(async tx => {
      const domain = await this.mineDomain(tx, actor, true);
      const where = this.mineWhere(actor, domain);
      const total = await tx.payrollPayslip.count({ where });
      const rows = await tx.payrollPayslip.findMany({ where, select: employeeSelect(actor.id), skip: (page - 1) * pageSize, take: pageSize,
        orderBy: [{ publication: { publishedAt: 'desc' } }, { id: 'desc' }] });
      const cancellations = await this.cancellations(tx, rows, actor.id);
      return { items: rows.map(row => this.summary(row, domain, cancellations)), total, page, pageSize };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  detailMine(id: string, actor: PayslipActor) {
    return this.prisma.$transaction(async tx => {
      const domain = await this.mineDomain(tx, actor, true);
      const row = await this.findMine(tx, id, actor, domain);
      const version = row.publication.version;
      const net = await tx.$queryRaw<NetAmounts[]>`
        SELECT amount.data->'result'->>'gross' AS "gross", amount.data->'result'->>'socialInsurance' AS "socialInsurance",
          amount.data->'result'->>'housingFund' AS "housingFund", amount.data->'result'->>'incomeTax' AS "incomeTax",
          amount.data->'result'->>'net' AS "net"
        FROM "payroll_payslips" AS slip
        JOIN "payroll_versions" AS version ON version."id" = slip."version_id"
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(version."net_snapshot"->'rows') = 'array'
          THEN version."net_snapshot"->'rows' ELSE '[]'::jsonb END) AS amount(data)
        WHERE slip."id" = ${id}::uuid AND slip."employee_id" = ${actor.id}::uuid
          AND amount.data->>'employeeId' = slip."employee_id"::text`;
      if (!version.payDate || net.length !== 1 || !Object.values(net[0]).every(amount => typeof amount === 'string' && /^\d{1,16}\.\d{2}$/.test(amount))) {
        throw new ConflictException('该工资条批准金额或计划日期不完整，请联系人事核对');
      }
      const lines = await tx.payrollLine.findMany({ where: { versionId: version.id, employeeId: actor.id, status: { in: ['ready', 'not_applicable'] },
        itemCode: { in: [...PAYROLL_ITEM_CODES] } }, orderBy: [{ attributionMonth: 'asc' }, { itemCode: 'asc' }],
        select: { itemCode: true, attributionMonth: true, amount: true, status: true, evidence: true } });
      if (lines.some(line => line.amount === null)) throw new ConflictException('该工资条批准项目不完整，请联系人事核对');
      const attendance = attendanceBasis(lines);
      const cancellations = await this.cancellations(tx, [row], actor.id);
      const summary = this.summary(row, domain, cancellations);
      const paid = this.payment(row, domain);
      return { ...summary, plannedPayDate: isoDate(version.payDate), paidDate: paid ? isoDate(paid.payDate) : null,
        lines: lines.filter(line => line.status === 'ready').map(line => ({ code: line.itemCode, amount: line.amount!.toFixed(2), attributionMonth: line.attributionMonth })),
        ...(attendance.length ? { attendance } : {}),
        gross: net[0].gross, socialInsurance: net[0].socialInsurance, housingFund: net[0].housingFund, incomeTax: net[0].incomeTax, net: net[0].net };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  viewMine(id: string, actor: PayslipActor) {
    return this.prisma.$transaction(async tx => {
      const domain = await this.mineDomain(tx, actor);
      const initial = await this.findMine(tx, id, actor, domain);
      await lockPayrollSubject(tx, initial.publication.version.batch.subjectId, domain);
      await this.mineDomain(tx, actor, true);
      const current = await this.findMine(tx, id, actor, domain);
      if (current.viewedAt) return { viewedAt: current.viewedAt.toISOString() };
      const viewedAt = new Date();
      const updated = await tx.payrollPayslip.updateMany({ where: { ...this.mineWhere(actor, domain), id, viewedAt: null }, data: { viewedAt } });
      const first = updated.count ? viewedAt : (await this.findMine(tx, id, actor, domain)).viewedAt;
      if (!first) throw new ConflictException('暂未能记录查阅时间，请刷新后重试');
      return { viewedAt: first.toISOString() };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private async batch(tx: Prisma.TransactionClient, id: string): Promise<Batch> {
    const batch = await tx.payrollBatch.findUnique({ where: { id }, select: batchSelect });
    if (!batch) throw new NotFoundException('工资批次不存在');
    return batch;
  }

  private async editAllowed(tx: Prisma.TransactionClient, subjectId: string, actor: PayrollActor) {
    try { await this.access.assert(tx, actor, subjectId, 'payroll_edit'); return true; }
    catch (error) { if (error instanceof ForbiddenException) return false; throw error; }
  }

  private async purposeDomain(tx: Prisma.TransactionClient, batch: Batch) {
    const purpose = this.access.maintenancePurpose();
    if (batch.purpose !== purpose) throw new ForbiddenException('仅允许在当前薪酬环境发布同用途的工资条');
    return this.access.assertDomain(tx, purpose);
  }

  private async assertPublicationPeriod(tx: Prisma.TransactionClient, batch: Batch, domain: PayrollDomain) {
    if (domain === 'formal') await this.access.assertFormalPayrollReady(tx, batch.subjectId, batch.month);
  }

  private validLine(line: Pick<PayrollLine, 'attributionMonth' | 'status' | 'amount' | 'entitlement' | 'paidBefore' | 'evidence'>, months: string[]) {
    if (!months.includes(line.attributionMonth) || line.amount === null || line.entitlement === null || line.paidBefore === null
      || !line.entitlement.minus(line.paidBefore).eq(line.amount)) return false;
    return line.status === 'ready' || (line.status === 'not_applicable' && line.amount.isZero() && line.entitlement.isZero() && line.paidBefore.isZero()
      && (line.evidence as { applicability?: string } | null)?.applicability === 'not_applicable');
  }

  private async mineDomain(tx: Prisma.TransactionClient, actor: PayslipActor, lock = false) {
    if (actor.loginMode !== 'formal' || actor.isAssessorOnly) throw new ForbiddenException('请使用本人正式身份查阅工资条，测试登录不能办理');
    if (lock) await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.id}::uuid FOR SHARE`;
    const current = await tx.user.findUnique({ where: { id: actor.id }, select: {
      authVersion: true, accountAccessState: true, accountType: true, status: true, deletedAt: true, archivedAt: true, isAssessorOnly: true,
    } });
    if (!current || current.authVersion !== actor.authVersion || current.deletedAt || current.archivedAt || current.isAssessorOnly
      || !['active', 'probation'].includes(current.status) || (current.accountType !== 'service' && current.accountAccessState !== 'enabled')) {
      throw new ForbiddenException('账号状态已变更，请使用本人正式身份重新登录');
    }
    return this.access.assertDomain(tx, this.access.maintenancePurpose());
  }

  private mineWhere(actor: PayrollActor, domain: PayrollDomain): Prisma.PayrollPayslipWhereInput {
    return { employeeId: actor.id, publication: { version: { status: 'approved', voidedAt: null,
      batch: { purpose: domain, status: 'approved' } } } };
  }

  private async findMine(tx: Prisma.TransactionClient, id: string, actor: PayrollActor, domain: PayrollDomain) {
    const row = await tx.payrollPayslip.findFirst({ where: { ...this.mineWhere(actor, domain), id }, select: employeeSelect(actor.id) });
    if (!row) throw new NotFoundException('工资条不存在或已失效');
    return row;
  }

  private async cancellations(tx: Prisma.TransactionClient, rows: Slip[], employeeId: string) {
    if (!rows.length) return new Set<string>();
    const targets = rows.map(({ publication: { version } }) => ({ batchId: version.batch.id, version: version.version }));
    const events = await tx.payrollEvent.findMany({ where: { action: 'remainder_cancelled', OR: targets,
      metadata: { path: ['employeeId'], equals: employeeId } }, select: { batchId: true, version: true, metadata: true } });
    return new Set(events.map(({ batchId, version, metadata }) => `${batchId}:${version}:${(metadata as { versionId?: string })?.versionId}`));
  }

  private payment(row: Slip, domain: PayrollDomain) {
    const version = row.publication.version;
    return version.netPayments.find(payment => payment.subjectId === version.batch.subjectId && payment.domain === domain);
  }

  private summary(row: Slip, domain: PayrollDomain, cancellations: Set<string>) {
    const { version, publishedAt } = row.publication;
    const cancelled = cancellations.has(`${version.batch.id}:${version.version}:${version.id}`);
    const paymentStatus: PaymentStatus = this.payment(row, domain) ? 'paid' : cancelled ? 'cancelled' : 'pending';
    return { id: row.id, subjectName: version.batch.subject.name, month: version.batch.month, version: version.version,
      isCorrection: !!version.batch.correctionOfId, publishedAt: publishedAt.toISOString(), paymentStatus, viewedAt: row.viewedAt?.toISOString() ?? null };
  }
}
