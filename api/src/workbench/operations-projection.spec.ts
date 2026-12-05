import { allOperationPages } from './operations-projection';

const rows = Array.from({ length: 101 }, (_, index) => ({ id: `item-${index}` }));
const stablePage = (page: number) => ({ total: 101, items: rows.slice((page - 1) * 100, page * 100) });

describe('complete workbench pagination', () => {
  it('reads all 101 unique records without an extra query', async () => {
    const read = jest.fn(async (page: number) => stablePage(page));
    expect(await allOperationPages(read)).toEqual(rows);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('restarts the entire traversal once when a constant-total page boundary drifts', async () => {
    let calls = 0;
    const read = jest.fn(async (page: number) => ++calls === 2
      ? { total: 101, items: [rows[99]] } : stablePage(page));
    expect(await allOperationPages(read)).toEqual(rows);
    expect(read.mock.calls.map(call => call[0])).toEqual([1, 2, 1, 2]);
  });

  it('rejects persistent drift instead of returning an undersized ready count', async () => {
    const read = jest.fn(async (page: number) => page === 1 ? stablePage(page)
      : { total: 101, items: [rows[99]] });
    await expect(allOperationPages(read)).rejects.toThrow('Pending list');
    expect(read).toHaveBeenCalledTimes(4);
  });

  it.each([
    { total: 1, items: rows.slice(0, 2) },
    { total: 2, items: [rows[0], rows[0]] },
    { total: 1, items: [] },
    { total: -1, items: [] },
  ])('rejects inconsistent page metadata %#', async result => {
    const read = jest.fn().mockResolvedValue(result);
    await expect(allOperationPages(read)).rejects.toThrow();
    expect(read.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('does not replay permission or network errors', async () => {
    const read = jest.fn().mockRejectedValue(new Error('Forbidden'));
    await expect(allOperationPages(read)).rejects.toThrow('Forbidden');
    expect(read).toHaveBeenCalledTimes(1);
  });
});
