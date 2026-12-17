import { SysRole } from '@prisma/client';
import { AuthUser } from '@/common/types/auth.types';
import { buildActionItemVisibilityWhere } from './action-item-visibility';

const viewer: AuthUser = {
  id: 'employee-1',
  name: 'Employee',
  sysRole: SysRole.employee,
  deptId: 'dept-1',
  isAssessorOnly: false,
  canViewAll: false,
};

describe('buildActionItemVisibilityWhere', () => {
  it('preserves the existing non-admin read predicate', () => {
    expect(buildActionItemVisibilityWhere(viewer)).toEqual({
      OR: [
        { assigneeId: 'employee-1' },
        { createdBy: 'employee-1' },
        { objective: { ownerId: 'employee-1' } },
        { objective: { level: 'company' } },
      ],
    });
  });

  it.each([SysRole.hr, SysRole.system_admin])(
    'keeps role-only %s within the original employee scope',
    (sysRole) => {
      expect(buildActionItemVisibilityWhere({ ...viewer, sysRole })).toEqual(buildActionItemVisibilityWhere(viewer));
    },
  );
  it.each(['performance_lifecycle_view', 'performance_global_manage'])('gives explicit %s a global read predicate', capability => {
    expect(buildActionItemVisibilityWhere({ ...viewer, hrCapabilities: [capability] })).toEqual({});
    expect(buildActionItemVisibilityWhere({ ...viewer, hrCapabilities: [capability], isAssessorOnly: true })).toEqual(buildActionItemVisibilityWhere(viewer));
  });

});
