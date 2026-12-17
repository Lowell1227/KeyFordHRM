import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { PrismaService } from '../prisma/prisma.service';
import { EmployeeAccountAccessService } from './employee-account-access.service';
import { EmployeeDingtalkBindingService } from './employee-dingtalk-binding.service';

describe('HR DingTalk binding owned PostgreSQL transactions', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let db: PrismaService;
  let actor: any;
  let service: EmployeeDingtalkBindingService;
  const auth: any = { assertLoginEligibility: jest.fn() };
  const member = { userid: 'fictional-concurrent-member', unionid: 'fictional-concurrent-union', name: '虚构员工', mobile: '13900000001', active: true };
  const provider: any = { getIdentitySnapshot: () => ({ corpId: 'fictional-corp', appKey: 'fictional-app', appSecret: 'fictional-secret' }),
    findMemberByMobile: jest.fn(async () => ({ ...member })) };
  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:14-alpine').withDatabase('hr_dingtalk_owned_test').withStartupTimeout(60000).start();
    const url = container.getConnectionUri(); const parsed = new URL(url);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.pathname !== '/hr_dingtalk_owned_test') throw new Error('Owned loopback database required');
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe', timeout: 90000 });
    db = new PrismaService({ datasources: { db: { url } } }); await db.$connect();
    const manager = await employee('虚构人事', ['employee_account_manage'], 'enabled');
    actor = { ...manager, loginMode: 'formal' };
    service = new EmployeeDingtalkBindingService(db, new EmployeeAccountAccessService(db, auth), auth, provider);
  }, 150000);
  afterAll(async () => { try { await db?.$disconnect(); } finally { await container?.stop(); } }, 30000);
  async function employee(name = '虚构员工', hrCapabilities: string[] = [], state: 'enabled' | 'pending' = 'pending') {
    const user = await db.user.create({ data: { name, phone: member.mobile, status: 'active', accountAccessState: state, sysRole: 'employee', hrCapabilities } });
    await db.employmentRecord.create({ data: { userId: user.id, effectiveFrom: new Date('2026-01-01'), employeeStatus: 'active', changeType: 'fictional_test' } });
    return user;
  }
  it('allows exactly one target to claim an identity and rejects proof replay without duplicate audit', async () => {
    const [a, b] = await Promise.all([employee(), employee()]);
    const [pa, pb] = await Promise.all([service.preview(a.id, { version: 0 }, actor), service.preview(b.id, { version: 0 }, actor)]);
    const results = await Promise.allSettled([service.confirm(a.id, { proof: pa.proof, confirmed: true }, actor), service.confirm(b.id, { proof: pb.proof, confirmed: true }, actor)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const failure = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    expect(failure.reason.getStatus()).toBe(409);
    const users = await db.user.findMany({ where: { id: { in: [a.id, b.id] } }, select: { accountAccessState: true, authVersion: true } });
    expect(users.filter(user => user.accountAccessState === 'enabled' && user.authVersion === 1)).toHaveLength(1);
    expect(await db.externalIdentityBinding.count({ where: { externalUnionId: member.unionid, endedAt: null } })).toBe(1);
    const winner = results[0].status === 'fulfilled' ? [a, pa] as const : [b, pb] as const;
    await expect(service.confirm(winner[0].id, { proof: winner[1].proof, confirmed: true }, actor)).rejects.toThrow();
    expect(await db.auditLog.count({ where: { entityId: winner[0].id, action: 'bind_and_enable_employee_account' } })).toBe(1);
  });
  it('rolls back binding, enabled state, version and legacy projection when audit insert fails', async () => {
    member.userid = 'fictional-rollback-member'; member.unionid = 'fictional-rollback-union';
    const target = await employee();
    const proxy: any = new Proxy(db, { get: (obj, key) => key === '$transaction' ? (callback: any) => db.$transaction(async tx => {
      const transactional: any = new Proxy(tx, { get: (client, property) => property === 'auditLog' ? { create: async () => { throw new Error('fictional audit failure'); } } : Reflect.get(client, property) });
      return callback(transactional);
    }) : Reflect.get(obj, key) });
    const failing = new EmployeeDingtalkBindingService(proxy, new EmployeeAccountAccessService(db, auth), auth, provider);
    const p = await failing.preview(target.id, { version: 0 }, actor);
    await expect(failing.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toThrow('fictional audit failure');
    expect(await db.externalIdentityBinding.count({ where: { userId: target.id } })).toBe(0);
    expect(await db.user.findUnique({ where: { id: target.id } })).toMatchObject({ accountAccessState: 'pending', authVersion: 0, dingtalkId: null, dingtalkUnionId: null });
    expect(await db.auditLog.count({ where: { entityId: target.id } })).toBe(0);
  });
  it('rechecks capability and latest effective employment after waiting for business locks', async () => {
    member.userid = 'fictional-lock-member'; member.unionid = 'fictional-lock-union';
    for (const change of ['capability', 'employment'] as const) {
      const target = await employee();
      const p = await service.preview(target.id, { version: 0 }, actor);
      let signalLocked!: () => void; let release!: () => void;
      const locked = new Promise<void>(resolve => { signalLocked = resolve; });
      const gate = new Promise<void>(resolve => { release = resolve; });
      const holder = db.$transaction(async tx => {
        const lockedId = change === 'capability' ? actor.id : target.id;
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${lockedId}::uuid FOR UPDATE`;
        if (change === 'capability') await tx.user.update({ where: { id: actor.id }, data: { hrCapabilities: [] } });
        else await tx.employmentRecord.create({ data: { userId: target.id, effectiveFrom: new Date('2026-12-01'),
          employeeStatus: 'resigned', changeType: 'fictional_resignation' } });
        signalLocked(); await gate;
      }, { timeout: 15000 });
      await locked;
      const pending = service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)
        .then(value => ({ value, error: null }), error => ({ value: null, error }));
      try {
        let observedWait = false;
        for (let attempt = 0; attempt < 80; attempt++) {
          const [row] = await db.$queryRaw<Array<{ waiting: boolean }>>`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%FROM users WHERE id IN%') AS waiting`;
          if (row.waiting) { observedWait = true; break; }
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        expect(observedWait).toBe(true);
        release(); await holder;
        const outcome = await pending;
        expect(outcome.error?.getStatus()).toBe(403);
        expect(await db.externalIdentityBinding.count({ where: { userId: target.id } })).toBe(0);
        expect(await db.user.findUnique({ where: { id: target.id } })).toMatchObject({ accountAccessState: 'pending', authVersion: 0 });
      } finally { release(); await holder; await pending; }
      await db.user.update({ where: { id: actor.id }, data: { hrCapabilities: ['employee_account_manage'] } });
    }
  }, 30000);
});
