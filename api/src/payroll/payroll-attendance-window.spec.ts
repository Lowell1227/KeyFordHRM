import { ConflictException } from '@nestjs/common';
import {
  PayrollAttendanceWindowService, resolvePayrollAttendanceWindow,
} from './payroll-attendance-window.service';
import {
  attendanceNotificationAction, eligiblePendingMakeup, payrollAttendanceCorrection,
} from './payroll-attendance-exceptions';
import { PayrollDataService } from './payroll-data.service';

const subjectId = '40200000-0000-4000-8000-000000000001';
const employeeId = '40200000-0000-4000-8000-000000000002';
const actor = { id: '40200000-0000-4000-8000-000000000003' } as any;
const now = new Date('2035-12-03T02:00:00.000Z');
const month = '2035-11';

function sealFixture(time: string | null = null, sealed: Array<Record<string, unknown>> = [], audit: Array<Record<string, unknown>> = []) {
  const draft = { id: employeeId, subjectId, month, domain: 'formal', status: 'draft', version: 2,
    payload: { days: [{ employeeId, workDate: '2035-11-30', records: [] }], issues: [], sync: { complete: true, coverage: [{ employeeId, workDate: '2035-11-30', complete: true }] } }, sourceHash: 'a'.repeat(64), review: [] };
  const records = [...sealed];
  const plan = { revision: 5, default: { day: 5, time, reminderDays: 3 }, overrides: {} };
  const payrollAttendanceSnapshot = {
    findUnique: jest.fn().mockResolvedValue(draft),
    findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => where.status === 'sealed' ? records.at(-1) ?? null : null),
    findMany: jest.fn(async () => records),
    update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const result = { ...draft, ...data };
      records.push(result);
      return result;
    }),
  };
  const tx = { $queryRaw: jest.fn(), systemConfig: { findUnique: jest.fn().mockResolvedValue({ value: plan }) },
    employmentRecord: { findMany: jest.fn(async () => [{ userId: employeeId, user: { id: employeeId, name: 'Fictional' },
      contractSubjectId: subjectId, employeeStatus: 'active', effectiveFrom: new Date('2035-11-30'), effectiveTo: null }]) },
    payrollPolicy: { findMany: jest.fn(async () => []) }, payrollParameterRelease: { findMany: jest.fn(async () => []) },
    payrollAttendanceSnapshot, payrollEvent: { create: jest.fn(), findMany: jest.fn().mockResolvedValue(audit) } };
  const prisma = { ...tx, $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) };
  const access = { assert: jest.fn(), assertDomain: jest.fn().mockResolvedValue('formal'), maintenancePurpose: () => 'formal',
    getAccess: jest.fn().mockResolvedValue({ subjects: [{ id: subjectId, capabilities: ['attendance_seal'] }] }) };
  const windows = new PayrollAttendanceWindowService(prisma as any, access as any);
  const data = new PayrollDataService(prisma as any, access as any, windows);
  return { windows, data, draft, records, payrollAttendanceSnapshot };
}

