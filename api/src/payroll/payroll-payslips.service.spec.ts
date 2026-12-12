import { ConflictException, ForbiddenException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { AuthService } from '@/auth/auth.service';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { RolesGuard } from '@/common/guards/roles.guard';
import { PrismaService } from '@/prisma/prisma.service';
import { PayrollAccessService } from './payroll-access.service';
import { PAYROLL_ITEM_CODES } from './payroll-contracts';
import * as payrollNet from './payroll-net';
import { MyPayslipsController, PayrollPayslipsController } from './payroll-payslips.controller';
import { PayrollPayslipsService } from './payroll-payslips.service';
import { isApprovalOnlySource } from './payroll-approval-mode';

const subjectId = 'e8c97c42-f64b-464c-8659-c7a9fc901298';
const versionId = 'c242ad1c-58e0-4214-805c-bf739a7907c7';
const employeeId = '99ca40f8-f870-49eb-a527-faf0fe1a8229';
const batchId = '2a6891a9-be4b-45f0-93ca-a91bd3bb4101';
const slipId = '55d98000-2777-4fc2-8d65-9df0601e5486';
const oldVersionId = 'c474643f-daf0-4d70-9934-ad97686d90da';
const formalSession = { loginMode: 'formal' as const, authVersion: 1 };
const preparer = { id: 'preparer', ...formalSession };
const viewer = { id: 'viewer', ...formalSession };
const employee = { id: employeeId, ...formalSession };

const net = { gross: '400.00', socialInsurance: '30.00', housingFund: '20.00', incomeTax: '15.00', net: '335.00' };
const snapshotBody = { schema: 1, subjectId, domain: 'formal', payDate: '2036-12-10', rows: [
  { employeeId, employeeName: '不应返回', employeeNo: '仅虚构', result: { ...net, status: 'ready', issues: [], evidence: { parameter: {} } }, ledger: {} },
], totals: net };
const netSnapshot = { ...snapshotBody, sourceHash: payrollNet.netSnapshotHash(snapshotBody) };

afterEach(() => jest.restoreAllMocks());

function fixture() {
  const batch = { id: batchId, subjectId, month: '2036-11', payMonth: '2036-12', additionalMonths: [], purpose: 'formal',
    status: 'approved', correctionOfId: null as string | null, subject: { name: '虚构甲' } };
  const version = { id: versionId, version: 2, status: 'approved', approvedAt: new Date(), voidedAt: null as Date | null,
    payDate: new Date('2036-12-10'), submittedById: preparer.id, approvalPath: ['reviewer', 'approver'], reviewerCount: 1, approvalStep: 2,
    decisions: ['reviewer', 'approver'].map((actorId, step) => ({ step, action: 'approve', actorId })), issues: [], sources: {},
    netSnapshot, gross: new Prisma.Decimal(net.gross), lines: PAYROLL_ITEM_CODES.map(itemCode => {
      const ready = itemCode === 'fixed';
      const amount = new Prisma.Decimal(ready ? net.gross : 0);
      return { employeeId, attributionMonth: batch.month, itemCode, status: ready ? 'ready' : 'not_applicable', amount,
        entitlement: amount, paidBefore: new Prisma.Decimal(0), evidence: {
          applicability: ready ? 'applicable' : 'not_applicable', calculated: null, adjustment: '0.00', adjustmentIds: [],
        } };
    }) };
  const versionFacts = { ...version, batch, netPayments: [] as Array<{ payDate: Date; subjectId: string; domain: string }> };
  const publication = { version: versionFacts, publishedAt: new Date('2036-12-09'), receipts: [{ employeeId, viewedAt: null as Date | null }] };
  const slip = { id: slipId, employeeId, viewedAt: null as Date | null, publication };
  const tx = {
    user: { findUnique: jest.fn(async () => ({ authVersion: 1, accountType: 'employee', accountAccessState: 'enabled',
      status: 'active', deletedAt: null, archivedAt: null, isAssessorOnly: false })) },
    $queryRaw: jest.fn().mockImplementation((sql: TemplateStringsArray) => Promise.resolve(sql[0].includes('AS "approvalOnly"')
      ? [{ id: version.id, approvalOnly: isApprovalOnlySource((version as any).sources) }]
      : sql[0].includes('jsonb_array_elements') ? [{ ...net }] : [])),
    payrollGrant: { findMany: jest.fn(async ({ where }) => where.subjectId !== subjectId ? [] : [
      { userId: preparer.id, subjectId, revokedAt: null, capabilities: ['payroll_edit'] },
      { userId: viewer.id, subjectId, revokedAt: null, capabilities: ['payroll_view'] },
    ].filter(row => row.userId === where.userId)) },
    payrollBatch: { findUnique: jest.fn().mockResolvedValue(batch) },
    payrollVersion: { findFirst: jest.fn(async ({ select, where }) => {
      if (where.id === oldVersionId && where.batchId === batchId) return { ...version, id: oldVersionId, version: 1,
        status: 'voided', voidedAt: new Date(), payslipPublication: publication };
      if (where.id && where.id !== versionId) return null;
      if (select?.netSnapshot) return version;
      if (select?.id && Object.keys(select).length === 1) return { id: versionId };
      return { ...version, payslipPublication: published ? publication : null };
    }) },
    payrollPayslipPublication: { create: jest.fn(async () => { published = true; return publication; }) },
    payrollEvent: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    payrollPayslip: {
      findFirst: jest.fn(async ({ where }) => where.employeeId === employeeId && versionFacts.status === 'approved' && versionFacts.voidedAt === null ? slip : null),
      findMany: jest.fn(async ({ where }) => where.employeeId === employeeId && versionFacts.status === 'approved' && versionFacts.voidedAt === null ? [slip] : []),
      count: jest.fn(async ({ where }) => where.employeeId === employeeId && versionFacts.status === 'approved' && versionFacts.voidedAt === null ? 1 : 0),
      updateMany: jest.fn(async ({ where, data }) => {
        if (where.employeeId !== employeeId || slip.viewedAt) return { count: 0 };
        slip.viewedAt = data.viewedAt;
        return { count: 1 };
      }),
    },
    payrollLine: { findMany: jest.fn().mockResolvedValue([version.lines[0]]) },
  };
  let published = false;
  const prisma = { ...tx, $transaction: jest.fn(async callback => callback(tx)) } as unknown as PrismaService;
  const access = new PayrollAccessService(prisma, { get: (key: string) => ['PAYROLL_FORMAL_ENABLED', 'PAYROLL_ENABLED'].includes(key) ? 'true' : 'false' } as never);
  const readiness = jest.spyOn(access, 'assertFormalPayrollReady').mockImplementation(async (_tx, _subject, month) => {
    if (month < '2036-11') throw new ConflictException('待签收');
  });
  const netFresh = jest.spyOn(payrollNet, 'assertPayrollNetFresh').mockResolvedValue();
  return { service: new PayrollPayslipsService(prisma, access), batch, version, tx, versionFacts, readiness, netFresh, access };
}

describe('payslip publication', () => {
  it('publishes a direct-approval version only with its explicit frozen mode and independent final decision', async () => {
    const f = fixture();
    Object.assign(f.version, { sources: { approvalMode: 'approval_only' }, approvalPath: ['approver'], reviewerCount: 0,
      approvalStep: 1, decisions: [{ step: 0, actorId: 'approver', action: 'approve' }] });
    await expect(f.service.publish(batchId, versionId, preparer)).resolves.toBeDefined();
    const bad = fixture();
    Object.assign(bad.version, { approvalPath: ['approver'], reviewerCount: 0, approvalStep: 1,
      decisions: [{ step: 0, actorId: 'approver', action: 'approve' }] });
    await expect(bad.service.publish(batchId, versionId, preparer)).rejects.toThrow(ConflictException);
  });
  it('gives a separately granted view-only manager receipt metadata, never wage content or publish access', async () => {
    const { service, tx } = fixture();
    expect(await service.metadata(batchId, viewer)).toEqual({ canPublish: false, versionId, publicationStatus: 'unpublished', publishedAt: null, receipts: [] });
    await expect(service.publish(batchId, versionId, viewer)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.metadata(batchId, { id: 'admin', sysRole: 'admin', canViewAll: true })).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollPayslipPublication.create).not.toHaveBeenCalled();
    expect(tx.payrollVersion.findFirst).not.toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ netSnapshot: true }) }));
  });

  it('publishes the current approved version once, and records its receipts without duplicating wages', async () => {
    const { service, tx, readiness } = fixture();
    expect(await service.metadata(batchId, preparer)).toMatchObject({ canPublish: true, versionId });
    const published = await service.publish(batchId, versionId, preparer);
    expect(published).toEqual({ canPublish: false, versionId, publicationStatus: 'published', publishedAt: '2036-12-09T00:00:00.000Z', receipts: [{ employeeId, viewedAt: null }] });
    expect(await service.publish(batchId, versionId, preparer)).toEqual(published);
    expect(tx.payrollPayslipPublication.create).toHaveBeenCalledTimes(1);
    expect(tx.payrollPayslipPublication.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ versionId, receipts: { createMany: { data: [{ employeeId }] } } }),
    }));
    expect(tx.payrollEvent.create).toHaveBeenCalledTimes(1);
    expect(readiness).toHaveBeenCalledWith(tx, subjectId, '2036-11');
  });

  it('rejects a user granted access on a different company subject before salary or receipts are read', async () => {
    const { service, batch, tx } = fixture();
    batch.subjectId = slipId;
    await expect(service.metadata(batchId, preparer)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.publish(batchId, versionId, preparer)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollVersion.findFirst).not.toHaveBeenCalled();
  });

  it('reads receipts for an exact old version of the same batch without permitting republication or fallback', async () => {
    const { service, tx } = fixture();
    expect(await service.metadata(batchId, preparer, oldVersionId)).toMatchObject({ canPublish: false, versionId: oldVersionId,
      publicationStatus: 'voided', receipts: [{ employeeId, viewedAt: null }] });
    await expect(service.metadata(batchId, preparer, slipId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.publish(batchId, oldVersionId, preparer)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.payrollVersion.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { batchId, id: oldVersionId } }));
    expect(tx.payrollPayslipPublication.create).not.toHaveBeenCalled();
  });

  it('rechecks the subject grant after locking before publication', async () => {
    const { service, tx } = fixture();
    tx.payrollGrant.findMany.mockResolvedValueOnce([{ userId: preparer.id, subjectId, revokedAt: null, capabilities: ['payroll_edit'] }]).mockResolvedValueOnce([]);
    await expect(service.publish(batchId, versionId, preparer)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollPayslipPublication.create).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalled();
  });

  it.each(['wrong version', 'missing original decision', 'unsigned readiness', 'unapproved version', 'historical payroll', 'invalid net scope'])(
    'refuses publication for %s', async kind => {
      const { service, tx, batch, version, readiness } = fixture();
      if (kind === 'missing original decision') version.decisions.pop();
      if (kind === 'unsigned readiness') readiness.mockRejectedValue(new ConflictException('待签收'));
      if (kind === 'unapproved version') version.status = 'pending';
      if (kind === 'historical payroll') batch.month = '2026-10';
      if (kind === 'invalid net scope') version.netSnapshot = { ...netSnapshot, domain: 'validation' };
      await expect(service.publish(batchId, kind === 'wrong version' ? slipId : versionId, preparer)).rejects.toBeInstanceOf(ConflictException);
      expect(tx.payrollPayslipPublication.create).not.toHaveBeenCalled();
    },
  );

  it.each(['trial', 'reconciliation', 'validation'])('rejects %s payroll in the formal runtime', async purpose => {
    const { service, batch, tx } = fixture();
    batch.purpose = purpose;
    await expect(service.publish(batchId, versionId, preparer)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollPayslipPublication.create).not.toHaveBeenCalled();
  });

  it('rejects a first publication when existing payroll validation says the approved source is stale', async () => {
    const { service, tx, netFresh } = fixture();
    netFresh.mockRejectedValue(new ConflictException('批准后扣缴依据已变化'));
    await expect(service.publish(batchId, versionId, preparer)).rejects.toThrow('批准后扣缴依据已变化');
    expect(tx.payrollPayslipPublication.create).not.toHaveBeenCalled();
  });
});

