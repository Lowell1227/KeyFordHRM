/* Disposable PostgreSQL only. No project environment file or existing container is used. */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { PrismaClient, Prisma } = require('@prisma/client');
const { PrismaService } = require('../../src/prisma/prisma.service');
const { OperationSourceContextService } = require('../../src/common/operation-source/operation-source-context.service');
const { OperationSourceService } = require('../../src/common/operation-source/operation-source.service');

const name = `hrm-operation-source-${randomUUID().slice(0, 8)}`;
const owner = 'hrm-operation-source-isolated-test';
const command = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const context = new OperationSourceContextService();
const actor = randomUUID();
const source = mode => ({ loginMode: mode, authMethod: mode === 'test' ? 'test_password' : 'password', actorUserId: actor, requestId: randomUUID() });
let native, db, passed = 0;
async function test(title, work) { await work(); passed++; console.log(`PASS ${title}`); }
async function metadata(id) {
  const rows = await native.$queryRaw`SELECT * FROM operation_source_records WHERE entity_id=${id}::uuid`;
  assert.equal(rows.length, 1); return rows[0];
}
async function events(id) {
  return native.$queryRaw`SELECT e.* FROM operation_source_events e JOIN operation_source_records r ON r.id=e.source_record_id WHERE r.entity_id=${id}::uuid ORDER BY e.occurred_at,e.id`;
}
const create = (id, label) => db.department.create({ data: { id, name: label }, select: { id: true, name: true } });

