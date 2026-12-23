import { ConflictException, ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PayrollMonthlyService } from './payroll-monthly.service';
import type { MonthlyRosterEmployment } from './payroll-monthly-roster';
import { payrollHash } from './payroll-transaction';
import { payrollParameterDefinition } from './payroll-parameter-definition';
import { netSnapshotHash } from './payroll-net';
import { payrollReadinessRequestHash } from './dto/payroll-readiness.dto';
import { compareHistoricalRows } from './payroll-reconciliation';

const subject = randomUUID(), other = randomUUID(), hr = randomUUID(), employee = randomUUID();
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
function setup(caps = ['payroll_edit'], archive = true) {
  const person = { id: hr, name: 'Fictional HR', sysRole: 'hr', deptId: null, isAssessorOnly: false, canViewAll: false,
    hrCapabilities: archive ? ['employee_archive_edit'] : [] };
  const policy: any = { id: randomUUID(), subjectId: subject, domain: 'formal', status: 'active', version: 1,
    effectiveFrom: date('2026-10-01'), effectiveTo: null, config: { employeeScope: { employeeIds: [employee], evidenceRef: 'Fictional payroll scope' } } };
  const release = { ruleId: policy.id, previousParameterId: null, parameterVersion: 1, snapshotHash: payrollHash(payrollParameterDefinition('rule', policy)) };
  const employment: MonthlyRosterEmployment = { id: randomUUID(), userId: employee, contractSubjectId: subject, effectiveFrom: date('2026-10-01'), effectiveTo: null,
    entryDate: date('2026-10-01'), leaveDate: null, createdAt: date('2026-01-01'), employeeStatus: 'active', employeeNo: 'F001',
    user: { id: employee, name: 'Fictional employee', employeeNo: 'F001' } };
  const db: any = { user: { findFirst: jest.fn(async () => person), findMany: jest.fn(async () => [employment.user]) },
    payrollPolicy: { findMany: jest.fn(async () => [policy]) }, payrollParameterRelease: { findMany: jest.fn(async ({ where }) => where.status === 'approved' && where.kind === 'rule' ? [release] : []) },
    employmentRecord: { findMany: jest.fn(async () => [employment]) } };
  db.payrollStandard = { findMany: jest.fn(async () => []) };
  db.payrollDeductionProfile = { findMany: jest.fn(async () => []) };
  db.payrollAttendanceSnapshot = { findFirst: jest.fn(async () => null) };
  db.payrollBatch = { findMany: jest.fn(async () => []) };
  db.payrollPayslipPublication = { findMany: jest.fn(async () => []) };
  db.systemConfig = { findMany: jest.fn(async () => []) };
  const events: any[] = [];
  db.payrollEvent = { findFirst: jest.fn(async () => events.at(-1) ?? null),
    create: jest.fn(async ({ data }) => {
      const event = { ...data, createdAt: date('2026-11-06') };
      events.push(event);
      return event;
    }) };
  db.$transaction = jest.fn(async work => work(db));
  db.$queryRaw = jest.fn(async () => []);
  const access: any = { getAccess: jest.fn(async () => ({ enabled: true, subjects: [{ id: subject, capabilities: caps }] })),
    assert: jest.fn(async () => undefined), maintenancePurpose: () => 'formal', assertDomain: jest.fn(async () => 'formal'),
    readiness: jest.fn(async () => ({ ready: false })) };
  const readiness: any = { comparisonSummary: jest.fn(async () => ({ total: 1, missing: 1, unexplained: 0, ready: false, revision: 0 })) };
  return { db, access, readiness, person, policy, release, employment, service: new PayrollMonthlyService(db, access, readiness) };
}
function approvedVersion() {
  const approvalPath = [randomUUID(), randomUUID()];
  return { id: randomUUID(), version: 2, status: 'approved', payDate: date('2026-11-05'), issues: [], netSnapshot: netSnapshot(),
    submittedById: randomUUID(), approvalPath, approvalStep: 2, reviewerCount: 1, approvedAt: date('2026-11-01'), voidedAt: null,
    decisions: approvalPath.map((actorId, step) => ({ actorId, step, action: 'approve' })) };
}
function resultFixture(s: ReturnType<typeof setup>, paid = 0, unpaid = 1, cancelled = 0) {
  const version = approvedVersion();
  s.access.readiness.mockResolvedValue({ ready: true, firstMonth: '2026-10' });
  s.access.assertFormalPayrollReady = jest.fn().mockResolvedValue(undefined);
  s.db.$queryRaw.mockResolvedValue([{ id: version.id, total: paid + unpaid + cancelled, paid, unpaid, cancelled }]);
  return version;
}
function netSnapshot() {
  const amounts = { gross: '100.00', socialInsurance: '10.00', housingFund: '5.00', incomeTax: '2.00', net: '83.00' };
  const body = { schema: 1 as const, subjectId: subject, domain: 'formal', payDate: '2026-11-05',
    rows: [{ employeeId: employee, employeeName: 'Fictional employee', employeeNo: 'F001',
      result: { status: 'ready' as const, issues: [], ...amounts, evidence: { parameter: { id: randomUUID() } } }, ledger: {} }], totals: amounts };
  return { ...body, sourceHash: netSnapshotHash(body) };
}

describe('monthly attendance cutoff projection', () => {
  it('shows the authoritative frozen Beijing cutoff from the attendance window', async () => {
    const f = setup();
    const windows = { read: jest.fn(async () => ({ cutoffAt: '2026-11-03T10:00:00.000Z', sealed: true, originSnapshotId: randomUUID() })) };
    const service = Reflect.construct(PayrollMonthlyService, [f.db, f.access, f.readiness, windows]) as PayrollMonthlyService;
    const board = await service.board({ subjectId: subject, month: '2026-10' }, f.person as any);
    expect(board.steps.find(step => step.key === 'attendance')?.detail).toContain('补卡与封账截止：2026-11-03 18:00（北京时间）');
    expect(windows.read).toHaveBeenCalledWith(subject, '2026-10', expect.objectContaining({ id: hr }));
  });
  it('keeps an old sealed month unknown when a company default is present but the origin was not frozen', async () => {
    const f = setup();
    const windows = { read: jest.fn(async () => ({ cutoffAt: '2026-11-05T10:00:00.000Z', sealed: true, originSnapshotId: null })) };
    const service = Reflect.construct(PayrollMonthlyService, [f.db, f.access, f.readiness, windows]) as PayrollMonthlyService;
    const board = await service.board({ subjectId: subject, month: '2026-10' }, f.person as any);
    const detail = board.steps.find(step => step.key === 'attendance')?.detail;
    expect(detail).toContain('补卡与封账截止：历史时点待核实');
    expect(detail).not.toContain('2026-11-05');
  });
  it('keeps an unconfigured cutoff explicit instead of presenting a default midnight', async () => {
    const f = setup();
    const windows = { read: jest.fn(async () => ({ cutoffAt: null, sealed: false })) };
    const service = Reflect.construct(PayrollMonthlyService, [f.db, f.access, f.readiness, windows]) as PayrollMonthlyService;
    const board = await service.board({ subjectId: subject, month: '2026-10' }, f.person as any);
    expect(board.steps.find(step => step.key === 'attendance')?.detail).toContain('补卡与封账截止：待设置具体时刻');
  });
  it('does not read the attendance window for an approval-only role', async () => {
    const f = setup(['payroll_approve'], false);
    const windows = { read: jest.fn() };
    const service = Reflect.construct(PayrollMonthlyService, [f.db, f.access, f.readiness, windows]) as PayrollMonthlyService;
    await service.board({ subjectId: subject, month: '2026-10' }, f.person as any);
    expect(windows.read).not.toHaveBeenCalled();
  });
});
function signedRequest() {
  const id = randomUUID(), batchId = randomUUID(), versionId = randomUUID(), submitterId = randomUUID(), approverId = randomUUID();
  const net = netSnapshot(), sourceHash = 'a'.repeat(64), netHash = netSnapshotHash(net);
  const comparisonBody = { schema: 1 as const, subjectId: subject, batchId, versionId, month: '2026-10', batchVersion: 1, calculationVersion: 1,
    sourceHash, netHash, revision: 1, requestId: randomUUID(), savedById: submitterId, savedAt: '2026-11-06T00:00:00.000Z',
    reason: 'Fictional finance verification', requestHash: 'b'.repeat(64), rows: compareHistoricalRows(net as any, [{ employeeId: employee,
      payments: [{ paidOn: '2026-11-05', amount: '83.00', reference: 'Fictional payment voucher' }], socialInsurance: '10.00', housingFund: '5.00',
      incomeTax: '2.00', deductionReference: 'Fictional deduction voucher', differenceReason: '', differenceReference: '' }]) };
  const record: any = { schema: 2, id, subjectId: subject, batchId, versionId, calculationVersion: 1, version: 3, batchVersion: 1,
    month: '2026-10', firstMonth: '2026-11', sourceHash, netHash, reference: 'Fictional signoff', status: 'approved', approvalStep: 2,
    approvalPath: [hr, approverId], reviewerCount: 1, submittedById: submitterId, submittedAt: '2026-11-06T00:00:00.000Z',
    approvedAt: '2026-11-08T00:00:00.000Z', closedAt: null, closedById: null, closeNote: null,
    decisions: [hr, approverId].map((actorId, step) => ({ step, actorId, decision: 'approve', note: '', decidedAt: `2026-11-0${step + 7}T00:00:00.000Z` })),
    comparison: { ...comparisonBody, hash: netSnapshotHash(comparisonBody) } };
  record.requestHash = payrollReadinessRequestHash(record);
  return { key: `payroll_readiness_request:${id}`, value: record };
}

