import type { Paginated } from '@/common/dto/pagination.dto';
import type { OperationItem } from './operations.dto';

export interface OperationRows { visible: boolean; actionable: OperationItem[]; attention: OperationItem[] }

export const operationPath = (path: string, query: Record<string, string>) => `${path}?${new URLSearchParams(query)}`;

class PendingListChanged extends Error {}

// Retry one complete traversal on drift; never turn duplicated page boundaries into a smaller total.
export async function allOperationPages<T extends { id: string }>(read: (page: number, pageSize: number) => Promise<Pick<Paginated<T>, 'items' | 'total'>>): Promise<T[]> {
  for (let attempt = 0; ; attempt++) {
    const rows: T[] = [];
    const ids = new Set<string>();
    let total: number | undefined;
    try {
      for (let page = 1; ; page++) {
        const result = await read(page, 100);
        if (!Number.isSafeInteger(result.total) || result.total < 0
          || total !== undefined && result.total !== total || result.items.length > 100) {
          throw new PendingListChanged('Pending list changed; retry');
        }
        total = result.total;
        for (const item of result.items) {
          if (!item.id || ids.has(item.id)) throw new PendingListChanged('Pending list contains duplicate records');
          ids.add(item.id);
          rows.push(item);
        }
        if (rows.length > total) throw new PendingListChanged('Pending list exceeds total');
        if (rows.length === total) return rows;
        if (!result.items.length) throw new PendingListChanged('Pending list is incomplete');
      }
    } catch (error) {
      if (!(error instanceof PendingListChanged) || attempt >= 1) throw error;
    }
  }
}

export function currentPayrollStep(row: { status: string; submittedById: string | null; approvalPath: string[];
  approvalStep: number; reviewerCount: number }, actorId: string, capabilities: readonly string[]): boolean {
  return row.status === 'pending' && !!row.submittedById && row.submittedById !== actorId
    && Number.isInteger(row.approvalStep) && row.approvalStep >= 0 && row.approvalStep < row.approvalPath.length
    && row.reviewerCount >= 1 && row.reviewerCount < row.approvalPath.length
    && new Set(row.approvalPath).size === row.approvalPath.length && !row.approvalPath.includes(row.submittedById)
    && row.approvalPath[row.approvalStep] === actorId
    && capabilities.includes(row.approvalStep < row.reviewerCount ? 'payroll_review' : 'payroll_approve');
}
