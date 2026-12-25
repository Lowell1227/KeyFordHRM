import { ForbiddenException } from '@nestjs/common';
import { AuthService } from './auth.service';

const admin = { id: 'fictional-admin', employeeNo: 'ADMIN', name: '测试·系统管理员', sysRole: 'system_admin',
  accountType: 'service', status: 'active', archivedAt: null, deletedAt: null, isAssessorOnly: false,
  dingtalkId: null, dingtalkUnionId: null, passwordHash: 'synthetic-hash', hrCapabilities: [], authVersion: 0 };
const hr = { ...admin, id: 'fictional-hr', employeeNo: 'HR001', name: '测试·姚遥', sysRole: 'employee', accountType: 'employee' };
const employee = { ...hr, id: 'fictional-employee', employeeNo: 'EMP001', name: '测试·张辰' };
function fixture(user: any = admin, environment: Record<string, string | undefined> = {}, marker: any = { fictional: true }) {
  const configValues = { ENABLE_TEST_QUICK_LOGIN: 'true', NODE_ENV: 'development', HRM_PREVIEW: 'true', ...environment };
  const prisma = { user: { findFirst: jest.fn(async () => user), findMany: jest.fn(async () => [user]) },
    employmentRecord: { findFirst: jest.fn(async ({ where }) => where.changeType === 'resignation' ? null : { employeeStatus: 'active' }) },
    externalIdentityBinding: { findFirst: jest.fn().mockResolvedValue(null) },
    systemConfig: { findUnique: jest.fn(async () => marker ? { value: marker } : null) } };
  const jwt = { signAsync: jest.fn(async () => 'synthetic-token') };
  const service = new AuthService(prisma as any, jwt as any,
    { get: (key: string, fallback?: any) => configValues[key] ?? fallback } as any, {} as any,
    { getForUser: jest.fn(async () => ({})) } as any);
  return { service, prisma, jwt };
}
describe('isolated preview quick login', () => {
  it('gives only the exact fictional ADMIN service identity a formal preview token', async () => {
    const f = fixture();
    const result = await f.service.testLogin({ employeeNo: 'ADMIN' });
    expect(result.user).toMatchObject({ loginMode: 'formal', authMethod: 'preview', canManageEmployeeAccounts: true });
    expect(f.jwt.signAsync).toHaveBeenCalledWith(expect.objectContaining({ loginMode: 'formal', authMethod: 'preview' }));
    expect(f.prisma.systemConfig.findUnique).toHaveBeenCalledWith({ where: { key: 'local_preview_fixture_v1' } });
  });
  it('rejects an active authoritative DingTalk binding even with empty legacy identity columns', async () => {
    const f = fixture();
    f.prisma.externalIdentityBinding.findFirst.mockResolvedValue({ id: 'authoritative-binding' });
    await expect(f.service.testLogin({ employeeNo: 'ADMIN' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.prisma.externalIdentityBinding.findFirst).toHaveBeenCalledWith({ where: {
      userId: admin.id, provider: 'dingtalk', status: 'enabled', endedAt: null,
    } });
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it.each([employee, { ...employee, accountType: 'service' }, { ...admin, accountType: 'employee' }, { ...admin, isAssessorOnly: true }])('keeps other preview identities in test mode', async user => {
    const f = fixture(user);
    expect((await f.service.testLogin({ employeeNo: user.employeeNo })).user.loginMode).toBe('test');
  });
  it('rejects an archived controlled preview account', async () => {
    const f = fixture({ ...admin, archivedAt: new Date() });
    await expect(f.service.testLogin({ employeeNo: 'ADMIN' })).rejects.toMatchObject({ status: 401 });
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it.each([{ NODE_ENV: 'production' }, { NODE_ENV: 'test' }, { HRM_PREVIEW: 'false' }])('never makes a non-isolated environment formal %j', async environment => {
    const f = fixture(admin, environment);
    expect((await f.service.testLogin({ employeeNo: 'ADMIN' })).user.loginMode).toBe('test');
    expect(f.prisma.systemConfig.findUnique).not.toHaveBeenCalled();
  });
  it.each([null, { fictional: false }, { fictional: 'true' }])('requires the actual fictional database marker %j', async marker => {
    const f = fixture(admin, {}, marker);
    expect((await f.service.testLogin({ employeeNo: 'ADMIN' })).user.loginMode).toBe('test');
  });
  it.each([{ sysRole: 'employee' }, { name: 'Another identity' }, { dingtalkId: 'bound' }, { dingtalkUnionId: 'bound' }])('rejects ADMIN identity substitution %j', async override => {
    const f = fixture({ ...admin, ...override });
    await expect(f.service.testLogin({ employeeNo: 'ADMIN' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it('lists and logs in the employee-role HR001 fixture without a legacy HR role exception', async () => {
    const f = fixture(hr);
    expect((await f.service.getTestAccounts()).accounts).toEqual([expect.objectContaining({ employeeNo: 'HR001', sysRole: 'employee', roleLabel: '全模块授权场景（虚构）' })]);
    expect((await f.service.testLogin({ employeeNo: 'HR001' })).user).toMatchObject({ sysRole: 'employee', loginMode: 'test' });
  });
});