describe('monthly company choices', () => {
  const month = '2026-10';
  function companySetup() {
    const s = setup();
    const ids = [subject, other, randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const names = ['改名后的公司', '凡思堡', '北京孚德', '协程', '第五家', '审批公司'];
    const subjects = ids.map((id, index) => ({ id, name: names[index],
      capabilities: index === 5 ? ['payroll_approve'] : index === 4 ? ['attendance_edit'] : ['payroll_edit'] }));
    s.access.getAccess.mockResolvedValue({ enabled: true, subjects });
    s.db.contractSubject = { findMany: jest.fn(async () => subjects.map((row, index) => ({
      ...row, internalCompany: index === 0 ? 'fuede' : null,
    }))) };
    s.db.systemConfig.findUnique = jest.fn(async () => null);
    for (const key of ['payrollAttendanceSnapshot', 'payrollScheduleDay', 'payrollAttendanceSyncJob', 'payrollAdjustment', 'payrollOpeningBalance']) {
      s.db[key] = { ...s.db[key], findMany: jest.fn(async () => []) };
    }
    return { ...s, ids, subjects };
  }
  it('counts each person once per authorized company including transfers, pending work and extra companies', async () => {
    const s = companySetup();
    const [a,b,c,d,e,f] = s.ids;
    s.db.employmentRecord.findMany.mockResolvedValue([s.employment, s.employment,
      { ...s.employment, contractSubjectId: b }, { ...s.employment, contractSubjectId: d, leaveDate: date('2026-09-30') },
      { ...s.employment, contractSubjectId: e }, { ...s.employment, contractSubjectId: f }]);
    s.db.payrollBatch.findMany.mockResolvedValue([{ subjectId: c }]);
    const result = await s.service.companies({ month }, s.person as any);
    expect(result).toEqual({ month, companies: [
      { id: a, headcount: 1, selectable: true, priority: 0 }, { id: b, headcount: 1, selectable: true, priority: 1 },
      { id: c, headcount: 0, selectable: true, priority: 2 }, { id: d, headcount: 0, selectable: false, priority: 3 },
      { id: e, headcount: 1, selectable: true, priority: null }, { id: f, headcount: null, selectable: true, priority: null },
    ] });
    expect(s.db.employmentRecord.findMany).toHaveBeenCalledTimes(1);
    const { where, select } = s.db.employmentRecord.findMany.mock.calls[0][0];
    expect(where.user).toEqual({ accountType: 'employee', deletedAt: null });
    expect(where.AND[1].contractSubjectId.in).toEqual([a,b,c,d,e]);
    expect(select).not.toHaveProperty('user');
    expect(s.db.payrollPolicy.findMany).not.toHaveBeenCalled();
    s.db.payrollParameterRelease.findMany.mockResolvedValue([{ subjectId: d }]);
    expect((await s.service.companies({ month }, s.person as any)).companies[3].selectable).toBe(true);
  });
  it('honors configured IDs over names and retains a schedule without querying wages for an attendance-only role', async () => {
    const s = companySetup(), id = s.ids[4];
    s.access.getAccess.mockResolvedValue({ enabled: true, subjects: [s.subjects[4]] });
    s.db.systemConfig.findUnique.mockResolvedValue({ value: [randomUUID(), id] });
    s.db.employmentRecord.findMany.mockResolvedValue([]);
    s.db.payrollScheduleDay.findMany.mockResolvedValue([{ subjectId: id }]);
    expect((await s.service.companies({ month }, s.person as any)).companies).toEqual([{ id, headcount: 0, selectable: true, priority: 1 }]);
    expect(s.db.payrollBatch.findMany).not.toHaveBeenCalled();
    expect(s.db.payrollParameterRelease.findMany).not.toHaveBeenCalled();
  });
  it('reads no people or records for an approval-only role and rejects lost access during a read', async () => {
    const s = companySetup(), grant = { enabled: true, subjects: [s.subjects[5]] };
    s.access.getAccess.mockResolvedValue(grant);
    expect((await s.service.companies({ month }, s.person as any)).companies[0].headcount).toBeNull();
    expect(s.db.employmentRecord.findMany).not.toHaveBeenCalled();
    expect(s.db.payrollBatch.findMany).not.toHaveBeenCalled();
    s.access.getAccess.mockResolvedValueOnce(grant).mockResolvedValue({ enabled: true, subjects: [] });
    await expect(s.service.companies({ month }, s.person as any)).rejects.toThrow(ForbiddenException);
    await expect(s.service.companies({ month }, s.person as any)).rejects.toThrow(ForbiddenException);
  });
});

describe('monthly payroll access and roster paging', () => {
  it('returns exact totals and a valid last page without a hidden 500-row cap', async () => {
    const s = setup();
    const result = await s.service.roster({ subjectId: subject, month: '2026-10', page: 99, pageSize: 20 }, s.person as any);
    expect(result.summary.included).toBe(1); expect(result.total).toBe(1); expect(result.page).toBe(1);
    expect(result.rows[0]).toMatchObject({ employeeId: employee, status: 'included' });
    expect(result.scopeCoverage).toBe('all_candidates'); expect(JSON.stringify(result)).not.toContain('fixedMonthly');
  });
  it('denies cross-subject access and administrator-without-grants', async () => {
    const s = setup();
    await expect(s.service.roster({ subjectId: other, month: '2026-10', page: 1, pageSize: 20 }, s.person as any)).rejects.toBeInstanceOf(ForbiddenException);
    s.access.getAccess.mockResolvedValue({ enabled: true, subjects: [] });
    await expect(s.service.roster({ subjectId: subject, month: '2026-10', page: 1, pageSize: 20 }, { ...s.person, sysRole: 'system_admin' } as any)).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('does not expose the global unassigned directory to narrow payroll readers', async () => {
    const s = setup(['payroll_view'], false);
    const result = await s.service.roster({ subjectId: subject, month: '2026-10', page: 1, pageSize: 20 }, s.person as any);
    expect(result.scopeCoverage).toBe('subject_only'); expect(result.canConfigure).toBe(false);
    expect(result.rows.every(row => row.action === null)).toBe(true);
  });
  it('does not use an old role snapshot after access is revoked during a read', async () => {
    const s = setup();
    s.access.getAccess.mockResolvedValueOnce({ enabled: true, subjects: [{ id: subject, capabilities: ['payroll_edit'] }] })
      .mockResolvedValue({ enabled: true, subjects: [] });
    await expect(s.service.roster({ subjectId: subject, month: '2026-10', page: 1, pageSize: 20 }, s.person as any)).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('keeps reviewers and export-only roles out of editable roster discovery', async () => {
    for (const caps of [['payroll_review'], ['payroll_approve'], ['payroll_export'], ['payroll_parameter_review']]) {
      const s = setup(caps, false);
      await expect(s.service.roster({ subjectId: subject, month: '2026-10', page: 1, pageSize: 20 }, s.person as any)).rejects.toBeInstanceOf(ForbiddenException);
      expect(s.db.employmentRecord.findMany).not.toHaveBeenCalled();
    }
  });
  it('keeps cross-company exceptions separate and never assigns them to the query company', async () => {
    const s = setup(), id = randomUUID();
    s.db.employmentRecord.findMany.mockResolvedValue([s.employment, { ...s.employment, id: randomUUID(), userId: id, contractSubjectId: null,
      user: { id, name: 'Fictional unassigned', employeeNo: 'F002' } }]);
    const query = { subjectId: subject, month: '2026-10', page: 1, pageSize: 20 };
    const result = await s.service.roster({ ...query, scope: 'pending' }, s.person as any);
    expect(result.rows).toMatchObject([{ employeeId: id, sharedCandidate: true, action: { path: '/users', query: { employeeId: id } } }]);
    expect(JSON.stringify(result)).not.toMatch(/relevantToSubject|archiveConflict|archiveSubjectId|handledElsewhere/);
    const reader = setup(['payroll_view'], false);
    await expect(reader.service.roster({ ...query, scope: 'pending' }, reader.person as any)).rejects.toBeInstanceOf(ForbiddenException);
    expect(reader.db.employmentRecord.findMany).not.toHaveBeenCalled();
  });
  it.each(['employment', 'payer'])('routes a %s conflict to the responsible original page', async kind => {
    const s = setup();
    if (kind === 'employment') s.db.employmentRecord.findMany.mockResolvedValue([s.employment, { ...s.employment, id: randomUUID() }]);
    else {
      const policy = { ...s.policy, id: randomUUID(), subjectId: other };
      s.db.payrollPolicy.findMany.mockResolvedValue([s.policy, policy]);
      s.db.payrollParameterRelease.findMany.mockResolvedValue([s.release, { ...s.release, ruleId: policy.id,
        snapshotHash: payrollHash(payrollParameterDefinition('rule', policy)) }]);
    }
    const result = await s.service.roster({ subjectId: subject, month: '2026-10', page: 1, pageSize: 20 }, s.person as any);
    expect(result.rows.find(row => row.employeeId === employee)).toMatchObject({ status: 'conflict',
      action: { path: kind === 'employment' ? '/users' : '/payroll/standards' } });
  });
});

describe('monthly roster review and confirmation', () => {
  const query = { subjectId: subject, month: '2026-10', page: 1, pageSize: 20 };

  it('surfaces first-month additions, shared candidates and approved month-specific scope separately', async () => {
    const s = setup(), id = randomUUID();
    s.db.employmentRecord.findMany.mockResolvedValue([s.employment, { ...s.employment, id: randomUUID(), userId: id, contractSubjectId: null,
        user: { id, name: 'Fictional shared candidate', employeeNo: 'OWNER-UNASSIGNED' } }]);
    const result = await s.service.roster({ ...query, status: 'changes' }, s.person as any);
    expect(result.rows).toEqual([
      expect.objectContaining({ employeeId: employee, changeLabels: ['本月新增纳入', '本月入职'], sharedCandidate: false }),
    ]);
    expect(result).toMatchObject({ changeCount: 1, total: 1, pendingCount: 1, summary: { unassigned: 0 } });
    expect(result.confirmation).toMatchObject({ state: 'pending', canConfirm: true });
  });
  it('groups active archive records before paging without an approved policy or exposing another company', async () => {
    const s = setup(), local = randomUUID(), unknown = randomUUID();
    s.access.getAccess.mockResolvedValue({ enabled: true, subjects: [subject, other].map(id => ({ id, capabilities: ['payroll_edit'] })) });
    s.db.payrollPolicy.findMany.mockResolvedValue([]);
    s.db.employmentRecord.findMany.mockResolvedValue([{ ...s.employment, contractSubjectId: other },
      { ...s.employment, userId: local, contractSubjectId: subject, employeeStatus: 'resigned', leaveDate: date('2026-10-15'),
        user: { id: local, name: 'Local', employeeNo: 'LOCAL' } },
      { ...s.employment, userId: unknown, contractSubjectId: null, user: { id: unknown, name: 'Unknown', employeeNo: 'UNKNOWN' } }]);
    const result = await s.service.roster({ ...query, status: 'changes', pageSize: 1, page: 3 }, s.person as any);
    expect(result).toMatchObject({ page: 1, total: 1, changeCount: 1, suggestedCount: 0, pendingCount: 1,
      summary: { included: 1, unassigned: 0 }, confirmation: { canConfirm: true },
      rows: [{ employeeId: local, status: 'included', sharedCandidate: false, assignmentSource: 'company' }] });
    expect(result.rows[0].workDates).toHaveLength(15);
    expect(JSON.stringify(result)).not.toContain(other);
    const pending = await s.service.roster({ ...query, scope: 'pending' }, s.person as any);
    expect(pending).toMatchObject({ total: 1, rows: [{ employeeId: unknown, action: { path: '/users' } }] });
    const board = await s.service.board(query, s.person as any);
    expect(board.roster).toMatchObject({ included: 1, unassigned: 0, suggestedCount: 0, pendingCount: 1 });
    expect(board.steps.find(row => row.key === 'standards')).toMatchObject({
      count: null, status: 'blocked', to: { label: '补公司计薪规则', query: { tab: 'rules' } },
    });
  });
  it('does not restore a filtered user from an explicitly named rule', async () => {
    const s = setup();
    s.db.employmentRecord.findMany.mockResolvedValue([]);
    s.db.user.findMany.mockImplementation(async ({ where }: any) => where.accountType === 'employee' && where.deletedAt === null ? [] : [s.employment.user]);
    const result = await s.service.roster(query, s.person as any);
    expect(result.rows).toEqual([]);
    expect(result.confirmation.canConfirm).toBe(false);
    expect(s.db.user.findMany).not.toHaveBeenCalled();
    expect(s.db.employmentRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ user: { accountType: 'employee', deletedAt: null } }) }));
  });
  it('does not allow exclusions in another company to suppress a local archive employee', async () => {
    const s = setup();
    s.employment.contractSubjectId = subject;
    const policy = { ...s.policy, subjectId: other, config: { employeeScope: { employeeIds: [],
      affiliationCompanyIds: [subject], excludedEmployeeIds: [employee], evidenceRef: 'Fictional exclusion' } } };
    s.db.payrollPolicy.findMany.mockResolvedValue([policy]);
    s.db.payrollParameterRelease.findMany.mockResolvedValue([{ ...s.release, snapshotHash: payrollHash(payrollParameterDefinition('rule', policy)) }]);
    const result = await s.service.roster(query, s.person as any);
    expect(result).toMatchObject({ rows: [{ employeeId: employee, status: 'included' }], pendingCount: 0, suggestedCount: 0 });
  });
  it('keeps transfers in each company as a blocking conflict, never in the shared directory', async () => {
    const s = setup();
    s.db.payrollPolicy.findMany.mockResolvedValue([]);
    s.db.employmentRecord.findMany.mockResolvedValue([{ ...s.employment, contractSubjectId: other, effectiveTo: date('2026-10-10'),
      leaveDate: date('2026-10-10'), employeeNo: 'FOREIGN' },
      { ...s.employment, contractSubjectId: subject, effectiveFrom: date('2026-10-11'), id: randomUUID(), employeeNo: null,
        user: { ...s.employment.user, employeeNo: 'OTHER_NUMBER' } }]);
    const transfer = await s.service.roster(query, s.person as any);
    expect(transfer).toMatchObject({ rows: [{ employeeId: employee, status: 'conflict', action: { path: '/users' } }],
      confirmation: { canConfirm: false }, pendingCount: 0, suggestedCount: 0 });
    expect(transfer.rows[0].workDates).toHaveLength(21);
    expect(transfer.rows[0].changeLabels).toEqual([]);
    expect(transfer.rows[0].employeeNo).toBeNull();
    expect(JSON.stringify(transfer)).not.toContain('OTHER_NUMBER');
    expect(JSON.stringify(transfer)).not.toContain(other);
    expect(await s.service.roster({ ...query, scope: 'pending' }, s.person as any)).toMatchObject({ total: 0, rows: [] });
  });

  it('keeps a removal visible only in the comparison view and out of current totals', async () => {
    const s = setup();
    s.employment.effectiveFrom = date('2026-09-01');
    s.employment.entryDate = date('2026-09-01');
    s.employment.leaveDate = date('2026-09-18');
    s.policy.effectiveFrom = date('2026-09-01');
    s.policy.effectiveTo = date('2026-09-30');
    s.release.snapshotHash = payrollHash(payrollParameterDefinition('rule', s.policy));
    const result = await s.service.roster({ ...query, status: 'changes' }, s.person as any);
    expect(result).toMatchObject({ changeCount: 1, summary: { included: 0 },
      rows: [{ employeeId: employee, status: 'removed', workDates: [], changeLabels: ['本月未纳入'] }] });
    expect((await s.service.roster(query, s.person as any)).rows).toEqual([]);
  });

  it('records confirmation once, reads it back, and invalidates it when relevant employment changes', async () => {
    const s = setup(), actor = { ...s.person, loginMode: 'formal' } as const;
    const { sourceHash } = await s.service.roster(query, actor as any);
    const input = { subjectId: subject, month: query.month, sourceHash };
    await expect(s.service.confirmRoster(input, actor as any)).resolves.toMatchObject({ state: 'confirmed', canConfirm: false });
    await expect(s.service.confirmRoster(input, actor as any)).resolves.toMatchObject({ state: 'confirmed' });
    expect(s.db.payrollEvent.create).toHaveBeenCalledTimes(1);
    expect(s.db.payrollEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: {
      actorId: hr, subjectId: subject, action: 'monthly_roster_confirmed',
      metadata: { domain: 'formal', month: query.month, sourceHash, ruleIds: [s.policy.id],
        summary: { included: 1, unassigned: 0, excluded: 0, conflict: 0 } },
    } }));
    expect(s.db.payrollEvent.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({
      AND: [{ metadata: { path: ['domain'], equals: 'formal' } }, { metadata: { path: ['month'], equals: query.month } }],
    }) }));
    s.employment.contractSubjectId = randomUUID();
    expect((await s.service.roster(query, actor as any)).confirmation).toMatchObject({ state: 'changed', canConfirm: false });
    await expect(s.service.confirmRoster(input, actor as any)).rejects.toBeInstanceOf(ConflictException);
    expect(s.db.payrollEvent.create).toHaveBeenCalledTimes(1);
  });

  it('rejects formal test identity and same-company conflicts even when no wage rule exists', async () => {
    const s = setup();
    const form = (result: { sourceHash: string }) => ({ subjectId: subject, month: query.month, sourceHash: result.sourceHash });
    const actor = { ...s.person, loginMode: 'formal' } as const;
    const current = await s.service.roster(query, actor as any);
    await expect(s.service.confirmRoster(form(current), { ...actor, loginMode: 'test' } as any)).rejects.toBeInstanceOf(ForbiddenException);
    s.db.employmentRecord.findMany.mockResolvedValue([s.employment, { ...s.employment, id: randomUUID() }]);
    const conflict = await s.service.roster(query, actor as any);
    expect(conflict.confirmation).toMatchObject({ canConfirm: false, reason: expect.stringContaining('人员归属') });
    await expect(s.service.confirmRoster(form(conflict), actor as any)).rejects.toBeInstanceOf(ConflictException);
    s.db.payrollPolicy.findMany.mockResolvedValue([]);
    const missing = await s.service.roster(query, actor as any);
    await expect(s.service.confirmRoster(form(missing), actor as any)).rejects.toBeInstanceOf(ConflictException);
    expect(s.db.payrollEvent.create).not.toHaveBeenCalled();
  });

  it('does not grant confirmation to company viewers without archive-maintenance scope', async () => {
    const s = setup(['payroll_edit'], false), actor = { ...s.person, loginMode: 'formal' } as const;
    s.db.user.findFirst.mockResolvedValue({ ...s.person, sysRole: 'hr_user' });
    const result = await s.service.roster(query, actor as any);
    expect(result.confirmation.canConfirm).toBe(false);
    await expect(s.service.confirmRoster({ subjectId: subject, month: query.month, sourceHash: result.sourceHash }, actor as any))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(s.db.$transaction).not.toHaveBeenCalled();
  });
});

