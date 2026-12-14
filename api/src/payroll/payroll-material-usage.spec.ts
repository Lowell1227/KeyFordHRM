import { payrollMaterialUsage } from './payroll-material-usage';
import { payrollHash } from './payroll-transaction';
import { payrollParameterDefinition } from './payroll-parameter-definition';
import { PayrollDataService } from './payroll-data.service';
import { ForbiddenException } from '@nestjs/common';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const rule = (id: string, version: number, from = '2037-01-01', to: string | null = null) => ({ id, version, subjectId: 'company', domain: 'formal',
  status: 'active', effectiveFrom: day(from), effectiveTo: to ? day(to) : null, config: {}, createdById: 'private-actor' });
const approved = (row: ReturnType<typeof rule>, previousParameterId: string | null = null) => ({ kind: 'rule', ruleId: row.id, standardId: null, parameterVersion: row.version,
  previousParameterId, snapshotHash: payrollHash(payrollParameterDefinition('rule', row as never)) });

describe('payroll material usage uses the calculation timeline', () => {
  it('shows an approved midmonth replacement as two precise segments, preserving the old record', () => {
    const old = rule('old', 9), next = rule('next', 2, '2037-01-16');
    const result = payrollMaterialUsage('company', '2037-01', [old, next] as never, [], [approved(old), approved(next, old.id)] as never, []);
    expect(result.timelines[0].segments).toEqual([
      { from: '2037-01-01', to: '2037-01-15', status: 'selected', parameterIds: ['old'] },
      { from: '2037-01-16', to: '2037-01-31', status: 'selected', parameterIds: ['next'] },
    ]);
    expect(result.records.map(row => row.id)).toEqual(['old', 'next']);
    expect(result.records.every(row => row.status === 'used')).toBe(true);
  });
  it('never resumes an ancestor when its approved successor expires', () => {
    const old = rule('old', 9), next = rule('next', 2, '2037-01-01', '2037-01-15');
    const result = payrollMaterialUsage('company', '2037-01', [old, next] as never, [], [approved(old), approved(next, old.id)] as never, []);
    expect(result.records.find(row => row.id === 'old')?.status).toBe('unused');
    expect(result.timelines[0].segments[1]).toEqual({ from: '2037-01-16', to: '2037-01-31', status: 'missing', parameterIds: [] });
  });
  it('shows overlapping independent versions as a conflict instead of selecting the highest version', () => {
    const first = rule('first', 1), last = rule('last', 99);
    const result = payrollMaterialUsage('company', '2037-01', [first, last] as never, [], [approved(first), approved(last)] as never, []);
    expect(result.timelines[0].segments[0].status).toBe('conflict');
    expect(result.records.every(row => row.status === 'conflict')).toBe(true);
  });
  it('marks missing or changed approval evidence as unverified and fails closed for cyclic lineage', () => {
    const first = rule('first', 1), next = rule('next', 2);
    expect(payrollMaterialUsage('company', '2037-01', [first] as never, [], [] as never, []).records[0].status).toBe('unverified');
    expect(payrollMaterialUsage('company', '2037-01', [first] as never, [], [{ ...approved(first), snapshotHash: 'changed' }] as never, []).records[0].status).toBe('unverified');
    const invalid = payrollMaterialUsage('company', '2037-01', [first, next] as never, [], [approved(first, next.id), approved(next, first.id)] as never, []);
    expect(invalid.timelines[0].segments).toEqual([{ from: '2037-01-01', to: '2037-01-31', status: 'invalid', parameterIds: [] }]);
    expect(invalid.records.every(row => row.status === 'unverified')).toBe(true);
  });
  it('limits personal standards to actual employment dates and never returns wage or user objects', () => {
    const standard = { ...rule('standard', 1), employeeId: 'employee', fixedMonthly: 'sensitive', performanceBase: null, performanceMode: 'none', evidence: 'private-evidence' };
    const release = { ...approved(standard), kind: 'standard', standardId: standard.id, ruleId: null, snapshotHash: payrollHash(payrollParameterDefinition('standard', standard as never)) };
    const result = payrollMaterialUsage('company', '2037-01', [], [standard] as never, [release] as never, [{ employeeId: 'employee', workDate: '2037-01-15' }]);
    expect(result.timelines.find(row => row.kind === 'standard')?.segments).toEqual([{ from: '2037-01-15', to: '2037-01-15', status: 'selected', parameterIds: ['standard'] }]);
    expect(JSON.stringify(result)).not.toMatch(/sensitive|private-actor|private-evidence|fixedMonthly|config/);
  });
  it('uses current company edit permission and narrows reads to month-end and scoped employment', async () => {
    const tx = { employmentRecord: { findMany: jest.fn(async () => []) }, payrollPolicy: { findMany: jest.fn(async () => []) },
      payrollStandard: { findMany: jest.fn(async () => []) }, payrollParameterRelease: { findMany: jest.fn(async () => []) } };
    const access = { assert: jest.fn(async () => undefined), maintenancePurpose: () => 'validation', assertDomain: jest.fn(async () => 'validation') };
    const data = new PayrollDataService({ $transaction: async (callback: (value: typeof tx) => unknown) => callback(tx) } as never, access as never);
    const actor = { id: 'editor' } as never;
    const result = await data.materialUsage('company', '2037-01', actor);
    expect(access.assert).toHaveBeenCalledWith(tx, actor, 'company', 'payroll_edit');
    expect(tx.payrollPolicy.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { subjectId: 'company', domain: 'validation', status: 'active', effectiveFrom: { lte: day('2037-01-31') } } }));
    expect(tx.payrollStandard.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ employeeId: { in: [] }, effectiveFrom: { lte: day('2037-01-31') } }) }));
    expect(result.records).toEqual([]);
    access.assert.mockRejectedValueOnce(new ForbiddenException('denied'));
    tx.payrollPolicy.findMany.mockClear();
    await expect(data.materialUsage('company', '2037-01', actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollPolicy.findMany).not.toHaveBeenCalled();
  });
});
