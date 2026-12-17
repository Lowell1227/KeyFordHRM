import { EmployeeDingtalkBindingService } from './employee-dingtalk-binding.service';
import { EmployeeAccountAccessService } from './employee-account-access.service';
jest.mock('../../prisma/preview-guard.cjs', () => ({ assertPreviewEnvironment: jest.fn() }));
const previewGuard = require('../../prisma/preview-guard.cjs').assertPreviewEnvironment as jest.Mock;

function setup() {
  const manager: any = { id: '00000000-0000-4000-a000-000000000001', name: '虚构经办', sysRole: 'employee',
    hrCapabilities: ['employee_account_manage'], authVersion: 4, loginMode: 'formal', accountType: 'employee',
    accountAccessState: 'enabled', status: 'active', archivedAt: null, deletedAt: null, isAssessorOnly: false };
  const target: any = { ...manager, id: '00000000-0000-4000-a000-000000000002', name: '虚构员工', phone: '13900000001',
    hrCapabilities: [], authVersion: 2, accountAccessState: 'pending', dingtalkId: null, dingtalkUnionId: null,
    updatedAt: new Date('2026-12-17'), passwordHash: 'preserve' };
  const member = { userid: 'fictional-member', unionid: 'fictional-union', name: target.name, mobile: target.phone, active: true };
  const db: any = { $queryRaw: jest.fn(), user: {
    findUnique: jest.fn(async ({ where }) => ({ ...(where.id === manager.id ? manager : target) })),
    findFirst: jest.fn(async () => null), updateMany: jest.fn(async () => ({ count: 1 })) },
    externalIdentityBinding: { findMany: jest.fn(async () => []), create: jest.fn(async () => ({ id: 'binding' })), update: jest.fn() },
    auditLog: { create: jest.fn() }, systemConfig: { findUnique: jest.fn() },
    employmentRecord: { findFirst: jest.fn(async () => ({ id: 'employment', employeeStatus: 'active' })) } };
  db.$transaction = jest.fn(async cb => cb(db));
  const auth: any = { assertLoginEligibility: jest.fn() };
  const dingtalk: any = { getIdentitySnapshot: jest.fn(() => ({ corpId: 'fictional-corp', appKey: 'fictional-app', appSecret: 'fictional-secret' })),
    findMemberByMobile: jest.fn(async () => ({ ...member })) };
  return { db, manager, target, member, dingtalk, auth, actor: { ...manager } as any,
    service: new EmployeeDingtalkBindingService(db, new EmployeeAccountAccessService(db, auth), auth, dingtalk) };
}

