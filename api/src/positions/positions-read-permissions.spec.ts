import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SysRole } from '@prisma/client';
import { RolesGuard } from '@/common/guards/roles.guard';
import { PositionsController } from './positions.controller';

describe('position catalog read permissions', () => {
  const guard = new RolesGuard(new Reflector());
  const context = (sysRole: SysRole, hrCapabilities: string[]) => ({
    getClass: () => PositionsController,
    getHandler: () => PositionsController.prototype.findAll,
    switchToHttp: () => ({ getRequest: () => ({ user: { sysRole, hrCapabilities } }) }),
  }) as any;
  it.each(['organization_edit', 'employee_archive_edit', 'employee_archive_review'])('lets HR read with %s', capability => {
    expect(guard.canActivate(context(SysRole.hr_user, [capability]))).toBe(true);
  });
  it.each(['organization_edit', 'organization_review', 'employee_archive_view', 'employee_lifecycle_manage'])('lets explicitly granted employees read with %s', capability => {
    expect(guard.canActivate(context(SysRole.employee, [capability]))).toBe(true);
  });
  it('rejects an ungranted employee', () => {
    expect(() => guard.canActivate(context(SysRole.employee, []))).toThrow(ForbiddenException);
  });
});
