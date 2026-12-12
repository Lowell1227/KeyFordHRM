import { Prisma } from '@prisma/client';

type ApprovalVersion = { approvalPath: string[]; reviewerCount: number; sources?: unknown; approvalOnly?: boolean };

export function isApprovalOnlySource(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const source = raw as Record<string, unknown>;
  if ('months' in source) return Array.isArray(source.months) && source.months.length > 0 && source.months.every(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const nested = (value as Record<string, unknown>).sources;
    return !!nested && typeof nested === 'object' && !Array.isArray(nested) && !('months' in nested)
      && (nested as Record<string, unknown>).approvalMode === 'approval_only';
  });
  return source.approvalMode === 'approval_only';
}

export function validPayrollApprovalPath(version: ApprovalVersion, submitter?: string | null): boolean {
  const path = version.approvalPath, count = version.reviewerCount;
  return Array.isArray(path) && path.length > 0 && path.every(id => typeof id === 'string' && !!id)
    && new Set(path).size === path.length && (!submitter || !path.includes(submitter))
    && Number.isInteger(count) && count < path.length
    && (isApprovalOnlySource(version.sources) || version.approvalOnly === true ? count === 0 && typeof submitter === 'string' && !!submitter : count >= 1);
}

// Narrow readers need only a mode bit, never the salary/source JSON used to calculate a batch.
export async function hydratePayrollApprovalModes(tx: Prisma.TransactionClient, versions: Array<{ id: string; reviewerCount: number; approvalOnly?: boolean }>) {
  const targets = versions.filter(version => version.reviewerCount === 0);
  if (!targets.length) return;
  const ids = [...new Set(targets.map(version => version.id))];
  const rows = await tx.$queryRaw<Array<{ id: string; approvalOnly: boolean }>>`
    SELECT id, CASE WHEN sources ? 'months' THEN
      CASE WHEN jsonb_typeof(sources->'months') = 'array' THEN
        jsonb_array_length(sources->'months') > 0 AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(sources->'months') AS entry
          WHERE jsonb_typeof(entry) IS DISTINCT FROM 'object'
            OR jsonb_typeof(entry->'sources') IS DISTINCT FROM 'object'
            OR entry->'sources' ? 'months'
            OR entry->'sources'->>'approvalMode' IS DISTINCT FROM 'approval_only'
        ) ELSE FALSE END
      ELSE sources->>'approvalMode' = 'approval_only' END AS "approvalOnly"
    FROM payroll_versions WHERE id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})`;
  const direct = new Set(rows.filter(row => row.approvalOnly === true).map(row => row.id));
  for (const version of targets) version.approvalOnly = direct.has(version.id);
}
