import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SysRole } from '@prisma/client';
import { RolesGuard } from '@/common/guards/roles.guard';
import { TalentsController } from './talents.controller';
import { TalentSharesController } from './talent-shares.controller';
import { TalentInterviewsController } from './talent-interviews.controller';
import { TalentManagementGuard } from './talent-management.guard';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import type { AuthUser } from '@/common/types/auth.types';

/**
 * 全量读取支持独立招聘查看能力，维护需要明确招聘经办能力；
 * /talents/shares/:token 只要求登录（被分享人是部门负责人，不能被 HR 角色挡住）。
 * 用真实 Reflector + 真实守卫，读控制器上真实的装饰器元数据。
 */

function context(handler: unknown, cls: unknown, user: AuthUser | undefined) {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as never;
}

function user(sysRole: SysRole, hrCapabilities: string[] = []): AuthUser {
  return {
    id: 'user-1', name: '测试用户', sysRole, deptId: null,
    isAssessorOnly: false, canViewAll: false, hrCapabilities, authVersion: 0, loginMode: 'formal',
  };
}

describe('人才库权限边界（RolesGuard + 真实路由元数据）', () => {
  const guard = new RolesGuard(new Reflector());
  const services = {
    talents: {}, files: {}, followUps: {}, shares: {}, storage: {},
  };
  const controller = new TalentsController(
    services.talents as never, services.files as never,
    services.followUps as never, services.shares as never,
  );

  it('grants only daily recruitment routes to an explicitly authorized employee operator', () => {
    const actor = user(SysRole.employee, ['recruitment_edit']);
    for (const handler of [controller.list, controller.detail, controller.applicationPositions, controller.checkPhone, controller.create,
      controller.update, controller.bindFile, controller.unbindFile, controller.addFollowUp, controller.cancelFollowUpPlan, controller.listFollowUps]) {
      expect(guard.canActivate(context(handler, TalentsController, actor))).toBe(true);
    }
    for (const handler of [controller.exportApplications, controller.remove, controller.deleteImpact, controller.createShare, controller.revokeShare, controller.shareRecipients, controller.convert]) {
      expect(() => guard.canActivate(context(handler, TalentsController, actor))).toThrow(ForbiddenException);
    }
    const interviews = new TalentInterviewsController({} as never);
    for (const handler of [interviews.create, interviews.update, interviews.cancel, interviews.complete, interviews.retrySync]) {
      expect(guard.canActivate(context(handler, TalentInterviewsController, actor))).toBe(true);
    }
  });
  it('grants management explicitly without expanding export or hiring authority', () => {
    const actor = user(SysRole.employee, ['recruitment_manage']);
    for (const handler of [controller.remove, controller.deleteImpact, controller.createShare, controller.revokeShare, controller.shareRecipients]) {
      expect(guard.canActivate(context(handler, TalentsController, actor))).toBe(true);
    }
    expect(() => guard.canActivate(context(controller.exportApplications, TalentsController, actor))).toThrow(ForbiddenException);
  });
  const sharesController = new TalentSharesController(services.shares as never, services.storage as never);

  const deniedRoles: SysRole[] = [SysRole.employee, SysRole.manager, SysRole.dept_head, SysRole.vp];
  const hrOnlyHandlers: Array<[string, unknown]> = [
    ['列表', controller.list],
    ['手机号查重', controller.checkPhone],
    ['新增', controller.create],
    ['详情', controller.detail],
    ['编辑', controller.update],
    ['删除', controller.remove],
    ['绑定简历', controller.bindFile],
    ['解绑简历', controller.unbindFile],
    ['记跟进', controller.addFollowUp],
    ['取消跟进安排', controller.cancelFollowUpPlan],
    ['跟进列表', controller.listFollowUps],
    ['标记已入职', controller.convert],
    ['创建分享', controller.createShare],
    ['撤销分享', controller.revokeShare],
  ];

  it.each(deniedRoles)('普通角色 %s 访问任何 /talents 接口都被 403 拦截', (role) => {
    for (const [, handler] of hrOnlyHandlers) {
      expect(() => guard.canActivate(context(handler, TalentsController, user(role))))
        .toThrow(ForbiddenException);
    }
  });

  it('HR and technical administrator roles alone do not grant recruitment access', () => {
    for (const role of [SysRole.hr, SysRole.system_admin]) for (const [, handler] of hrOnlyHandlers) {
      expect(() => guard.canActivate(context(handler, TalentsController, user(role)))).toThrow(ForbiddenException);
      expect(guard.canActivate(context(handler, TalentsController, user(role, ['recruitment_manage'])))).toBe(true);
    }
  });

  it.each([SysRole.employee, SysRole.manager, SysRole.dept_head, SysRole.vp, SysRole.hr_user])('explicit recruitment reader %s can only access talent read routes', role => {
    const actor = user(role, ['recruitment_view']);
    for (const handler of [controller.list, controller.detail, controller.applicationPositions, controller.checkPhone, controller.listFollowUps]) {
      expect(guard.canActivate(context(handler, TalentsController, actor))).toBe(true);
    }
    for (const handler of [controller.create, controller.update, controller.remove, controller.bindFile, controller.unbindFile,
      controller.addFollowUp, controller.cancelFollowUpPlan, controller.convert, controller.createShare, controller.revokeShare, controller.shareRecipients, controller.exportApplications]) {
      expect(() => guard.canActivate(context(handler, TalentsController, actor))).toThrow(ForbiddenException);
    }
  });

  it('blocks mixed assessor-only identities at talent management without blocking token shares', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, TalentsController)).toContain(TalentManagementGuard);
    expect(Reflect.getMetadata(GUARDS_METADATA, TalentSharesController) ?? []).not.toContain(TalentManagementGuard);
    const management = new TalentManagementGuard();
    for (const role of [SysRole.hr, SysRole.system_admin, SysRole.hr_user, SysRole.employee]) {
      const actor = { ...user(role, ['recruitment_view', 'employee_archive_edit']), isAssessorOnly: true };
      for (const [, handler] of hrOnlyHandlers) {
        expect(() => management.canActivate(context(handler, TalentsController, actor))).toThrow(ForbiddenException);
      }
    }
  });

  it('checks fresh talent-read eligibility before returning follow-up history', async () => {
    const actor = user(SysRole.employee, ['recruitment_view']);
    const talents = { assertRead: jest.fn().mockRejectedValue(new ForbiddenException()) };
    const followUps = { list: jest.fn().mockResolvedValue([{ content: 'Synthetic follow-up' }]) };
    const sut = new TalentsController(talents as never, {} as never, followUps as never, {} as never);
    await expect(sut.listFollowUps('candidate', actor)).rejects.toThrow(ForbiddenException);
    expect(followUps.list).not.toHaveBeenCalled();
    talents.assertRead.mockResolvedValue(undefined);
    await expect(sut.listFollowUps('candidate', actor)).resolves.toEqual([{ content: 'Synthetic follow-up' }]);
    expect(talents.assertRead).toHaveBeenLastCalledWith(actor);
  });

  it('archive editing and reviewing never grant recruitment access', () => {
    for (const capability of ['employee_archive_edit', 'employee_archive_review']) for (const [, handler] of hrOnlyHandlers) {
      expect(() => guard.canActivate(context(handler, TalentsController, user(SysRole.employee, [capability])))).toThrow(ForbiddenException);
    }
  });

  it('分享视图 /talents/shares/:token 只要求登录：部门负责人/经理/员工均可达（白名单在服务层）', () => {
    for (const role of [SysRole.dept_head, SysRole.manager, SysRole.employee, SysRole.hr_user]) {
      expect(guard.canActivate(context(sharesController.view, TalentSharesController, user(role)))).toBe(true);
      expect(guard.canActivate(context(sharesController.downloadFile, TalentSharesController, user(role)))).toBe(true);
    }
  });

  it('未登录用户无法通过守卫（无 user 即不满足角色/能力）', () => {
    expect(() => guard.canActivate(context(controller.list, TalentsController, undefined))).toThrow(ForbiddenException);
  });

  it('recruitment viewing does not allow creation, follow-up, forwarding, deletion or invitation editing', () => {
    const reviewer = user(SysRole.employee, ['recruitment_view']);
    for (const handler of [controller.list, controller.detail, controller.listFollowUps]) {
      expect(guard.canActivate(context(handler, TalentsController, reviewer))).toBe(true);
    }
    for (const handler of [controller.create, controller.update, controller.remove, controller.deleteImpact, controller.addFollowUp, controller.cancelFollowUpPlan, controller.createShare, controller.revokeShare]) {
      expect(() => guard.canActivate(context(handler, TalentsController, reviewer))).toThrow(ForbiddenException);
    }
    const interviews = new TalentInterviewsController({} as never);
    for (const actor of [reviewer, user(SysRole.employee)]) {
      for (const handler of [interviews.create, interviews.update, interviews.cancel, interviews.complete, interviews.retrySync]) {
        expect(() => guard.canActivate(context(handler, TalentInterviewsController, actor))).toThrow(ForbiddenException);
      }
      for (const handler of [interviews.list, interviews.detail]) {
        expect(guard.canActivate(context(handler, TalentInterviewsController, actor))).toBe(true);
      }
    }
  });
});