describe('payroll attendance window', () => {
  afterEach(() => { jest.useRealTimers(); });

  it('keeps the first frozen cutoff across a new draft, a default change and a subsequent seal', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2035-12-04T02:00:00.000Z'));
    const cutoff = { cutoffAt: now.toISOString(), reminderStartsAt: '2035-12-01T02:00:00.000Z', revision: 2, pendingMakeups: [] };
    const { windows, data, draft, records } = sealFixture('18:00', [{ id: subjectId, version: 1, status: 'sealed', payload: { cutoff } }]);
    await expect(windows.read(subjectId, month, actor)).resolves.toMatchObject({ sealed: true, cutoffAt: cutoff.cutoffAt });
    await expect(data.seal(draft.id, draft.version, actor)).resolves.toMatchObject({ payload: { cutoff: {
      cutoffAt: cutoff.cutoffAt, reminderStartsAt: cutoff.reminderStartsAt, revision: cutoff.revision,
    } } });
    expect(records[0]).toMatchObject({ payload: { cutoff } });
    await expect(windows.read(subjectId, month, actor)).resolves.toMatchObject({ cutoffAt: cutoff.cutoffAt, reminderStartsAt: cutoff.reminderStartsAt });
  });

  it('requires a configured cutoff for a new formal manual seal', async () => {
    const { data, draft, payrollAttendanceSnapshot } = sealFixture();
    await expect(data.seal(draft.id, draft.version, actor)).rejects.toThrow('截止');
    expect(payrollAttendanceSnapshot.update).not.toHaveBeenCalled();
  });

  it('returns an unknown legacy cutoff when the company defaults were configured after that seal', async () => {
    const legacy = { id: subjectId, version: 1, status: 'sealed', payload: { days: [] } };
    const { windows } = sealFixture('18:00', [legacy]);
    await expect(windows.read(subjectId, month, actor)).resolves.toMatchObject({
      sealed: true, originSnapshotId: null, cutoffAt: null, reminderStartsAt: null, cutoffRevision: null,
      default: { day: 5, time: '18:00' }, phase: 'unconfigured',
    });
    expect(legacy.payload).toEqual({ days: [] });
  });

  it('returns audited terminal differences even if a rebuilt draft dropped its presentation copy', async () => {
    const pending = { employeeId, workDate: '2035-11-28', processHash: 'b'.repeat(64), status: 'pending' };
    const cutoff = { cutoffAt: now.toISOString(), reminderStartsAt: null, revision: 2, pendingMakeups: [pending] };
    const correction = { ...pending, status: 'rejected', key: 'c'.repeat(64),
      originalSnapshotId: subjectId, finishedAt: '2035-12-03T03:00:00.000Z' };
    const { windows } = sealFixture('18:00', [{ id: subjectId, version: 1, status: 'sealed', payload: { cutoff } }], [
      { metadata: { ...correction, missingSourceIds: ['internal-evidence'], originalSealedHash: 'a'.repeat(64) } },
    ]);
    await expect(windows.read(subjectId, month, actor)).resolves.toMatchObject({ recordedCorrections: [correction] });
    const view = await windows.read(subjectId, month, actor);
    expect(JSON.stringify(view)).not.toContain('internal-evidence');
  });

  it('blocks before the configured cutoff and freezes the configured timestamp exactly at cutoff', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2035-12-05T09:59:59.999Z'));
    const { data, draft, payrollAttendanceSnapshot } = sealFixture('18:00');
    await expect(data.seal(draft.id, draft.version, actor)).rejects.toThrow('截止');
    expect(payrollAttendanceSnapshot.update).not.toHaveBeenCalled();
    jest.setSystemTime(new Date('2035-12-05T10:00:00.000Z'));
    await expect(data.seal(draft.id, draft.version, actor)).resolves.toMatchObject({
      status: 'sealed', payload: { cutoff: { cutoffAt: '2035-12-05T10:00:00.000Z', revision: 5 } },
    });
  });

  it('keeps the default day without enabling an unspecified cutoff', () => {
    expect(resolvePayrollAttendanceWindow(subjectId, month, null, now)).toMatchObject({
      default: { day: 3, time: null }, cutoffAt: null, reminderStartsAt: null, phase: 'unconfigured',
    });
  });

  it('uses the monthly override in Beijing time without inheriting it to the next period', () => {
    const config = {
      revision: 3, default: { day: 3, time: '10:00', reminderDays: 2 },
      overrides: { [month]: { date: '2035-12-05', time: '09:15', reminderDays: 2 } },
    };
    expect(resolvePayrollAttendanceWindow(subjectId, month, config, now)).toMatchObject({
      cutoffAt: '2035-12-05T01:15:00.000Z', reminderStartsAt: '2035-12-03T01:15:00.000Z',
      phase: 'reminders',
    });
    expect(resolvePayrollAttendanceWindow(subjectId, '2035-12', config, now).cutoffAt)
      .toBe('2036-01-03T02:00:00.000Z');
  });

  it('rejects an old revision without saving or auditing the stale change', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      systemConfig: { findUnique: jest.fn().mockResolvedValue({
        value: { revision: 1, default: { day: 3, time: '10:00', reminderDays: 2 }, overrides: {} },
      }), upsert: jest.fn() },
      payrollAttendanceSnapshot: { findFirst: jest.fn().mockResolvedValue(null) },
      payrollEvent: { create: jest.fn() },
    };
    const prisma = { $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) };
    const access = { assert: jest.fn(), assertDomain: jest.fn().mockResolvedValue('formal'), maintenancePurpose: () => 'formal' };
    const service = new PayrollAttendanceWindowService(prisma as any, access as any);
    await expect(service.save({
      subjectId, month, expectedRevision: 0, default: { day: 3, time: '09:30', reminderDays: 2 },
    }, actor)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.systemConfig.upsert).not.toHaveBeenCalled();
    expect(tx.payrollEvent.create).not.toHaveBeenCalled();
  });
});

describe('payroll attendance exception boundaries', () => {
  it('retries only explicit failures while the current window is active', () => {
    expect(attendanceNotificationAction('reminders', 'failed')).toBe('send');
    expect(attendanceNotificationAction('reminders', 'unknown')).toBe('hold');
    expect(attendanceNotificationAction('reminders', 'pending')).toBe('hold');
    expect(attendanceNotificationAction('closed', 'failed')).toBe('cancel');
  });

  it('only carries a verified pending makeup with complete coverage and an approved missing-punch calculation', () => {
    const facts = {
      submittedAt: '2035-12-03T01:30:00.000Z',
      observedAt: '2035-12-03T02:01:00.000Z',
      cutoffAt: now.toISOString(),
      missingSourceIds: ['verified-punch-id'],
      coverageComplete: true,
      approvedRule: true,
    };
    expect(eligiblePendingMakeup(facts)).toBe(true);
    expect(eligiblePendingMakeup({ ...facts, coverageComplete: false })).toBe(false);
    expect(eligiblePendingMakeup({ ...facts, approvedRule: false })).toBe(false);
    expect(eligiblePendingMakeup({ ...facts, missingSourceIds: [] })).toBe(false);
    expect(eligiblePendingMakeup({ ...facts, observedAt: facts.submittedAt })).toBe(false);
    expect(eligiblePendingMakeup({ ...facts, submittedAt: facts.observedAt })).toBe(false);
  });

  it('uses one difference key for a terminal source replay and binds it to the original seal', () => {
    const frozen = {
      snapshotId: subjectId, sealedHash: 'a'.repeat(64), cutoffAt: now.toISOString(),
    };
    const pending = {
      employeeId, workDate: '2035-11-28', processHash: 'b'.repeat(64),
      missingSourceIds: ['verified-punch-id'],
    };
    const observation = { finishedAt: '2035-12-03T03:00:00.000Z', terminalHash: 'c'.repeat(64), status: 'approved' as const };
    const difference = payrollAttendanceCorrection(frozen, pending, observation);
    expect(difference).toEqual(payrollAttendanceCorrection(frozen, pending, observation));
    expect(difference.key).not.toEqual(payrollAttendanceCorrection({ ...frozen, sealedHash: 'd'.repeat(64) }, pending, observation).key);
    expect(difference).toMatchObject({ originalSnapshotId: subjectId, originalSealedHash: frozen.sealedHash, employeeId, workDate: pending.workDate });
  });
});
