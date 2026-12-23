import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PayrollDomain } from './payroll-contracts';

type Attribution = { employeeId: string; attributionMonth: string };

/** Check frozen attribution periods, including additional months, across formal payroll subjects. */
export async function assertNoCrossSubjectPayroll(
  tx: Prisma.TransactionClient,
  batch: { subjectId: string; purpose: string },
  domain: PayrollDomain,
  lines: readonly Attribution[],
): Promise<void> {
  if (batch.purpose !== 'formal' || domain !== 'formal' || !lines.length) return;
  const keys = [...new Map(lines.map(({ employeeId, attributionMonth }) => [
    `${employeeId}:${attributionMonth}`, { employeeId, attributionMonth },
  ])).values()];

  // The predicate and new allocations run in the same SERIALIZABLE transaction on submission.
  // A payment atomically replaces its existing allocation with the payment facts, so neither
  // a concurrent submission nor the lock-protected legacy settlement can observe a gap.
  // Only return an existence marker, never another subject's HR/payroll data.
  const conflicts = await tx.$queryRaw<Array<{ conflict: boolean }>>`
    WITH keys AS (
      SELECT "employeeId" AS employee_id, "attributionMonth" AS attribution_month
      FROM jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS k("employeeId" uuid, "attributionMonth" text)
    ), foreign_lines AS (
      SELECT l.id, l.version_id, l.employee_id, b.subject_id
      FROM keys k
      JOIN payroll_lines l USING (employee_id, attribution_month)
      JOIN payroll_versions v ON v.id = l.version_id
      JOIN payroll_batches b ON b.id = v.batch_id
      WHERE b.purpose = 'formal' AND b.subject_id <> ${batch.subjectId}::uuid
    )
    SELECT true AS conflict FROM payroll_reservations r
      JOIN keys k USING (employee_id, attribution_month)
      WHERE r.domain = 'formal' AND r.subject_id <> ${batch.subjectId}::uuid
    UNION ALL
    SELECT true AS conflict FROM payroll_opening_balances o
      JOIN keys k USING (employee_id, attribution_month)
      WHERE o.domain = 'formal' AND o.subject_id <> ${batch.subjectId}::uuid
        AND o.confirmed_at IS NOT NULL AND o.amount <> 0
    UNION ALL
    SELECT true AS conflict FROM foreign_lines l JOIN payroll_settlements s ON s.line_id = l.id
    UNION ALL
    SELECT true AS conflict FROM foreign_lines l JOIN payroll_net_reservations r
      ON r.version_id = l.version_id AND r.employee_id = l.employee_id AND r.subject_id = l.subject_id
      WHERE r.domain = 'formal'
    UNION ALL
    SELECT true AS conflict FROM foreign_lines l JOIN payroll_net_payments p
      ON p.version_id = l.version_id AND p.employee_id = l.employee_id AND p.subject_id = l.subject_id
      WHERE p.domain = 'formal'
    LIMIT 1`;
  if (conflicts.length) throw new ConflictException('工资归属或历史发薪记录待核，请核对后再办理');
}
