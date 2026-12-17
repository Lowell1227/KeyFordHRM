import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma, SysRole } from '@prisma/client';
import type { AuthUser } from '@/common/types/auth.types';
import { PeriodReviewsService } from './period-reviews.service';

describe('PeriodReviewsService', () => {
  const employee: AuthUser = {
    id: '11111111-1111-4111-8111-111111111111',
    name: '方园',
    sysRole: SysRole.employee,
    deptId: '22222222-2222-4222-8222-222222222222',
    isAssessorOnly: false,
    canViewAll: false,
    authVersion: 0, loginMode: 'formal',
  };
  const outsider = { ...employee, id: '99999999-9999-4999-8999-999999999999' };
  const manager: AuthUser = {
    ...employee,
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    name: '王主管',
    sysRole: SysRole.manager,
  };
  const hrAdmin: AuthUser = {
    ...employee,
    id: '33333333-3333-4333-8333-333333333333',
    name: '明确授权全局周期经办',
    sysRole: SysRole.employee,
    hrCapabilities: ['cycle_plan_edit', 'performance_global_manage', 'performance_lifecycle_view'],
  };
  const capableHr: AuthUser = {
    ...employee,
    id: '44444444-4444-4444-8444-444444444444',
    name: '本周期明确授权经办',
    sysRole: SysRole.employee,
    hrCapabilities: ['cycle_plan_edit'],
  };

  const tx = {
    $queryRaw: jest.fn(),
    assessmentPeriod: { findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    assessmentPeriodIndicatorReview: { upsert: jest.fn(), updateMany: jest.fn() },
    assessmentPeriodReviewRevision: { count: jest.fn(), create: jest.fn() },
    indicatorProgressUpdate: { create: jest.fn() },
    assessmentTask: { findUnique: jest.fn(), updateMany: jest.fn() },
    auditLog: { create: jest.fn() },
    flowRecord: { create: jest.fn() },
    gradeResult: { updateMany: jest.fn() },
    user: { findUnique: jest.fn() },
  };
  const prisma = {
    assessmentPeriod: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    assessmentPeriodReviewRevision: { findUnique: jest.fn() },
    indicatorInstance: { findMany: jest.fn() },
    $transaction: jest.fn(async (handler: (client: typeof tx) => unknown) => handler(tx)),
  };
  const notifications = { create: jest.fn() };
  const aggregation = { refreshTask: jest.fn() };
  const flow = { reopenPeriodTx: jest.fn(), syncCycleStage: jest.fn() };
  const storage = {
    uploadReviewEvidence: jest.fn(),
    removeObject: jest.fn(),
    pipeDownload: jest.fn(),
  };
  const service: PeriodReviewsService = new (PeriodReviewsService as any)(
    prisma,
    notifications,
    aggregation,
    flow,
    storage,
  );

  const period = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    taskId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    periodKey: '2027-01',
    periodType: 'month',
    sequence: 1,
    periodStart: new Date('2027-01-01T00:00:00.000Z'),
    periodEnd: new Date('2027-01-31T00:00:00.000Z'),
    selfEvalOpenAt: new Date('2027-02-01T01:00:00.000Z'),
    selfEvalDueAt: new Date('2027-02-03T10:00:00.000Z'),
    managerDueAt: new Date('2027-02-08T10:00:00.000Z'),
    managerId: manager.id,
    status: 'self_eval',
    draftVersion: 2,
    employeeSubmittedAt: null,
    managerSubmittedAt: null,
    selfScoreTotal: null,
    managerScoreTotal: null,
    selfGrade: null,
    managerGrade: null,
    employeeAttachments: [{
      id: '23232323-2323-4323-8323-232323232323',
      objectKey: 'performance-evidence/2027/01/evidence.png',
      name: '项目验收照片.png',
      size: 2048,
      mimeType: 'image/png',
      uploadedAt: '2027-02-01T08:00:00.000Z',
    }],
    task: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      lifecycleStatus: 'active',
      lifecycleVersion: 0,
      cycleId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      employeeId: employee.id,
      managerId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      deptId: employee.deptId,
      employee: { id: employee.id, name: '方园', employeeNo: 'FY001' },
      manager: { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: '王主管' },
      dept: { id: employee.deptId, name: '销售部' },
      cycle: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: '2027 Q1', notificationMode: 'off' },
    },
    indicatorVersion: {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      items: [{
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        sourceInstanceId: '12121212-1212-4212-8212-121212121212',
        name: '完成签约目标',
        description: '完成重点客户签约',
        scoringStandard: '完成率达到100%',
        targetValue: null,
        targetValueText: '1000万元',
        unit: '万元',
        weight: new Prisma.Decimal(1),
        indicatorType: 'kpi',
        dimensionName: '业绩',
        dimensionWeight: new Prisma.Decimal(1),
        sortOrder: 0,
      }],
    },
    indicatorReviews: [{
      indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      progress: 70,
      healthStatus: 'on_track',
      actualValueText: '已签约700万元',
      employeeComment: '重点客户按计划推进',
      problemReason: '',
      nextMonthPlan: '完成剩余客户签约',
      supportNeeded: '需要法务支持',
      employeeAttachments: [],
      selfScore: new Prisma.Decimal(82),
      managerScore: null,
      managerComment: null,
    }],
  };

  it('blocks monthly review before final goal approval even with a bound version', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({ ...period, task: {
      ...period.task, indicatorConfirmedAt: new Date(), goalApprovedAt: null,
      cycle: { ...period.task.cycle, goalWorkflowVersion: 2 },
    } });
    await expect(service.getReview(period.id, employee)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.indicatorInstance.findMany).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    tx.$queryRaw.mockImplementation(async (query: TemplateStringsArray) => {
      const sql = query.join('');
      if (sql.includes('FROM assessment_periods')) return [{ id: period.id }];
      if (sql.includes('FROM assessment_tasks')) return [{ id: period.taskId }];
      if (sql.includes('FROM users')) return [{ id: capableHr.id }];
      throw new Error(`Unexpected review lock query: ${sql}`);
    });
    tx.user.findUnique.mockImplementation(async ({where}) => {
      const actor = [employee, manager, capableHr, hrAdmin].find(user => user.id === where.id)
        ?? (where.id === '55555555-5555-4555-8555-555555555555' ? { ...hrAdmin, id: where.id } : null);
      return actor ? { ...actor, status: 'active', accountType: 'employee', accountAccessState: 'enabled', authVersion: 0, deletedAt: null, archivedAt: null } : null;
    });
    tx.assessmentTask.findUnique.mockResolvedValue({ ...period.task });
    tx.assessmentPeriod.findUnique.mockResolvedValue(period);
    prisma.assessmentPeriod.findUnique.mockResolvedValue(period);
    prisma.assessmentPeriod.findMany.mockResolvedValue([{
      id: 'previous-period',
      periodKey: '2026-12',
      managerSubmittedAt: new Date('2027-01-03T08:00:00.000Z'),
      indicatorReviews: [{
        indicatorVersionItemId: 'previous-item',
        actualValueText: '上月完成600万元',
        progress: 60,
        healthStatus: 'at_risk',
        selfScore: new Prisma.Decimal(75),
        managerScore: new Prisma.Decimal(78),
      }],
      indicatorVersion: { items: [{ id: 'previous-item', sourceInstanceId: '12121212-1212-4212-8212-121212121212' }] },
    }]);
    prisma.indicatorInstance.findMany.mockResolvedValue([{
      id: '12121212-1212-4212-8212-121212121212',
      objectiveAlignments: [{ objective: { id: 'objective-1', title: '公司年度增长', level: 'company' } }],
      progressUpdates: [{
        id: 'progress-current',
        periodId: null,
        periodReviewRevisionId: null,
        period: null,
        progress: 65,
        healthStatus: 'on_track',
        content: '已推进核心客户',
        attachments: [],
        createdAt: new Date('2027-01-20T08:00:00.000Z'),
      }],
    }]);
    prisma.assessmentPeriodReviewRevision.findUnique.mockResolvedValue(null);
    tx.assessmentPeriod.updateMany.mockResolvedValue({ count: 1 });
    tx.gradeResult.updateMany.mockResolvedValue({ count: 1 });
    tx.assessmentPeriodReviewRevision.count.mockResolvedValue(0);
    tx.assessmentPeriodReviewRevision.create.mockResolvedValue({
      id: '14141414-1414-4414-8414-141414141414',
    });
    aggregation.refreshTask.mockResolvedValue({ complete: false, score: null, targetStatus: null });
    tx.assessmentPeriod.update.mockResolvedValue({ ...period, draftVersion: 3 });
    prisma.assessmentPeriod.update.mockResolvedValue(period);
    storage.uploadReviewEvidence.mockResolvedValue({
      objectKey: 'performance-evidence/2027/02/new-evidence.png',
      name: '新增成果.png',
      size: 1024,
      mimeType: 'image/png',
    });
  });

  describe('idempotent review submissions', () => {
    const key = '56565656-5656-4565-8565-565656565656';
    const employeeDto = {
      expectedVersion: 2, idempotencyKey: key, selfGrade: 'B' as const,
      indicators: [{ indicatorVersionItemId: period.indicatorVersion.items[0].id,
        progress: 80, healthStatus: 'on_track' as const, employeeComment: 'Audit review', selfScore: 80 }],
    };
    const managerDto = { expectedVersion: 2, idempotencyKey: key, managerGrade: 'B' as const,
      indicators: [{ indicatorVersionItemId: period.indicatorVersion.items[0].id,
        managerScore: 80, managerComment: 'Audit manager review' }] };
    const returnDto = { expectedVersion: 2, idempotencyKey: key, reason: 'Please revise' };
    const cases = [
      { method: 'submitEmployeeReview', stage: 'employee', action: undefined, actor: employee,
        dto: employeeDto, status: 'manager_scoring' },
      { method: 'submitManagerReview', stage: 'manager', action: 'submit', actor: manager,
        dto: managerDto, status: 'completed' },
      { method: 'returnManagerReview', stage: 'manager', action: 'return', actor: manager,
        dto: returnDto, status: 'self_eval' },
    ] as const;

    describe.each(cases)('$method', ({ method, stage, action, actor, dto, status }) => {
      const replay = (body = dto, viewer = actor, id = period.id) =>
        (service[method] as Function).call(service, id, body, viewer);
      const revision = () => ({ periodId: period.id, stage, createdById: actor.id,
        snapshot: { ...dto, action, periodId: period.id, status, draftVersion: 3,
          submittedAt: '2027-02-04T08:00:00.000Z' } });
      beforeEach(() => {
        prisma.assessmentPeriodReviewRevision.findUnique.mockResolvedValue(revision());
        prisma.assessmentPeriod.findUnique.mockResolvedValue({ ...period, status,
          draftVersion: 3, employeeSubmittedAt: new Date(), managerSubmittedAt: new Date() });
      });
      it('replays the same request after the state advanced, without writes', async () => {
        await expect(replay()).resolves.toMatchObject({ periodId: period.id, status, draftVersion: 3 });
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
      });
      it('returns a conflict, not an internal error, when a concurrent request claims the key', async () => {
        prisma.assessmentPeriodReviewRevision.findUnique.mockResolvedValue(null);
        prisma.assessmentPeriod.findUnique.mockResolvedValue(stage === 'employee' ? period : {
          ...period, status: 'manager_scoring', employeeSubmittedAt: new Date(),
        });
        tx.assessmentPeriodReviewRevision.create.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError('Duplicate key', { code: 'P2002', clientVersion: 'test' }),
        );
        await expect(replay()).rejects.toBeInstanceOf(ConflictException);
        expect(tx.auditLog.create).not.toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
      });
      it('rejects the same key for another period', async () => {
        await expect(replay(dto, actor, 'another-period')).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });
      it('rejects replay by a different actor, including an administrator', async () => {
        await expect(replay(dto, hrAdmin)).rejects.toBeInstanceOf(ForbiddenException);
      });
      it('rejects a key from another stage or action', async () => {
        const previous = revision();
        prisma.assessmentPeriodReviewRevision.findUnique.mockResolvedValue({ ...previous,
          stage: stage === 'employee' ? 'manager' : 'employee' });
        await expect(replay()).rejects.toBeInstanceOf(ConflictException);
        prisma.assessmentPeriodReviewRevision.findUnique.mockResolvedValue({ ...previous,
          snapshot: { ...previous.snapshot, action: action === 'return' ? 'submit' : 'return' } });
        await expect(replay()).rejects.toBeInstanceOf(ConflictException);
      });
      it('rejects changed submitted content and version', async () => {
        const changed = method === 'returnManagerReview' ? { ...dto, reason: 'Different reason' }
          : method === 'submitEmployeeReview' ? { ...employeeDto, selfGrade: 'A' }
          : { ...managerDto, indicators: [{ ...managerDto.indicators[0], managerScore: 90 }] };
        await expect(replay(changed as typeof dto)).rejects.toBeInstanceOf(ConflictException);
        await expect(replay({ ...dto, expectedVersion: 3 })).rejects.toBeInstanceOf(ConflictException);
      });
      it('rejects malformed saved results instead of inventing success', async () => {
        prisma.assessmentPeriodReviewRevision.findUnique.mockResolvedValue({ ...revision(), snapshot: {} });
        await expect(replay()).rejects.toBeInstanceOf(ConflictException);
      });
      it('rechecks the current frozen actor before replay', async () => {
        prisma.assessmentPeriod.findUnique.mockResolvedValue({ ...period,
          managerId: outsider.id, task: { ...period.task, employeeId: outsider.id } });
        await expect(replay()).rejects.toBeInstanceOf(ForbiddenException);
      });
    });
  });

  it.each([employee, manager])('preserves quantitative and qualitative daily references for $name without changing review scores', async viewer => {
    prisma.indicatorInstance.findMany.mockResolvedValue([{
      id: '12121212-1212-4212-8212-121212121212', objectiveAlignments: [],
      progressUpdates: [
        { id: 'quantitative', periodId: period.id, period: { periodKey: period.periodKey }, progress: 100,
          actualValue: new Prisma.Decimal(12), targetValueSnapshot: new Prisma.Decimal(10), unitSnapshot: '家',
          healthStatus: 'completed', content: '已拜访12家', attachments: [], createdAt: new Date('2027-01-20T08:00:00Z') },
        { id: 'qualitative', periodId: period.id, period: { periodKey: period.periodKey }, progress: null,
          actualValue: null, targetValueSnapshot: null, unitSnapshot: null,
          healthStatus: 'on_track', content: '方案完成', attachments: [], createdAt: new Date('2027-01-19T08:00:00Z') },
      ],
    }]);
    const result = (await service.getReview(period.id, viewer)).indicators[0];
    expect(result.progressReferences).toEqual([
      expect.objectContaining({ id: 'quantitative', progress: 100, actualValue: 12, targetValueSnapshot: 10, unitSnapshot: '家', completionPercent: 120 }),
      expect.objectContaining({ id: 'qualitative', progress: null, actualValue: null, targetValueSnapshot: null, unitSnapshot: null, completionPercent: null }),
    ]);
    expect(result.latestProgress).toMatchObject({ actualValue: 12, targetValueSnapshot: 10, completionPercent: 120 });
    expect(result).toMatchObject({ progress: 70, selfScore: 82, managerScore: null });
  });

  it('hides an unsubmitted manager draft from the employee while retaining it for the frozen manager', async () => {
    const draft = {
      ...period,
      status: 'manager_scoring',
      employeeSubmittedAt: new Date('2027-02-02T08:00:00.000Z'),
      managerScoreTotal: new Prisma.Decimal(91),
      managerGrade: 'A',
      indicatorReviews: [{ ...period.indicatorReviews[0], managerScore: new Prisma.Decimal(91), managerComment: '尚未提交的评价' }],
    };
    prisma.assessmentPeriod.findUnique.mockResolvedValue(draft);
    prisma.assessmentPeriod.findMany.mockResolvedValue([{
      id: 'previous-draft', periodKey: '2026-12', managerSubmittedAt: null,
      indicatorReviews: [{ indicatorVersionItemId: 'previous-item', progress: 60, selfScore: new Prisma.Decimal(75), managerScore: new Prisma.Decimal(78) }],
      indicatorVersion: { items: [{ id: 'previous-item', sourceInstanceId: '12121212-1212-4212-8212-121212121212' }] },
    }]);

    const employeeView = await service.getReview(period.id, employee);
    expect(employeeView.period).toMatchObject({ managerScoreTotal: null, managerGrade: null, managerSubmittedAt: null });
    expect(employeeView.indicators[0]).toMatchObject({ managerScore: null, managerComment: null, history: [{ managerScore: null }] });
    const managerView = await service.getReview(period.id, manager);
    expect(managerView.period).toMatchObject({ managerScoreTotal: 91, managerGrade: 'A' });
    expect(managerView.indicators[0]).toMatchObject({ managerScore: 91, managerComment: '尚未提交的评价', history: [{ managerScore: 78 }] });
  });

  it('returns the page header, frozen goal reference, current draft, history, and alignments', async () => {
    const result = await service.getReview(period.id, employee);

    expect(result).toMatchObject({
      period: {
        id: period.id,
        periodKey: '2027-01',
        draftVersion: 2,
        attachments: [{
          id: '23232323-2323-4323-8323-232323232323',
          name: '项目验收照片.png',
          size: 2048,
          mimeType: 'image/png',
          uploadedAt: '2027-02-01T08:00:00.000Z',
        }],
      },
      context: {
        cycleName: '2027 Q1',
        employeeName: '方园',
        deptName: '销售部',
        managerName: '王主管',
        statusLabel: '员工自评',
      },
      permissions: { canEditEmployee: true, canEditManager: false },
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        name: '完成签约目标',
        scoringStandard: '完成率达到100%',
        isScoreRequired: true,
        monthlyProgressSource: 'draft_or_result',
        problemReason: '',
        nextMonthPlan: '完成剩余客户签约',
        supportNeeded: '需要法务支持',
        latestProgress: { progress: 65, healthStatus: 'on_track' },
        alignedObjectives: [{ id: 'objective-1', title: '公司年度增长', level: 'company' }],
        history: [{ periodKey: '2026-12', progress: 60, managerScore: 78 }],
      }],
    });
  });

  it('uploads one whole-month attachment while the employee draft is editable', async () => {
    const file = { originalname: '新增成果.png', size: 1024 } as Express.Multer.File;

    const result = await service.uploadEmployeeAttachment(period.id, file, employee);

    expect(storage.uploadReviewEvidence).toHaveBeenCalledWith(file);
    expect(prisma.assessmentPeriod.update).toHaveBeenCalledWith({
      where: { id: period.id },
      data: {
        employeeAttachments: expect.arrayContaining([
          expect.objectContaining({
            objectKey: 'performance-evidence/2027/02/new-evidence.png',
            name: '新增成果.png',
          }),
        ]),
      },
    });
    expect(result).toEqual(expect.objectContaining({
      name: '新增成果.png',
      size: 1024,
      mimeType: 'image/png',
    }));
    expect(result).not.toHaveProperty('objectKey');
  });

  it('removes an attachment only while the employee draft is editable', async () => {
    const result = await service.deleteEmployeeAttachment(
      period.id,
      '23232323-2323-4323-8323-232323232323',
      employee,
    );

    expect(prisma.assessmentPeriod.update).toHaveBeenCalledWith({
      where: { id: period.id },
      data: { employeeAttachments: [] },
    });
    expect(storage.removeObject).toHaveBeenCalledWith('performance-evidence/2027/01/evidence.png');
    expect(result).toEqual([]);
  });

  it('allows the frozen manager to download submitted evidence but blocks unrelated users', async () => {
    const response = { setHeader: jest.fn() };

    await service.downloadEmployeeAttachment(
      period.id,
      '23232323-2323-4323-8323-232323232323',
      manager,
      response,
    );
    await expect(service.downloadEmployeeAttachment(
      period.id,
      '23232323-2323-4323-8323-232323232323',
      outsider,
      response,
    )).rejects.toBeInstanceOf(ForbiddenException);

    expect(storage.pipeDownload).toHaveBeenCalledWith(
      'performance-evidence/2027/01/evidence.png',
      response,
    );
  });

  it('locks attachment changes after the employee submits', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      status: 'manager_scoring',
      employeeSubmittedAt: new Date('2027-02-03T08:00:00.000Z'),
    });

    await expect(service.uploadEmployeeAttachment(
      period.id,
      { originalname: '新增成果.png', size: 1024 } as Express.Multer.File,
      employee,
    )).rejects.toBeInstanceOf(ConflictException);
    expect(storage.uploadReviewEvidence).not.toHaveBeenCalled();
  });

  it('limits one monthly review to ten attachments', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      employeeAttachments: Array.from({ length: 10 }, (_, index) => ({
        id: `23232323-2323-4323-8323-${String(index).padStart(12, '0')}`,
        objectKey: `performance-evidence/2027/01/evidence-${index}.png`,
        name: `成果-${index}.png`,
        size: 1024,
        mimeType: 'image/png',
        uploadedAt: '2027-02-01T08:00:00.000Z',
      })),
    });

    await expect(service.uploadEmployeeAttachment(
      period.id,
      { originalname: '第11个附件.png', size: 1024 } as Express.Multer.File,
      employee,
    )).rejects.toMatchObject({ response: expect.objectContaining({ message: '本月工作产出附件最多上传 10 个' }) });
    expect(storage.uploadReviewEvidence).not.toHaveBeenCalled();
  });

  it('prefills an untouched month from the latest active progress in the same Shanghai month', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      indicatorReviews: [],
    });

    const result = await service.getReview(period.id, employee);

    expect(result.indicators[0]).toMatchObject({
      progress: 65,
      healthStatus: 'on_track',
      employeeComment: '已推进核心客户',
      monthlyProgressSource: 'active_progress',
      selfScore: null,
    });
  });

  it('leaves monthly progress blank when the employee made no same-month update', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      indicatorReviews: [],
    });
    prisma.indicatorInstance.findMany.mockResolvedValue([{
      id: '12121212-1212-4212-8212-121212121212',
      objectiveAlignments: [],
      progressUpdates: [],
    }]);

    const result = await service.getReview(period.id, employee);

    expect(result.indicators[0]).toMatchObject({
      progress: null,
      healthStatus: null,
      employeeComment: null,
      monthlyProgressSource: 'none',
    });
  });

  describe('daily progress references', () => {
    type ProgressFixture = {
      id: string;
      periodId: string | null;
      periodReviewRevisionId: string | null;
      period: { periodKey: string } | null;
      progress: number | null;
      healthStatus: 'on_track' | 'at_risk' | null;
      content: string;
      attachments: Prisma.JsonValue;
      createdAt: Date;
    };

    function progressRecord(overrides: Partial<ProgressFixture> = {}): ProgressFixture {
      return {
        id: 'daily-progress',
        periodId: null,
        periodReviewRevisionId: null,
        period: null,
        progress: 40,
        healthStatus: 'at_risk',
        content: '本月已完成首批交付',
        attachments: [{ name: '交付记录.pdf', url: '/evidence/delivery.pdf' }],
        createdAt: new Date('2027-01-20T08:00:00.000Z'),
        ...overrides,
      };
    }

    // Prisma is the external boundary. This small read double applies the query's
    // source scope, daily-record filter, date range, and limit to hand-built rows.
    function useProgressRows(
      rows: ProgressFixture[],
      sourceTaskId = period.taskId,
    ): void {
      prisma.indicatorInstance.findMany.mockImplementation(async ({ where, select }) => {
        const sourceId = period.indicatorVersion.items[0].sourceInstanceId;
        if (!where.id.in.includes(sourceId) || (where.taskId && where.taskId !== sourceTaskId)) {
          return [];
        }
        const progressQuery = select.progressUpdates;
        const progressWhere = progressQuery.where ?? {};
        let updates = rows.filter((row) => {
          if ('periodId' in progressWhere && row.periodId !== progressWhere.periodId) return false;
          if ('periodReviewRevisionId' in progressWhere
            && row.periodReviewRevisionId !== progressWhere.periodReviewRevisionId) return false;
          if (progressWhere.createdAt?.gte && row.createdAt < progressWhere.createdAt.gte) return false;
          if (progressWhere.createdAt?.lt && row.createdAt >= progressWhere.createdAt.lt) return false;
          return true;
        }).sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
        if (progressQuery.take != null) updates = updates.slice(0, progressQuery.take);
        return [{ id: sourceId, objectiveAlignments: [], progressUpdates: updates }];
      });
    }

    beforeEach(() => {
      prisma.assessmentPeriod.findUnique.mockResolvedValue({ ...period, indicatorReviews: [] });
    });

    it('prefills July from a September entry explicitly assigned to July', async () => {
      prisma.assessmentPeriod.findUnique.mockResolvedValue({
        ...period,
        periodKey: '2026-07',
        indicatorReviews: [],
      });
      useProgressRows([progressRecord({
        id: 'july-backfill',
        periodId: period.id,
        period: { periodKey: '2026-07' },
        createdAt: new Date('2026-09-08T08:00:00.000Z'),
      })]);

      const result = await service.getReview(period.id, employee);

      expect(result.indicators[0]).toMatchObject({
        monthlyProgressSource: 'active_progress',
        progress: 40,
        healthStatus: 'at_risk',
        employeeComment: '本月已完成首批交付',
        selfScore: null,
        latestProgress: { createdAt: new Date('2026-09-08T08:00:00.000Z') },
        progressReferences: [{
          id: 'july-backfill',
          periodKey: '2026-07',
          progress: 40,
          healthStatus: 'at_risk',
          content: '本月已完成首批交付',
          attachments: [{ name: '交付记录.pdf', url: '/evidence/delivery.pdf' }],
          createdAt: new Date('2026-09-08T08:00:00.000Z'),
        }],
      });
      expect(result.period.selfGrade).toBeNull();
    });

    it('shows a July backfill as reference in September without treating it as September progress', async () => {
      prisma.assessmentPeriod.findUnique.mockResolvedValue({
        ...period,
        periodKey: '2026-09',
        indicatorReviews: [],
      });
      useProgressRows([progressRecord({
        id: 'july-backfill',
        periodId: 'july-period',
        period: { periodKey: '2026-07' },
        createdAt: new Date('2026-09-08T08:00:00.000Z'),
      })]);

      const result = await service.getReview(period.id, employee);

      expect(result.indicators[0]).toMatchObject({
        monthlyProgressSource: 'none',
        progress: null,
        healthStatus: null,
        employeeComment: null,
        latestProgress: null,
        progressReferences: [{ id: 'july-backfill', periodKey: '2026-07' }],
      });
    });

    it('sorts all daily references by business month then entry time and excludes submitted review mirrors', async () => {
      useProgressRows([
        progressRecord({ id: 'january-older', createdAt: new Date('2027-01-05T08:00:00.000Z') }),
        progressRecord({
          id: 'december-backfill',
          periodId: 'december-period',
          period: { periodKey: '2026-12' },
          createdAt: new Date('2027-02-05T08:00:00.000Z'),
        }),
        progressRecord({ id: 'january-latest', progress: 65 }),
        progressRecord({
          id: 'self-evaluation-mirror',
          periodId: period.id,
          periodReviewRevisionId: 'submitted-review',
          period: { periodKey: '2027-01' },
          progress: 100,
          createdAt: new Date('2027-02-06T08:00:00.000Z'),
        }),
      ]);

      const result = await service.getReview(period.id, employee);

      expect(result.indicators[0]).toMatchObject({
        progress: 65,
        latestProgress: { progress: 65 },
        progressReferences: [
          { id: 'january-latest', periodKey: '2027-01' },
          { id: 'january-older', periodKey: '2027-01' },
          { id: 'december-backfill', periodKey: '2026-12' },
        ],
      });
    });

    it('does not expose progress from a source instance belonging to another task', async () => {
      useProgressRows([progressRecord()], 'another-task');

      const result = await service.getReview(period.id, employee);

      expect(result.indicators[0]).toMatchObject({
        monthlyProgressSource: 'none',
        latestProgress: null,
        progressReferences: [],
      });
    });

    it('preserves a saved draft including cleared values while still returning the daily reference', async () => {
      prisma.assessmentPeriod.findUnique.mockResolvedValue({
        ...period,
        indicatorReviews: [{
          ...period.indicatorReviews[0],
          progress: null,
          healthStatus: null,
          employeeComment: null,
          selfScore: null,
        }],
      });
      useProgressRows([progressRecord()]);

      const result = await service.getReview(period.id, employee);

      expect(result.indicators[0]).toMatchObject({
        monthlyProgressSource: 'draft_or_result',
        progress: null,
        healthStatus: null,
        employeeComment: null,
        selfScore: null,
        latestProgress: { progress: 40, healthStatus: 'at_risk' },
        progressReferences: [{ id: 'daily-progress' }],
      });
    });

    it.each([
      ['2026-12-31T15:59:59.999Z', '2026-12', false],
      ['2026-12-31T16:00:00.000Z', '2027-01', true],
      ['2027-01-31T15:59:59.999Z', '2027-01', true],
      ['2027-01-31T16:00:00.000Z', '2027-02', false],
    ])('assigns a legacy entry at %s to Shanghai month %s', async (createdAt, monthKey, inMonth) => {
      useProgressRows([progressRecord({ createdAt: new Date(createdAt) })]);

      const result = await service.getReview(period.id, employee);

      expect(result.indicators[0]).toMatchObject({
        monthlyProgressSource: inMonth ? 'active_progress' : 'none',
        progress: inMonth ? 40 : null,
        progressReferences: [{ id: 'daily-progress', periodKey: monthKey }],
      });
    });

    it('uses the full cycle date window even when the cycle key resembles a month', async () => {
      prisma.assessmentPeriod.findUnique.mockResolvedValue({
        ...period,
        periodType: 'cycle',
        periodEnd: new Date('2027-03-31T00:00:00.000Z'),
        indicatorReviews: [],
      });
      useProgressRows([
        progressRecord({ id: 'before-cycle', createdAt: new Date('2026-12-31T15:59:59.999Z') }),
        progressRecord({ id: 'cycle-start', createdAt: new Date('2026-12-31T16:00:00.000Z') }),
        progressRecord({ id: 'cycle-end', progress: 90, createdAt: new Date('2027-03-31T15:59:59.999Z') }),
        progressRecord({ id: 'after-cycle', progress: 100, createdAt: new Date('2027-03-31T16:00:00.000Z') }),
      ]);

      const result = await service.getReview(period.id, employee);

      expect(result.indicators[0]).toMatchObject({
        progress: 90,
        latestProgress: { progress: 90 },
        progressReferences: [
          { id: 'cycle-end', periodKey: '2027-03' },
          { id: 'cycle-start', periodKey: '2027-01' },
        ],
      });
    });
  });

  it('saves the lightweight monthly fields under an optimistic draft version without overwriting legacy fields', async () => {
    const result = await service.saveEmployeeDraft(period.id, {
      expectedVersion: 2,
      selfGrade: 'C',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        progress: 80,
        healthStatus: 'on_track',
        employeeComment: '本月完成重点客户签约',
        selfScore: 88,
      }],
    }, employee);

    expect(tx.assessmentPeriod.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: period.id, draftVersion: 2, managerSubmittedAt: null }),
      data: { draftVersion: { increment: 1 } },
    }));
    expect(tx.assessmentPeriodIndicatorReview.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: {
        progress: 80,
        healthStatus: 'on_track',
        employeeComment: '本月完成重点客户签约',
        selfScore: 88,
      },
    }));
    expect(tx.assessmentPeriod.update).toHaveBeenCalledWith({
      where: { id: period.id },
      data: { selfGrade: 'C' },
    });
    expect(result).toMatchObject({ periodId: period.id, draftVersion: 3 });
    expect(tx.indicatorProgressUpdate.create).not.toHaveBeenCalled();
    expect(tx.$queryRaw.mock.calls.map(([query]) => query.join(''))).toEqual([
      expect.stringContaining('FROM assessment_periods'), expect.stringContaining('FROM assessment_tasks'),
    ]);
    expect(tx.assessmentTask.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: period.taskId } }));
    expect(tx.assessmentTask.findUnique.mock.invocationCallOrder[0]).toBeLessThan(tx.assessmentPeriod.updateMany.mock.invocationCallOrder[0]);
  });

  it('submits lightweight progress and self evaluation atomically', async () => {
    const result = await service.submitEmployeeReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '13131313-1313-4313-8313-131313131313',
      selfGrade: 'B',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        progress: 80,
        healthStatus: 'on_track',
        employeeComment: '完成尾款签署',
        selfScore: 88,
      }],
    } as any, employee);

    expect(tx.indicatorProgressUpdate.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        indicatorInstanceId: '12121212-1212-4212-8212-121212121212',
        periodId: period.id,
        periodReviewRevisionId: '14141414-1414-4414-8414-141414141414',
        progress: 80,
        content: '完成尾款签署',
        attachments: [],
      }),
    });
    expect(tx.assessmentPeriodReviewRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        stage: 'employee',
        idempotencyKey: '13131313-1313-4313-8313-131313131313',
        snapshot: expect.objectContaining({
          selfGrade: 'B',
          attachments: [{
            id: '23232323-2323-4323-8323-232323232323',
            name: '项目验收照片.png',
            size: 2048,
            mimeType: 'image/png',
            uploadedAt: '2027-02-01T08:00:00.000Z',
          }],
          indicators: [expect.objectContaining({ employeeComment: '完成尾款签署' })],
        }),
      }),
    });
    expect(tx.assessmentPeriod.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'manager_scoring', selfScoreTotal: 88, selfGrade: 'B' }),
    }));
    expect(flow.syncCycleStage).toHaveBeenCalledWith(tx, period.task.cycleId);
    expect(result).toMatchObject({ periodId: period.id, status: 'manager_scoring', draftVersion: 3 });
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it.each([
    { progress: null, healthStatus: null, employeeComment: '仅填写本月结果描述' },
    { progress: 73, healthStatus: null, employeeComment: null },
    { progress: null, healthStatus: 'at_risk' as const, employeeComment: null },
  ])('keeps each partially completed monthly result in the goal history: %o', async (partial) => {
    await service.submitEmployeeReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '21212121-2121-4121-8121-212121212121',
      selfGrade: 'B',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        selfScore: 88,
        ...partial,
      }],
    } as any, employee);

    expect(tx.indicatorProgressUpdate.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        indicatorInstanceId: '12121212-1212-4212-8212-121212121212',
        periodId: period.id,
        progress: partial.progress,
        healthStatus: partial.healthStatus,
        content: partial.employeeComment ?? '',
      }),
    });
  });

  it('requires scores only for positive-weight indicators and accepts empty monthly progress', async () => {
    const zeroWeightItem = {
      ...period.indicatorVersion.items[0],
      id: 'abababab-abab-4bab-8bab-abababababab',
      sourceInstanceId: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
      name: '观察项',
      weight: new Prisma.Decimal(0),
      sortOrder: 1,
    };
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      indicatorVersion: {
        ...period.indicatorVersion,
        items: [...period.indicatorVersion.items, zeroWeightItem],
      },
      indicatorReviews: [],
    });

    await expect(service.submitEmployeeReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '17171717-1717-4717-8717-171717171717',
      selfGrade: 'B',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        progress: null,
        healthStatus: null,
        employeeComment: null,
        selfScore: 91,
      }, {
        indicatorVersionItemId: zeroWeightItem.id,
        progress: null,
        healthStatus: null,
        employeeComment: null,
        selfScore: null,
      }],
    }, employee)).resolves.toMatchObject({ status: 'manager_scoring' });

    expect(tx.assessmentPeriod.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ selfScoreTotal: 91 }),
    }));
    expect(tx.indicatorProgressUpdate.create).not.toHaveBeenCalled();
  });

  it('rejects an employee submission missing a positive-weight self score', async () => {
    await expect(service.submitEmployeeReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '18181818-1818-4818-8818-181818181818',
      selfGrade: 'B',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        progress: null,
        healthStatus: null,
        employeeComment: null,
        selfScore: null,
      }],
    }, employee)).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an employee submission without an overall self grade', async () => {
    await expect(service.submitEmployeeReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '28282828-2828-4828-8828-282828282828',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        selfScore: 88,
      }],
    } as any, employee)).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects unrelated employees and stale draft versions', async () => {
    await expect(service.getReview(period.id, outsider)).rejects.toBeInstanceOf(ForbiddenException);
    tx.assessmentPeriod.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.saveEmployeeDraft(period.id, {
      expectedVersion: 1,
      indicators: [],
    }, employee)).rejects.toBeInstanceOf(ConflictException);
  });

  it('lets only the frozen direct manager save a manager score draft', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      status: 'manager_scoring',
      employeeSubmittedAt: new Date('2027-02-02T08:00:00.000Z'),
    });

    const result = await (service as any).saveManagerDraft(period.id, {
      expectedVersion: 2,
      managerGrade: 'B',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        managerScore: 90,
        managerComment: '交付质量良好',
      }],
    }, manager);

    expect(tx.assessmentPeriodIndicatorReview.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { managerScore: 90, managerComment: '交付质量良好' },
    }));
    expect(tx.assessmentPeriod.update).toHaveBeenCalledWith({
      where: { id: period.id },
      data: { managerGrade: 'B' },
    });
    expect(result).toMatchObject({ periodId: period.id, status: 'manager_scoring', draftVersion: 3 });
    await expect((service as any).saveManagerDraft(period.id, {
      expectedVersion: 2,
      indicators: [],
    }, outsider)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('does not let the frozen manager save or submit before the employee submits', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      status: 'manager_scoring',
      employeeSubmittedAt: null,
    });

    await expect((service as any).saveManagerDraft(period.id, {
      expectedVersion: 2,
      indicators: [],
    }, manager)).rejects.toBeInstanceOf(ConflictException);
    await expect((service as any).submitManagerReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '19191919-1919-4919-8919-191919191919',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        managerScore: 90,
      }],
    }, manager)).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns an employee submission without deleting its formal revision', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      status: 'manager_scoring',
      employeeSubmittedAt: new Date('2027-02-02T08:00:00.000Z'),
    });

    const result = await (service as any).returnManagerReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '15151515-1515-4515-8515-151515151515',
      reason: '请补充关键结果证明',
    }, manager);

    expect(tx.assessmentPeriod.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'self_eval', employeeSubmittedAt: null }),
    }));
    expect(result).toMatchObject({ status: 'self_eval', draftVersion: 3 });
  });

  it('submits complete manager scores, locks the period, and refreshes the parent task', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      status: 'manager_scoring',
      employeeSubmittedAt: new Date('2027-02-02T08:00:00.000Z'),
    });

    const result = await (service as any).submitManagerReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '16161616-1616-4616-8616-161616161616',
      managerGrade: 'A',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        managerScore: 90,
        managerComment: '',
      }],
    }, manager);

    expect(tx.assessmentPeriodReviewRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        stage: 'manager',
        idempotencyKey: '16161616-1616-4616-8616-161616161616',
        snapshot: expect.objectContaining({ managerGrade: 'A' }),
      }),
    });
    expect(tx.assessmentPeriod.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'completed',
        managerScoreTotal: 90,
        managerGrade: 'A',
        lockedAt: expect.any(Date),
      }),
    }));
    expect(aggregation.refreshTask).toHaveBeenCalledWith(period.taskId, tx, manager.id);
    expect(result).toMatchObject({ status: 'completed', draftVersion: 3 });
  });

  it('rejects a manager submission without an overall manager grade', async () => {
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      status: 'manager_scoring',
      employeeSubmittedAt: new Date('2027-02-02T08:00:00.000Z'),
    });

    await expect((service as any).submitManagerReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '29292929-2929-4929-8929-292929292929',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        managerScore: 90,
      }],
    }, manager)).rejects.toBeInstanceOf(ConflictException);
  });

  it('requires manager scores only for positive-weight indicators', async () => {
    const zeroWeightItem = {
      ...period.indicatorVersion.items[0],
      id: 'abababab-abab-4bab-8bab-abababababab',
      sourceInstanceId: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
      name: '观察项',
      weight: new Prisma.Decimal(0),
      sortOrder: 1,
    };
    prisma.assessmentPeriod.findUnique.mockResolvedValue({
      ...period,
      status: 'manager_scoring',
      employeeSubmittedAt: new Date('2027-02-02T08:00:00.000Z'),
      indicatorVersion: {
        ...period.indicatorVersion,
        items: [...period.indicatorVersion.items, zeroWeightItem],
      },
    });

    await expect((service as any).submitManagerReview(period.id, {
      expectedVersion: 2,
      idempotencyKey: '20202020-2020-4020-8020-202020202020',
      managerGrade: 'B',
      indicators: [{
        indicatorVersionItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        managerScore: 87,
      }, {
        indicatorVersionItemId: zeroWeightItem.id,
        managerScore: null,
      }],
    }, manager)).resolves.toMatchObject({ status: 'completed' });

    expect(tx.assessmentPeriod.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ managerScoreTotal: 87 }),
    }));
    expect(tx.assessmentPeriodIndicatorReview.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { managerScore: null, managerComment: null } }),
    );
  });

  describe('重新开放月度自评', () => {
    const lockedPeriod = {
      ...period,
      status: 'completed',
      draftVersion: 5,
      employeeSubmittedAt: new Date('2027-02-02T08:00:00.000Z'),
      managerSubmittedAt: new Date('2027-02-04T08:00:00.000Z'),
      lockedAt: new Date('2027-02-04T08:00:00.000Z'),
      selfScoreTotal: new Prisma.Decimal(88),
      managerScoreTotal: new Prisma.Decimal(90),
      selfGrade: 'B',
      managerGrade: 'A',
      task: {
        ...period.task,
        status: 'hr_calibration',
        publishedAt: null,
        selfEvalSubmittedAt: new Date('2027-02-02T08:00:00.000Z'),
        managerScoredAt: new Date('2027-02-04T08:00:00.000Z'),
        deptReviewedAt: new Date('2027-02-05T08:00:00.000Z'),
        hrCalibratedAt: null,
        approvedAt: null,
        cycle: { ...period.task.cycle, publishedAt: null, hrOwnerId: capableHr.id },
        gradeResult: {
          isPublished: false,
          publishedAt: null,
          calculatedScore: new Prisma.Decimal(90),
          rawGrade: 'A',
          calibratedGrade: 'A',
        },
      },
    };

    beforeEach(() => {
      tx.assessmentPeriod.findUnique.mockResolvedValue(lockedPeriod);
      tx.assessmentPeriod.update.mockResolvedValue({ ...lockedPeriod, status: 'self_eval', draftVersion: 6 });
      flow.reopenPeriodTx.mockResolvedValue({ oldStatus: 'hr_calibration', newStatus: 'self_eval' });
    });

    it.each([capableHr, hrAdmin, { ...hrAdmin, id: '55555555-5555-4555-8555-555555555555', sysRole: SysRole.system_admin }])(
      '允许 $name 重新开放已锁定月份',
      async (viewer) => {
        await expect((service as any).reopenPeriodReview(period.id, {
          expectedVersion: 5,
          reason: '员工需要修正本月自评分',
        }, viewer)).resolves.toMatchObject({
          periodId: period.id,
          status: 'self_eval',
          draftVersion: 6,
        });
        expect(tx.assessmentPeriod.findUnique).toHaveBeenCalledWith({
          where: { id: period.id },
          include: expect.objectContaining({
            task: expect.objectContaining({
              include: expect.objectContaining({
                cycle: { select: expect.objectContaining({ hrOwnerId: true }) },
              }),
            }),
          }),
        });
        expect(prisma.assessmentPeriod.findUnique).not.toHaveBeenCalled();
        expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      },
    );

    it.each([
      { scope: 'another operator', hrOwnerId: outsider.id },
      { scope: 'no assigned operator', hrOwnerId: null },
    ])('rejects capable HR for a persisted cycle with $scope before any writes', async ({ hrOwnerId }) => {
      prisma.assessmentPeriod.findUnique.mockResolvedValue(lockedPeriod);
      tx.assessmentPeriod.findUnique.mockResolvedValue({
        ...lockedPeriod,
        task: {
          ...lockedPeriod.task,
          cycle: { ...lockedPeriod.task.cycle, hrOwnerId, createdBy: capableHr.id },
        },
      });

      await expect(service.reopenPeriodReview(period.id, {
        expectedVersion: 5,
        reason: 'Correct the monthly self-evaluation',
      }, { ...capableHr, canViewAll: true })).rejects.toBeInstanceOf(ForbiddenException);

      expect(tx.assessmentPeriod.findUnique).toHaveBeenCalledTimes(2);
      expect(tx.assessmentPeriod.findUnique).toHaveBeenNthCalledWith(1, {
        where: { id: period.id }, select: { taskId: true },
      });
      expect(tx.assessmentPeriod.findUnique).toHaveBeenNthCalledWith(2, {
        where: { id: period.id }, include: expect.objectContaining({ task: expect.any(Object) }),
      });
      expect(prisma.assessmentPeriod.findUnique).not.toHaveBeenCalled();
      expect(tx.assessmentPeriod.updateMany).not.toHaveBeenCalled();
      expect(tx.assessmentPeriod.update).not.toHaveBeenCalled();
      expect(tx.assessmentPeriodIndicatorReview.updateMany).not.toHaveBeenCalled();
      expect(tx.gradeResult.updateMany).not.toHaveBeenCalled();
      expect(flow.reopenPeriodTx).not.toHaveBeenCalled();
      expect(tx.auditLog.create).not.toHaveBeenCalled();
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it.each([SysRole.employee, SysRole.hr, SysRole.system_admin])('allows explicitly authorized global operator %s to reopen an unassigned cycle', async (sysRole) => {
      tx.assessmentPeriod.findUnique.mockResolvedValue({
        ...lockedPeriod,
        task: {
          ...lockedPeriod.task,
          cycle: { ...lockedPeriod.task.cycle, hrOwnerId: null },
        },
      });

      await expect(service.reopenPeriodReview(period.id, {
        expectedVersion: 5,
        reason: 'Correct the monthly self-evaluation',
      }, { ...hrAdmin, sysRole, hrCapabilities: ['cycle_plan_edit', 'performance_global_manage'] })).resolves.toMatchObject({
        periodId: period.id,
        status: 'self_eval',
        draftVersion: 6,
      });
      expect(flow.reopenPeriodTx).toHaveBeenCalledWith(tx, expect.objectContaining({ actorId: hrAdmin.id }));
      expect(notifications.create).toHaveBeenCalledTimes(1);
    });

    it.each([
      { label: 'revoked capability', hrCapabilities: [], authVersion: 0 },
      { label: 'rotated session version', hrCapabilities: ['cycle_plan_edit'], authVersion: 1 },
    ])('rechecks $label after locking the monthly task', async change => {
      tx.user.findUnique.mockResolvedValue({ ...capableHr, status: 'active', accountType: 'employee', accountAccessState: 'enabled', deletedAt: null, archivedAt: null, ...change });
      await expect(service.reopenPeriodReview(period.id, { expectedVersion: 5, reason: 'Synthetic correction' }, capableHr))
        .rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.assessmentPeriod.update).not.toHaveBeenCalled();
      expect(tx.assessmentPeriod.updateMany).not.toHaveBeenCalled();
      expect(flow.reopenPeriodTx).not.toHaveBeenCalled();
      expect(tx.auditLog.create).not.toHaveBeenCalled();
    });

    it.each([SysRole.hr, SysRole.system_admin])('does not let role-only %s reopen a month', async sysRole => {
      await expect(service.reopenPeriodReview(period.id, { expectedVersion: 5, reason: 'Synthetic correction' },
        { ...hrAdmin, sysRole, hrCapabilities: [] })).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.assessmentPeriod.update).not.toHaveBeenCalled();
      expect(flow.reopenPeriodTx).not.toHaveBeenCalled();
    });

    it('拒绝无周期管理编辑权限的HR和普通员工', async () => {
      const reviewOnly = { ...capableHr, hrCapabilities: ['cycle_plan_review'] };
      await expect((service as any).reopenPeriodReview(period.id, {
        expectedVersion: 5,
        reason: '修正',
      }, reviewOnly)).rejects.toBeInstanceOf(ForbiddenException);
      await expect((service as any).reopenPeriodReview(period.id, {
        expectedVersion: 5,
        reason: '修正',
      }, employee)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('结果任一层已经公示时拒绝重新开放', async () => {
      tx.assessmentPeriod.findUnique.mockResolvedValue({
        ...lockedPeriod,
        task: {
          ...lockedPeriod.task,
          gradeResult: { ...lockedPeriod.task.gradeResult, isPublished: true },
        },
      });

      await expect((service as any).reopenPeriodReview(period.id, {
        expectedVersion: 5,
        reason: '修正',
      }, capableHr)).rejects.toBeInstanceOf(ConflictException);
      expect(tx.assessmentPeriod.updateMany).not.toHaveBeenCalled();
    });

    it('只重置当前结果，保留员工内容和正式修订，并记录撤回原因', async () => {
      const result = await (service as any).reopenPeriodReview(period.id, {
        expectedVersion: 5,
        reason: '  员工需要修正本月自评分  ',
      }, capableHr);

      expect(tx.assessmentPeriod.updateMany).toHaveBeenCalledWith({
        where: {
          id: period.id,
          draftVersion: 5,
          status: 'completed',
          managerSubmittedAt: { not: null },
          lockedAt: { not: null },
        },
        data: { draftVersion: { increment: 1 } },
      });
      expect(tx.assessmentPeriodIndicatorReview.updateMany).toHaveBeenCalledWith({
        where: { periodId: period.id },
        data: { managerScore: null, managerComment: null },
      });
      expect(tx.assessmentPeriod.update).toHaveBeenCalledWith({
        where: { id: period.id },
        data: {
          status: 'self_eval',
          employeeSubmittedAt: null,
          managerSubmittedAt: null,
          lockedAt: null,
          selfScoreTotal: null,
          managerScoreTotal: null,
          selfGrade: null,
          managerGrade: null,
        },
      });
      expect(flow.reopenPeriodTx).toHaveBeenCalledWith(tx, expect.objectContaining({
        actorId: capableHr.id,
        reason: '员工需要修正本月自评分',
        periodId: period.id,
        periodKey: '2027-01',
        taskUpdate: expect.objectContaining({
          selfEvalSubmittedAt: null,
          managerScoredAt: null,
          deptReviewedAt: null,
          hrCalibratedAt: null,
          approvedAt: null,
        }),
      }));
      expect(tx.gradeResult.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { taskId: period.taskId, isPublished: false },
        data: expect.objectContaining({
          calculatedScore: null,
          rawGrade: null,
          calibratedGrade: null,
          coefficient: null,
          isVeto: false,
        }),
      }));
      expect(tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: capableHr.id,
          action: 'monthly_self_evaluation_reopened',
          entityId: period.id,
          oldValue: expect.objectContaining({ status: 'completed', selfScoreTotal: 88, managerScoreTotal: 90 }),
          newValue: expect.objectContaining({ status: 'self_eval', reason: '员工需要修正本月自评分' }),
        }),
      });
      expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({
        dedupeKey: `period-reopened:${period.id}:6:${employee.id}`,
        userId: employee.id,
        title: '月度自评已重新开放',
      }));
      expect(result).toMatchObject({ status: 'self_eval', draftVersion: 6 });
      expect((tx.assessmentPeriodReviewRevision as any).deleteMany).toBeUndefined();
    });

    it('版本过期时不撤回流程或发送通知', async () => {
      tx.assessmentPeriod.updateMany.mockResolvedValue({ count: 0 });
      await expect((service as any).reopenPeriodReview(period.id, {
        expectedVersion: 4,
        reason: '修正',
      }, capableHr)).rejects.toBeInstanceOf(ConflictException);
      expect(flow.reopenPeriodTx).not.toHaveBeenCalled();
      expect(notifications.create).not.toHaveBeenCalled();
    });
  });
});
