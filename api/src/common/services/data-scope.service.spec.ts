import { Test, TestingModule } from '@nestjs/testing';
import { SysRole } from '@prisma/client';
import { DataScopeService } from './data-scope.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthUser } from '../types/auth.types';

/** 构造一个测试用 AuthUser。 */
function makeUser(partial: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'user-1',
    name: 'Test User',
    sysRole: SysRole.employee,
    deptId: null,
    isAssessorOnly: false,
    canViewAll: false,
    ...partial,
  };
}

describe('DataScopeService', () => {
  let service: DataScopeService;
  let prisma: PrismaService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataScopeService,
        {
          provide: PrismaService,
          useValue: {
            employmentRecord: { findMany: jest.fn().mockResolvedValue([]) },
            department: {
              findMany: jest.fn().mockResolvedValue([]),
            },
            user: {
              findMany: jest.fn(),
              findUnique: jest.fn(),
            },
          },
        },
      ],
    }).compile();

    service = module.get<DataScopeService>(DataScopeService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getConfirmationEmployeeFilter', () => {
    const ordinaryHr = () => makeUser({ sysRole: SysRole.hr_user, hrCapabilities: ['confirmation_manage'] });

    it('keeps HR administrator scope without querying company records', async () => {
      expect(await service.getConfirmationEmployeeFilter(makeUser({ sysRole: SysRole.employee, hrCapabilities: ['confirmation_manage'] }))).toEqual({});
      expect(prisma.employmentRecord.findMany).not.toHaveBeenCalled();
    });

    it('allows all companies with the explicit confirmation capability independently of personal employment', async () => {
      jest.spyOn(prisma.employmentRecord, 'findMany').mockResolvedValue([
        { userId: 'user-1', contractSubjectId: 'company-a', company: 'fuede' },
        { userId: 'same-directory', contractSubjectId: 'company-a', company: 'fansibao' },
        { userId: 'same-old-code', contractSubjectId: 'company-b', company: 'fuede' },
        { userId: 'no-directory', contractSubjectId: null, company: 'fuede' },
      ] as never);
      expect(await service.getConfirmationEmployeeFilter(ordinaryHr()))
        .toEqual({});
      expect(prisma.employmentRecord.findMany).not.toHaveBeenCalled();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('keeps confirmation responsibility when the handler or employee changes company', async () => {
      jest.spyOn(prisma.employmentRecord, 'findMany').mockResolvedValue([
        { userId: 'user-1', contractSubjectId: 'company-a' },
        { userId: 'moved-employee', contractSubjectId: 'company-b' },
        { userId: 'moved-employee', contractSubjectId: 'company-a' },
        { userId: 'same-company', contractSubjectId: 'company-a' },
      ] as never);
      expect(await service.getConfirmationEmployeeFilter(ordinaryHr()))
        .toEqual({});
    });

    it.each([{ records: [] }, { records: [
      { userId: 'user-1', contractSubjectId: null, company: 'fuede' },
      { userId: 'user-1', contractSubjectId: 'old-company', company: 'fuede' },
      { userId: 'employee', contractSubjectId: 'old-company', company: 'fuede' },
    ] }])('does not require a personal company directory ID for an authorized HR handler', async ({ records }) => {
      jest.spyOn(prisma.employmentRecord, 'findMany').mockResolvedValue(records as never);
      expect(await service.getConfirmationEmployeeFilter(ordinaryHr())).toEqual({});
      expect(prisma.employmentRecord.findMany).not.toHaveBeenCalled();
    });

    it.each([
      { sysRole: SysRole.hr_user }, { sysRole: SysRole.system_admin },
      { sysRole: SysRole.employee, canViewAll: true, hrCapabilities: [] },
    ])('does not add company authority without the existing confirmation capability boundary: %j', async role => {
      expect(await service.getConfirmationEmployeeFilter(makeUser(role))).toEqual({ id: { in: [] } });
      expect(prisma.employmentRecord.findMany).not.toHaveBeenCalled();
    });
  });

  describe('getSubDeptIds', () => {
    it('应返回包含自身的部门 id 列表', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([
        { id: 'd1', parentId: null },
        { id: 'd2', parentId: 'd1' },
        { id: 'd3', parentId: 'd1' },
        { id: 'd4', parentId: 'd2' },
      ] as any);

      const result = await service.getSubDeptIds('d1');
      expect(result).toContain('d1');
      expect(result).toContain('d2');
      expect(result).toContain('d3');
      expect(result).toContain('d4');
      expect(result).toHaveLength(4);
    });

    it('部门不存在时只返回自身 id', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([
        { id: 'other', parentId: null },
      ] as any);

      const result = await service.getSubDeptIds('missing');
      expect(result).toEqual(['missing']);
    });
  });

  describe('getVisibleEmployeeFilter', () => {
    it('does not turn archive-only access into global performance scope', async () => {
      const viewer = makeUser({ hrCapabilities: ['employee_archive_view'] });
      expect(await service.getVisibleEmployeeFilter(viewer)).toEqual({});
      expect(await service.getVisibleEmployeeFilter(viewer, 'performance')).toEqual({ OR: [{ id: viewer.id }, { directManagerId: viewer.id }] });
    });
    it('system_admin 返回全量过滤条件', async () => {
      const filter = await service.getVisibleEmployeeFilter(makeUser({ sysRole: SysRole.system_admin }));
      expect(filter).toEqual({ OR: [{ id: 'user-1' }, { directManagerId: 'user-1' }] });
    });

    it('canViewAll=true 返回全量过滤条件', async () => {
      const filter = await service.getVisibleEmployeeFilter(makeUser({ sysRole: SysRole.employee, canViewAll: true }));
      expect(filter).toEqual({});
    });

    it('hr 返回全量过滤条件', async () => {
      const filter = await service.getVisibleEmployeeFilter(makeUser({ sysRole: SysRole.hr }));
      expect(filter).toEqual({ OR: [{ id: 'user-1' }, { directManagerId: 'user-1' }] });
    });

    it('遗留 vp 值不授予权限，只按实际审批关系返回部门范围', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([
          { id: 'd1', name: 'Department 1', parentId: null, leaderId: null, approverId: 'vp-1' },
          { id: 'd2', parentId: 'd1' },
          { id: 'd3', parentId: null },
        ] as any);

      const filter = await service.getVisibleEmployeeFilter(makeUser({ sysRole: SysRole.vp, id: 'vp-1' }));
      expect(filter).toEqual({
        OR: [
          { id: 'vp-1' },
          { directManagerId: 'vp-1' },
          { deptId: { in: expect.arrayContaining(['d1', 'd2']) } },
        ],
      });
    });

    it('vp 未担任任何部门审批人时只能看自己', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([] as any);

      const filter = await service.getVisibleEmployeeFilter(makeUser({ sysRole: SysRole.vp, id: 'vp-1' }));
      expect(filter).toEqual({ OR: [{ id: 'vp-1' }, { directManagerId: 'vp-1' }] });
    });

    it('遗留 dept_head 值不授予权限，只按实际负责人关系返回部门范围', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([
          { id: 'd1', parentId: null, leaderId: 'head-1', approverId: null },
          { id: 'd2', parentId: 'd1' },
        ] as any);

      const filter = await service.getVisibleEmployeeFilter(makeUser({ sysRole: SysRole.dept_head, id: 'head-1' }));
      expect(filter).toEqual({
        OR: [
          { id: 'head-1' },
          { directManagerId: 'head-1' },
          { deptId: { in: ['d1', 'd2'] } },
        ],
      });
    });

    it('dept_head 未负责任何部门时只能看自己', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([] as any);

      const filter = await service.getVisibleEmployeeFilter(makeUser({ sysRole: SysRole.dept_head, id: 'head-1' }));
      expect(filter).toEqual({ OR: [{ id: 'head-1' }, { directManagerId: 'head-1' }] });
    });

    it('manager 返回直接下属及自己', async () => {
      const filter = await service.getVisibleEmployeeFilter(makeUser({ sysRole: SysRole.manager, id: 'mgr-1' }));
      expect(filter).toEqual({
        OR: [{ id: 'mgr-1' }, { directManagerId: 'mgr-1' }],
      });
    });

    it('普通 employee 没有业务关系时只能看自己', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([] as any);

      const filter = await service.getVisibleEmployeeFilter(makeUser({ sysRole: SysRole.employee, id: 'emp-1' }));
      expect(filter).toEqual({
        OR: [{ id: 'emp-1' }, { directManagerId: 'emp-1' }],
      });
    });

    it('普通 employee 按直属上级、部门负责人和最终审批人关系合并可见范围', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([
        {
          id: 'led-dept',
          name: '销售部',
          parentId: null,
          leaderId: 'employee-manager',
          approverId: null,
        },
        {
          id: 'approved-dept',
          name: '运营部',
          parentId: null,
          leaderId: 'other-leader',
          approverId: 'employee-manager',
        },
        {
          id: 'child-dept',
          name: '运营一组',
          parentId: 'approved-dept',
          leaderId: null,
          approverId: null,
        },
      ] as any);

      const filter = await service.getVisibleEmployeeFilter(makeUser({
        sysRole: SysRole.employee,
        id: 'employee-manager',
      }));

      expect(filter).toEqual({
        OR: [
          { id: 'employee-manager' },
          { directManagerId: 'employee-manager' },
          { deptId: { in: ['led-dept', 'approved-dept', 'child-dept'] } },
        ],
      });
    });

    it('assessor_only 只能看自己', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([] as any);
      const filter = await service.getVisibleEmployeeFilter(
        makeUser({ sysRole: SysRole.employee, id: 'assessor-1', isAssessorOnly: true }),
      );
      expect(filter).toEqual({ id: 'assessor-1' });
    });
  });

  describe('getAncestorDeptIds', () => {
    it('returns the current department and every ancestor once', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([
        { id: 'd1', parentId: null },
        { id: 'd2', parentId: 'd1' },
        { id: 'd3', parentId: 'd2' },
      ] as any);

      await expect(service.getAncestorDeptIds('d3')).resolves.toEqual(['d3', 'd2', 'd1']);
    });

    it('stops when a department cycle is encountered', async () => {
      jest.spyOn(prisma.department, 'findMany').mockResolvedValue([
        { id: 'd1', parentId: 'd2' },
        { id: 'd2', parentId: 'd1' },
      ] as any);

      await expect(service.getAncestorDeptIds('d1')).resolves.toEqual(['d1', 'd2']);
    });
  });

  describe('getManagerChainIds', () => {
    it('returns the direct manager followed by all higher managers', async () => {
      jest.spyOn(prisma.user, 'findMany').mockResolvedValue([
        { id: 'u1', directManagerId: 'u2' },
        { id: 'u2', directManagerId: 'u3' },
        { id: 'u3', directManagerId: null },
      ] as any);

      await expect(service.getManagerChainIds('u1')).resolves.toEqual(['u2', 'u3']);
    });

    it('stops without returning the viewer when a manager cycle is encountered', async () => {
      jest.spyOn(prisma.user, 'findMany').mockResolvedValue([
        { id: 'u1', directManagerId: 'u2' },
        { id: 'u2', directManagerId: 'u1' },
      ] as any);

      await expect(service.getManagerChainIds('u1')).resolves.toEqual(['u2']);
    });
  });
});
