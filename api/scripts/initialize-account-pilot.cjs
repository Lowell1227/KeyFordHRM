/* Explicit, one-off pilot initialization. This module never connects or runs on startup. */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const allowedStatuses = new Set(['active', 'probation']);
const reason = '初始试用范围调整：仅保留已确认的人事人员正式登录，其他员工设为未开通';
const userWhere = { accountType: 'employee', deletedAt: null };

function retainedFingerprint(user) {
  const values = Object.fromEntries(Object.entries(user).filter(([key]) =>
    !['accountAccessState', 'authVersion', 'updatedAt'].includes(key)).sort(([a], [b]) => a.localeCompare(b)));
  return createHash('sha256').update(JSON.stringify(values, (_, value) => typeof value === 'bigint' ? value.toString() : value)).digest('hex');
}

async function inspectPilot(tx, keepIdentities, operatorId) {
  assert.equal(keepIdentities.length, 4, 'Four explicitly reviewed identities are required');
  assert.equal(new Set(keepIdentities.map(item => item.id)).size, 4);
  assert.equal(new Set(keepIdentities.map(item => item.employeeNo)).size, 4);
  const actor = await tx.user.findUnique({ where: { id: operatorId } });
  assert.ok(actor && actor.accountType === 'service' && actor.sysRole === 'system_admin'
    && actor.status === 'active' && !actor.deletedAt && !actor.archivedAt && !actor.isAssessorOnly,
  'An eligible independent administrator is required');
  const users = await tx.user.findMany({ where: userWhere, orderBy: { id: 'asc' } });
  const keep = keepIdentities.map(identity => {
    const user = users.find(item => item.id === identity.id && item.employeeNo === identity.employeeNo);
    assert.ok(user && allowedStatuses.has(user.status) && !user.archivedAt && !user.isAssessorOnly,
      'A retained pilot identity is missing or ineligible');
    assert.equal(user.accountAccessState, 'enabled', 'This correction only retains already enabled identities');
    return user;
  });
  const bindings = await tx.externalIdentityBinding.findMany({ where: {
    userId: { in: keep.map(user => user.id) }, provider: 'dingtalk', status: 'enabled', endedAt: null,
  }, select: { userId: true } });
  assert.equal(new Set(bindings.map(binding => binding.userId)).size, 4, 'All retained identities require current DingTalk authorization');
  const kept = new Set(keep.map(user => user.id));
  const changes = users.filter(user => !kept.has(user.id) && user.accountAccessState !== 'pending');
  return { actor, users, keep, changes };
}

async function initializePilot(tx, keepIdentities, operatorId) {
  // Use the same global user-lock order as settings/account operations, including the actor.
  await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
  await tx.$queryRawUnsafe("SELECT id FROM users WHERE (account_type='employee' AND deleted_at IS NULL) OR id=$1::uuid ORDER BY id FOR UPDATE", operatorId);
  const plan = await inspectPilot(tx, keepIdentities, operatorId);
  const fingerprints = new Map(plan.users.map(user => [user.id, retainedFingerprint(user)]));
  const changes = [];
  for (const user of plan.changes) {
    const updated = await tx.user.update({ where: { id: user.id, authVersion: user.authVersion,
      accountAccessState: user.accountAccessState }, data: { accountAccessState: 'pending', authVersion: { increment: 1 } } });
    await tx.auditLog.create({ data: { userId: operatorId, action: 'initialize_employee_account_delivery',
      entityType: 'employee_account', entityId: user.id,
      oldValue: { state: user.accountAccessState, authVersion: user.authVersion },
      newValue: { state: 'pending', authVersion: updated.authVersion, reason, credentialPreserved: true } } });
    changes.push({ id: user.id, employeeNo: user.employeeNo, fromState: user.accountAccessState,
      toState: 'pending', previousVersion: user.authVersion, version: updated.authVersion });
  }
  const after = await tx.user.findMany({ where: userWhere, orderBy: { id: 'asc' } });
  assert.equal(after.length, plan.users.length, 'User inventory changed; retry after review');
  const kept = new Set(plan.keep.map(user => user.id));
  for (const user of after) {
    assert.equal(retainedFingerprint(user), fingerprints.get(user.id), 'Unrelated user data changed');
    assert.equal(user.accountAccessState, kept.has(user.id) ? 'enabled' : 'pending');
    const previous = plan.users.find(item => item.id === user.id);
    assert.equal(user.authVersion, previous.authVersion + (plan.changes.some(item => item.id === user.id) ? 1 : 0));
  }
  return { employeeCount: after.length, retained: plan.keep.map(user => ({ id: user.id, employeeNo: user.employeeNo })),
    changed: changes, unchanged: after.length - changes.length, preservedBusinessValues: true, reason };
}

module.exports = { inspectPilot, initializePilot, retainedFingerprint };
