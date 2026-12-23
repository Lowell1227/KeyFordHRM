import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '@/common/types/auth.types';
import { PayrollDataService } from './payroll-data.service';
import { payrollAttendanceHash } from './payroll-attendance-integrity';
import { normalizeAttendance, PayrollAttendanceInput } from './payroll-attendance-normalizer';
import { assertPayrollGrant, payrollAccess } from './payroll-access';
import { randomUUID } from 'node:crypto';
import { payrollHash } from './payroll-transaction';
import { payrollParameterDefinition } from './payroll-parameter-definition';
import { fictionalDeductionsInput } from './payroll-deductions-preview.fixture';

const subject = 'subject', other = 'other-subject', month = '2026-11';
const actor = { id: 'editor' } as AuthUser;
const secondEditor = { id: 'second-editor' } as AuthUser;
const finance = { id: 'finance' } as AuthUser;
const outsider = { id: 'outsider', sysRole: 'system_admin', canViewAll: true } as AuthUser;
const date = (day: string) => new Date(`${day}T00:00:00.000Z`);
const scope = { employeeIds: ['employee-a'], from: '2026-11-30', to: '2026-11-30' };

function clone<T>(value: T): T {
  if (value instanceof Date) return new Date(value) as T;
  if (value instanceof Prisma.Decimal) return new Prisma.Decimal(value) as T;
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)])) as T;
  return value;
}
function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([key, value]: [string, any]) => {
    if (key === 'AND') return value.every((part: any) => matches(row, part));
    if (key === 'OR') return value.some((part: any) => matches(row, part));
    if (key === 'user' || key === 'employee') return matches(row[key], value.is ?? value);
    if (key.includes('_') && value && typeof value === 'object') return matches(row, value);
    const actual = row[key];
    if (!value || typeof value !== 'object' || value instanceof Date) return actual instanceof Date ? +actual === +value : actual === value;
    if ('in' in value) return value.in.includes(actual);
    if ('lte' in value && !(actual <= value.lte)) return false;
    if ('gte' in value && !(actual >= value.gte)) return false;
    if ('gt' in value && !(actual > value.gt)) return false;
    if ('not' in value) return actual !== value.not;
    return true;
  });
}
function project(row: any, select: any): any {
  if (!row) return null;
  if (!select) return clone(row);
  return Object.fromEntries(Object.entries(select).filter(([, enabled]) => enabled).map(([key, value]: [string, any]) =>
    [key, value === true ? clone(row[key]) : project(row[key], value.select)]));
}
function employment(employeeId: string, patch: any = {}) {
  return { id: `employment:${employeeId}`, userId: employeeId, contractSubjectId: subject,
    effectiveFrom: date('2026-11-29'), effectiveTo: null, entryDate: date('2026-11-29'), leaveDate: null,
    employeeStatus: 'active', createdAt: date('2026-11-01'), employeeNo: employeeId, sourceRequestId: null,
    user: { id: employeeId, name: employeeId, employeeNo: employeeId, accountType: 'employee', deletedAt: null, privateWage: 'never expose' }, ...patch };
}
function attendance(employeeIds = ['employee-a', 'employee-b'], days = ['2026-11-29', '2026-11-30']): PayrollAttendanceInput {
  const expected = employeeIds.flatMap(employeeId => days.map(workDate => ({ employeeId, workDate, required: true, units: '1' })));
  return { month, expected, records: expected.map(row => ({ employeeId: row.employeeId, workDate: row.workDate,
    sourceId: `${row.employeeId}:${row.workDate}`, sourceVersion: 1, startsAt: `${row.workDate}T09:00:00+08:00`,
    endsAt: `${row.workDate}T17:00:00+08:00`, type: 'normal', state: 'effective', hours: '8', unit: 'hour' })) };
}
const request = (sourceKey = 'full', input = attendance(), patch: any = {}) => ({ subjectId: subject, month, sourceKey, input, complete: true, ...patch });

// Prisma persistence is doubled. Normalization, employment selection, and capability decisions remain real.
function setup() {
  const state = { employments: [employment('employee-a'), employment('employee-b')], snapshots: [] as any[], standards: [] as any[],
    policies: [] as any[], releases: [] as any[], events: [] as any[], adjustments: [] as any[], adjustmentRequests: [] as any[],
    locked: [{ id: 'locked', sources: { original: true }, status: 'approved' }],
    grants: [{ userId: actor.id, subjectId: subject, capabilities: ['attendance_edit', 'attendance_seal', 'payroll_edit'], revokedAt: null },
      { userId: finance.id, subjectId: subject, capabilities: ['payroll_settle'], revokedAt: null }] };
  const model = (name: 'snapshots' | 'standards' | 'policies') => ({
    findUnique: jest.fn(async ({ where, select }) => project(state[name].find(row => matches(row, where)), select)),
    findFirst: jest.fn(async ({ where, orderBy }) => project(state[name].filter(row => matches(row, where))
      .sort((a, b) => orderBy?.version === 'desc' ? b.version - a.version : 0)[0], null)),
    findMany: jest.fn(async ({ where, select }) => state[name].filter(row => matches(row, where)).map(row => project(row, select))),
    create: jest.fn(async ({ data }) => { const row = { id: `${name}:${state[name].length + 1}`, status: 'draft', review: [],
      createdAt: date('2026-11-22'), activatedAt: null, ...clone(data) }; state[name].push(row); return clone(row); }),
    update: jest.fn(async ({ where, data }) => { const row = state[name].find(row => matches(row, where)); Object.assign(row, clone(data)); return clone(row); }),
  });
  const tx = { $queryRaw: jest.fn().mockResolvedValue([]), payrollAttendanceSnapshot: model('snapshots'), payrollStandard: model('standards'), payrollPolicy: model('policies'),
    payrollAdjustment: {
      findUnique: jest.fn(async ({ where }) => clone(state.adjustments.find(row => matches(row, where)) ?? null)),
      findMany: jest.fn(async ({ where }) => clone(state.adjustments.filter(row => matches(row, where)))),
      create: jest.fn(async ({ data }) => {
        const row = { id: randomUUID(), createdAt: date('2026-11-22'), ...clone(data) };
        state.adjustments.push(row);
        return clone(row);
      }),
    },
    payrollAdjustmentRequest: {
      findUnique: jest.fn(async ({ where }) => {
        const request = state.adjustmentRequests.find(row => matches(row, where));
        return request ? clone({ ...request, adjustment: state.adjustments.find(row => row.id === request.adjustmentId) }) : null;
      }),
      create: jest.fn(async ({ data }) => { state.adjustmentRequests.push(clone(data)); return clone(data); }),
    },
    payrollParameterRelease: { findFirst: jest.fn(async () => null), findMany: jest.fn(async ({ where, select }) => state.releases.filter(row => matches(row, where)).map(row => project(row, select))) },
    systemConfig: { findUnique: jest.fn(async () => ({ value: { subjectIds: [subject], employeeIds: ['employee-a', 'employee-b'] } })) },
    user: { count: jest.fn(async ({ where }) => new Set(state.employments.filter(row => matches(row.user, where)).map(row => row.userId)).size) },
    employmentRecord: { findMany: jest.fn(async ({ where, select }) => state.employments.filter(row => matches(row, where)).map(row => project(row, select))),
      findFirst: jest.fn(async ({ where }) => state.employments.find(row => matches(row, where)) ?? null) },
    payrollEvent: { create: jest.fn(async ({ data }) => { state.events.push(clone(data)); return clone(data); }) },
    payrollVersion: { update: jest.fn(() => { throw new Error('Frozen payroll versions must not be rewritten'); }) },
  };
  const prisma = { ...tx, $transaction: jest.fn(async callback => { const before = clone(state);
    try { return await callback(tx); } catch (error) { Object.assign(state, before); throw error; } }) };
  const access = { getAccess: jest.fn(async user => payrollAccess(user, state.grants, true)),
    assert: jest.fn(async (_tx, user, subjectId, capability) => assertPayrollGrant(user, state.grants, subjectId, capability, true)),
    maintenancePurpose: jest.fn(() => 'validation'),
    assertDomain: jest.fn(async (_tx, domain) => { if (domain !== 'validation') throw new ForbiddenException('Domain denied'); return 'validation'; }) };
  const service = new PayrollDataService(prisma as any, access as any);
  return { state, tx, prisma, access, service };
}

