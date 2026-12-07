import { Prisma } from '@prisma/client';

describe('safe operation-source read service', () => {
  function fixture() {
    const { OperationSourceService } = require('./operation-source.service');
    const queries: any[] = [];
    const db = { $queryRaw: jest.fn(async (...args: any[]) => {
      const sql = Array.isArray(args[0]) ? Prisma.sql(args[0], ...args.slice(1)) : args[0];
      queries.push(sql);
      return sql.sql.includes('count(*)') ? [{ total: 0 }] : [];
    }), $transaction: async (work: any) => work(db) };
    return { service: new OperationSourceService(db), db, queries };
  }

  it('rejects invalid mode, invalid ids and overlarge result windows', async () => {
    const { service, db } = fixture();
    await expect(service.list({ createdLoginMode: 'anything' })).rejects.toThrow();
    await expect(service.list({ pageSize: 101 })).rejects.toThrow();
    await expect(service.list({ page: 100001 })).rejects.toThrow();
    await expect(service.events('not-a-uuid', {})).rejects.toThrow();
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('uses bounded pagination, parameterized filters and only safe metadata projections', async () => {
    const { service, queries } = fixture();
    const result = await service.list({ page: 2, pageSize: 20, tableName: 'talent_candidates', createdLoginMode: 'test', hasTestMutation: true });
    expect(result).toEqual({ items: [], total: 0, page: 2, pageSize: 20 });
    const query = queries.find(sql => sql.sql.includes('ORDER BY'));
    expect(query.values).toEqual(expect.arrayContaining(['talent_candidates', 'test', 20]));
    expect(query.sql).not.toContain('talent_candidates');
    expect(query.sql).not.toMatch(/SELECT\s+\*|old_value|new_value|password|token|record_key_hash/i);
  });
});
