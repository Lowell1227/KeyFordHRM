/* Migration and restore rehearsal on a disposable PostgreSQL container with fictional rows only. */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');
const root = path.resolve(__dirname, '../../..');
const owner = 'hrm-account-migration-isolated-test', name = `hrm-account-migration-${randomUUID().slice(0, 8)}`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hrm-account-migration-'));
const command = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let db, restored;
function migrate(schema, url) {
  execFileSync(process.execPath, [path.join(root, 'api/node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', schema],
    { cwd: path.join(root, 'api'), env: { ...process.env, DATABASE_URL: url }, stdio: ['ignore', 'pipe', 'pipe'] });
}
async function run() {
  const schema = execFileSync('git', ['show', '96153c6d:api/prisma/schema.prisma'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(temp, 'schema.prisma'), schema); fs.mkdirSync(path.join(temp, 'migrations'));
  const names = execFileSync('git', ['ls-tree', '--name-only', '96153c6d:api/prisma/migrations'], { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/);
  for (const entry of names) fs.cpSync(path.join(root, 'api/prisma/migrations', entry), path.join(temp, 'migrations', entry), { recursive: true });
  const password = randomUUID();
  command(['run', '--rm', '-d', '--name', name, '--label', `hrm.owner=${owner}`, '--memory', '256m', '--cpus', '1',
    '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_DB=account_migration_test', '-p', '127.0.0.1::5432', 'postgres:14-alpine']);
  for (let i = 0; i < 60; i++) { try { command(['exec', name, 'pg_isready', '-U', 'postgres']); break; } catch { await delay(200); } }
  const port = command(['port', name, '5432/tcp']).split(':').pop();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/account_migration_test?connection_limit=2`;
  migrate(path.join(temp, 'schema.prisma'), url);
  db = new PrismaClient({ datasources: { db: { url } }, log: [], errorFormat: 'minimal' });
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const hashes = [await bcrypt.hash('000000', 4), await bcrypt.hash(`Fictional-${randomUUID()}`, 4), null, await bcrypt.hash(`Emergency-${randomUUID()}`, 4)];
  for (let i = 0; i < ids.length; i++) {
    await db.$executeRaw`INSERT INTO users(id,name,employee_no,status,account_type,sys_role,password_hash,updated_at)
      VALUES(${ids[i]}::uuid,${`虚构迁移${i}`},${`FM-${i}`},'active',${i === 3 ? 'service' : 'employee'}::account_type,
        ${i === 3 ? 'system_admin' : 'employee'}::sys_role,${hashes[i]},now())`;
  }
  for (const [index, state] of [[1, 'enabled'], [2, 'disabled']]) {
    await db.$executeRaw`INSERT INTO external_identity_bindings(id,user_id,provider,external_union_id,status,updated_at)
      VALUES(${randomUUID()}::uuid,${ids[index]}::uuid,'dingtalk',${`fictional-union-${index}`},${state}::external_identity_status,now())`;
  }
  const before = await db.$queryRaw`SELECT to_jsonb(u) AS row FROM users u ORDER BY id`;
  const dump = execFileSync('docker', ['exec', name, 'pg_dump', '-U', 'postgres', '-Fc', 'account_migration_test'], { stdio: ['ignore', 'pipe', 'pipe'] });
  assert.ok(dump.subarray(0, 5).toString() === 'PGDMP');
  command(['exec', name, 'createdb', '-U', 'postgres', 'account_restore_test']);
  execFileSync('docker', ['exec', '-i', name, 'pg_restore', '-U', 'postgres', '-d', 'account_restore_test', '--exit-on-error'], { input: dump, stdio: ['pipe', 'pipe', 'pipe'] });
  const restoredUrl = new URL(url); restoredUrl.pathname = '/account_restore_test';
  restored = new PrismaClient({ datasources: { db: { url: restoredUrl.toString() } }, log: [], errorFormat: 'minimal' });
  const recovered = await restored.$queryRaw`SELECT to_jsonb(u) AS row FROM users u ORDER BY id`;
  assert.ok(JSON.stringify(recovered) === JSON.stringify(before), 'fictional account snapshot must recover unchanged');
  console.log('PASS fictional baseline backup restores the exact user snapshot');
  migrate(path.join(root, 'api/prisma/schema.prisma'), url);
  const after = await db.$queryRaw`SELECT to_jsonb(u)-'account_access_state'-'auth_version'-'personal_password_verified_at' AS row FROM users u ORDER BY id`;
  // Existing users_updated_at trigger intentionally timestamps the one state backfill.
  // Verify that exception precisely; never ignore a changed credential or business field.
  const changedFields = before.flatMap((entry, index) => Object.keys(entry.row).filter(key => key !== 'updated_at' && JSON.stringify(entry.row[key]) !== JSON.stringify(after[index].row[key])).map(key => `${index}:${key}`));
  assert.deepEqual(changedFields, [], 'all original account business fields must remain unchanged (field names only)');
  for (let index = 0; index < before.length; index++) {
    const original = before[index].row, migrated = after[index].row;
    if (original.id === ids[1]) assert.ok(new Date(migrated.updated_at) >= new Date(original.updated_at));
    else assert.equal(migrated.updated_at, original.updated_at, 'unmapped rows must not be rewritten');
  }
  console.log('PASS original credentials/permissions/business fields preserved; only mapped delivery row gets the existing update timestamp');
  const rows = await db.user.findMany({ orderBy: { employeeNo: 'asc' }, select: { id: true, accountAccessState: true, authVersion: true, personalPasswordVerifiedAt: true } });
  assert.deepEqual(rows.map(row => row.accountAccessState), ['pending', 'enabled', 'pending', 'pending']);
  assert.ok(rows.every(row => row.authVersion === 0 && row.personalPasswordVerifiedAt === null));
  console.log('PASS only the existing enabled DingTalk association maps to enabled; emergency identity stays separate');
  const failed = await db.$queryRaw`SELECT count(*)::int AS count FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL`;
  assert.equal(failed[0].count, 0);
  console.log('PASS no unfinished migrations; no production or existing preview database accessed');
}
run().catch(error => { console.error(error.name, error.message); process.exitCode = 1; }).finally(async () => {
  await Promise.allSettled([db?.$disconnect(), restored?.$disconnect()]);
  try { if (command(['inspect', '-f', '{{index .Config.Labels "hrm.owner"}}', name]) === owner) command(['rm', '-f', name]); } catch {}
  const resolved = fs.realpathSync(temp), parent = fs.realpathSync(os.tmpdir());
  if (path.dirname(resolved) === parent && path.basename(resolved).startsWith('hrm-account-migration-')) fs.rmSync(resolved, { recursive: true });
});
