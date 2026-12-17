import { hasHrCapability, HR_CAPABILITIES } from './hr-capabilities';
import { canManageEmployeeAccounts } from './account-access';

describe('explicit module permissions', () => {
  it.each(HR_CAPABILITIES)('lets a standard employee hold only %s without becoming HR', capability => {
    const actor = { sysRole: 'employee', hrCapabilities: [capability] };
    expect(hasHrCapability(actor, capability)).toBe(true);
    expect(hasHrCapability({ ...actor, hrCapabilities: [] }, capability)).toBe(false);
  });
  it.each(['hr', 'hr_user', 'manager', 'system_admin'])('%s does not implicitly receive business module abilities', sysRole => {
    expect(hasHrCapability({ sysRole, hrCapabilities: [] }, 'employee_archive_edit')).toBe(false);
    expect(hasHrCapability({ sysRole, hrCapabilities: [] }, 'recruitment_edit')).toBe(false);
  });
  it('does not link personnel archive maintenance to recruitment, payroll, or account administration', () => {
    const actor = { sysRole: 'employee', hrCapabilities: ['employee_archive_edit'] };
    expect(hasHrCapability(actor, 'recruitment_view')).toBe(false);
    expect(hasHrCapability(actor, 'employee_account_manage')).toBe(false);
  });
  it('allows an explicitly authorized standard employee to manage accounts only in formal mode', () => {
    const actor = { sysRole: 'employee', hrCapabilities: ['employee_account_manage'] };
    expect(canManageEmployeeAccounts({ ...actor, loginMode: 'formal' })).toBe(true);
    expect(canManageEmployeeAccounts({ ...actor, loginMode: 'test' })).toBe(false);
  });
});
