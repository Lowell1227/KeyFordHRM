import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PayrollReadinessService } from './payroll-readiness.service';
import { PAYROLL_ITEM_CODES } from './payroll-contracts';
import { assertPayrollNetFresh, netSnapshotHash } from './payroll-net';
import { payrollHash } from './payroll-transaction';
import { payrollReadinessRequestHash } from './dto/payroll-readiness.dto';
import { comparisonKey, comparisonRequestKey, comparisonRevisionKey } from './payroll-reconciliation';

jest.mock('./payroll-net', () => ({ ...jest.requireActual('./payroll-net'), assertPayrollNetFresh: jest.fn() }));
const id = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const subject = id(1), batchId = id(2), versionId = id(3), editor = id(4), reviewer = id(5), approver = id(6), employeeId = id(7);
const clone = (v: any) => JSON.parse(JSON.stringify(v));

it('keeps every historical evidence key within the real SystemConfig varchar(100) boundary', () => {
  for (const key of [comparisonKey(batchId, versionId), comparisonRequestKey(id(99)),
    comparisonRevisionKey(batchId, versionId, 1), comparisonRevisionKey(batchId, versionId, Number.MAX_SAFE_INTEGER)]) {
    expect(key.length).toBeLessThanOrEqual(100);
  }
  expect(comparisonRevisionKey(batchId, versionId, 1)).not.toBe(comparisonRevisionKey(batchId, id(88), 1));
});