async function run() {
  const password = randomUUID();
  command(['run', '--rm', '-d', '--name', name, '--label', `hrm.owner=${owner}`, '--memory', '256m', '--cpus', '1',
    '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_DB=operation_source_test', '-p', '127.0.0.1::5432', 'postgres:14-alpine']);
  for (let i = 0; i < 60; i++) {
    try { command(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']); break; } catch { await delay(200); }
  }
  const port = command(['port', name, '5432/tcp']).split(':').pop();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/operation_source_test?connection_limit=6`;
  native = new PrismaClient({ datasources: { db: { url } }, log: [], errorFormat: 'minimal' });
  db = new PrismaService({ datasources: { db: { url } }, log: [], errorFormat: 'minimal' });
  if (process.argv.includes('--full-migrations')) {
    execFileSync(process.execPath, [path.join(__dirname, '../../node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(__dirname, '../../prisma/schema.prisma')],
      { env: { ...process.env, DATABASE_URL: url }, stdio: ['ignore', 'pipe', 'pipe'] });
    const service = new OperationSourceService(db), coverage = await service.coverage();
    assert.ok(coverage.length >= 100);
    assert.deepEqual(coverage.filter(row => !row.tracked), []);
    const id = randomUUID(); await context.run(source('test'), () => create(id, 'Synthetic full migration source'));
    assert.equal((await metadata(id)).created_login_mode, 'test');
    console.log(`PASS full repository migrations: ${coverage.length} business tables tracked, no missing row triggers; real Prisma write marked test.`);
    console.log(`Tracked tables: ${coverage.map(row => row.tableName).join(', ')}`);
    return;
  }
  await native.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
  await native.$executeRawUnsafe(`CREATE TYPE company_code AS ENUM ('fuede')`);
  await native.$executeRawUnsafe(`CREATE TABLE departments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name varchar(100) NOT NULL,
    dingtalk_dept_id varchar(64),full_path varchar(500),parent_id uuid REFERENCES departments(id) ON DELETE SET NULL,
    leader_id uuid,approver_id uuid,company company_code DEFAULT 'fuede',sort_order int DEFAULT 0,is_active boolean DEFAULT true,
    created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now())`);
  await native.$executeRawUnsafe(`CREATE TABLE positions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),code varchar(40) UNIQUE,name varchar(100))`);
  await native.$executeRawUnsafe(`CREATE TABLE talent_interview_participants (interview_id uuid,user_id uuid,user_name_snapshot text,PRIMARY KEY(interview_id,user_id))`);
  await native.$executeRawUnsafe(`CREATE TABLE system_configs (key text PRIMARY KEY,value jsonb)`);
  await native.$executeRawUnsafe(`CREATE TABLE _prisma_migrations (id text PRIMARY KEY)`);
  const legacyId = randomUUID();
  await native.$executeRaw`INSERT INTO departments(id,name) VALUES (${legacyId}::uuid,'Synthetic preexisting')`;
  const migration = path.join(__dirname, '../../prisma/migrations/20261207120000_operation_sources/migration.sql');
  if (fs.existsSync(migration)) {
    execFileSync('docker', ['exec', '-i', name, 'psql', '-U', 'postgres', '-d', 'operation_source_test', '-v', 'ON_ERROR_STOP=1'],
      { input: fs.readFileSync(migration), stdio: ['pipe', 'pipe', 'pipe'] });
  }
  await test('provenance migration installs row triggers without backfilling legacy data', async () => {
    const found = await native.$queryRaw`SELECT to_regclass('public.operation_source_records') IS NOT NULL AS present`;
    assert.equal(found[0].present, true, 'operation-source trigger/metadata feature is missing');
    assert.equal((await native.$queryRaw`SELECT count(*)::int AS count FROM operation_source_records`)[0].count, 0);
  });
  await test('standalone ORM writes keep test creation distinct from later formal edits', async () => {
    const id = randomUUID(); await context.run(source('test'), () => create(id, 'Synthetic test'));
    const first = await metadata(id); assert.equal(first.created_login_mode, 'test'); assert.equal(first.has_test_mutation, false);
    await context.run(source('formal'), () => db.department.update({ where: { id }, data: { name: 'Synthetic formal edit' }, select: { id: true } }));
    const last = await metadata(id); assert.equal(last.created_login_mode, 'test'); assert.equal(last.last_login_mode, 'formal');
    assert.equal((await events(id)).length, 2);
  });
  await test('test editing formal or preexisting records does not relabel their creation', async () => {
    const id = randomUUID(); await context.run(source('formal'), () => create(id, 'Synthetic formal'));
    for (const target of [id, legacyId]) await context.run(source('test'), () => db.department.update({ where: { id: target }, data: { name: 'Synthetic test edit' }, select: { id: true } }));
    const formal = await metadata(id), legacy = await metadata(legacyId);
    assert.equal(formal.created_login_mode, 'formal'); assert.equal(formal.has_test_mutation, true);
    assert.equal(legacy.created_login_mode, 'unknown'); assert.equal(legacy.created_at, null); assert.equal(legacy.has_test_mutation, true);
  });
  await test('interactive transaction rollback removes both row and its source', async () => {
    const id = randomUUID();
    await assert.rejects(context.run(source('test'), () => db.$transaction(async tx => {
      await tx.department.create({ data: { id, name: 'Synthetic rollback' }, select: { id: true } });
      assert.equal((await tx.$queryRaw`SELECT last_login_mode FROM operation_source_records WHERE entity_id=${id}::uuid`)[0].last_login_mode, 'test');
      throw new Error('Synthetic rollback');
    })), /Synthetic rollback/);
    assert.equal((await native.$queryRaw`SELECT count(*)::int AS count FROM operation_source_records WHERE entity_id=${id}::uuid`)[0].count, 0);
    assert.equal(await native.department.count({ where: { id } }), 0);
  });
  await test('batch transaction preserves result positions and atomicity', async () => {
    const ids = [randomUUID(), randomUUID()];
    const result = await context.run(source('test'), () => db.$transaction(ids.map((id, i) => create(id, `Synthetic batch ${i}`))));
    assert.deepEqual(result.map(row => row.id), ids);
    for (const id of ids) assert.equal((await metadata(id)).created_login_mode, 'test');
    const failed = randomUUID();
    await assert.rejects(context.run(source('test'), () => db.$transaction([create(failed, 'Synthetic first'), create(failed, 'Synthetic duplicate')])));
    assert.equal((await native.$queryRaw`SELECT count(*)::int AS count FROM operation_source_records WHERE entity_id=${failed}::uuid`)[0].count, 0);
  });
  await test('createMany, updateMany, deleteMany and skipped duplicates record each affected row only', async () => {
    const ids = [randomUUID(), randomUUID()];
    await context.run(source('test'), () => db.department.createMany({ data: ids.map(id => ({ id, name: 'Synthetic many' })) }));
    await context.run(source('test'), () => db.department.createMany({ data: [{ id: ids[0], name: 'Synthetic skipped' }], skipDuplicates: true }));
    await context.run(source('formal'), () => db.department.updateMany({ where: { id: { in: ids } }, data: { name: 'Synthetic bulk edit' } }));
    await context.run(source('test'), () => db.department.deleteMany({ where: { id: { in: ids } } }));
    for (const id of ids) { const row = await metadata(id); assert.ok(row.deleted_at); assert.equal(row.test_mutation_count, 1); assert.equal((await events(id)).length, 3); }
  });
  await test('nested create and cascaded database updates inherit one atomic source', async () => {
    const parent = randomUUID(), child = randomUUID();
    await context.run(source('test'), () => db.department.create({ data: { id: parent, name: 'Synthetic parent', children: { create: { id: child, name: 'Synthetic child' } } }, select: { id: true, children: { select: { id: true } } } }));
    assert.equal((await metadata(child)).created_login_mode, 'test');
    await context.run(source('formal'), () => db.department.delete({ where: { id: parent }, select: { id: true } }));
    assert.equal((await metadata(child)).last_login_mode, 'formal');
  });
  await test('raw template, Prisma.sql and unsafe positional APIs retain source and rollback', async () => {
    const ids = Array.from({ length: 4 }, () => randomUUID());
    await context.run(source('test'), () => db.$executeRaw`INSERT INTO departments(id,name) VALUES (${ids[0]}::uuid,'Synthetic raw template')`);
    await context.run(source('formal'), () => db.$queryRaw(Prisma.sql`INSERT INTO departments(id,name) VALUES (${ids[1]}::uuid,'Synthetic raw sql') RETURNING id`));
    await context.run(source('test'), () => db.$executeRawUnsafe('INSERT INTO departments(id,name) VALUES ($1::uuid,$2)', ids[2], 'Synthetic raw positional'));
    await context.run(source('formal'), () => db.$queryRawUnsafe('INSERT INTO departments(id,name) VALUES ($1::uuid,$2) RETURNING id', ids[3], 'Synthetic raw positional query'));
    for (let i = 0; i < ids.length; i++) assert.equal((await metadata(ids[i])).created_login_mode, i % 2 ? 'formal' : 'test');
  });
  await test('unknown jobs and direct SQL remain unknown and pooled connections do not leak modes', async () => {
    const id = randomUUID(); await create(id, 'Synthetic unknown job');
    assert.equal((await metadata(id)).created_login_mode, 'unknown');
    const direct = randomUUID(); await native.$executeRaw`INSERT INTO departments(id,name) VALUES (${direct}::uuid,'Synthetic direct')`;
    assert.equal((await metadata(direct)).created_login_mode, 'unknown');
    const ids = Array.from({ length: 12 }, () => randomUUID());
    await Promise.all(ids.map((id, i) => context.run(source(i % 2 ? 'test' : 'formal'), () => create(id, 'Synthetic parallel'))));
    for (let i = 0; i < ids.length; i++) assert.equal((await metadata(ids[i])).created_login_mode, i % 2 ? 'test' : 'formal');
  });
  await test('composite/natural keys are hashed and business secrets are absent from metadata', async () => {
    const interview = randomUUID(), user = randomUUID(), secret = 'Synthetic-private-payload-that-must-not-be-copied';
    await context.run(source('test'), () => db.$executeRaw`INSERT INTO talent_interview_participants VALUES (${interview}::uuid,${user}::uuid,${secret})`);
    await context.run(source('formal'), () => db.$executeRaw`INSERT INTO system_configs VALUES ('Synthetic-config',${JSON.stringify({ password: secret })}::jsonb)`);
    const all = await native.$queryRaw`SELECT to_jsonb(r)::text AS text FROM operation_source_records r UNION ALL SELECT to_jsonb(e)::text FROM operation_source_events e`;
    assert.equal(all.some(row => row.text.includes(secret) || row.text.includes(interview) || row.text.includes('Synthetic-config')), false);
    assert.equal((await native.$queryRaw`SELECT count(*)::int AS count FROM operation_source_records WHERE table_name='talent_interview_participants' AND entity_id IS NULL`)[0].count, 1);
  });
  await test('physical reinsert starts a new generation while retaining previous events', async () => {
    const id = randomUUID(); await context.run(source('formal'), () => create(id, 'Synthetic first generation'));
    await context.run(source('test'), () => db.department.delete({ where: { id }, select: { id: true } }));
    await context.run(source('test'), () => create(id, 'Synthetic second generation'));
    const row = await metadata(id); assert.equal(row.generation, 2); assert.equal(row.created_login_mode, 'test'); assert.equal(row.deleted_at, null);
    assert.equal((await events(id)).length, 3);
  });
  await test('source events are append-only and an event failure rolls back its business write', async () => {
    await assert.rejects(native.$executeRaw`DELETE FROM operation_source_events`);
    await native.$executeRawUnsafe(`CREATE FUNCTION reject_source_test_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic source persistence failure'; END $$`);
    await native.$executeRawUnsafe(`CREATE TRIGGER reject_source_test_event BEFORE INSERT ON operation_source_events FOR EACH ROW EXECUTE FUNCTION reject_source_test_event()`);
    const id = randomUUID(); await assert.rejects(context.run(source('test'), () => create(id, 'Synthetic atomic source failure')));
    assert.equal(await native.department.count({ where: { id } }), 0);
    await native.$executeRawUnsafe(`DROP TRIGGER reject_source_test_event ON operation_source_events`);
  });
  await test('upsert updates keep original creation and primary-key changes preserve lineage', async () => {
    const id = randomUUID(), renamed = randomUUID();
    const input = mode => context.run(source(mode), () => db.department.upsert({ where: { id }, create: { id, name: 'Synthetic upsert' }, update: { name: 'Synthetic changed upsert' }, select: { id: true } }));
    await input('formal'); await input('test');
    assert.equal((await metadata(id)).created_login_mode, 'formal');
    await context.run(source('test'), () => db.$executeRaw`UPDATE departments SET id=${renamed}::uuid WHERE id=${id}::uuid`);
    const renamedRow = await metadata(renamed); assert.equal(renamedRow.created_login_mode, 'formal'); assert.equal(renamedRow.test_mutation_count, 2);
    assert.equal((await events(renamed)).length, 3);
  });
  await test('bounded query service returns safe summaries/events and exposes future-table coverage gaps', async () => {
    const service = new OperationSourceService(db);
    const list = await service.list({ createdLoginMode: 'test', pageSize: 2 });
    assert.equal(list.items.length, 2); assert.ok(list.total > 2);
    assert.ok(list.items.every(row => row.createdLoginMode === 'test' && !('record_key_hash' in row) && !('recordKeyHash' in row)));
    const timeline = await service.events(list.items[0].id, { pageSize: 1 });
    assert.equal(timeline.items.length, 1); assert.ok(timeline.total >= 1);
    assert.ok((await service.coverage()).every(row => row.tracked));
    await native.$executeRawUnsafe('CREATE TABLE synthetic_new_business (id uuid PRIMARY KEY)');
    assert.equal((await service.coverage()).find(row => row.tableName === 'synthetic_new_business').tracked, false);
    await native.$executeRaw`SELECT install_operation_source_triggers()`;
    assert.ok((await service.coverage()).every(row => row.tracked));
    await native.$executeRawUnsafe('ALTER TABLE departments ENABLE REPLICA TRIGGER operation_source_capture');
    assert.equal((await service.coverage()).find(row => row.tableName === 'departments').tracked, false);
    await native.$executeRawUnsafe('ALTER TABLE departments ENABLE TRIGGER operation_source_capture');
  });
  await test('source metadata cannot be rewritten or truncated; DBA business TRUNCATE stays outside row tracking', async () => {
    await assert.rejects(native.$executeRawUnsafe('TRUNCATE operation_source_events'));
    await assert.rejects(native.$executeRawUnsafe('UPDATE operation_source_records SET created_login_mode=\'formal\''));
    await native.$executeRawUnsafe('TRUNCATE departments CASCADE');
  });
  console.log(`${passed} isolated PostgreSQL source scenarios passed; no existing service or database used.`);
}
run().catch(error => { console.error(error.name, error.message); process.exitCode = 1; }).finally(async () => {
  await Promise.allSettled([native?.$disconnect(), db?.$disconnect()]);
  try { if (command(['inspect', '-f', '{{index .Config.Labels "hrm.owner"}}', name]) === owner) command(['rm', '-f', name]); }
  catch { /* The owned --rm container may already be gone. */ }
});