describe('PayrollDataService adjustment requests', () => {
  const adjustment = () => ({ subjectId: subject, employeeId: 'employee-a', month, itemCode: 'adjustment', amount: '25.00',
    reason: 'Fictional adjustment', reference: 'Fictional approval', sourceKey: 'approved-form-15#1', requestId: randomUUID() });
  const add = (s: ReturnType<typeof setup>, input: ReturnType<typeof adjustment>, user = actor) => s.service.addAdjustment(input, user);

  it('returns the original adjustment for a normalized replay without adding money or audit records', async () => {
    const s = setup(), input = adjustment();
    const first = await s.service.addAdjustment(input, actor);
    expect(await add(s, { ...input, amount: '25', reason: ' Fictional adjustment ', sourceKey: ' approved-form-15#1 ' })).toEqual(first);
    expect(s.state.adjustments).toHaveLength(1);
    expect(s.state.events).toHaveLength(1);
    expect(s.state.events[0]).toMatchObject({ action: 'adjustment_recorded', metadata: { adjustmentId: first.id } });
  });

  it('rejects changing an existing request even when the new source has no adjustment', async () => {
    const s = setup(), input = adjustment();
    await s.service.addAdjustment(input, actor);
    await expect(add(s, { ...input, sourceKey: 'approved-form-15#2' })).rejects.toThrow(ConflictException);
    expect(s.state.adjustments).toHaveLength(1);
  });

  it.each([{ month: '2026-12' }, { itemCode: 'fixed' }, { amount: '30.00' }])(
    'rejects reusing the same source with changed allocation or amount %p', async changed => {
      const s = setup(), input = adjustment();
      await s.service.addAdjustment(input, actor);
      await expect(add(s, { ...input, ...changed, requestId: randomUUID() })).rejects.toThrow(ConflictException);
      expect(s.state.adjustments).toHaveLength(1);
    },
  );

  it('recognizes the same source from another authorized editor and remembers that editor’s request', async () => {
    const s = setup(), input = adjustment();
    s.state.grants.push({ ...s.state.grants[0], userId: secondEditor.id });
    const first = await s.service.addAdjustment(input, actor);
    const repeat = { ...input, requestId: randomUUID() };
    expect(await s.service.addAdjustment(repeat, secondEditor)).toEqual(first);
    expect(await s.service.addAdjustment(repeat, secondEditor)).toEqual(first);
    await expect(add(s, { ...repeat, sourceKey: 'approved-form-15#2' }, secondEditor)).rejects.toThrow(ConflictException);
    expect(s.state.adjustments).toHaveLength(1);
    expect(s.state.events).toHaveLength(1);
  });

  it('allows distinct lines from the same approval document', async () => {
    const s = setup(), input = adjustment();
    await s.service.addAdjustment(input, actor);
    await add(s, { ...input, sourceKey: 'approved-form-15#2', requestId: randomUUID() });
    expect(s.state.adjustments).toHaveLength(2);
    expect(s.state.events).toHaveLength(2);
  });

  it('denies a replay after the editor loses the grant', async () => {
    const s = setup(), input = adjustment();
    await s.service.addAdjustment(input, actor);
    s.state.grants = [];
    await expect(s.service.addAdjustment(input, actor)).rejects.toThrow(ForbiddenException);
    expect(s.state.adjustments).toHaveLength(1);
  });

  it('reads legacy adjustments with null keys and does not infer a source from shared evidence', async () => {
    const s = setup(), input = adjustment();
    const { requestId: _requestId, ...legacy } = input;
    s.state.adjustments.push({ ...legacy, id: 'legacy', domain: 'validation', createdById: actor.id, sourceKey: null });
    expect(await s.service.adjustments(subject, month, actor)).toEqual([expect.objectContaining({ id: 'legacy', sourceKey: null })]);
    await s.service.addAdjustment(input, actor);
    expect(s.state.adjustments).toHaveLength(2);
    expect(s.state.adjustments[0]).toMatchObject({ id: 'legacy', sourceKey: null });
  });
});

