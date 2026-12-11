import { ForbiddenException } from '@nestjs/common';
import { DingtalkService } from '@/dingtalk/dingtalk.service';
import { PayrollAttendanceWindowWorker } from './payroll-attendance-window.worker';

const subjectId = '40200000-0000-4000-8000-000000000001';
const employeeId = '40200000-0000-4000-8000-000000000002';
const actorId = '40200000-0000-4000-8000-000000000003';
const at = new Date('2035-12-02T02:00:00.000Z');
const day = '2035-11-28';

function fixture() {
  const state = { sourceIds: ['A'], sealAccess: true, receipt: 'unknown', logs: [] as any[] };
  const configRow = { revision: 1, defaultActorId: actorId, default: { day: 3, time: '18:00', reminderDays: 3 },
    overrides: {}, sources: { makeupLink: 'https://oa.dingtalk.com/fictional', remindersEnabled: true, overtime: null } };
  const configuration = { get: (key: string) => ({
    DINGTALK_NOTIFICATION_ENABLED: 'true', DINGTALK_APP_KEY: 'fictional-app',
    DINGTALK_APP_SECRET: 'fictional-secret', DINGTALK_AGENT_ID: '1234', DINGTALK_CORP_ID: 'fictional-org',
  })[key] } as any;
  const notificationLog = {
    findUnique: jest.fn(async ({ where: { dedupeKey } }) => state.logs.find(row => row.dedupeKey === dedupeKey) ?? null),
    findMany: jest.fn(async () => state.logs.map(row => ({ ...row }))),
    create: jest.fn(async ({ data }) => {
      const row = { id: String(state.logs.length + 1), ...data }; state.logs.push(row); return row;
    }),
    updateMany: jest.fn(async ({ where, data }) => {
      const row = state.logs.find(entry => entry.id === where.id && entry.status === where.status);
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    }),
  };
  const tx = { $queryRaw: jest.fn(), notificationLog, systemConfig: {
    findUnique: jest.fn(async () => ({ value: configRow })),
    findMany: jest.fn(async () => [{ key: 'payroll_attendance_window:formal:' + subjectId, value: configRow }]),
  }, user: { findUnique: jest.fn(async () => ({ id: actorId })) },
    payrollAttendanceSnapshot: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) } };
  let queue = Promise.resolve();
  const prisma = { ...tx, $transaction: async (work: (value: typeof tx) => unknown) => {
    const previous = queue;
    let release!: () => void;
    queue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await work(tx); } finally { release(); }
  } };
  const access = { enabled: () => true, assertDomain: jest.fn(async () => 'formal'), maintenancePurpose: () => 'formal',
    assert: jest.fn(async (_tx, _actor, _subject, capability) => {
      if (capability === 'attendance_seal' && !state.sealAccess) throw new ForbiddenException();
    }) };
  const send = jest.fn(async (_target, _title, _content, _link, eligible: () => Promise<boolean>) =>
    ({ status: await eligible() ? state.receipt : 'cancelled' }));
  const worker = (sourceIds?: string[], gateway: unknown = { sendAttendanceMakeupNotification: send }) => {
    const instance = new PayrollAttendanceWindowWorker(prisma as any, access as any, {} as any, {} as any, gateway as any, configuration);
    jest.spyOn(instance as any, 'recipient').mockResolvedValue('fictional-target');
    jest.spyOn(instance as any, 'candidates').mockImplementation(async () => {
      const ids = sourceIds ?? state.sourceIds;
      return [{ employeeId, recipientProof: 'fictional-proof', dates: [day], sourceIds: [...ids],
        sources: ids.map(sourceId => ({ sourceId, workDate: day })) }];
    });
    return instance;
  };
  return { worker, state, configuration, send };
}

describe('attendance reminder claims and dispatch authorization', () => {
  beforeEach(() => { jest.useFakeTimers().setSystemTime(at); });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it('only sends the newly added source after a prior source returned unknown', async () => {
    const { worker, state, send } = fixture();
    await worker().tick(at);
    state.sourceIds = ['A', 'B'];
    await worker().tick(at);
    expect(send.mock.calls.map(call => call[2])).toEqual([
      expect.stringContaining('有 1 条'), expect.stringContaining('有 1 条'),
    ]);
  });

  it('does not send the remaining source again when an accepted group shrinks', async () => {
    const { worker, state, send } = fixture();
    state.sourceIds = ['A', 'B']; state.receipt = 'accepted';
    await worker().tick(at);
    state.sourceIds = ['A'];
    await worker().tick(at);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps overlapping worker claims disjoint under concurrent group assembly', async () => {
    const { worker, send } = fixture();
    await Promise.all([worker(['A']).tick(at), worker(['A', 'B']).tick(at)]);
    const count = send.mock.calls.reduce((sum, call) => sum + Number(/有 (\d+) 条/.exec(call[2])?.[1]), 0);
    expect(count).toBe(2);
  });

  it('makes no external POST if the planned sender loses attendance_seal during token acquisition', async () => {
    const { worker, state, configuration } = fixture();
    const transport = jest.spyOn(global, 'fetch').mockImplementation(async (_url, options) => {
      if (options?.method === 'POST') return new Response(JSON.stringify({ errcode: 0, task_id: '1234' }));
      state.sealAccess = false;
      return new Response(JSON.stringify({ errcode: 0, access_token: 'fictional-token' }));
    });
    await worker(undefined, new DingtalkService(configuration)).tick(at);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
    expect(state.logs[0]?.status).toBe('cancelled');
  });
});
