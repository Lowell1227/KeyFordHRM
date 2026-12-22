import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AssessmentTask, IndicatorInstance, Prisma, SysRole, TaskStatus } from '@prisma/client';
import { TasksService } from './tasks.service';
import { PrismaService } from '@/prisma/prisma.service';
import { DataScopeService } from '@/common/services/data-scope.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { ScoringService } from './scoring.service';
import { FlowService } from './flow.service';
import { AuthUser } from '@/common/types/auth.types';
import { ERROR_CODE } from '@/common/constants/error-codes';
import { IndicatorVisibilityService } from './indicator-visibility.service';
import { ObjectivesService } from '@/objectives/objectives.service';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SubmitManagerScoreDto } from './dto/submit-manager-score.dto';
import { SaveManagerEvaluationDraftDto } from './dto/save-manager-evaluation-draft.dto';
import { IndicatorVersionService } from './indicator-version.service';
import { LegacyTaskAttachmentsService } from '@/storage/legacy-task-attachments.service';

describe('TasksService', () => {
  let service: TasksService;
  let prisma: {
    user: { findMany: jest.Mock };
    assessmentTask: {
      findUnique: jest.Mock;
      count: jest.Mock;
      findMany: jest.Mock;
      update: jest.Mock;
    };
    assessmentCycle: { findUnique: jest.Mock };
    indicatorInstance: {
      findMany: jest.Mock;
      deleteMany: jest.Mock;
      create: jest.Mock;
    };
    managerEvalSummary: { upsert: jest.Mock; update: jest.Mock };
    selfEvalSummary: { upsert: jest.Mock };
    gradeResult: { upsert: jest.Mock; findUnique: jest.Mock };
    flowRecord: { create: jest.Mock; findFirst: jest.Mock };
    auditLog: { createMany: jest.Mock };
    systemConfig: { findUnique: jest.Mock };
    $transaction: jest.Mock;
  };
  let dataScope: { getVisibleEmployeeFilter: jest.Mock; getSubDeptIds: jest.Mock };
  let notificationsService: {
    create: jest.Mock;
    sendTaskReminder: jest.Mock;
    getReminderCooldownUntil: jest.Mock;
  };
  let indicatorVisibility: { validateSelection: jest.Mock };
  let objectivesService: {
    findAlignedObjectives: jest.Mock;
    assertIndicatorAlignmentCandidateIds: jest.Mock;
    findAlignedParentIndicators: jest.Mock;
  };
  let indicatorVersionService: { activateConfirmedV1: jest.Mock };
  let taskAttachments: { assertCanAttach: jest.Mock };
  let scoringService: {
    validateScore: jest.Mock;
    toScorableIndicator: jest.Mock;
    calcTaskTotal: jest.Mock;
    calcRawGrade: jest.Mock;
  };
  let flowService: { transition: jest.Mock; transitionTx: jest.Mock };
  let transactionClient: {
    $queryRaw: jest.Mock;
    assessmentTask: { update: jest.Mock; updateMany: jest.Mock };
    indicatorInstance: {
      update: jest.Mock;
      findMany: jest.Mock;
      deleteMany: jest.Mock;
      createMany: jest.Mock;
    };
    indicatorVisibilityRule: { createMany: jest.Mock };
    indicatorVisibilityDepartment: { createMany: jest.Mock };
    indicatorVisibilityUser: { createMany: jest.Mock };
    indicatorObjectiveAlignment: { createMany: jest.Mock };
    indicatorInstanceAlignment: { createMany: jest.Mock };
    managerEvalSummary: { upsert: jest.Mock; update: jest.Mock };
    selfEvalSummary: { upsert: jest.Mock };
    gradeResult: { upsert: jest.Mock; findUnique: jest.Mock };
    systemConfig: { findUnique: jest.Mock };
    flowRecord: { create: jest.Mock; findFirst: jest.Mock };
    auditLog: { createMany: jest.Mock };
  };

  beforeEach(async () => {
    transactionClient = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      assessmentTask: {
        update: jest.fn().mockImplementation(({ where, data }) => ({ ...where, ...data })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      indicatorInstance: {
        update: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      },
      indicatorVisibilityRule: { createMany: jest.fn() },
      indicatorVisibilityDepartment: { createMany: jest.fn() },
      indicatorVisibilityUser: { createMany: jest.fn() },
      indicatorObjectiveAlignment: { createMany: jest.fn() },
      indicatorInstanceAlignment: { createMany: jest.fn() },
      managerEvalSummary: { upsert: jest.fn(), update: jest.fn() },
      selfEvalSummary: { upsert: jest.fn() },
      gradeResult: { upsert: jest.fn(), findUnique: jest.fn().mockResolvedValue(null) },
      systemConfig: { findUnique: jest.fn().mockResolvedValue(null) },
      flowRecord: { create: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    prisma = {
      user: { findMany: jest.fn().mockResolvedValue([{ id: 'mgr-1', name: '主管A' }]) },
      assessmentTask: {
        findUnique: jest.fn(),
        count: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
      },
      assessmentCycle: { findUnique: jest.fn().mockResolvedValue(null) },
      indicatorInstance: {
        findMany: jest.fn(),
        deleteMany: jest.fn(),
        create: jest.fn(),
      },
      managerEvalSummary: transactionClient.managerEvalSummary,
      selfEvalSummary: transactionClient.selfEvalSummary,
      gradeResult: transactionClient.gradeResult,
      flowRecord: transactionClient.flowRecord,
      auditLog: transactionClient.auditLog,
      systemConfig: { findUnique: jest.fn() },
      $transaction: jest.fn(async (cb) => cb(transactionClient)),
    };
    dataScope = {
      getVisibleEmployeeFilter: jest.fn().mockResolvedValue({}),
      getSubDeptIds: jest.fn().mockResolvedValue([]),
    };
    notificationsService = {
      create: jest.fn(),
      sendTaskReminder: jest.fn().mockResolvedValue('notification-1'),
      getReminderCooldownUntil: jest.fn().mockResolvedValue(null),
    };
    indicatorVisibility = {
      validateSelection: jest.fn().mockResolvedValue(undefined),
    };
    objectivesService = {
      findAlignedObjectives: jest.fn().mockResolvedValue([]),
      assertIndicatorAlignmentCandidateIds: jest.fn().mockResolvedValue(undefined),
      findAlignedParentIndicators: jest.fn().mockResolvedValue([]),
    };
    indicatorVersionService = { activateConfirmedV1: jest.fn().mockResolvedValue('version-1') };
    taskAttachments = { assertCanAttach: jest.fn().mockResolvedValue(undefined) };
    scoringService = {
      validateScore: jest.fn(),
      toScorableIndicator: jest.fn((indicator) => indicator),
      calcTaskTotal: jest.fn().mockReturnValue({ totalScore: 88, rawGrade: 'B', dimensionScores: [] }),
      calcRawGrade: jest.fn().mockReturnValue('B'),
    };
    flowService = { transition: jest.fn(), transitionTx: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TasksService,
        { provide: PrismaService, useValue: prisma },
        { provide: DataScopeService, useValue: dataScope },
        { provide: NotificationsService, useValue: notificationsService },
        { provide: ScoringService, useValue: scoringService },
        { provide: FlowService, useValue: flowService },
        { provide: IndicatorVisibilityService, useValue: indicatorVisibility },
        { provide: ObjectivesService, useValue: objectivesService },
        { provide: IndicatorVersionService, useValue: indicatorVersionService },
        { provide: LegacyTaskAttachmentsService, useValue: taskAttachments },
      ],
    }).compile();

    service = module.get<TasksService>(TasksService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  function makeViewer(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
      id: 'user-1',
      sysRole: SysRole.employee,
      deptId: null,
      canViewAll: false,
      ...overrides,
    } as AuthUser;
  }

  function makeTask(status: TaskStatus): AssessmentTask {
    return {
      id: 'task-1',
      cycleId: 'cycle-1',
      cycle: { goalWorkflowVersion: 1 },
      snapshotId: 'snap-1',
      employeeId: 'emp-1',
      deptId: 'dept-1',
      managerId: 'mgr-1',
      deptHeadId: 'head-1',
      approverId: 'vp-1',
      status,
      lifecycleStatus: 'active',
      isExempt: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as AssessmentTask;
  }

  it('marks a notice for the employee goal action even when the employee also manages a team', async () => {
    const task = { ...makeTask(TaskStatus.indicator_confirming), employeeId: 'mgr-1', managerId: 'mgr-1' };
    await (service as any).notifyGoalHandler(task, makeViewer({ id: 'head-1' }));
    expect(notificationsService.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'mgr-1', taskId: 'task-1', type: 'indicator_setting_notice',
      extraData: { action: 'employee_goal' },
    }));
  });

  function makeIndicator(overrides: Partial<IndicatorInstance> = {}): IndicatorInstance {
    return {
      id: 'ind-1',
      taskId: 'task-1',
      templateIndicatorId: null,
      name: '指标A',
      description: null,
      scoringStandard: null,
      targetValue: new Prisma.Decimal(100),
      unit: null,
      weight: new Prisma.Decimal(0.5),
      indicatorType: 'kpi',
      dimensionName: '维度',
      dimensionWeight: new Prisma.Decimal(1),
      sortOrder: 0,
      actualValue: '90',
      actualNote: null,
      selfScore: new Prisma.Decimal(80),
      selfComment: '自评备注',
      managerScore: new Prisma.Decimal(85),
      managerComment: '主管评语',
      extraScores: [{ label: 'Stretch', value: 2 }],
      finalScore: new Prisma.Decimal(85),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    } as IndicatorInstance;
  }

  describe('manager evaluation DTO validation', () => {
    it('requires a score on every final indicator item', async () => {
      const dto = plainToInstance(SubmitManagerScoreDto, {
        expectedUpdatedAt: '2026-08-08T08:00:00.000Z',
        indicators: [{ id: '11111111-1111-4111-8111-111111111111' }],
        evalSummary: {},
      });

      const errors = await validate(dto);

      expect(JSON.stringify(errors)).toContain('managerScore');
    });

    it('rejects an extra-score label containing only whitespace', async () => {
      const dto = plainToInstance(SaveManagerEvaluationDraftDto, {
        expectedUpdatedAt: '2026-08-08T08:00:00.000Z',
        indicators: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            extraScores: [{ label: '   ', value: 2 }],
          },
        ],
        evalSummary: {},
      });

      const errors = await validate(dto);

      expect(JSON.stringify(errors)).toContain('label');
    });

    it('trims a valid extra-score label before validation', async () => {
      const dto = plainToInstance(SaveManagerEvaluationDraftDto, {
        expectedUpdatedAt: '2026-08-08T08:00:00.000Z',
        indicators: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            extraScores: [{ label: '  Stretch  ', value: 2 }],
          },
        ],
        evalSummary: {},
      });

      await expect(validate(dto)).resolves.toEqual([]);
      expect(dto.indicators[0].extraScores?.[0].label).toBe('Stretch');
    });

    it('accepts an explicit null draft score and empty clearable text', async () => {
      const dto = plainToInstance(SaveManagerEvaluationDraftDto, {
        expectedUpdatedAt: '2026-08-08T08:00:00.000Z',
        indicators: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            managerScore: null,
            managerComment: '',
          },
        ],
        evalSummary: {
          strengths: '',
          improvements: '',
          developmentPlan: '',
        },
      });

      await expect(validate(dto)).resolves.toEqual([]);
      expect(dto.indicators[0].managerScore).toBeNull();
    });
  });

  function buildFullTask(status: TaskStatus, publishVisibleFields: Prisma.JsonValue = null) {
    return {
      ...makeTask(status),
      employee: { name: '员工A', employeeNo: 'E001', position: '高级工程师' },
      dept: { name: '部门A' },
      indicatorInstances: [makeIndicator()],
      selfEvalSummary: {
        achievements: '成就',
        improvements: null,
        suggestions: null,
        nextGoals: null,
        supportNeeded: null,
        attachments: [],
        submittedAt: new Date(),
      },
      managerEvalSummary: {
        strengths: '优势',
        improvements: null,
        developmentPlan: null,
        submittedAt: new Date(),
      },
      gradeResult: {
        calculatedScore: new Prisma.Decimal(85),
        rawGrade: 'B',
        calibratedGrade: null,
        calibrationNote: null,
        isVeto: true,
        vetoReason: 'Policy breach',
        vetoOperatorId: 'mgr-1',
        coefficient: new Prisma.Decimal(1.0),
        isPublished: ['published', 'confirmed', 'appealing', 'closed'].includes(status),
        employeeConfirmedAt: null,
      },
      flowRecords: [],
      periods: [],
      cycle: { publishVisibleFields, workflowVersion: 1 },
    };
  }

  describe('findMine', () => {
    it('keeps a requested employee filter inside the existing task data scope', async () => {
      dataScope.getVisibleEmployeeFilter.mockResolvedValue({ id: { in: ['emp-1'] } });
      prisma.assessmentTask.count.mockResolvedValue(0);
      prisma.assessmentTask.findMany.mockResolvedValue([]);
      await service.findAll({ employeeId: 'emp-2', page: 1, pageSize: 10 } as any, makeViewer({ id: 'manager-1' }));
      expect(prisma.assessmentTask.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ employeeId: 'emp-2', employee: { id: { in: ['emp-1'] } } }),
      }));
    });
    it.each(['findMine', 'findAll'] as const)('masks the employee unpublished result in %s while retaining other-employee and published results', async method => {
      const base = buildFullTask('hr_calibration');
      prisma.assessmentTask.count.mockResolvedValue(3);
      prisma.assessmentTask.findMany.mockResolvedValue([
        base, { ...base, id: 'other-task', employeeId: 'other' },
        { ...base, id: 'published-task', status: 'published' },
      ]);
      const result = await service[method]({ page: 1, pageSize: 20 } as any, makeViewer({ id: 'emp-1', sysRole: SysRole.hr }));
      expect(result.items[0]).toMatchObject({ totalScore: null, rawGrade: null });
      expect(result.items[1]).toMatchObject({ totalScore: 85, rawGrade: 'B' });
      expect(result.items[2]).toMatchObject({ totalScore: 85, rawGrade: 'B' });
    });
    it('returns workflow-v2 period submission state for employee task status derivation', async () => {
      const openAt = new Date('2026-09-01T01:00:00.000Z');
      prisma.assessmentTask.count.mockResolvedValue(1);
      prisma.assessmentTask.findMany.mockResolvedValue([{
        ...makeTask(TaskStatus.manager_scoring),
        employee: { name: '方园' },
        dept: { name: '人事组' },
        cycle: { name: '2026 Q3 季度考核（902LW测试）', workflowVersion: 2 },
        gradeResult: null,
        periods: [{
          id: 'period-2026-08',
          periodKey: '2026-08',
          periodType: 'month',
          sequence: 2,
          status: 'self_eval',
          selfEvalOpenAt: openAt,
          selfEvalDueAt: new Date('2026-09-18T10:00:00.000Z'),
          managerDueAt: new Date('2026-09-19T10:00:00.000Z'),
          employeeSubmittedAt: null,
          managerSubmittedAt: null,
        }],
      }]);

      const result = await service.findMine({ page: 1, pageSize: 20 } as any, makeViewer({ id: 'emp-1' }));

      expect(result.items[0]).toMatchObject({
        status: TaskStatus.manager_scoring,
        workflowVersion: 2,
        periods: [{
          id: 'period-2026-08',
          periodKey: '2026-08',
          status: 'self_eval',
          employeeSubmittedAt: null,
          managerSubmittedAt: null,
        }],
      });
    });
  });

  describe('findOne', () => {
    const a = '10000000-0000-4000-8000-000000000001';
    const b = '10000000-0000-4000-8000-000000000002';
    const missing = '10000000-0000-4000-8000-000000000003';

    it('groups simultaneous detail reads by id without sharing decisions, masks or missing rows', async () => {
      const first = { ...buildFullTask('hr_calibration'), id: a };
      const second = { ...buildFullTask('indicator_drafting'), id: b, employeeId: 'emp-2' };
      prisma.assessmentTask.findMany.mockResolvedValue([second, first]);
      const emp = makeViewer({ id: 'emp-1' });
      const found = await Promise.allSettled([
        service.findOne(a, emp),
        service.findOne(b, makeViewer({ id: 'emp-2' })),
        service.findOne(a, makeViewer({ id: 'mgr-1' })),
        service.findOne(b, emp),
        service.findOne(missing, emp),
      ]);
      expect(prisma.assessmentTask.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.assessmentTask.findMany.mock.calls[0][0].where).toEqual({ id: { in: [a, b, missing] } });
      expect(found[0]).toMatchObject({ status: 'fulfilled', value: { id: a, gradeResult: null } });
      expect(found[1]).toMatchObject({ status: 'fulfilled', value: { id: b } });
      expect(found[2]).toMatchObject({ status: 'fulfilled', value: { id: a, gradeResult: { rawGrade: 'B' } } });
      expect(found[3]).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
      expect(found[4]).toMatchObject({ status: 'rejected', reason: expect.any(NotFoundException) });
      prisma.assessmentTask.findUnique.mockResolvedValue(null);
      await expect(service.findOne(a, emp)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('propagates a grouped database failure and retries with a fresh read only on request', async () => {
      prisma.assessmentTask.findMany.mockRejectedValueOnce(new Error('unavailable'));
      const read = (id: string) => service.findOne(id, makeViewer({ id: 'emp-1' }));
      const results = await Promise.allSettled([read(a), read(b)]);
      for (const result of results) expect(result).toMatchObject({ status: 'rejected', reason: new Error('unavailable') });
      prisma.assessmentTask.findUnique.mockResolvedValueOnce({ ...buildFullTask('indicator_drafting'), id: a });
      expect((await read(a)).id).toBe(a);
      expect(prisma.assessmentTask.findUnique).toHaveBeenCalledTimes(1);
    });

    it('rechecks a changed write version independently of a failed GET batch without replaying writes', async () => {
      const task = { ...buildFullTask('indicator_drafting'), id: a };
      const revised = { ...task, updatedAt: new Date(task.updatedAt.getTime() + 1) };
      const fresh = { ...revised, status: 'indicator_reviewing' };
      prisma.assessmentTask.findMany.mockRejectedValueOnce(new Error('unavailable'));
      prisma.assessmentTask.findUnique.mockResolvedValueOnce(revised).mockResolvedValueOnce(fresh);
      const [after, reads] = await Promise.all([
        service['loadTaskDetailRow'](a, {
          updatedAt: task.updatedAt, ids: new Set(['ind-1']),
          departments: false, users: false, objectives: false, parents: false,
        }),
        Promise.allSettled([a, b].map(id => service.findOne(id, makeViewer({ id: 'emp-1' })))),
      ]);
      expect(after.status).toBe('indicator_reviewing');
      expect(reads.map(result => result.status)).toEqual(['rejected', 'rejected']);
      expect(prisma.assessmentTask.findUnique).toHaveBeenCalledTimes(2);
      expect(prisma.assessmentTask.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: a } }));
      expect(prisma.assessmentTask.findMany.mock.calls[0][0].include.indicatorInstances.include.visibleUsers).toBeTruthy();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('excludes retired current goals while retaining submitted period evidence', async () => {
      const task = buildFullTask('published');
      const active = { ...makeIndicator(), retiredAt: null };
      const retired = { ...makeIndicator(), id: 'retired', retiredAt: new Date() };
      const periods = [{
        id: 'old-month', periodKey: '2026-09', status: 'completed',
        employeeSubmittedAt: new Date(), managerSubmittedAt: new Date(),
        selfScoreTotal: new Prisma.Decimal(90), managerScoreTotal: new Prisma.Decimal(85),
        indicatorReviews: [{
          selfScore: new Prisma.Decimal(90), managerScore: new Prisma.Decimal(85),
          indicatorVersionItem: { id: 'old-item', sourceInstanceId: 'retired', name: 'Old goal', weight: new Prisma.Decimal(1), indicatorType: 'kpi' },
        }],
      }];
      prisma.assessmentTask.findUnique.mockImplementation(async (query) => ({
        ...task, periods,
        indicatorInstances: [active, retired].filter(indicator =>
          query.include?.indicatorInstances?.where?.retiredAt === null ? indicator.retiredAt === null : true),
      }));

      const result = await service.findOne('task-1', makeViewer({ id: 'mgr-1' }));

      expect(result.indicatorInstances.map(indicator => indicator.id)).toEqual([active.id]);
      expect(result.resultEvidence?.indicators).toEqual([expect.objectContaining({ id: 'retired', avgManagerScore: 85 })]);
      expect(transactionClient.indicatorInstance.deleteMany).not.toHaveBeenCalled();
      expect(transactionClient.gradeResult.upsert).not.toHaveBeenCalled();
    });

    it('does not return HR interview records in an employee result', async () => {
      const task: any = buildFullTask('published', null);
      task.performanceInterview = { achievements: 'HR-only interview notes' };
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1' }));
      expect(result).not.toHaveProperty('performanceInterview');
      expect(JSON.stringify(result)).not.toContain('HR-only interview notes');
      expect(prisma.assessmentTask.findUnique.mock.calls[0][0].include).not.toHaveProperty('performanceInterview');
    });
    it.each(['approval', 'manager_scoring', 'published'] as const)('retains employee objection attribution without original snapshots for own %s detail', async status => {
      const task: any = buildFullTask(status, { total_score: false, grade: false });
      if (status === 'approval') task.approvedAt = new Date();
      task.flowRecords = [{ id: 'objection-1', nodeType: 'appeal', action: 'reject', actorId: 'emp-1', actor: { name: '员工' }, createdAt: new Date(),
        comment: '员工异议原因', extraData: { type: 'prepublication_appeal', source: 'employee', appealId: 'private-appeal-id', originalResult: { rawGrade: 'A', comment: 'private-original-snapshot' } } }];
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1' }));
      expect(result.flowRecords[0].extraData).toEqual({ type: 'prepublication_appeal', source: 'employee' });
      expect(JSON.stringify(result)).not.toContain('private-original-snapshot');
      expect(JSON.stringify(result)).not.toContain('private-appeal-id');
    });

    it.each([
      ['approval', 'head-1', null, 88],
      ['approval', 'emp-1', null, null],
      ['published', 'emp-1', { total_score: false, grade: false, indicator_scores: false }, null],
      ['published', 'emp-1', { total_score: true, grade: true, indicator_scores: true }, 88],
    ] as const)('shared evidence keeps authorization and own visibility for %s / %s', async (status, id, visible, managerScore) => {
      const task: any = buildFullTask(status, visible);
      task.periods = [{ periodKey: '2026-07', status: 'completed', selfScoreTotal: new Prisma.Decimal(84), managerScoreTotal: new Prisma.Decimal(88), selfGrade: 'B', managerGrade: 'A', indicatorReviews: [{ selfScore: new Prisma.Decimal(84), managerScore: new Prisma.Decimal(88), indicatorVersionItem: { id: 'version-one', sourceInstanceId: 'ind-1', name: '指标A', weight: new Prisma.Decimal(1), indicatorType: 'kpi' } }] }];
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      const result = await service.findOne('task-1', makeViewer({ id }));
      expect(result.resultEvidence?.periods[0]).toMatchObject({ selfScoreTotal: 84, managerScoreTotal: managerScore, managerGrade: managerScore == null ? null : 'A' });
      expect(result.resultEvidence?.indicators[0]).toMatchObject({ name: '指标A', avgSelfScore: 84, avgManagerScore: managerScore });
      const query = prisma.assessmentTask.findUnique.mock.calls[0][0];
      expect(query.include.periods.select.indicatorReviews.select.indicatorVersionItem.select.sourceInstanceId).toBe(true);
    });

    it('returns position and approval time needed by the embedded result drawer', async () => {
      const task: any = buildFullTask('approval');
      task.approvedAt = new Date('2026-09-09T02:30:00.000Z');
      prisma.assessmentTask.findUnique.mockResolvedValue(task);

      const result = await service.findOne('task-1', makeViewer({ id: 'head-1' }));

      expect(result).toMatchObject({
        employeeNo: 'E001',
        position: '高级工程师',
        approvedAt: new Date('2026-09-09T02:30:00.000Z'),
      });
      expect(prisma.assessmentTask.findUnique).toHaveBeenCalledWith(expect.objectContaining({
        include: expect.objectContaining({
          employee: { select: { name: true, employeeNo: true, position: true } },
        }),
      }));
    });

    it('masks result-bearing workflow metadata before publication, even for an HR employee', async () => {
      const task: any = buildFullTask('hr_calibration');
      task.flowRecords = ['manager_score', 'dept_review', 'hr_calibration', 'approval'].map(nodeType => ({
        id: nodeType, nodeType, action: 'submit', actorId: 'mgr-1', actor: { name: '主管' }, createdAt: new Date(),
        comment: '最终等级 A（参考均分 93.17）',
        extraData: { type: 'final_grade_submitted', grade: 'A', calculatedScore: 93.17, comment: '私密周期评语' },
      }));
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1', sysRole: SysRole.hr }));
      expect(result.flowRecords).toHaveLength(4);
      for (const record of result.flowRecords) expect(record).toMatchObject({ comment: null, extraData: null });
      expect(JSON.stringify(result)).not.toContain('93.17');
    });
    it.each([
      ['manager_scoring', true, 'emp-1', false],
      ['published', false, 'emp-1', false],
      ['published', true, 'emp-1', true],
      ['manager_scoring', false, 'mgr-1', true],
    ] as const)('respects cycle-comment visibility for %s, configured %s, viewer %s', async (status, visible, viewerId, canRead) => {
      const task: any = buildFullTask(status, {manager_comment:visible});
      task.flowRecords = [{id:'record-1',nodeType:'manager_score',action:'submit',actorId:'mgr-1',actor:{name:'主管'},createdAt:new Date(),
        comment:'整周期结果评定',extraData:{type:'final_grade_submitted',comment:'仅在允许时可见的周期评语'}}];
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      const result = await service.findOne('task-1',makeViewer({id:viewerId}));
      expect(JSON.stringify(result).includes('仅在允许时可见的周期评语')).toBe(canRead);
    });

    it('hydrates the same pending cycle grade state without exposing monthly manager scores', async () => {
      const task: any = buildFullTask('manager_scoring');
      task.cycle.workflowVersion = 2;
      task.periods = [{ id: 'done-month', periodKey: '2026-09', periodType: 'month', sequence: 1, status: 'completed',
        employeeSubmittedAt: new Date(), managerSubmittedAt: new Date(), lockedAt: new Date(), managerScoreTotal: new Prisma.Decimal(90) }];
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      const result = await service.findOne('task-1', makeViewer({ id: 'mgr-1' }));
      expect(result).toMatchObject({ managerStageState: 'pending' });
      expect(result.periods[0]).not.toHaveProperty('managerScoreTotal');
    });

    it('returns workflow v2 monthly periods so the employee can enter the active review', async () => {
      const task: any = buildFullTask('self_eval');
      const openAt = new Date('2027-02-01T01:00:00.000Z');
      task.cycle.workflowVersion = 2;
      task.periods = [{
        id: 'period-2027-01',
        periodKey: '2027-01',
        periodType: 'month',
        sequence: 1,
        status: 'self_eval',
        selfEvalOpenAt: openAt,
        selfEvalDueAt: new Date('2027-02-03T10:00:00.000Z'),
        managerDueAt: new Date('2027-02-08T10:00:00.000Z'),
        employeeSubmittedAt: null,
        managerSubmittedAt: null,
      }];
      prisma.assessmentTask.findUnique.mockResolvedValue(task);

      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1' }));

      expect(result).toMatchObject({
        workflowVersion: 2,
        employeeNo: 'E001',
        managerName: '主管A',
        periods: [{
          id: 'period-2027-01',
          periodKey: '2027-01',
          status: 'self_eval',
          selfEvalOpenAt: openAt,
        }],
      });
    });

    it('returns the exemption flag and reason for an exempt employee task', async () => {
      const task: any = buildFullTask('exempted');
      task.isExempt = true;
      task.exemptReason = 'HR 在本周期中明确设置为豁免';
      task.indicatorInstances = [];
      prisma.assessmentTask.findUnique.mockResolvedValue(task);

      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1' }));

      expect(result).toMatchObject({
        status: 'exempted',
        isExempt: true,
        exemptReason: 'HR 在本周期中明确设置为豁免',
      });
    });

    it('返回当前处理人、截止时间与催办能力', async () => {
      const deadline = new Date('2026-12-29T00:00:00.000Z');
      const task: any = buildFullTask('indicator_reviewing');
      prisma.user.findMany.mockResolvedValue([
        { id: 'mgr-1', name: '王主管' },
        { id: 'head-1', name: '李负责人' },
        { id: 'vp-1', name: '陈审批人' },
      ]);
      task.cycle = {
        ...task.cycle,
        name: '2027 Q1',
        deadlineIndicatorSetting: deadline,
      };
      prisma.assessmentTask.findUnique.mockResolvedValue(task);

      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1' }));

      expect(result.workflowContext).toMatchObject({
        stage: 'goal_setting',
        statusLabel: '待主管审核目标',
        currentHandler: { id: 'mgr-1', name: '王主管', nodeType: 'manager' },
        currentDeadline: deadline,
        canRemind: true,
        reminderNodeType: 'manager',
      });
    });

    it('详情返回冻结的部门复核人供页面识别真实操作身份', async () => {
      const task: any = buildFullTask('dept_review');
      task.deptHeadId = 'head-1';
      prisma.user.findMany.mockResolvedValue([{ id: 'head-1', name: '虚拟部门负责人' }]);
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      const result = await service.findOne('task-1', makeViewer({ id: 'head-1' }));
      expect(result).toMatchObject({ deptHeadId: 'head-1', deptHeadName: '虚拟部门负责人' });
    });

    it('已审批后由员工确认，员工本人不显示催办', async () => {
      const task: any = buildFullTask('approval');
      task.approvedAt = new Date();
      task.cycle.deadlinePublish = new Date('2027-04-01T00:00:00Z');
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1' }));
      expect(result.workflowContext).toMatchObject({
        statusLabel: '待确认结果', currentHandler: { id: 'emp-1', nodeType: 'employee' }, canRemind: false,
        reminderNodeType: 'employee', currentDeadline: task.cycle.deadlinePublish,
      });
    });

    it('目标确认后、自评未开放时清晰标识等待状态', async () => {
      const selfEvalOpenAt = new Date('2027-04-01T00:00:00.000Z');
      const task: any = buildFullTask('goal_confirmed');
      task.cycle = { ...task.cycle, name: '2027 Q1', selfEvalOpenAt };
      prisma.assessmentTask.findUnique.mockResolvedValue(task);

      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1' }));

      expect(result.workflowContext).toMatchObject({
        stage: 'goal_setting',
        statusLabel: '目标已确认，待自评开放',
        currentHandler: null,
        currentDeadline: selfEvalOpenAt,
        canRemind: false,
      });
    });

    it('员工本人在公示前看不到主管评分、final_score、总分、等级', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(buildFullTask('manager_scoring'));

      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1' }));

      expect(result.totalScore).toBeNull();
      expect(result.rawGrade).toBeNull();
      expect(result.gradeResult).toBeNull();
      expect(result.managerEvalSummary).toBeNull();

      const ind = result.indicatorInstances[0];
      expect(ind.selfScore).toBe(80);
      expect(ind.selfComment).toBe('自评备注');
      expect(ind.managerScore).toBeNull();
      expect(ind.managerComment).toBeNull();
      expect(ind.extraScores).toEqual([]);
      expect(ind.finalScore).toBeNull();
    });

    it('员工本人在公示后按 publishVisibleFields 遮蔽', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(
        buildFullTask('published', {
          total_score: true,
          grade: true,
          indicator_scores: false,
          manager_comment: false,
          coefficient: false,
        }),
      );

      const result = await service.findOne('task-1', makeViewer({ id: 'emp-1' }));

      expect(result.totalScore).toBe(85);
      expect(result.rawGrade).toBe('B');
      const ind = result.indicatorInstances[0];
      expect(ind.selfScore).toBe(80);
      expect(ind.managerScore).toBeNull();
      expect(ind.finalScore).toBeNull();
      expect(ind.extraScores).toEqual([]);
      expect(ind.managerComment).toBeNull();
      expect(result.managerEvalSummary).toBeNull();
      expect(result.gradeResult?.coefficient).toBeNull();
      expect(result.gradeResult).toMatchObject({
        isVeto: false,
        vetoReason: null,
        vetoOperatorId: null,
        vetoOperatorName: null,
      });
    });

    it('非员工查看不受 D18 遮蔽影响', async () => {
      const managerScoredAt = new Date('2026-08-08T07:55:00.000Z');
      const task = buildFullTask('manager_scoring');
      task.managerScoredAt = managerScoredAt;
      task.indicatorInstances[0].extraScores = [{ label: 'Stretch', value: 2 }];
      prisma.assessmentTask.findUnique.mockResolvedValue(task);

      const result = await service.findOne('task-1', makeViewer({ id: 'mgr-1' }));

      expect(result.totalScore).toBe(85);
      expect(result.managerScoredAt).toEqual(managerScoredAt);
      expect(result.indicatorInstances[0].managerScore).toBe(85);
      expect(result.indicatorInstances[0].finalScore).toBe(85);
      expect(result.indicatorInstances[0].extraScores).toEqual([{ label: 'Stretch', value: 2 }]);
      expect(result.gradeResult).toMatchObject({
        isVeto: true,
        vetoReason: 'Policy breach',
        vetoOperatorId: 'mgr-1',
        vetoOperatorName: '主管A',
      });
    });

    it('无权限查看抛 403', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(buildFullTask('manager_scoring'));

      await expect(service.findOne('task-1', makeViewer({ id: 'other' }))).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('任务不存在抛 404', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(null);

      await expect(service.findOne('task-1', makeViewer())).rejects.toThrow(NotFoundException);
    });
  });

  describe('remindCurrentHandler', () => {
    it('员工可催办当前审核目标的主管', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(makeTask('indicator_reviewing'));

      await expect(
        service.remindCurrentHandler('task-1', makeViewer({ id: 'emp-1' })),
      ).resolves.toEqual({ sent: true, nodeType: 'manager' });
      expect(notificationsService.sendTaskReminder).toHaveBeenCalledWith(
        'task-1',
        'manager',
        'emp-1',
      );
    });

    it('当前处理人不能催办自己', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(makeTask('indicator_reviewing'));

      await expect(
        service.remindCurrentHandler(
          'task-1',
          makeViewer({ id: 'mgr-1', sysRole: SysRole.manager }),
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('目标已确认等待自评开放时不可催办', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(makeTask('goal_confirmed'));

      await expect(
        service.remindCurrentHandler('task-1', makeViewer({ id: 'emp-1' })),
      ).rejects.toThrow(ConflictException);
    });

    it('员工可催办当前负责校准的 HR', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('hr_calibration'),
        cycle: { hrOwnerId: 'hr-1', hrOwner: { id: 'hr-1', name: '王小华' } },
      } as any);

      await expect(
        service.remindCurrentHandler('task-1', makeViewer({ id: 'emp-1' })),
      ).resolves.toEqual({ sent: true, nodeType: 'hr' });
      expect(notificationsService.sendTaskReminder).toHaveBeenCalledWith(
        'task-1',
        'hr',
        'emp-1',
      );
    });
  });

  describe('visibility persistence and aligned objectives', () => {
    const updatedAt = new Date('2026-08-08T08:00:00.000Z');

    const relationNames = (query: any) => Object.entries(query.include.indicatorInstances.include)
      .filter(([, selection]) => Boolean(selection)).map(([name]) => name);

    it.each(['save', 'submit'] as const)('omits only empty link reads on %s, with the same response as GET', async action => {
      const viewer = makeViewer({ id: 'emp-1' });
      const initial = { ...makeTask('indicator_drafting'), updatedAt, cycle: { goalWorkflowVersion: 2 } };
      const committed = buildFullTask(action === 'save' ? 'indicator_drafting' : 'indicator_reviewing');
      Object.assign(flowService, { syncCycleStage: jest.fn() });
      prisma.assessmentTask.findUnique.mockResolvedValueOnce(initial).mockImplementation(async ({ include }) => {
        const relations = include.indicatorInstances.include;
        const [indicator] = transactionClient.indicatorInstance.createMany.mock.calls[0][0].data;
        return {
          ...committed,
          cycle: initial.cycle,
          updatedAt: transactionClient.assessmentTask.updateMany.mock.calls[0][0].data.updatedAt,
          indicatorInstances: [{
            ...makeIndicator(), ...indicator,
            ...Object.fromEntries(Object.keys(relations).filter(key => relations[key]).map(key => [key, []])),
            visibilityRules: [{ scope: 'company' }],
          }],
        };
      });
      const result = await service.setIndicators('task-1', {
        expectedUpdatedAt: updatedAt.toISOString(), action,
        instances: [{ name: 'Delivery', weight: 1, visibilityScope: 'company' }],
      } as any, viewer);
      expect(prisma.assessmentTask.findUnique).toHaveBeenCalledTimes(2);
      const readback = prisma.assessmentTask.findUnique.mock.calls[1][0];
      expect(readback.where).toEqual({ id: 'task-1', updatedAt: result.updatedAt });
      expect(relationNames(readback)).toEqual(['visibilityRules']);
      expect(result).toEqual(await service.findOne('task-1', viewer));
      expect(relationNames(prisma.assessmentTask.findUnique.mock.calls[2][0])).toHaveLength(5);
      expect(notificationsService.create).toHaveBeenCalledTimes(action === 'submit' ? 1 : 0);
      expect(transactionClient.flowRecord.create).toHaveBeenCalledTimes(1);
    });

    it('rereads a populated link instead of echoing an audience removed after the write', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValueOnce({ ...makeTask('indicator_drafting'), updatedAt })
        .mockImplementationOnce(async ({ where }) => ({
          ...buildFullTask('indicator_drafting'), updatedAt: where.updatedAt,
          indicatorInstances: [{ ...makeIndicator(), ...transactionClient.indicatorInstance.createMany.mock.calls[0][0].data[0],
            visibleUsers: [], visibilityRules: [{ scope: 'custom' }] }],
        }));
      const result = await service.setIndicators('task-1', {
        expectedUpdatedAt: updatedAt.toISOString(), action: 'save',
        instances: [{ name: 'Delivery', visibilityScope: 'custom', visibleUserIds: ['removed'] }],
      } as any, makeViewer({ id: 'emp-1' }));
      expect(relationNames(prisma.assessmentTask.findUnique.mock.calls[1][0])).toEqual(['visibleUsers', 'visibilityRules']);
      expect(result.indicatorInstances[0].visibleUserIds).toEqual([]);
    });

    it.each(['version', 'instances'])('falls back to full relations on concurrent %s change without replaying writes', async change => {
      const newer = { ...buildFullTask('indicator_drafting'), indicatorInstances: [{
        ...makeIndicator(), id: 'replacement', visibleDepartments: [{ departmentId: 'new-dept' }],
      }] };
      prisma.assessmentTask.findUnique.mockResolvedValueOnce({ ...makeTask('indicator_drafting'), updatedAt })
        .mockResolvedValueOnce(change === 'version' ? null : buildFullTask('indicator_drafting'))
        .mockResolvedValueOnce(newer);
      const result = await service.setIndicators('task-1', {
        expectedUpdatedAt: updatedAt.toISOString(), action: 'save',
        instances: [{ name: 'Delivery', visibilityScope: 'company' }],
      } as any, makeViewer({ id: 'emp-1' }));
      expect(prisma.assessmentTask.findUnique).toHaveBeenCalledTimes(3);
      const fallback = prisma.assessmentTask.findUnique.mock.calls[2][0];
      expect(fallback.where).toEqual({ id: 'task-1' });
      expect(relationNames(fallback)).toHaveLength(5);
      expect(result.indicatorInstances[0]).toMatchObject({ id: 'replacement', visibleDepartmentIds: ['new-dept'] });
      expect(transactionClient.indicatorInstance.createMany).toHaveBeenCalledTimes(1);
      expect(transactionClient.flowRecord.create).toHaveBeenCalledTimes(1);
    });

    it('validates every visibility selection before saving an employee proposal', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('indicator_drafting'),
        updatedAt,
      });
      transactionClient.flowRecord.create.mockResolvedValue({ createdAt: updatedAt });

      await service.submitIndicatorProposal(
        'task-1',
        {
          items: [{
            name: 'Revenue',
            weight: 1,
            visibilityScopes: ['supervisors', 'department'],
            visibleDepartmentIds: [],
            visibleUserIds: [],
            alignedObjectiveIds: [],
          }],
        } as any,
        makeViewer({ id: 'emp-1' }),
      );

      expect(indicatorVisibility.validateSelection).toHaveBeenCalledWith(
        [expect.objectContaining({ visibilityScopes: ['department', 'supervisors'] })],
        expect.objectContaining({ id: 'task-1' }),
        expect.objectContaining({ id: 'emp-1' }),
      );
    });

    it('allows an HR administrator to save their own goal draft as the employee', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('indicator_drafting'),
        updatedAt,
      });
      jest.spyOn(service as any, 'loadTaskDetailRow').mockResolvedValue(buildFullTask('indicator_drafting'));

      await expect(service.setIndicators(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          action: 'save',
          instances: [{ name: 'Quarterly delivery', weight: 1, visibilityScope: 'company' }],
        } as any,
        makeViewer({ id: 'emp-1', sysRole: SysRole.hr }),
      )).resolves.toMatchObject({ id: 'task-1' });

      expect(transactionClient.indicatorInstance.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [expect.objectContaining({ name: 'Quarterly delivery' })],
        }),
      );
    });

    it('rejects a submitted goal set whose weights do not total 100 percent', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('indicator_setting'),
        updatedAt,
      });

      await expect(service.setIndicators(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          action: 'submit',
          instances: [{
            name: 'Quarterly delivery',
            weight: 0.8,
            visibilityScope: 'company',
            visibleDepartmentIds: [],
            visibleUserIds: [],
            alignedObjectiveIds: [],
          }],
        } as any,
        makeViewer({ id: 'emp-1' }),
      )).rejects.toMatchObject({
        response: expect.objectContaining({ message: '提交目标前权重合计必须为 100%' }),
      });

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('preserves a partial weight when saving a goal draft', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('indicator_setting'),
        updatedAt,
      });
      jest.spyOn(service as any, 'loadTaskDetailRow').mockResolvedValue(buildFullTask('indicator_setting'));

      await service.setIndicators(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          action: 'save',
          instances: [{
            name: 'Quarterly delivery',
            weight: 0.8,
            visibilityScope: 'company',
            visibleDepartmentIds: [],
            visibleUserIds: [],
            alignedObjectiveIds: [],
          }],
        } as any,
        makeViewer({ id: 'emp-1' }),
      );

      expect(transactionClient.indicatorInstance.createMany.mock.calls[0][0].data[0].weight.toString()).toBe('0.8');
    });

    it('batches frozen roles and flow actors without loading unrelated alignment candidates', async () => {
      const task = buildFullTask('indicator_drafting');
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...task, cycle: { ...task.cycle, hrOwnerId: 'hr-1' },
        flowRecords: [{ actorId: 'mgr-1' }, { actorId: 'actor-1' }, { actorId: null }],
      });
      prisma.user.findMany.mockResolvedValue([{ id: 'mgr-1', name: 'Manager' }, { id: 'actor-1', name: 'Actor' }]);
      const detail = await service.findOne('task-1', makeViewer({ id: 'mgr-1' }));
      expect(detail.managerName).toBe('Manager');
      expect(detail.flowRecords.map(record => record.actorName)).toEqual(['Manager', 'Actor', null]);
      expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.user.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['mgr-1', 'head-1', 'vp-1', 'hr-1', 'actor-1'] } },
        select: { id: true, name: true },
      });
      expect(prisma.assessmentTask.findUnique).toHaveBeenCalledTimes(1);
      expect(objectivesService.findAlignedObjectives).not.toHaveBeenCalled();
      expect(objectivesService.findAlignedParentIndicators).not.toHaveBeenCalled();
    });

    it('returns only aligned objectives that remain visible to the viewer', async () => {
      const task = buildFullTask('indicator_reviewing');
      task.indicatorInstances = [
        {
          ...makeIndicator(),
          visibilityScope: 'custom',
          visibleDepartments: [{ departmentId: 'dept-2' }],
          visibleUsers: [{ userId: 'user-2' }],
          objectiveAlignments: [
            {
              objectiveId: 'objective-1',
              objective: {
                id: 'objective-1',
                title: 'Visible objective',
                level: 'department',
                ownerId: 'owner-1',
              },
            },
            {
              objectiveId: 'objective-2',
              objective: {
                id: 'objective-2',
                title: 'Protected objective',
                level: 'individual',
                ownerId: 'owner-2',
              },
            },
          ],
          childAlignments: [
            {
              parentIndicatorId: 'parent-visible',
              parentIndicator: {
                id: 'parent-visible',
                name: 'Visible parent indicator',
                task: { employee: { id: 'owner-1', name: 'Owner' } },
              },
            },
            {
              parentIndicatorId: 'parent-hidden',
              parentIndicator: {
                id: 'parent-hidden',
                name: 'Protected parent indicator',
                task: { employee: { id: 'owner-2', name: 'Protected' } },
              },
            },
          ],
        } as any,
      ];
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      objectivesService.findAlignedObjectives.mockResolvedValue([
        { id: 'objective-1', title: 'Visible objective', level: 'department', ownerId: 'owner-1' },
      ]);
      objectivesService.findAlignedParentIndicators.mockResolvedValue([{
          id: 'parent-visible',
          name: 'Visible parent indicator',
          owner: { id: 'owner-1', name: 'Owner' },
      }]);

      const result = await service.findOne('task-1', makeViewer({ id: 'mgr-1' }));

      expect(objectivesService.findAlignedParentIndicators).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'task-1', managerId: 'mgr-1' }),
        ['parent-visible', 'parent-hidden'],
        expect.objectContaining({ id: 'mgr-1' }),
      );
      expect(objectivesService.findAlignedObjectives).toHaveBeenCalledWith(
        ['objective-1', 'objective-2'],
        expect.objectContaining({ id: 'mgr-1' }),
      );
      expect(result.indicatorInstances[0]).toMatchObject({
        visibilityScope: 'custom',
        visibleDepartmentIds: ['dept-2'],
        visibleUserIds: ['user-2'],
        alignedObjectives: [
          {
            id: 'objective-1',
            title: 'Visible objective',
            level: 'department',
            ownerId: 'owner-1',
          },
        ],
        alignedParentIndicators: [
          {
            id: 'parent-visible',
            name: 'Visible parent indicator',
            owner: { id: 'owner-1', name: 'Owner' },
          },
        ],
      });
    });

    it('persists deduplicated visibility and objective relations inside the transaction', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('indicator_reviewing'),
        updatedAt,
      });
      jest.spyOn(service as any, 'loadTaskDetailRow').mockResolvedValue(buildFullTask('indicator_reviewing'));

      await service.setIndicators(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          action: 'save',
          instances: [
            {
              name: 'Revenue',
              weight: 1,
              visibilityScopes: ['supervisors', 'custom'],
              visibleDepartmentIds: ['dept-2', 'dept-2'],
              visibleUserIds: ['user-2', 'user-2'],
              alignedObjectiveIds: ['objective-1', 'objective-1'],
              alignedParentIndicatorIds: ['parent-indicator-1', 'parent-indicator-1'],
            },
          ],
        } as any,
        makeViewer({ id: 'mgr-1', sysRole: SysRole.manager }),
      );

      expect(indicatorVisibility.validateSelection).toHaveBeenCalledWith(
        [expect.objectContaining({
          visibilityScopes: ['supervisors', 'custom'],
          visibleDepartmentIds: ['dept-2'],
          visibleUserIds: ['user-2'],
          alignedObjectiveIds: ['objective-1'],
          alignedParentIndicatorIds: ['parent-indicator-1'],
        })],
        expect.objectContaining({ id: 'task-1' }),
        expect.objectContaining({ id: 'mgr-1' }),
      );
      const [{ id: indicatorInstanceId, visibilityScope }] = transactionClient.indicatorInstance.createMany.mock.calls[0][0].data;
      expect(visibilityScope).toBe('supervisors');
      expect(transactionClient.indicatorVisibilityRule.createMany).toHaveBeenCalledWith({
        data: [{ indicatorInstanceId, scope: 'supervisors' }, { indicatorInstanceId, scope: 'custom' }],
      });
      expect(transactionClient.indicatorVisibilityDepartment.createMany).toHaveBeenCalledWith({
        data: [{ indicatorInstanceId, departmentId: 'dept-2' }],
      });
      expect(transactionClient.indicatorVisibilityUser.createMany).toHaveBeenCalledWith({
        data: [{ indicatorInstanceId, userId: 'user-2' }],
      });
      expect(transactionClient.indicatorObjectiveAlignment.createMany).toHaveBeenCalledWith({
        data: [{ indicatorInstanceId, objectiveId: 'objective-1' }],
      });
      expect(transactionClient.indicatorInstanceAlignment.createMany).toHaveBeenCalledWith({
        data: [{ childIndicatorId: indicatorInstanceId, parentIndicatorId: 'parent-indicator-1' }],
      });
      expect(objectivesService.assertIndicatorAlignmentCandidateIds).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'task-1' }),
        ['parent-indicator-1'],
        expect.objectContaining({ id: 'mgr-1' }),
      );
      expect(transactionClient.assessmentTask.updateMany).toHaveBeenCalledWith({
        where: { id: 'task-1', lifecycleStatus: 'active', updatedAt },
        data: { updatedAt: expect.any(Date) },
      });
      expect(transactionClient.$queryRaw).toHaveBeenCalledWith(
        expect.arrayContaining([expect.stringContaining('FROM assessment_periods')]),
        'task-1',
      );
      expect(transactionClient.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        transactionClient.assessmentTask.updateMany.mock.invocationCallOrder[0],
      );
      expect(transactionClient.assessmentTask.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        transactionClient.indicatorInstance.deleteMany.mock.invocationCallOrder[0],
      );
      expect(transactionClient.indicatorInstance.deleteMany).toHaveBeenCalledWith({
        where: { taskId: 'task-1', retiredAt: null },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('keeps same-sort rows distinct, checks all parent IDs once and records a single save', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({ ...makeTask('indicator_drafting'), updatedAt });
      jest.spyOn(service as any, 'loadTaskDetailRow').mockResolvedValue(buildFullTask('indicator_drafting'));
      const viewer = makeViewer({ id: 'emp-1' });
      await service.setIndicators('task-1', {
        expectedUpdatedAt: updatedAt.toISOString(), action: 'save',
        instances: [
          { name: 'One', sortOrder: 1, visibilityScope: 'company', alignedParentIndicatorIds: ['p1'] },
          { name: 'Two', sortOrder: 1, visibilityScope: 'custom', visibleUserIds: ['u2'],
            alignedParentIndicatorIds: ['p1', 'p2'], templateIndicatorId: 'template-2' },
        ],
      } as any, viewer);
      expect(indicatorVisibility.validateSelection).toHaveBeenCalledTimes(1);
      expect(objectivesService.assertIndicatorAlignmentCandidateIds).toHaveBeenCalledTimes(1);
      expect(objectivesService.assertIndicatorAlignmentCandidateIds).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'task-1' }), ['p1', 'p2'], viewer,
      );
      expect(transactionClient.indicatorInstance.createMany).toHaveBeenCalledTimes(1);
      const [one, two] = transactionClient.indicatorInstance.createMany.mock.calls[0][0].data;
      expect(one.id).not.toEqual(two.id);
      expect(two).toMatchObject({ taskId: 'task-1', templateIndicatorId: 'template-2', name: 'Two' });
      expect(transactionClient.indicatorInstanceAlignment.createMany).toHaveBeenCalledWith({ data: [
        { childIndicatorId: one.id, parentIndicatorId: 'p1' },
        { childIndicatorId: two.id, parentIndicatorId: 'p1' },
        { childIndicatorId: two.id, parentIndicatorId: 'p2' },
      ] });
      expect(transactionClient.indicatorVisibilityUser.createMany).toHaveBeenCalledWith({
        data: [{ indicatorInstanceId: two.id, userId: 'u2' }],
      });
      expect(transactionClient.indicatorVisibilityDepartment.createMany).not.toHaveBeenCalled();
      expect(transactionClient.assessmentTask.update).not.toHaveBeenCalled();
      expect(transactionClient.flowRecord.create).toHaveBeenCalledTimes(1);
      expect(transactionClient.flowRecord.create.mock.calls[0][0].data.extraData).toMatchObject({
        type: 'indicator_draft_saved', count: 2, source: 'employee',
      });
    });

    it('rejects a revoked global grant after claiming the task, before replacing or logging indicators', async () => {
      const viewer = makeViewer({ id: 'admin', authVersion: 1, loginMode: 'formal',
        hrCapabilities: ['performance_global_manage'] });
      prisma.assessmentTask.findUnique.mockResolvedValue({ ...makeTask('indicator_reviewing'), updatedAt });
      const lookup = jest.fn().mockResolvedValue({
        ...viewer, status: 'active', accountAccessState: 'enabled', hrCapabilities: [],
      });
      Object.assign(transactionClient, { user: { findUnique: lookup } });
      await expect(service.setIndicators('task-1', {
        expectedUpdatedAt: updatedAt.toISOString(), action: 'save',
        instances: [{ name: 'One', visibilityScope: 'company' }],
      } as any, viewer)).rejects.toBeInstanceOf(ForbiddenException);
      expect(transactionClient.assessmentTask.updateMany.mock.invocationCallOrder[0])
        .toBeLessThan(lookup.mock.invocationCallOrder[0]);
      expect(transactionClient.indicatorInstance.deleteMany).not.toHaveBeenCalled();
      expect(transactionClient.flowRecord.create).not.toHaveBeenCalled();
    });

    it('allows only one concurrent replacement to commit for the same task version', async () => {
      const task = { ...makeTask('indicator_reviewing'), updatedAt };
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      jest.spyOn(service as any, 'loadTaskDetailRow').mockResolvedValue(buildFullTask('indicator_reviewing'));

      let storedVersion = updatedAt.toISOString();
      const committedIndicators: string[] = [];
      prisma.$transaction.mockImplementation(async (callback) => {
        const stagedIndicators: string[] = [];
        const tx = {
          $queryRaw: jest.fn().mockResolvedValue([]),
          assessmentTask: {
            updateMany: jest.fn(async ({ where, data }) => {
              const expected = (where.updatedAt as Date).toISOString();
              if (where.lifecycleStatus !== task.lifecycleStatus || expected !== storedVersion) return { count: 0 };
              storedVersion = (data.updatedAt as Date).toISOString();
              return { count: 1 };
            }),
            update: jest.fn().mockResolvedValue(task),
          },
          indicatorInstance: {
            deleteMany: jest.fn(),
            createMany: jest.fn(async ({ data }) => {
              stagedIndicators.push(...data.map(item => item.name));
            }),
          },
          indicatorVisibilityRule: { createMany: jest.fn() },
          flowRecord: { create: jest.fn() },
        };

        const result = await callback(tx);
        committedIndicators.push(...stagedIndicators);
        return result;
      });

      const dto = {
        expectedUpdatedAt: updatedAt.toISOString(),
        action: 'save' as const,
        instances: [
          {
            name: 'Revenue',
            weight: 1,
            visibilityScope: 'company' as const,
            visibleDepartmentIds: [],
            visibleUserIds: [],
            alignedObjectiveIds: [],
          },
        ],
      };

      const results = await Promise.allSettled([
        service.setIndicators('task-1', dto, makeViewer({ id: 'mgr-1', sysRole: SysRole.manager })),
        service.setIndicators('task-1', dto, makeViewer({ id: 'mgr-1', sysRole: SysRole.manager })),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toBeInstanceOf(ConflictException);
      expect((rejected.reason as ConflictException).getResponse()).toMatchObject({
        code: ERROR_CODE.CONFLICT,
      });
      expect(committedIndicators).toEqual(['Revenue']);
    });

    it('rejects a stale task version before validation or transactional writes', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('indicator_reviewing'),
        updatedAt,
      });

      await expect(
        service.setIndicators(
          'task-1',
          {
            expectedUpdatedAt: '2026-08-08T07:59:59.000Z',
            instances: [{ name: 'Revenue', weight: 1, visibilityScope: 'company' }],
          } as any,
          makeViewer({ id: 'mgr-1', sysRole: SysRole.manager }),
        ),
      ).rejects.toThrow(ConflictException);

      expect(indicatorVisibility.validateSelection).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('legacy self-evaluation goal amendment guards', () => {
    const updatedAt = new Date('2026-11-17T08:00:01.000Z');
    const staleVersion = '2026-11-17T08:00:00.000Z';
    const indicators = [
      { id: 'retained', indicatorType: 'kpi' },
      { id: 'new', indicatorType: 'kpi' },
      { id: 'bonus', indicatorType: 'bonus' },
      { id: 'veto', indicatorType: 'veto' },
    ];
    const body = (expectedUpdatedAt: string | undefined = updatedAt.toISOString(), ids = indicators.map(item => item.id)) => ({
      expectedUpdatedAt: expectedUpdatedAt as string | undefined, indicators: ids.map(id => ({ id, selfScore: 80 })), summary: {},
    });
    function loadTask(amended = true) {
      const task = {
        ...makeTask('self_eval'), updatedAt, periods: [], indicatorInstances: indicators,
        goalChangeRequests: amended ? [{ id: 'applied-amendment' }] : [],
      };
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      return task;
    }
    function expectNoSubmissionWrites() {
      expect(transactionClient.indicatorInstance.update).not.toHaveBeenCalled();
      expect(transactionClient.selfEvalSummary.upsert).not.toHaveBeenCalled();
      expect(flowService.transitionTx).not.toHaveBeenCalled();
      expect(notificationsService.create).not.toHaveBeenCalled();
    }

    it.each([undefined, staleVersion, 'invalid-date'])('rejects an old amended-task page with revision %s before saving retained scores', async expected => {
      loadTask();
      const input = body(expected, ['retained']);
      input.expectedUpdatedAt = expected;
      await expect(service.submitSelfEval('task-1', input, makeViewer({ id: 'emp-1' })))
        .rejects.toBeInstanceOf(ConflictException);
      expectNoSubmissionWrites();
    });

    it.each([
      ['retained'], ['retained', 'new', 'bonus', 'bonus'],
      ['retained', 'new', 'bonus', 'retired'], ['retained', 'new', 'bonus', 'veto', 'foreign'],
      ['retained', 'new', 'veto'], [],
    ])('rejects an incomplete, duplicate, or foreign current set %j even with a fresh revision', async (...ids) => {
      loadTask();
      await expect(service.submitSelfEval('task-1', body(updatedAt.toISOString(), ids), makeViewer({ id: 'emp-1' })))
        .rejects.toBeInstanceOf(ConflictException);
      expectNoSubmissionWrites();
    });

    it.each([true, false])('rejects activation between task read and submission claim (amended: %s)', async amended => {
      loadTask(amended);
      transactionClient.assessmentTask.updateMany.mockResolvedValue({ count: 0 });
      const input = body();
      if (!amended) input.expectedUpdatedAt = undefined;
      await expect(service.submitSelfEval('task-1', input, makeViewer({ id: 'emp-1' })))
        .rejects.toBeInstanceOf(ConflictException);
      expect(transactionClient.assessmentTask.updateMany).toHaveBeenCalledWith({
        where: { id: 'task-1', lifecycleStatus: 'active', updatedAt, status: 'self_eval' }, data: { updatedAt: expect.any(Date) },
      });
      expectNoSubmissionWrites();
    });

    it.each([true, false])('accepts the complete current form set including bonus/veto (amended: %s)', async amended => {
      loadTask(amended);
      const input = body();
      if (!amended) input.expectedUpdatedAt = undefined;
      await expect(service.submitSelfEval('task-1', input, makeViewer({ id: 'emp-1' })))
        .resolves.toEqual({ id: 'task-1', status: 'manager_scoring' });
      expect(prisma.assessmentTask.findUnique).toHaveBeenCalledWith(expect.objectContaining({ include: expect.objectContaining({
        indicatorInstances: { where: { retiredAt: null }, select: { id: true } },
        goalChangeRequests: { where: { status: 'active' }, select: { id: true }, take: 1 },
      }) }));
      expect(transactionClient.assessmentTask.updateMany).toHaveBeenCalledWith({
        where: { id: 'task-1', lifecycleStatus: 'active', updatedAt, status: 'self_eval' }, data: { updatedAt: expect.any(Date) },
      });
      expect(transactionClient.indicatorInstance.update).toHaveBeenCalledTimes(indicators.length);
      expect(transactionClient.assessmentTask.updateMany.mock.invocationCallOrder[0])
        .toBeLessThan(transactionClient.indicatorInstance.update.mock.invocationCallOrder[0]);
      expect(flowService.transitionTx).toHaveBeenCalledWith(transactionClient, expect.objectContaining({
        taskUpdate: { selfEvalSubmittedAt: expect.any(Date), updatedAt: transactionClient.assessmentTask.updateMany.mock.calls[0][0].data.updatedAt },
      }));
    });

    it.each([undefined, staleVersion, 'invalid-date'])('rejects stale or missing revision %s before the preliminary actual-value write', async expectedUpdatedAt => {
      loadTask();
      await expect(service.updateActualValues('task-1', {
        expectedUpdatedAt, indicators: [{ id: 'retained', actualValue: '999' }],
      }, makeViewer({ id: 'emp-1' }))).rejects.toBeInstanceOf(ConflictException);
      expectNoSubmissionWrites();
    });

    it('rejects an actual-value write when activation wins its version claim', async () => {
      loadTask(false);
      transactionClient.assessmentTask.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.updateActualValues('task-1', {
        indicators: [{ id: 'retained', actualValue: '999' }],
      }, makeViewer({ id: 'emp-1' }))).rejects.toBeInstanceOf(ConflictException);
      expectNoSubmissionWrites();
    });

    it.each([true, false])('returns an actual-write revision the self-evaluation can reuse (amended: %s)', async amended => {
      const task = loadTask(amended);
      transactionClient.assessmentTask.updateMany.mockImplementation(async ({ where, data }) => {
        if (where.updatedAt.getTime() !== task.updatedAt.getTime()) return { count: 0 };
        task.updatedAt = data.updatedAt;
        return { count: 1 };
      });
      const actualInput = { expectedUpdatedAt: amended ? updatedAt.toISOString() : undefined, indicators: [{ id: 'retained', actualValue: '12' }] };
      const actual = await service.updateActualValues('task-1', actualInput, makeViewer({ id: 'emp-1' }));
      expect(actual).toEqual({ id: 'task-1', updatedCount: 1, updatedAt: task.updatedAt.toISOString() });
      const next = actual.updatedAt;
      expect(next).not.toBe(updatedAt.toISOString());
      await expect(service.submitSelfEval('task-1', body(next), makeViewer({ id: 'emp-1' })))
        .resolves.toEqual({ id: 'task-1', status: 'manager_scoring' });
      expect(transactionClient.assessmentTask.updateMany).toHaveBeenCalledTimes(2);
    });
  });

  describe('manager evaluation draft', () => {
    const updatedAt = new Date('2026-08-08T08:00:00.000Z');

    it('rejects unauthorized attachments before a draft transaction', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({ ...makeTask('manager_scoring'), updatedAt });
      taskAttachments.assertCanAttach.mockRejectedValue(new ForbiddenException());
      await expect(service.saveManagerEvaluationDraft('task-1', {
        expectedUpdatedAt: updatedAt.toISOString(),
        indicators: [],
        evalSummary: { attachments: [{ url: '/storage/download?key=uploads/stolen' }] },
      }, makeViewer({ id: 'mgr-1' }))).rejects.toBeInstanceOf(ForbiddenException);
      expect(taskAttachments.assertCanAttach).toHaveBeenCalledWith('task-1', 'manager', expect.any(Array), expect.objectContaining({ id: 'mgr-1' }));
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects unauthorized attachments before employee submission writes', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(makeTask('self_eval'));
      taskAttachments.assertCanAttach.mockRejectedValue(new ForbiddenException());
      await expect(service.submitSelfEval('task-1', {
        indicators: [], summary: { attachments: [{ url: '/storage/download?key=uploads/stolen' }] },
      }, makeViewer({ id: 'emp-1' }))).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects unauthorized attachments before manager submission writes', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({ ...makeTask('manager_scoring'), updatedAt, indicatorInstances: [] });
      taskAttachments.assertCanAttach.mockRejectedValue(new ForbiddenException());
      await expect(service.submitManagerScore('task-1', {
        expectedUpdatedAt: updatedAt.toISOString(), indicators: [],
        evalSummary: { attachments: [{ url: '/storage/download?key=uploads/stolen' }] },
      }, makeViewer({ id: 'mgr-1' }))).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('saves only supplied indicator fields and summary text without grading or transitioning', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('manager_scoring'),
        updatedAt,
      });

      const result = await service.saveManagerEvaluationDraft(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          indicators: [
            { id: 'ind-1', managerScore: 88 },
            { id: 'ind-2', managerComment: 'Needs stronger follow-through' },
          ],
          evalSummary: { strengths: 'Reliable delivery' },
        },
        makeViewer({ id: 'mgr-1', sysRole: SysRole.manager }),
      );

      expect(result).toEqual(expect.objectContaining({
        id: 'task-1',
        status: 'manager_scoring',
        updatedAt: expect.any(String),
      }));
      expect(transactionClient.assessmentTask.updateMany).toHaveBeenCalledWith({
        where: { id: 'task-1', lifecycleStatus: 'active', updatedAt },
        data: { updatedAt: expect.any(Date) },
      });
      expect(transactionClient.indicatorInstance.update).toHaveBeenNthCalledWith(1, {
        where: { id: 'ind-1', taskId: 'task-1', retiredAt: null },
        data: { managerScore: 88 },
      });
      expect(transactionClient.indicatorInstance.update).toHaveBeenNthCalledWith(2, {
        where: { id: 'ind-2', taskId: 'task-1', retiredAt: null },
        data: { managerComment: 'Needs stronger follow-through' },
      });
      expect(transactionClient.managerEvalSummary.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ taskId: 'task-1', submittedAt: null }),
          update: expect.objectContaining({ submittedAt: null }),
        }),
      );
      expect(transactionClient.assessmentTask.update).toHaveBeenCalledWith({
        where: { id: 'task-1' },
        data: { updatedAt: expect.any(Date) },
      });
      expect(transactionClient.flowRecord.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          taskId: 'task-1',
          action: 'comment',
          extraData: { type: 'manager_evaluation_draft_saved' },
        }),
      });
      expect(transactionClient.gradeResult.upsert).not.toHaveBeenCalled();
      expect(flowService.transitionTx).not.toHaveBeenCalled();
      expect(transactionClient.assessmentTask.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        transactionClient.indicatorInstance.update.mock.invocationCallOrder[0],
      );
    });

    it('persists explicit clears and returns the claimed task version', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('manager_scoring'),
        updatedAt,
      });

      const result = await service.saveManagerEvaluationDraft(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          indicators: [
            { id: 'ind-1', managerScore: null, managerComment: '' },
          ],
          evalSummary: {
            strengths: '',
            improvements: '',
            developmentPlan: '',
          },
        },
        makeViewer({ id: 'mgr-1', sysRole: SysRole.manager }),
      );

      const claimedUpdatedAt = transactionClient.assessmentTask.updateMany.mock.calls[0][0].data.updatedAt as Date;
      expect(result).toEqual({
        id: 'task-1',
        status: 'manager_scoring',
        updatedAt: claimedUpdatedAt.toISOString(),
      });
      expect(scoringService.validateScore).not.toHaveBeenCalled();
      expect(transactionClient.indicatorInstance.update).toHaveBeenCalledWith({
        where: { id: 'ind-1', taskId: 'task-1', retiredAt: null },
        data: { managerScore: null, managerComment: '' },
      });
      expect(transactionClient.managerEvalSummary.upsert).toHaveBeenCalledWith(expect.objectContaining({
        update: expect.objectContaining({
          strengths: null,
          improvements: null,
          developmentPlan: null,
        }),
      }));
    });

    it('rejects a draft from anyone other than the assigned manager', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({ ...makeTask('manager_scoring'), updatedAt });

      await expect(
        service.saveManagerEvaluationDraft(
          'task-1',
          { expectedUpdatedAt: updatedAt.toISOString(), indicators: [], evalSummary: {} },
          makeViewer({ id: 'other-manager', sysRole: SysRole.manager }),
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects a draft outside manager_scoring', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({ ...makeTask('dept_review'), updatedAt });

      await expect(
        service.saveManagerEvaluationDraft(
          'task-1',
          { expectedUpdatedAt: updatedAt.toISOString(), indicators: [], evalSummary: {} },
          makeViewer({ id: 'mgr-1', sysRole: SysRole.manager }),
        ),
      ).rejects.toThrow(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects the legacy task-level draft when a workflow v2 period must be scored', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('manager_scoring'),
        updatedAt,
        cycle: { workflowVersion: 2 },
        periods: [{ id: 'period-august', status: 'manager_scoring' }],
      });

      await expect(
        service.saveManagerEvaluationDraft(
          'task-1',
          { expectedUpdatedAt: updatedAt.toISOString(), indicators: [], evalSummary: {} },
          makeViewer({ id: 'mgr-1', sysRole: SysRole.manager }),
        ),
      ).rejects.toThrow('请在对应月份完成主管月度评分');

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects a stale draft before transactional writes', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({ ...makeTask('manager_scoring'), updatedAt });

      await expect(
        service.saveManagerEvaluationDraft(
          'task-1',
          { expectedUpdatedAt: '2026-08-08T07:59:59.000Z', indicators: [], evalSummary: {} },
          makeViewer({ id: 'mgr-1', sysRole: SysRole.manager }),
        ),
      ).rejects.toThrow(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('final manager evaluation', () => {
    const updatedAt = new Date('2026-08-08T08:00:00.000Z');
    const manager = () => makeViewer({ id: 'mgr-1', sysRole: SysRole.manager });
    const submittedIndicators = [
      { id: 'ind-1', managerScore: 88, managerComment: 'Met expectations' },
      { id: 'ind-2', managerScore: 92, managerComment: 'Strong ownership' },
    ];

    function scoringTask(status: TaskStatus = 'manager_scoring') {
      return {
        ...makeTask(status),
        updatedAt,
        snapshot: { snapshotData: { maxScore: 100 } },
        indicatorInstances: [
          { id: 'ind-1', indicatorType: 'kpi' },
          { id: 'ind-2', indicatorType: 'attitude' },
          { id: 'veto-1', indicatorType: 'veto' },
        ],
      };
    }

    it('claims the task version, persists every score, calculates the total, and transitions once', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(scoringTask());
      transactionClient.indicatorInstance.findMany.mockResolvedValue([
        makeIndicator({ id: 'ind-1', managerScore: new Prisma.Decimal(88), finalScore: new Prisma.Decimal(88) }),
        makeIndicator({ id: 'ind-2', managerScore: new Prisma.Decimal(92), finalScore: new Prisma.Decimal(92) }),
      ]);

      const result = await service.submitManagerScore(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          indicators: submittedIndicators,
          evalSummary: { strengths: 'Strong execution' },
        },
        manager(),
      );

      expect(result).toEqual({ id: 'task-1', status: 'dept_review' });
      expect(scoringService.validateScore).toHaveBeenCalledTimes(2);
      expect(scoringService.calcTaskTotal).toHaveBeenCalledTimes(1);
      expect(transactionClient.gradeResult.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            calculatedScore: 88,
            rawGrade: 'B',
            calibratedGrade: null,
            calibrationNote: null,
            coefficient: null,
            hrCalibratorId: null,
            hrCalibratedAt: null,
            isVeto: false,
            vetoReason: null,
            vetoOperatorId: null,
          }),
          update: expect.objectContaining({
            calculatedScore: 88,
            rawGrade: 'B',
            calibratedGrade: null,
            calibrationNote: null,
            coefficient: null,
            hrCalibratorId: null,
            hrCalibratedAt: null,
            isVeto: false,
            vetoReason: null,
            vetoOperatorId: null,
          }),
        }),
      );
      expect(flowService.transitionTx).toHaveBeenCalledWith(
        transactionClient,
        expect.objectContaining({
          action: 'submit',
          targetStatus: 'dept_review',
          taskUpdate: expect.objectContaining({
            managerScoredAt: expect.any(Date),
            updatedAt: expect.any(Date),
          }),
        }),
      );
      expect(transactionClient.assessmentTask.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        transactionClient.indicatorInstance.update.mock.invocationCallOrder[0],
      );
    });

    it('skips department review straight to HR calibration when the frozen department head is the employee', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...scoringTask(),
        deptHeadId: 'emp-1',
      });
      transactionClient.indicatorInstance.findMany.mockResolvedValue([
        makeIndicator({ id: 'ind-1' }),
        makeIndicator({ id: 'ind-2' }),
      ]);

      const result = await service.submitManagerScore(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          indicators: submittedIndicators,
          evalSummary: {},
        },
        manager(),
      );

      expect(result).toEqual({ id: 'task-1', status: 'hr_calibration' });
      expect(flowService.transitionTx).toHaveBeenCalledWith(
        transactionClient,
        expect.objectContaining({
          action: 'submit',
          targetStatus: 'hr_calibration',
          extraData: { type: 'manager_score_submitted', departmentReviewSkipped: 'employee_is_dept_head' },
        }),
      );
    });

    it('keeps the combined manager-is-department-head route recordless on submission', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...scoringTask(),
        deptHeadId: 'mgr-1',
      });
      transactionClient.indicatorInstance.findMany.mockResolvedValue([
        makeIndicator({ id: 'ind-1' }),
        makeIndicator({ id: 'ind-2' }),
      ]);

      const result = await service.submitManagerScore(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          indicators: submittedIndicators,
          evalSummary: {},
        },
        manager(),
      );

      expect(result).toEqual({ id: 'task-1', status: 'hr_calibration' });
      expect(flowService.transitionTx).toHaveBeenCalledWith(
        transactionClient,
        expect.objectContaining({ targetStatus: 'hr_calibration', extraData: undefined }),
      );
    });

    it('rejects a veto before grading when the task has no veto indicator', async () => {
      const task = scoringTask();
      task.indicatorInstances = task.indicatorInstances.filter((indicator) => indicator.indicatorType !== 'veto');
      prisma.assessmentTask.findUnique.mockResolvedValue(task);

      await expect(
        service.submitManagerScore(
          'task-1',
          {
            expectedUpdatedAt: updatedAt.toISOString(),
            indicators: submittedIndicators,
            evalSummary: {},
            veto: { isVeto: true, vetoReason: 'Policy breach' },
          },
          manager(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(scoringService.validateScore).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('preserves a valid manager veto while clearing stale HR calibration ownership', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(scoringTask());
      transactionClient.indicatorInstance.findMany.mockResolvedValue([
        makeIndicator({ id: 'ind-1' }),
        makeIndicator({ id: 'ind-2' }),
      ]);

      await service.submitManagerScore(
        'task-1',
        {
          expectedUpdatedAt: updatedAt.toISOString(),
          indicators: submittedIndicators,
          evalSummary: {},
          veto: { isVeto: true, vetoReason: ' Policy breach ' },
        },
        manager(),
      );

      expect(transactionClient.gradeResult.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            calibratedGrade: 'D',
            calibrationNote: null,
            coefficient: null,
            hrCalibratorId: null,
            hrCalibratedAt: null,
            isVeto: true,
            vetoReason: 'Policy breach',
            vetoOperatorId: 'mgr-1',
          }),
        }),
      );
    });

    it('rejects final submission when any non-veto indicator score is omitted', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(scoringTask());

      await expect(
        service.submitManagerScore(
          'task-1',
          {
            expectedUpdatedAt: updatedAt.toISOString(),
            indicators: [submittedIndicators[0]],
            evalSummary: {},
          },
          manager(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects final submission outside manager_scoring', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(scoringTask('dept_review'));

      await expect(
        service.submitManagerScore(
          'task-1',
          {
            expectedUpdatedAt: updatedAt.toISOString(),
            indicators: submittedIndicators,
            evalSummary: {},
          },
          manager(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects the legacy task-level submission when a workflow v2 period must be scored', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...scoringTask(),
        cycle: { workflowVersion: 2 },
        periods: [{ id: 'period-august', status: 'manager_scoring' }],
      });

      await expect(
        service.submitManagerScore(
          'task-1',
          {
            expectedUpdatedAt: updatedAt.toISOString(),
            indicators: submittedIndicators,
            evalSummary: {},
          },
          manager(),
        ),
      ).rejects.toThrow('请在对应月份完成主管月度评分');

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects final submission with a stale task version', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(scoringTask());

      await expect(
        service.submitManagerScore(
          'task-1',
          {
            expectedUpdatedAt: '2026-08-08T07:59:59.000Z',
            indicators: submittedIndicators,
            evalSummary: {},
          },
          manager(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('keeps a committed final submission successful when notification delivery fails', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(scoringTask());
      transactionClient.indicatorInstance.findMany.mockResolvedValue([
        makeIndicator({ id: 'ind-1' }),
        makeIndicator({ id: 'ind-2' }),
      ]);
      notificationsService.create.mockRejectedValue(new Error('notification unavailable'));
      jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);

      await expect(
        service.submitManagerScore(
          'task-1',
          {
            expectedUpdatedAt: updatedAt.toISOString(),
            indicators: submittedIndicators,
            evalSummary: {},
          },
          manager(),
        ),
      ).resolves.toEqual({ id: 'task-1', status: 'dept_review' });
    });
  });

  describe('manager evaluation withdrawal', () => {
    const updatedAt = new Date('2026-08-08T08:00:00.000Z');
    const managerScoredAt = new Date('2026-08-08T07:55:00.000Z');
    const manager = () => makeViewer({ id: 'mgr-1', sysRole: SysRole.manager });

    function withdrawableTask(status: TaskStatus = 'dept_review') {
      return {
        ...makeTask(status),
        deptHeadId: status === 'hr_calibration' ? 'mgr-1' : 'head-1',
        updatedAt,
        managerScoredAt,
        deptReviewedAt: null,
        hrCalibratedAt: null,
      } as AssessmentTask;
    }

    it.each(['dept_review', 'hr_calibration'] as TaskStatus[])(
      'withdraws from untouched %s while preserving evaluation data',
      async (status) => {
        prisma.assessmentTask.findUnique.mockResolvedValue(withdrawableTask(status));

        const result = await service.withdrawManagerScore(
          'task-1',
          { expectedUpdatedAt: updatedAt.toISOString() },
          manager(),
        );

        expect(result).toEqual(expect.objectContaining({
          id: 'task-1',
          status: 'manager_scoring',
          updatedAt: expect.any(String),
        }));
        expect(transactionClient.flowRecord.findFirst).toHaveBeenCalledWith({
          where: {
            taskId: 'task-1',
            createdAt: { gt: managerScoredAt },
            nodeType: {
              in: ['dept_review', 'hr_calibration', 'approval', 'publish', 'employee_confirm', 'appeal'],
            },
          },
          select: { id: true },
        });
        expect(transactionClient.gradeResult.findUnique).toHaveBeenCalledWith({
          where: { taskId: 'task-1' },
          select: {
            calibratedGrade: true,
            calibrationNote: true,
            coefficient: true,
            hrCalibratorId: true,
            hrCalibratedAt: true,
            isVeto: true,
            vetoOperatorId: true,
          },
        });
        expect(transactionClient.assessmentTask.update).toHaveBeenCalledWith({
          where: { id: 'task-1' },
          data: {
            status: 'manager_scoring',
            managerScoredAt: null,
            updatedAt: expect.any(Date),
          },
        });
        expect(transactionClient.managerEvalSummary.update).toHaveBeenCalledWith({
          where: { taskId: 'task-1' },
          data: { submittedAt: null },
        });
        expect(transactionClient.flowRecord.create).toHaveBeenCalledWith({
          data: {
            taskId: 'task-1',
            cycleId: 'cycle-1',
            nodeType: 'manager_score',
            actorId: 'mgr-1',
            action: 'withdraw',
            extraData: { type: 'manager_score_withdrawn' },
          },
        });
        expect(transactionClient.indicatorInstance.update).not.toHaveBeenCalled();
        expect(transactionClient.gradeResult.upsert).not.toHaveBeenCalled();
        expect(transactionClient.assessmentTask.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
          transactionClient.flowRecord.findFirst.mock.invocationCallOrder[0],
        );
      },
    );

    it('rejects withdrawal by the wrong manager', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(withdrawableTask());

      await expect(
        service.withdrawManagerScore(
          'task-1',
          { expectedUpdatedAt: updatedAt.toISOString() },
          makeViewer({ id: 'other-manager', sysRole: SysRole.manager }),
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('withdraws from HR calibration when the department review was skipped for a self department head', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('hr_calibration'),
        deptHeadId: 'emp-1',
        updatedAt,
        managerScoredAt,
        deptReviewedAt: null,
        hrCalibratedAt: null,
      });

      const result = await service.withdrawManagerScore(
        'task-1',
        { expectedUpdatedAt: updatedAt.toISOString() },
        manager(),
      );

      expect(result).toEqual(expect.objectContaining({ id: 'task-1', status: 'manager_scoring' }));
    });

    it('rejects withdrawal with a stale task version', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(withdrawableTask());

      await expect(
        service.withdrawManagerScore(
          'task-1',
          { expectedUpdatedAt: '2026-08-08T07:59:59.000Z' },
          manager(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects withdrawal from any status other than the immediate next node', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(withdrawableTask('approval'));

      await expect(
        service.withdrawManagerScore(
          'task-1',
          { expectedUpdatedAt: updatedAt.toISOString() },
          manager(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each(['deptReviewedAt', 'hrCalibratedAt'] as const)(
      'rejects withdrawal when %s records downstream processing',
      async (field) => {
        prisma.assessmentTask.findUnique.mockResolvedValue({
          ...withdrawableTask('hr_calibration'),
          [field]: new Date('2026-08-08T07:57:00.000Z'),
        });

        await expect(
          service.withdrawManagerScore(
            'task-1',
            { expectedUpdatedAt: updatedAt.toISOString() },
            manager(),
          ),
        ).rejects.toThrow(ConflictException);

        expect(prisma.$transaction).not.toHaveBeenCalled();
      },
    );

    it('rejects withdrawal when a downstream flow action exists after manager scoring', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(withdrawableTask());
      transactionClient.flowRecord.findFirst.mockResolvedValue({ id: 'flow-1' });

      await expect(
        service.withdrawManagerScore(
          'task-1',
          { expectedUpdatedAt: updatedAt.toISOString() },
          manager(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(transactionClient.assessmentTask.update).not.toHaveBeenCalled();
      expect(transactionClient.flowRecord.create).not.toHaveBeenCalled();
    });

    it.each([
      ['hrCalibratedAt', { hrCalibratedAt: new Date('2026-08-08T07:57:00.000Z') }],
      ['hrCalibratorId', { hrCalibratorId: 'hr-1' }],
      ['coefficient', { coefficient: new Prisma.Decimal(1.2) }],
      ['calibrationNote', { calibrationNote: 'Draft note' }],
      ['calibratedGrade', { calibratedGrade: 'A' }],
    ])('rejects withdrawal when GradeResult contains the HR %s signal', async (_signal, gradeResult) => {
      prisma.assessmentTask.findUnique.mockResolvedValue(withdrawableTask('hr_calibration'));
      transactionClient.gradeResult.findUnique.mockResolvedValue({
        calibratedGrade: null,
        calibrationNote: null,
        coefficient: null,
        hrCalibratorId: null,
        hrCalibratedAt: null,
        isVeto: false,
        vetoOperatorId: null,
        ...gradeResult,
      });

      await expect(
        service.withdrawManagerScore(
          'task-1',
          { expectedUpdatedAt: updatedAt.toISOString() },
          manager(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(transactionClient.assessmentTask.update).not.toHaveBeenCalled();
      expect(transactionClient.flowRecord.create).not.toHaveBeenCalled();
    });

    it('allows withdrawal of manager-owned veto state so it can be restored as a draft', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(withdrawableTask('hr_calibration'));
      transactionClient.gradeResult.findUnique.mockResolvedValue({
        calibratedGrade: 'D',
        calibrationNote: null,
        coefficient: null,
        hrCalibratorId: null,
        hrCalibratedAt: null,
        isVeto: true,
        vetoOperatorId: 'mgr-1',
      });

      await expect(
        service.withdrawManagerScore(
          'task-1',
          { expectedUpdatedAt: updatedAt.toISOString() },
          manager(),
        ),
      ).resolves.toEqual(expect.objectContaining({
        id: 'task-1',
        status: 'manager_scoring',
        updatedAt: expect.any(String),
      }));

      expect(transactionClient.gradeResult.upsert).not.toHaveBeenCalled();
    });
  });

  describe('department review transition claim', () => {
    it('claims the current department-review status and version before transitioning', async () => {
      const updatedAt = new Date('2026-08-08T08:00:00.000Z');
      prisma.assessmentTask.findUnique.mockResolvedValue({ ...makeTask('dept_review'), updatedAt });

      await service.deptReview(
        'task-1',
        { action: 'approve', comment: 'Approved' },
        makeViewer({ id: 'head-1', sysRole: SysRole.manager }),
      );

      expect(transactionClient.assessmentTask.updateMany).toHaveBeenCalledWith({
        where: { id: 'task-1', lifecycleStatus: 'active', updatedAt, status: 'dept_review' },
        data: { updatedAt: expect.any(Date) },
      });
      expect(flowService.transitionTx).toHaveBeenCalledWith(
        transactionClient,
        expect.objectContaining({
          action: 'approve',
          targetStatus: 'hr_calibration',
          taskUpdate: expect.objectContaining({ updatedAt: expect.any(Date) }),
        }),
      );
      expect(transactionClient.assessmentTask.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        flowService.transitionTx.mock.invocationCallOrder[0],
      );
    });

    it('also claims the current status and version before rejecting', async () => {
      const updatedAt = new Date('2026-08-08T08:00:00.000Z');
      prisma.assessmentTask.findUnique.mockResolvedValue({ ...makeTask('dept_review'), updatedAt });

      await service.deptReview(
        'task-1',
        { action: 'reject', comment: 'Revise' },
        makeViewer({ id: 'head-1', sysRole: SysRole.manager }),
      );

      expect(transactionClient.assessmentTask.updateMany).toHaveBeenCalledWith({
        where: { id: 'task-1', lifecycleStatus: 'active', updatedAt, status: 'dept_review' },
        data: { updatedAt: expect.any(Date) },
      });
      expect(flowService.transitionTx).toHaveBeenCalledWith(
        transactionClient,
        expect.objectContaining({
          action: 'reject',
          targetStatus: 'manager_scoring',
          taskUpdate: expect.objectContaining({ updatedAt: expect.any(Date) }),
        }),
      );
    });

    it('forbids the frozen department head from reviewing their own assessment', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('dept_review'),
        deptHeadId: 'emp-1',
      });

      await expect(
        service.deptReview(
          'task-1',
          { action: 'approve', comment: 'Self review' },
          makeViewer({ id: 'emp-1', sysRole: SysRole.manager }),
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(flowService.transitionTx).not.toHaveBeenCalled();
    });
  });

  describe('updateActualValues', () => {
    it('非允许状态抛 4009 冲突异常', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(buildFullTask('indicator_confirming'));

      await expect(
        service.updateActualValues('task-1', { indicators: [] }, makeViewer({ id: 'emp-1' })),
      ).rejects.toThrow(ConflictException);

      try {
        await service.updateActualValues('task-1', { indicators: [] }, makeViewer({ id: 'emp-1' }));
      } catch (err) {
        expect((err as ConflictException).getResponse()).toMatchObject({ code: ERROR_CODE.CONFLICT });
      }
    });
  });

  describe('goal confirmation self-evaluation gate', () => {
    it('creates the approved V1 baseline only when the employee confirms the goal', async () => {
      const confirmedAt = new Date('2026-12-28T08:00:00.000Z');
      prisma.assessmentTask.findUnique.mockResolvedValue(makeTask('indicator_confirming'));
      prisma.assessmentCycle.findUnique.mockResolvedValue({ selfEvalOpenAt: new Date('2027-04-01T00:00:00.000Z') });
      transactionClient.indicatorInstance.findMany.mockResolvedValue([
        {
          ...makeIndicator({
            id: 'ind-1',
            name: '产品按期上线',
            description: '完成产品开发和客户验证',
            targetValue: new Prisma.Decimal(3),
            weight: new Prisma.Decimal(0.6),
          }),
          templateIndicatorId: 'template-ind-1',
          visibleDepartments: [{ departmentId: 'dept-2' }, { departmentId: 'dept-1' }],
          visibleUsers: [{ userId: 'user-2' }, { userId: 'user-1' }],
          objectiveAlignments: [{ objectiveId: 'objective-2' }, { objectiveId: 'objective-1' }],
        },
      ]);
      flowService.transitionTx.mockResolvedValue({ newStatus: 'goal_confirmed' });
      jest.useFakeTimers().setSystemTime(confirmedAt);

      await service.confirmIndicators('task-1', makeViewer({ id: 'emp-1' }));

      expect(transactionClient.assessmentTask.updateMany).toHaveBeenCalledWith({
        where: { id: 'task-1', status: TaskStatus.indicator_confirming, lifecycleStatus: 'active' },
        data: { indicatorConfirmedAt: confirmedAt },
      });
      expect(transactionClient.indicatorInstance.findMany).toHaveBeenCalledWith({
        where: { taskId: 'task-1', retiredAt: null },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        include: {
          visibleDepartments: {
            orderBy: { departmentId: 'asc' },
            select: { departmentId: true },
          },
          visibleUsers: {
            orderBy: { userId: 'asc' },
            select: { userId: true },
          },
          visibilityRules: {
            orderBy: { scope: 'asc' },
            select: { scope: true },
          },
          childAlignments: {
            orderBy: { parentIndicatorId: 'asc' },
            select: { parentIndicatorId: true },
          },
          objectiveAlignments: {
            orderBy: { objectiveId: 'asc' },
            select: { objectiveId: true },
          },
        },
      });
      expect(transactionClient.auditLog.createMany).toHaveBeenCalledWith({
        data: [{
          userId: 'emp-1',
          action: 'indicator_baseline_confirmed',
          entityType: 'indicator_instance',
          entityId: 'ind-1',
          oldValue: Prisma.JsonNull,
          newValue: expect.objectContaining({
            version: 1,
            name: '产品按期上线',
            description: '完成产品开发和客户验证',
            targetValue: 3,
            weight: 0.6,
            templateIndicatorId: 'template-ind-1',
            visibleDepartmentIds: ['dept-1', 'dept-2'],
            visibleUserIds: ['user-1', 'user-2'],
            alignedObjectiveIds: ['objective-1', 'objective-2'],
          }),
        }],
      });
      expect(flowService.transitionTx).toHaveBeenCalledWith(
        transactionClient,
        expect.objectContaining({
          targetStatus: 'goal_confirmed',
          taskUpdate: { indicatorConfirmedAt: confirmedAt },
        }),
      );
      jest.useRealTimers();
    });

    it('rejects a repeated confirmation before writing another V1 baseline', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(makeTask('indicator_confirming'));
      prisma.assessmentCycle.findUnique.mockResolvedValue({ selfEvalOpenAt: null });
      transactionClient.assessmentTask.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.confirmIndicators('task-1', makeViewer({ id: 'emp-1' })),
      ).rejects.toThrow(ConflictException);

      expect(transactionClient.auditLog.createMany).not.toHaveBeenCalled();
      expect(flowService.transitionTx).not.toHaveBeenCalled();
    });

    it('activates the frozen period indicator version for workflow v2', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(makeTask('indicator_confirming'));
      prisma.assessmentCycle.findUnique.mockResolvedValue({
        selfEvalOpenAt: new Date('2027-04-01T00:00:00.000Z'),
        workflowVersion: 2,
      });
      transactionClient.indicatorInstance.findMany.mockResolvedValue([{
        ...makeIndicator({ id: 'ind-1' }),
        visibleDepartments: [],
        visibleUsers: [],
        objectiveAlignments: [],
      }]);
      flowService.transitionTx.mockResolvedValue({ newStatus: 'goal_confirmed' });

      await service.confirmIndicators('task-1', makeViewer({ id: 'emp-1' }));

      expect(indicatorVersionService.activateConfirmedV1).toHaveBeenCalledWith(
        transactionClient,
        'task-1',
        'emp-1',
      );
    });

    it('does not let a stale rejection overwrite a concurrently confirmed baseline', async () => {
      const staleTask = makeTask('indicator_confirming');
      prisma.assessmentTask.findUnique.mockResolvedValue(staleTask);
      transactionClient.assessmentTask.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.rejectIndicators('task-1', '需要调整', makeViewer({ id: 'emp-1' })),
      ).rejects.toThrow(ConflictException);

      expect(transactionClient.assessmentTask.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'task-1',
          lifecycleStatus: 'active',
          updatedAt: staleTask.updatedAt,
          status: TaskStatus.indicator_confirming,
        },
        data: { updatedAt: expect.any(Date) },
      });
      expect(flowService.transitionTx).not.toHaveBeenCalled();
      expect(flowService.transition).not.toHaveBeenCalled();
    });

    it('allows an employee to withdraw submitted indicators before the manager starts review', async () => {
      const task = {
        ...makeTask('indicator_reviewing'),
        updatedAt: new Date('2026-09-02T08:00:00.000Z'),
      };
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      transactionClient.flowRecord.findFirst
        .mockResolvedValueOnce({ id: 'employee-submit', createdAt: new Date('2026-09-02T07:00:00.000Z') })
        .mockResolvedValueOnce(null);

      await expect(service.withdrawIndicators(
        'task-1',
        { expectedUpdatedAt: task.updatedAt.toISOString() },
        makeViewer({ id: 'emp-1' }),
      )).resolves.toMatchObject({ id: 'task-1', status: 'indicator_drafting' });

      expect(transactionClient.assessmentTask.update).toHaveBeenCalledWith({
        where: { id: 'task-1' },
        data: expect.objectContaining({ status: 'indicator_drafting' }),
      });
      expect(transactionClient.flowRecord.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          taskId: 'task-1',
          action: 'withdraw',
          extraData: { type: 'indicator_employee_withdrawn' },
        }),
      });
    });

    it('blocks employee withdrawal after the manager has saved review changes', async () => {
      const task = {
        ...makeTask('indicator_reviewing'),
        updatedAt: new Date('2026-09-02T08:00:00.000Z'),
      };
      prisma.assessmentTask.findUnique.mockResolvedValue(task);
      transactionClient.flowRecord.findFirst
        .mockResolvedValueOnce({ id: 'employee-submit', createdAt: new Date('2026-09-02T07:00:00.000Z') })
        .mockResolvedValueOnce({ id: 'manager-save' });

      await expect(service.withdrawIndicators(
        'task-1',
        { expectedUpdatedAt: task.updatedAt.toISOString() },
        makeViewer({ id: 'emp-1' }),
      )).rejects.toMatchObject({
        response: expect.objectContaining({ message: '主管已开始审核，请联系主管退回修改' }),
      });

      expect(transactionClient.assessmentTask.update).not.toHaveBeenCalled();
    });

    it('keeps a confirmed goal waiting when self evaluation has not opened', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(makeTask('indicator_confirming'));
      prisma.assessmentCycle.findUnique.mockResolvedValue({
        selfEvalOpenAt: new Date('2027-04-01T00:00:00.000Z'),
      });
      flowService.transitionTx.mockResolvedValue({ newStatus: 'goal_confirmed' });
      jest.useFakeTimers().setSystemTime(new Date('2026-12-28T08:00:00.000Z'));

      await expect(service.confirmIndicators('task-1', makeViewer({ id: 'emp-1' })))
        .resolves.toEqual({ id: 'task-1', status: 'goal_confirmed' });
      expect(flowService.transitionTx).toHaveBeenCalledWith(
        transactionClient,
        expect.objectContaining({
          targetStatus: 'goal_confirmed',
          taskUpdate: { indicatorConfirmedAt: new Date('2026-12-28T08:00:00.000Z') },
        }),
      );
      jest.useRealTimers();
    });

    it('keeps legacy cycles without an explicit self-evaluation opening time on the original direct flow', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue(makeTask('indicator_confirming'));
      prisma.assessmentCycle.findUnique.mockResolvedValue({ selfEvalOpenAt: null });
      flowService.transitionTx.mockResolvedValue({ newStatus: 'self_eval' });

      await expect(service.confirmIndicators('task-1', makeViewer({ id: 'emp-1' })))
        .resolves.toEqual({ id: 'task-1', status: 'self_eval' });
      expect(flowService.transitionTx).toHaveBeenCalledWith(
        transactionClient,
        expect.objectContaining({ targetStatus: 'self_eval' }),
      );
    });

    it('rejects self evaluation writes while the task is still waiting to open', async () => {
      prisma.assessmentTask.findUnique.mockResolvedValue({
        ...makeTask('goal_confirmed'),
        snapshot: { snapshotData: { maxScore: 100 } },
      });

      await expect(service.submitSelfEval(
        'task-1',
        { indicators: [], summary: {} },
        makeViewer({ id: 'emp-1' }),
      )).rejects.toThrow(ConflictException);
      expect(transactionClient.indicatorInstance.update).not.toHaveBeenCalled();
    });
  });
});
