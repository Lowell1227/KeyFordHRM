import * as bcrypt from 'bcrypt';
const { classifyAccount } = require('../../scripts/preview-account-delivery.cjs');
describe('read-only account rollout classification', () => {
  it('identifies the known old shared value without overwriting or outputting a hash', async () => {
    const user = { id: 'fictional-user', name: '虚构员工', employeeNo: 'FA001', accountType: 'employee',
      status: 'active', passwordHash: await bcrypt.hash('000000', 4), externalIdentityBindings: [] };
    const before = user.passwordHash, result = await classifyAccount(user);
    expect(result).toMatchObject({ credentialKind: 'shared_test_000000', proposedState: 'pending' });
    expect(user.passwordHash).toBe(before); expect(JSON.stringify(result)).not.toContain(before);
    const strong = { ...user, passwordHash: await bcrypt.hash('Fictional-Own-Password', 4), externalIdentityBindings: [{ status: 'enabled' }] };
    expect(await classifyAccount(strong)).toMatchObject({ credentialKind: 'other_unverified', proposedState: 'enabled' });
  });
  it('never places the independent emergency account into the shared test flow', async () => {
    expect(await classifyAccount({ accountType: 'service', employeeNo: 'ADMIN' })).toEqual({ employeeNo: 'ADMIN', category: 'independent_service', proposedState: null });
  });
});