describe('PayrollDataService focused regressions', () => {
  it.each(['sync', 'review', 'seal', 'saveStandard', 'saveRule', 'saveDeductions', 'clone', 'disable', 'confirmOpening', 'addAdjustment'])(
    'fences %s after the subject lock, rejecting stale authorization before modifying payroll data', async operation => {
      const s = setup();
      s.state.snapshots.push({ id: 'snapshot', subjectId: subject, domain: 'validation' });
      s.state.standards.push({ id: 'standard', subjectId: subject, domain: 'validation' });
      const before = clone(s.state);
      s.tx.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) => {
        if (sql.join('').trimStart().startsWith('SELECT "id" FROM "payroll_grants"')) throw { code: 'P2010', meta: { code: '40001' } };
        return [];
      });
      const actions: Record<string, () => Promise<unknown>> = {
        sync: () => s.service.sync(request(), actor), review: () => s.service.review('snapshot', { note: 'Fictional' }, actor),
        seal: () => s.service.seal('snapshot', 1, actor),
        saveStandard: () => s.service.saveStandard({ subjectId: subject } as any, actor),
        saveRule: () => s.service.saveRule({ subjectId: subject } as any, actor),
        saveDeductions: () => s.service.saveDeductions({ subjectId: subject } as any, actor),
        clone: () => s.service.clone('standard', 'standard', actor), disable: () => s.service.disable('standard', 'standard', actor),
        confirmOpening: () => s.service.confirmOpening({ subjectId: subject } as any, finance),
        addAdjustment: () => s.service.addAdjustment({ subjectId: subject } as any, actor),
      };
      await expect(actions[operation]()).rejects.toThrow(ConflictException);
      const queries = s.tx.$queryRaw.mock.calls.map(call => call[0].join(''));
      expect(queries).toHaveLength(3); expect(queries[0]).toContain('pg_advisory_xact_lock');
      expect(queries[1]).toContain('FROM "users"'); expect(queries[2]).toContain('FROM "payroll_grants"');
      expect(s.access.assert.mock.invocationCallOrder[0]).toBeLessThan(s.tx.$queryRaw.mock.invocationCallOrder[0]);
      expect(s.state).toEqual(before);
    });
  function formalSetup() {
    const s = setup(), ids = [randomUUID(), randomUUID()];
    s.state.employments = ids.map(id => employment(id));
    s.access.maintenancePurpose.mockReturnValue('formal'); s.access.assertDomain.mockImplementation(async () => 'formal');
    const policy: any = { id: 'scope', subjectId: subject, domain: 'formal', status: 'active', version: 1,
      effectiveFrom: date('2026-11-01'), effectiveTo: null, config: { employeeScope: { employeeIds: ids, evidenceRef: 'Fictional approved assignment' } } };
    s.state.policies.push(policy); s.state.releases.push({ subjectId: subject, domain: 'formal', kind: 'rule', status: 'approved', ruleId: policy.id,
      previousParameterId: null, parameterVersion: 1, snapshotHash: payrollHash(payrollParameterDefinition('rule', policy)) });
    return { ...s, ids, input: request('formal-forged-complete', attendance(ids)) };
  }
  it('rejects client-provided formal attendance even when complete=true and scope is valid', async () => {
    const s = formalSetup();
    await expect(s.service.sync(s.input, actor)).rejects.toThrow(ForbiddenException);
    expect(s.state.snapshots).toEqual([]);
  });
  it('runs the verified-sync callback after grant/domain/lock but before eligible or payload reads', async () => {
    const s = formalSetup(); s.tx.employmentRecord.findMany.mockClear();
    const verify = jest.fn(async tx => {
      expect(tx).toBe(s.tx); expect(s.access.assert).toHaveBeenCalled(); expect(s.access.assertDomain).toHaveBeenCalled();
      expect(s.tx.$queryRaw).toHaveBeenCalled(); expect(s.tx.employmentRecord.findMany).not.toHaveBeenCalled();
      throw new ConflictException('Fictional source identity changed');
    });
    await expect(s.service.syncVerified(s.input, actor, verify)).rejects.toThrow(ConflictException);
    expect(verify).toHaveBeenCalledTimes(1); expect(s.state.snapshots).toEqual([]);
  });
  it('accepts only a real verified-sync function and persists a verified formal response atomically', async () => {
    const s = formalSetup();
    await expect(s.service.syncVerified(s.input, actor, undefined as any)).rejects.toThrow(ForbiddenException);
    const verify = jest.fn(async () => undefined);
    expect((await s.service.syncVerified(s.input, actor, verify)).domain).toBe('formal');
    expect(verify).toHaveBeenCalledTimes(1); expect(s.state.snapshots).toHaveLength(1);
    expect(s.state.snapshots[0].payload.sync.complete).toBe(true);
  });
  it('stores server-returned source evidence in the original snapshot create and its content hash', async () => {
    const s = formalSetup(), evidence = { sourceState: { schema: 1, cursor: 'fictional-v2' }, contextHash: 'fictional-reviewed-context' };
    const verify = jest.fn(async tx => { expect(tx).toBe(s.tx); expect(s.tx.$queryRaw).toHaveBeenCalled(); return evidence; });
    const row = await s.service.syncVerified(s.input, actor, verify);
    expect(row.payload).toMatchObject({ dingtalk: evidence }); expect(row.sourceHash).toBe(payrollAttendanceHash(row.payload));
    expect(s.tx.payrollAttendanceSnapshot.create).toHaveBeenCalledTimes(1); expect(s.tx.payrollAttendanceSnapshot.update).not.toHaveBeenCalled();
    expect(s.state.snapshots[0].payload.dingtalk).toEqual(evidence);
  });
  it('does not retain source evidence or the attendance snapshot when the containing transaction fails', async () => {
    const s = formalSetup(), evidence = { sourceState: { schema: 1, cursor: 'fictional-v2' } };
    s.tx.payrollEvent.create.mockImplementation(async () => { throw new ConflictException('Fictional audit failure'); });
    await expect(s.service.syncVerified(s.input, actor, async () => evidence)).rejects.toThrow(ConflictException);
    expect(s.tx.payrollAttendanceSnapshot.create.mock.calls[0][0].data.payload.dingtalk).toEqual(evidence);
    expect(s.state.snapshots).toEqual([]); expect(s.state.events).toEqual([]);
  });
  it('includes server evidence in replay identity and never trusts client-supplied evidence', async () => {
    const s = formalSetup(), evidence = { sourceState: { cursor: 'fictional-v2' } };
    const first = await s.service.syncVerified(s.input, actor, async () => evidence);
    expect((await s.service.syncVerified(s.input, actor, async () => evidence)).id).toBe(first.id);
    await expect(s.service.syncVerified(s.input, actor, async () => ({ sourceState: { cursor: 'changed' } }))).rejects.toThrow(ConflictException);
    expect(s.state.snapshots).toHaveLength(1);
    const preview = setup(), input: any = request('untrusted-evidence'); input.dingtalk = evidence; input.sourceEvidence = evidence;
    expect((await preview.service.sync(input, actor)).payload).not.toHaveProperty('dingtalk');
  });
  it('discovers local employees before a wage rule exists', async () => {
    const s = setup(); s.access.maintenancePurpose.mockReturnValue('formal');
    s.access.assertDomain.mockImplementation(async () => 'formal');
    expect((await s.service.employees(subject, month, actor)).map(row => row.id)).toEqual(['employee-a', 'employee-b']);
  });
  it('lists minimal employee-scope candidates only for subject payroll editors who can maintain HR archives', async () => {
    const s = setup();
    await expect(s.service.employeeScopeCandidates(subject, month, actor)).rejects.toThrow(ForbiddenException);
    expect(s.tx.employmentRecord.findMany).not.toHaveBeenCalled();
    const hr = { ...actor, sysRole: 'hr_user', hrCapabilities: ['employee_archive_edit'] } as AuthUser;
    await expect(s.service.employeeScopeCandidates(other, month, hr)).rejects.toThrow(ForbiddenException);
    s.state.employments[0].contractSubjectId = other;
    const result = await s.service.employeeScopeCandidates(subject, month, hr);
    expect(result).toEqual([{ id: 'employee-b', name: 'employee-b', employeeNo: 'employee-b', affiliationCompanyIds: [subject] }]);
    expect(JSON.stringify(result)).not.toContain('privateWage');
  });
  it('limits formal candidates to employee archives while keeping historical resignations and isolated fixtures', async () => {
    const s = formalSetup(), hr = { ...actor, sysRole: 'hr_user', hrCapabilities: ['employee_archive_edit'] } as AuthUser;
    const retained = s.state.employments[0];
    Object.assign(retained, { employeeStatus: 'resigned', leaveDate: date('2026-11-29') });
    Object.assign(retained.user, { status: 'resigned', archivedAt: date('2026-12-01') });
    s.state.employments[1].user.accountType = 'test';
    for (const patch of [{ accountType: 'service' }, { deletedAt: date('2026-11-01') }]) {
      const row = employment(randomUUID()); Object.assign(row.user, patch); s.state.employments.push(row);
    }
    expect((await s.service.employeeScopeCandidates(subject, month, hr)).map(row => row.id)).toEqual([retained.userId]);
    const preview = setup(); preview.state.employments[0].user.accountType = 'test';
    preview.state.employments[1].user.accountType = 'service';
    expect((await preview.service.employeeScopeCandidates(subject, month, hr)).map(row => row.id)).toEqual(['employee-a', 'employee-b']);
    expect((await preview.service.employees(subject, month, hr)).map(row => row.id)).toEqual(['employee-a', 'employee-b']);
  });
  it.each([{ accountType: 'test' }, { accountType: 'service' }, { deletedAt: date('2026-11-01') }])(
    'rejects formal standards, deductions and rule writes for a stale reviewed identity %j', async patch => {
      const s = formalSetup(), employeeId = s.ids[0];
      Object.assign(s.state.employments[0].user, patch);
      const before = clone(s.state);
      const input = { subjectId: subject, employeeId, effectiveFrom: '2026-11-01' };
      await expect(s.service.saveStandard({ ...input, fixedMonthly: '100', performanceBase: null, performanceMode: 'none', evidence: 'Fictional' }, actor))
        .rejects.toThrow(BadRequestException);
      const { subjectId, employeeId: id, payDate, gross, ...settings } = fictionalDeductionsInput({ subjectId: subject, employeeId,
        payDate: '2035-12-10', month: '2035-11', gross: '100' });
      const { subjectId: a, employeeId: b, year, ...opening } = settings.tax.opening;
      await expect(s.service.saveDeductions({ subjectId, employeeId: id, payDate, settings: { ...settings, tax: { ...settings.tax, opening } } }, actor))
        .rejects.toThrow(/员工/);
      await expect(s.service.saveRule({ ...input, config: s.state.policies[0].config }, actor)).rejects.toThrow(/员工/);
      await expect(s.service.clone('rule', 'scope', actor)).rejects.toThrow(/员工/);
      expect(s.state).toEqual(before);
    });
  it('does not allow a test account in formal company exclusions or manual amounts', async () => {
    const s = formalSetup(), id = s.ids[0], hr = { ...actor, sysRole: 'hr_user', hrCapabilities: ['employee_archive_edit'] } as AuthUser;
    s.state.employments[0].user.accountType = 'test';
    const company = randomUUID();
    s.state.employments[0].contractSubjectId = company;
    const scope = { employeeIds: [], affiliationCompanyIds: [company], evidenceRef: 'Fictional' };
    for (const config of [
      { employeeScope: { ...scope, excludedEmployeeIds: [id] } },
      { employeeScope: scope, performance: { [month]: { sourceKind: 'manual', manualAmounts: { [id]: '10' }, evidenceRef: 'Fictional' } } },
    ]) {
      await expect(s.service.saveRule({ subjectId: subject, effectiveFrom: '2026-11-01', config }, hr)).rejects.toThrow(/员工|人员/);
    }
    expect(s.tx.payrollPolicy.create).not.toHaveBeenCalled();
  });
  it('does not let old nominations disclose employees now belonging to another company', async () => {
    const s = formalSetup(), before = JSON.stringify(s.state.employments);
    s.state.employments[0].contractSubjectId = other;
    const employees = await s.service.employees(subject, month, actor);
    expect(employees.map(row => row.id)).toEqual([s.ids[1]]);
    expect(s.state.employments[0].contractSubjectId).toBe(other);
    expect(JSON.stringify(s.state.employments.slice(1))).toBe(JSON.stringify(JSON.parse(before).slice(1)));
  });
  it('rejects legacy manual reassignment and accepts own-company manual performance without an employee list', async () => {
    const s = formalSetup(), [id, foreign] = s.ids;
    s.state.employments[1].contractSubjectId = other;
    const source = { subjectId: subject, effectiveFrom: '2026-11-01' };
    const manual = (employeeId: string) => ({ performance: { [month]: { sourceKind: 'manual',
      manualAmounts: { [employeeId]: '10' }, evidenceRef: 'Fictional' } } });
    await expect(s.service.saveRule({ ...source, config: s.state.policies[0].config }, actor)).rejects.toThrow(/改派/);
    await expect(s.service.saveRule({ ...source, config: manual(foreign) }, actor)).rejects.toThrow(/有效任职/);
    await expect(s.service.saveRule({ ...source, config: manual(id) }, actor)).resolves.toMatchObject({ subjectId: subject });
    expect(s.state.policies.at(-1).config).not.toHaveProperty('employeeScope');
  });
  it('rejects copying a former employee manual amount to a new payroll rule', async () => {
    const s = formalSetup(), id = s.ids[0];
    s.state.policies[0].config.performance = { [month]: { sourceKind: 'manual', manualAmounts: { [id]: '10' }, evidenceRef: 'Fictional' } };
    s.state.releases[0].snapshotHash = payrollHash(payrollParameterDefinition('rule', s.state.policies[0]));
    s.state.employments[0].contractSubjectId = other;
    await expect(s.service.clone('rule', 'scope', actor)).rejects.toThrow(/有效任职/);
    expect(s.tx.payrollPolicy.create).not.toHaveBeenCalled();
  });
  it('refuses sealing a draft if the current workforce no longer matches all its days', async () => {
    const s = setup();
    const draft = await s.service.sync(request(), actor);
    s.state.employments.pop();
    await expect(s.service.seal(draft.id, draft.version, actor)).rejects.toThrow(/覆盖不一致/);
    expect(s.state.snapshots[0].status).toBe('draft');
  });
  it('isolates an overlapping candidate without hiding the conflict or blocking unrelated candidates', async () => {
    const s = setup(), hr = { ...actor, sysRole: 'hr_user', hrCapabilities: ['employee_archive_edit'] } as AuthUser;
    s.state.employments.push(employment('employee-a', { id: 'overlapping-employment', contractSubjectId: other }));
    const before = clone(s.state);
    const result = await s.service.employeeScopeCandidates(subject, month, hr);
    expect(result).toHaveLength(2);
    expect(result.find(row => row.id === 'employee-a')).toMatchObject({ unavailableReason: '同日任职记录重叠，请先核对员工档案' });
    expect(result.find(row => row.id === 'employee-b')).toEqual({ id: 'employee-b', name: 'employee-b', employeeNo: 'employee-b', affiliationCompanyIds: [subject] });
    expect(s.state).toEqual(before); expect(JSON.stringify(result)).not.toContain('privateWage');
  });
  it('does not turn an unexpected candidate database failure into an empty or partial success', async () => {
    const s = setup(), hr = { ...actor, sysRole: 'hr_user', hrCapabilities: ['employee_archive_edit'] } as AuthUser;
    s.tx.employmentRecord.findMany.mockRejectedValueOnce(new Error('Fictional query failure'));
    await expect(s.service.employeeScopeCandidates(subject, month, hr)).rejects.toThrow('Fictional query failure');
  });
  it('narrows candidate conflicts to the explicit rule dates without widening the requested month', async () => {
    const s = setup(), hr = { ...actor, sysRole: 'hr_user', hrCapabilities: ['employee_archive_edit'] } as AuthUser;
    s.state.employments[0].effectiveFrom = date('2026-11-01');
    s.state.employments.push(employment('employee-a', { id: 'earlier-overlap', effectiveFrom: date('2026-11-01'), effectiveTo: date('2026-11-14') }));
    const candidates = s.service.employeeScopeCandidates.bind(s.service) as (...args: any[]) => Promise<any[]>;
    const result = await candidates(subject, month, hr, { effectiveFrom: '2026-11-15' });
    expect(result.find(row => row.id === 'employee-a')).not.toHaveProperty('unavailableReason');
    await expect(candidates(subject, month, hr, { effectiveFrom: '2026-11-15', effectiveTo: '2026-11-14' })).rejects.toThrow(BadRequestException);
    await expect(candidates(subject, month, hr, { effectiveFrom: '2026-02-31' })).rejects.toThrow(BadRequestException);
    expect(await candidates(subject, month, hr, { effectiveFrom: '2026-12-01' })).toEqual([]);
  });
  it('quarantines a cross-month source move without rewriting the sealed original month', async () => {
    const { service, state } = setup(), november = attendance();
    const overnight = { sourceId: 'cross-month-night', sourceVersion: 1, employeeId: 'employee-a',
      workDate: '2026-11-30', startsAt: '2026-11-30T23:00:00+08:00', endsAt: '2026-12-01T01:00:00+08:00',
      type: 'overtime' as const, state: 'effective' as const, hours: '2', unit: 'hour' as const, overtimeKind: 'weekday' as const };
    november.records.push(overnight);
    const original = await service.sync(request('november-night', november), actor);
    await service.seal(original.id, original.version, actor);
    const frozen = clone(state.snapshots[0]);
    const dates = Array.from({ length: 31 }, (_, index) => `2026-12-${String(index + 1).padStart(2, '0')}`);
    const december = { ...attendance(['employee-a', 'employee-b'], dates), month: '2026-12' };
    december.records.push({ ...overnight, sourceVersion: 2, workDate: '2026-12-01' });
    const moved = await service.sync({ ...request('december-night', december), month: '2026-12' }, actor);
    expect((moved.payload as any).issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'CROSS_MONTH_SOURCE_CONFLICT' })]));
    await expect(service.seal(moved.id, moved.version, actor)).rejects.toBeInstanceOf(ConflictException);
    expect(state.snapshots[0]).toEqual(frozen);
    expect(state.locked).toEqual([{ id: 'locked', sources: { original: true }, status: 'approved' }]);
  });

  it('does not seal an older draft after the same source appears in another month', async () => {
    const { service, state } = setup();
    const original = await service.sync(request(), actor);
    state.snapshots.push({ ...clone(original), id: 'december-copy', month: '2026-12',
      payload: { days: [{ records: [{ sourceId: 'employee-a:2026-11-30' }] }] } });
    await expect(service.seal(original.id, original.version, actor)).rejects.toBeInstanceOf(ConflictException);
    expect(state.snapshots[0].status).toBe('draft');
  });

  it('allows an explicitly authorized settlement operator to read only effective subject employee identities', async () => {
    const { service, state } = setup();
    state.employments.push(employment('outside', { contractSubjectId: other }));
    state.employments.push(employment('not-arrived', { entryDate: date('2026-12-01') }));
    const result = await service.employees(subject, month, finance);
    expect(result).toEqual([{ id: 'employee-a', name: 'employee-a', employeeNo: 'employee-a' }, { id: 'employee-b', name: 'employee-b', employeeNo: 'employee-b' }]);
    expect(JSON.stringify(result)).not.toContain('privateWage');
    await expect(service.employees(other, month, finance)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.employees(subject, month, outsider)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('does not attach a review note to an employee outside the current snapshot', async () => {
    const { service, state } = setup();
    const row = await service.sync(request() as any, actor);
    await expect(service.review(row.id, { employeeId: 'foreign', note: 'fictional evidence' }, actor)).rejects.toBeInstanceOf(BadRequestException);
    expect(state.snapshots[0].review).toEqual([]);
    await service.review(row.id, { employeeId: 'employee-a', workDate: '2026-11-30', note: 'fictional evidence' }, actor);
    expect(state.snapshots[0].review).toEqual([expect.objectContaining({ employeeId: 'employee-a' })]);
  });

  it.each(['review', 'seal'] as const)('%s checks only the attendance header before rejecting unauthorized payload access', async method => {
    const { service, state, tx } = setup();
    state.snapshots.push({ id: 'secret', subjectId: subject, domain: 'validation', payload: { private: true } });
    const call = method === 'review' ? service.review('secret', { note: 'fictional' }, outsider) : service.seal('secret', 1, outsider);
    await expect(call).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollAttendanceSnapshot.findUnique.mock.calls).toEqual([[{ where: { id: 'secret' }, select: { id: true, subjectId: true, domain: true } }]]);
  });

  it('a complete full-month response can seal and a review note cannot erase unresolved attendance', async () => {
    const { service } = setup();
    const good = await service.sync(request() as any, actor);
    expect((good.payload as any).issues).toEqual([]);
    expect((await service.seal(good.id, good.version, actor)).status).toBe('sealed');
    const missing = attendance(); missing.records.pop();
    const fresh = setup().service;
    const bad = await fresh.sync(request('missing', missing) as any, actor);
    await fresh.review(bad.id, { note: 'Acknowledged, not resolved' }, actor);
    await expect(fresh.seal(bad.id, bad.version, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('the fictional full-query adapter explicitly declares completeness so its response can seal', async () => {
    const { service } = setup();
    const response: any = await service.fixtureResponse(subject, month, false, actor);
    expect(response.complete).toBe(true);
    expect(response.scope).toBeUndefined();
    const row = await service.sync({ subjectId: subject, month, ...response }, actor);
    expect((row.payload as any).issues).toEqual([]);
    expect((await service.seal(row.id, row.version, actor)).status).toBe('sealed');
  });

  it('accepts a first scoped response but keeps uncovered employees and dates incomplete', async () => {
    const { service } = setup();
    const row = await service.sync(request('partial', attendance(['employee-a'], ['2026-11-30']), { scope }) as any, actor);
    const payload = row.payload as any;
    expect(payload.days).toHaveLength(4);
    expect(payload.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SYNC_INCOMPLETE', employeeId: 'employee-b' })]));
    expect(payload.days.find((day: any) => day.employeeId === 'employee-b' && day.workDate === '2026-11-29')).toMatchObject({ units: null, required: null });
    await expect(service.seal(row.id, row.version, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('repairs one employee/date without overwriting outside facts or an old sealed snapshot', async () => {
    const { service, state } = setup();
    const original = await service.sync(request() as any, actor);
    await service.seal(original.id, original.version, actor);
    const frozen = clone(state.snapshots[0]);
    const correction = attendance(['employee-a'], ['2026-11-30']);
    correction.records[0] = { ...correction.records[0], sourceVersion: 2, type: 'unpaid_leave' };
    const updated = await service.sync(request('patch', correction, { scope }) as any, actor);
    const rows = (updated.payload as any).days.flatMap((day: any) => day.records);
    expect(rows).toHaveLength(4);
    expect(rows.find((row: any) => row.sourceId === 'employee-a:2026-11-30')).toMatchObject({ sourceVersion: 2, type: 'unpaid_leave' });
    expect(rows.filter((row: any) => row.employeeId === 'employee-b')).toHaveLength(2);
    expect(state.snapshots[0]).toEqual(frozen);
    expect((updated.payload as any).issues).toEqual([]);
  });

  it('preserves newer source facts and deduplicates scoped replay', async () => {
    const { service } = setup();
    const full = attendance(); full.records.forEach(row => row.sourceVersion = 3);
    await service.sync(request('newer', full) as any, actor);
    const stale = attendance(['employee-a'], ['2026-11-30']); stale.records[0].type = 'paid_leave';
    stale.records.push(clone(stale.records[0]));
    const row = await service.sync(request('older', stale, { scope }) as any, actor);
    expect((row.payload as any).days.flatMap((day: any) => day.records)).toHaveLength(4);
    expect((row.payload as any).days.find((day: any) => day.employeeId === 'employee-a' && day.workDate === '2026-11-30').records[0]).toMatchObject({ sourceVersion: 3, type: 'normal' });
  });

  it('uses sourceKey replay identity rather than comparing against a later merged snapshot', async () => {
    const { service, state } = setup();
    await service.sync(request() as any, actor);
    const patch = request('patch', attendance(['employee-a'], ['2026-11-30']), { scope });
    const original = await service.sync(patch as any, actor);
    const newer = attendance(['employee-a'], ['2026-11-30']); newer.records[0].sourceVersion = 2;
    await service.sync(request('later', newer, { scope }) as any, actor);
    expect(await service.sync(patch as any, actor)).toEqual(original);
    expect(state.snapshots).toHaveLength(3);
    await expect(service.sync({ ...patch, complete: false } as any, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('requires an explicit newer revocation, retaining its tombstone against stale resurrection', async () => {
    const { service } = setup(); await service.sync(request() as any, actor);
    const revoked = attendance(['employee-a'], ['2026-11-30']); revoked.records[0] = { ...revoked.records[0], sourceVersion: 2, state: 'revoked' };
    await service.sync(request('revoke', revoked, { scope }) as any, actor);
    const row = await service.sync(request('replay-old', attendance(['employee-a'], ['2026-11-30']), { scope }) as any, actor);
    const records = (row.payload as any).days.find((day: any) => day.employeeId === 'employee-a' && day.workDate === '2026-11-30').records;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ sourceVersion: 2, state: 'revoked', effectiveHours: null });
    expect((row.payload as any).issues).toContainEqual(expect.objectContaining({ code: 'REVOKED_RECORD' }));
  });

  it('does not infer deletion from a source omitted by a scoped response', async () => {
    const { service } = setup(); await service.sync(request() as any, actor);
    const empty = attendance(['employee-a'], ['2026-11-30']); empty.records = [];
    const row = await service.sync(request('no-delete', empty, { scope }) as any, actor);
    expect((row.payload as any).days.find((day: any) => day.employeeId === 'employee-a' && day.workDate === '2026-11-30').records).toHaveLength(1);
  });

  it.each([false, undefined])('never seals a response whose pagination complete marker is %j', async complete => {
    const { service } = setup();
    const row = await service.sync(request('incomplete', attendance(), { complete }) as any, actor);
    await service.review(row.id, { note: 'Pagination still incomplete' }, actor);
    await expect(service.seal(row.id, row.version, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('an explicitly incomplete refresh invalidates only its scope until a complete repair arrives', async () => {
    const { service } = setup(); await service.sync(request() as any, actor);
    const partial = attendance(['employee-a'], ['2026-11-30']);
    const broken = await service.sync(request('page', partial, { scope, complete: false }) as any, actor);
    expect((broken.payload as any).issues.filter((issue: any) => issue.code === 'SYNC_INCOMPLETE')).toHaveLength(1);
    await expect(service.seal(broken.id, broken.version, actor)).rejects.toBeInstanceOf(ConflictException);
    const repaired = await service.sync(request('repair', partial, { scope }) as any, actor);
    expect((repaired.payload as any).issues).toEqual([]);
    expect((await service.seal(repaired.id, repaired.version, actor)).status).toBe('sealed');
  });

  it('an older complete response cannot promote a newer incomplete scope to complete', async () => {
    const { service } = setup(); await service.sync(request() as any, actor);
    const newer = attendance(['employee-a'], ['2026-11-30']); newer.records[0].sourceVersion = 3;
    await service.sync(request('newer-page', newer, { scope, complete: false }) as any, actor);
    const row = await service.sync(request('stale-complete', attendance(['employee-a'], ['2026-11-30']), { scope }) as any, actor);
    expect((row.payload as any).issues).toContainEqual(expect.objectContaining({ code: 'SYNC_INCOMPLETE', employeeId: 'employee-a', workDate: '2026-11-30' }));
    await expect(service.seal(row.id, row.version, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not let a stale source overwrite newer schedule units', async () => {
    const { service } = setup(); const full = attendance(); full.records.forEach(row => row.sourceVersion = 3);
    await service.sync(request('newer', full) as any, actor);
    const old = attendance(['employee-a'], ['2026-11-30']); old.expected[0].units = '0.5';
    await expect(service.sync(request('stale-schedule', old, { scope }) as any, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('an explicitly incomplete stale query still invalidates its declared coverage', async () => {
    const { service } = setup(); const full = attendance(); full.records.forEach(row => row.sourceVersion = 3);
    await service.sync(request('newer', full) as any, actor);
    const row = await service.sync(request('stale-page', attendance(['employee-a'], ['2026-11-30']), { scope, complete: false }) as any, actor);
    await expect(service.seal(row.id, row.version, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not accept a complete query with missing expected dates, but can retain an explicitly incomplete page', async () => {
    const { service } = setup(); const page = attendance(['employee-a'], ['2026-11-30']); page.expected = [];
    await expect(service.sync(request('bad-complete', page, { scope }) as any, actor)).rejects.toBeInstanceOf(BadRequestException);
    const row = await service.sync(request('incomplete-page', page, { scope, complete: false }) as any, actor);
    await expect(service.seal(row.id, row.version, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects source identities or rows that could remove facts outside the declared scope', async () => {
    const { service } = setup(); await service.sync(request() as any, actor);
    await expect(service.sync(request('outside', attendance(), { scope }) as any, actor)).rejects.toBeInstanceOf(BadRequestException);
    const moved = attendance(['employee-a'], ['2026-11-30']); moved.records[0].sourceId = 'employee-b:2026-11-30'; moved.records[0].sourceVersion = 99;
    await expect(service.sync(request('moved', moved, { scope }) as any, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it.each([
    { ...scope, from: '2026-11-31' }, { ...scope, from: '2026-12-01' }, { ...scope, from: '2026-11-30', to: '2026-11-29' },
    { ...scope, employeeIds: [] }, { ...scope, employeeIds: ['foreign'] },
  ])('rejects malformed scope %j without creating a snapshot', async invalid => {
    const { service, state } = setup();
    await expect(service.sync(request('bad', attendance(['employee-a'], ['2026-11-30']), { scope: invalid }) as any, actor)).rejects.toBeInstanceOf(BadRequestException);
    expect(state.snapshots).toHaveLength(0);
  });

  it('keeps legacy snapshots without proven query completeness unsealable', async () => {
    const { service, state } = setup(); state.snapshots.push({ id: 'legacy', subjectId: subject, domain: 'validation', month,
      version: 1, status: 'draft', payload: normalizeAttendance(attendance()), review: [] });
    await expect(service.seal('legacy', 1, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it.each(['standard', 'rule'] as const)('clones a %s into a fresh draft without altering frozen business evidence', async kind => {
    const { service, state } = setup(); const rows = kind === 'standard' ? state.standards : state.policies;
    rows.push({ id: 'original', subjectId: subject, domain: 'validation', employeeId: 'employee-a', version: 4,
      status: 'active', effectiveFrom: date('2026-11-01'), effectiveTo: null, activatedAt: date('2026-11-02'),
      fixedMonthly: new Prisma.Decimal('100'), performanceBase: null, performanceMode: null, evidence: 'fictional', config: { rounding: null } });
    const before = clone(rows[0]), locked = clone(state.locked);
    const copy = await (service as any).clone(kind, 'original', actor);
    expect(copy).toMatchObject({ status: 'draft', version: 5, createdById: actor.id, activatedAt: null });
    expect(copy.id).not.toBe('original'); expect(rows[0]).toEqual(before); expect(state.locked).toEqual(locked);
    if (kind === 'standard') expect(copy.fixedMonthly.toString()).toBe('100');
    else expect(copy.config).toEqual({ rounding: null });
  });

  it.each(['standard', 'rule'] as const)('disables an active %s in place, retaining old locked versions and idempotence', async kind => {
    const { service, state } = setup(); const rows = kind === 'standard' ? state.standards : state.policies;
    rows.push({ id: 'active', subjectId: subject, domain: 'validation', version: 1, status: 'active', config: {},
      effectiveFrom: date('2026-11-01'), effectiveTo: null, activatedAt: date('2026-11-01') });
    const frozen = clone(state.locked), original = clone(rows[0]);
    const disabled = await (service as any).disable(kind, 'active', actor);
    expect(disabled).toEqual({ ...original, status: 'disabled' });
    expect(rows.filter(row => row.status === 'active')).toEqual([]);
    expect(state.locked).toEqual(frozen);
    await (service as any).disable(kind, 'active', actor);
    expect(state.events.filter(row => row.action === `${kind}_disable`)).toHaveLength(1);
  });

  it.each(['activate', 'clone', 'disable'] as const)('%s never fetches private configuration before permission and domain checks', async method => {
    const { service, state, tx } = setup(); state.standards.push({ id: 'secret', subjectId: subject, domain: 'validation', status: 'draft', fixedMonthly: new Prisma.Decimal('100') });
    await expect((service as any)[method]('standard', 'secret', outsider)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollStandard.findUnique.mock.calls).toEqual([[{ where: { id: 'secret' }, select: { id: true, subjectId: true, domain: true } }]]);
    tx.payrollStandard.findUnique.mockClear(); state.standards[0].domain = 'formal';
    await expect((service as any)[method]('standard', 'secret', actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.payrollStandard.findUnique.mock.calls).toEqual([[{ where: { id: 'secret' }, select: { id: true, subjectId: true, domain: true } }]]);
  });

  it.each(['standard', 'rule'] as const)('cannot bypass the manager by activating a %s directly', async kind => {
    const { service, state } = setup(); const rows = kind === 'standard' ? state.standards : state.policies;
    rows.push({ id: 'draft', subjectId: subject, domain: 'validation', status: 'draft' });
    await expect((service as any).activate(kind, 'draft', actor)).rejects.toThrow('主管审核');
    expect(rows[0].status).toBe('draft'); expect(state.events).toEqual([]);
  });

  it('cannot disable a published parameter to revive its predecessor', async () => {
    const { service, state, tx } = setup();
    state.standards.push({ id: 'published', subjectId: subject, domain: 'validation', status: 'active' });
    tx.payrollParameterRelease.findFirst.mockResolvedValue({ id: 'approved' } as never);
    await expect((service as any).disable('standard', 'published', actor)).rejects.toThrow('新版本');
    expect(state.standards[0].status).toBe('active');
  });
});

describe('PayrollDataService performance cycle metadata scope', () => {
  function scopedMatches(row: any, where: any = {}): boolean {
    return Object.entries(where).every(([key, value]: [string, any]) => {
      if (key === 'AND') return value.every((part: any) => scopedMatches(row, part));
      if (key === 'OR') return value.some((part: any) => scopedMatches(row, part));
      const actual = row?.[key];
      if (!value || typeof value !== 'object' || value instanceof Date) return actual instanceof Date ? +actual === +value : actual === value;
      if ('some' in value) return Array.isArray(actual) && actual.some(item => scopedMatches(item, value.some));
      if ('in' in value) return value.in.includes(actual);
      if ('notIn' in value) return !value.notIn.includes(actual);
      if ('not' in value) return actual !== value.not;
      if ('lte' in value) return actual != null && actual <= value.lte;
      if ('gte' in value) return actual != null && actual >= value.gte;
      return actual != null && scopedMatches(actual, value);
    });
  }
  function cycle(id: string, patch: any = {}) {
    return { id, name: id, type: 'monthly', startDate: date('2026-11-01'), endDate: date('2026-11-30'),
      status: 'self_eval', scoringFrequency: 'monthly', publishVisibleFields: { total_score: true }, privateSalary: 'never expose', ...patch };
  }
  function candidateSetup(domain: 'formal' | 'validation' = 'formal') {
    const value = setup(), cycles: any[] = [], tasks: any[] = [];
    const aliases = new Map<string, string>();
    const person = (id: string) => domain === 'formal' ? (aliases.has(id) ? aliases.get(id)! : (aliases.set(id, randomUUID()), aliases.get(id)!)) : id;
    if (domain === 'formal') {
      const policy: any = { id: 'reviewed-scope', subjectId: subject, domain, status: 'active', version: 1,
        effectiveFrom: date('2026-01-01'), effectiveTo: null, config: { employeeScope: {
          employeeIds: ['employee-a', 'employee-b', 'historical', 'future', 'past', 'unapproved', 'not-arrived'].map(person), evidenceRef: 'Fictional approved payer assignment',
        } } };
      value.state.policies.push(policy); value.state.releases.push({ id: 'reviewed-release', subjectId: subject, domain, status: 'approved', kind: 'rule', ruleId: policy.id,
        previousParameterId: null, parameterVersion: 1, snapshotHash: payrollHash(payrollParameterDefinition('rule', policy)) });
    }
    const markers: Record<string, any> = {
      payroll_preview_fixture_v1: { fictional: true, subjectIds: [subject], cycleIds: ['fixture-quarterly'] },
      payroll_monthly_rules_preview_v1: { fictional: true, state: 'ready', subjectIds: [subject], cycleIds: ['fixture-monthly'] },
    };
    const task = (cycleId: string, employeeId = 'employee-a', patch: any = {}) => tasks.push({ cycleId, employeeId: person(employeeId),
      status: 'manager_scoring', isExempt: false, participantDisposition: 'active', gradeResult: { rawGrade: 'private' }, ...patch });
    const assessmentCycle = { findMany: jest.fn(async ({ where, select }) => cycles
      .map(row => ({ ...row, tasks: tasks.filter(task => task.cycleId === row.id) }))
      .filter(row => scopedMatches(row, where)).sort((a, b) => a.id.localeCompare(b.id)).map(row => project(row, select))) };
    const assessmentTask = { count: jest.fn(async ({ where }) => tasks.filter(row => scopedMatches(row, where)).length),
      findUnique: jest.fn(() => { throw new Error('Cycle candidates must not read personal results'); }) };
    Object.assign(value.prisma, { assessmentCycle, assessmentTask });
    value.tx.employmentRecord.findMany.mockImplementation(async ({ where, select }) => value.state.employments.map(row => ({ ...row, userId: person(row.userId),
      user: { ...row.user, id: person(row.userId) } })).filter(row => scopedMatches(row, where)).map(row => project(row, select)));
    (value.tx.systemConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: any) => markers[where.key] ? { value: clone(markers[where.key]) } : null);
    value.access.maintenancePurpose.mockReturnValue(domain);
    value.access.assertDomain.mockImplementation(async (_tx, requested) => { if (requested !== domain) throw new ForbiddenException('Domain denied'); return domain; });
    return { ...value, cycles, tasks, markers, task, assessmentCycle, assessmentTask };
  }
  const metadata = (row: ReturnType<typeof cycle>) => ({ id: row.id, name: row.name, type: row.type, startDate: row.startDate, endDate: row.endDate });

  it('lists only monthly metadata with actual participants employed in the authorized subject during the cycle', async () => {
    const value = candidateSetup(), own = cycle('own-monthly'), mixed = cycle('mixed-monthly');
    value.state.employments.push(employment('foreign', { contractSubjectId: other }));
    value.cycles.push(own, mixed, cycle('foreign-only'), cycle('quarterly-monthly-scores', { type: 'quarterly' }), cycle('unstarted-no-tasks'),
      cycle('cross-month', { endDate: date('2026-12-01') }), cycle('short-month', { endDate: date('2026-11-10') }));
    value.task(own.id); value.task(mixed.id); value.task(mixed.id, 'foreign'); value.task('foreign-only', 'foreign');
    value.task('quarterly-monthly-scores'); value.task('cross-month'); value.task('short-month');
    expect(await value.service.performanceCycles(subject, actor)).toEqual([metadata(mixed), metadata(own)]);
    expect(value.assessmentTask.findUnique).not.toHaveBeenCalled();
    expect(value.assessmentCycle.findMany.mock.calls[0][0].select).toEqual({ id: true, name: true, type: true, startDate: true, endDate: true });
  });

  it('allows historical resigned staff but not future hires, past-only employment or unapproved/overridden employment', async () => {
    const value = candidateSetup(); value.state.employments.length = 0;
    value.state.employments.push(
      employment('historical', { effectiveFrom: date('2026-11-01'), entryDate: date('2026-11-01'), effectiveTo: date('2026-11-30'), leaveDate: date('2026-11-30'), employeeStatus: 'resigned' }),
      employment('future', { entryDate: date('2026-12-01') }),
      employment('past', { effectiveFrom: date('2026-10-01'), effectiveTo: date('2026-10-31'), entryDate: date('2026-10-01'), leaveDate: date('2026-10-31') }),
      employment('unapproved', { sourceRequestId: 'pending', sourceRequest: { profileReviewStatus: 'pending', onboardingStatus: 'effective', requiresArrivalConfirmation: false } }),
      employment('not-arrived', { sourceRequestId: 'arrival', sourceRequest: { profileReviewStatus: 'approved', onboardingStatus: 'waiting', requiresArrivalConfirmation: true, arrivalConfirmedAt: null } }),
      employment('transferred', { effectiveFrom: date('2026-10-01'), effectiveTo: date('2026-10-31'), entryDate: date('2026-10-01') }),
      employment('transferred', { id: 'new-subject', contractSubjectId: other, effectiveFrom: date('2026-11-01'), entryDate: date('2026-10-01') }),
    );
    for (const employee of ['historical', 'future', 'past', 'unapproved', 'not-arrived', 'transferred']) { value.cycles.push(cycle(employee)); value.task(employee, employee); }
    expect(await value.service.performanceCycles(subject, actor)).toEqual([metadata(cycle('historical'))]);
  });

  it.each([{ isExempt: true }, { participantDisposition: 'cycle_exempt' }, { participantDisposition: 'top_leader_exempt' }, { status: 'exempted' }])('does not offer a cycle whose only subject task is exempt: %j', patch => {
    const value = candidateSetup(); value.cycles.push(cycle('exempt')); value.task('exempt', 'employee-a', patch);
    return expect(value.service.performanceCycles(subject, actor)).resolves.toEqual([]);
  });

  it('keeps registered fictional cycles out of formal results even when their participants belong to this subject', async () => {
    const value = candidateSetup();
    value.cycles.push(cycle('fixture-monthly'), cycle('fixture-quarterly', { type: 'quarterly' }), cycle('official'));
    for (const row of value.cycles) value.task(row.id);
    expect(await value.service.performanceCycles(subject, actor)).toEqual([metadata(cycle('official'))]);
    value.markers.payroll_monthly_rules_preview_v1.subjectIds = [other]; value.markers.payroll_preview_fixture_v1.fictional = false;
    expect(await value.service.performanceCycles(subject, actor)).toEqual([metadata(cycle('official'))]);
  });

  it('avoids discovering assessment cycles through formal test or service accounts', async () => {
    const value = candidateSetup();
    value.state.employments[0].user.accountType = 'test';
    value.state.employments[1].user.accountType = 'service';
    value.cycles.push(cycle('fictional')); value.task('fictional');
    expect(await value.service.performanceCycles(subject, actor)).toEqual([]);
    expect(value.assessmentCycle.findMany).not.toHaveBeenCalled();
  });
  it('does not query global cycles when the subject has no approved employment scope', async () => {
    const value = candidateSetup(); value.state.employments.length = 0;
    value.cycles.push(cycle('foreign')); value.task('foreign', 'foreign');
    expect(await value.service.performanceCycles(subject, actor)).toEqual([]);
    expect(value.assessmentCycle.findMany).not.toHaveBeenCalled();
    expect(value.assessmentTask.count).not.toHaveBeenCalled();
  });

  it('fails closed on conflicting subject employment instead of selecting a cycle from an ambiguous assignment', async () => {
    const value = candidateSetup(); value.cycles.push(cycle('ambiguous')); value.task('ambiguous');
    value.state.employments.push(employment('employee-a', { id: 'overlapping-other-subject', contractSubjectId: other }));
    await expect(value.service.performanceCycles(subject, actor)).rejects.toBeInstanceOf(ConflictException);
    expect(value.assessmentTask.findUnique).not.toHaveBeenCalled();
  });

  it('keeps validation restricted to subject-owned, ready fictional fixture allowlists without discovering real cycles', async () => {
    const value = candidateSetup('validation');
    const base = cycle('fixture-quarterly', { type: 'quarterly' }), monthly = cycle('fixture-monthly');
    value.cycles.push(base, monthly, cycle('unregistered-real-monthly'));
    expect(await value.service.performanceCycles(subject, actor)).toEqual([metadata(monthly), metadata(base)]);
    value.markers.payroll_monthly_rules_preview_v1.subjectIds = [other];
    expect(await value.service.performanceCycles(subject, actor)).toEqual([metadata(base)]);
    value.markers.payroll_preview_fixture_v1.fictional = false;
    expect(await value.service.performanceCycles(subject, actor)).toEqual([]);
    expect(value.tx.employmentRecord.findMany).not.toHaveBeenCalled();
    expect(value.assessmentTask.count).not.toHaveBeenCalled();
  });

  it.each([
    { fictional: false, state: 'ready', subjectIds: [subject], cycleIds: ['fixture-monthly'] },
    { fictional: true, state: 'preparing', subjectIds: [subject], cycleIds: ['fixture-monthly'] },
    { fictional: true, state: 'ready', subjectIds: [other], cycleIds: ['fixture-monthly'] },
    { fictional: true, state: 'ready', subjectIds: [subject], cycleIds: 'fixture-monthly' },
  ])('does not broaden a malformed or ineligible validation allowlist: %j', async marker => {
    const value = candidateSetup('validation'); delete value.markers.payroll_preview_fixture_v1;
    value.markers.payroll_monthly_rules_preview_v1 = marker; value.cycles.push(cycle('fixture-monthly'), cycle('real'));
    expect(await value.service.performanceCycles(subject, actor)).toEqual([]);
  });

  it('checks subject edit permission and domain gates before any cycle or employment reads', async () => {
    const value = candidateSetup();
    await expect(value.service.performanceCycles(subject, outsider)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(value.service.performanceCycles(subject, finance)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(value.service.performanceCycles(other, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(value.access.assertDomain).not.toHaveBeenCalled();
    value.access.assertDomain.mockRejectedValueOnce(new ForbiddenException('Formal gate closed'));
    await expect(value.service.performanceCycles(subject, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(value.assessmentCycle.findMany).not.toHaveBeenCalled();
    expect(value.assessmentTask.count).not.toHaveBeenCalled();
    expect(value.tx.employmentRecord.findMany).not.toHaveBeenCalled();
    expect(value.tx.systemConfig.findUnique).not.toHaveBeenCalled();
  });
});
