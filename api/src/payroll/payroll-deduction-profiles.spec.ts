import { ForbiddenException } from '@nestjs/common';
import { PayrollDataService } from './payroll-data.service';
import { fictionalDeductionsInput } from './payroll-deductions-preview.fixture';

function setup() {
  const rows: any[] = [], actor = { id: 'hr' } as any;
  const input = { subjectId: 'subject', employeeId: 'employee', payDate: '2035-12-10', settings: null as any };
  const facts = fictionalDeductionsInput({ ...input, month: '2035-11', gross: '10000' });
  const { subjectId, employeeId, payDate, gross, ...settings } = facts;
  const { subjectId: s, employeeId: e, year, ...opening } = settings.tax.opening;
  input.settings = { ...settings, tax: { ...settings.tax, opening } };
  const tx: any = { $queryRaw: jest.fn(), employmentRecord: { findFirst: jest.fn(async () => ({ userId: 'employee' })) },
    payrollDeductionProfile: { findFirst: jest.fn(async () => rows.at(-1) ?? null), findMany: jest.fn(async () => rows),
      updateMany: jest.fn(async ({ where, data }) => {
        const row = rows.find(item => item.id === where.id && item.subjectId === where.subjectId && item.domain === where.domain
          && item.createdById === where.createdById && item.version === where.version && !item.activatedAt && where.status.in.includes(item.status));
        if (row) Object.assign(row, data);
        return { count: Number(!!row) };
      }),
      create: jest.fn(async ({ data }) => { const row = { id: `00000000-0000-4000-8000-${String(rows.length).padStart(12, '0')}`, status: 'draft', ...data }; rows.push(row); return row; }) },
    payrollEvent: { create: jest.fn() } };
  const access = { maintenancePurpose: () => 'validation', assert: jest.fn(async (_tx, user) => { if (user.id !== actor.id) throw new ForbiddenException(); }), assertDomain: jest.fn(async () => 'validation') };
  const service = new PayrollDataService({ ...tx, $transaction: async work => work(tx) } as any, access as any);
  return { service, tx, rows, input, actor };
}
describe('deduction input versions', () => {
  it('creates a new draft for the exact payment identity without rewriting prior records', async () => {
    const s = setup(), first = await s.service.saveDeductions(s.input, s.actor), before = JSON.stringify(first);
    const second = await s.service.saveDeductions(s.input, s.actor);
    expect(first.version).toBe(1); expect(second.version).toBe(2); expect(second.status).toBe('draft');
    expect(JSON.stringify(first)).toBe(before); expect(second.effectiveFrom).toEqual(new Date(s.input.payDate));
    expect(s.tx.payrollEvent.create).toHaveBeenCalledTimes(2);
  });
  it('checks subject authority before reading private settings and rejects foreign employment', async () => {
    const s = setup(); await expect(s.service.deductions('subject', { id: 'administrator' } as any)).rejects.toThrow(ForbiddenException);
    expect(s.tx.payrollDeductionProfile.findMany).not.toHaveBeenCalled();
    s.tx.employmentRecord.findFirst.mockResolvedValue(null);
    await expect(s.service.saveDeductions(s.input, s.actor)).rejects.toThrow('不属于'); expect(s.rows).toEqual([]);
    expect(s.tx.employmentRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: {
      user: { deletedAt: null }, AND: [
      expect.any(Object), { userId: s.input.employeeId, contractSubjectId: s.input.subjectId,
        employeeStatus: { in: ['active', 'probation', 'resigned'] } },
      { effectiveFrom: { lte: new Date(s.input.payDate) }, OR: [{ entryDate: null }, { entryDate: { lte: new Date(s.input.payDate) } }] },
    ] } }));
    expect(s.tx.payrollDeductionProfile.create).not.toHaveBeenCalled();
    expect(s.tx.payrollEvent.create).not.toHaveBeenCalled();
  });
  it('replaces only the matching owned draft and records the source without overwriting settings', async () => {
    const { service, tx, input, actor, rows } = setup();
    const source = await service.saveDeductions(input, actor);
    const ref = { replacesDraftId: source.id, expectedVersion: source.version };
    const settings = JSON.stringify(source.settings);
    const replacement = await service.saveDeductions({ ...input, ...ref }, actor);
    expect(source.status).toBe('disabled');
    expect(JSON.stringify(source.settings)).toBe(settings);
    expect(replacement).toMatchObject({ status: 'draft', version: 2 });
    expect(tx.payrollEvent.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ metadata: expect.objectContaining({ replacedDraftId: source.id }) }),
    }));
    await expect(service.saveDeductions({ ...input, ...ref }, actor)).rejects.toThrow('原草稿已变化');
    expect(rows).toHaveLength(2);
  });
  it.each(['pending', 'active', 'foreign owner', 'foreign company', 'stale version'])('leaves a %s draft reference unchanged', async state => {
    const { service, tx, input, actor, rows } = setup();
    const source = await service.saveDeductions(input, actor);
    if (state === 'foreign owner') source.createdById = 'other-hr';
    if (state === 'foreign company') source.subjectId = 'other-subject';
    if (state === 'pending' || state === 'active') source.status = state;
    const before = JSON.stringify(source);
    await expect(service.saveDeductions({
      ...input, replacesDraftId: source.id, expectedVersion: state === 'stale version' ? source.version + 1 : source.version,
    }, actor)).rejects.toThrow('原草稿已变化');
    expect(JSON.stringify(source)).toBe(before);
    expect(rows).toHaveLength(1);
    expect(tx.payrollEvent.create).toHaveBeenCalledTimes(1);
  });
});