describe('payslip HTTP contract', () => {
  it('requires a session, rejects injected publication fields, and prevents caching on success or rejection', async () => {
    const { service, tx } = fixture();
    const module = await Test.createTestingModule({ controllers: [PayrollPayslipsController, MyPayslipsController], providers: [
      { provide: PayrollPayslipsService, useValue: service },
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
      { provide: JwtService, useValue: { verifyAsync: async (id: string) => ({ sub: id }) } },
      { provide: AuthService, useValue: { validateSession: async ({ sub }: { sub: string }) => ({ id: sub === 'test-employee' ? employeeId : sub,
        ...formalSession, loginMode: sub === 'test-employee' ? 'test' : 'formal' }) } },
    ] }).compile();
    const app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
    await app.init();
    try {
      const http = request(app.getHttpServer()), own = `/api/v1/my-payslips/${slipId}`;
      const management = `/api/v1/payroll/batches/${batchId}/payslips`;
      await http.get(own).expect(401).expect('cache-control', 'no-store, private');
      await http.get(own).set('Authorization', 'Bearer test-employee').expect(403).expect('cache-control', 'no-store, private');
      await http.get('/api/v1/my-payslips').set('Authorization', 'Bearer test-employee').expect(403);
      await http.post(`${own}/view`).set('Authorization', 'Bearer test-employee').expect(403);
      await http.get(own).set('Authorization', `Bearer ${viewer.id}`).expect(404).expect('cache-control', 'no-store, private');
      await http.get(own).set('Authorization', `Bearer ${employeeId}`).expect(200).expect('cache-control', 'no-store, private');
      await http.get('/api/v1/my-payslips?page=1&pageSize=20').set('Authorization', `Bearer ${employeeId}`).expect(200).expect('cache-control', 'no-store, private');
      expect(tx.payrollPayslip.updateMany).not.toHaveBeenCalled();
      await http.post(`${own}/view`).set('Authorization', `Bearer ${employeeId}`).expect(200).expect('cache-control', 'no-store, private');
      await http.get(management).set('Authorization', `Bearer ${viewer.id}`).expect(200).expect('cache-control', 'no-store, private');
      const old = await http.get(`${management}?versionId=${oldVersionId}`).set('Authorization', `Bearer ${viewer.id}`).expect(200).expect('cache-control', 'no-store, private');
      expect(old.body).toMatchObject({ canPublish: false, versionId: oldVersionId, publicationStatus: 'voided' });
      await http.post(management).set('Authorization', `Bearer ${viewer.id}`).send({ versionId }).expect(403).expect('cache-control', 'no-store, private');
      await http.post(management).set('Authorization', `Bearer ${preparer.id}`).send({ versionId, gross: '600.00' }).expect(400).expect('cache-control', 'no-store, private');
      expect(tx.payrollPayslipPublication.create).not.toHaveBeenCalled();
      await http.post(management).set('Authorization', `Bearer ${preparer.id}`).send({ versionId }).expect(200).expect('cache-control', 'no-store, private');
    } finally { await app.close(); }
  });
});

