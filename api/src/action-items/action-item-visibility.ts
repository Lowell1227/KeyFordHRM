import { hasHrCapability } from '@/auth/hr-capabilities';
import { Prisma, SysRole } from '@prisma/client';
import { AuthUser } from '@/common/types/auth.types';

export function buildActionItemVisibilityWhere(
  viewer: AuthUser,
): Prisma.ActionItemWhereInput {
  if (hasHrCapability(viewer, 'performance_lifecycle_view') || hasHrCapability(viewer, 'performance_global_manage')) return {};

  return {
    OR: [
      { assigneeId: viewer.id },
      { createdBy: viewer.id },
      { objective: { ownerId: viewer.id } },
      { objective: { level: 'company' } },
    ],
  };
}
