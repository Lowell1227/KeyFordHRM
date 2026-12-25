import { withModuleActors } from '../../test/helpers/module-actors';
import { SysRole } from '@prisma/client';
import { EmployeeDataReviewsService } from './employee-data-reviews.service';
import { EmployeeOnboardingService } from './employee-onboarding.service';
import { EmployeeArchivesService } from './employee-archives.service';
import { selectEmploymentAt, shanghaiBusinessDate } from './employment-timeline';

const operator = { authVersion: 0, loginMode: 'formal' as const, hrCapabilities: ['employee_archive_edit', 'employee_archive_review', 'employee_contract_manage', 'employee_lifecycle_manage'],  id: 'hr1', sysRole: SysRole.hr } as any;
const resignationRequest = () => ({
  id: 'r1', requestVersion: 1, userId: 'u1', employeeNo: '123', sourceType: 'manual_employment_change', recordStatus: 'submitted',
  profileReviewStatus: 'pending', performanceReviewStatus: 'not_required', validationErrors: [], baseValue: {},
  proposedValue: { employee: { name: '员工', employeeNo: '123', company: 'fuede', deptId: 'd1',
    entryDate: '2020-01-01', lastWorkingDate: '2026-10-08', leaveDate: '2026-10-08', effectiveFrom: '2026-10-08',
    employeeStatus: 'resigned', employmentType: 'full_time', changeType: 'resignation' } },
});

function reviewFixture(request: any, overlapping?: { id: string }, missingCurrentEmployment = false, priorLeaveDate?: Date) {
  let persisted: any = { user: { status: 'active', employeeNo: '123', accountType: 'employee', directManagerId: null }, request, employments: [], disabled: false };
  const prisma = { $transaction: async (callback: any) => {
    const local = structuredClone(persisted);
    const tx = {
      employeeDataChangeRequest: {
        findUnique: async () => local.request,
        updateMany: async ({ data }: any) => { Object.assign(local.request, data); return { count: 1 }; },
        update: async ({ data }: any) => Object.assign(local.request, data),
      },
      user: { update: async ({ data }: any) => Object.assign(local.user, data), findUnique: async ({ where }: any) => where.id === 'u1' ? local.user : null },
      employmentRecord: { findFirst: async ({ where }: any) => {
        if (where.effectiveFrom?.gte) return overlapping ?? null;
        if (!missingCurrentEmployment && where.effectiveFrom?.lte && where.effectiveFrom.lte >= shanghaiBusinessDate()) {
          return { id: 'current', effectiveFrom: new Date('2020-01-01'), effectiveTo: null, leaveDate: priorLeaveDate ?? null };
        }
        return null;
      }, update: async () => ({}), create: async ({ data }: any) => local.employments.push(data) },
      employeeProfile: { upsert: async () => ({}) },
      externalIdentityBinding: { updateMany: async () => { local.disabled = true; return { count: 1 }; } },
      auditLog: { create: async () => ({}) },
    };
    const result = await callback(withModuleActors(tx, [operator]));
    persisted = local;
    return result;
  } };
  return { service: new EmployeeDataReviewsService(prisma as any), state: () => persisted };
}

