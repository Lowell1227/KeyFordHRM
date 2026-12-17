import { accountLoginMode, canManageEmployeeAccounts, canUseCredentialProof, validatePersonalPassword } from './account-access';

describe('employee account delivery policy', () => {
  const user = { accountType: 'employee', accountAccessState: 'pending', authVersion: 2 };
  it.each(['pending', 'paused'])('%s permits only the shared test credential and labels it test', state => {
    expect(accountLoginMode({ ...user, accountAccessState: state }, '0000')).toBe('test');
    expect(() => accountLoginMode({ ...user, accountAccessState: state }, '000000')).toThrow();
    expect(() => accountLoginMode({ ...user, accountAccessState: state }, 'OwnPassword123')).toThrow();
  });
  it('enabled rejects public credentials; service identity is never a test password shortcut', () => {
    expect(() => accountLoginMode({ ...user, accountAccessState: 'enabled' }, '0000')).toThrow();
    expect(() => accountLoginMode({ ...user, accountAccessState: 'enabled' }, '000000')).toThrow();
    expect(accountLoginMode({ ...user, accountAccessState: 'enabled' }, 'OwnPassword123')).toBe('formal');
    expect(accountLoginMode({ ...user, accountType: 'service' }, '0000')).toBe('formal');
  });
  it('only an explicitly assigned formal account manager can manage employee accounts', () => {
    expect(canManageEmployeeAccounts({ sysRole: 'hr', loginMode: 'formal', hrCapabilities: [] })).toBe(false);
    expect(canManageEmployeeAccounts({ sysRole: 'hr_user', loginMode: 'formal', hrCapabilities: ['employee_account_manage'] })).toBe(true);
    expect(canManageEmployeeAccounts({ sysRole: 'employee', loginMode: 'formal', hrCapabilities: ['employee_account_manage'] })).toBe(true);
    expect(canManageEmployeeAccounts({ sysRole: 'system_admin', loginMode: 'test' })).toBe(false);
    expect(canManageEmployeeAccounts({ sysRole: 'system_admin', loginMode: 'formal' })).toBe(true);
  });
  it('a fresh own DingTalk proof expires after five minutes and rejects future timestamps', () => {
    const now = 1_000_000;
    expect(canUseCredentialProof({ loginMode: 'formal', authMethod: 'dingtalk', authenticatedAt: now - 300_000 }, now)).toBe(true);
    expect(canUseCredentialProof({ loginMode: 'formal', authMethod: 'dingtalk', authenticatedAt: now - 300_001 }, now)).toBe(false);
    expect(canUseCredentialProof({ loginMode: 'test', authMethod: 'dingtalk', authenticatedAt: now }, now)).toBe(false);
    expect(canUseCredentialProof({ loginMode: 'formal', authMethod: 'dingtalk', authenticatedAt: now + 1 }, now)).toBe(false);
  });
  it('personal passwords support phrases and reject public all-zero values', () => {
    expect(() => validatePersonalPassword('OwnPassword123', 'OwnPassword123')).not.toThrow();
    expect(() => validatePersonalPassword('00000000', '00000000')).toThrow();
    expect(() => validatePersonalPassword('1234', '1234')).toThrow();
    expect(() => validatePersonalPassword('OwnPassword123', 'OtherPassword123')).toThrow();
  });
});
