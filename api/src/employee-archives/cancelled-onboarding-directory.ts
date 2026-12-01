import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';

// The caller selects formal employment history with approvedEmploymentSourceWhere.
// A pending employment created by profile approval does not yet count as service.
export const firstHireArrivalCount = {
  select: {
    employeeChangeRequests: {
      where: {
        intakeType: 'new_hire',
        requiresArrivalConfirmation: true,
        archivedAt: null,
        arrivalConfirmedAt: null,
        arrivalDate: null,
        onboardingStatus: { in: ['draft', 'submitted', 'pending_entry', 'cancelled'] },
        user: { is: { employeeChangeRequests: { none: { OR: [
          { arrivalConfirmedAt: { not: null } },
          { intakeType: 'reentry', cancelledAt: null, archivedAt: null },
        ] } } } },
      },
    },
  },
} satisfies Prisma.UserCountOutputTypeDefaultArgs;

export function firstHireArrivalUnconfirmed(person: {
  status: string; employmentHistory?: unknown[]; _count?: { employeeChangeRequests: number };
}) {
  return person.status === 'pending_entry' && !person.employmentHistory?.length && (person._count?.employeeChangeRequests ?? 0) > 0;
}

/** A cancelled first hire can retain its pending identity for reuse by a later application. */
export async function cancelledOnboardingIds(prisma: PrismaService, userIds?: string[]) {
  if (userIds?.length === 0) return new Map<string, string>();
  const rows = await prisma.$queryRaw<Array<{ userId: string; requestId: string }>>(Prisma.sql`
    SELECT DISTINCT ON (r.user_id) r.user_id AS "userId", r.id AS "requestId"
    FROM employee_data_change_requests r
    JOIN users u ON u.id = r.user_id
    WHERE u.status = 'pending_entry' AND u.archived_at IS NULL AND u.deleted_at IS NULL
      AND r.intake_type = 'new_hire' AND r.onboarding_status = 'cancelled' AND r.record_status = 'cancelled'
      AND r.requires_arrival_confirmation AND r.cancelled_at IS NOT NULL AND r.archived_at IS NULL
      AND r.arrival_confirmed_at IS NULL AND r.arrival_date IS NULL
      ${userIds ? Prisma.sql`AND r.user_id = ANY(${userIds}::uuid[])` : Prisma.empty}
      AND NOT EXISTS (
        SELECT 1 FROM employee_data_change_requests active
        WHERE active.archived_at IS NULL AND active.cancelled_at IS NULL AND active.intake_type IS NOT NULL
          AND active.onboarding_status IN ('draft','submitted','pending_entry','effective')
          AND (active.user_id = r.user_id OR (active.user_id IS NULL
               AND active.base_value #>> '{firstHireIdentity,userId}' = r.user_id::text))
      )
    ORDER BY r.user_id, r.cancelled_at DESC, r.id DESC
  `);
  return new Map(rows.map(row => [row.userId, row.requestId]));
}
