import { CompanyCode, EmploymentType, SysRole, UserStatus } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import { EmployeeArchivesService } from './employee-archives.service';

// Each archive-edit fixture has one explicit operator; target employee rows remain unchanged.
function withArchiveOperator(db: any) {
  const operator = { id: '20000000-0000-4000-8000-000000000001', name: 'Synthetic operator', sysRole: SysRole.employee,
    hrCapabilities: ['employee_archive_edit', 'employee_contract_manage', 'employee_lifecycle_manage', 'employee_archive_review'],
    authVersion: 0, loginMode: 'formal', status: 'active', accountType: 'employee', accountAccessState: 'enabled', isAssessorOnly: false, archivedAt: null, deletedAt: null };
  db.$transaction ??= jest.fn(async (run: any) => typeof run === 'function' ? run(db) : Promise.all(run));
  db.user ??= {};
  db.user.findUnique ??= jest.fn(async () => null);
  if (db.user.findUnique && !(db.user.findUnique as any).__operatorFixture) {
    const original = db.user.findUnique.getMockImplementation();
    db.user.findUnique.mockImplementation(async (query: any) => query.where.id === operator.id ? operator : original?.(query));
    (db.user.findUnique as any).__operatorFixture = true;
  }
  return db;
}

describe('EmployeeArchivesService', () => {
  it('keeps the original cancelled onboarding reachable while an archive draft blocks reopening', async () => {
    const original = { id: 'original-onboarding' };
    const tx = { employeeDataChangeRequest: { findFirst: jest.fn(async () => original) } };
    const onboarding = { recoverableTalentFirstHire: jest.fn(async () => {
      throw new ConflictException('重新办理前，请先处理档案变更草稿');
    }) };
    const service = new EmployeeArchivesService({} as any, undefined, undefined, undefined, onboarding as any);
    const history = { userId: 'retained-identity', sourceRequestId: original.id,
      issue: '本次应聘已有取消的首次入职申请，请从原申请恢复办理' };
    await expect((service as any).redirectToCancelledFirstHire(tx, history, 'same-application'))
      .rejects.toMatchObject({ response: { message: history.issue, data: { applicationId: original.id } } });
    expect(onboarding.recoverableTalentFirstHire).not.toHaveBeenCalled();
  });

  it('does not redirect to an original request when the explicit source no longer matches', async () => {
    const tx = { employeeDataChangeRequest: { findFirst: jest.fn(async () => null) } };
    const service = new EmployeeArchivesService({} as any);
    let response: any;
    try { await (service as any).redirectToCancelledFirstHire(tx,
      { userId: 'retained-identity', sourceRequestId: 'changed-request', issue: 'Open original' }, 'same-application'); }
    catch (error) { response = error.getResponse(); }
    expect(response.data?.applicationId).toBeUndefined();
    expect(response.message).toContain('原入职申请');
  });
  it.each([null, 'Override'])('D01 compares the persisted same-ID approval snapshot after a directory change (family=%s)', async family => {
    const service = new EmployeeArchivesService({} as any);
    const employment = { positionId: 'position', position: 'Catalog', jobFamily: family, jobFamilyId: null };
    const tx = { position: { findUnique: jest.fn(async () => ({ id: 'position', name: 'Renamed', jobFamily: 'New family' })) } };
    const result = await (service as any).appliedEmployeeReviewData(tx,
      { positionId: 'position', position: 'Catalog', jobFamily: 'Override' },
      { positionId: 'position', position: 'Catalog', jobFamily: 'Historical' }, {}, employment);
    expect(result.jobFamily).toBe(family);
    expect(result.jobFamilyId).toBeNull();
    expect(result.position).toBe('Catalog');
    expect(tx.position.findUnique).not.toHaveBeenCalled();
  });
  it('F09 snapshots the actual base and rejection reason for each submitted revision', () => {
    const service = new EmployeeArchivesService({} as any);
    const baseValue = { employee: { name: 'Before revision' } };
    const revision = (service as any).revisionSnapshot({ recordStatus: 'submitted', requestVersion: 2,
      baseValue, proposedValue: { employee: { name: 'Returned proposal' } }, rejectedReason: 'Revise the name',
      profileReviewStatus: 'rejected', revisionHistory: [] });
    expect(revision).toEqual([expect.objectContaining({ version: 2, baseValue, rejectedReason: 'Revise the name' })]);
  });
  it('F06 includes only whitelisted user events and links direct events by explicit requestId, never by time', async () => {
    const createdAt = new Date('2026-11-14T01:00:00Z');
    const events = [
      { id: 'legacy', entityId: 'employee', action: 'employee_profile_direct_update', createdAt, user: null,
        oldValue: { education: 'Old', phone: '138****0000' }, newValue: { education: 'New', phone: '139****0000' } },
      { id: 'linked', entityId: 'employee', action: 'employee_profile_direct_update', createdAt, user: { id: 'hr', name: 'HR' },
        oldValue: { education: 'New' }, newValue: { education: 'Master', requestId: 'request', requestVersion: 2 } },
    ];
    const db = { employeeDataChangeRequest: { findMany: jest.fn(async () => [{ id: 'request', baseValue: {}, proposedValue: {} }]) },
      auditLog: { findMany: jest.fn(async () => events) } };
    const result = await new EmployeeArchivesService(withArchiveOperator(db) as any).history('employee');
    expect(db.auditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { OR: expect.arrayContaining([
      { entityType: 'user', entityId: 'employee', action: { in: ['archive_resigned_employee', 'restore_employee_archive', 'employee_profile_direct_update', 'resolve_employee_archive_current_issue'] } },
    ]) } }));
    expect(result.archiveEvents).toEqual([events[0]]);
    expect(result.changeHistory[0].events).toEqual([events[1]]);
    expect(result.archiveEvents[0].user).toBeNull();
  });

  it('D01 does not fall back to arbitrary family input when a selected catalog position has no family', () => {
    const service = new EmployeeArchivesService({} as any);
    const proposed = (service as any).employeeCreateProposedValue({ employee: { position: 'Spoofed', jobFamily: 'Spoofed' } },
      { id: 'position', name: 'Catalog', jobFamily: null });
    expect(proposed.employee).toMatchObject({ positionId: 'position', position: 'Catalog', jobFamily: null });
  });

  it.each(['Catalog family', null])('D01 resolves same-ID family overrides on employment submissions (%s)', async family => {
    const user = archiveEditorUser();
    const id = '40000000-0000-4000-8000-000000000001';
    Object.assign(user, { positionId: id });
    Object.assign(user.employmentHistory[0], { positionId: id, jobFamily: 'Historical family' });
    const db = { user: { findUnique: jest.fn(async () => user) },
      employmentRecord: { findMany: jest.fn(async () => []) },
      employeeDataChangeRequest: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'request', ...data })) },
      position: { findUnique: jest.fn(async () => ({ id, name: 'Catalog name', jobFamily: family, isActive: true })) } };
    const result = await new EmployeeArchivesService(withArchiveOperator(db) as any).createEmploymentRecord(user.id, {
      effectiveFrom: new Date('2026-11-14'), company: CompanyCode.fuede, positionId: id, position: 'Override', jobFamily: 'Override',
      changeType: 'transfer', employmentType: EmploymentType.full_time, employeeStatus: UserStatus.active,
    }, hrOperator);
    expect(result.proposedValue).toMatchObject({ employee: { position: 'Catalog name', jobFamily: family } });
  });

  const archiveEditorUser = () => ({
    id: '10000000-0000-4000-8000-000000000001',
    employeeNo: '001',
    name: '员工甲',
    phone: '13800000000',
    deptId: '30000000-0000-4000-8000-000000000001',
    position: '专员',
    entryDate: new Date('2024-01-01T00:00:00.000Z'),
    plannedRegularDate: null,
    actualRegularDate: null,
    leaveDate: null,
    employmentType: EmploymentType.full_time,
    status: UserStatus.active,
    directManagerId: null,
    deletedAt: null,
    employeeProfile: null,
    employmentHistory: [{
      company: CompanyCode.fuede,
      deptId: '30000000-0000-4000-8000-000000000001',
      position: '专员',
      directManagerId: null,
    }],
    employeeContracts: [],
  });

  const hrOperator = {
    id: '20000000-0000-4000-8000-000000000001',
    name: 'HR',
    sysRole: SysRole.employee,
    deptId: null,
    isAssessorOnly: false,
    canViewAll: true,
    hrCapabilities: ['employee_archive_edit', 'employee_contract_manage', 'employee_lifecycle_manage', 'employee_archive_review'],
    authVersion: 0, loginMode: 'formal' as const, status: 'active', accountType: 'employee', accountAccessState: 'enabled',
  };

  it('员工档案的当前所属公司来自有效任职记录而不是部门元数据', async () => {
    const archive = {
      id: 'user-1',
      name: '员工甲',
      dept: { id: 'dept-1', name: '项目一部', fullPath: '项目中心 / 项目一部', company: CompanyCode.fuede },
      directManager: null,
      employeeProfile: null,
      employmentHistory: [{
        id: 'employment-current',
        company: CompanyCode.beijing_fuede,
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        effectiveTo: null,
        dept: { id: 'dept-1', name: '项目一部', fullPath: '项目中心 / 项目一部' },
        directManager: null,
      }],
      externalIdentityBindings: [],
      employeeContracts: [],
    };
    const resignationReview = {
      id: '50000000-0000-4000-8000-000000000099',
      sourceType: 'manual_employment_change',
      profileReviewStatus: 'pending',
      proposedValue: { employee: { changeType: 'resignation' } },
      createdBy: { id: 'hr-1', name: 'HR管理员', sysRole: SysRole.hr },
      profileReviewedBy: null,
    };
    const findLatestResignationReview = jest.fn().mockResolvedValue(resignationReview);
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(archive) },
      employeeDataChangeRequest: { findFirst: findLatestResignationReview },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    const result = await service.findOne('user-1');

    expect(result.currentEmployment).toEqual(expect.objectContaining({
      id: 'employment-current',
      company: CompanyCode.beijing_fuede,
    }));
    expect(result.latestResignationReview).toEqual(resignationReview);
    expect(findLatestResignationReview).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: 'user-1',
        sourceType: 'manual_employment_change',
        proposedValue: { path: ['employee', 'changeType'], equals: 'resignation' },
      }),
      orderBy: { createdAt: 'desc' },
    }));
  });

  it('旧版档案入口复用直接提交规则且只转交明确提供的字段', async () => {
    const service = new EmployeeArchivesService({} as any);
    const submit = jest.spyOn(service as any, 'submitArchiveChange').mockResolvedValue({
      request: null, directApplied: ['手机号'], reviewOutcome: 'not_required',
    });
    const result = await service.upsertProfile('employee', { phone: '13900000000' }, hrOperator);
    expect(result).toMatchObject({ reviewOutcome: 'not_required' });
    expect(submit).toHaveBeenCalledWith('employee', {
      employee: { phone: '13900000000' }, profile: { phone: '13900000000' },
    }, hrOperator, false);
  });

  it('旧版档案入口仅传性别时不清空手机号', async () => {
    const service = new EmployeeArchivesService({} as any);
    const submit = jest.spyOn(service as any, 'submitArchiveChange').mockResolvedValue({
      request: null, directApplied: ['性别'], reviewOutcome: 'not_required',
    });
    await service.upsertProfile('employee', { gender: '女' }, hrOperator);
    expect(submit).toHaveBeenCalledWith('employee', { employee: {}, profile: { gender: '女' } }, hrOperator, false);
  });
  it('新增任职记录只生成基础档案待审核版本', async () => {
    const user = {
      id: '10000000-0000-4000-8000-000000000001', employeeNo: '001', name: '李宏',
      phone: null, deptId: null, position: null, entryDate: new Date('2001-01-01T00:00:00.000Z'),
      plannedRegularDate: null, actualRegularDate: null, leaveDate: null, employmentType: 'full_time',
      status: 'active', directManagerId: null, deletedAt: null, employeeProfile: null, employmentHistory: [],
    };
    const reviewCreate = jest.fn().mockResolvedValue({ id: 'employment-review', profileReviewStatus: 'pending' });
    const employmentCreate = jest.fn();
    const userUpdate = jest.fn();
    const prisma = {
      position: { findUnique: jest.fn().mockResolvedValue({ id: '40000000-0000-4000-8000-000000000001', name: '董事长', jobFamily: '管理', isActive: true }) },
      personnelReferenceData: { findMany: jest.fn(async () => [{ id: '60000000-0000-4000-8000-000000000003', kind: 'work_location', name: '杭州', isActive: true }]) },
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      employmentRecord: { findMany: jest.fn().mockResolvedValue([]), create: employmentCreate },
      employeeDataChangeRequest: { findFirst: jest.fn().mockResolvedValue(null), create: reviewCreate },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);
    const operator = {
      ...hrOperator,
    };

    const result = await service.createEmploymentRecord(user.id, {
      effectiveFrom: new Date('2026-01-01T00:00:00.000Z'), effectiveTo: null, company: CompanyCode.fuede,
      deptId: '30000000-0000-4000-8000-000000000001', positionId: '40000000-0000-4000-8000-000000000001', position: '董事长', jobGrade: null,
      jobFamily: '管理', directManagerId: null, workLocationId: '60000000-0000-4000-8000-000000000003', workLocation: '杭州',
      employmentType: EmploymentType.full_time, employeeStatus: UserStatus.active,
      entryDate: new Date('2001-01-01T00:00:00.000Z'), plannedRegularDate: null, actualRegularDate: null,
      leaveDate: null, probationMonths: null, changeType: 'hire', reason: '花名册初始化',
      sourceType: 'manual', sourceBatchId: null,
    }, operator);

    expect(result).toEqual(expect.objectContaining({ id: 'employment-review', profileReviewStatus: 'pending' }));
    expect(reviewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: user.id, sourceType: 'manual_employment_change', profileReviewStatus: 'pending',
        performanceReviewStatus: 'not_required',
        proposedValue: expect.objectContaining({
          employee: expect.objectContaining({
            deptId: '30000000-0000-4000-8000-000000000001',
            position: '董事长',
            managerId: null,
          }),
        }),
      }),
      include: {
        createdBy: { select: { id: true, name: true, sysRole: true } },
        profileReviewedBy: { select: { id: true, name: true } },
      },
    });
    expect(employmentCreate).not.toHaveBeenCalled();
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('同一员工已有任职变更待审核时不重复生成申请', async () => {
    const user = {
      ...archiveEditorUser(),
      employmentHistory: [],
    };
    const reviewCreate = jest.fn();
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      employmentRecord: { findMany: jest.fn().mockResolvedValue([]) },
      employeeDataChangeRequest: {
        findFirst: jest.fn().mockResolvedValue({ id: 'existing-employment-review' }),
        create: reviewCreate,
      },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    await expect(service.createEmploymentRecord(user.id, {
      effectiveFrom: new Date('2026-01-01T00:00:00.000Z'), effectiveTo: null, company: CompanyCode.fuede,
      deptId: '30000000-0000-4000-8000-000000000001', position: '项目专员', jobGrade: null,
      jobFamily: '项目', directManagerId: null, workLocation: '杭州',
      employmentType: EmploymentType.full_time, employeeStatus: UserStatus.active,
      entryDate: new Date('2024-01-01T00:00:00.000Z'), plannedRegularDate: null, actualRegularDate: null,
      leaveDate: null, probationMonths: null, changeType: 'transfer', reason: '调岗',
      sourceType: 'manual', sourceBatchId: null,
    }, hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '该员工已有任职变更审核中，请先处理现有申请' }),
    });
    expect(reviewCreate).not.toHaveBeenCalled();
  });

  it('任职区间重叠时生成提醒但仍允许提交审核', async () => {
    const user = {
      id: '10000000-0000-4000-8000-000000000001',
      employeeNo: '001',
      name: '员工一',
      phone: null,
      deptId: null,
      positionId: null,
      position: null,
      entryDate: new Date('2025-01-01T00:00:00.000Z'),
      plannedRegularDate: null,
      actualRegularDate: null,
      leaveDate: null,
      employmentType: EmploymentType.full_time,
      status: UserStatus.active,
      directManagerId: null,
      deletedAt: null,
      employeeProfile: null,
      employmentHistory: [],
    };
    const reviewCreate = jest.fn().mockResolvedValue({ id: 'employment-review', profileReviewStatus: 'pending' });
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      employmentRecord: {
        findMany: jest.fn().mockResolvedValue([{
          id: 'existing-employment',
          effectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
          effectiveTo: null,
        }]),
      },
      employeeDataChangeRequest: { findFirst: jest.fn().mockResolvedValue(null), create: reviewCreate },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);
    const operator = hrOperator;

    await expect(service.createEmploymentRecord(user.id, {
      effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
      effectiveTo: null,
      company: CompanyCode.fuede,
      employmentType: EmploymentType.full_time,
      employeeStatus: UserStatus.active,
      changeType: 'data_correction',
    }, operator)).resolves.toMatchObject({ id: 'employment-review' });

    expect(reviewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        validationWarnings: ['与 1 条已有任职记录时间重叠，仅作提醒，不影响提交和审核'],
      }),
      include: {
        createdBy: { select: { id: true, name: true, sysRole: true } },
        profileReviewedBy: { select: { id: true, name: true } },
      },
    });
  });

  it('绑定和停用钉钉只改变身份状态，不改员工组织任职', async () => {
    const user = {
      id: '10000000-0000-4000-8000-000000000001',
      employeeNo: '001',
      deptId: 'dept-1',
      position: '项目经理',
      deletedAt: null, archivedAt: null, accountType: 'employee', sysRole: SysRole.employee,
    };
    const binding = {
      id: 'binding-1',
      provider: 'dingtalk',
      userId: user.id,
      externalUserId: 'ding-user-1',
      externalUnionId: 'ding-union-1',
      status: 'enabled',
      endedAt: null,
    };
    const actor = { id: '20000000-0000-4000-8000-000000000001', accountType: 'employee', status: 'active', accountAccessState: 'enabled', authVersion: 0, sysRole: SysRole.employee, hrCapabilities: ['employee_account_manage'] };
    const tx = {
      $queryRaw: jest.fn(),
      externalIdentityBinding: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: any) => ({ ...binding, ...data })),
        update: jest.fn(async ({ data }: any) => ({ ...binding, ...data })),
      },
      user: {
        findUnique: jest.fn(async ({ where }: any) => where.id === actor.id ? actor : user),
        update: jest.fn(async ({ data }: any) => ({ ...user, ...data })),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      externalIdentityBinding: { findFirst: jest.fn().mockResolvedValue(binding) },
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const service = new EmployeeArchivesService(prisma as any);
    const operator = {
      id: '20000000-0000-4000-8000-000000000001',
      name: 'HR',
      sysRole: SysRole.employee, loginMode: 'formal' as const, authVersion: 0, hrCapabilities: ['employee_account_manage'],
      deptId: null,
      isAssessorOnly: false,
      canViewAll: true,
    };

    await service.bindDingtalkIdentity(user.id, {
      externalUserId: 'ding-user-1',
      externalUnionId: 'ding-union-1',
    }, operator);
    await expect(service.setDingtalkIdentityEnabled(user.id, false, '暂停登录', operator)).rejects.toThrow('账号使用管理');

    expect(tx.externalIdentityBinding.create).toHaveBeenCalledTimes(1);
    expect(tx.externalIdentityBinding.update).not.toHaveBeenCalled();
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: user.id },
      data: { dingtalkId: 'ding-user-1', dingtalkUnionId: 'ding-union-1' },
    });
    expect(tx.user.update).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deptId: expect.anything() }),
    }));
  });

  it('合同图片超过 5 张时拒绝提交档案审核', async () => {
    const prisma = {
      $transaction: jest.fn(async callback => callback(prisma)),
      user: { findUnique: jest.fn().mockResolvedValue(archiveEditorUser()) },
      employeeDataChangeRequest: { findFirst: jest.fn(), create: jest.fn() },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);
    const images = Array.from({ length: 6 }, (_, index) => ({
      name: `合同-${index + 1}.jpg`,
      url: `/storage/download?key=image-${index + 1}`,
      size: 1024,
      mimeType: 'image/jpeg',
    }));

    await expect(service.submitDraft(archiveEditorUser().id, {
      baseVersion: (service as any).archiveVersion(archiveEditorUser()),
      employee: {},
      profile: {},
      contracts: [{ contractType: 'contract', images, attachments: [] }],
    }, hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '每份合同最多上传 5 张图片' }),
    });
    expect(prisma.employeeDataChangeRequest.create).not.toHaveBeenCalled();
  });

  it('合同图片或附件超过单文件限制时拒绝提交档案审核', async () => {
    const prisma = {
      $transaction: jest.fn(async callback => callback(prisma)),
      user: { findUnique: jest.fn().mockResolvedValue(archiveEditorUser()) },
      employeeDataChangeRequest: { findFirst: jest.fn(), create: jest.fn() },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    await expect(service.submitDraft(archiveEditorUser().id, {
      baseVersion: (service as any).archiveVersion(archiveEditorUser()),
      employee: {},
      profile: {},
      contracts: [{
        contractType: 'contract',
        images: [{ name: '合同.jpg', url: '/storage/download?key=image', size: 2 * 1024 * 1024 + 1, mimeType: 'image/jpeg' }],
        attachments: [],
      }],
    }, hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '合同图片单张不能超过 2MB' }),
    });

    await expect(service.submitDraft(archiveEditorUser().id, {
      baseVersion: (service as any).archiveVersion(archiveEditorUser()),
      employee: {},
      profile: {},
      contracts: [{
        contractType: 'contract',
        images: [],
        attachments: [{ name: '合同.pdf', url: '/storage/download?key=attachment', size: 10 * 1024 * 1024 + 1, mimeType: 'application/pdf' }],
      }],
    }, hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '合同附件单个不能超过 10MB' }),
    });
  });

  it('档案内容未变化时不因日期格式和合同系统字段生成审核', async () => {
    const user = {
      ...archiveEditorUser(),
      positionId: null,
      employeeProfile: {
        id: 'profile-1',
        userId: archiveEditorUser().id,
        phone: '13800000000',
        gender: '女',
        birthDate: new Date('1990-05-20T00:00:00.000Z'),
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-08-01T00:00:00.000Z'),
      },
      employeeContracts: [{
        id: 'contract-1',
        userId: archiveEditorUser().id,
        contractType: 'contract',
        sequence: 0,
        name: '劳动合同',
        signingCompany: '孚德',
        signedAt: new Date('2024-01-01T00:00:00.000Z'),
        effectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
        expiresAt: new Date('2026-12-31T00:00:00.000Z'),
        termType: '固定期限',
        originalCompany: null,
        newCompany: null,
        confidentialityAgreement: null,
        nonCompeteAgreement: null,
        portraitAgreement: null,
        images: [],
        attachments: [],
        isActive: true,
        endedAt: null,
        sourceBatchId: null,
        createdById: hrOperator.id,
        createdAt: new Date('2024-01-01T00:00:00.000Z'),
        updatedAt: new Date('2024-01-01T00:00:00.000Z'),
      }],
    };
    const create = jest.fn();
    const update = jest.fn();
    const prisma = {
      $transaction: jest.fn(async callback => callback(prisma)),
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      employeeDataChangeRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        create,
        update,
      },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    await expect(service.submitDraft(user.id, {
      baseVersion: (service as any).archiveVersion(user),
      employee: {
        employeeNo: '001',
        name: '员工甲',
        phone: '13800000000',
        company: CompanyCode.fuede,
        deptId: user.deptId,
        positionId: null,
        position: '专员',
        jobGrade: null,
        jobFamily: null,
        managerId: null,
        workLocation: null,
        employmentType: EmploymentType.full_time,
        employeeStatus: UserStatus.active,
        entryDate: '2024-01-01',
        plannedRegularDate: null,
        actualRegularDate: null,
        leaveDate: null,
        probationMonths: null,
      },
      profile: {
        phone: '13800000000',
        gender: '女',
        birthDate: '1990-05-20',
        idNumber: '',
        bankAccount: '',
      },
      contracts: [{
        id: 'contract-1',
        contractType: 'contract',
        sequence: 0,
        name: '劳动合同',
        signingCompany: '孚德',
        signedAt: '2024-01-01',
        effectiveFrom: '2024-01-01',
        expiresAt: '2026-12-31',
        termType: '固定期限',
        originalCompany: null,
        newCompany: null,
        confidentialityAgreement: null,
        nonCompeteAgreement: null,
        portraitAgreement: null,
        images: [],
        attachments: [],
      }],
      performance: { managerId: null },
    }, hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '未检测到实际变更，无需提交' }),
    });
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('绩效关系草稿不标记基础档案变更', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'performance-only-review' });
    const prisma = {
      auditLog: { create: jest.fn() },
      $transaction: jest.fn(async callback => callback(prisma)),
      user: { findUnique: jest.fn().mockResolvedValue(archiveEditorUser()) },
      employeeDataChangeRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        create,
      },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    await service.saveArchiveDraft(archiveEditorUser().id, {
      baseVersion: (service as any).archiveVersion(archiveEditorUser()),
      employee: {},
      profile: {},
      performance: { managerId: 'manager-new' },
    }, hrOperator);

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        profileReviewStatus: 'not_required',
        performanceReviewStatus: 'pending',
      }),
    });
  });

  it('合法合同材料保存在草稿且不提前修改正式合同', async () => {
    const reviewCreate = jest.fn().mockResolvedValue({ id: 'archive-review', profileReviewStatus: 'pending' });
    const contractUpdate = jest.fn();
    const prisma = {
      auditLog: { create: jest.fn() },
      $transaction: jest.fn(async callback => callback(prisma)),
      user: { findUnique: jest.fn().mockResolvedValue(archiveEditorUser()) },
      employeeDataChangeRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: reviewCreate,
      },
      employeeContract: { update: contractUpdate },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);
    const images = [{
      name: '合同.jpg',
      url: '/storage/download?key=employee-contracts%2Fimages%2F2026%2F08%2F28%2Fimage.jpg',
      size: 2048,
      mimeType: 'image/jpeg',
    }];
    const attachments = [{
      name: '合同.pdf',
      url: '/storage/download?key=employee-contracts%2Fattachments%2F2026%2F08%2F28%2Fattachment.pdf',
      size: 4096,
      mimeType: 'application/pdf',
    }];

    await service.saveArchiveDraft(archiveEditorUser().id, {
      baseVersion: (service as any).archiveVersion(archiveEditorUser()),
      employee: {},
      profile: {},
      contracts: [{ contractType: '劳动合同', images, attachments }],
    }, hrOperator);

    expect(reviewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        proposedValue: expect.objectContaining({
          contracts: [expect.objectContaining({ images, attachments })],
        }),
      }),
    });
    expect(contractUpdate).not.toHaveBeenCalled();
  });

  it('通用上传目录的文件不能伪装成合同私有材料', async () => {
    const reviewCreate = jest.fn();
    const prisma = {
      $transaction: jest.fn(async callback => callback(prisma)),
      user: { findUnique: jest.fn().mockResolvedValue(archiveEditorUser()) },
      employeeDataChangeRequest: { findFirst: jest.fn(), create: reviewCreate },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    await expect(service.submitDraft(archiveEditorUser().id, {
      baseVersion: (service as any).archiveVersion(archiveEditorUser()),
      employee: {},
      profile: {},
      contracts: [{
        contractType: 'contract',
        images: [{
          name: '合同.jpg',
          url: '/storage/download?key=uploads%2F2026%2F08%2F28%2Ffake.jpg',
          size: 1024,
          mimeType: 'image/jpeg',
        }],
        attachments: [],
      }],
    }, hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '合同材料必须通过系统合同专用入口安全上传' }),
    });
    expect(reviewCreate).not.toHaveBeenCalled();
  });

  it('批量归属部门为每名员工创建变更并委托同事务生效', async () => {
    const users = [archiveEditorUser(), {
      ...archiveEditorUser(),
      id: '10000000-0000-4000-8000-000000000002',
      employeeNo: '002',
      name: '员工乙',
      deptId: null,
      employmentHistory: [{
        company: CompanyCode.fuede,
        deptId: null,
        position: '专员',
        directManagerId: null,
      }],
    }];
    const reviewCreate = jest.fn(async ({ data }: any) => ({ id: `review-${data.userId}`, ...data }));
    const userUpdate = jest.fn();
    const tx = {
      department: {
        findUnique: jest.fn().mockResolvedValue({
          id: '40000000-0000-4000-8000-000000000001', isActive: true,
        }),
      },
      user: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(users.find((user) => user.id === where.id) ?? null)),
        findMany: jest.fn().mockResolvedValue(users.map((user) => ({ id: user.id, deptId: user.deptId }))),
        update: userUpdate,
      },
      employeeDataChangeRequest: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: reviewCreate,
      },
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    };
    const reviews = { applyArchiveChange: jest.fn(async () => ({})) };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any, undefined, undefined, undefined, undefined, reviews as any);

    const result = await service.submitDepartmentAssignments(
      users.map((user) => user.id),
      '40000000-0000-4000-8000-000000000001',
      hrOperator,
    );

    expect(result).toEqual({ submitted: 2, reviewOutcome: 'not_required' });
    expect(reviewCreate).toHaveBeenCalledTimes(2);
    expect(reviewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: users[1].id,
        proposedValue: expect.objectContaining({
          employee: expect.objectContaining({ deptId: '40000000-0000-4000-8000-000000000001' }),
        }),
      }),
    });
    expect(reviews.applyArchiveChange).toHaveBeenCalledTimes(2);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('批量归属预检发现员工不存在时不生成部分审核单', async () => {
    const reviewCreate = jest.fn();
    const tx = {
      department: { findUnique: jest.fn().mockResolvedValue({ id: 'dept-target', isActive: true }) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: 'employee-1', deptId: null }]) },
      employeeDataChangeRequest: { findMany: jest.fn(), create: reviewCreate },
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    await expect(service.submitDepartmentAssignments(
      ['employee-1', 'employee-missing'],
      'dept-target',
      hrOperator,
    )).rejects.toMatchObject({
      response: expect.objectContaining({ message: '部分员工不存在或已停用，请刷新后重试' }),
    });
    expect(reviewCreate).not.toHaveBeenCalled();
  });

  it('批量归属遇到已有档案待审时整批拒绝且不覆盖原草稿', async () => {
    const reviewCreate = jest.fn();
    const reviewUpdate = jest.fn();
    const tx = {
      department: { findUnique: jest.fn().mockResolvedValue({ id: 'dept-target', isActive: true }) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'employee-1', deptId: null },
          { id: 'employee-2', deptId: null },
        ]),
      },
      employeeDataChangeRequest: {
        findMany: jest.fn().mockResolvedValue([{ userId: 'employee-2', employeeName: '员工乙' }]),
        create: reviewCreate,
        update: reviewUpdate,
      },
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    await expect(service.submitDepartmentAssignments(
      ['employee-1', 'employee-2'],
      'dept-target',
      hrOperator,
    )).rejects.toMatchObject({
      response: expect.objectContaining({ message: expect.stringContaining('员工乙已有档案变更待审') }),
    });
    expect(reviewCreate).not.toHaveBeenCalled();
    expect(reviewUpdate).not.toHaveBeenCalled();
  });

  it('批量归属的全部审核单在同一事务中创建', async () => {
    const users = [archiveEditorUser(), {
      ...archiveEditorUser(),
      id: '10000000-0000-4000-8000-000000000002',
      employeeNo: '002',
      name: '员工乙',
      deptId: null,
    }];
    const reviewCreate = jest.fn()
      .mockResolvedValueOnce({ id: 'review-1' })
      .mockRejectedValueOnce(new Error('第二张审核单创建失败'));
    const tx = {
      department: { findUnique: jest.fn().mockResolvedValue({ id: 'dept-target', isActive: true }) },
      user: {
        findMany: jest.fn().mockResolvedValue(users.map((user) => ({ id: user.id, deptId: user.deptId }))),
        findUnique: jest.fn(({ where }: any) => Promise.resolve(users.find((user) => user.id === where.id) ?? null)),
      },
      employeeDataChangeRequest: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: reviewCreate,
      },
    };
    const transaction = jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx)));
    const applyArchiveChange = jest.fn().mockResolvedValue({ id: 'review-1', appliedAt: new Date() });
    const service = new EmployeeArchivesService(
      { ...tx, $transaction: transaction } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      { applyArchiveChange } as any,
    );

    await expect(service.submitDepartmentAssignments(
      users.map((user) => user.id),
      'dept-target',
      hrOperator,
    )).rejects.toThrow('第二张审核单创建失败');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(reviewCreate).toHaveBeenCalledTimes(2);
    expect(applyArchiveChange).toHaveBeenCalledWith(tx, 'review-1', hrOperator);
  });

  it('手工新增员工只创建待审核申请，审核前不创建正式账号', async () => {
    const userCreate = jest.fn();
    const tx = {
      $executeRaw: jest.fn(),
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: userCreate,
      },
      department: {
        findUnique: jest.fn().mockResolvedValue({ id: '30000000-0000-4000-8000-000000000001', isActive: true }),
      },
      position: {
        findUnique: jest.fn().mockResolvedValue({
          id: '40000000-0000-4000-8000-000000000001', name: '人事专员', jobFamily: '人力资源', isActive: true,
        }),
      },
      employmentRecord: { findMany: jest.fn().mockResolvedValue([]) },
      employeeDataChangeRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: '50000000-0000-4000-8000-000000000001',
          userId: null,
          employeeName: '新员工',
          profileReviewStatus: 'pending',
          performanceReviewStatus: 'not_required',
        }),
        update: jest.fn().mockResolvedValue({
          id: '50000000-0000-4000-8000-000000000001',
          userId: null,
          employeeNo: '901',
          employeeName: '新员工',
          profileReviewStatus: 'pending',
          performanceReviewStatus: 'not_required',
        }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    };
    const numberService = { reserveNext: jest.fn().mockResolvedValue('901') };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any, undefined, numberService as any);

    const ordinaryHire = {
      positionId: '40000000-0000-4000-8000-000000000001',
      name: '新员工',
      phone: '13800000901',
      company: CompanyCode.fuede,
      deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: new Date('2026-09-10T00:00:00.000Z'),
      effectiveFrom: new Date('2026-09-10T00:00:00.000Z'),
      employmentType: EmploymentType.full_time,
      employeeStatus: UserStatus.probation,
    };
    await expect(service.createEmployee({ ...ordinaryHire, effectiveFrom: new Date('2026-09-12') }, hrOperator))
      .rejects.toThrow(/拟到岗日期/);
    expect(numberService.reserveNext).not.toHaveBeenCalled();
    await expect(service.createEmployee(ordinaryHire, hrOperator)).resolves.toMatchObject({
      userId: null,
      profileReviewStatus: 'pending',
    });

    expect(tx.employeeDataChangeRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: null,
        employeeNo: null,
        employeeName: '新员工',
        sourceType: 'manual_employee_create',
        proposedValue: expect.objectContaining({
          employee: expect.objectContaining({
            positionId: '40000000-0000-4000-8000-000000000001',
            position: '人事专员',
            jobFamily: '人力资源',
          }),
        }),
      }),
    });
    expect(numberService.reserveNext).toHaveBeenCalledWith(tx, '50000000-0000-4000-8000-000000000001');
    expect(userCreate).not.toHaveBeenCalled();
  });

  it('手工新增员工提交时保留完整档案和合同材料', async () => {
    const requestId = '50000000-0000-4000-8000-000000000009';
    const requestCreate = jest.fn().mockResolvedValue({ id: requestId });
    const requestUpdate = jest.fn().mockImplementation(({ data }: any) => Promise.resolve({
      id: requestId,
      employeeNo: data.employeeNo,
      proposedValue: data.proposedValue,
    }));
    const tx = {
      $executeRaw: jest.fn(),
      personnelReferenceData: { findMany: jest.fn(async ({ where }) => [
        { id: '60000000-0000-4000-8000-000000000001', kind: 'job_grade', name: 'P3', isActive: true }, { id: '60000000-0000-4000-8000-000000000003', kind: 'work_location', name: '杭州', isActive: true }, { id: '60000000-0000-4000-8000-000000000002', kind: 'education', name: '本科', isActive: true },
      ].filter(option => where.id.in.includes(option.id))) },
      department: { findUnique: jest.fn().mockResolvedValue({ id: 'dept-1', isActive: true }) },
      position: { findUnique: jest.fn().mockResolvedValue({ id: 'position-1', name: 'HRBP', jobFamily: '人力资源', isActive: true }) },
      employeeDataChangeRequest: { findFirst: jest.fn().mockResolvedValue(null), create: requestCreate, update: requestUpdate },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const numberService = { reserveNext: jest.fn().mockResolvedValue('903') };
    const config = { get: jest.fn().mockReturnValue('test-employee-archive-secret') };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any, config as any, numberService as any);

    await service.createEmployee({
      positionId: '40000000-0000-4000-8000-000000000001',
      name: '完整员工',
      phone: '13800000903',
      company: CompanyCode.fuede,
      deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: new Date('2026-09-18T00:00:00.000Z'),
      effectiveFrom: new Date('2026-09-18T00:00:00.000Z'),
      employmentType: EmploymentType.full_time,
      employeeStatus: UserStatus.probation,
      employee: { jobGradeId: '60000000-0000-4000-8000-000000000001', jobGrade: 'P3', workLocationId: '60000000-0000-4000-8000-000000000003', workLocation: '杭州', probationMonths: 3 },
      profile: { educationId: '60000000-0000-4000-8000-000000000002', education: '本科', bankAccount: '6222000000000000' },
      contracts: [{
        contractType: 'contract',
        name: '劳动合同',
        images: [{
          name: 'contract.jpg',
          url: '/storage/download?key=employee-contracts/images/contract.jpg',
          size: 1024,
          mimeType: 'image/jpeg',
        }],
      }],
      performance: { managerId: '20000000-0000-4000-8000-000000000002' },
    }, hrOperator);

    expect(requestCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        proposedValue: expect.objectContaining({
          employee: expect.objectContaining({
            position: 'HRBP',
            jobFamily: '人力资源',
            jobGrade: 'P3',
            workLocation: '杭州',
            probationMonths: 3,
          }),
          profile: expect.objectContaining({
            education: '本科',
            bankAccountEncrypted: expect.anything(),
            bankAccountFingerprint: expect.any(String),
          }),
          contracts: [expect.objectContaining({
            contractType: 'contract',
            name: '劳动合同',
            images: [expect.objectContaining({ name: 'contract.jpg' })],
          })],
          performance: { managerId: '20000000-0000-4000-8000-000000000002' },
        }),
      }),
    });
  });

  it('相同姓名不会被当作重复员工拦截', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'request-2' });
    const update = jest.fn().mockResolvedValue({ id: 'request-2', employeeNo: '902', employeeName: '新员工' });
    const tx = {
      department: {
        findUnique: jest.fn().mockResolvedValue({ id: '30000000-0000-4000-8000-000000000001', isActive: true }),
      },
      position: { findUnique: jest.fn().mockResolvedValue({ id: '40000000-0000-4000-8000-000000000001', name: 'Test position', jobFamily: null, isActive: true }) },
      employeeDataChangeRequest: {
        create, update,
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const numberService = { reserveNext: jest.fn().mockResolvedValue('902') };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any, undefined, numberService as any);

    await expect(service.createEmployee({
      positionId: '40000000-0000-4000-8000-000000000001',
      name: '新员工',
      company: CompanyCode.fuede,
      deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: new Date('2026-09-10T00:00:00.000Z'),
      effectiveFrom: new Date('2026-09-10T00:00:00.000Z'),
      employmentType: EmploymentType.full_time,
      employeeStatus: UserStatus.probation,
    }, hrOperator)).resolves.toMatchObject({ employeeNo: '902', employeeName: '新员工' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(numberService.reserveNext).toHaveBeenCalledWith(tx, 'request-2');
  });

  it('新增员工草稿保留完整档案和填写进度且不生成工号', async () => {
    const create = jest.fn().mockResolvedValue({
      id: 'draft-create-1',
      employeeNo: null,
      recordStatus: 'draft',
    });
    const prisma = {
      employeeDataChangeRequest: { create },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(async (callback: (client: any) => unknown) => callback({
        user: { findUnique: jest.fn(async () => ({ ...hrOperator, archivedAt: null, deletedAt: null })) },
        employeeDataChangeRequest: { create },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
      })),
    };
    const numberService = { reserveNext: jest.fn() };
    const config = { get: jest.fn().mockReturnValue('test-employee-archive-secret') };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any, config as any, numberService as any);

    await service.saveEmployeeCreateDraft({
      name: '草稿员工',
      company: CompanyCode.fuede,
      deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: new Date('2026-09-18T00:00:00.000Z'),
      effectiveFrom: new Date('2026-09-18T00:00:00.000Z'),
      employmentType: EmploymentType.full_time,
      employeeStatus: UserStatus.probation,
      employee: {
        jobGrade: 'P2',
        jobFamily: '人力资源',
        workLocation: '杭州',
        probationMonths: 3,
        plannedRegularDate: '2026-12-18',
      },
      profile: {
        gender: '女',
        education: '本科',
        idNumber: '330100199001011234',
        bankAccount: '6222000000000000',
      },
      contracts: [{
        contractType: 'contract',
        name: '劳动合同',
        images: [{
          name: 'contract.jpg',
          url: '/storage/download?key=employee-contracts/images/contract.jpg',
          size: 1024,
          mimeType: 'image/jpeg',
        }],
      }],
      performance: { managerId: '20000000-0000-4000-8000-000000000002' },
      draftStep: 4,
      completedSteps: [0, 1, 2, 3],
      saveMode: 'auto',
    } as any, hrOperator);

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        employeeNo: null,
        recordStatus: 'draft',
        proposedValue: expect.objectContaining({
          employee: expect.objectContaining({
            jobGrade: 'P2',
            jobFamily: '人力资源',
            workLocation: '杭州',
            probationMonths: 3,
            plannedRegularDate: '2026-12-18',
          }),
          profile: expect.objectContaining({
            gender: '女',
            education: '本科',
            idNumberEncrypted: expect.anything(),
            idNumberFingerprint: expect.any(String),
            bankAccountEncrypted: expect.anything(),
            bankAccountFingerprint: expect.any(String),
          }),
          contracts: [expect.objectContaining({ contractType: 'contract', name: '劳动合同' })],
          performance: { managerId: '20000000-0000-4000-8000-000000000002' },
          draftMeta: { currentStep: 4, completedSteps: [0, 1, 2, 3], layoutVersion: 1 },
        }),
      }),
    });
    expect(numberService.reserveNext).not.toHaveBeenCalled();
  });

  it('续填新增员工草稿时空白敏感字段保留已加密内容', async () => {
    const updatedAt = new Date('2026-11-01T00:00:00Z');
    const update = jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'draft-create-1', ...data }));
    const findFirst = jest.fn().mockResolvedValue({
      id: 'draft-create-1',
      requestVersion: 3,
      updatedAt,
      proposedValue: {
        employee: { name: '草稿员工' },
        profile: {
          idNumberEncrypted: 'encrypted-id-number',
          idNumberFingerprint: 'id-number-fingerprint',
          bankAccountEncrypted: 'encrypted-bank-account',
          bankAccountFingerprint: 'bank-account-fingerprint',
        },
      },
    });
    const tx = {
      employeeDataChangeRequest: { findFirst, update },
      auditLog: { create: jest.fn() },
    };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any);

    await service.saveEmployeeCreateDraft({
      draftId: 'draft-create-1',
      expectedVersion: 3,
      name: '草稿员工',
      profile: { educationId: '60000000-0000-4000-8000-000000000002', education: '本科', idNumber: '', bankAccount: '' },
      draftStep: 3,
      completedSteps: [0, 1, 2],
      saveMode: 'auto',
    } as any, hrOperator);

    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ id: true, proposedValue: true, requestVersion: true }),
    }));
    expect(update).toHaveBeenCalledWith({
      where: {
        id: 'draft-create-1',
        sourceType: 'manual_employee_create',
        OR: [{ recordStatus: 'draft' }, { profileReviewStatus: 'rejected' }],
        archivedAt: null,
        requestVersion: 3,
        updatedAt,
      },
      data: expect.objectContaining({
        requestVersion: { increment: 1 },
        proposedValue: expect.objectContaining({
          profile: expect.objectContaining({
            education: '本科',
            idNumberEncrypted: 'encrypted-id-number',
            idNumberFingerprint: 'id-number-fingerprint',
            bankAccountEncrypted: 'encrypted-bank-account',
            bankAccountFingerprint: 'bank-account-fingerprint',
          }),
        }),
      }),
    });
  });

  it('由草稿提交新增员工时空白敏感字段仍保留已加密内容', async () => {
    const updatedAt = new Date('2026-11-01T00:00:00Z');
    const findFirst = jest.fn()
      .mockResolvedValueOnce({
        id: 'draft-create-1',
        requestVersion: 4,
        updatedAt,
        proposedValue: {
          profile: {
            idNumberEncrypted: 'encrypted-id-number',
            idNumberFingerprint: 'id-number-fingerprint',
            bankAccountEncrypted: 'encrypted-bank-account',
            bankAccountFingerprint: 'bank-account-fingerprint',
          },
        },
      })
      .mockResolvedValueOnce(null);
    const update = jest.fn()
      .mockImplementationOnce(({ data }) => Promise.resolve({ id: 'draft-create-1', ...data }))
      .mockImplementationOnce(({ data }) => Promise.resolve({ id: 'draft-create-1', employeeNo: '903', ...data }));
    const tx = {
      $executeRaw: jest.fn(),
      personnelReferenceData: { findMany: jest.fn(async ({ where }) =>
        [{ id: '60000000-0000-4000-8000-000000000002', kind: 'education', name: '本科', isActive: true }].filter(option => where.id.in.includes(option.id))) },
      department: { findUnique: jest.fn().mockResolvedValue({ id: 'dept-1', isActive: true }) },
      position: { findUnique: jest.fn().mockResolvedValue({ id: '40000000-0000-4000-8000-000000000001', name: 'Test position', jobFamily: null, isActive: true }) },
      employeeDataChangeRequest: { findFirst, update },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const numberService = { reserveNext: jest.fn().mockResolvedValue('903') };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any, undefined, numberService as any);

    await service.createEmployee({
      positionId: '40000000-0000-4000-8000-000000000001',
      draftId: 'draft-create-1',
      expectedVersion: 4,
      name: '草稿员工',
      company: CompanyCode.fuede,
      deptId: 'dept-1',
      entryDate: new Date('2026-09-18T00:00:00.000Z'),
      effectiveFrom: new Date('2026-09-18T00:00:00.000Z'),
      employmentType: EmploymentType.full_time,
      employeeStatus: UserStatus.probation,
      profile: { educationId: '60000000-0000-4000-8000-000000000002', education: '本科', idNumber: '', bankAccount: '' },
      contracts: [],
      employee: {},
      performance: {},
    } as any, hrOperator);

    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ id: true, proposedValue: true, requestVersion: true }),
    }));
    expect(update).toHaveBeenNthCalledWith(1, {
      where: {
        id: 'draft-create-1',
        sourceType: 'manual_employee_create',
        OR: [{ recordStatus: 'draft' }, { profileReviewStatus: 'rejected' }],
        archivedAt: null,
        requestVersion: 4,
        updatedAt,
      },
      data: expect.objectContaining({
        requestVersion: { increment: 1 },
        proposedValue: expect.objectContaining({
          profile: expect.objectContaining({
            education: '本科',
            idNumberEncrypted: 'encrypted-id-number',
            bankAccountEncrypted: 'encrypted-bank-account',
          }),
        }),
      }),
    });
  });

  it('由草稿提交时使用已保存身份证指纹再次查重', async () => {
    const fingerprint = 'a'.repeat(64);
    const findFirst = jest.fn().mockResolvedValue({
      id: 'draft-create-1',
      requestVersion: 2,
      proposedValue: {
        employee: { name: '草稿员工' },
        profile: { idNumberEncrypted: 'encrypted-id', idNumberFingerprint: fingerprint },
      },
    });
    const update = jest.fn();
    const tx = {
      $executeRaw: jest.fn(),
      department: { findUnique: jest.fn().mockResolvedValue({ id: 'dept-1', isActive: true }) },
      position: { findUnique: jest.fn().mockResolvedValue({ id: '40000000-0000-4000-8000-000000000001', name: 'Test position', jobFamily: null, isActive: true }) },
      employeeDataChangeRequest: { findFirst, update },
      auditLog: { create: jest.fn() },
    };
    const identityMatcher = {
      lookupStoredIdentity: jest.fn().mockResolvedValue({ outcome: 'identity_match', candidates: [{ id: 'existing' }] }),
    };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any, undefined, { reserveNext: jest.fn() } as any, identityMatcher as any);

    await expect(service.createEmployee({
      positionId: '40000000-0000-4000-8000-000000000001',
      draftId: 'draft-create-1',
      expectedVersion: 2,
      name: '草稿员工',
      company: CompanyCode.fuede,
      deptId: 'dept-1',
      entryDate: new Date('2026-09-18T00:00:00.000Z'),
      effectiveFrom: new Date('2026-09-18T00:00:00.000Z'),
      employmentType: EmploymentType.full_time,
      employeeStatus: UserStatus.probation,
      employee: {}, profile: {}, contracts: [], performance: {},
    } as any, hrOperator)).rejects.toBeInstanceOf(ConflictException);

    expect(identityMatcher.lookupStoredIdentity).toHaveBeenCalledWith({
      excludeRequestId: 'draft-create-1',
      phone: undefined,
      idNumberFingerprint: fingerprint,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('拒绝与待审核新增员工申请相同的身份证号', async () => {
    const pendingFingerprint = 'b'.repeat(64);
    const findFirst = jest.fn().mockResolvedValue({
      proposedValue: { profile: { idNumberFingerprint: pendingFingerprint } },
    });
    const tx = {
      $executeRaw: jest.fn(),
      department: { findUnique: jest.fn().mockResolvedValue({ id: 'dept-1', isActive: true }) },
      position: { findUnique: jest.fn().mockResolvedValue({ id: '40000000-0000-4000-8000-000000000001', name: 'Test position', jobFamily: null, isActive: true }) },
      employeeDataChangeRequest: { findFirst, create: jest.fn(), update: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    const identityMatcher = {
      lookupStoredIdentity: jest.fn().mockResolvedValue({ outcome: 'none', candidates: [] }),
    };
    const config = { get: jest.fn().mockReturnValue('test-employee-archive-secret') };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any, config as any, { reserveNext: jest.fn() } as any, identityMatcher as any);
    jest.spyOn(service as any, 'encryptAndFingerprint').mockReturnValue({
      encrypted: Buffer.from('encrypted-id'), fingerprint: pendingFingerprint,
    });

    await expect(service.createEmployee({
      positionId: '40000000-0000-4000-8000-000000000001',
      name: '重复待审员工', idNumber: '330100199001011234', company: CompanyCode.fuede,
      deptId: 'dept-1', entryDate: new Date('2026-09-18T00:00:00.000Z'),
      effectiveFrom: new Date('2026-09-18T00:00:00.000Z'),
      employmentType: EmploymentType.full_time, employeeStatus: UserStatus.probation,
      employee: {}, profile: {}, contracts: [], performance: {},
    } as any, hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '相同身份证号已有待审核的新增员工申请，请先处理该申请' }),
    });

    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ sourceType: 'manual_employee_create', recordStatus: 'submitted' }),
    }));
    expect(tx.employeeDataChangeRequest.create).not.toHaveBeenCalled();
  });

  it('草稿版本已变化时拒绝晚到的自动保存', async () => {
    const update = jest.fn().mockRejectedValue({ code: 'P2025' });
    const tx = {
      employeeDataChangeRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'draft-create-1', requestVersion: 5, proposedValue: { employee: {}, profile: {} },
        }),
        update,
      },
      auditLog: { create: jest.fn() },
    };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any);

    await expect(service.saveEmployeeCreateDraft({
      draftId: 'draft-create-1', expectedVersion: 5, name: '草稿员工', saveMode: 'auto',
    } as any, hrOperator)).rejects.toBeInstanceOf(ConflictException);
  });

  it('新增员工仅保留向导允许的档案字段', async () => {
    const create = jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'request-allowlist', ...data }));
    const update = jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'request-allowlist', ...data }));
    const tx = {
      personnelReferenceData: { findMany: jest.fn(async ({ where }) => [
        { id: '60000000-0000-4000-8000-000000000001', kind: 'job_grade', name: 'P2', isActive: true }, { id: '60000000-0000-4000-8000-000000000002', kind: 'education', name: '本科', isActive: true },
      ].filter(option => where.id.in.includes(option.id))) },
      department: { findUnique: jest.fn().mockResolvedValue({ id: 'dept-1', isActive: true }) },
      position: { findUnique: jest.fn().mockResolvedValue({ id: '40000000-0000-4000-8000-000000000001', name: 'Test position', jobFamily: null, isActive: true }) },
      employeeDataChangeRequest: { create, update },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any, undefined, { reserveNext: jest.fn().mockResolvedValue('904') } as any);

    await service.createEmployee({
      positionId: '40000000-0000-4000-8000-000000000001',
      name: '白名单员工', company: CompanyCode.fuede, deptId: 'dept-1',
      entryDate: new Date('2026-09-18T00:00:00.000Z'), effectiveFrom: new Date('2026-09-18T00:00:00.000Z'),
      employmentType: EmploymentType.full_time, employeeStatus: UserStatus.probation,
      employee: { jobGradeId: '60000000-0000-4000-8000-000000000001', jobGrade: 'P2', organizationEnsurePaths: [['不应创建的部门']], sysRole: 'admin' },
      profile: { educationId: '60000000-0000-4000-8000-000000000002', education: '本科', unexpectedSecret: 'drop-me' },
      contracts: [{ contractType: 'contract', name: '劳动合同', organizationPath: ['drop-me'] }],
      performance: { managerId: null, canApproveAnything: true },
    } as any, hrOperator);

    const proposedValue = (create.mock.calls[0][0].data.proposedValue ?? {}) as Record<string, any>;
    expect(proposedValue.employee).toMatchObject({ jobGrade: 'P2' });
    expect(proposedValue.employee).not.toHaveProperty('organizationEnsurePaths');
    expect(proposedValue.employee).not.toHaveProperty('sysRole');
    expect(proposedValue.profile).not.toHaveProperty('unexpectedSecret');
    expect(proposedValue.contracts[0]).not.toHaveProperty('organizationPath');
    expect(proposedValue.performance).toEqual({ managerId: null });
  });

  it('草稿响应只返回敏感字段已配置标记', async () => {
    const create = jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'draft-create-1', ...data }));
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: any) => unknown) => callback({
        user: { findUnique: jest.fn(async () => ({ ...hrOperator, archivedAt: null, deletedAt: null })) },
        employeeDataChangeRequest: { create }, auditLog: { create: jest.fn() },
      })),
    } as any, { get: jest.fn().mockReturnValue('test-secret') } as any);

    const result = await service.saveEmployeeCreateDraft({
      name: '安全草稿', idNumber: '330100199001011234',
      profile: { bankAccount: '6222000000000000' }, saveMode: 'auto',
    } as any, hrOperator) as any;

    expect(result.proposedValue.profile).toMatchObject({
      idNumberConfigured: true,
      bankAccountConfigured: true,
    });
    expect(JSON.stringify(result)).not.toContain('idNumberEncrypted');
    expect(JSON.stringify(result)).not.toContain('idNumberFingerprint');
    expect(JSON.stringify(result)).not.toContain('bankAccountEncrypted');
    expect(JSON.stringify(result)).not.toContain('bankAccountFingerprint');
  });

  it('保存员工档案草稿时不进入审核队列', async () => {
    const user = archiveEditorUser();
    const draftCreate = jest.fn().mockResolvedValue({
      id: 'draft-1',
      recordStatus: 'draft',
      profileReviewStatus: 'pending',
    });
    const prisma = {
      $transaction: jest.fn(async callback => callback(prisma)),
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      employeeDataChangeRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: draftCreate,
      },
      auditLog: { create: jest.fn() },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    await service.saveArchiveDraft(user.id, {
      baseVersion: (service as any).archiveVersion(user),
      employee: { position: '高级专员' },
      profile: {},
      contracts: [],
      performance: {},
    }, hrOperator);

    expect(draftCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: user.id,
        sourceType: 'manual_archive_change',
        recordStatus: 'draft',
      }),
    });
  });

  it('已归档员工档案只能查看，不能再保存草稿', async () => {
    const user = { ...archiveEditorUser(), archivedAt: new Date('2026-09-15T00:00:00.000Z') };
    const draftCreate = jest.fn();
    const prisma = {
      $transaction: jest.fn(async callback => callback(prisma)),
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      employeeDataChangeRequest: {
        findFirst: jest.fn(),
        create: draftCreate,
      },
      auditLog: { create: jest.fn() },
    };
    const service = new EmployeeArchivesService(withArchiveOperator(prisma) as any);

    await expect(service.saveArchiveDraft(user.id, {
      employee: { position: '高级专员' },
      profile: {},
      contracts: [],
      performance: {},
    }, hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '员工档案已归档，只能查看' }),
    });
    expect(draftCreate).not.toHaveBeenCalled();
  });

  it('只有已离职员工可以手动归档且不物理删除', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const deleteMany = jest.fn();
    const tx = {
      user: {
        findMany: jest.fn().mockResolvedValue([{
          id: archiveEditorUser().id,
          name: '员工甲',
          status: UserStatus.resigned,
          archivedAt: null,
        }]),
        updateMany,
        deleteMany,
      },
      employeeDataChangeRequest: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any);

    await expect(service.archiveEmployees([archiveEditorUser().id], hrOperator)).resolves.toEqual({ archived: 1 });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: [archiveEditorUser().id] }, archivedAt: null },
      data: { archivedAt: expect.any(Date) },
    });
    expect(deleteMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'archive_resigned_employee', entityId: archiveEditorUser().id }),
    });
  });

  it('离职员工仍有待审核变更时不能归档', async () => {
    const tx = {
      user: {
        findMany: jest.fn().mockResolvedValue([{
          id: archiveEditorUser().id,
          name: '员工甲',
          status: UserStatus.resigned,
          archivedAt: null,
        }]),
        updateMany: jest.fn(),
      },
      employeeDataChangeRequest: {
        findMany: jest.fn().mockResolvedValue([{ userId: archiveEditorUser().id, employeeName: '员工甲' }]),
      },
      auditLog: { create: jest.fn() },
    };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any);

    await expect(service.archiveEmployees([archiveEditorUser().id], hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '员工甲还有待审核变更，请先处理后再归档' }),
    });
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });

  it('在职或试用期员工不能归档', async () => {
    const tx = {
      user: {
        findMany: jest.fn().mockResolvedValue([{
          id: archiveEditorUser().id,
          name: '员工甲',
          status: UserStatus.active,
          archivedAt: null,
        }]),
        updateMany: jest.fn(),
      },
      auditLog: { create: jest.fn() },
    };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any);

    await expect(service.archiveEmployees([archiveEditorUser().id], hrOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ message: '只能归档已离职员工：员工甲' }),
    });
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });

  it('草稿列表只返回当前草稿，不把已删除草稿重新显示', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn().mockResolvedValue(0);
    const service = new EmployeeArchivesService({
      employeeDataChangeRequest: { findMany, count },
    } as any);

    await expect(service.listDrafts({ page: 1, pageSize: 20 })).resolves.toEqual({
      items: [], total: 0, page: 1, pageSize: 20,
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ recordStatus: 'draft', archivedAt: null,
        OR: [{ sourceSystem: null }, { sourceSystem: { not: 'archive_assistant_pilot' } }] }),
    }));
    expect(count).toHaveBeenCalledWith({
      where: expect.objectContaining({ recordStatus: 'draft', archivedAt: null,
        OR: [{ sourceSystem: null }, { sourceSystem: { not: 'archive_assistant_pilot' } }] }),
    });
  });

  it('单笔办理详情返回完整的审计事件', async () => {
    const request = {
      id: '10000000-0000-4000-8000-000000000099',
      userId: archiveEditorUser().id,
      recordStatus: 'submitted',
      archivedAt: null,
      cancelledAt: null,
      profileReviewStatus: 'approved',
      performanceReviewStatus: 'approved',
      onboardingStatus: 'pending_entry',
      baseValue: {},
      proposedValue: {},
      createdBy: { id: hrOperator.id, name: hrOperator.name, sysRole: hrOperator.sysRole },
      profileReviewedBy: { id: hrOperator.id, name: hrOperator.name },
      performanceReviewedBy: { id: hrOperator.id, name: hrOperator.name },
    };
    const events = [{
      id: 'audit-1',
      entityId: request.id,
      action: 'submit_employee_reentry',
      createdAt: new Date('2026-09-28T07:26:00.000Z'),
      user: { id: hrOperator.id, name: hrOperator.name },
      oldValue: null,
      newValue: {
        effectiveDate: '2026-09-30',
        profile: { idNumberEncrypted: 'encrypted-id', bankAccountFingerprint: 'bank-hash' },
      },
    }];
    const findMany = jest.fn().mockResolvedValue(events);
    const service = new EmployeeArchivesService({
      employeeDataChangeRequest: { findUnique: jest.fn().mockResolvedValue(request) },
      auditLog: { findMany },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      department: { findMany: jest.fn().mockResolvedValue([]) },
    } as any);

    const result = await service.getApplication(request.id);
    expect(result.events).toEqual([{
      ...events[0],
      newValue: {
        effectiveDate: '2026-09-30',
        profile: { idNumberConfigured: true, bankAccountConfigured: true },
      },
    }]);
    expect(JSON.stringify(result.events)).not.toContain('encrypted-id');
    expect(JSON.stringify(result.events)).not.toContain('bank-hash');
    expect(findMany).toHaveBeenCalledWith({
      where: { OR: [
        { entityType: 'employee_data_change_request', entityId: request.id },
        { entityType: 'user', entityId: request.userId, action: 'employee_profile_direct_update',
          newValue: { path: ['requestId'], equals: request.id } },
      ] },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        entityId: true,
        action: true,
        createdAt: true,
        user: { select: { id: true, name: true } },
        oldValue: true,
        newValue: true,
      },
    });
  });

  it('草稿由操作员手动归档并保留记录', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const deleteMany = jest.fn();
    const tx = {
      employeeDataChangeRequest: {
        findMany: jest.fn().mockResolvedValue([{ id: 'draft-1', employeeName: '员工草稿' }]),
        updateMany,
        deleteMany,
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const service = new EmployeeArchivesService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(withArchiveOperator(tx))),
    } as any);

    await expect(service.archiveDrafts(['draft-1'], hrOperator)).resolves.toEqual({ archived: 1 });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['draft-1'] }, recordStatus: 'draft', archivedAt: null },
      data: { recordStatus: 'archived', archivedAt: expect.any(Date) },
    });
    expect(deleteMany).not.toHaveBeenCalled();
  });
});
