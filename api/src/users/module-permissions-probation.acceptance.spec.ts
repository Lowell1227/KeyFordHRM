import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { CURRENT_WORKER_STATUSES } from '../common/personnel/current-worker';
import { EmployeeAccountAccessService } from './employee-account-access.service';

jest.mock('bcrypt', () => ({ compare: jest.fn(), hash: jest.fn() }));

// Pure service integration: real eligibility logic, synthetic persistence only.
function scenario(binding: 'enabled' | 'disabled' | null, employment = 'probation') {
  const operator: any = { id: '00000000-0000-4000-8000-000000000001', sysRole: 'system_admin',
    accountType: 'service', status: 'active', accountAccessState: 'enabled', authVersion: 1,
    archivedAt: null, deletedAt: null, isAssessorOnly: false, hrCapabilities: [] };
  const employee: any = { ...operator, id: '00000000-0000-4000-8000-000000000002',
    sysRole: 'employee', accountType: 'employee', status: 'probation', accountAccessState: 'pending', authVersion: 0 };
  const db: any = { $queryRaw: jest.fn(), user: {
    findUnique: jest.fn(async ({ where }) => where.id === operator.id ? operator : employee),
    update: jest.fn(async ({ data }) => ({ ...employee, ...data, authVersion: employee.authVersion + 1 })),
  }, employmentRecord: { findFirst: jest.fn(async ({ where }) => where.changeType === 'resignation' || !employment
    ? null : { id: 'synthetic-employment', employeeStatus: employment }) },
  externalIdentityBinding: { findFirst: jest.fn(async ({ where }) => binding && (!where.status || where.status === binding) ? { status: binding } : null) },
  auditLog: { create: jest.fn(), findMany: jest.fn(async () => []) } };
  db.$transaction = jest.fn(async fn => fn(db));
  const auth = new AuthService(db, {} as any, {} as any, {} as any, {} as any);
  return { employee, db, auth, actor: { ...operator, loginMode: 'formal' } as any,
    accounts: new EmployeeAccountAccessService(db, auth) };
}

describe('module-permissions acceptance: probation account eligibility', () => {
  it('classifies probation as a current worker and opens a verified probation account', async () => {
    expect(CURRENT_WORKER_STATUSES).toContain('probation');
    const { employee, db, actor, accounts } = scenario('enabled');
    await expect(accounts.setState(employee.id, { state: 'enabled', version: 0 }, actor)).resolves.toEqual({ state: 'enabled', version: 1 });
    expect(db.user.update).toHaveBeenCalledTimes(1);
    expect(db.employmentRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: employee.id }) }));
  });
  it.each([null, 'disabled'] as const)('rejects probation with %s binding without writing account state', async binding => {
    const { employee, db, actor, accounts } = scenario(binding);
    await expect(accounts.setState(employee.id, { state: 'enabled', version: 0 }, actor)).rejects.toBeInstanceOf(BadRequestException);
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });
  it.each(['', 'resigned'])('does not let verified binding bypass invalid employment %s', async employment => {
    const { employee, db, actor, accounts } = scenario('enabled', employment);
    await expect(accounts.setState(employee.id, { state: 'enabled', version: 0 }, actor)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(db.user.update).not.toHaveBeenCalled();
  });
});
