import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '@/common/guards/roles.guard';
import { PATH_METADATA } from '@nestjs/common/constants';
import { SysRole } from '@prisma/client';
import { HR_CAPABILITIES_KEY } from '@/common/decorators/hr-capabilities.decorator';
import { ROLES_KEY } from '@/common/decorators/roles.decorator';
import { CyclesController } from './cycles.controller';

describe('CyclesController schedule preview route', () => {
  it('registers the literal schedule-preview route before the :id route', () => {
    const methods = Object.getOwnPropertyNames(CyclesController.prototype);

    expect(Reflect.getMetadata(PATH_METADATA, CyclesController.prototype.previewSchedule)).toBe('schedule-preview');
    expect(methods.indexOf('previewSchedule')).toBeLessThan(methods.indexOf('findOne'));
  });

  it('registers the literal tracking-contexts route before the :id route', () => {
    const methods = Object.getOwnPropertyNames(CyclesController.prototype);
    const handler = (CyclesController.prototype as unknown as Record<string, object>).findTrackingContexts;

    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('tracking-contexts');
    expect(methods.indexOf('findTrackingContexts')).toBeLessThan(methods.indexOf('findOne'));
  });

  it('authorizes cycle review by explicit capability without a role fallback', () => {
    expect(Reflect.getMetadata(ROLES_KEY, CyclesController.prototype.review)).toBeUndefined();
    expect(Reflect.getMetadata(HR_CAPABILITIES_KEY, CyclesController.prototype.review)).toEqual(['cycle_plan_review']);
    const guard = new RolesGuard(new Reflector());
    const context = (sysRole: string, hrCapabilities: string[]) => ({ getClass: () => CyclesController, getHandler: () => CyclesController.prototype.review, switchToHttp: () => ({ getRequest: () => ({ user: { id: 'synthetic', sysRole, hrCapabilities, isAssessorOnly: false } }) }) }) as never;
    expect(guard.canActivate(context('employee', ['cycle_plan_review']))).toBe(true);
    for (const role of ['employee', 'hr', 'system_admin']) expect(() => guard.canActivate(context(role, []))).toThrow(ForbiddenException);
  });

  it('requires explicit cycle-plan edit for reminders', () => {
    const handler = (CyclesController.prototype as unknown as Record<string, object>).remindCycleReview;

    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id/review-reminder');
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(HR_CAPABILITIES_KEY, handler)).toEqual(['cycle_plan_edit']);
  });

  it('keeps system administrators on cycle creation without granting implicit HR ownership', () => {
    expect(Reflect.getMetadata(ROLES_KEY, CyclesController.prototype.create)).toEqual([
      SysRole.hr,
      SysRole.system_admin,
    ]);
    expect(Reflect.getMetadata(HR_CAPABILITIES_KEY, CyclesController.prototype.create)).toEqual([
      'cycle_plan_edit',
    ]);
  });

  it('limits the participant record to HR cycle-plan permissions', () => {
    const handler = (CyclesController.prototype as unknown as Record<string, unknown>).participantRecord;

    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, handler as object)).toEqual([SysRole.hr, SysRole.system_admin]);
    expect(Reflect.getMetadata(HR_CAPABILITIES_KEY, handler as object)).toEqual([
      'cycle_plan_edit',
      'cycle_plan_review',
    ]);
  });
});
