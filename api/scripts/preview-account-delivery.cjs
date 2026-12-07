/* Read-only rollout inventory. Never resets a password, enables an account or applies migrations. */
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');
const { createHash } = require('node:crypto');

async function classifyAccount(user) {
  if (user.accountType === 'service') return { employeeNo: user.employeeNo, category: 'independent_service', proposedState: null };
  let credentialKind = user.passwordHash ? 'other_unverified' : 'not_set';
  if (user.passwordHash) {
    const prefixed = user.passwordHash.startsWith('sha256-bcrypt$');
    const hash = prefixed ? user.passwordHash.slice(14) : user.passwordHash;
    for (const [value, kind] of [['0000', 'shared_test_0000'], ['000000', 'shared_test_000000']]) {
      const input = prefixed ? createHash('sha256').update(value).digest('hex') : value;
      if (await bcrypt.compare(input, hash)) { credentialKind = kind; break; }
    }
  }
  return { id: user.id, employeeNo: user.employeeNo, name: user.name, status: user.status, systemRole: user.sysRole,
    category: 'employee', proposedState: user.externalIdentityBindings.some(binding => binding.status === 'enabled') ? 'enabled' : 'pending',
    credentialKind, needsOwnIdentityProof: true,
    note: credentialKind === 'other_unverified' ? '保留原密码摘要；上线前核定是否为本人密码，不自动覆盖' : '测试状态统一使用0000；正式使用先经本人钉钉验证设密' };
}

async function preview(url) {
  if (!url || !/^postgres(ql)?:\/\//.test(url)) throw new Error('必须显式提供只读核对目标的环境变量，不默认读取项目.env');
  const db = new PrismaClient({ datasources: { db: { url } }, log: [], errorFormat: 'minimal' });
  try {
    const users = await db.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      return tx.user.findMany({ where: { deletedAt: null, accountType: { in: ['employee', 'service'] } },
        orderBy: [{ employeeNo: 'asc' }, { id: 'asc' }], select: { id: true, employeeNo: true, name: true, status: true, sysRole: true,
          accountType: true, passwordHash: true, externalIdentityBindings: { where: { provider: 'dingtalk', endedAt: null }, select: { status: true } } } });
    }, { isolationLevel: 'RepeatableRead' });
    const items = []; for (const user of users) items.push(await classifyAccount(user));
    return { readOnly: true, generatedAt: new Date().toISOString(), total: items.length,
      summary: { enabled: items.filter(i => i.proposedState === 'enabled').length,
        pending: items.filter(i => i.proposedState === 'pending').length,
        sharedSixZeros: items.filter(i => i.credentialKind === 'shared_test_000000').length,
        independentServices: items.filter(i => i.category === 'independent_service').length }, items };
  } finally { await db.$disconnect(); }
}

module.exports = { classifyAccount, preview };
if (require.main === module) {
  const envIndex = process.argv.indexOf('--database-url-env');
  const envName = envIndex >= 0 ? process.argv[envIndex + 1] : undefined;
  if (!envName || !/^[A-Z][A-Z0-9_]+$/.test(envName)) { console.error('用法：node scripts/preview-account-delivery.cjs --database-url-env 专用环境变量名；仅核对，不修改'); process.exitCode = 1; }
  else preview(process.env[envName]).then(result => process.stdout.write(JSON.stringify(result, null, 2) + '\n'))
    .catch(() => { console.error('只读核对未完成，请检查显式目标和读取权限；未修改任何账号。'); process.exitCode = 1; });
}