describe('employee lifecycle business boundaries', () => {
  afterEach(() => jest.useRealTimers());

  it.each([
    ['transfer', null], ['resignation', null],
  ])('rejects a resignation bypass at submission: %s / %s', async (changeType, leaveDate) => {
    const create = jest.fn();
    const prisma: any = {
      user: { findUnique: async () => ({ id: 'u1', status: 'active', employmentHistory: [], employeeProfile: null }) },
      employeeDataChangeRequest: { findFirst: async () => null, create },
      employmentRecord: { findMany: async () => [] },
    };
    prisma.$transaction = async (run: any) => run(withModuleActors(prisma, [operator]));
    await expect(new EmployeeArchivesService(prisma).createEmploymentRecord('u1', {
      effectiveFrom: new Date('2026-01-01'), company: 'fuede', deptId: 'd1',
      employeeStatus: 'resigned', employmentType: 'full_time', changeType, leaveDate,
    } as any, operator)).rejects.toThrow(/离职|最后工作日/);
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['transfer', 'resignation'])('rejects malformed legacy pending resignation at approval: %s', async changeType => {
    const request: any = resignationRequest();
    request.proposedValue.employee.changeType = changeType;
    request.proposedValue.employee.leaveDate = null;
    const fixture = reviewFixture(request);
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.succeeded).toEqual([]);
    expect(result.failed[0]?.reason).toMatch(/离职|最后工作日/);
    expect(fixture.state().user.status).toBe('active');
    expect(fixture.state().disabled).toBe(false);
    expect(fixture.state().employments).toHaveLength(0);
    expect(fixture.state().request.profileReviewStatus).toBe('pending');
  });

  it('requires the missing last working day on a legacy pending resignation', async () => {
    const request = resignationRequest();
    Object.assign(request.proposedValue.employee, { lastWorkingDate: undefined });
    const fixture = reviewFixture(request);
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.failed[0]?.reason).toMatch(/最后工作日/);
    expect(fixture.state().request.profileReviewStatus).toBe('pending');
    expect(fixture.state().employments).toEqual([]);
  });

  it('rejects a last working day after the agreed leave date', async () => {
    const request = resignationRequest();
    request.proposedValue.employee.lastWorkingDate = '2026-10-09';
    const fixture = reviewFixture(request);
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.failed[0]?.reason).toMatch(/最后工作日.*约定离职日期/);
    expect(fixture.state().employments).toEqual([]);
  });

  it.each(['2026-10-08T16:00:00Z', '2026-10-30T15:59:59Z'])(
    'persists both dates while retaining employment through the agreed leave date at %s', async now => {
      jest.useFakeTimers().setSystemTime(new Date(now));
      const request = resignationRequest();
      request.proposedValue.employee.leaveDate = '2026-10-30';
      const fixture = reviewFixture(request);
      const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
      expect(result.failed).toEqual([]);
      expect(fixture.state().user.status).toBe('active');
      expect(fixture.state().disabled).toBe(false);
      expect(fixture.state().request.appliedAt).toBeNull();
      expect(fixture.state().employments[0]).toMatchObject({
        employeeStatus: 'resigned', lastWorkingDate: new Date('2026-10-08'), leaveDate: new Date('2026-10-30'),
        effectiveFrom: new Date('2026-10-31'),
      });
    },
  );

  it('rejects a live resignation that overlaps an already approved future employment', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-01'));
    const fixture = reviewFixture(resignationRequest(), { id: 'future-employment' });
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.failed[0]?.reason).toMatch(/已审核任职冲突/);
    expect(fixture.state().employments).toEqual([]);
    expect(fixture.state().request.profileReviewStatus).toBe('pending');
  });

  it('does not approve a future departure if the current employment cannot be restored on withdrawal', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-01'));
    const fixture = reviewFixture(resignationRequest(), undefined, true);
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.failed[0]?.reason).toMatch(/超出当前有效任职/);
    expect(fixture.state().employments).toEqual([]);
  });

  it('rejects a carried-over leave date that would truncate payroll before the agreed date', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-01'));
    const request = resignationRequest();
    request.proposedValue.employee.leaveDate = '2026-10-30';
    const fixture = reviewFixture(request, undefined, false, new Date('2026-10-08'));
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.failed[0]?.reason).toMatch(/提前截断计薪/);
    expect(fixture.state().employments).toEqual([]);
  });

  it('completes a legacy pending resignation in place and records the previous version', async () => {
    const request = { ...resignationRequest(), updatedAt: new Date() };
    Object.assign(request.proposedValue.employee, { lastWorkingDate: undefined });
    const update = jest.fn(async ({ data }) => ({ ...request, ...data, requestVersion: request.requestVersion + 1 }));
    const audit = jest.fn();
    const tx = {
      employeeDataChangeRequest: { findUnique: async () => request, findFirst: async () => null, update },
      user: { findFirst: async () => ({ status: 'active', employeeNo: '123' }) },
      auditLog: { create: audit },
    };
    const prisma = { $transaction: async (run: any) => run(withModuleActors(tx, [operator])) };
    const result = await new EmployeeArchivesService(prisma as any).reviseResignationDates('r1', {
      requestVersion: 1, lastWorkingDate: new Date('2026-10-08'), leaveDate: new Date('2026-10-30'),
    }, operator);
    expect(result).toMatchObject({
      id: 'r1', requestVersion: 2, profileReviewStatus: 'pending', reviewOutcome: 'pending',
      proposedValue: { employee: { lastWorkingDate: '2026-10-08T00:00:00.000Z',
        leaveDate: '2026-10-30T00:00:00.000Z', effectiveFrom: '2026-10-31T00:00:00.000Z' } },
      revisionHistory: [{ version: 1, profileReviewStatus: 'pending', proposedValue: { employee: { leaveDate: '2026-10-08' } } }],
    });
    expect(audit).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'revise_employee_resignation_dates', entityId: 'r1' }) });
  });

  it.each(['approved', 'rejected'])('does not revise dates for a %s resignation', async profileReviewStatus => {
    const update = jest.fn();
    const tx = { employeeDataChangeRequest: {
      findUnique: async () => ({ ...resignationRequest(), profileReviewStatus }), update,
    } };
    const prisma = { $transaction: async (run: any) => run(withModuleActors(tx, [operator])) };
    await expect(new EmployeeArchivesService(prisma as any).reviseResignationDates('r1', {
      requestVersion: 1, lastWorkingDate: new Date('2026-10-08'), leaveDate: new Date('2026-10-30'),
    }, operator)).rejects.toThrow(/已处理或版本有变化/);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ['2026-10-08T15:59:59Z', false], ['2026-10-08T16:00:00Z', true],
  ])('withdraws scheduled resignation at %s and invalidates only sessions that crossed the cutoff', async (now, invalidated) => {
    jest.useFakeTimers().setSystemTime(new Date(now));
    const request = { ...resignationRequest(), profileReviewStatus: 'approved', appliedAt: null, updatedAt: new Date(now) };
    const userUpdate = jest.fn();
    const restore = jest.fn(async () => ({ count: 1 }));
    const remove = jest.fn(async () => ({ count: 1 }));
    const tx = {
      employeeDataChangeRequest: { findUnique: async () => request,
        update: async ({ data }: any) => ({ ...request, ...data }) },
      employmentRecord: { findFirst: async () => ({ id: 'departing', userId: 'u1', changeType: 'resignation',
        lastWorkingDate: new Date('2026-10-08'), effectiveFrom: new Date('2026-10-31') }), updateMany: restore, deleteMany: remove },
      user: { update: userUpdate },
      auditLog: { findFirst: async () => ({ oldValue: { employmentId: 'active', effectiveTo: null },
        newValue: { effectiveTo: '2026-10-30T00:00:00.000Z' } }), create: jest.fn() },
    };
    const prisma = { ...tx, $transaction: async (run: any) => run(withModuleActors(tx, [operator])) };
    await expect(new EmployeeArchivesService(prisma as any).cancelApplication('r1', '撤回', operator))
      .resolves.toMatchObject({ profileReviewStatus: 'cancelled' });
    expect(restore).toHaveBeenCalledWith({ where: { id: 'active', userId: 'u1', effectiveTo: new Date('2026-10-30') },
      data: { effectiveTo: null } });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(userUpdate).toHaveBeenCalledTimes(invalidated ? 1 : 0);
    if (invalidated) expect(userUpdate).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { authVersion: { increment: 1 } } });
  });

  it.each([
    ['2026-10-08T15:59:59Z', '2026-10-08T16:00:00Z', false],
    ['2026-10-30T15:59:59Z', '2026-10-30T16:00:00Z', true],
  ])('uses the final business day when withdrawal work crosses midnight from %s', async (before, after, alreadyEffective) => {
    jest.useFakeTimers().setSystemTime(new Date(before));
    const request = { ...resignationRequest(), profileReviewStatus: 'approved', appliedAt: null, updatedAt: new Date(before) };
    const userUpdate = jest.fn(), requestUpdate = jest.fn(async ({ data }: any) => ({ ...request, ...data }));
    const tx: any = {
      employeeDataChangeRequest: { findUnique: async () => request, update: requestUpdate },
      employmentRecord: { findFirst: async () => ({ id: 'departing', userId: 'u1', changeType: 'resignation', lastWorkingDate: new Date('2026-10-08'), effectiveFrom: new Date('2026-10-31') }),
        updateMany: async () => ({ count: 1 }), deleteMany: async () => { jest.setSystemTime(new Date(after)); return { count: 1 }; } },
      user: { update: userUpdate }, auditLog: { findFirst: async () => ({ oldValue: { employmentId: 'active', effectiveTo: null }, newValue: { effectiveTo: '2026-10-30T00:00:00Z' } }), create: jest.fn() },
    };
    const prisma = { ...tx, $transaction: async (run: any) => run(withModuleActors(tx, [operator])) };
    const result = new EmployeeArchivesService(prisma as any).cancelApplication('r1', '撤回', operator);
    if (alreadyEffective) { await expect(result).rejects.toThrow(/离职日期已生效/); expect(requestUpdate).not.toHaveBeenCalled(); expect(userUpdate).not.toHaveBeenCalled(); }
    else { await expect(result).resolves.toMatchObject({ cancelledAt: new Date(after) }); expect(userUpdate).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { authVersion: { increment: 1 } } }); }
  });

  it('allows an ended historical record without changing the current account', async () => {
    const request: any = resignationRequest();
    Object.assign(request.proposedValue.employee, {
      changeType: 'data_correction', lastWorkingDate: null, leaveDate: null, effectiveFrom: '2020-01-01', effectiveTo: '2020-12-31',
    });
    const fixture = reviewFixture(request);
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.failed).toEqual([]);
    expect(fixture.state().employments).toHaveLength(1);
    expect(fixture.state().user.status).toBe('active');
    expect(fixture.state().disabled).toBe(false);
  });

  it.each(['pending_entry', 'resigned'])('rejects future ordinary employment activation for %s', async status => {
    const request: any = resignationRequest();
    Object.assign(request.proposedValue.employee, {
      changeType: 'transfer', employeeStatus: 'active', lastWorkingDate: null, leaveDate: null, effectiveFrom: '2099-01-01',
    });
    const fixture = reviewFixture(request);
    fixture.state().user.status = status;
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.succeeded).toEqual([]);
    expect(result.failed[0]?.reason).toMatch(/到岗|再入职/);
    expect(fixture.state().employments).toHaveLength(0);
    expect(fixture.state().user.status).toBe(status);
  });

  it('chooses the later approved record for the same effective day, not random UUID order', () => {
    const effectiveFrom = new Date('2026-03-21');
    const records = [
      { id: 'z-old-resignation', effectiveFrom, effectiveTo: null, createdAt: new Date('2026-03-20T10:00:00Z') },
      { id: 'a-new-reentry', effectiveFrom, effectiveTo: null, createdAt: new Date('2026-03-21T00:00:00Z') },
    ];
    expect(selectEmploymentAt(records, effectiveFrom).current?.id).toBe('a-new-reentry');
  });

  it('rejects a legacy ordinary change that would reactivate a resigned employee using the old number', async () => {
    const request = resignationRequest();
    Object.assign(request.proposedValue.employee, { employeeStatus: 'active', changeType: 'transfer',
      lastWorkingDate: null, leaveDate: null, effectiveFrom: '2020-01-01' });
    const fixture = reviewFixture(request);
    fixture.state().user.status = 'resigned';
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.failed[0]?.reason).toContain('再入职');
    expect(fixture.state().user.status).toBe('resigned');
  });

  it.each(['2026-10-07T16:00:00Z', '2026-10-08T15:59:59Z'])('keeps access through the entire last working day at %s', async (now) => {
    jest.useFakeTimers().setSystemTime(new Date(now));
    const fixture = reviewFixture(resignationRequest());
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.failed).toEqual([]);
    expect(fixture.state().user.status).toBe('active');
    expect(fixture.state().disabled).toBe(false);
    expect(fixture.state().employments[0].effectiveFrom).toEqual(new Date('2026-10-09'));
    expect(fixture.state().request.appliedAt).toBeNull();
  });

  it('a late resignation approval disables access at approval while retaining the last working date', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-08T16:00:00Z'));
    const fixture = reviewFixture(resignationRequest());
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile'] }, operator);
    expect(result.failed).toEqual([]);
    expect(fixture.state().user.status).toBe('resigned');
    expect(fixture.state().user.leaveDate).toEqual(new Date('2026-10-08'));
    expect(fixture.state().disabled).toBe(true);
  });

  it('rolls back this click profile approval if the same request performance approval fails', async () => {
    const request = resignationRequest();
    Object.assign(request.proposedValue.employee, { employeeStatus: 'active', changeType: 'transfer',
      lastWorkingDate: null, leaveDate: null, effectiveFrom: '2020-01-01' });
    request.performanceReviewStatus = 'pending';
    (request.proposedValue as any).performance = { managerId: 'missing-manager' };
    const fixture = reviewFixture(request);
    const result = await fixture.service.approveBatch({ requestIds: ['r1'], requestVersions: { r1: 1 }, scopes: ['profile', 'performance'] }, operator);
    expect(result.succeeded).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(fixture.state().request.profileReviewStatus).toBe('pending');
    expect(fixture.state().employments).toHaveLength(0);
  });

  it('revision removes the previously approved scheduled employment before returning it to review', async () => {
    const state: any = { user: { status: 'pending_entry', employeeNo: '358', archivedAt: null, name: 'later-corrected' }, records: [{ id: 'e1', sourceRequestId: 'r1', effectiveFrom: new Date('2099-10-01') }] };
    const request: any = { id: 'r1', userId: 'u1', employeeNo: '358', intakeType: 'reentry', onboardingStatus: 'pending_entry', requestVersion: 1,
      profileReviewStatus: 'approved', performanceReviewStatus: 'not_required', baseValue: { employee: { status: 'resigned', employeeNo: '123', archivedAt: '2026-01-01' } } };
    const tx: any = {
      employeeDataChangeRequest: { findUnique: async () => request, update: async ({ data }: any) => Object.assign(request, data) },
      employmentRecord: { findUnique: async () => state.records[0], deleteMany: async () => { state.records = []; return { count: 1 }; } },
      user: { findUnique: async () => state.user, update: async ({ data }: any) => Object.assign(state.user, data), updateMany: async ({ data }: any) => { Object.assign(state.user, data); return { count: 1 }; } },
      auditLog: { create: async () => ({}) },
    };
    const service = new EmployeeOnboardingService({ $transaction: async (callback: any) => callback(withModuleActors(tx, [operator])) } as any, {} as any, {} as any, {} as any);
    await service.reviseReentry('r1', { company: 'fuede', effectiveDate: new Date('2099-11-01'), employeeStatus: 'active', employmentType: 'full_time' } as any, operator);
    expect(state.records).toHaveLength(0);
    expect(state.user.status).toBe('resigned');
    expect(state.user.name).toBe('later-corrected');
    expect(request.onboardingStatus).toBe('submitted');
  });

  it('canceling pending onboarding only restores the projection owned by that application', async () => {
    const state: any = { user: { status: 'pending_entry', employeeNo: '358', archivedAt: null, name: 'later-approved-name', deptId: 'later-approved-dept' }, records: [{ effectiveFrom: new Date('2099-10-01') }], released: false };
    const request: any = { id: 'r1', userId: 'u1', employeeNo: '358', intakeType: 'new_hire', onboardingStatus: 'pending_entry',
      baseValue: {}, proposedValue: {}, requestVersion: 1 };
    const tx: any = {
      employeeDataChangeRequest: { findUnique: async () => request, update: async ({ data }: any) => Object.assign(request, data) },
      employmentRecord: { findUnique: async () => state.records[0], deleteMany: async () => { state.records = []; return { count: 1 }; } },
      user: { updateMany: async ({ data }: any) => { Object.assign(state.user, data); return { count: 1 }; } }, auditLog: { create: async () => ({}) },
    };
    const service = new EmployeeOnboardingService({ $transaction: async (callback: any) => callback(withModuleActors(tx, [operator])) } as any,
      { releaseReservation: async () => { state.released = true; } } as any, {} as any, {} as any);
    await service.cancelReentry('r1', { reason: '取消本次入职' }, operator);
    expect(state.user.status).toBe('resigned');
    expect(state.user.name).toBe('later-approved-name');
    expect(state.user.deptId).toBe('later-approved-dept');
    expect(state.records).toEqual([]);
    expect(state.released).toBe(true);
    expect(request.onboardingStatus).toBe('cancelled');
  });

  it('historical reentry with an unreviewed manager never opens the current account', async () => {
    const request: any = { id: 'r1', userId: 'u1', employeeNo: '358', intakeType: 'reentry', onboardingStatus: 'submitted',
      profileReviewStatus: 'approved', performanceReviewStatus: 'pending', proposedValue: {
        employee: { company: 'fuede', effectiveDate: '2020-01-01', effectiveTo: '2020-12-31', employeeStatus: 'active', employmentType: 'full_time' },
        performance: { managerId: 'never-approved' },
      } };
    const numbers: any = { status: 'reserved' };
    const userUpdate = jest.fn();
    const tx: any = {
      employeeDataChangeRequest: { findUnique: async () => request, update: async ({ data }: any) => Object.assign(request, data) },
      employmentRecord: { findUnique: async () => null, create: async () => ({}) },
      employeeNumberAssignment: { findFirst: async () => numbers, updateMany: async ({ data }: any) => Object.assign(numbers, data) },
      user: { update: userUpdate },
    };
    const service = new EmployeeOnboardingService({} as any, {} as any, {} as any, {} as any);
    expect(await service.applyApprovedReentry(withModuleActors(tx, [operator]), 'r1', operator, new Date('2026-09-26'))).toBe('historical');
    expect(userUpdate).not.toHaveBeenCalled();
    expect(numbers.status).toBe('historical');
  });

  it('resubmits only rejected performance after the base reentry already took effect', async () => {
    const request: any = { id: 'r1', userId: 'u1', employeeNo: '358', intakeType: 'reentry', onboardingStatus: 'effective', recordStatus: 'submitted',
      profileReviewStatus: 'approved', performanceReviewStatus: 'rejected', profileReviewedById: 'hr-before', requestVersion: 1,
      proposedValue: { employee: { company: 'fuede', effectiveDate: '2026-09-01', employeeStatus: 'active', employmentType: 'full_time' }, performance: { managerId: 'manager-old' } } };
    const tx: any = { employeeDataChangeRequest: { findUnique: async () => request, update: async ({ data }: any) => Object.assign(request, data) },
      user: { findUnique: async () => ({ id: 'manager-new' }) }, auditLog: { create: async () => ({}) } };
    const service = new EmployeeOnboardingService({ $transaction: async (callback: any) => callback(withModuleActors(tx, [operator])) } as any, {} as any, {} as any, {} as any);
    await service.reviseReentry('r1', { company: 'fuede', effectiveDate: new Date('2026-09-01'), employeeStatus: 'active', employmentType: 'full_time', performanceManagerId: 'manager-new' } as any, operator);
    expect(request.profileReviewStatus).toBe('approved');
    expect(request.profileReviewedById).toBe('hr-before');
    expect(request.performanceReviewStatus).toBe('pending');
    expect(request.onboardingStatus).toBe('effective');
  });
});