describe('HR DingTalk verified binding and activation', () => {
  const originalPreview = process.env.HRM_PREVIEW;
  afterEach(() => { jest.restoreAllMocks(); previewGuard.mockReset();
    if (originalPreview === undefined) delete process.env.HRM_PREVIEW; else process.env.HRM_PREVIEW = originalPreview; });
  it('returns masked candidate and atomically binds/enables without changing password or business roles', async () => {
    const { service, db, target, actor } = setup();
    const candidate = await service.preview(target.id, { version: 2 }, actor);
    expect(candidate).toMatchObject({ name: target.name, mobileMasked: '139****0001', phoneComparison: 'matched', nameMatches: true, simulation: false });
    expect(JSON.stringify(candidate)).not.toContain(target.phone);
    expect(JSON.stringify(candidate)).not.toContain('fictional-union');
    expect(await service.confirm(target.id, { proof: candidate.proof, confirmed: true }, actor)).toEqual({ state: 'enabled', version: 3 });
    expect(db.externalIdentityBinding.create).toHaveBeenCalledTimes(1);
    expect(db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: target.id, authVersion: 2 }, data: {
      dingtalkId: 'fictional-member', dingtalkUnionId: 'fictional-union', accountAccessState: 'enabled', authVersion: { increment: 1 } } }));
    expect(db.auditLog.create).toHaveBeenCalledTimes(1);
  });
  it('rejects test sessions and targets outside current employment', async () => {
    const { service, db, target, actor } = setup();
    await expect(service.preview(target.id, { version: 2 }, { ...actor, loginMode: 'test' })).rejects.toThrow();
    target.status = 'pending';
    await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow();
    expect(db.user.updateMany).not.toHaveBeenCalled();
  });
  it('rejects tampered, wrong operator and stale target proofs', async () => {
    const { service, target, actor } = setup();
    const p = await service.preview(target.id, { version: 2 }, actor);
    await expect(service.confirm(target.id, { proof: p.proof + 'x', confirmed: true }, actor)).rejects.toThrow();
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, { ...actor, id: target.id })).rejects.toThrow();
    target.authVersion++;
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toThrow();
  });
  it('rechecks platform and locked permissions before any binding mutation', async () => {
    const { service, db, manager, target, actor, member } = setup();
    const p = await service.preview(target.id, { version: 2 }, actor);
    member.unionid = 'changed';
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toThrow();
    member.unionid = 'fictional-union';
    const p2 = await service.preview(target.id, { version: 2 }, actor);
    db.$queryRaw.mockImplementation(async () => { manager.hrCapabilities = []; });
    await expect(service.confirm(target.id, { proof: p2.proof, confirmed: true }, actor)).rejects.toThrow();
    expect(db.externalIdentityBinding.create).not.toHaveBeenCalled();
  });
  it('requires reason for differences; prevents overwrite of existing or legacy identity', async () => {
    const { service, target, actor, member, db } = setup();
    member.name = '另一虚构姓名';
    const p = await service.preview(target.id, { version: 2 }, actor);
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toThrow('原因');
    target.dingtalkId = 'other';
    await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow();
    expect(db.user.updateMany).not.toHaveBeenCalled();
  });
  it('expires after exactly five minutes, including waiting for the final lock', async () => {
    const { service, target, actor, db } = setup();
    let time = Date.now(); jest.spyOn(Date, 'now').mockImplementation(() => time);
    const p = await service.preview(target.id, { version: 2 }, actor);
    db.$queryRaw.mockImplementation(async () => { time += 300_000; });
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toThrow();
    expect(db.externalIdentityBinding.create).not.toHaveBeenCalled();
  });
  it('detects target profile edits and configuration rotation after lookup', async () => {
    const { service, target, actor, dingtalk, db } = setup();
    const p = await service.preview(target.id, { version: 2 }, actor);
    target.phone = '13900000002';
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toThrow();
    target.phone = '13900000001';
    const p2 = await service.preview(target.id, { version: 2 }, actor);
    dingtalk.getIdentitySnapshot.mockReturnValue({ corpId: 'changed', appKey: 'app', appSecret: 'secret' });
    await expect(service.confirm(target.id, { proof: p2.proof, confirmed: true }, actor)).rejects.toThrow();
    expect(db.externalIdentityBinding.create).not.toHaveBeenCalled();
  });
  it('rechecks effective employment after the lock and does not prefer overlapping old active employment', async () => {
    const { service, target, actor, db } = setup();
    const p = await service.preview(target.id, { version: 2 }, actor);
    db.$queryRaw.mockImplementation(async () => { db.employmentRecord.findFirst.mockResolvedValue({ employeeStatus: 'resigned' }); });
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toThrow('任职');
    expect(db.employmentRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }] }));
    expect(db.externalIdentityBinding.create).not.toHaveBeenCalled();
  });
  it('restores the same disabled binding and redacts mobile in audit', async () => {
    const { service, target, actor, db } = setup();
    db.externalIdentityBinding.findMany.mockResolvedValue([{ id: 'same', userId: target.id,
      externalUserId: 'fictional-member', externalUnionId: 'fictional-union', status: 'disabled' }]);
    const p = await service.preview(target.id, { version: 2 }, actor);
    await service.confirm(target.id, { proof: p.proof, confirmed: true, reason: '本人核对13900000001' }, actor);
    expect(db.externalIdentityBinding.create).not.toHaveBeenCalled();
    expect(db.externalIdentityBinding.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'same' }, data: expect.objectContaining({ status: 'enabled' }) }));
    expect(JSON.stringify(db.auditLog.create.mock.calls)).not.toContain(target.phone);
  });
  it('rejects another employees binding or legacy field and maps database race to 409', async () => {
    const { service, target, actor, db } = setup();
    db.user.findFirst.mockResolvedValue({ id: 'other' });
    await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow('其他员工');
    db.user.findFirst.mockResolvedValue(null);
    const p = await service.preview(target.id, { version: 2 }, actor);
    db.externalIdentityBinding.create.mockRejectedValue({ code: 'P2002' });
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toMatchObject({ status: 409 });
  });
  it('rejects provider failure, inactive or missing-phone responses without writing', async () => {
    const { service, target, actor, dingtalk, db, member } = setup();
    member.active = false;
    await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow();
    member.active = true; member.mobile = '';
    await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow();
    dingtalk.findMemberByMobile.mockRejectedValue(new Error('upstream-private-raw'));
    await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow('通讯录权限');
    expect(db.user.updateMany).not.toHaveBeenCalled();
  });
  it('uses one frozen identity snapshot for both proof fingerprint and provider lookup', async () => {
    const { service, target, actor, dingtalk } = setup();
    await service.preview(target.id, { version: 2 }, actor);
    expect(dingtalk.findMemberByMobile).toHaveBeenCalledWith(target.phone, { corpId: 'fictional-corp', appKey: 'fictional-app', appSecret: 'fictional-secret' });
  });
  it('runs fictional provider only behind isolation guard and fictional database markers, never the network provider', async () => {
    process.env.HRM_PREVIEW = 'true';
    const { service, target, actor, db, dingtalk, member } = setup();
    target.phone = '10000000001'; member.mobile = target.phone;
    const fixtures: any = { local_preview_fixture_v1: { fictional: true }, hr_dingtalk_binding_preview_v1: { fictional: true, members: [member] } };
    db.systemConfig.findUnique.mockImplementation(async ({ where }) => ({ value: fixtures[where.key] }));
    const p = await service.preview(target.id, { version: 2 }, actor);
    expect(p.simulation).toBe(true);
    expect(previewGuard).toHaveBeenCalled();
    await service.confirm(target.id, { proof: p.proof, confirmed: true }, actor);
    expect(dingtalk.findMemberByMobile).not.toHaveBeenCalled();
    fixtures.local_preview_fixture_v1.fictional = false;
    await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow('标记');
    fixtures.local_preview_fixture_v1.fictional = true;
    delete fixtures.hr_dingtalk_binding_preview_v1;
    await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow('尚未准备');
    previewGuard.mockImplementation(() => { throw new Error('Not isolated'); });
    await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow('已隔离');
    expect(dingtalk.findMemberByMobile).not.toHaveBeenCalled();
  });
  it('fails closed on changed config while waiting on the final lock', async () => {
    const { service, target, actor, db, dingtalk } = setup();
    const p = await service.preview(target.id, { version: 2 }, actor);
    db.$queryRaw.mockImplementation(async () => { dingtalk.getIdentitySnapshot.mockReturnValue({ corpId: 'rotated', appKey: 'app', appSecret: 'secret' }); });
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toThrow();
    expect(db.externalIdentityBinding.create).not.toHaveBeenCalled();
  });
  it('never writes without explicit identity confirmation or mismatch reason, and wrong-operator attempts do not consume proof', async () => {
    const { service, target, actor, db, member } = setup();
    member.name = '另一虚构姓名';
    const p = await service.preview(target.id, { version: 2 }, actor);
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: false, reason: '已核对' }, actor)).rejects.toThrow('勾选');
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true }, actor)).rejects.toThrow('原因');
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true, reason: '已核对' }, { ...actor, id: target.id })).rejects.toThrow();
    expect(db.externalIdentityBinding.create).not.toHaveBeenCalled();
    expect(db.user.updateMany).not.toHaveBeenCalled();
    await expect(service.confirm(target.id, { proof: p.proof, confirmed: true, reason: '已核对' }, actor)).resolves.toMatchObject({ state: 'enabled', version: 3 });
  });
  it('rejects restoring a disabled binding whose userid or unionid differs, without mutation', async () => {
    const { service, target, actor, db } = setup();
    for (const changed of [{ externalUserId: 'other-member' }, { externalUnionId: 'other-union' }]) {
      db.externalIdentityBinding.findMany.mockResolvedValue([{ id: 'same', userId: target.id,
        externalUserId: 'fictional-member', externalUnionId: 'fictional-union', status: 'disabled', ...changed }]);
      await expect(service.preview(target.id, { version: 2 }, actor)).rejects.toThrow('不能覆盖');
    }
    expect(db.externalIdentityBinding.update).not.toHaveBeenCalled();
    expect(db.user.updateMany).not.toHaveBeenCalled();
  });
});