describe('employee-owned payslips', () => {
  it('test sessions cannot list wages, read amounts or claim an employee view', async () => {
    const { service, tx } = fixture();
    const actor = { ...employee, loginMode: 'test' as const };
    await expect(service.listMine(1, 20, actor)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.detailMine(slipId, actor)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.viewMine(slipId, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollPayslip.findFirst).not.toHaveBeenCalled();
    expect(tx.payrollPayslip.findMany).not.toHaveBeenCalled();
    expect(tx.payrollPayslip.updateMany).not.toHaveBeenCalled();
  });
  it.each(['version', 'paused'])('rejects %s sessions before reading wages', async change => {
    const { service, tx } = fixture();
    tx.user.findUnique.mockResolvedValue({ authVersion: change === 'version' ? 2 : 1, accountType: 'employee',
      accountAccessState: change === 'paused' ? 'paused' : 'enabled', status: 'active', deletedAt: null, archivedAt: null, isAssessorOnly: false });
    await expect(service.listMine(1, 20, employee)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.detailMine(slipId, employee)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollPayslip.findFirst).not.toHaveBeenCalled();
    expect(tx.payrollPayslip.findMany).not.toHaveBeenCalled();
  });
  it.each(['version', 'paused'])('rechecks %s after waiting to record a view', async change => {
    const { service, tx } = fixture();
    tx.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) => {
      if (sql[0].includes('pg_advisory_xact_lock')) tx.user.findUnique.mockResolvedValue({ authVersion: change === 'version' ? 2 : 1,
        accountType: 'employee', accountAccessState: change === 'paused' ? 'paused' : 'enabled', status: 'active', deletedAt: null, archivedAt: null, isAssessorOnly: false });
      return [];
    });
    await expect(service.viewMine(slipId, employee)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollPayslip.updateMany).not.toHaveBeenCalled();
  });
  it('lists and shows only the session employee, and read requests do not mark the slip viewed', async () => {
    const { service, tx } = fixture();
    expect(await service.listMine(1, 20, { id: 'admin', sysRole: 'admin', canViewAll: true, ...formalSession })).toMatchObject({ items: [], total: 0 });
    await expect(service.detailMine(slipId, preparer)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.viewMine(slipId, preparer)).rejects.toBeInstanceOf(NotFoundException);
    const detail = await service.detailMine(slipId, employee);
    expect(detail).toEqual({ id: slipId, subjectName: '虚构甲', month: '2036-11', version: 2, isCorrection: false,
      publishedAt: '2036-12-09T00:00:00.000Z', paymentStatus: 'pending', viewedAt: null,
      plannedPayDate: '2036-12-10', paidDate: null, lines: [{ code: 'fixed', amount: '400.00', attributionMonth: '2036-11' }], ...net });
    expect(tx.payrollPayslip.updateMany).not.toHaveBeenCalled();
  });

  it('sets the first owner-view timestamp and returns it on retry', async () => {
    const { service, tx } = fixture();
    const first = await service.viewMine(slipId, employee);
    expect(first.viewedAt).toEqual(expect.any(String));
    expect(await service.viewMine(slipId, employee)).toEqual(first);
    expect(tx.payrollPayslip.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: slipId, employeeId, viewedAt: null }) }));
    expect(tx.payrollPayslip.updateMany).toHaveBeenCalledTimes(1);
  });

  it('identifies a correction without disclosing the linked original batch identifier', async () => {
    const { service, batch } = fixture();
    batch.correctionOfId = versionId;
    const result = await service.listMine(1, 20, employee);
    expect(result.items[0]).toMatchObject({ isCorrection: true, month: '2036-11', version: 2 });
    expect(result.items[0]).not.toHaveProperty('correctionOfId');
  });

  it('shows only the employee’s approved attendance quantities grouped by attribution month', async () => {
    const { service, tx } = fixture();
    const line = (itemCode: string, inputs: Array<Record<string, string>>, attributionMonth = '2036-11') => ({ itemCode, attributionMonth,
      amount: new Prisma.Decimal(0), status: 'ready', evidence: { calculated: { code: itemCode,
        evidence: { entries: inputs.map(input => ({ input, salaryReference: 'private' })) } } } });
    tx.payrollLine.findMany.mockResolvedValue([
      line('fixed', [{ monthUnits: '22.0000', units: '3.125', fixedMonthly: '1000' }, { monthUnits: '22', units: '17.05' }]),
      line('absence', [{ hours: '1.1250' }, { hours: '0.1750' }]),
      { ...line('overtime', []), status: 'not_applicable', evidence: { applicability: 'not_applicable' } },
      line('fixed', [{ monthUnits: '21', units: '19' }, { monthUnits: '20', units: '1' }], '2036-12'),
      line('absence', [{ hours: '1.25' }, { hours: 'bad value' }], '2036-12'),
      line('overtime', [{ hours: '3.125' }], '2036-12'),
    ]);
    expect(await service.detailMine(slipId, employee)).toMatchObject({ attendance: [
      { month: '2036-11', monthUnits: '22', employmentUnits: '20.175', absenceHours: '1.3', overtimeHours: '0' },
      { month: '2036-12', monthUnits: null, employmentUnits: null, absenceHours: null, overtimeHours: '3.125' },
    ] });
    expect(tx.payrollLine.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ employeeId, versionId }) }));
  });

  it('distinguishes a logged cancellation and a linked actual payment from the approved planned date', async () => {
    const { service, tx, versionFacts } = fixture();
    tx.payrollEvent.findMany.mockResolvedValue([{ batchId, version: 2, metadata: { versionId, employeeId } }]);
    expect(await service.detailMine(slipId, employee)).toMatchObject({ paymentStatus: 'cancelled', plannedPayDate: '2036-12-10', paidDate: null });
    tx.payrollEvent.findMany.mockResolvedValue([]);
    versionFacts.netPayments = [{ subjectId, domain: 'formal', payDate: new Date('2036-12-11') }];
    expect(await service.detailMine(slipId, employee)).toMatchObject({ paymentStatus: 'paid', paidDate: '2036-12-11' });
    versionFacts.netPayments[0].domain = 'validation';
    expect(await service.detailMine(slipId, employee)).toMatchObject({ paymentStatus: 'pending', paidDate: null });
  });

  it('makes a voided payroll version unavailable to employees and preserves management receipts', async () => {
    const { service, versionFacts, version, batch } = fixture();
    await service.publish(batchId, versionId, preparer);
    batch.status = versionFacts.status = version.status = 'voided';
    versionFacts.voidedAt = version.voidedAt = new Date();
    expect(await service.listMine(1, 20, employee)).toMatchObject({ items: [], total: 0 });
    await expect(service.detailMine(slipId, employee)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.viewMine(slipId, employee)).rejects.toBeInstanceOf(NotFoundException);
    expect(await service.metadata(batchId, viewer)).toMatchObject({ canPublish: false, versionId, publicationStatus: 'voided', receipts: [{ employeeId, viewedAt: null }] });
  });
});
