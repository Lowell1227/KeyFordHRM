import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '@/common/types/auth.types';
import { PAYROLL_ITEM_CODES } from './payroll-contracts';
import { PayrollInsightsService } from './payroll-insights.service';

const actor = { id: 'viewer', loginMode: 'formal' } as AuthUser;
const month = '2027-01', prior = '2026-12', company = 'company';
const id = '12bb4ba4-f9aa-490a-95ca-d4d9ec332384', employeeId = 'employee';
const when = new Date('2026-11-01'), approvedAt = new Date('2027-02-03');
const job = { id, userId: employeeId, updatedAt: when, effectiveFrom: when, effectiveTo: null,
  dept: { id: 'department', name: '虚构研发部', updatedAt: when } };
function batch(period = month, value = '100.01', before = '0', key = 'batch'): any {
  const lines = PAYROLL_ITEM_CODES.map(itemCode => {
    const amount = new Prisma.Decimal(itemCode === 'fixed' ? value : '0');
    const paidBefore = new Prisma.Decimal(itemCode === 'fixed' ? before : '0');
    const identity = { employeeId, itemCode, attributionMonth: period };
    return { ...identity, id: key + itemCode, status: 'ready', amount, paidBefore, entitlement: paidBefore.plus(amount),
      settlements: [], reservation: amount.isZero() ? null : { ...identity, subjectId: company, domain: 'validation' } };
  });
  const sources = { subjectId: company, domain: 'validation', month: period, approvalMode: 'approval_only', employments: [
    { id, userId: employeeId, contractSubjectId: company, effectiveFrom: when.toISOString(), effectiveTo: null } ] };
  return { id: key, month: period, additionalMonths: [], payMonth: '2027-02', versions: [{
    id: key + 'v2', version: 2, createdAt: approvedAt, approvedAt, status: 'approved', gross: new Prisma.Decimal(value), issues: [],
    sources: { months: [{ month: period, sources }] }, netSnapshot: null, submittedById: 'owner', reviewerCount: 0,
    approvalPath: ['approver'], approvalStep: 1, decisions: [{ step: 0, actorId: 'approver', action: 'approve' }], lines,
  }] };
}

function setup(batches = [batch()], jobs = [job], cancelled: object[] = [], domain = 'validation') {
  const tx = { payrollBatch: { findMany: jest.fn().mockResolvedValue(batches) },
    payrollEvent: { findMany: jest.fn().mockResolvedValue(cancelled) }, employmentRecord: { findMany: jest.fn().mockResolvedValue(jobs) } };
  const access = { assert: jest.fn(), assertDomain: jest.fn().mockResolvedValue(domain), maintenancePurpose: () => domain };
  const service = new PayrollInsightsService({ $transaction: fn => fn(tx) } as any, access as any);
  return { tx, access, read: (user = actor) => service.read(company, month, user) };
}