describe('monthly payroll board projection', () => {
  it.each(['payroll_review', 'payroll_approve'])('reads valid first-month signoff for a narrow %s role', async capability => {
    const s = setup([capability], false); s.db.systemConfig.findMany.mockResolvedValue([signedRequest()]);
    s.access.readiness.mockResolvedValue({ ready: true, firstMonth: '2026-11' });
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'reconciliation')).toMatchObject({ status: 'complete', count: 0 });
    expect(s.access.readiness).toHaveBeenCalledWith(subject, s.person);
    expect(s.db.employmentRecord.findMany).not.toHaveBeenCalled(); expect(s.db.payrollStandard.findMany).not.toHaveBeenCalled();
  });
  it('does not declare an unread signoff invalid for an export-only historical participant', async () => {
    const s = setup(['payroll_export'], false); s.db.systemConfig.findMany.mockResolvedValue([signedRequest()]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    const step = result.steps.find(row => row.key === 'reconciliation');
    expect(step).toMatchObject({ status: 'unavailable', count: null });
    expect(step?.detail).not.toContain('不再作为'); expect(s.access.readiness).not.toHaveBeenCalled();
  });
  it.each([['2026-11-05'], ['2026-11-05', '2026-11-15']])('includes only assigned deductions on actual batch pay dates (%j)', async (...payDates: string[]) => {
    const s = setup(['payroll_parameter_review'], false), anotherReviewer = randomUUID();
    s.db.payrollBatch.findMany.mockResolvedValue(payDates.map(payDate => ({ versions: [{ payDate: date(payDate) }] })));
    const pending = [...payDates.map(payDate => ({ id: randomUUID(), payDate, reviewerId: hr, submittedById: employee })),
      { id: randomUUID(), payDate: payDates[0], reviewerId: anotherReviewer, submittedById: employee },
      { id: randomUUID(), payDate: '2026-11-10', reviewerId: hr, submittedById: employee }];
    s.db.payrollParameterRelease.findMany.mockImplementation(async ({ where }) => {
      if (where.status !== 'pending') return [];
      const dates = (where.OR ?? []).flatMap((entry: any) => entry.deduction?.is?.payDate?.in ?? []).map((value: Date) => value.toISOString().slice(0, 10));
      return pending.filter(row => dates.includes(row.payDate) && where.reviewerId === row.reviewerId);
    });
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'parameters')).toMatchObject({ status: 'pending', count: payDates.length, handler: s.person.name });
    expect(result.nextAction?.path).toBe('/payroll/parameter-reviews');
    const query = s.db.payrollParameterRelease.findMany.mock.calls.find(([input]: any) => input.where.status === 'pending')[0];
    expect(query.where).toMatchObject({ subjectId: subject, reviewerId: hr, submittedBy: { is: { directManagerId: hr } } });
    expect(s.db.payrollBatch.findMany.mock.calls[0][0]).toMatchObject({ where: { subjectId: subject, month: '2026-10' },
      select: { versions: { take: 1, select: { payDate: true } } } });
    expect(s.db.employmentRecord.findMany).not.toHaveBeenCalled(); expect(s.db.payrollDeductionProfile.findMany).not.toHaveBeenCalled();
  });
  it.each(['absent', 'gross-blocked', 'partly-dated'])('keeps submitted deductions actionable when batch dates are %s', async state => {
    const s = setup(['payroll_parameter_review'], false), id = randomUUID(), anotherReviewer = randomUUID();
    const batches: Array<{ versions: Array<{ payDate: Date | null }> }> = state === 'absent' ? [] : [{ versions: [{ payDate: null }] }];
    if (state === 'partly-dated') batches.push({ versions: [{ payDate: date('2026-11-05') }] });
    s.db.payrollBatch.findMany.mockResolvedValue(batches);
    const pending = [
      { id, subjectId: subject, domain: 'formal', kind: 'deduction', status: 'pending', reviewerId: hr, submittedById: employee, payDate: '2026-11-15' },
      { id: randomUUID(), subjectId: other, domain: 'formal', kind: 'deduction', status: 'pending', reviewerId: hr, submittedById: employee, payDate: '2026-11-15' },
      { id: randomUUID(), subjectId: subject, domain: 'validation', kind: 'deduction', status: 'pending', reviewerId: hr, submittedById: employee, payDate: '2026-11-15' },
      { id: randomUUID(), subjectId: subject, domain: 'formal', kind: 'deduction', status: 'pending', reviewerId: anotherReviewer, submittedById: employee, payDate: '2026-11-15' },
      { id: randomUUID(), subjectId: subject, domain: 'formal', kind: 'deduction', status: 'approved', reviewerId: hr, submittedById: employee, payDate: '2026-11-15' },
    ];
    s.db.payrollParameterRelease.findMany.mockImplementation(async ({ where }) => {
      if (where.status !== 'pending') return [];
      return pending.filter(row => row.subjectId === where.subjectId && row.domain === where.domain && row.status === where.status
        && row.reviewerId === where.reviewerId && (where.OR ?? []).some((entry: any) => entry.kind === 'deduction'
          || entry.deduction?.is && (!entry.deduction.is.payDate || entry.deduction.is.payDate.in.some((value: Date) => value.toISOString().slice(0, 10) === row.payDate))));
    });
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    const step = result.steps.find(row => row.key === 'parameters');
    expect(step).toMatchObject({ status: 'pending', count: null, handler: s.person.name,
      to: { path: '/payroll/parameter-reviews', query: { subjectId: subject, month: '2026-10', releaseId: id } } });
    expect(step?.detail).toContain('扣缴'); expect(step?.detail).toContain('待核对');
    expect(result.nextAction).toEqual(step?.to);
    const query = s.db.payrollParameterRelease.findMany.mock.calls.find(([input]: any) => input.where.status === 'pending')[0];
    expect(query.where).toMatchObject({ subjectId: subject, domain: 'formal', reviewerId: hr,
      submittedBy: { is: { directManagerId: hr, payrollGrants: { some: { subjectId: subject, revokedAt: null, capabilities: { has: 'payroll_edit' } } } } } });
    expect(query.select).toEqual({ id: true, kind: true, reviewerId: true, submittedById: true, reviewer: { select: { name: true } } });
    expect(s.db.employmentRecord.findMany).not.toHaveBeenCalled(); expect(s.db.payrollDeductionProfile.findMany).not.toHaveBeenCalled();
  });
  it('keeps undated editor materials waiting for the original supervisor rather than assigning self-review', async () => {
    const s = setup(), id = randomUUID(), supervisor = randomUUID();
    s.db.payrollParameterRelease.findMany.mockImplementation(async ({ where }) => where.status === 'pending'
      && (where.OR ?? []).some((entry: any) => entry.kind === 'deduction' || entry.deduction?.is && !entry.deduction.is.payDate)
      ? [{ id, kind: 'deduction', reviewerId: supervisor, submittedById: hr, reviewer: { name: 'Fictional supervisor' } }]
      : where.status === 'approved' && where.kind === 'rule' ? [s.release] : []);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'parameters')).toMatchObject({ status: 'waiting', count: null, handler: 'Fictional supervisor',
      to: { path: '/payroll/parameter-reviews', query: { releaseId: id } } });
  });
  it('locates the original assigned deduction after its actual date is determined', async () => {
    const s = setup(['payroll_parameter_review'], false), id = randomUUID();
    s.db.payrollBatch.findMany.mockResolvedValue([{ versions: [{ payDate: date('2026-11-05') }] }]);
    s.db.payrollParameterRelease.findMany.mockImplementation(async ({ where }) => where.status === 'pending'
      ? [{ id, kind: 'deduction', reviewerId: hr, submittedById: employee }] : []);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'parameters')).toMatchObject({ status: 'pending', count: 1,
      to: { path: '/payroll/parameter-reviews', query: { releaseId: id, month: '2026-10', subjectId: subject } } });
  });
  it.each([false, true])('hides another company conflict and blocks only a local conflict (%s)', async ownConflict => {
    const s = setup(), unrelated = randomUUID(), missing = randomUUID();
    const rows = [s.employment, ...[1, 2].map(() => ({ ...s.employment, id: randomUUID(), userId: unrelated, contractSubjectId: other,
      user: { id: unrelated, name: 'Fictional unrelated', employeeNo: 'F002' } })),
      { ...s.employment, id: randomUUID(), userId: missing, contractSubjectId: null, user: { id: missing, name: 'Fictional unassigned', employeeNo: 'F003' } }];
    if (ownConflict) rows.push({ ...s.employment, id: randomUUID() });
    s.db.employmentRecord.findMany.mockResolvedValue(rows);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.roster).toMatchObject({ conflict: ownConflict ? 1 : 0, unassigned: 0, pendingCount: 1 });
    expect(result.steps.find(row => row.key === 'roster')).toMatchObject({ status: ownConflict ? 'blocked' : 'complete', count: ownConflict ? 1 : 0 });
    if (!ownConflict) expect(result.blockedReasons.some(reason => reason.includes('候选'))).toBe(false);
  });
  it('does not mark deductions complete when only an old net snapshot remains and current people are empty', async () => {
    const s = setup(); s.db.employmentRecord.findMany.mockResolvedValue([]); s.db.user.findMany.mockResolvedValue([]);
    s.db.payrollBatch.findMany.mockResolvedValue([{ id: randomUUID(), purpose: 'reconciliation', status: 'calculated', versions: [{
      id: randomUUID(), status: 'calculated', payDate: date('2026-11-05'), issues: [], netSnapshot: netSnapshot(),
    }] }]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'deductions')).toMatchObject({ status: 'blocked', count: null });
    expect(s.db.payrollDeductionProfile.findMany).not.toHaveBeenCalled();
  });
  it('shows the comparison source blocker rather than claiming zero missing and zero differences', async () => {
    const s = setup(), reason = 'Fictional source changed; recalculate this version';
    s.db.payrollBatch.findMany.mockResolvedValue([{ id: randomUUID(), purpose: 'reconciliation', status: 'calculated', versions: [{
      id: randomUUID(), status: 'calculated', payDate: date('2026-11-05'), issues: [], netSnapshot: netSnapshot(),
    }] }]);
    s.readiness.comparisonSummary.mockResolvedValue({ total: 1, missing: 0, unexplained: 0, ready: false, fresh: false, blockedReason: reason });
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'reconciliation')).toMatchObject({ status: 'blocked', count: null, detail: reason });
  });
  it('does not let an uncreated approval step hide an actionable prerequisite', async () => {
    const s = setup(); s.access.readiness.mockResolvedValue({ ready: true, firstMonth: '2026-10' });
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.purpose).toBe('formal'); expect(result.nextAction?.path).toBe('/payroll/standards');
  });
  it.each(['pending', 'approved'])('does not prioritize another handler or a finished approval (%s)', async status => {
    const s = setup();
    s.db.payrollBatch.findMany.mockResolvedValue([{ id: randomUUID(), purpose: 'formal', status, versions: [{
      id: randomUUID(), status, payDate: date('2026-11-05'), issues: [], netSnapshot: null,
      approvalPath: [randomUUID(), randomUUID()], reviewerCount: 1, approvalStep: status === 'approved' ? 2 : 0,
    }] }]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.nextAction?.path).toBe('/payroll/standards');
  });
  it('prioritizes my pending wage approval with a real link over general prerequisites', async () => {
    const s = setup(['payroll_edit', 'payroll_review']), id = randomUUID();
    s.db.payrollBatch.findMany.mockResolvedValue([{ id, purpose: 'formal', status: 'pending', versions: [{
      id: randomUUID(), status: 'pending', payDate: date('2026-11-05'), issues: [], netSnapshot: null,
      approvalPath: [hr, randomUUID()], reviewerCount: 1, approvalStep: 0, submittedById: randomUUID(), version: 1,
    }] }]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.nextAction?.path).toBe(`/payroll/approvals/${id}`);
  });
  it.each(['payroll_export', 'payroll_settle'])('gives a narrow %s role the effective approved results without reading wage snapshots', async capability => {
    const s = setup([capability], false), id = randomUUID();
    s.db.payrollBatch.findMany.mockResolvedValue([
      { id: randomUUID(), purpose: 'formal', status: 'pending', versions: [{ id: randomUUID(), status: 'pending',
        approvalPath: [hr, randomUUID()], approvalStep: 0, reviewerCount: 1, payDate: date('2026-11-05') }] },
      { id, purpose: 'formal', status: 'approved', versions: [resultFixture(s)] },
    ]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    const settle = capability === 'payroll_settle';
    expect(result.steps.find(row => row.key === 'results')).toMatchObject({ status: settle ? 'pending' : 'waiting', to: { path: `/payroll/results/${id}` } });
    expect(result.nextAction?.path).toBe(settle ? `/payroll/results/${id}` : undefined);
    expect(result.batchProgress).toMatchObject([{ batchId: id, payslip: null, payment: { count: 1, status: settle ? 'pending' : 'waiting' } }]);
    expect(s.db.payrollBatch.findMany.mock.calls[0][0].select.versions.select.payslipPublication).toBeUndefined();
    expect(s.db.payrollPayslipPublication.findMany).not.toHaveBeenCalled();
    expect(result.steps.some(row => row.key === 'approval')).toBe(false);
    expect(s.db.payrollBatch.findMany.mock.calls[0][0].select.versions.select).toMatchObject({ netSnapshot: false, issues: false });
    expect(s.db.payrollStandard.findMany).not.toHaveBeenCalled(); expect(s.db.payrollDeductionProfile.findMany).not.toHaveBeenCalled();
  });
  it.each([{ caps: ['payroll_settle'] }, { caps: ['payroll_view', 'payroll_settle'] },
    { caps: ['payroll_edit', 'payroll_export'] }, { caps: ['payroll_view'] }])(
    'projects approved results independently from a newer draft for $caps', async ({ caps }) => {
      const s = setup(caps, false), draftId = randomUUID(), approvedId = randomUUID();
      s.db.payrollBatch.findMany.mockResolvedValue([
        { id: draftId, purpose: 'formal', status: 'draft', versions: [] },
        { id: approvedId, purpose: 'formal', status: 'approved', versions: [resultFixture(s)] },
      ]);
      const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
      const settle = caps.includes('payroll_settle'), editable = caps.includes('payroll_edit');
      const path = `/payroll/${settle ? 'results' : 'batches'}/${approvedId}`;
      expect(result.steps.find(row => row.key === 'results')).toMatchObject({ status: settle || editable ? 'pending' : 'waiting',
        to: { path, query: { subjectId: subject, month: '2026-10' } } });
      if (settle || editable) expect(result.nextAction?.path).toBe(path);
      if (caps.some(cap => ['payroll_view', 'payroll_edit'].includes(cap))) {
        expect(result.steps.find(row => row.key === 'calculation')?.to?.path).toBe(`/payroll/batches/${draftId}`);
        expect(result.steps.find(row => row.key === 'approval')?.status).not.toBe('complete');
      }
      expect(JSON.stringify(result)).not.toMatch(/netSnapshot|gross|incomeTax|fixedMonthly|83\.00/);
    });
  it.each([{ caps: ['payroll_settle'] }, { caps: ['payroll_view', 'payroll_settle'] }])('skips non-final and historical versions when projecting results for $caps', async ({ caps }) => {
    const s = setup(caps, false), approvedId = randomUUID();
    const version = (status: string) => ({ id: randomUUID(), status, approvalPath: [randomUUID(), randomUUID()],
      approvalStep: status === 'approved' ? 2 : 0, reviewerCount: 1, payDate: date('2026-11-05') });
    s.db.payrollBatch.findMany.mockResolvedValue([
      { id: randomUUID(), purpose: 'reconciliation', status: 'approved', versions: [version('approved')] },
      { id: randomUUID(), purpose: 'formal', status: 'voided', versions: [version('approved')] },
      { id: randomUUID(), purpose: 'formal', status: 'calculated', versions: [version('calculated')] },
      { id: randomUUID(), purpose: 'formal', status: 'approved', versions: [version('returned')] },
      { id: randomUUID(), purpose: 'formal', status: 'closed', versions: [version('approved')] },
      { id: approvedId, purpose: 'formal', status: 'approved', versions: [resultFixture(s)] },
    ]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'results')).toMatchObject({ status: 'pending', to: { path: `/payroll/results/${approvedId}` } });
    expect(result.nextAction?.path).toBe(`/payroll/results/${approvedId}`);
    expect(JSON.stringify(result)).not.toMatch(/netSnapshot|gross|incomeTax|fixedMonthly/);
    const query = s.db.payrollBatch.findMany.mock.calls[0][0];
    expect(query.where).toMatchObject({ subjectId: subject, month: '2026-10' });
    expect(query.select.versions).toMatchObject({ orderBy: { version: 'desc' }, take: 1 });
  });
  it.each([{ issues: ['missing'] }, { netSnapshot: null }, { gross: null }, { _count: { lines: 1 } }])(
    'does not offer submission on a blocked calculation %j', async invalid => {
      const s = setup();
      const version = { ...resultFixture(s), status: 'calculated', gross: '100', issues: [], _count: { lines: 0 },
        netSnapshot: netSnapshot(), ...invalid };
      s.db.payrollBatch.findMany.mockResolvedValue([{ id: randomUUID(), purpose: 'formal', status: 'calculated', versions: [version] }]);
      const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
      expect(result.batchProgress[0].approval).toMatchObject({ status: 'waiting', to: { label: '查看核算' } });
    });
  it('separates the paid original from the pending correction and lets an editor reach only the approved payslip', async () => {
    const s = setup(['payroll_edit'], false), original = randomUUID(), correction = randomUUID();
    const version = resultFixture(s, 1, 0);
    s.db.payrollBatch.findMany.mockResolvedValue([
      { id: correction, correctionOfId: original, purpose: 'formal', status: 'pending', versions: [{
        ...approvedVersion(), version: 1, status: 'pending', approvalStep: 1, approvedAt: null,
      }] },
      { id: original, purpose: 'formal', status: 'approved', versions: [version] },
    ]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.batchProgress).toMatchObject([
      { batchId: correction, correction: true, version: 1, purpose: 'formal', payslip: null, payment: null,
        approval: { status: 'waiting', count: 1, to: { path: `/payroll/batches/${correction}` } } },
      { batchId: original, correction: false, version: 2, approval: { status: 'complete', count: 0 },
        payslip: { status: 'pending', count: 1, to: { path: `/payroll/batches/${original}`, label: '去发布工资条' } },
        payment: { status: 'complete', count: 0, to: { path: `/payroll/batches/${original}` } } },
    ]);
    expect(result.nextAction?.path).toBe(`/payroll/batches/${original}`);
    expect(JSON.stringify(result.batchProgress)).not.toMatch(/\/payroll\/results|employeeId|gross|incomeTax|netSnapshot|approvalPath/);
  });
  it('keeps a viewer read-only across pending corrections, published versions and a registration still outstanding', async () => {
    const s = setup(['payroll_view'], false), id = randomUUID();
    const version = resultFixture(s, 0, 1);
    s.db.payrollPayslipPublication.findMany.mockResolvedValue([{ versionId: version.id, _count: { receipts: 1 } }]);
    s.db.payrollBatch.findMany.mockResolvedValue([
      { id: randomUUID(), correctionOfId: id, purpose: 'formal', status: 'pending', versions: [{
        ...approvedVersion(), status: 'pending', approvalStep: 0, approvedAt: null,
      }] },
      { id, purpose: 'formal', status: 'approved', versions: [version] },
    ]);
    const read = () => s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    const result = await read();
    expect(result.batchProgress[1]).toMatchObject({ payslip: { count: 0, status: 'complete' },
      payment: { count: 1, status: 'waiting', to: { label: '查看发放进度' } } });
    expect(result.steps.filter(step => ['results', 'approval'].includes(step.key)).map(step => step.status)).toEqual(['waiting', 'waiting']);
    expect(JSON.stringify(result.batchProgress)).not.toMatch(/去登记实发|去发布工资条|待我办理/);
    s.db.$queryRaw.mockResolvedValue([{ id: version.id, paid: 1, unpaid: 0, total: 1, cancelled: 0 }]);
    expect((await read()).steps.find(step => step.key === 'results')?.status).toBe('waiting');
  });
  it('closes registration after the last payment without counting cancelled arrangements as paid or waiting', async () => {
    const s = setup(['payroll_edit', 'payroll_settle']), id = randomUUID();
    const version = resultFixture(s, 1, 0, 1);
    s.db.payrollPayslipPublication.findMany.mockResolvedValue([{ versionId: version.id, _count: { receipts: 2 } }]);
    s.db.payrollBatch.findMany.mockResolvedValue([{ id, purpose: 'formal', status: 'approved', versions: [version] }]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.batchProgress[0]).toMatchObject({ payment: { status: 'complete', count: 0, detail: '已登记 1 人，已撤销 1 人' },
      payslip: { status: 'complete', count: 0 } });
    expect(result.steps.find(step => step.key === 'results')).toMatchObject({ status: 'complete', count: 0 });
  });
  it('displays a partial publication or missing payment evidence as unverified, never as a completed task', async () => {
    const s = setup(['payroll_edit', 'payroll_settle']), id = randomUUID();
    const version = resultFixture(s, 1, 1);
    s.db.payrollPayslipPublication.findMany.mockResolvedValue([{ versionId: version.id, _count: { receipts: 1 } }]);
    s.db.payrollBatch.findMany.mockResolvedValue([{ id, purpose: 'formal', status: 'approved', versions: [version] }]);
    const read = () => s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect((await read()).batchProgress[0]).toMatchObject({ payment: { status: 'pending', count: 1 }, payslip: { status: 'unavailable', count: null } });
    s.db.$queryRaw.mockResolvedValue([]);
    expect((await read()).batchProgress[0]).toMatchObject({ payment: { status: 'unavailable', count: null }, payslip: { status: 'unavailable', count: null } });
  });
  it('excludes an invalid decision chain, an unassigned review step and a voided version for a settlement grant', async () => {
    const s = setup(['payroll_settle'], false), version = approvedVersion();
    s.db.payrollBatch.findMany.mockResolvedValue([
      { id: randomUUID(), purpose: 'formal', status: 'approved', versions: [{ ...version, decisions: [] }] },
      { id: randomUUID(), purpose: 'formal', status: 'pending', versions: [{ ...version, status: 'pending', approvalPath: [hr, employee], approvalStep: 0 }] },
      { id: randomUUID(), purpose: 'formal', status: 'approved', versions: [{ ...version, voidedAt: new Date() }] },
    ]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.batchProgress).toEqual([]);
    expect(result.nextAction).toBeNull();
    expect(s.db.$queryRaw).not.toHaveBeenCalled();
  });
  it('does not turn an unrelated approved version into results access for a reviewer', async () => {
    const s = setup(['payroll_review'], false);
    s.db.payrollBatch.findMany.mockResolvedValue([{ id: randomUUID(), purpose: 'formal', status: 'approved', versions: [{
      id: randomUUID(), status: 'approved', approvalPath: [randomUUID(), randomUUID()], approvalStep: 2, reviewerCount: 1,
    }] }]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'results')).toBeUndefined();
    expect(result.nextAction).toBeNull();
  });
  it('rejects board access when the subject grant is absent or revoked during projection', async () => {
    const s = setup(['payroll_view', 'payroll_settle'], false);
    await expect(s.service.board({ subjectId: other, month: '2026-10' }, s.person as any)).rejects.toBeInstanceOf(ForbiddenException);
    s.access.getAccess.mockResolvedValueOnce({ enabled: true, subjects: [{ id: subject, capabilities: ['payroll_view', 'payroll_settle'] }] })
      .mockResolvedValue({ enabled: true, subjects: [] });
    await expect(s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any)).rejects.toBeInstanceOf(ForbiddenException);
  });
  it.each(['pending', 'voided', 'reconciliation'])('does not expose a %s result as downloadable to an export-only role', async kind => {
    const s = setup(['payroll_export'], false);
    s.db.payrollBatch.findMany.mockResolvedValue([{ id: randomUUID(), purpose: kind === 'reconciliation' ? 'reconciliation' : 'formal',
      status: kind === 'pending' ? 'pending' : kind === 'voided' ? 'voided' : 'approved', versions: [{
        id: randomUUID(), status: kind === 'pending' ? 'pending' : 'approved', approvalPath: [hr, randomUUID()],
        reviewerCount: 1, approvalStep: kind === 'pending' ? 0 : 2, payDate: date('2026-11-05'),
      }] }]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'results')?.to).toBeFalsy();
    expect(result.nextAction).toBeNull();
    expect(s.db.payrollBatch.findMany.mock.calls[0][0].select.versions.select.netSnapshot).toBe(false);
  });
  it.each([false, true])('checks approved fixed included performance without requiring a manual result (manual conflict: %s)', async manualConflict => {
    const s = setup();
    if (manualConflict) {
      s.policy.config.performance = { '2026-10': { sourceKind: 'manual', manualAmounts: { [employee]: '0.00' }, evidenceRef: 'Fictional' } };
      s.release.snapshotHash = payrollHash(payrollParameterDefinition('rule', s.policy));
    }
    const standard = { id: randomUUID(), subjectId: subject, domain: 'formal', employeeId: employee, status: 'active', version: 1,
      effectiveFrom: date('2026-10-01'), effectiveTo: null, fixedMonthly: { toString: () => '10000.00' }, performanceBase: null,
      performanceMode: 'included_fixed', evidence: 'Fictional' };
    s.db.payrollStandard.findMany.mockResolvedValue([standard]);
    s.db.payrollParameterRelease.findMany.mockImplementation(async ({ where }) => where.status !== 'approved' ? [] : where.kind === 'rule' ? [s.release]
      : where.kind === 'standard' ? [{ standardId: standard.id, previousParameterId: null, parameterVersion: 1,
        snapshotHash: payrollHash(payrollParameterDefinition('standard', standard as any)) }] : []);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'standards')).toMatchObject(manualConflict
      ? { status: 'blocked', count: 1 } : { status: 'complete', count: 0 });
  });
  it('does not call one available standard complete when another employee is missing one', async () => {
    const s = setup(), second = randomUUID();
    s.policy.config.employeeScope.employeeIds.push(second); s.release.snapshotHash = payrollHash(payrollParameterDefinition('rule', s.policy));
    s.db.employmentRecord.findMany.mockResolvedValue([s.employment, { ...s.employment, id: randomUUID(), userId: second,
      user: { id: second, name: 'Fictional second', employeeNo: 'F002' } }]);
    const standard: any = { id: randomUUID(), subjectId: subject, domain: 'formal', employeeId: employee, status: 'active', version: 1,
      effectiveFrom: date('2026-10-01'), effectiveTo: null, fixedMonthly: { toString: () => '5000.00' }, performanceBase: null, performanceMode: 'none', evidence: 'Fictional' };
    s.db.payrollStandard.findMany.mockResolvedValue([standard]);
    s.db.payrollParameterRelease.findMany.mockImplementation(async ({ where }) => where.status !== 'approved' ? [] : where.kind === 'rule' ? [s.release]
      : where.kind === 'standard' ? [{ standardId: standard.id, previousParameterId: null, parameterVersion: 1,
        snapshotHash: payrollHash(payrollParameterDefinition('standard', standard)) }] : []);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.roster.included).toBe(2);
    expect(result.steps.find(row => row.key === 'standards')).toMatchObject({
      status: 'blocked', count: 1, standardEmployeeIds: [second], to: { query: { tab: 'standards' } },
    });
    expect(result.nextAction?.query).toMatchObject({ subjectId: subject, month: '2026-10' });
    expect(result.purpose).toBe('reconciliation'); expect(JSON.stringify(result)).not.toContain('fixedMonthly');
  });
  it('sends a missing work calendar to the company rule without counting each employee as a missing standard', async () => {
    const s = setup();
    s.policy.config.fixedSalaryBasis = 'monthly_workdays';
    s.release.snapshotHash = payrollHash(payrollParameterDefinition('rule', s.policy));
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'standards')).toMatchObject({
      status: 'blocked', count: null, to: { label: '补本月日历', query: { focus: 'calendar', tab: 'rules' } },
    });
  });
  it('restricts parameter reviewers to assigned pending materials without querying workforce or wages', async () => {
    const s = setup(['payroll_parameter_review'], false);
    s.db.payrollParameterRelease.findMany.mockResolvedValue([]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.canReadRoster).toBe(false); expect(result.roster.included).toBeNull();
    expect(s.db.employmentRecord.findMany).not.toHaveBeenCalled(); expect(s.db.payrollStandard.findMany).not.toHaveBeenCalled();
    const step = result.steps.find(row => row.key === 'parameters');
    expect(step).toMatchObject({ status: 'unavailable', count: null, to: { path: '/payroll/parameter-reviews' } });
    expect(step?.detail).toContain('扣缴'); expect(step?.detail).toContain('待核对');
  });
  it('keeps attendance-only authorization out of wages and readiness records', async () => {
    const s = setup(['attendance_edit'], false);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.canReadRoster).toBe(true);
    expect(s.db.payrollStandard.findMany).not.toHaveBeenCalled(); expect(s.db.payrollDeductionProfile.findMany).not.toHaveBeenCalled();
    expect(s.db.payrollBatch.findMany).not.toHaveBeenCalled(); expect(s.db.systemConfig.findMany).not.toHaveBeenCalled();
    expect(result.steps.find(row => row.key === 'attendance')?.to?.path).toBe('/payroll/attendance');
  });
  it('propagates a failed source read instead of converting an unavailable count to zero', async () => {
    const s = setup(); s.db.payrollStandard.findMany.mockRejectedValue(new Error('source unavailable'));
    await expect(s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any)).rejects.toThrow('source unavailable');
  });
  it('prioritizes a genuine month blocker over unrelated candidate attention', async () => {
    const s = setup(), unassigned = randomUUID();
    s.db.employmentRecord.findMany.mockResolvedValue([s.employment, { ...s.employment, id: randomUUID(), userId: unassigned, contractSubjectId: null,
      user: { id: unassigned, name: 'Fictional unassigned', employeeNo: 'F-UNASSIGNED' } }]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'roster')?.status).toBe('complete');
    expect(result.roster.pendingCount).toBe(1);
    expect(result.steps.find(row => row.key === 'standards')?.status).toBe('blocked');
    expect(result.nextAction?.label).toBe('核对工资标准');
  });
  it('does not describe a gross-only calculation as completed net pay', async () => {
    const s = setup();
    s.db.payrollBatch.findMany.mockResolvedValue([{ id: randomUUID(), purpose: 'reconciliation', status: 'calculated', versions: [{
      id: randomUUID(), status: 'calculated', payDate: date('2026-11-10'), issues: [], netSnapshot: null,
    }] }]);
    const result = await s.service.board({ subjectId: subject, month: '2026-10' }, s.person as any);
    expect(result.steps.find(row => row.key === 'calculation')?.status).not.toBe('complete');
    expect(result.steps.find(row => row.key === 'reconciliation')?.to?.query).toMatchObject({ month: '2026-10', subjectId: subject });
    expect(s.readiness.comparisonSummary).not.toHaveBeenCalled();
  });
});
