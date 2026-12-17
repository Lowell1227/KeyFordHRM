import { AccountType, Prisma, SysRole } from '@prisma/client';
import { createHash } from 'crypto';
import { LaunchService } from './launch.service';
import { AuthUser } from '@/common/types/auth.types';
import { approvedEmploymentSourceWhere } from '@/employee-archives/employment-timeline';

describe('LaunchService preflight', () => {
  const cycleId = '55555555-5555-4555-8555-555555555555';
  const companyFinalApproverId = '88888888-8888-4888-8888-888888888888';
  const operator = {
    id: '11111111-1111-4111-8111-111111111111',
    sysRole: SysRole.employee, hrCapabilities: ['cycle_plan_edit', 'performance_global_manage'], authVersion: 0, loginMode: 'formal', isAssessorOnly: false,
    deptId: null,
    canViewAll: true,
  } as AuthUser;

  let tx: any;
  let prisma: any;
  let service: LaunchService;
  let notificationsService: { create: jest.Mock; getCycleReviewReminderCooldownUntil: jest.Mock };

  const candidate = {
    id: '22222222-2222-4222-8222-222222222222',
    name: '测试员工',
    deptId: '33333333-3333-4333-8333-333333333333',
    directManagerId: '44444444-4444-4444-8444-444444444444',
    directManager: { name: '直属上级' },
    entryDate: new Date('2020-01-01T00:00:00.000Z'),
    leaveDate: null,
    status: 'active',
    deletedAt: null,
    archivedAt: null,
  };
  const activeCandidate = { ...candidate, status: 'active' };
  const companyFinalApprover = {
    ...candidate,
    id: companyFinalApproverId,
    name: '李宏',
    directManagerId: null,
    directManager: null,
    status: 'active',
    deletedAt: null,
  };

  const periodSchedules = [
    {
      periodKey: '2027-01',
      periodType: 'month',
      sequence: 1,
      periodStart: new Date('2027-01-01T00:00:00.000Z'),
      periodEnd: new Date('2027-01-31T00:00:00.000Z'),
      selfEvalOpenAt: new Date('2027-02-01T01:00:00.000Z'),
      selfEvalDueAt: new Date('2027-02-03T10:00:00.000Z'),
      managerDueAt: new Date('2027-02-08T10:00:00.000Z'),
      isException: false,
    },
    {
      periodKey: '2027-02',
      periodType: 'month',
      sequence: 2,
      periodStart: new Date('2027-02-01T00:00:00.000Z'),
      periodEnd: new Date('2027-02-28T00:00:00.000Z'),
      selfEvalOpenAt: new Date('2027-03-01T01:00:00.000Z'),
      selfEvalDueAt: new Date('2027-03-03T10:00:00.000Z'),
      managerDueAt: new Date('2027-03-08T10:00:00.000Z'),
      isException: false,
    },
    {
      periodKey: '2027-03',
      periodType: 'month',
      sequence: 3,
      periodStart: new Date('2027-03-01T00:00:00.000Z'),
      periodEnd: new Date('2027-03-31T00:00:00.000Z'),
      selfEvalOpenAt: new Date('2027-04-01T01:00:00.000Z'),
      selfEvalDueAt: new Date('2027-04-03T10:00:00.000Z'),
      managerDueAt: new Date('2027-04-08T10:00:00.000Z'),
      isException: false,
    },
  ];

  const v2Cycle = (overrides: Record<string, unknown> = {}) => ({
    id: cycleId,
    name: '2027年第一季度',
    type: 'quarterly',
    status: 'draft',
    startDate: new Date('2027-01-01T00:00:00.000Z'),
    endDate: new Date('2027-03-31T00:00:00.000Z'),
    goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
    deadlineIndicatorSetting: new Date('2026-12-29T10:00:00.000Z'),
    deadlineIndicatorConfirm: new Date('2026-12-31T10:00:00.000Z'),
    deadlineHrCalibration: new Date('2027-04-08T10:00:00.000Z'),
    deadlineApproval: new Date('2027-04-10T10:00:00.000Z'),
    deadlinePublish: new Date('2027-04-12T10:00:00.000Z'),
    hrOwnerId: operator.id,
    reviewStatus: 'approved',
    planVersion: 1,
    workflowVersion: 2,
    scoringFrequency: 'monthly',
    companyFinalApproverId,
    participantDeptIds: [],
    participantUserIds: [],
    explicitExemptDeptIds: [],
    explicitExemptUserIds: [],
    ...overrides,
  });

  function mockV2Users(
    scopedUsers: Array<Record<string, unknown>> = [activeCandidate],
    finalApprover: Record<string, unknown> | null = companyFinalApprover,
  ) {
    tx.user.findMany.mockResolvedValue(scopedUsers);
    tx.user.findUnique.mockImplementation(({ where }: { where: { id: string } }) => (
      where.id === operator.id ? { ...operator, status: 'active', accountType: 'employee', accountAccessState: 'enabled', deletedAt: null, archivedAt: null }
        : where.id === finalApprover?.id
        ? finalApprover
        : scopedUsers.find((user) => user.id === where.id) ?? null
    ));
  }

  function template(id: string, indicatorWeight = 1) {
    return {
      id,
      name: `模板-${id.slice(0, 4)}`,
      description: null,
      applicableDepts: [],
      applicableUsers: [candidate.id],
      maxScore: new Prisma.Decimal(100),
      version: 1,
      dimensions: [{
        id: `${id}-dimension`,
        name: 'KPI',
        weight: new Prisma.Decimal(1),
        type: 'kpi',
        sortOrder: 0,
        indicators: [{
          id: `${id}-indicator`,
          indicatorId: null,
          name: '季度目标',
          description: '完成季度目标',
          scoringStandard: '按完成率评分',
          dataSource: '业务系统',
          dataCaliber: '季度累计',
          targetValue: new Prisma.Decimal(100),
          targetValueText: '100%',
          unit: '%',
          weight: new Prisma.Decimal(indicatorWeight),
          sortOrder: 0,
          indicator: { type: 'kpi' },
        }],
      }],
    };
  }

  beforeEach(() => {
    tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      assessmentCycle: {
        findUnique: jest.fn().mockResolvedValue({
          id: cycleId,
          name: '2027年第一季度',
          status: 'draft',
          startDate: new Date('2027-01-01T00:00:00.000Z'),
          endDate: new Date('2027-03-31T00:00:00.000Z'),
          goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
          hrOwnerId: operator.id,
          reviewStatus: 'approved',
          workflowVersion: 1,
          scoringFrequency: 'cycle',
          companyFinalApproverId: null,
          participantDeptIds: [],
          participantUserIds: [],
          explicitExemptDeptIds: [],
          explicitExemptUserIds: [],
        }),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([candidate]),
        findFirst: jest.fn().mockResolvedValue({ id: operator.id, name: '测试 HR' }),
        findUnique: jest.fn().mockImplementation(({ where }: { where: { id: string } }) => (
          where.id === operator.id ? { ...operator, status: 'active', accountType: 'employee', accountAccessState: 'enabled', deletedAt: null, archivedAt: null } : where.id === candidate.id ? candidate : null
        )),
      },
      employmentRecord: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { userId: string } }) => [{
          id: `employment-${where.userId}`,
          userId: where.userId,
          employeeStatus: 'active',
          effectiveFrom: candidate.entryDate,
          effectiveTo: null,
          sourceRequestId: null,
        }]),
      },
      cyclePeriodSchedule: { findMany: jest.fn().mockResolvedValue([]) },
      assessmentTemplate: { findMany: jest.fn() },
      assessmentTemplateSnapshot: {
        create: jest.fn().mockImplementation(({ data }) => ({
          id: `snapshot-${data.templateId}`,
          templateId: data.templateId,
        })),
      },
      department: {
        findMany: jest.fn().mockResolvedValue([{
          id: candidate.deptId,
          name: '产品部',
          parentId: null,
          leaderId: '66666666-6666-4666-8666-666666666666',
          leader: { name: '部门负责人' },
          approverId: '77777777-7777-4777-8777-777777777777',
          approver: { name: '审批人' },
        }]),
      },
      systemConfig: {
        findUnique: jest.fn().mockImplementation(({ where }: { where: { key: string } }) => (
          where.key === 'performance_company_final_approver'
            ? { value: { userId: companyFinalApproverId } }
            : null
        )),
      },
      assessmentTask: {
        create: jest.fn().mockImplementation(({ data }) => ({ id: 'task-1', ...data })),
        count: jest.fn().mockResolvedValue(0),
      },
      assessmentPeriod: {
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
        count: jest.fn().mockResolvedValue(0),
      },
      indicatorVersion: {
        create: jest.fn().mockResolvedValue({ id: 'version-1' }),
        count: jest.fn().mockResolvedValue(0),
      },
      indicatorInstance: { createMany: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    prisma = {
      $transaction: jest.fn(async (callback: (client: any) => unknown) => callback(tx)),
      assessmentCycle: tx.assessmentCycle,
      user: tx.user,
      cyclePeriodSchedule: tx.cyclePeriodSchedule,
      assessmentTemplate: tx.assessmentTemplate,
      department: tx.department,
      systemConfig: tx.systemConfig,
    };
    notificationsService = {
      create: jest.fn().mockResolvedValue(undefined),
      getCycleReviewReminderCooldownUntil: jest.fn().mockResolvedValue(null),
    };
    service = new LaunchService(
      prisma,
      { calcExempt: jest.fn().mockReturnValue({ isExempt: false, onJobDays: 90 }) } as never,
      notificationsService as never,
    );
  });

  it('does not inspect person-specific templates during launch preflight', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      template('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
    ]);

    await expect(service.preflight('55555555-5555-4555-8555-555555555555'))
      .resolves.toEqual(expect.objectContaining({ ready: true, templateCount: 0 }));
    expect(tx.assessmentTemplate.findMany).not.toHaveBeenCalled();
  });

  it('locks and rechecks the employee before freezing the unique effective employment', async () => {
    const checked = await service.preflight(cycleId);

    await service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    });

    expect(tx.$queryRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('FROM users')]),
      candidate.id,
    );
    expect(tx.user.findUnique).toHaveBeenCalledWith({
      where: { id: candidate.id },
      select: { status: true, deletedAt: true, archivedAt: true },
    });
    expect(tx.employmentRecord.findMany).toHaveBeenCalledWith({
      where: { userId: candidate.id, ...approvedEmploymentSourceWhere },
    });
    expect(tx.assessmentTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ employmentRecordId: `employment-${candidate.id}` }),
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.user.findUnique.mock.invocationCallOrder[0]);
    expect(tx.user.findUnique.mock.invocationCallOrder[0]).toBeLessThan(tx.employmentRecord.findMany.mock.invocationCallOrder[0]);
    expect(tx.employmentRecord.findMany.mock.invocationCallOrder[0]).toBeLessThan(tx.assessmentTask.create.mock.invocationCallOrder[0]);
  });

  it.each([
    null,
    { ...candidate, status: 'resigned' },
    { ...candidate, deletedAt: new Date('2026-12-23T00:00:00.000Z') },
    { ...candidate, archivedAt: new Date('2026-12-23T00:00:00.000Z') },
  ])('rejects a no-longer-eligible employee after the participant query: %j', async (employee) => {
    const checked = await service.preflight(cycleId);
    tx.user.findUnique.mockImplementation(({ where }: any) => Promise.resolve(where.id === operator.id
      ? { ...operator, status: 'active', accountType: 'employee', accountAccessState: 'enabled', deletedAt: null, archivedAt: null } : employee));

    await expect(service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    })).rejects.toThrow('员工已不在有效任职范围');

    expect(tx.employmentRecord.findMany).not.toHaveBeenCalled();
    expect(tx.assessmentTask.create).not.toHaveBeenCalled();
    expect(tx.assessmentPeriod.createMany).not.toHaveBeenCalled();
    expect(tx.indicatorVersion.create).not.toHaveBeenCalled();
    expect(notificationsService.create).not.toHaveBeenCalled();
  });

  it.each(['missing', 'overlapping', 'future', 'ended'])(
    'does not guess the employment link when the effective history is %s', async (history) => {
      const checked = await service.preflight(cycleId);
      const employment = {
        id: 'employment-current', userId: candidate.id, employeeStatus: 'active',
        effectiveFrom: candidate.entryDate, effectiveTo: null,
      };
      tx.employmentRecord.findMany.mockResolvedValue(
        history === 'missing' ? []
          : history === 'overlapping' ? [employment, { ...employment, id: 'employment-overlap' }]
            : history === 'future' ? [{ ...employment, effectiveFrom: new Date('2027-01-01T00:00:00.000Z') }]
              : [{ ...employment, effectiveTo: new Date('2026-12-22T00:00:00.000Z') }],
      );

      await service.launch(cycleId, operator, {
        now: new Date('2026-12-23T00:00:00.000Z'),
        expectedPlanHash: checked.planHash!,
      });

      expect(tx.assessmentTask.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ employmentRecordId: null }),
      });
    },
  );

  it('warns without blocking preflight or launch when an approved workflow time sequence runs backwards', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({
      deadlineIndicatorSetting: new Date('2026-12-21T10:00:00.000Z'),
    }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users();

    const checked = await service.preflight(cycleId);

    expect(checked.ready).toBe(true);
    expect(checked.planHash).toEqual(expect.any(String));
    expect(checked.blockers).toEqual([]);
    expect(checked.warnings).toContainEqual(expect.objectContaining({
      code: 'INDICATOR_SETTING_BEFORE_GOAL_OPEN',
    }));
    await expect(service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    })).resolves.toEqual(expect.objectContaining({ activeTasks: 1 }));
  });

  it('allows every adjacent workflow time to be equal at launch preflight', async () => {
    const samePreparationTime = new Date('2027-02-01T01:00:00.000Z');
    const sameFinalTime = new Date('2027-04-08T10:00:00.000Z');
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({
      goalSettingOpenAt: samePreparationTime,
      deadlineIndicatorSetting: samePreparationTime,
      deadlineIndicatorConfirm: samePreparationTime,
      deadlineHrCalibration: sameFinalTime,
      deadlineApproval: sameFinalTime,
      deadlinePublish: sameFinalTime,
    }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules.map((schedule, index) => (
      index === 0
        ? { ...schedule, selfEvalOpenAt: samePreparationTime }
        : index === periodSchedules.length - 1
          ? { ...schedule, managerDueAt: sameFinalTime }
          : schedule
    )));
    mockV2Users();

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: true,
      blockers: [],
    }));
  });

  it('preserves the exact workflow v1 preflight response shape', async () => {
    const preflight = await service.preflight(cycleId);

    expect(preflight).not.toHaveProperty('exclusions');
  });

  it('does not block preflight when company-default templates overlap', async () => {
    const first = template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const second = template('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    first.name = '公司模板 A';
    second.name = '公司模板 B';
    first.applicableUsers = [];
    second.applicableUsers = [];
    tx.assessmentTemplate.findMany.mockResolvedValue([first, second]);

    await expect(service.preflight('55555555-5555-4555-8555-555555555555'))
      .resolves.toEqual(expect.objectContaining({
        ready: true,
        templateCount: 0,
        blockers: [],
      }));
  });

  it('blocks launch preflight until the designated reviewer approves the plan', async () => {
    const cycle = await tx.assessmentCycle.findUnique({ where: { id: '55555555-5555-4555-8555-555555555555' } });
    tx.assessmentCycle.findUnique.mockResolvedValue({ ...cycle, reviewStatus: 'pending' });

    await expect(service.preflight('55555555-5555-4555-8555-555555555555'))
      .resolves.toEqual(expect.objectContaining({
        ready: false,
        reviewReminderAvailableAt: null,
        blockers: expect.arrayContaining([expect.objectContaining({
          code: 'CYCLE_NOT_APPROVED',
          message: '计划需要HR管理员审核通过后才能发起',
        })]),
      }));
  });

  it('still returns the expected participant scope when another launch check blocks the plan', async () => {
    const cycle = await tx.assessmentCycle.findUnique({ where: { id: cycleId } });
    tx.assessmentCycle.findUnique.mockResolvedValue({ ...cycle, reviewStatus: 'pending' });

    const checked = await service.preflight(cycleId);

    expect(checked.ready).toBe(false);
    expect(checked.participantCount).toBe(1);
    expect(checked.participants).toContainEqual(expect.objectContaining({
      employeeId: candidate.id,
      employeeName: candidate.name,
      deptName: '产品部',
      managerId: candidate.directManagerId,
      isExempt: false,
    }));
  });

  it('previews and freezes the same manager, department reviewer, and nearest explicit result approver', async () => {
    const parentDepartmentId = '99999999-9999-4999-8999-999999999999';
    const departmentReviewerId = '66666666-6666-4666-8666-666666666666';
    const parentLeaderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const parentApproverId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    tx.department.findMany.mockResolvedValue([
      {
        id: candidate.deptId,
        name: '产品组',
        parentId: parentDepartmentId,
        leaderId: departmentReviewerId,
        leader: { name: '产品组负责人', directManagerId: null, directManager: null },
        approverId: null,
        approver: null,
      },
      {
        id: parentDepartmentId,
        name: '产品事业部',
        parentId: null,
        leaderId: parentLeaderId,
        leader: { name: '事业部负责人', directManagerId: null, directManager: null },
        approverId: parentApproverId,
        approver: { name: '事业部结果审批人' },
      },
    ]);

    const checked = await service.preflight(cycleId);

    expect(checked.participants).toContainEqual(expect.objectContaining({
      employeeId: candidate.id,
      managerId: candidate.directManagerId,
      managerName: '直属上级',
      managerSource: 'employee_direct_manager',
      deptHeadId: departmentReviewerId,
      deptHeadName: '产品组负责人',
      deptHeadSource: 'department_leader',
      approverId: parentApproverId,
      approverName: '事业部结果审批人',
      approverSource: 'ancestor_explicit',
      approverSourceDeptId: parentDepartmentId,
      approverSourceDeptName: '产品事业部',
    }));

    await service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    });

    expect(tx.assessmentTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        employeeId: candidate.id,
        managerId: candidate.directManagerId,
        deptHeadId: departmentReviewerId,
        approverId: parentApproverId,
      }),
    });
  });

  it('shows the top reachable department leader manager as the default result approver source', async () => {
    const parentDepartmentId = '99999999-9999-4999-8999-999999999999';
    const topLeaderManagerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    tx.department.findMany.mockResolvedValue([
      {
        id: candidate.deptId,
        name: '产品组',
        parentId: parentDepartmentId,
        leaderId: '66666666-6666-4666-8666-666666666666',
        leader: { name: '产品组负责人', directManagerId: null, directManager: null },
        approverId: null,
        approver: null,
      },
      {
        id: parentDepartmentId,
        name: '公司',
        parentId: null,
        leaderId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        leader: {
          name: '公司负责人',
          directManagerId: topLeaderManagerId,
          directManager: { name: '公司负责人直属上级' },
        },
        approverId: null,
        approver: null,
      },
    ]);

    const checked = await service.preflight(cycleId);

    expect(checked.ready).toBe(true);
    expect(checked.participants).toContainEqual(expect.objectContaining({
      employeeId: candidate.id,
      approverId: topLeaderManagerId,
      approverName: '公司负责人直属上级',
      approverSource: 'top_department_leader_manager',
      approverSourceDeptName: '公司',
    }));
  });

  it('blocks a workflow v2 participant from being their own supervising leader', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users();
    tx.department.findMany.mockResolvedValue([{
      id: candidate.deptId,
      name: '产品部',
      parentId: null,
      leaderId: '66666666-6666-4666-8666-666666666666',
      leader: { name: '部门负责人', directManagerId: null, directManager: null },
      approverId: candidate.id,
      approver: { name: candidate.name },
    }]);

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: false,
      blockers: expect.arrayContaining([expect.objectContaining({
        code: 'ORGANIZATION_RELATION_INVALID',
        message: expect.stringContaining('以下员工的分管领导不能是本人：测试员工'),
      })]),
    }));
  });

  it('blocks a workflow v2 participant from being their own performance manager', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users([{
      ...activeCandidate,
      directManagerId: candidate.id,
      directManager: { name: candidate.name },
    }]);

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: false,
      blockers: expect.arrayContaining([expect.objectContaining({
        code: 'ORGANIZATION_RELATION_INVALID',
        message: expect.stringContaining('以下员工的绩效直属上级不能是本人：测试员工'),
      })]),
    }));
  });

  it('limits an unscoped cycle to employee accounts', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);

    await service.preflight('55555555-5555-4555-8555-555555555555');

    expect(tx.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        accountType: AccountType.employee,
      }),
    }));
  });

  it('treats a root department leader without a direct manager as self-managed in preflight', async () => {
    const topLeader = {
      ...candidate,
      name: '李宏',
      directManagerId: null,
      directManager: null,
    };
    tx.user.findMany.mockResolvedValue([topLeader]);
    tx.department.findMany.mockResolvedValue([{
      id: candidate.deptId,
      name: '总经办',
      parentId: null,
      leaderId: candidate.id,
      leader: { name: '李宏', directManagerId: null, directManager: null },
      approverId: candidate.id,
      approver: { name: '李宏' },
    }]);
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);

    await expect(service.preflight('55555555-5555-4555-8555-555555555555'))
      .resolves.toEqual(expect.objectContaining({
        ready: true,
        participants: [expect.objectContaining({
          employeeId: candidate.id,
          managerId: candidate.id,
          managerName: '李宏',
        })],
      }));
  });

  it('still blocks an ordinary employee without a direct manager', async () => {
    tx.user.findMany.mockResolvedValue([{
      ...candidate,
      directManagerId: null,
      directManager: null,
    }]);
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);

    await expect(service.preflight('55555555-5555-4555-8555-555555555555'))
      .resolves.toEqual(expect.objectContaining({
        ready: false,
        blockers: [expect.objectContaining({
          code: 'ORGANIZATION_RELATION_INVALID',
          message: expect.stringContaining('以下员工未设置直属上级：测试员工'),
        })],
      }));
  });

  it('keeps workflow v1 root leaders self-managed when creating the task', async () => {
    const topLeader = {
      ...candidate,
      name: '李宏',
      directManagerId: null,
      directManager: null,
    };
    tx.user.findMany.mockResolvedValue([topLeader]);
    tx.department.findMany.mockResolvedValue([{
      id: candidate.deptId,
      name: '总经办',
      parentId: null,
      leaderId: candidate.id,
      leader: { name: '李宏', directManagerId: null, directManager: null },
      approverId: candidate.id,
      approver: { name: '李宏' },
    }]);
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    const checked = await service.preflight('55555555-5555-4555-8555-555555555555');

    await service.launch('55555555-5555-4555-8555-555555555555', operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    });

    expect(tx.assessmentTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        employeeId: candidate.id,
        managerId: candidate.id,
      }),
    });
    expect(tx.indicatorVersion.create).not.toHaveBeenCalled();
    expect(tx.assessmentPeriod.createMany).not.toHaveBeenCalled();
  });

  it('marks the structural company top leader exempt in workflow v2', async () => {
    const topLeader = {
      ...candidate,
      name: '李宏',
      directManagerId: null,
      directManager: null,
    };
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({
      companyFinalApproverId: topLeader.id,
    }));
    tx.systemConfig.findUnique.mockImplementation(({ where }: { where: { key: string } }) => (
      where.key === 'performance_company_final_approver'
        ? { value: { userId: topLeader.id } }
        : null
    ));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users(
      [{ ...topLeader, status: 'active' }],
      { ...topLeader, status: 'active', deletedAt: null },
    );
    tx.department.findMany.mockResolvedValue([{
      id: candidate.deptId,
      name: '总经办',
      parentId: null,
      leaderId: topLeader.id,
      leader: { name: topLeader.name, directManagerId: null, directManager: null },
      approverId: topLeader.id,
      approver: { name: topLeader.name },
    }]);

    const checked = await service.preflight(cycleId);

    expect(checked.participants).toContainEqual(expect.objectContaining({
      employeeName: '李宏',
      participantDisposition: 'top_leader_exempt',
      isExempt: true,
    }));
    expect(tx.user.findUnique).toHaveBeenCalledWith({
      where: { id: topLeader.id },
      select: {
        id: true,
        name: true,
        deptId: true,
        directManagerId: true,
        directManager: { select: { name: true } },
        entryDate: true,
        leaveDate: true,
        status: true,
        deletedAt: true,
      },
    });

    await service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    });

    expect(tx.assessmentTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        employeeId: topLeader.id,
        managerId: null,
        status: 'exempted',
        participantDisposition: 'top_leader_exempt',
        exemptReason: '最高负责人豁免',
      }),
    });
    expect(tx.indicatorVersion.create).not.toHaveBeenCalled();
    expect(tx.assessmentPeriod.createMany).not.toHaveBeenCalled();
  });

  it('uses the current configured final approver even when the draft snapshot is null', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({ companyFinalApproverId: null }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users([activeCandidate]);

    const checked = await service.preflight(cycleId);

    expect(checked.ready).toBe(true);
    expect(checked.companyFinalApprover).toEqual({ id: companyFinalApproverId, name: '李宏' });
    expect(checked.participants).toEqual([
      expect.objectContaining({
        employeeId: candidate.id,
        participantDisposition: 'active',
      }),
    ]);
  });

  it('changes the preflight hash when the configured final approver changes', async () => {
    const replacementApproverId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const replacementApprover = {
      ...companyFinalApprover,
      id: replacementApproverId,
      name: '新结果审批人',
    };
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    tx.user.findMany.mockResolvedValue([activeCandidate]);
    tx.systemConfig.findUnique
      .mockResolvedValueOnce({ value: { userId: companyFinalApproverId } })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ value: { userId: replacementApproverId } })
      .mockResolvedValueOnce(null);
    tx.user.findUnique
      .mockResolvedValueOnce(companyFinalApprover)
      .mockResolvedValueOnce(replacementApprover);

    const before = await service.preflight(cycleId);
    const after = await service.preflight(cycleId);

    expect(before.companyFinalApprover).toEqual({ id: companyFinalApproverId, name: '李宏' });
    expect(after.companyFinalApprover).toEqual({ id: replacementApproverId, name: '新结果审批人' });
    expect(after.planHash).not.toBe(before.planHash);
  });

  it('keeps the company final approver outside a one-person participant scope', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({
      participantUserIds: [candidate.id],
    }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users([activeCandidate]);

    const checked = await service.preflight(cycleId);

    expect(checked.participants).toEqual([
      expect.objectContaining({
        employeeId: candidate.id,
        participantDisposition: 'active',
      }),
    ]);
    expect(checked.participantCount).toBe(1);

    await service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    });

    expect(tx.assessmentTask.create).not.toHaveBeenCalledWith({
      data: expect.objectContaining({
        employeeId: companyFinalApproverId,
      }),
    });
    expect(tx.assessmentCycle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        companyFinalApproverId,
        launchPlan: expect.objectContaining({ companyFinalApproverId }),
      }),
    }));
    expect(tx.indicatorVersion.create).toHaveBeenCalledTimes(1);
    expect(tx.assessmentPeriod.createMany).toHaveBeenCalledTimes(1);
  });

  it('keeps explicitly selected test accounts eligible without admitting every test account', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      name: '测试·验收周期',
      status: 'draft',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
      hrOwnerId: operator.id,
      reviewStatus: 'approved',
      participantDeptIds: [],
      participantUserIds: [candidate.id],
      explicitExemptDeptIds: [],
      explicitExemptUserIds: [],
    });
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);

    await service.preflight('55555555-5555-4555-8555-555555555555');

    expect(tx.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([{
          OR: [
            { accountType: AccountType.employee },
            { id: { in: [candidate.id] } },
          ],
        }]),
      }),
    }));
  });

  it('keeps probation employees active in the workflow v2 roster and creates normal tasks', async () => {
    const probationEmployee = {
      ...candidate,
      id: '99999999-9999-4999-8999-999999999999',
      name: '试用期员工',
      status: 'probation',
    };
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users([activeCandidate, probationEmployee]);

    const preflight = await service.preflight(cycleId);

    expect(tx.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: { in: ['active', 'probation'] } }),
      select: expect.objectContaining({ status: true }),
    }));
    expect(tx.user.findMany).toHaveBeenCalledTimes(1);
    expect(preflight.participantCount).toBe(2);
    expect(preflight.participants).toContainEqual(expect.objectContaining({
      employeeId: probationEmployee.id,
      participantDisposition: 'active',
      isExempt: false,
      exemptReason: null,
    }));
    expect(preflight.exclusions).toEqual([]);

    const launch = await service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: preflight.planHash!,
    });

    expect(launch).toEqual(expect.objectContaining({ activeTasks: 2, exemptedTasks: 0 }));
    expect(tx.assessmentTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        employeeId: probationEmployee.id,
        status: 'indicator_drafting',
        isExempt: false,
        participantDisposition: 'active',
      }),
    });
  });

  it('creates normal monthly tasks for explicitly selected probation employees despite short tenure', async () => {
    const probationEmployee = {
      ...candidate,
      id: '99999999-9999-4999-8999-999999999999',
      status: 'probation',
      entryDate: new Date('2027-03-01T00:00:00.000Z'),
    };
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({
      type: 'probation',
      participantUserIds: [probationEmployee.id],
    }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users([probationEmployee]);
    const calcExempt = (service as any).exemptService.calcExempt as jest.Mock;
    calcExempt.mockReturnValue({ isExempt: true, onJobDays: 31 });

    const preflight = await service.preflight(cycleId);
    expect(preflight.participants).toContainEqual(expect.objectContaining({
      employeeId: probationEmployee.id,
      participantDisposition: 'active',
      isExempt: false,
    }));
    expect(calcExempt).not.toHaveBeenCalled();

    const launch = await service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: preflight.planHash!,
    });
    expect(launch).toEqual(expect.objectContaining({ activeTasks: 1, periodCount: 3 }));
    expect(tx.assessmentTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ employeeId: probationEmployee.id, status: 'indicator_drafting', isExempt: false }),
    });
    expect(tx.assessmentPeriod.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([expect.objectContaining({ periodKey: '2027-01' }), expect.objectContaining({ periodKey: '2027-03' })]),
    });
  });

  it('retains explicit HR exemptions for selected probation employees', async () => {
    const probationEmployee = { ...candidate, status: 'probation' };
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({
      type: 'probation',
      participantUserIds: [probationEmployee.id],
      explicitExemptUserIds: [probationEmployee.id],
    }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users([probationEmployee]);

    const preflight = await service.preflight(cycleId);
    expect(preflight.participants).toContainEqual(expect.objectContaining({
      employeeId: probationEmployee.id,
      participantDisposition: 'cycle_exempt',
      exemptReason: 'HR 在本周期中明确设置为豁免',
    }));
  });

  it('retains the tenure exemption for probation employees selected in a non-probation cycle', async () => {
    const probationEmployee = { ...candidate, status: 'probation' };
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({
      type: 'quarterly',
      participantUserIds: [probationEmployee.id],
    }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users([probationEmployee]);
    const calcExempt = (service as any).exemptService.calcExempt as jest.Mock;
    calcExempt.mockReturnValue({ isExempt: true, onJobDays: 20 });

    const preflight = await service.preflight(cycleId);
    expect(preflight.participants).toContainEqual(expect.objectContaining({
      employeeId: probationEmployee.id,
      participantDisposition: 'cycle_exempt',
      exemptReason: '在岗20天，不足周期1/3',
    }));
    expect(calcExempt).toHaveBeenCalled();
  });

  it('removes a stale probation exclusion when the final approver reload is active', async () => {
    const probationSnapshot = {
      ...companyFinalApprover,
      status: 'probation',
    };
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users([activeCandidate, probationSnapshot], companyFinalApprover);

    const preflight = await service.preflight(cycleId);

    expect(preflight.participants).toContainEqual(expect.objectContaining({
      employeeId: companyFinalApproverId,
      participantDisposition: 'top_leader_exempt',
    }));
    expect(preflight.exclusions).not.toContainEqual(expect.objectContaining({
      employeeId: companyFinalApproverId,
      reasonCode: 'PROBATION_NOT_IN_PLAN',
    }));
  });

  it('blocks workflow v2 preflight when the company final approver is missing', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({ companyFinalApproverId: null }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    tx.user.findMany.mockResolvedValue([activeCandidate]);
    tx.systemConfig.findUnique.mockResolvedValue(null);

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: false,
      blockers: expect.arrayContaining([expect.objectContaining({
        code: 'COMPANY_FINAL_APPROVER_MISSING',
        message: '未设置有效的公司负责人（该角色不参与绩效审批），请先完成配置',
      })]),
    }));
  });

  it.each([
    { label: 'not active', finalApprover: { ...companyFinalApprover, status: 'probation' } },
    { label: 'deleted', finalApprover: { ...companyFinalApprover, deletedAt: new Date('2026-12-01T00:00:00.000Z') } },
  ])('blocks workflow v2 when the fixed final approver is $label', async ({ finalApprover }) => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users(undefined, finalApprover);

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: false,
      blockers: expect.arrayContaining([expect.objectContaining({
        code: 'COMPANY_FINAL_APPROVER_MISSING',
        message: '未设置有效的公司负责人（该角色不参与绩效审批），请先完成配置',
      })]),
    }));
  });

  it('blocks workflow v2 preflight when no normalized period schedule is stored', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    mockV2Users();

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: false,
      blockers: expect.arrayContaining([expect.objectContaining({
        code: 'PERIOD_SCHEDULE_MISSING',
      })]),
    }));
  });

  it.each([
    {
      label: 'a legacy fourth quarterly row',
      schedules: [
        ...periodSchedules,
        {
          ...periodSchedules[2],
          periodKey: '2027-04',
          sequence: 4,
          periodStart: new Date('2027-04-01T00:00:00.000Z'),
          periodEnd: new Date('2027-04-30T00:00:00.000Z'),
        },
      ],
    },
    {
      label: 'a duplicate key',
      schedules: [periodSchedules[0], periodSchedules[0], periodSchedules[2]],
    },
    {
      label: 'a missing period',
      schedules: periodSchedules.slice(0, 2),
    },
    {
      label: 'an unknown key',
      schedules: [
        periodSchedules[0],
        periodSchedules[1],
        { ...periodSchedules[2], periodKey: '2027-04' },
      ],
    },
    {
      label: 'a boundary that does not cover the configured cycle',
      schedules: [
        { ...periodSchedules[0], periodStart: new Date('2027-01-02T00:00:00.000Z') },
        periodSchedules[1],
        periodSchedules[2],
      ],
    },
  ])('blocks workflow v2 preflight for persisted schedules with $label', async ({ schedules }) => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(schedules);
    mockV2Users();

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: false,
      blockers: expect.arrayContaining([expect.objectContaining({
        code: 'PERIOD_SCHEDULE_INVALID',
      })]),
    }));
  });

  it('blocks pre-deployment V2 rows whose date-only values were shifted from Shanghai-midnight instants', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({
      startDate: new Date('2026-12-31T00:00:00.000Z'),
      endDate: new Date('2027-03-30T00:00:00.000Z'),
    }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules.map((schedule) => ({
      ...schedule,
      periodStart: new Date(schedule.periodStart.getTime() - 24 * 60 * 60 * 1000),
      periodEnd: new Date(schedule.periodEnd.getTime() - 24 * 60 * 60 * 1000),
    })));
    mockV2Users();

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: false,
      blockers: expect.arrayContaining([expect.objectContaining({
        code: 'PERIOD_SCHEDULE_INVALID',
      })]),
    }));
  });

  it('blocks workflow v2 when the configured company final approver has a direct manager', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users(undefined, {
      ...companyFinalApprover,
      name: '错误审定人',
      directManagerId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: false,
      blockers: expect.arrayContaining([expect.objectContaining({
        code: 'ORGANIZATION_RELATION_INVALID',
        message: expect.stringContaining('公司负责人必须是没有绩效直属上级的最高负责人'),
      })]),
    }));
  });

  it.each([
    { workflowVersion: 1, expectedCopy: '分管领导' },
    { workflowVersion: 2, expectedCopy: '分管领导' },
  ])('uses workflow v$workflowVersion organization blocker terminology', async ({
    workflowVersion,
    expectedCopy,
  }) => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({ workflowVersion }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    if (workflowVersion === 2) {
      mockV2Users();
    } else {
      tx.user.findMany.mockResolvedValue([candidate]);
    }
    tx.department.findMany.mockResolvedValue([{
      id: candidate.deptId,
      name: '产品部',
      parentId: null,
      leaderId: '66666666-6666-4666-8666-666666666666',
      leader: { name: '部门负责人' },
      approverId: null,
      approver: null,
    }]);

    await expect(service.preflight(cycleId)).resolves.toEqual(expect.objectContaining({
      ready: false,
      blockers: expect.arrayContaining([expect.objectContaining({
        code: 'ORGANIZATION_RELATION_INVALID',
        message: expect.stringContaining(expectedCopy),
      })]),
    }));
  });

  it('launches blank goal tasks without validating template weights', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 0.8),
    ]);

    const checked = await service.preflight('55555555-5555-4555-8555-555555555555');
    await expect(service.launch('55555555-5555-4555-8555-555555555555', operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    })).resolves.toEqual(expect.objectContaining({ activeTasks: 1 }));
    expect(tx.assessmentTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ snapshotId: null }),
    });
    expect(tx.indicatorInstance.createMany).not.toHaveBeenCalled();
  });

  it('creates v2 draft indicator V1 and one unopened record per stored period', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle());
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users();

    const checked = await service.preflight(cycleId);
    const result = await service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    });

    expect(tx.cyclePeriodSchedule.findMany).toHaveBeenCalledWith({
      where: { cycleId },
      orderBy: { sequence: 'asc' },
    });
    expect(tx.assessmentCycle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        planVersion: 1,
        reviewStatus: 'approved',
      }),
      data: expect.objectContaining({
        companyFinalApproverId,
        launchPlan: expect.objectContaining({
          workflowVersion: 2,
          scoringFrequency: 'monthly',
          companyFinalApproverId,
          periodSchedules: expect.arrayContaining([
            expect.objectContaining({
              periodKey: '2027-01',
              selfEvalOpenAt: '2027-02-01T01:00:00.000Z',
              managerDueAt: '2027-02-08T10:00:00.000Z',
            }),
          ]),
          participants: [expect.objectContaining({ participantDisposition: 'active' })],
        }),
      }),
    }));
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.indicatorVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        taskId: 'task-1',
        version: 1,
        status: 'draft',
        effectiveFromPeriodKey: '2027-01',
        createdById: operator.id,
      }),
    });
    expect(tx.assessmentPeriod.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          taskId: 'task-1',
          periodKey: '2027-01',
          sequence: 1,
          managerId: candidate.directManagerId,
          selfEvalOpenAt: new Date('2027-02-01T01:00:00.000Z'),
          selfEvalDueAt: new Date('2027-02-03T10:00:00.000Z'),
          managerDueAt: new Date('2027-02-08T10:00:00.000Z'),
        }),
        expect.objectContaining({
          taskId: 'task-1',
          periodKey: '2027-02',
          sequence: 2,
          managerId: candidate.directManagerId,
        }),
        expect.objectContaining({
          taskId: 'task-1',
          periodKey: '2027-03',
          sequence: 3,
          managerId: candidate.directManagerId,
        }),
      ],
    });
    expect(result).toEqual(expect.objectContaining({
      totalTasks: 1,
      activeTasks: 1,
      periodCount: 3,
      indicatorVersionCount: 1,
    }));
  });

  it('creates audit-only tasks for workflow v2 cycle exemptions', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue(v2Cycle({
      explicitExemptUserIds: [candidate.id],
    }));
    tx.cyclePeriodSchedule.findMany.mockResolvedValue(periodSchedules);
    mockV2Users();

    const checked = await service.preflight(cycleId);
    expect(checked.participants).toContainEqual(expect.objectContaining({
      employeeId: candidate.id,
      participantDisposition: 'cycle_exempt',
      isExempt: true,
    }));

    await service.launch(cycleId, operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    });

    expect(tx.assessmentTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        employeeId: candidate.id,
        participantDisposition: 'cycle_exempt',
        status: 'exempted',
      }),
    });
    expect(tx.indicatorVersion.create).not.toHaveBeenCalled();
    expect(tx.assessmentPeriod.createMany).not.toHaveBeenCalled();
  });

  it('opens a scheduled cycle and records the actual opening audit fields', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    const checked = await service.preflight('55555555-5555-4555-8555-555555555555');
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      name: '2027年第一季度',
      status: 'scheduled',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
      hrOwnerId: operator.id,
      reviewStatus: 'approved',
      launchPlanHash: checked.planHash,
    });
    jest.useFakeTimers().setSystemTime(new Date('2026-12-23T08:00:00.000Z'));

    await expect(service.launch('55555555-5555-4555-8555-555555555555', operator, {
      source: 'scheduled',
    }))
      .resolves.toEqual(expect.objectContaining({ activeTasks: 1 }));
    expect(tx.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: '55555555-5555-4555-8555-555555555555', openedAt: null }),
      data: expect.objectContaining({
        status: 'indicator_setting',
        openedAt: new Date('2026-12-23T08:00:00.000Z'),
        openedById: operator.id,
        openSource: 'scheduled',
      }),
    });
    expect(notificationsService.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: candidate.id,
      cycleId: '55555555-5555-4555-8555-555555555555',
      title: '季度目标制定已开放',
    }));
    expect(notificationsService.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: candidate.directManagerId,
      cycleId: '55555555-5555-4555-8555-555555555555',
      title: '团队目标制定已开放',
    }));

    jest.useRealTimers();
  });

  it('schedules a draft only after the launch preflight is ready', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    const checked = await service.preflight('55555555-5555-4555-8555-555555555555');
    jest.useFakeTimers().setSystemTime(new Date('2026-12-01T08:00:00.000Z'));

    await expect(service.schedule('55555555-5555-4555-8555-555555555555', operator, checked.planHash!))
      .resolves.toEqual(expect.objectContaining({ status: 'scheduled', participantCount: 1 }));
    expect(tx.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: '55555555-5555-4555-8555-555555555555', openedAt: null }),
      data: expect.objectContaining({
        status: 'scheduled',
        scheduledAt: new Date('2026-12-01T08:00:00.000Z'),
        scheduledById: operator.id,
      }),
    });

    jest.useRealTimers();
  });

  it('blocks a scheduled opening when the frozen result approver relationship has drifted', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    const checked = await service.preflight('55555555-5555-4555-8555-555555555555');
    tx.department.findMany.mockResolvedValue([{
      id: candidate.deptId,
      name: '产品部',
      parentId: null,
      leaderId: '66666666-6666-4666-8666-666666666666',
      leader: { name: '部门负责人', directManagerId: null, directManager: null },
      approverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      approver: { name: '变更后的审批人' },
    }]);
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      name: '2027年第一季度',
      status: 'scheduled',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
      hrOwnerId: operator.id,
      reviewStatus: 'approved',
      launchPlanHash: checked.planHash,
    });

    await expect(service.launch('55555555-5555-4555-8555-555555555555', operator, {
      source: 'scheduled',
      now: new Date('2026-12-23T00:00:00.000Z'),
    })).rejects.toMatchObject({
      response: { message: expect.stringContaining('已变化') },
    });
    expect(tx.assessmentCycle.updateMany).not.toHaveBeenCalled();
  });

  it('atomically adopts a rechecked plan when a blocked cycle is opened', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      name: '2027年第一季度',
      status: 'launch_blocked',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
      hrOwnerId: operator.id,
      reviewStatus: 'approved',
      launchPlanHash: 'stale-plan-hash',
    });
    const checked = await service.preflight('55555555-5555-4555-8555-555555555555');

    await expect(service.launch('55555555-5555-4555-8555-555555555555', operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    })).resolves.toEqual(expect.objectContaining({ activeTasks: 1 }));

    expect(tx.assessmentCycle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        launchPlanHash: checked.planHash,
        launchPlan: expect.objectContaining({ participants: expect.any(Array) }),
      }),
    }));
  });

  it('never lets a stale scheduler worker reopen a blocked cycle', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      status: 'launch_blocked',
      openedAt: null,
      hrOwnerId: operator.id,
    });

    await expect(service.launch('55555555-5555-4555-8555-555555555555', operator, {
      source: 'scheduled',
      now: new Date('2026-12-23T00:00:00.000Z'),
    })).rejects.toMatchObject({
      response: { message: expect.stringContaining('不会自动重试') },
    });
    expect(tx.assessmentCycle.updateMany).not.toHaveBeenCalled();
  });

  it('requires and audits a reason when a system administrator opens early', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    const checked = await service.preflight('55555555-5555-4555-8555-555555555555');
    const admin = { ...operator, sysRole: SysRole.system_admin };
    const originalLookup = tx.user.findUnique.getMockImplementation();
    tx.user.findUnique.mockImplementation((query: any) => query.where.id === admin.id
      ? Promise.resolve({ ...admin, status: 'active', accountType: 'employee', accountAccessState: 'enabled', deletedAt: null, archivedAt: null })
      : originalLookup(query));

    await expect(service.launch('55555555-5555-4555-8555-555555555555', admin, {
      now: new Date('2026-12-01T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    })).rejects.toMatchObject({ response: { message: expect.stringContaining('原因') } });

    await service.launch('55555555-5555-4555-8555-555555555555', admin, {
      now: new Date('2026-12-01T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
      overrideReason: '业务调整需提前启动',
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'cycle_goal_setting_opened',
        newValue: expect.objectContaining({ overrideReason: '业务调整需提前启动' }),
      }),
    });
  });

  it('creates explicit exemption tasks and notifies both employee and manager', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      name: '2027年第一季度',
      status: 'draft',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
      hrOwnerId: operator.id,
      reviewStatus: 'approved',
      participantDeptIds: [],
      participantUserIds: [],
      explicitExemptDeptIds: [],
      explicitExemptUserIds: [candidate.id],
    });
    const checked = await service.preflight('55555555-5555-4555-8555-555555555555');

    await expect(service.launch('55555555-5555-4555-8555-555555555555', operator, {
      now: new Date('2026-12-23T00:00:00.000Z'),
      expectedPlanHash: checked.planHash!,
    })).resolves.toEqual(expect.objectContaining({ exemptedTasks: 1, activeTasks: 0 }));
    expect(tx.assessmentTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ isExempt: true, exemptReason: expect.stringContaining('明确设置') }),
    });
    expect(notificationsService.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: candidate.id,
      title: '本季度绩效任务已豁免',
    }));
    expect(notificationsService.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: candidate.directManagerId,
      title: '团队成员存在绩效豁免',
    }));
  });

  it('marks employees in explicitly exempt departments as exempt', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      name: '2027年第一季度',
      status: 'draft',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
      hrOwnerId: operator.id,
      reviewStatus: 'approved',
      participantDeptIds: [],
      participantUserIds: [],
      explicitExemptDeptIds: [candidate.deptId],
      explicitExemptUserIds: [],
    });

    await expect(service.preflight('55555555-5555-4555-8555-555555555555'))
      .resolves.toEqual(expect.objectContaining({
        ready: true,
        participants: [expect.objectContaining({
          employeeId: candidate.id,
          isExempt: true,
          exemptReason: 'HR 按部门设置为本周期豁免',
        })],
      }));
  });

  it('includes exempt departments in a custom-scope candidate query', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      name: '2027年第一季度',
      status: 'draft',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
      hrOwnerId: operator.id,
      reviewStatus: 'approved',
      participantDeptIds: ['88888888-8888-4888-8888-888888888888'],
      participantUserIds: [],
      explicitExemptDeptIds: [candidate.deptId],
      explicitExemptUserIds: [],
    });

    await service.preflight('55555555-5555-4555-8555-555555555555');

    expect(tx.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.arrayContaining([
          { deptId: { in: [candidate.deptId] } },
        ]),
      }),
    }));
  });

  it('changes the launch plan hash when exempt departments change', async () => {
    tx.assessmentTemplate.findMany.mockResolvedValue([
      template('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ]);
    const cycle = {
      id: '55555555-5555-4555-8555-555555555555',
      name: '2027年第一季度',
      status: 'draft',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
      hrOwnerId: operator.id,
      reviewStatus: 'approved',
      participantDeptIds: [],
      participantUserIds: [],
      explicitExemptDeptIds: [],
      explicitExemptUserIds: [],
    };
    tx.assessmentCycle.findUnique.mockResolvedValue(cycle);
    const before = await service.preflight('55555555-5555-4555-8555-555555555555');
    tx.assessmentCycle.findUnique.mockResolvedValue({
      ...cycle,
      explicitExemptDeptIds: [candidate.deptId],
    });

    const after = await service.preflight('55555555-5555-4555-8555-555555555555');

    expect(before.planHash).not.toBeNull();
    expect(after.planHash).not.toBeNull();
    expect(after.planHash).not.toBe(before.planHash);
  });

  it.each([1, 2])('versions goal launch snapshots without changing legacy hashes for scoring %s', (workflowVersion) => {
    const build = (goalWorkflowVersion?: number) => (service as any).buildLaunchPlan([], v2Cycle({ workflowVersion, goalWorkflowVersion }), new Map(), 0.33, []);
    const legacy = build();
    const explicitLegacy = build(1);
    const current = build(2);
    expect(legacy).not.toHaveProperty('goalWorkflowVersion');
    expect(explicitLegacy).toEqual(legacy);
    expect((service as any).hashLaunchPlan(explicitLegacy)).toBe((service as any).hashLaunchPlan(legacy));
    expect(current.goalWorkflowVersion).toBe(2);
    expect((service as any).hashLaunchPlan(current)).not.toBe((service as any).hashLaunchPlan(legacy));
  });

  it('keeps the legacy plan hash when only approval preview metadata is added', () => {
    const legacyParticipant = {
      employeeId: candidate.id,
      employeeName: candidate.name,
      deptId: candidate.deptId,
      deptName: '产品部',
      managerId: candidate.directManagerId,
      managerName: '直属上级',
      deptHeadId: '66666666-6666-4666-8666-666666666666',
      approverId: '77777777-7777-4777-8777-777777777777',
      entryDate: '2020-01-01T00:00:00.000Z',
      leaveDate: null,
      templateId: null,
      templateName: null,
      templateVersion: null,
      isExempt: false,
      exemptReason: null,
    };
    const legacyPlan = {
      cycleStartDate: '2027-01-01T00:00:00.000Z',
      participants: [legacyParticipant],
    };
    const planWithPreviewMetadata = {
      cycleStartDate: legacyPlan.cycleStartDate,
      participants: [{
        employeeId: legacyParticipant.employeeId,
        employeeName: legacyParticipant.employeeName,
        deptId: legacyParticipant.deptId,
        deptName: legacyParticipant.deptName,
        managerId: legacyParticipant.managerId,
        managerName: legacyParticipant.managerName,
        managerSource: 'employee_direct_manager',
        deptHeadId: legacyParticipant.deptHeadId,
        deptHeadName: '产品部负责人',
        deptHeadSource: 'department_leader',
        approverId: legacyParticipant.approverId,
        approverName: '结果审批人',
        approverSource: 'department_explicit',
        approverSourceDeptId: candidate.deptId,
        approverSourceDeptName: '产品部',
        entryDate: legacyParticipant.entryDate,
        leaveDate: legacyParticipant.leaveDate,
        templateId: legacyParticipant.templateId,
        templateName: legacyParticipant.templateName,
        templateVersion: legacyParticipant.templateVersion,
        isExempt: legacyParticipant.isExempt,
        exemptReason: legacyParticipant.exemptReason,
      }],
    };
    const hashLaunchPlan = (plan: Record<string, unknown>) => (
      service as unknown as { hashLaunchPlan(value: Record<string, unknown>): string }
    ).hashLaunchPlan(plan);
    const expectedLegacyHash = createHash('sha256')
      .update(JSON.stringify(legacyPlan))
      .digest('hex');

    expect(hashLaunchPlan(planWithPreviewMetadata)).toBe(expectedLegacyHash);
  });

  it('still changes the plan hash when the frozen result approver ID changes', () => {
    const basePlan = {
      participants: [{
        employeeId: candidate.id,
        managerId: candidate.directManagerId,
        deptHeadId: '66666666-6666-4666-8666-666666666666',
        approverId: '77777777-7777-4777-8777-777777777777',
        approverName: '仅用于展示的姓名',
        approverSource: 'department_explicit',
      }],
    };
    const changedPlan = {
      participants: [{
        ...basePlan.participants[0],
        approverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      }],
    };
    const hashLaunchPlan = (plan: Record<string, unknown>) => (
      service as unknown as { hashLaunchPlan(value: Record<string, unknown>): string }
    ).hashLaunchPlan(plan);

    expect(hashLaunchPlan(changedPlan)).not.toBe(hashLaunchPlan(basePlan));
  });

  it('returns the existing result when a concurrent request already opened the cycle', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      status: 'indicator_setting',
      openedAt: new Date('2026-12-22T00:00:00.000Z'),
    });
    tx.assessmentTask.count
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(1);

    await expect(service.launch('55555555-5555-4555-8555-555555555555', operator))
      .resolves.toEqual({
        cycleId: '55555555-5555-4555-8555-555555555555',
        totalTasks: 3,
        exemptedTasks: 1,
        activeTasks: 2,
    });
    expect(tx.assessmentTask.create).not.toHaveBeenCalled();
    expect(tx.department.findMany).not.toHaveBeenCalled();
  });

  it('returns existing workflow v2 child counts without creating duplicate rows', async () => {
    tx.assessmentCycle.findUnique.mockResolvedValue({
      id: cycleId,
      status: 'indicator_setting',
      workflowVersion: 2,
      openedAt: new Date('2026-12-22T00:00:00.000Z'),
    });
    tx.assessmentTask.count
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(1);
    tx.assessmentPeriod.count.mockResolvedValue(6);
    tx.indicatorVersion.count.mockResolvedValue(2);

    await expect(service.launch(cycleId, operator)).resolves.toEqual({
      cycleId,
      totalTasks: 3,
      exemptedTasks: 1,
      activeTasks: 2,
      periodCount: 6,
      indicatorVersionCount: 2,
    });
    expect(tx.assessmentPeriod.count).toHaveBeenCalledWith({
      where: { task: { cycleId } },
    });
    expect(tx.indicatorVersion.count).toHaveBeenCalledWith({
      where: { task: { cycleId } },
    });
    expect(tx.assessmentTask.create).not.toHaveBeenCalled();
    expect(tx.assessmentPeriod.createMany).not.toHaveBeenCalled();
    expect(tx.indicatorVersion.create).not.toHaveBeenCalled();
    expect(tx.department.findMany).not.toHaveBeenCalled();
  });
});