function fixture() {
  jest.mocked(assertPayrollNetFresh).mockResolvedValue(undefined);
  const configs = new Map<string, any>(), events: any[] = [];
  const grants = new Map([[editor, ['payroll_edit']], [reviewer, ['payroll_review']], [approver, ['payroll_approve']]]);
  const source = { subjectId: subject, month: '2026-10', domain: 'formal' };
  const lines = PAYROLL_ITEM_CODES.map((itemCode, i) => ({ id: id(20 + i), employeeId, attributionMonth: '2026-10', itemCode,
    status: 'ready', entitlement: new Prisma.Decimal(i ? 0 : 100), paidBefore: new Prisma.Decimal(0),
    amount: new Prisma.Decimal(i ? 0 : 100), evidence: {} }));
  const capture = { sources: source, sourceHash: payrollHash(source), issues: [], gross: '100.00',
    approvalPath: [reviewer, approver], reviewerCount: 1, lines: lines.map(line => ({ ...line,
      entitlement: line.entitlement.toFixed(2), paidBefore: line.paidBefore.toFixed(2), amount: line.amount.toFixed(2) })) };
  const net: any = { schema: 1, subjectId: subject, domain: 'formal', payDate: '2026-11-10', rows: [{ employeeId,
    employeeName: 'Fictional person', employeeNo: 'F01', result: { status: 'ready', issues: [], gross: '100.00', socialInsurance: '10.00',
      housingFund: '5.00', incomeTax: '2.00', net: '83.00', evidence: { parameter: {} } }, ledger: {} }],
    totals: { gross: '100.00', socialInsurance: '10.00', housingFund: '5.00', incomeTax: '2.00', net: '83.00' } };
  net.sourceHash = netSnapshotHash(net);
  const version: any = { id: versionId, batchId, version: 1, status: 'calculated', sourceHash: payrollHash([{ month: '2026-10', sourceHash: capture.sourceHash }]),
    sources: { months: [{ month: '2026-10', sources: source }] }, netSnapshot: net, lines, gross: new Prisma.Decimal(100),
    issues: [], approvalPath: [reviewer, approver], reviewerCount: 1, payDate: new Date('2026-11-10'), voidedAt: null };
  const batch: any = { id: batchId, subjectId: subject, month: '2026-10', additionalMonths: [], payMonth: '2026-11',
    purpose: 'reconciliation', status: 'calculated', version: 4, versions: [version] };
  const tx: any = { $queryRaw: jest.fn(async () => []),
    payrollBatch: { findUnique: jest.fn(async () => batch) }, payrollVersion: { findUnique: jest.fn(async () => version) },
    user: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => ({ id: approver })) },
    systemConfig: {
      findUnique: jest.fn(async ({ where }: any) => configs.has(where.key) ? { key: where.key, value: clone(configs.get(where.key)) } : null),
      findMany: jest.fn(async ({ where }: any) => [...configs].filter(([key]) => key.startsWith(where.key.startsWith)).map(([key, value]) => ({ key, value: clone(value) }))),
      create: jest.fn(async ({ data }: any) => { if (configs.has(data.key)) throw { code: 'P2002' }; configs.set(data.key, clone(data.value)); return data; }),
      update: jest.fn(async ({ where, data }: any) => { configs.set(where.key, clone(data.value)); return data; }),
      upsert: jest.fn(async ({ where, create, update }: any) => { configs.set(where.key, clone((configs.has(where.key) ? update : create).value)); }),
    }, payrollEvent: { create: jest.fn(async ({ data }: any) => { events.push(data); return data; }) },
    payrollPayment: { create: jest.fn() }, payrollNetPayment: { create: jest.fn() },
  };
  let tail = Promise.resolve();
  const prisma: any = { $transaction: (fn: any) => {
    const work = tail.then(async () => { const saved = new Map(configs), count = events.length;
      try { return await fn(tx); } catch (e) { configs.clear(); saved.forEach((v, k) => configs.set(k, v)); events.splice(count); throw e; } });
    tail = work.then(() => undefined, () => undefined); return work;
  } };
  const access: any = { assertDomain: jest.fn(async () => undefined), assert: jest.fn(async (_tx, actor, s, cap) => {
    if (s !== subject || !grants.get(actor.id)?.includes(cap)) throw new ForbiddenException();
  }) };
  const service: any = new PayrollReadinessService(prisma, access, { capture: async () => capture });
  const input: any = { expectedVersion: 4, versionId, expectedRevision: 0, requestId: id(8), reason: 'Checked fictional finance vouchers',
    rows: [{ employeeId, payments: [{ paidOn: '2026-11-10', amount: '40.00', reference: 'F-VOUCHER-A' },
      { paidOn: '2026-11-10', amount: '43.00', reference: 'F-VOUCHER-B' }], socialInsurance: '10.00', housingFund: '5.00', incomeTax: '2.00',
      deductionReference: 'F-DEDUCTIONS', differenceReason: '', differenceReference: '' }] };
  const save = (body = input, who = editor) => service.saveComparison(batchId, body, { id: who });
  const submit = async () => {
    const comparison = (await save()).comparison;
    return service.submit({ batchId, expectedVersion: 4, firstMonth: '2026-11', reference: 'F-SIGNOFF', requestId: id(9),
      expectedComparisonRevision: comparison.revision, comparisonHash: comparison.hash }, { id: editor });
  };
  return { service, tx, configs, events, grants, input, batch, version, capture, save, submit };
}

