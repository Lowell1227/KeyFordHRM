import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { CycleStatus, Prisma, ScoringFrequency, SysRole } from '@prisma/client';
import { CyclesService } from './cycles.service';
import { CreateCycleDto } from './dto/create-cycle.dto';
import { UpdateCycleDto } from './dto/update-cycle.dto';
import { AuthUser } from '@/common/types/auth.types';
import { plainToInstance } from 'class-transformer';

describe('CyclesService', () => {
  const explicitExemptDeptId = 'c134b614-5d97-4f1c-a72e-0afc6d12eb99';
  const companyFinalApproverId = '88888888-8888-4888-8888-888888888888';
  const creator = {
    id: '11111111-1111-4111-8111-111111111111',
    sysRole: SysRole.employee, name: 'Synthetic cycle operator', isAssessorOnly: false,
    deptId: null,
    canViewAll: true,
    hrCapabilities: ['cycle_plan_edit', 'cycle_plan_review', 'performance_global_manage'],
    authVersion: 0, loginMode: 'formal', status: 'active', accountType: 'employee', accountAccessState: 'enabled',
  } as AuthUser;
  const reviewer = {
    ...creator,
    id: '99999999-9999-4999-8999-999999999999',
  } as AuthUser;

  let prisma: any;
  let service: CyclesService;
  let notificationsService: any;

  beforeEach(() => {
    prisma = {
      $transaction: jest.fn(async (callback) => callback(prisma)),
      $queryRaw: jest.fn().mockResolvedValue([]),
      assessmentCycle: {
        create: jest.fn().mockImplementation(({ data }) => ({ id: 'cycle-1', ...data })),
        count: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      assessmentTask: { findMany: jest.fn(), count: jest.fn(), groupBy: jest.fn().mockResolvedValue([]) },
      assessmentTemplateSnapshot: { count: jest.fn() },
      cyclePeriodSchedule: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue({ id: '99999999-9999-4999-8999-999999999999' }),
        findMany: jest.fn(),
        findUnique: jest.fn(async ({ where }) => (where.id === creator.id ? { ...creator, archivedAt: null, deletedAt: null } : where.id === reviewer.id ? { ...reviewer, archivedAt: null, deletedAt: null } : null)),
      },
      systemConfig: {
        findUnique: jest.fn().mockResolvedValue({ value: { userId: companyFinalApproverId } }),
      },
      auditLog: { create: jest.fn() },
    };
    notificationsService = {
      sendCycleReviewReminder: jest.fn().mockResolvedValue({
        recipientCount: 2,
        reminderAvailableAt: new Date('2026-09-03T01:00:00.000Z'),
      }),
    };
    service = new CyclesService(prisma as never, notificationsService as never);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function quarterlyCycle(overrides: Partial<CreateCycleDto> = {}): CreateCycleDto {
    return {
      name: '2027年第一季度',
      type: 'quarterly',
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      ...overrides,
    };
  }

  function storedDraft(overrides: Record<string, unknown> = {}) {
    return {
      id: 'cycle-1',
      name: '2027年第一季度',
      type: 'quarterly',
      workflowVersion: 2,
      planVersion: 3,
      scoringFrequency: ScoringFrequency.monthly,
      status: CycleStatus.draft,
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-03-31T00:00:00.000Z'),
      goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
      selfEvalOpenAt: new Date('2027-04-01T00:00:00.000Z'),
      deadlineIndicatorSetting: null,
      deadlineIndicatorConfirm: null,
      deadlineSelfEval: null,
      deadlineManagerScore: null,
      deadlineHrCalibration: null,
      deadlineApproval: null,
      deadlinePublish: null,
      hrOwnerId: creator.id,
      reviewerId: '99999999-9999-4999-8999-999999999999',
      reviewStatus: 'approved',
      reviewedAt: new Date('2026-12-20T00:00:00.000Z'),
      reviewComment: '通过',
      monthlyFollowUpRequired: false,
      participantDeptIds: [],
      participantUserIds: [],
      explicitExemptDeptIds: [],
      explicitExemptUserIds: [],
      notificationMode: 'off',
      publishVisibleFields: {},
      gradeAMaxRatio: new Prisma.Decimal(0.2),
      gradeBMaxRatio: new Prisma.Decimal(0.4),
      gradeCMaxRatio: new Prisma.Decimal(0.3),
      gradeDMaxRatio: new Prisma.Decimal(0.1),
      periodSchedules: [],
      companyFinalApprover: { id: companyFinalApproverId, name: '李宏' },
      ...overrides,
    };
  }

  function taskScope(userId: string) {
    return {
      OR: [
        { employeeId: userId },
        { managerId: userId },
        { deptHeadId: userId },
        { approverId: userId },
      ],
    };
  }

  it.each(['current', 'deleted', 'all'])('filters %s cycle records without widening the operator owner scope', async recordScope => {
    const viewer = { ...creator, sysRole: SysRole.hr_user, hrCapabilities: ['cycle_delete'] };
    prisma.assessmentCycle.findMany.mockResolvedValue([]); prisma.assessmentCycle.count.mockResolvedValue(0);
    await service.findAll(plainToInstance(require('./dto/cycle-query.dto').CycleQueryDto, { purpose: 'manage', recordScope }), viewer);
    const where = prisma.assessmentCycle.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([{ hrOwnerId: viewer.id }]);
    if (recordScope === 'current') expect(where.deletedAt).toBeNull();
    else if (recordScope === 'deleted') expect(where.deletedAt).toEqual({ not: null });
    else expect(where).not.toHaveProperty('deletedAt');
  });

  it('keeps department and leader goal reviews out of completed goal counts', () => {
    const stats = (service as any).buildTaskStats({}, { indicator_dept_reviewing: 2, indicator_approving: 3, goal_confirmed: 1 });
    expect(stats).toMatchObject({ pendingDepartmentReview: 2, pendingLeaderReview: 3, goalCompleted: 1, total: 6 });
  });

  it.each([1, 2] as const)('binds new goal workflow independently of scoring version %s', async (workflowVersion) => {
    await service.create(quarterlyCycle({ workflowVersion }), creator);
    expect(prisma.assessmentCycle.create.mock.calls[0][0].data).toMatchObject({ workflowVersion, goalWorkflowVersion: 2 });
  });

  it('allows goal-setting deadlines before the performance period starts', async () => {
    const dto = quarterlyCycle({
      deadlineIndicatorSetting: new Date('2026-12-27T00:00:00.000Z'),
      deadlineIndicatorConfirm: new Date('2026-12-31T00:00:00.000Z'),
      deadlineSelfEval: new Date('2027-04-05T00:00:00.000Z'),
    });

    await expect(service.create(dto, creator)).resolves.toEqual(
      expect.objectContaining({ id: 'cycle-1' }),
    );
    expect(prisma.assessmentCycle.create).toHaveBeenCalledTimes(1);
  });

  it('allows a one-day performance period', async () => {
    const day = new Date('2027-01-01T00:00:00.000Z');

    await expect(service.create(quarterlyCycle({ startDate: day, endDate: day }), creator))
      .resolves.toEqual(expect.objectContaining({ id: 'cycle-1' }));
  });

  it('keeps reversed workflow dates saveable as a draft', async () => {
    const dto = quarterlyCycle({
      goalSettingOpenAt: new Date('2027-01-03T09:00:00.000Z'),
      deadlineIndicatorSetting: new Date('2027-01-02T18:00:00.000Z'),
      deadlineIndicatorConfirm: new Date('2027-01-01T18:00:00.000Z'),
      selfEvalOpenAt: new Date('2027-04-03T09:00:00.000Z'),
      deadlineSelfEval: new Date('2027-04-02T18:00:00.000Z'),
      deadlineManagerScore: new Date('2027-04-01T18:00:00.000Z'),
    });

    await expect(service.create(dto, creator))
      .resolves.toEqual(expect.objectContaining({ id: 'cycle-1' }));
  });

  it('derives the default goal-setting and self-evaluation opening dates', async () => {
    await service.create(quarterlyCycle(), creator);

    expect(prisma.assessmentCycle.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        goalSettingOpenAt: new Date('2026-12-22T00:00:00.000Z'),
        selfEvalOpenAt: new Date('2027-04-01T00:00:00.000Z'),
        gradeAMaxRatio: new Prisma.Decimal(0.2),
        gradeBMaxRatio: new Prisma.Decimal(0.4),
        gradeCMaxRatio: new Prisma.Decimal(0.3),
        gradeDMaxRatio: new Prisma.Decimal(0.1),
      }),
    }));
  });

  it('leaves a new workflow-v2 plan unassigned for the HR administrator review pool', async () => {
    await service.create(quarterlyCycle({ workflowVersion: 2 }), creator);

    const data = prisma.assessmentCycle.create.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('reviewer');
  });

  it('stores explicit exempt departments when creating a cycle', async () => {
    await service.create(quarterlyCycle({
      explicitExemptDeptIds: [explicitExemptDeptId],
    } as Partial<CreateCycleDto>), creator);

    expect(prisma.assessmentCycle.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        explicitExemptDeptIds: [explicitExemptDeptId],
      }),
    }));
  });

  it('stores explicit exempt departments when updating a draft cycle', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft());

    await service.updateDraft('cycle-1', {
      expectedPlanVersion: 3,
      explicitExemptDeptIds: [explicitExemptDeptId],
    } as any, creator);

    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: { id: 'cycle-1', status: CycleStatus.draft, planVersion: 3 },
      data: expect.objectContaining({
        planVersion: { increment: 1 },
        explicitExemptDeptIds: [explicitExemptDeptId],
      }),
    });
  });

  it('keeps an explicitly authorized editor as owner when no other owner is requested', async () => {
    const systemAdministrator = {
      ...creator,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      sysRole: SysRole.system_admin,
      hrCapabilities: ['cycle_plan_edit'],
    } as AuthUser;
    prisma.user.findUnique.mockResolvedValue({ ...systemAdministrator, archivedAt: null, deletedAt: null });
    prisma.user.findFirst.mockResolvedValue({ id: reviewer.id });

    await service.create(quarterlyCycle(), systemAdministrator);

    expect(prisma.assessmentCycle.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        creator: { connect: { id: systemAdministrator.id } },
        hrOwner: { connect: { id: systemAdministrator.id } },
      }),
    }));
  });

  it.each([
    {
      label: 'scoring frequency',
      update: { scoringFrequency: ScoringFrequency.cycle },
    },
    {
      label: 'schedule timestamp',
      update: {
        periodSchedules: [{
          periodKey: '2027-01',
          selfEvalOpenAt: '2027-02-02T09:00:00+08:00',
          selfEvalDueAt: '2027-02-03T18:00:00+08:00',
          managerDueAt: '2027-02-08T18:00:00+08:00',
        }],
      },
    },
  ])('forces reapproval and audits an approved draft after changing $label', async ({ update }) => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({
      periodSchedules: [{
        periodKey: '2027-01',
        periodType: 'month',
        sequence: 1,
        periodStart: new Date('2027-01-01T00:00:00.000Z'),
        periodEnd: new Date('2027-01-31T00:00:00.000Z'),
        selfEvalOpenAt: new Date('2027-02-01T01:00:00.000Z'),
        selfEvalDueAt: new Date('2027-02-03T10:00:00.000Z'),
        managerDueAt: new Date('2027-02-08T10:00:00.000Z'),
        isException: false,
      }],
    }));

    await service.updateDraft('cycle-1', { expectedPlanVersion: 3, ...update } as any, creator);

    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: { id: 'cycle-1', status: CycleStatus.draft, planVersion: 3 },
      data: expect.objectContaining({
        planVersion: { increment: 1 },
        reviewStatus: 'pending',
        reviewedAt: null,
        reviewComment: null,
      }),
    });
    expect(prisma.cyclePeriodSchedule.deleteMany).toHaveBeenCalledWith({ where: { cycleId: 'cycle-1' } });
    expect(prisma.cyclePeriodSchedule.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([expect.objectContaining({ cycleId: 'cycle-1' })]),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'cycle_scoring_plan_updated',
        oldValue: expect.objectContaining({ scoringFrequency: ScoringFrequency.monthly }),
        newValue: expect.objectContaining({ changedPeriodKeys: expect.any(Array) }),
      }),
    });
  });

  it('keeps approval metadata and schedules untouched for a semantic API no-op', async () => {
    const schedules = [{
      periodKey: '2027-01',
      periodType: 'month',
      sequence: 1,
      periodStart: new Date('2027-01-01T00:00:00.000Z'),
      periodEnd: new Date('2027-01-31T00:00:00.000Z'),
      selfEvalOpenAt: new Date('2027-02-01T01:00:00.000Z'),
      selfEvalDueAt: new Date('2027-02-03T10:00:00.000Z'),
      managerDueAt: new Date('2027-02-08T10:00:00.000Z'),
      isException: true,
    }, {
      periodKey: '2027-02',
      periodType: 'month',
      sequence: 2,
      periodStart: new Date('2027-02-01T00:00:00.000Z'),
      periodEnd: new Date('2027-02-28T00:00:00.000Z'),
      selfEvalOpenAt: new Date('2027-03-01T01:00:00.000Z'),
      selfEvalDueAt: new Date('2027-03-03T10:00:00.000Z'),
      managerDueAt: new Date('2027-03-08T10:00:00.000Z'),
      isException: true,
    }, {
      periodKey: '2027-03',
      periodType: 'month',
      sequence: 3,
      periodStart: new Date('2027-03-01T00:00:00.000Z'),
      periodEnd: new Date('2027-03-31T00:00:00.000Z'),
      selfEvalOpenAt: new Date('2027-04-01T01:00:00.000Z'),
      selfEvalDueAt: new Date('2027-04-06T10:00:00.000Z'),
      managerDueAt: new Date('2027-04-09T10:00:00.000Z'),
      isException: true,
    }];
    const cycle = storedDraft({
      participantDeptIds: ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      publishVisibleFields: { grade: true, total_score: true },
      periodSchedules: schedules,
    });
    prisma.assessmentCycle.findUnique.mockResolvedValue(cycle);

    const result = await service.updateDraft('cycle-1', plainToInstance(UpdateCycleDto, {
      expectedPlanVersion: 3,
      name: cycle.name,
      startDate: '2027-01-01',
      endDate: '2027-03-31',
      participantDeptIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
      publishVisibleFields: { total_score: true, grade: true },
      gradeAMaxRatio: 0.20,
      periodSchedules: schedules.map((schedule) => ({
        periodKey: schedule.periodKey,
        selfEvalOpenAt: schedule.selfEvalOpenAt.toISOString(),
        selfEvalDueAt: schedule.selfEvalDueAt.toISOString(),
        managerDueAt: schedule.managerDueAt.toISOString(),
        isException: schedule.isException,
      })),
    }), creator);

    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: { id: 'cycle-1', status: CycleStatus.draft, planVersion: 3 },
      data: { planVersion: { increment: 0 } },
    });
    expect(prisma.cyclePeriodSchedule.deleteMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(result).toEqual(expect.objectContaining({
      planVersion: 3,
      reviewStatus: 'approved',
      reviewedAt: cycle.reviewedAt,
      periodSchedules: schedules,
      companyFinalApprover: { id: companyFinalApproverId, name: '李宏' },
      reviewFrequency: 'cycle',
    }));
  });

  it('rejects a stale draft update before replacing schedules', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft());

    await expect(service.updateDraft('cycle-1', {
      expectedPlanVersion: 2,
      name: '过期编辑',
    } as any, creator)).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.assessmentCycle.updateMany).not.toHaveBeenCalled();
    expect(prisma.cyclePeriodSchedule.deleteMany).not.toHaveBeenCalled();
  });

  it('lets an HR administrator claim and review an unassigned plan', async () => {
    const cycle = storedDraft({
      reviewerId: null,
      reviewStatus: 'pending',
      reviewedAt: null,
      reviewComment: null,
    });
    prisma.assessmentCycle.findUnique
      .mockResolvedValueOnce(cycle)
      .mockResolvedValueOnce({ ...cycle, reviewerId: reviewer.id, planVersion: 4, reviewStatus: 'approved' });

    const result = await service.review('cycle-1', {
      action: 'approve',
      expectedPlanVersion: 3,
    }, reviewer);

    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'cycle-1',
        status: CycleStatus.draft,
        planVersion: 3,
        reviewerId: null,
        reviewStatus: 'pending',
        reviewedAt: null,
      },
      data: expect.objectContaining({
        planVersion: { increment: 1 },
        reviewerId: reviewer.id,
        reviewStatus: 'approved',
      }),
    });
    expect(result).toEqual(expect.objectContaining({
      planVersion: 4,
      reviewerId: reviewer.id,
      reviewFrequency: 'cycle',
    }));
  });

  it('allows only the assigned business reviewer and returns the full cycle contract', async () => {
    const cycle = storedDraft({ reviewStatus: 'pending', reviewedAt: null, reviewComment: null });
    prisma.assessmentCycle.findUnique
      .mockResolvedValueOnce(cycle)
      .mockResolvedValueOnce({ ...cycle, planVersion: 4, reviewStatus: 'approved' });

    const result = await service.review('cycle-1', {
      action: 'approve',
      expectedPlanVersion: 3,
    }, reviewer);

    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'cycle-1',
        status: CycleStatus.draft,
        planVersion: 3,
        reviewerId: cycle.reviewerId,
        reviewStatus: 'pending',
        reviewedAt: null,
      },
      data: expect.objectContaining({
        planVersion: { increment: 1 },
        reviewStatus: 'approved',
      }),
    });
    expect(result).toEqual(expect.objectContaining({
      planVersion: 4,
      periodSchedules: cycle.periodSchedules,
      companyFinalApprover: cycle.companyFinalApprover,
      reviewFrequency: 'cycle',
    }));
  });

  it('does not let a system administrator bypass the assigned cycle reviewer', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({ reviewerId: null, reviewStatus: 'pending' }));
    const systemAdministrator = {
      ...creator,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      sysRole: SysRole.system_admin,
    } as AuthUser;

    await expect(service.review('cycle-1', {
      action: 'approve',
      expectedPlanVersion: 3,
    }, systemAdministrator)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.assessmentCycle.updateMany).not.toHaveBeenCalled();
  });

  it.each([undefined, '   '])('requires a real reason when returning a cycle plan: %p', async (comment) => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({ reviewStatus: 'pending' }));
    await expect(service.review('cycle-1', {
      action: 'reject', expectedPlanVersion: 3, comment,
    }, reviewer)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.assessmentCycle.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('returns a clear conflict when the reviewed plan version is stale', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({ reviewStatus: 'pending' }));

    await expect(service.review('cycle-1', {
      action: 'approve',
      expectedPlanVersion: 2,
    }, reviewer)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.assessmentCycle.updateMany).not.toHaveBeenCalled();
  });

  it('returns a conflict when launch wins the draft-update CAS', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft());
    prisma.assessmentCycle.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.updateDraft('cycle-1', {
      expectedPlanVersion: 3,
      name: '并发修改',
    } as any, creator)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.cyclePeriodSchedule.deleteMany).not.toHaveBeenCalled();
  });

  it('returns a conflict when another operation wins the review CAS', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({ reviewStatus: 'pending', reviewedAt: null }));
    prisma.assessmentCycle.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.review('cycle-1', {
      action: 'approve',
      expectedPlanVersion: 3,
    }, reviewer)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('allows a manually customized schedule to cross the performance period boundaries', async () => {
    const dto = quarterlyCycle({
      goalSettingOpenAt: new Date('2027-01-02T01:00:00.000Z'),
      deadlineIndicatorSetting: new Date('2027-01-03T10:00:00.000Z'),
      deadlineIndicatorConfirm: new Date('2027-01-04T10:00:00.000Z'),
      selfEvalOpenAt: new Date('2027-03-01T01:00:00.000Z'),
      deadlineSelfEval: new Date('2027-03-02T10:00:00.000Z'),
      deadlineManagerScore: new Date('2027-03-03T10:00:00.000Z'),
      deadlineHrCalibration: new Date('2027-03-04T10:00:00.000Z'),
      deadlineApproval: new Date('2027-03-05T10:00:00.000Z'),
      deadlinePublish: new Date('2027-03-06T10:00:00.000Z'),
    });

    await expect(service.create(dto, creator)).resolves.toEqual(
      expect.objectContaining({ id: 'cycle-1' }),
    );
    expect(prisma.assessmentCycle.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        goalSettingOpenAt: dto.goalSettingOpenAt,
        selfEvalOpenAt: dto.selfEvalOpenAt,
      }),
    }));
  });

  it('persists a normalized v2 scoring plan and snapshots the configured final approver', async () => {
    prisma.user.findFirst.mockResolvedValueOnce({ id: companyFinalApproverId });

    const result = await service.create(quarterlyCycle({
      workflowVersion: 2,
      scoringFrequency: ScoringFrequency.monthly,
      periodSchedules: [{
        periodKey: '2027-01',
        selfEvalOpenAt: '2027-02-01T09:00:00+08:00',
        selfEvalDueAt: '2027-02-03T18:00:00+08:00',
        managerDueAt: '2027-02-08T18:00:00+08:00',
      }],
    } as any), creator);

    expect(prisma.assessmentCycle.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workflowVersion: 2,
        scoringFrequency: ScoringFrequency.monthly,
        companyFinalApprover: { connect: { id: companyFinalApproverId } },
        periodSchedules: {
          create: expect.arrayContaining([
            expect.objectContaining({ periodKey: '2027-01', sequence: 1 }),
          ]),
        },
      }),
      include: expect.objectContaining({
        periodSchedules: { orderBy: { sequence: 'asc' } },
        companyFinalApprover: { select: { id: true, name: true } },
      }),
    });
    expect(result).toEqual(expect.objectContaining({
      reviewFrequency: 'cycle',
      scheduleWarnings: expect.any(Array),
    }));
  });

  it('derives monthly follow-up compatibility from monthly scoring for a new workflow-v2 cycle', async () => {
    await service.create(quarterlyCycle({
      workflowVersion: 2,
      scoringFrequency: ScoringFrequency.monthly,
      monthlyFollowUpRequired: false,
      periodSchedules: [{
        periodKey: '2027-01',
        selfEvalOpenAt: '2027-02-01T09:00:00+08:00',
        selfEvalDueAt: '2027-02-03T18:00:00+08:00',
        managerDueAt: '2027-02-08T18:00:00+08:00',
      }],
    } as any), creator);

    expect(prisma.assessmentCycle.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        scoringFrequency: ScoringFrequency.monthly,
        monthlyFollowUpRequired: true,
      }),
    }));
  });

  it('keeps monthly reviews enabled when a probation cycle selects monthly scoring', async () => {
    await service.create(quarterlyCycle({
      type: 'probation',
      workflowVersion: 2,
      scoringFrequency: ScoringFrequency.monthly,
      participantUserIds: ['22222222-2222-4222-8222-222222222222'],
    }), creator);

    expect(prisma.assessmentCycle.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        type: 'probation',
        scoringFrequency: ScoringFrequency.monthly,
        monthlyFollowUpRequired: true,
        participantUserIds: ['22222222-2222-4222-8222-222222222222'],
      }),
    }));
  });

  it('derives disabled monthly follow-up compatibility from cycle scoring for a new workflow-v2 cycle', async () => {
    await service.create(quarterlyCycle({
      workflowVersion: 2,
      scoringFrequency: ScoringFrequency.cycle,
      monthlyFollowUpRequired: true,
      periodSchedules: [{
        periodKey: 'cycle',
        selfEvalOpenAt: '2027-04-01T09:00:00+08:00',
        selfEvalDueAt: '2027-04-03T18:00:00+08:00',
        managerDueAt: '2027-04-08T18:00:00+08:00',
      }],
    } as any), creator);

    expect(prisma.assessmentCycle.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        scoringFrequency: ScoringFrequency.cycle,
        monthlyFollowUpRequired: false,
      }),
    }));
  });

  it('keeps independent monthly follow-up compatibility for a legacy workflow-v1 cycle', async () => {
    await service.create(quarterlyCycle({
      workflowVersion: 1,
      monthlyFollowUpRequired: true,
    }), creator);

    expect(prisma.assessmentCycle.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        workflowVersion: 1,
        monthlyFollowUpRequired: true,
      }),
    }));
  });

  it('repairs monthly follow-up compatibility when an unreviewed workflow-v2 draft is edited', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({
      reviewStatus: 'pending',
      reviewedAt: null,
      reviewComment: null,
      monthlyFollowUpRequired: false,
    }));

    await service.updateDraft('cycle-1', {
      expectedPlanVersion: 3,
      name: '2027年第一季度（修订）',
    } as any, creator);

    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        name: '2027年第一季度（修订）',
        monthlyFollowUpRequired: true,
      }),
    }));
  });

  it('preserves an approved historical workflow-v2 compatibility value during an unrelated edit', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({
      scoringFrequency: ScoringFrequency.monthly,
      monthlyFollowUpRequired: false,
    }));

    await service.updateDraft('cycle-1', {
      expectedPlanVersion: 3,
      name: '2027年第一季度（更名）',
    } as any, creator);

    const data = prisma.assessmentCycle.updateMany.mock.calls[0][0].data;
    expect(data).toEqual(expect.objectContaining({ name: '2027年第一季度（更名）' }));
    expect(data).not.toHaveProperty('monthlyFollowUpRequired');
  });

  it('synchronizes monthly follow-up compatibility when an approved workflow-v2 scoring mode changes', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({
      scoringFrequency: ScoringFrequency.monthly,
      monthlyFollowUpRequired: true,
    }));

    await service.updateDraft('cycle-1', {
      expectedPlanVersion: 3,
      scoringFrequency: ScoringFrequency.cycle,
    } as any, creator);

    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        scoringFrequency: ScoringFrequency.cycle,
        monthlyFollowUpRequired: false,
        reviewStatus: 'pending',
      }),
    }));
  });

  it('returns every opened task context for the owner without filtering by cycle name or type', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-30T08:00:00.000Z'));
    const owner = { ...creator, id: 'employee-1', sysRole: SysRole.employee, hrCapabilities: [] } as AuthUser;
    prisma.assessmentCycle.findMany.mockResolvedValue([
      {
        id: 'monthly-active',
        name: '2026年08月绩效考核',
        type: 'monthly',
        startDate: new Date('2026-08-01T00:00:00.000Z'),
        endDate: new Date('2026-08-30T00:00:00.000Z'),
        openedAt: new Date('2026-08-30T06:35:00.000Z'),
        scoringFrequency: 'monthly',
        tasks: [{
          id: 'task-active', status: 'goal_confirmed', isExempt: false,
          exemptReason: null, participantDisposition: 'active',
          manager: { id: 'manager-frozen', name: '冻结上级' },
          periods: [{
            id: 'period-1', periodKey: '2026-08', periodType: 'month', sequence: 1,
            status: 'self_eval', selfEvalOpenAt: new Date('2026-08-25T00:00:00.000Z'),
            selfEvalDueAt: new Date('2026-08-31T10:00:00.000Z'), managerDueAt: new Date('2026-09-03T10:00:00.000Z'),
            employeeSubmittedAt: null, managerSubmittedAt: null, selfScoreTotal: null, managerScoreTotal: null,
          }],
        }],
      },
      {
        id: 'custom-exempt',
        name: '2026年08月绩效考核',
        type: 'custom',
        startDate: new Date('2026-08-01T00:00:00.000Z'),
        endDate: new Date('2026-08-31T00:00:00.000Z'),
        openedAt: new Date('2026-08-30T02:51:00.000Z'),
        scoringFrequency: 'cycle',
        tasks: [{
          id: 'task-exempt', status: 'exempted', isExempt: true,
          exemptReason: 'HR 按部门设置为本周期豁免', participantDisposition: 'cycle_exempt', periods: [],
        }],
      },
    ]);

    const result = await (service as any).findTrackingContexts(owner.id, owner);

    expect(result).toHaveLength(2);
    expect(result.map((item: any) => item.task.participantDisposition)).toEqual(['active', 'cycle_exempt']);
    expect(result[0].periods[0]).toMatchObject({ periodType: 'month', status: 'self_eval' });
    expect(result[0].task.manager).toEqual({ id: 'manager-frozen', name: '冻结上级' });
    expect(prisma.assessmentCycle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        deletedAt: null,
        openedAt: { not: null },
        status: { notIn: ['draft', 'scheduled', 'launch_blocked'] },
        tasks: { some: { employeeId: owner.id } },
      },
    }));
    jest.useRealTimers();
  });

  it('lets an ordinary HR plan editor remind every active HR administrator when no reviewer is assigned', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({
      reviewerId: null,
      reviewStatus: 'pending',
    }));
    prisma.user.findMany.mockResolvedValue([{ id: 'hr-admin-1' }, { id: 'hr-admin-2' }]);
    const ordinaryHr = {
      ...creator,
      id: 'hr-user-1',
      sysRole: SysRole.hr_user,
      hrCapabilities: ['cycle_plan_edit'],
    } as AuthUser;

    await expect((service as any).remindCycleReview('cycle-1', ordinaryHr)).resolves.toEqual({
      recipientCount: 2,
      reminderAvailableAt: new Date('2026-09-03T01:00:00.000Z'),
    });

    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ hrCapabilities: { has: 'cycle_plan_review' }, status: 'active' }),
    }));
    expect(notificationsService.sendCycleReviewReminder).toHaveBeenCalledWith({
      cycleId: 'cycle-1',
      cycleName: '2027年第一季度',
      senderId: 'hr-user-1',
      recipientIds: ['hr-admin-1', 'hr-admin-2'],
    });
  });

  it('reminds only the assigned active reviewer when the plan has one', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({
      reviewerId: 'hr-admin-assigned',
      reviewStatus: 'pending',
    }));
    prisma.user.findFirst.mockResolvedValue({ id: 'hr-admin-assigned' });
    const ordinaryHr = {
      ...creator,
      id: 'hr-user-1',
      sysRole: SysRole.hr_user,
      hrCapabilities: ['cycle_plan_edit'],
    } as AuthUser;

    await (service as any).remindCycleReview('cycle-1', ordinaryHr);

    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(notificationsService.sendCycleReviewReminder).toHaveBeenCalledWith(expect.objectContaining({
      recipientIds: ['hr-admin-assigned'],
    }));
  });

  it('allows an employee to view only the manager frozen in the same opened cycle', async () => {
    const employee = { ...creator, id: 'employee-1', sysRole: SysRole.employee, hrCapabilities: [] } as AuthUser;
    prisma.user.findUnique.mockResolvedValue({ directManagerId: 'new-roster-manager' });
    prisma.assessmentTask.findMany
      .mockResolvedValueOnce([{ cycleId: 'cycle-frozen' }])
      .mockResolvedValueOnce([]);
    prisma.assessmentCycle.findMany.mockResolvedValue([]);

    await expect((service as any).findTrackingContexts('manager-1', employee)).resolves.toEqual([]);
    await expect((service as any).findTrackingContexts('unrelated-1', employee))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.assessmentTask.findMany).toHaveBeenNthCalledWith(1, {
      where: {
        employeeId: employee.id,
        managerId: 'manager-1',
        cycle: {
          openedAt: { not: null },
          status: { notIn: ['draft', 'scheduled', 'launch_blocked'] },
        },
      },
      select: { cycleId: true },
    });
    expect(prisma.assessmentCycle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ['cycle-frozen'] } }),
    }));
  });

  it('returns opened cycles with the current employee personal task separated from visible team tasks', async () => {
    prisma.assessmentCycle.findMany.mockResolvedValue([{
      id: 'cycle-1',
      name: '2027年第一季度',
      status: 'indicator_setting',
      tasks: [{ id: 'task-1', employeeId: 'employee-1', status: 'indicator_drafting', isExempt: false }],
    }]);
    const employee = { ...creator, id: 'employee-1', sysRole: SysRole.employee, hrCapabilities: [] } as AuthUser;
    const visibleCycles = service as unknown as {
      findMine: (viewer: AuthUser) => Promise<unknown[]>;
    };

    await expect(visibleCycles.findMine(employee)).resolves.toEqual([
      expect.objectContaining({
        personalTask: expect.objectContaining({ id: 'task-1', status: 'indicator_drafting' }),
        visibleTasks: [expect.objectContaining({ id: 'task-1' })],
      }),
    ]);
    expect(prisma.assessmentCycle.findMany).toHaveBeenCalledWith({
      where: {
        status: { notIn: ['draft', 'scheduled', 'launch_blocked'] },
        tasks: { some: taskScope(employee.id) },
        deletedAt: null,
      },
      include: {
        tasks: {
          where: taskScope(employee.id),
          select: { id: true, employeeId: true, status: true, isExempt: true },
        },
      },
      orderBy: { startDate: 'desc' },
    });
  });

  it('returns cycles where the current user is the direct manager of a task', async () => {
    prisma.assessmentCycle.findMany.mockResolvedValue([{
      id: 'cycle-1',
      name: '2027年第一季度',
      status: 'indicator_setting',
      tasks: [{ id: 'task-1', employeeId: 'employee-2', status: 'indicator_reviewing', isExempt: false }],
    }]);
    const manager = { ...creator, id: 'manager-1', sysRole: SysRole.manager, hrCapabilities: [] } as AuthUser;
    const visibleCycles = service as unknown as {
      findMine: (viewer: AuthUser) => Promise<unknown[]>;
    };

    await expect(visibleCycles.findMine(manager)).resolves.toEqual([
      expect.objectContaining({
        personalTask: null,
        visibleTasks: [expect.objectContaining({ id: 'task-1' })],
      }),
    ]);
    expect(prisma.assessmentCycle.findMany).toHaveBeenCalledWith({
      where: {
        status: { notIn: ['draft', 'scheduled', 'launch_blocked'] },
        tasks: {
          some: taskScope(manager.id),
        },
        deletedAt: null,
      },
      include: {
        tasks: {
          where: taskScope(manager.id),
          select: { id: true, employeeId: true, status: true, isExempt: true },
        },
      },
      orderBy: { startDate: 'desc' },
    });
  });

  it('returns approval cycles to an employee who is the saved task approver', async () => {
    prisma.assessmentCycle.findMany.mockResolvedValue([{
      id: 'cycle-1',
      name: '2027年第一季度',
      status: 'approval',
      tasks: [{ id: 'task-1', status: 'approval', isExempt: false }],
    }]);
    const approver = { ...creator, id: 'approver-1', sysRole: SysRole.employee, hrCapabilities: [] } as AuthUser;

    await expect(service.findMine(approver)).resolves.toHaveLength(1);
    expect(prisma.assessmentCycle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tasks: {
          some: {
            OR: expect.arrayContaining([
              { employeeId: approver.id },
              { approverId: approver.id },
            ]),
          },
        },
      }),
    }));
  });

  it('allows a direct manager to open a cycle that only contains team tasks', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue({
      id: 'cycle-1',
      status: 'indicator_setting',
      deadlineIndicatorSetting: null,
      deadlineIndicatorConfirm: null,
    });
    prisma.assessmentTask.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    prisma.assessmentTask.groupBy.mockResolvedValue([]);
    prisma.assessmentTemplateSnapshot.count.mockResolvedValue(1);
    const manager = { ...creator, id: 'manager-1', sysRole: SysRole.manager, hrCapabilities: [] } as AuthUser;

    await expect(service.findOne('cycle-1', manager)).resolves.toEqual(
      expect.objectContaining({ id: 'cycle-1', reviewFrequency: 'cycle' }),
    );
    expect(prisma.assessmentCycle.findUnique).toHaveBeenCalledWith({
      where: { id: 'cycle-1' },
      include: expect.objectContaining({
        periodSchedules: { orderBy: { sequence: 'asc' } },
        companyFinalApprover: { select: { id: true, name: true } },
      }),
    });
    expect(prisma.assessmentTask.count).toHaveBeenNthCalledWith(1, {
      where: {
        cycleId: 'cycle-1',
        ...taskScope(manager.id),
      },
    });
    expect(prisma.assessmentTask.count).toHaveBeenNthCalledWith(2, {
      where: {
        cycleId: 'cycle-1',
        lifecycleStatus: 'active',
        ...taskScope(manager.id),
      },
    });
  });

  it('scopes the general cycle list to the current employee task', async () => {
    prisma.assessmentCycle.count.mockResolvedValue(1);
    prisma.assessmentCycle.findMany.mockResolvedValue([{ id: 'cycle-1' }]);
    const employee = { ...creator, id: 'employee-1', sysRole: SysRole.employee, hrCapabilities: [] } as AuthUser;

    await expect(service.findAll(
      { page: 1, pageSize: 20, skip: 0, take: 20 } as any,
      employee,
    )).resolves.toEqual(expect.objectContaining({
      items: [expect.objectContaining({ id: 'cycle-1', reviewFrequency: 'cycle' })],
    }));

    expect(prisma.assessmentCycle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: { notIn: ['draft', 'scheduled', 'launch_blocked'] },
        tasks: { some: taskScope(employee.id) },
      }),
      include: expect.objectContaining({
        periodSchedules: { orderBy: { sequence: 'asc' } },
        companyFinalApprover: { select: { id: true, name: true } },
      }),
    }));
  });

  it('scopes the general cycle list to the current manager own or direct-team tasks', async () => {
    prisma.assessmentCycle.count.mockResolvedValue(1);
    prisma.assessmentCycle.findMany.mockResolvedValue([]);
    const manager = { ...creator, id: 'manager-1', sysRole: SysRole.manager, hrCapabilities: [] } as AuthUser;

    await service.findAll({ page: 1, pageSize: 20, skip: 0, take: 20 } as any, manager);

    const managerTaskScope = taskScope(manager.id);
    expect(prisma.assessmentCycle.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ tasks: { some: managerTaskScope } }),
    });
    expect(prisma.assessmentCycle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tasks: { some: managerTaskScope } }),
    }));
  });

  it('filters the cycle list by the attention status group', async () => {
    prisma.assessmentCycle.count.mockResolvedValue(0);
    prisma.assessmentCycle.findMany.mockResolvedValue([]);

    await service.findAll({
      page: 1,
      pageSize: 20,
      skip: 0,
      take: 20,
      group: 'attention',
    } as any, creator);

    const expectedWhere = { status: { in: ['draft', 'scheduled', 'launch_blocked'] }, terminatedAt: null, deletedAt: null };
    expect(prisma.assessmentCycle.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(prisma.assessmentCycle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expectedWhere,
    }));
  });

  it('keeps terminated cycles in the finished group without changing their business status', async () => {
    prisma.assessmentCycle.count.mockResolvedValue(0);
    prisma.assessmentCycle.findMany.mockResolvedValue([]);
    await service.findAll({ page: 1, pageSize: 20, skip: 0, take: 20, group: 'finished' } as any, creator);
    const where = { deletedAt: null, AND: [{ OR: [{ status: { in: ['closed'] } }, { terminatedAt: { not: null } }] }] };
    expect(prisma.assessmentCycle.count).toHaveBeenCalledWith({ where });
    expect(prisma.assessmentCycle.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
  });

  it('uses an exact cycle status instead of the broader status group', async () => {
    prisma.assessmentCycle.count.mockResolvedValue(0);
    prisma.assessmentCycle.findMany.mockResolvedValue([]);

    await service.findAll({
      page: 1,
      pageSize: 20,
      skip: 0,
      take: 20,
      group: 'attention',
      status: 'scheduled',
    } as any, creator);

    expect(prisma.assessmentCycle.count).toHaveBeenCalledWith({
      where: { status: 'scheduled', deletedAt: null },
    });
  });

  it('stores an explicit per-cycle notification mode and defaults to off', async () => {
    await service.create(quarterlyCycle({ notificationMode: 'launch_only' } as Partial<CreateCycleDto>), creator);
    expect(prisma.assessmentCycle.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ notificationMode: 'launch_only' }),
    }));

    await service.create(quarterlyCycle(), creator);
    expect(prisma.assessmentCycle.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ notificationMode: 'off' }),
    }));
  });

  it('changes notification mode only before a cycle has opened', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue({
      id: 'cycle-1',
      status: CycleStatus.draft,
      notificationMode: 'off',
    });
    prisma.assessmentCycle.findUniqueOrThrow.mockResolvedValue({
      id: 'cycle-1',
      status: CycleStatus.draft,
      notificationMode: 'launch_only',
    });

    await expect((service as any).updateNotificationMode(
      'cycle-1',
      'launch_only',
      creator,
    )).resolves.toEqual(expect.objectContaining({ notificationMode: 'launch_only' }));
    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: { id: 'cycle-1', status: CycleStatus.draft },
      data: { notificationMode: 'launch_only' },
    });
  });

  it('logically deletes a draft cycle, never physically removes it, and records the operator', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...creator, status: 'active', isAssessorOnly: false });
    prisma.assessmentCycle.findUnique.mockResolvedValue({
      id: 'cycle-1',
      name: '2027年第一季度',
      type: 'quarterly',
      status: CycleStatus.draft,
    });

    await expect(service.remove('cycle-1', creator)).resolves.toEqual({ id: 'cycle-1' });
    expect(prisma.assessmentCycle.deleteMany).not.toHaveBeenCalled();
    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'cycle-1', status: CycleStatus.draft, deletedAt: null }),
      data: expect.objectContaining({ deletedById: creator.id, deletionVersion: 1 }),
    }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: creator.id,
        action: 'cycle_draft_deleted',
        entityType: 'assessment_cycle',
        entityId: 'cycle-1',
      }),
    });
  });

  it('rejects deletion after a cycle leaves draft status', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...creator, status: 'active', isAssessorOnly: false });
    prisma.assessmentCycle.findUnique.mockResolvedValue({
      id: 'cycle-1',
      name: '2027年第一季度',
      type: 'quarterly',
      status: CycleStatus.scheduled,
    });

    await expect(service.remove('cycle-1', creator)).rejects.toMatchObject({
      response: { message: expect.stringContaining('仅草稿') },
    });
    expect(prisma.assessmentCycle.deleteMany).not.toHaveBeenCalled();
  });

  it('rejects deletion when the draft status changes during the request', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...creator, status: 'active', isAssessorOnly: false });
    prisma.assessmentCycle.findUnique.mockResolvedValue({
      id: 'cycle-1',
      name: '2027年第一季度',
      type: 'quarterly',
      status: CycleStatus.draft,
    });
    prisma.assessmentCycle.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.remove('cycle-1', creator)).rejects.toMatchObject({
      response: { message: expect.stringContaining('状态已变化') },
    });
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('does not expose organization-wide task counts to an employee', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue({
      id: 'cycle-1',
      status: 'indicator_setting',
      deadlineIndicatorSetting: null,
      deadlineIndicatorConfirm: null,
    });
    prisma.assessmentTask.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    prisma.assessmentTask.groupBy.mockResolvedValue([{ status: 'indicator_drafting', _count: { _all: 1 } }]);
    prisma.assessmentTemplateSnapshot.count.mockResolvedValue(1);
    const employee = { ...creator, id: 'employee-1', sysRole: SysRole.employee, hrCapabilities: [] } as AuthUser;

    await service.findOne('cycle-1', employee);

    expect(prisma.assessmentTask.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: { cycleId: 'cycle-1', lifecycleStatus: 'active', ...taskScope(employee.id) },
    }));
  });

  it('does not expose the frozen organization roster through general cycle details', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue({
      id: 'cycle-1',
      status: 'indicator_setting',
      deadlineIndicatorSetting: null,
      deadlineIndicatorConfirm: null,
      launchPlan: { participants: [{ employeeId: 'other-employee', employeeName: '其他员工' }] },
      launchPlanHash: 'private-plan-hash',
    });
    prisma.assessmentTask.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    prisma.assessmentTask.groupBy.mockResolvedValue([]);
    prisma.assessmentTemplateSnapshot.count.mockResolvedValue(1);
    const employee = { ...creator, id: 'employee-1', sysRole: SysRole.employee, hrCapabilities: [] } as AuthUser;

    const result = await service.findOne('cycle-1', employee);

    expect(result).not.toHaveProperty('launchPlan');
    expect(result).not.toHaveProperty('launchPlanHash');
  });

  it('returns the launched participant record from the frozen plan with actual task dispositions', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue({
      id: 'cycle-1',
      openedAt: new Date('2026-08-30T02:51:22.695Z'),
      openedById: creator.id,
      openSource: 'manual',
      launchPlan: {
        participants: [
          {
            employeeId: 'employee-active', employeeName: '俞丹',
            deptId: 'hr-team', deptName: '人事组',
            managerId: 'manager-1', managerName: '姚瑶',
            deptHeadId: 'dept-head-1', deptHeadName: '方园',
            approverId: 'approver-1', approverName: '李宏',
            participantDisposition: 'active', isExempt: false, exemptReason: null,
          },
          {
            employeeId: 'employee-exempt', employeeName: '方园',
            deptId: 'hr-team', deptName: '人事组',
            managerId: 'manager-1', managerName: '俞丹',
            participantDisposition: 'cycle_exempt', isExempt: true,
            exemptReason: '发起检查时的豁免原因',
          },
          {
            employeeId: 'company-leader', employeeName: '李宏',
            deptId: 'office', deptName: '总经办',
            managerId: null, managerName: null,
            deptHeadId: 'company-leader', deptHeadName: '李宏',
            approverId: null, approverName: null,
            participantDisposition: 'top_leader_exempt', isExempt: true,
            exemptReason: '最高负责人豁免',
          },
        ],
      },
    });
    prisma.assessmentTask.findMany.mockResolvedValue([
      {
        employeeId: 'employee-active', status: 'indicator_drafting', isExempt: false,
        participantDisposition: 'active', exemptReason: null,
      },
      {
        employeeId: 'employee-exempt', status: 'exempted', isExempt: true,
        participantDisposition: 'cycle_exempt', exemptReason: 'HR 按部门设置为本周期豁免',
      },
      {
        employeeId: 'company-leader', status: 'exempted', isExempt: true,
        participantDisposition: 'top_leader_exempt', exemptReason: '最高负责人豁免',
      },
    ]);
    prisma.user.findUnique.mockResolvedValue({ id: creator.id, name: '姚瑶' });

    const participantRecords = service as unknown as {
      findParticipantRecord: (cycleId: string) => Promise<unknown>;
    };
    await expect(Promise.resolve().then(() => participantRecords.findParticipantRecord('cycle-1'))).resolves.toEqual({
      cycleId: 'cycle-1',
      recordedAt: new Date('2026-08-30T02:51:22.695Z'),
      source: 'manual',
      operator: { id: creator.id, name: '姚瑶' },
      summary: { total: 2, active: 1, exempted: 1 },
      participants: [
        expect.objectContaining({
          employeeId: 'employee-active', employeeName: '俞丹',
          deptHeadId: 'dept-head-1', deptHeadName: '方园',
          approverId: 'approver-1', approverName: '李宏',
          participantDisposition: 'active', status: 'indicator_drafting',
        }),
        expect.objectContaining({
          employeeId: 'employee-exempt', employeeName: '方园', deptName: '人事组',
          deptHeadId: null, deptHeadName: null,
          approverId: null, approverName: null,
          participantDisposition: 'cycle_exempt', status: 'exempted',
          exemptReason: 'HR 按部门设置为本周期豁免',
        }),
      ],
    });
    expect(prisma.assessmentTask.findMany).toHaveBeenCalledWith({
      where: { cycleId: 'cycle-1' },
      select: {
        employeeId: true,
        status: true,
        isExempt: true,
        participantDisposition: true,
        exemptReason: true,
      },
    });
  });

  it('requires schedule cancellation before deadlines can be changed', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue({ id: 'cycle-1', status: 'scheduled', planVersion: 3 });

    await expect(service.updateDeadlines('cycle-1', {
      expectedPlanVersion: 3,
      deadlineIndicatorSetting: new Date('2026-12-28T00:00:00.000Z'),
    }, creator)).rejects.toMatchObject({
      response: { message: expect.stringContaining('取消预约') },
    });
  });

  it('refuses deadline edits for an already terminated cycle before any write', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue({ ...storedDraft(), status: 'self_eval', terminatedAt: new Date() });
    await expect(service.updateDeadlines('cycle-1', { expectedPlanVersion: 3 }, creator)).rejects.toThrow(ConflictException);
    expect(prisma.assessmentCycle.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('uses a status CAS so concurrent scheduling cannot race a deadline update', async () => {
    prisma.assessmentCycle.findUnique.mockResolvedValue(storedDraft({
      deadlineIndicatorSetting: new Date('2026-12-20T00:00:00.000Z'),
    }));
    prisma.assessmentCycle.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.updateDeadlines('cycle-1', {
      expectedPlanVersion: 3,
      deadlineIndicatorSetting: new Date('2026-12-21T00:00:00.000Z'),
    }, creator)).rejects.toMatchObject({
      response: { message: expect.stringContaining('刷新后重试') },
    });
    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'cycle-1', status: 'draft', planVersion: 3, terminatedAt: null },
    }));
  });

  it('preserves approval and plan version for a semantic deadline no-op', async () => {
    const cycle = storedDraft({
      deadlineIndicatorSetting: new Date('2026-12-20T00:00:00.000Z'),
    });
    prisma.assessmentCycle.findUnique.mockResolvedValue(cycle);

    const result = await service.updateDeadlines('cycle-1', {
      expectedPlanVersion: 3,
      deadlineIndicatorSetting: new Date('2026-12-20T00:00:00.000Z'),
    }, creator);

    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: { id: 'cycle-1', status: 'draft', planVersion: 3, terminatedAt: null },
      data: { planVersion: { increment: 0 } },
    });
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(result).toEqual(expect.objectContaining({
      planVersion: 3,
      reviewStatus: 'approved',
      periodSchedules: cycle.periodSchedules,
      companyFinalApprover: cycle.companyFinalApprover,
    }));
  });

  it('increments plan version and resets review metadata for a real draft deadline change', async () => {
    const cycle = storedDraft({
      deadlineIndicatorSetting: new Date('2026-12-20T00:00:00.000Z'),
    });
    const updated = {
      ...cycle,
      planVersion: 4,
      deadlineIndicatorSetting: new Date('2026-12-21T00:00:00.000Z'),
      reviewStatus: 'pending',
      reviewedAt: null,
      reviewComment: null,
    };
    prisma.assessmentCycle.findUnique
      .mockResolvedValueOnce(cycle)
      .mockResolvedValueOnce(updated);

    const result = await service.updateDeadlines('cycle-1', {
      expectedPlanVersion: 3,
      deadlineIndicatorSetting: updated.deadlineIndicatorSetting,
    }, creator);

    expect(prisma.assessmentCycle.updateMany).toHaveBeenCalledWith({
      where: { id: 'cycle-1', status: 'draft', planVersion: 3, terminatedAt: null },
      data: expect.objectContaining({
        deadlineIndicatorSetting: updated.deadlineIndicatorSetting,
        planVersion: { increment: 1 },
        reviewStatus: 'pending',
        reviewedAt: null,
        reviewComment: null,
      }),
    });
    expect(result).toEqual(expect.objectContaining({
      planVersion: 4,
      reviewStatus: 'pending',
      periodSchedules: cycle.periodSchedules,
      companyFinalApprover: cycle.companyFinalApprover,
      reviewFrequency: 'cycle',
    }));
  });

  it('returns task progress with managed cycle list items so list and detail use the same business state', async () => {
    prisma.assessmentCycle.count.mockResolvedValue(1);
    prisma.assessmentCycle.findMany.mockResolvedValue([storedDraft({
      id: 'cycle-opened',
      status: CycleStatus.self_eval,
      openedAt: new Date('2027-01-01T01:00:00.000Z'),
    })]);
    prisma.assessmentTask.groupBy.mockResolvedValue([
      { cycleId: 'cycle-opened', status: 'manager_scoring', _count: { _all: 3, approvedAt: 0 } },
      { cycleId: 'cycle-opened', status: 'exempted', _count: { _all: 1, approvedAt: 0 } },
    ]);

    const result = await service.findAll({ page: 1, pageSize: 20, skip: 0, take: 20 } as any, creator);

    expect(result.items[0]).toEqual(expect.objectContaining({
      id: 'cycle-opened',
      taskStats: expect.objectContaining({
        total: 4,
        approved: 0,
        exempted: 1,
        byStatus: { manager_scoring: 3, exempted: 1 },
      }),
    }));
    expect(prisma.assessmentTask.groupBy).toHaveBeenCalledWith({
      by: ['cycleId', 'status'],
      where: { cycleId: { in: ['cycle-opened'] }, lifecycleStatus: 'active' },
      _count: { _all: true, approvedAt: true },
    });
  });

  it('saves a postponed deadline even when it reverses the order of two nodes', async () => {
    const cycle = storedDraft({
      deadlineIndicatorSetting: new Date('2026-12-20T10:00:00.000Z'),
      deadlineIndicatorConfirm: new Date('2026-12-21T10:00:00.000Z'),
    });
    const updated = {
      ...cycle,
      planVersion: 4,
      deadlineIndicatorSetting: new Date('2026-12-23T10:00:00.000Z'),
      deadlineIndicatorConfirm: new Date('2026-12-22T10:00:00.000Z'),
      reviewStatus: 'pending',
      reviewedAt: null,
      reviewComment: null,
    };
    prisma.assessmentCycle.findUnique
      .mockResolvedValueOnce(cycle)
      .mockResolvedValueOnce(updated);

    await expect(service.updateDeadlines('cycle-1', {
      expectedPlanVersion: 3,
      deadlineIndicatorSetting: updated.deadlineIndicatorSetting,
      deadlineIndicatorConfirm: updated.deadlineIndicatorConfirm,
    }, creator)).resolves.toEqual(expect.objectContaining({
      deadlineIndicatorSetting: updated.deadlineIndicatorSetting,
      deadlineIndicatorConfirm: updated.deadlineIndicatorConfirm,
    }));
  });
});
