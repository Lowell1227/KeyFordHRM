import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { IndicatorVisibilityScope, SysRole } from '@prisma/client';
import { AuthUser } from '@/common/types/auth.types';
import { DataScopeService } from '@/common/services/data-scope.service';
import { ObjectivesService } from '@/objectives/objectives.service';
import { PrismaService } from '@/prisma/prisma.service';
import { ReferenceIndicatorQueryDto } from './dto/reference-indicator-query.dto';
import { IndicatorVisibilityService } from './indicator-visibility.service';
import { SetIndicatorItemDto, SetIndicatorsDto } from './dto/set-indicators.dto';
import { validate } from 'class-validator';

describe('IndicatorVisibilityService', () => {
  let service: IndicatorVisibilityService;
  let prisma: {
    user: { findMany: jest.Mock; findUnique: jest.Mock };
    department: { findMany: jest.Mock };
    indicatorInstance: { count: jest.Mock; findMany: jest.Mock };
  };
  let dataScope: {
    getVisibleEmployeeFilter: jest.Mock;
    getAncestorDeptIds: jest.Mock;
    getManagerChainIds: jest.Mock;
  };
  let objectives: { assertVisibleIds: jest.Mock };

  const viewer: AuthUser = {
    id: 'viewer-1',
    name: 'Viewer',
    sysRole: SysRole.manager,
    deptId: 'dept-child',
    isAssessorOnly: false,
    canViewAll: false,
  };
  const task = {
    id: 'task-1',
    employeeId: 'owner-1',
    deptId: 'dept-owner',
    managerId: viewer.id,
  };

  beforeEach(() => {
    prisma = {
      user: { findMany: jest.fn(), findUnique: jest.fn() },
      department: { findMany: jest.fn() },
      indicatorInstance: { count: jest.fn(), findMany: jest.fn() },
    };
    dataScope = {
      getVisibleEmployeeFilter: jest.fn().mockResolvedValue({
        OR: [{ directManagerId: viewer.id }, { id: viewer.id }],
      }),
      getAncestorDeptIds: jest.fn().mockResolvedValue(['dept-child', 'dept-parent']),
      getManagerChainIds: jest.fn().mockResolvedValue(['manager-direct', 'manager-upper']),
    };
    objectives = { assertVisibleIds: jest.fn().mockResolvedValue(undefined) };
    service = new IndicatorVisibilityService(
      prisma as unknown as PrismaService,
      dataScope as unknown as DataScopeService,
      objectives as unknown as ObjectivesService,
    );
  });

  const selection = (overrides: Record<string, unknown> = {}) => ({
    visibilityScope: IndicatorVisibilityScope.custom,
    visibilityScopes: [IndicatorVisibilityScope.custom],
    visibleDepartmentIds: ['dept-2'],
    visibleUserIds: ['user-2'],
    alignedObjectiveIds: ['objective-1'],
    ...overrides,
  });

  it('accepts the new multi-scope DTO contract without requiring the legacy scalar', async () => {
    const item = Object.assign(new SetIndicatorItemDto(), {
      name: 'Revenue',
      visibilityScopes: [IndicatorVisibilityScope.supervisors, IndicatorVisibilityScope.department],
      visibleDepartmentIds: [],
      visibleUserIds: [],
      alignedObjectiveIds: [],
    });
    const dto = Object.assign(new SetIndicatorsDto(), {
      expectedUpdatedAt: '2026-08-08T08:00:00.000Z',
      instances: [item],
    });

    await expect(validate(dto)).resolves.toEqual([]);
  });

  it('rejects an empty visibility scope selection', async () => {
    await expect(
      service.validateSelection(
        selection({ visibilityScope: undefined, visibilityScopes: [] }) as any,
        task,
        viewer,
      ),
    ).rejects.toThrow('请至少选择一个可见范围');
  });

  it('keeps company visibility exclusive from every other scope', async () => {
    await expect(
      service.validateSelection(
        selection({
          visibilityScope: undefined,
          visibilityScopes: [IndicatorVisibilityScope.company, IndicatorVisibilityScope.department],
          visibleDepartmentIds: [],
          visibleUserIds: [],
        }) as any,
        task,
        viewer,
      ),
    ).rejects.toThrow('全公司可见不能与其他范围同时选择');
  });

  it('allows custom selectors to coexist with another visibility scope', async () => {
    prisma.user.findMany.mockResolvedValueOnce([{ id: 'user-2' }]).mockResolvedValueOnce([{ deptId: 'dept-2' }]);

    await expect(
      service.validateSelection(
        selection({
          visibilityScope: undefined,
          visibilityScopes: [IndicatorVisibilityScope.supervisors, IndicatorVisibilityScope.custom],
        }) as any,
        task,
        viewer,
      ),
    ).resolves.toBeUndefined();
  });

  it('requires a department or user for a custom visibility scope', async () => {
    await expect(
      service.validateSelection(selection({ visibleDepartmentIds: [], visibleUserIds: [] }) as any, task, viewer),
    ).rejects.toThrow('自定义可见范围至少选择一个部门或员工');
  });

  it('rejects a visibility scope outside the seven supported values', async () => {
    await expect(
      service.validateSelection(
        selection({
          visibilityScope: 'private',
          visibilityScopes: ['private'],
          visibleDepartmentIds: [],
          visibleUserIds: [],
          alignedObjectiveIds: [],
        }) as any,
        task,
        viewer,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lets duplicate ids reach service normalization instead of rejecting the request DTO', async () => {
    const item = Object.assign(new SetIndicatorItemDto(), {
      name: 'Revenue',
      visibilityScope: IndicatorVisibilityScope.custom,
      visibleDepartmentIds: [
        '11111111-1111-4111-8111-111111111111',
        '11111111-1111-4111-8111-111111111111',
      ],
      visibleUserIds: ['22222222-2222-4222-8222-222222222222'],
      alignedObjectiveIds: [
        '33333333-3333-4333-8333-333333333333',
        '33333333-3333-4333-8333-333333333333',
      ],
    });
    const dto = Object.assign(new SetIndicatorsDto(), {
      expectedUpdatedAt: '2026-08-08T08:00:00.000Z',
      instances: [item],
    });

    await expect(validate(dto)).resolves.toEqual([]);
  });

  it.each(Object.values(IndicatorVisibilityScope).filter((scope) => scope !== 'custom'))(
    'rejects custom ids submitted for the %s scope',
    async (visibilityScope) => {
      await expect(
        service.validateSelection(selection({ visibilityScope, visibilityScopes: [visibilityScope] }) as any, task, viewer),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it('avoids employee-scope reads for non-custom selections but still validates objective IDs', async () => {
    const row = selection({ visibilityScopes: ['supervisors'], visibleDepartmentIds: [], visibleUserIds: [] });
    await service.validateSelection([row, row], task, viewer);
    expect(dataScope.getVisibleEmployeeFilter).not.toHaveBeenCalled();
    expect(objectives.assertVisibleIds).toHaveBeenCalledTimes(1);
    expect(objectives.assertVisibleIds).toHaveBeenCalledWith(['objective-1'], viewer);
  });

  it('does not let another custom audience satisfy an empty row', async () => {
    await expect(service.validateSelection([
      selection(), selection({ visibleDepartmentIds: [], visibleUserIds: [] }),
    ], task, viewer)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('checks a combined audience once per request and rejects loss of access to the second user', async () => {
    const rows = [selection(), selection({ visibleUserIds: ['user-3'] })];
    prisma.user.findMany.mockResolvedValueOnce([{ id: 'user-2' }, { id: 'user-3' }])
      .mockResolvedValueOnce([{ deptId: 'dept-2' }])
      .mockResolvedValueOnce([{ id: 'user-2' }]);
    await service.validateSelection(rows, task, viewer);
    expect(dataScope.getVisibleEmployeeFilter).toHaveBeenCalledTimes(1);
    expect(prisma.user.findMany).toHaveBeenCalledTimes(2);
    await expect(service.validateSelection(rows, task, viewer)).rejects.toBeInstanceOf(ForbiddenException);
    expect(dataScope.getVisibleEmployeeFilter).toHaveBeenCalledTimes(2);
  });

  it('rejects a selected user outside the viewer employee scope', async () => {
    prisma.user.findMany.mockResolvedValue([]);
    prisma.department.findMany.mockResolvedValue([{ id: 'dept-2' }]);

    await expect(service.validateSelection(selection() as any, task, viewer)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('rejects a selected department not represented in the viewer employee scope', async () => {
    prisma.user.findMany.mockResolvedValueOnce([{ id: 'user-2' }]).mockResolvedValueOnce([]);

    await expect(service.validateSelection(selection() as any, task, viewer)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('does not reveal whether a submitted objective exists when it is not visible', async () => {
    prisma.user.findMany.mockResolvedValueOnce([{ id: 'user-2' }]).mockResolvedValueOnce([{ deptId: 'dept-2' }]);
    objectives.assertVisibleIds.mockRejectedValue(new ForbiddenException());

    await expect(service.validateSelection(selection() as any, task, viewer)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('requires a selected department to be active and represented in employee scope', async () => {
    prisma.user.findMany
      .mockResolvedValueOnce([{ id: 'user-2' }])
      .mockResolvedValueOnce([{ deptId: 'dept-2' }]);

    await service.validateSelection(selection() as any, task, viewer);

    expect(prisma.user.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([{ dept: { isActive: true } }]),
        }),
      }),
    );
  });

  it('builds one owner or audience clause for every supported reference scope', async () => {
    prisma.user.findUnique.mockResolvedValue({
      directManagerId: 'manager-direct',
    });

    const where = await service.buildReferenceWhere(viewer);

    expect(JSON.stringify(where)).toContain('visibilityRules');
    expect(JSON.stringify(where)).toContain('"scope":"company"');
    expect(JSON.stringify(where)).toContain('"none":{}');

    expect(where.OR).toEqual(expect.arrayContaining([{ task: { employeeId: viewer.id } }]));
    const serialized = JSON.stringify(where);
    for (const scope of Object.values(IndicatorVisibilityScope)) {
      expect(serialized).toContain(`\"scope\":\"${scope}\"`);
    }
    expect(serialized).toContain('"managerId":"viewer-1"');
    expect(serialized).toContain('"employeeId":"manager-direct"');
    expect(serialized).toContain('"departmentId":"dept-child"');
  });

  it('combines reference visibility with filters and returns only the picker projection', async () => {
    prisma.user.findUnique.mockResolvedValue({ directManagerId: null });
    prisma.indicatorInstance.count.mockResolvedValue(1);
    prisma.indicatorInstance.findMany.mockResolvedValue([
      {
        id: 'indicator-1',
        taskId: 'task-1',
        name: 'Revenue',
        weight: { toNumber: () => 0.4 },
        visibilityScope: IndicatorVisibilityScope.company,
        visibilityRules: [
          { scope: IndicatorVisibilityScope.company },
          { scope: IndicatorVisibilityScope.supervisors },
        ],
        task: {
          cycleId: 'cycle-1',
          employee: { id: 'owner-1', name: 'Owner' },
        },
      },
    ]);
    const query = Object.assign(new ReferenceIndicatorQueryDto(), {
      cycleId: 'cycle-1',
      ownerId: 'owner-1',
      keyword: 'rev',
      page: 2,
      pageSize: 5,
    });

    const result = await service.findVisibleReferences(query, viewer);

    expect(prisma.indicatorInstance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            expect.objectContaining({ retiredAt: null, OR: expect.any(Array) }),
            { task: { lifecycleStatus: 'active' } },
            { task: { cycleId: 'cycle-1' } },
            { task: { employeeId: 'owner-1' } },
            {
              OR: [
                { name: { contains: 'rev', mode: 'insensitive' } },
                {
                  task: {
                    employee: {
                      name: { contains: 'rev', mode: 'insensitive' },
                    },
                  },
                },
              ],
            },
          ]),
        },
        skip: 5,
        take: 5,
      }),
    );
    expect(result).toEqual({
      total: 1,
      page: 2,
      pageSize: 5,
      items: [
        {
          id: 'indicator-1',
          taskId: 'task-1',
          cycleId: 'cycle-1',
          employeeId: 'owner-1',
          employeeName: 'Owner',
          name: 'Revenue',
          weight: 0.4,
          visibilityScope: 'company',
          visibilityScopes: ['company', 'supervisors'],
        },
      ],
    });
  });
});