describe('persistent historical comparison and frozen first-month evidence', () => {
  it('provides a controlled comparison endpoint in the readiness service', () => {
    expect(typeof fixture().service.saveComparison).toBe('function');
  });
  it('does not auto-match equal money paid on different dates without an explanation and evidence', async () => {
    const f = fixture(); f.input.rows[0].payments[0].paidOn = '2026-11-11'; f.input.rows[0].payments[1].paidOn = '2026-12-01';
    const result = await f.save();
    expect(result.comparison.rows[0]).toMatchObject({ dateDifference: true, status: 'difference', explained: false, difference: { net: '0.00' } });
    expect(result.summary).toMatchObject({ matched: 0, differences: 1, unexplained: 1, ready: false });
    await expect(f.submit()).rejects.toThrow(ConflictException);
    const next = clone(f.input); next.requestId = id(10); next.expectedRevision = 1;
    next.rows[0].differenceReason = 'Fictional finance date and deduction review'; next.rows[0].differenceReference = 'F-DATE-REVIEW';
    expect((await f.save(next)).summary).toMatchObject({ differences: 1, unexplained: 0, ready: true });
    expect(f.version.netSnapshot.payDate).toBe('2026-11-10');
  });
  it('matches multiple payments on the calculation date without a derived date difference', async () => {
    const f = fixture(); f.input.rows[0].payments.forEach((payment: any) => { payment.paidOn = '2026-11-10'; });
    const result = await f.save();
    expect(result.comparison.rows[0]).toMatchObject({ dateDifference: false, status: 'matched', explained: true });
    expect(result.summary).toMatchObject({ matched: 1, differences: 0, ready: true });
  });
  it('persists evidenced multiple actual dates and the current calculation binding without payment writes', async () => {
    const f = fixture();
    f.input.rows[0].payments[0].paidOn = '2026-11-11'; f.input.rows[0].payments[1].paidOn = '2026-11-15';
    f.input.rows[0].differenceReason = 'Fictional date evidence for independent review'; f.input.rows[0].differenceReference = 'F-DATE-REVIEW';
    const result = await f.save();
    expect(result.summary).toMatchObject({ total: 1, matched: 0, missing: 0, differences: 1, ready: true });
    expect(result.comparison.rows[0]).toMatchObject({ actualNet: '83.00', difference: { net: '0.00' } });
    expect(result.comparison.rows[0].payments.map((p: any) => p.paidOn)).toEqual(['2026-11-11', '2026-11-15']);
    expect((await f.service.comparison(batchId, { id: editor })).comparison).toEqual(result.comparison);
    expect(await f.service.comparisonSummary(batchId, { id: editor })).toMatchObject({ matched: 0, differences: 1, ready: true });
    await expect(f.service.comparison(batchId, { id: reviewer })).rejects.toThrow(ForbiddenException);
    await expect(f.service.comparisonSummary(batchId, { id: reviewer })).rejects.toThrow(ForbiddenException);
    expect(f.tx.payrollPayment.create).not.toHaveBeenCalled(); expect(f.tx.payrollNetPayment.create).not.toHaveBeenCalled();
  });
  it('distinguishes missing from explicit zero, and requires evidence for a difference', async () => {
    const f = fixture(); f.input.rows[0].incomeTax = null;
    expect((await f.save()).summary).toMatchObject({ missing: 1, ready: false });
    await expect(f.submit()).rejects.toThrow(ConflictException);
    const g = fixture(); g.input.rows[0].incomeTax = '0';
    expect((await g.save()).summary).toMatchObject({ missing: 0, differences: 1, unexplained: 1, ready: false });
    g.input.expectedRevision = 1; g.input.requestId = id(10);
    g.input.rows[0].differenceReason = 'Fictional reconciled tax timing'; g.input.rows[0].differenceReference = 'F-TAX-CHECK';
    expect((await g.save()).summary).toMatchObject({ differences: 1, unexplained: 0, ready: true });
  });
  it.each(['amount', 'date', 'scope', 'version', 'revision'])('rejects invalid %s and preserves the prior evidence', async fault => {
    const f = fixture(); await f.save(); const before = clone([...f.configs]);
    const next = clone(f.input); next.requestId = id(10); next.expectedRevision = 1;
    if (fault === 'amount') next.rows[0].payments[0].amount = '-1';
    if (fault === 'date') next.rows[0].payments[0].paidOn = '2026-02-30';
    if (fault === 'scope') next.rows[0].employeeId = id(99);
    if (fault === 'version') next.versionId = id(99);
    if (fault === 'revision') next.expectedRevision = 0;
    await expect(f.save(next)).rejects.toThrow(); expect(clone([...f.configs])).toEqual(before);
  });
  it('uses revision CAS and exact idempotency and stores immutable prior revisions', async () => {
    const f = fixture(); const first = await f.save();
    expect((await f.save()).comparison).toEqual(first.comparison); expect(f.events).toHaveLength(1);
    const next = clone(f.input); next.requestId = id(10); next.expectedRevision = 1; next.reason = 'Second verified voucher';
    const results = await Promise.allSettled([f.save(next), f.save({ ...next, requestId: id(11) })]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect([...f.configs.values()].filter(v => v.revision === 1).length).toBeGreaterThan(0);
    await expect(f.save({ ...f.input, reason: 'Changed replay' })).rejects.toThrow(ConflictException);
  });
  it('rejects cross-subject, revoked editors, unrelated reviewers and non-reconciliation batches', async () => {
    const f = fixture();
    await expect(f.save(f.input, approver)).rejects.toThrow(ForbiddenException);
    f.grants.delete(editor); await expect(f.save()).rejects.toThrow(ForbiddenException);
    f.grants.set(editor, ['payroll_edit']); f.batch.subjectId = id(99); await expect(f.save()).rejects.toThrow(ForbiddenException);
    f.batch.subjectId = subject; f.batch.purpose = 'formal'; await expect(f.save()).rejects.toThrow(ConflictException);
  });
  it('freezes full evidence for independent review and rejects source changes in flight', async () => {
    const f = fixture(), detail = await f.submit();
    expect(detail.comparison.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(await f.service.comparisonSummary(batchId, { id: reviewer })).toMatchObject({ matched: 1, ready: true });
    f.capture.sourceHash = 'f'.repeat(64);
    await expect(f.service.decide(id(9), { expectedVersion: 1, decision: 'approve', note: '' }, { id: reviewer })).rejects.toThrow(ConflictException);
    expect((await f.service.detail(id(9), { id: reviewer })).comparison).toEqual(detail.comparison);
  });
  it('blocks an in-flight signoff after facts change while retaining frozen historical detail', async () => {
    const f = fixture(), detail = await f.submit();
    const next = clone(f.input); next.requestId = id(10); next.expectedRevision = 1; next.reason = 'Correct voucher reference';
    next.rows[0].payments[0].reference = 'F-NEW-VOUCHER'; await f.save(next);
    await expect(f.service.decide(id(9), { expectedVersion: 1, decision: 'approve', note: '' }, { id: reviewer })).rejects.toThrow(ConflictException);
    expect((await f.service.detail(id(9), { id: reviewer })).comparison).toEqual(detail.comparison);
  });
  it('requires explicit revocation before changing facts under an approved receipt', async () => {
    const f = fixture(); await f.submit();
    await f.service.decide(id(9), { expectedVersion: 1, decision: 'approve', note: '' }, { id: reviewer });
    await f.service.decide(id(9), { expectedVersion: 2, decision: 'approve', note: '' }, { id: approver });
    const next = { ...clone(f.input), requestId: id(10), expectedRevision: 1, reason: 'Correction after signoff' };
    await expect(f.save(next)).rejects.toThrow(/撤销/);
    await f.service.revoke(id(9), { expectedVersion: 3, note: 'Recheck facts' }, { id: approver });
    await expect(f.save(next)).resolves.toHaveProperty('comparison.revision', 2);
  });
  it('keeps legacy signoff history readable but cannot approve it without actual-paid evidence', async () => {
    const f = fixture(); await f.submit();
    const key = `payroll_readiness_request:${id(9)}`, old = f.configs.get(key);
    delete old.comparison; old.schema = 1; old.requestHash = payrollReadinessRequestHash(old);
    expect((await f.service.detail(id(9), { id: reviewer })).comparison).toBeNull();
    await expect(f.service.decide(id(9), { expectedVersion: 1, decision: 'approve', note: '' }, { id: reviewer })).rejects.toThrow(ConflictException);
    await expect(f.service.decide(id(9), { expectedVersion: 1, decision: 'return', note: 'Need actual-paid evidence' }, { id: reviewer })).resolves.toHaveProperty('request.status', 'returned');
  });
  it('rechecks editor authority after the subject lock and before recording evidence', async () => {
    const f = fixture(); f.tx.$queryRaw.mockImplementation(async () => { f.grants.delete(editor); return []; });
    await expect(f.save()).rejects.toThrow(ForbiddenException); expect(f.configs.size).toBe(0);
  });
  it('rolls back evidence revisions and idempotency records when audit persistence fails', async () => {
    const f = fixture(); f.tx.payrollEvent.create.mockRejectedValueOnce(new Error('Audit unavailable'));
    await expect(f.save()).rejects.toThrow('Audit unavailable'); expect(f.configs.size).toBe(0);
  });
  it('requires the exact employee set without duplicates or omissions', async () => {
    const f = fixture(); f.input.rows.push(clone(f.input.rows[0]));
    await expect(f.save()).rejects.toThrow(ConflictException); expect(f.configs.size).toBe(0);
  });
  it('blocks a new signoff when no comparison exists or its submitted binding is stale', async () => {
    const f = fixture(), input = { batchId, expectedVersion: 4, firstMonth: '2026-11', reference: 'F-SIGNOFF', requestId: id(9),
      expectedComparisonRevision: 1, comparisonHash: 'e'.repeat(64) };
    await expect(f.service.submit(input, { id: editor })).rejects.toThrow(ConflictException);
    await f.save(); await expect(f.service.submit(input, { id: editor })).rejects.toThrow(ConflictException);
    expect([...f.configs.keys()].some(key => key.startsWith('payroll_readiness_request:'))).toBe(false);
  });
  it.each([null, '0'])('treats %s actual payment as missing or an evidenced explicit zero', async value => {
    const f = fixture(); f.input.rows[0].payments = value === null ? null : [{ paidOn: '2026-11-11', amount: value, reference: 'F-NO-PAYMENT' }];
    const result = await f.save(); expect(result.summary.missing).toBe(value === null ? 1 : 0);
    expect(result.comparison.rows[0].actualNet).toBe(value === null ? null : '0.00');
  });
  it('does not disclose candidate facts or frozen summary to an unrelated subject reviewer', async () => {
    const f = fixture(); await f.submit(); f.grants.set(id(99), ['payroll_review']);
    await expect(f.service.comparison(batchId, { id: id(99) })).rejects.toThrow(ForbiddenException);
    await expect(f.service.comparisonSummary(batchId, { id: id(99) })).rejects.toThrow(ForbiddenException);
    await expect(f.service.detail(id(9), { id: id(99) })).rejects.toThrow(ForbiddenException);
  });
  it('reports stale live sources as blocked instead of ready in the amount-free monthly summary', async () => {
    const f = fixture(); await f.save();
    expect(await f.service.comparisonSummary(batchId, { id: editor })).toMatchObject({ ready: true, fresh: true });
    f.capture.sourceHash = 'f'.repeat(64);
    const summary = await f.service.comparisonSummary(batchId, { id: editor });
    expect(summary).toMatchObject({ ready: false, fresh: false });
    expect(summary.blockedReason).toMatch(/变化/);
    expect(summary).not.toHaveProperty('comparison'); expect(summary).not.toHaveProperty('netSnapshot');
    expect(summary).not.toHaveProperty('rows');
  });
  it('checks current sources and current financial revision without exposing candidate details to a signer', async () => {
    const f = fixture(); await f.submit(); f.capture.sourceHash = 'f'.repeat(64);
    expect(await f.service.comparisonSummary(batchId, { id: reviewer })).toMatchObject({ ready: false, fresh: false });
    const g = fixture(); await g.submit();
    const next = { ...clone(g.input), requestId: id(10), expectedRevision: 1, reason: 'Rechecked finance reference' };
    await g.save(next);
    const summary = await g.service.comparisonSummary(batchId, { id: reviewer });
    expect(summary).toMatchObject({ ready: false, fresh: false }); expect(summary.blockedReason).toMatch(/证据/);
  });
});
