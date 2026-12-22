import { BusinessCapabilitiesService } from './business-capabilities.service';
import { PUBLISHED_RESULT_WHERE } from '@/tasks/result-publication';

const zeroCounts = {
  subordinates: 0,
  managedTasks: 0,
  deptHeadTasks: 0,
  approverTasks: 0,
  hrOwnedCycles: 0,
  probationReviewsAsManager: 0,
};

function createService() {
  const prisma = {
    user: { count: jest.fn(), groupBy: jest.fn(), findFirst: jest.fn().mockResolvedValue({ _count: zeroCounts }), findUnique: jest.fn() },
    department: { findMany: jest.fn().mockResolvedValue([]) },
    assessmentTask: { count: jest.fn(), groupBy: jest.fn() },
    assessmentCycle: { count: jest.fn(), groupBy: jest.fn() },
    performanceInterview: { count: jest.fn() },
    probationReview: { count: jest.fn() },
    confirmationApplication: { count: jest.fn().mockResolvedValue(0) },
  };
  return {
    service: new BusinessCapabilitiesService(prisma as never),
    prisma,
  };
}

describe('BusinessCapabilitiesService', () => {
  it('历史冻结关系保留查看入口，但不恢复办理权限或业务身份', async () => {
    const { service, prisma } = createService();
    prisma.user.findFirst
      .mockResolvedValueOnce({ _count: zeroCounts })
      .mockResolvedValueOnce({ _count: { deptHeadTasks: 1, approverTasks: 2, hrOwnedCycles: 3 } });

    await expect(service.getForUser({ id: 'historical-user', sysRole: 'employee', canViewAll: false })).resolves.toMatchObject({
      canViewDepartmentReview: true,
      canViewPerformanceCalibration: true,
      canViewPerformanceApproval: true,
      canReviewDepartment: false,
      canHandleHrCycle: false,
      canOperatePerformanceApproval: false,
      canManageTeam: false,
      canViewReports: false,
      canManageObjectives: false,
      identities: [],
    });
  });

  it.each([
    ['deptHeadTasks', 'canViewDepartmentReview'],
    ['approverTasks', 'canViewPerformanceApproval'],
    ['hrOwnedCycles', 'canViewPerformanceCalibration'],
  ] as const)('历史 %s 仅开放对应查看能力', async (relation, capability) => {
    const { service, prisma } = createService();
    prisma.user.findFirst
      .mockResolvedValueOnce({ _count: zeroCounts })
      .mockResolvedValueOnce({ _count: { ...zeroCounts, [relation]: 1 } });

    const result = await service.getForUser({ id: 'historical-user', sysRole: 'employee', canViewAll: false });
    expect(result).toMatchObject({
      canViewDepartmentReview: capability === 'canViewDepartmentReview',
      canViewPerformanceApproval: capability === 'canViewPerformanceApproval',
      canViewPerformanceCalibration: capability === 'canViewPerformanceCalibration',
      canReviewDepartment: false,
      canOperatePerformanceApproval: false,
      canHandleHrCycle: false,
      canManageTeam: false,
      canViewReports: false,
      canManageObjectives: false,
      identities: [],
    });
  });

  it('由实时组织关系和历史任务归属组合多个业务身份', async () => {
    const { service, prisma } = createService();
    prisma.user.findFirst.mockResolvedValueOnce({ _count: {
      subordinates: 2,
      managedTasks: 3,
      deptHeadTasks: 1,
      approverTasks: 4,
      hrOwnedCycles: 1,
      probationReviewsAsManager: 1,
    } });
    prisma.department.findMany.mockResolvedValue([
      {
        id: 'dept-led',
        name: '销售部',
        parentId: null,
        leaderId: 'user-1',
        leader: { name: '当前用户', directManagerId: 'approver-2', directManager: { name: '上级' } },
        approverId: null,
        approver: null,
      },
      {
        id: 'dept-approved',
        name: '运营部',
        parentId: null,
        leaderId: 'leader-2',
        leader: { name: '其他负责人', directManagerId: 'user-1', directManager: { name: '当前用户' } },
        approverId: null,
        approver: null,
      },
    ]);
    prisma.confirmationApplication.count.mockResolvedValue(1);

    await expect(service.getForUser({
      id: 'user-1',
      sysRole: 'employee',
      canViewAll: false,
    })).resolves.toEqual({
      canManageTeam: true,
      canReviewDepartment: true,
      canViewDepartmentReview: true,
      canViewPerformanceCalibration: true,
      canViewPerformanceApproval: true,
      canOperatePerformanceApproval: true,
      canHandleHrCycle: true,
      canHandleInterviews: false,
      canHandleProbationReviews: true,
      canHandleConfirmationApprovals: true,
      canViewReports: true,
      canManageObjectives: true,
      identities: [
        { type: 'performance_manager', label: '绩效直属上级', count: 5 },
        { type: 'department_leader', label: '部门负责人', count: 2 },
        { type: 'performance_approver', label: '分管领导', count: 5 },
        { type: 'cycle_hr_owner', label: '本周期 HR 负责人', count: 1 },
      ],
    });

    const active = {
      status: { notIn: ['closed', 'exempted'] },
      NOT: { status: 'confirmed', AND: [PUBLISHED_RESULT_WHERE] },
      isExempt: false,
    };
    const historical = {
      lifecycleStatus: 'active',
      employeeId: { not: 'user-1' },
      status: { in: ['confirmed', 'closed'] },
      AND: [PUBLISHED_RESULT_WHERE],
      isExempt: false,
    };
    expect(prisma.user.findFirst).toHaveBeenCalledTimes(2);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.user.findFirst).toHaveBeenNthCalledWith(1, {
      where: { id: 'user-1' },
      select: { _count: { select: {
        subordinates: { where: { directManagerId: 'user-1', deletedAt: null, status: { in: ['active', 'probation'] } } },
        managedTasks: { where: { managerId: 'user-1', ...active } },
        deptHeadTasks: { where: { deptHeadId: 'user-1', ...active } },
        approverTasks: { where: { approverId: 'user-1', ...active } },
        hrOwnedCycles: { where: { hrOwnerId: 'user-1', status: { not: 'closed' } } },
        probationReviewsAsManager: { where: { managerId: 'user-1', status: { not: 'closed' } } },
      } } },
    });
    expect(prisma.user.findFirst).toHaveBeenNthCalledWith(2, {
      where: { id: 'user-1' },
      select: { _count: { select: {
        deptHeadTasks: { where: { deptHeadId: 'user-1', ...historical } },
        approverTasks: { where: { approverId: 'user-1', ...historical } },
        hrOwnedCycles: { where: { hrOwnerId: 'user-1', status: 'closed' } },
      } } },
    });
    expect(prisma.department.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.department.findMany).toHaveBeenCalledWith({
      where: { isActive: true },
      select: { id: true, parentId: true, leaderId: true, approverId: true, leader: { select: { directManagerId: true } } },
    });
    expect(prisma.confirmationApplication.count).toHaveBeenCalledTimes(1);
    expect(prisma.confirmationApplication.count).toHaveBeenCalledWith({
      where: {
        workflowVersion: 2,
        submissionVersion: { gt: 0 },
        OR: [{ managerId: 'user-1' }, { hrId: 'user-1' }, { companyApproverId: 'user-1' }],
      },
    });
    expect(prisma.user.count).not.toHaveBeenCalled();
    expect(prisma.assessmentTask.count).not.toHaveBeenCalled();
    expect(prisma.assessmentTask.groupBy).not.toHaveBeenCalled();
    expect(prisma.assessmentCycle.count).not.toHaveBeenCalled();
    expect(prisma.probationReview.count).not.toHaveBeenCalled();
    expect(prisma.performanceInterview.count).not.toHaveBeenCalled();
  });

  it('canViewAll 只产生审批查看能力，不产生审批操作身份', async () => {
    const { service } = createService();

    await expect(service.getForUser({
      id: 'viewer-1',
      sysRole: 'chairman',
      canViewAll: true,
    })).resolves.toEqual({
      canManageTeam: false,
      canReviewDepartment: false,
      canViewPerformanceApproval: true,
      canViewDepartmentReview: false,
      canViewPerformanceCalibration: false,
      canOperatePerformanceApproval: false,
      canHandleHrCycle: false,
      canHandleInterviews: false,
      canHandleProbationReviews: false,
      canHandleConfirmationApprovals: false,
      canViewReports: true,
      canManageObjectives: false,
      identities: [],
    });
  });

  it('旧系统管理员也只有审批查看能力，不自动成为业务审批人', async () => {
    const { service } = createService();

    const capabilities = await service.getForUser({
      id: 'admin-1',
      sysRole: 'system_admin',
      canViewAll: false,
    });

    expect(capabilities.canViewPerformanceApproval).toBe(false);
    expect(capabilities.canOperatePerformanceApproval).toBe(false);
    expect(capabilities.canViewReports).toBe(false);
    expect(capabilities.canManageObjectives).toBe(false);
    expect(capabilities.identities).toEqual([]);
  });

  it('批量投影员工业务身份且不会逐人计算', async () => {
    const { service, prisma } = createService();
    prisma.user.groupBy.mockResolvedValue([
      { directManagerId: 'user-1', _count: { _all: 2 } },
    ]);
    prisma.department.findMany.mockResolvedValue([
      { id: 'dept-1', name: '销售部', parentId: null, leaderId: 'user-1', approverId: null },
      { id: 'dept-2', name: '运营部', parentId: null, leaderId: 'other', approverId: 'user-2' },
    ]);
    prisma.assessmentTask.groupBy
      .mockResolvedValueOnce([{ managerId: 'user-1', _count: { _all: 1 } }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ approverId: 'user-2', _count: { _all: 3 } }]);
    prisma.assessmentCycle.groupBy.mockResolvedValue([]);

    const result = await (service as any).getIdentitySummariesForUsers(['user-1', 'user-2']);

    expect(result.get('user-1')).toEqual([
      { type: 'performance_manager', label: '绩效直属上级', count: 3 },
      { type: 'department_leader', label: '部门负责人', count: 1 },
    ]);
    expect(result.get('user-2')).toEqual([
      { type: 'performance_approver', label: '分管领导', count: 4 },
    ]);
    expect(prisma.user.count).not.toHaveBeenCalled();
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });
});
