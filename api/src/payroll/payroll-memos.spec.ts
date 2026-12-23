import { ConflictException, ForbiddenException } from '@nestjs/common';
import { PayrollMemosService } from './payroll-memos.service';
import type { AuthUser } from '@/common/types/auth.types';

const actor = { id: 'operator', loginMode: 'formal' } as AuthUser;
const input = { subjectId: 'company', month: '2026-10', version: 0, done: false, id: 'record', title: '  待核  ', note: '内部事项' };
const key = { id: input.id, actorId: actor.id, domain: 'validation', month: input.month, subjectId: input.subjectId };
const record = { ...input, ...key, title: '待核', version: 1 };
function setup() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    payrollMemo: {
      findFirst: jest.fn(), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]),
      findFirstOrThrow: jest.fn().mockResolvedValue(record),
      createMany: jest.fn().mockResolvedValue({ count: 1 }), updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payrollEvent: { create: jest.fn() },
  };
  const db = { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) };
  const access = { assert: jest.fn(), assertDomain: jest.fn().mockResolvedValue('validation'), maintenancePurpose: jest.fn() };
  return { tx, access, service: new PayrollMemosService(db as never, access as never) };
}
describe('personal payroll memos', () => {
  it('keeps search and unfinished carryover within one actor, subject and domain', async () => {
    const { service, tx, access } = setup();
    await service.search({ ...input, includePrevious: true, keyword: ' %_ ', page: 2, pageSize: 10 }, actor);
    const where = tx.payrollMemo.count.mock.calls[0][0].where;
    expect(where).toMatchObject({
      subjectId: 'company', actorId: actor.id, domain: 'validation', done: false,
      OR: [{ month: '2026-10' }, { month: { lt: '2026-10' }, done: false }],
    });
    expect(where.AND.OR[0].title.contains).toBe('\\%\\_');
    expect(tx.payrollMemo.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, skip: 10, take: 10 }));
    expect(access.assert).toHaveBeenCalledWith(tx, actor, 'company', 'payroll_edit');
  });
  it('rejects guessed ids from another operator or company without disclosing content', async () => {
    const { service, tx } = setup();
    for (const [subjectId, user] of [['other', actor], ['company', { ...actor, id: 'another' }]] as const) {
      await expect(service.save({ ...input, subjectId, version: 1 }, user)).rejects.toThrow(ConflictException);
      expect(tx.payrollMemo.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { ...key, subjectId, actorId: user.id } }));
    }
    tx.payrollMemo.createMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.save(input, actor)).rejects.toThrow(ConflictException);
    expect(tx.payrollMemo.updateMany).not.toHaveBeenCalled();
    expect(tx.payrollEvent.create).not.toHaveBeenCalled();
  });
  it('checks access after acquiring locks and rejects lost access', async () => {
    const { service, tx, access } = setup();
    access.assert.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ForbiddenException());
    await expect(service.save(input, actor)).rejects.toThrow(ForbiddenException);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(tx.payrollMemo.findFirst).not.toHaveBeenCalled();
  });
  it('does not grant admin access and rejects test sessions in formal mode', async () => {
    const { service, tx, access } = setup();
    access.assert.mockRejectedValue(new ForbiddenException());
    await expect(service.search(input, { ...actor, sysRole: 'system_admin' } as AuthUser)).rejects.toThrow(ForbiddenException);
    access.assertDomain.mockResolvedValue('formal');
    access.assert.mockResolvedValue(undefined);
    await expect(service.search(input, { id: 'other' } as AuthUser)).rejects.toThrow(ForbiddenException);
    expect(tx.payrollMemo.count).not.toHaveBeenCalled();
  });
  it('trims, audits without text and handles retries exactly once', async () => {
    const { service, tx } = setup();
    await service.save(input, actor);
    expect(tx.payrollMemo.createMany).toHaveBeenCalledWith({ data: [{ ...key, title: record.title, note: record.note, done: false }], skipDuplicates: true });
    expect(tx.payrollEvent.create.mock.calls[0][0].data.metadata).toEqual({ month: input.month, domain: 'validation', memoId: input.id, done: false });
    tx.payrollMemo.findFirst.mockResolvedValue(record);
    await service.save(input, actor);
    await expect(service.save({ ...input, note: 'new' }, actor)).rejects.toThrow(ConflictException);
    expect(tx.payrollEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.payrollMemo.createMany).toHaveBeenCalledTimes(1);
  });
  it('requires the last seen version when completing an earlier item', async () => {
    const { service, tx } = setup();
    tx.payrollMemo.findFirst.mockResolvedValue(record);
    await service.save({ ...input, version: 1, done: true }, actor);
    expect(tx.payrollMemo.updateMany).toHaveBeenCalledWith({
      where: { ...key, version: 1 }, data: { title: record.title, note: record.note, done: true, version: { increment: 1 } },
    });
  });
});