describe('approved payroll insights', () => {
  it('checks payroll_view for this company before any query and scopes the latest calculation to the environment', async () => {
    const { read, access, tx } = setup();
    access.assert.mockRejectedValueOnce(new ForbiddenException());
    await expect(read()).rejects.toThrow(ForbiddenException);
    expect(access.assert).toHaveBeenCalledWith(tx, actor, company, 'payroll_view');
    expect(tx.payrollBatch.findMany).not.toHaveBeenCalled();
    await read();
    expect(access.assertDomain).toHaveBeenCalledWith(tx, 'validation');
    expect(tx.payrollBatch.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { subjectId: company, purpose: 'validation', status: 'approved',
        OR: [{ month: { in: [month, prior] } }, { additionalMonths: { hasSome: [month, prior] } }] },
      select: expect.objectContaining({ versions: expect.objectContaining({ take: 1, orderBy: { version: 'desc' } }) }),
    }));
    expect(tx.employmentRecord.findMany.mock.calls[0][0].where).toEqual({ contractSubjectId: company, id: { in: [id] } });
    const formal = setup([], [], [], 'formal');
    await expect(formal.read({ ...actor, loginMode: 'test' })).rejects.toThrow(ForbiddenException);
    expect(formal.tx.payrollBatch.findMany).not.toHaveBeenCalled();
    await formal.read();
    expect(formal.tx.payrollBatch.findMany.mock.calls[0][0].where.purpose).toBe('formal');
  });

  it('uses the attribution month, separates cross-year comparisons and discloses no employee or raw salary lines', async () => {
    const value = batch(), extra = batch(prior, '75.10');
    const version = value.versions[0];
    value.additionalMonths = [prior];
    version.sources.months.push(extra.versions[0].sources.months[0]);
    version.lines.push(...extra.versions[0].lines);
    version.gross = new Prisma.Decimal('175.11');
    const result = await setup([value]).read();
    expect(result).toMatchObject({ previous: { month: prior, summary: { gross: '75.10' } }, change: '24.91',
      current: { summary: { gross: '100.01', people: 1, departments: [{ name: job.dept.name, people: 1, gross: '100.01' }] } } });
    expect(JSON.stringify(result)).not.toMatch(/employee|approver|sources|paidBefore|settlements|12bb4ba4/);
  });

  it('adds only corrections to already settled amounts and counts each person once', async () => {
    const original = batch(), corrected = batch(month, '-10.02', '100.01', 'correction');
    corrected.versions[0].approvedAt = new Date(+approvedAt + 1);
    const line = original.versions[0].lines[0];
    line.settlements = [{ amount: line.amount }];
    line.reservation = null;
    const result = await setup([corrected, original]).read();
    expect(result.current.summary).toMatchObject({ gross: '89.99', people: 1, batches: 2 });
    expect(result.previous).toEqual({ month: prior, review: false, summary: null });
    expect(result.change).toBeNull();
  });

  it('excludes cancelled remainders but retains the paid part exactly once', async () => {
    const original = batch(), line = original.versions[0].lines[0];
    const cancelled = [{ batchId: original.id, version: 2, metadata: { lineId: line.id } }];
    line.reservation = null;
    expect((await setup([original], [job], cancelled).read()).current.summary).toBeNull();
    line.settlements.push({ amount: new Prisma.Decimal('55.78') });
    const result = await setup([original, batch(month, '40', '55.78', 'new')], [job], cancelled).read();
    expect(result.current.summary?.gross).toBe('95.78');
  });

  it('keeps missing or changed departments unallocated and never reads the current user department', async () => {
    for (const jobs of [[], [{ ...job, updatedAt: new Date(+approvedAt + 1) }]]) {
      const result = await setup([batch()], jobs).read();
      expect(result.current.summary?.departments).toEqual([{ name: null, gross: '100.01', people: 1 }]);
    }
  });

  it('never displays partial totals for a broken approval, duplicated item, unsupported purpose or conflicting correction', async () => {
    for (const mutate of [
      v => v.lines.pop(), v => v.lines[0].amount = null, v => v.lines[0].itemCode = 'overtime', v => v.voidedAt = approvedAt,
      v => v.sources.months[0].sources.subjectId = 'other', v => v.sources.months[0].sources.domain = 'formal',
      v => v.decisions[0].actorId = 'other', v => v.gross = new Prisma.Decimal(0), v => v.lines[0].reservation = null,
      v => v.lines[0].reservation.domain = 'formal', v => v.approvalStep = 0, v => v.status = 'pending',
    ]) {
      const invalid = batch();
      mutate(invalid.versions[0]);
      const result = await setup([invalid]).read();
      expect(result.current).toMatchObject({ review: true, summary: null });
      expect(result.change).toBeNull();
    }
  });

  it('blocks a second arrangement on a pending item instead of counting it twice', async () => {
    const result = await setup([batch(), batch(month, '1.00', '0', 'duplicate')]).read();
    expect(result.current).toMatchObject({ review: true, summary: null });
  });

  it('marks a genuinely empty month separately from an incomplete month and from a real zero result', async () => {
    expect((await setup([]).read()).current).toEqual({ month, summary: null, review: false });
    const inactive = batch(prior);
    inactive.versions[0].issues = ['missing'];
    const result = await setup([batch(month, '0'), inactive]).read();
    expect(result.current.summary?.gross).toBe('0.00');
    expect(result.previous).toEqual({ month: prior, review: true, summary: null });
    expect(result.change).toBeNull();
  });
});
