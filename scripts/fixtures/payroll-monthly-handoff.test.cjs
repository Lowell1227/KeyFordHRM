'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { guardDatabaseUrl, seedPayrollMonthlyHandoff } = require('./payroll-monthly-handoff.cjs');

test('accepts only explicit loopback handoff databases', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal(guardDatabaseUrl(`postgresql://${host}:5432/hrm_handoff_20261205`), 'hrm_handoff_20261205');
  }
});
test('rejects missing, production, remote and connection-override URLs', () => {
  for (const url of [undefined, '', 'file:///handoff', 'postgresql://localhost/hrm', 'postgresql://localhost/handoffproduction',
    'postgresql://db.example/handoff', 'postgresql://localhost/handoff?host=db.example', 'postgresql://localhost/handoff?dbname=hrm']) {
    assert.throws(() => guardDatabaseUrl(url), /payroll_handoff_database_url/);
  }
});
test('refuses unsafe seed input before touching the supplied client', async () => {
  let touched = false;
  const prisma = { $transaction() { touched = true; throw new Error('must not connect'); } };
  await assert.rejects(seedPayrollMonthlyHandoff({ prisma, databaseUrl: 'postgresql://localhost/hrm', fixture: { fictional: true } }), /database_url/);
  await assert.rejects(seedPayrollMonthlyHandoff({ prisma, databaseUrl: 'postgresql://localhost/handoff', fixture: {} }), /fictional_marker/);
  await assert.rejects(seedPayrollMonthlyHandoff({ prisma, databaseUrl: 'postgresql://localhost/handoff', fixture: { fictional: true, actors: {} } }), /actor_ids/);
  assert.equal(touched, false);
});
test('verifies the connected database before reading identities or writing data', async () => {
  const actors = Object.fromEntries(['editor', 'reviewer', 'manager', 'employee', 'stranger'].map((role, i) =>
    [role, `11111111-1111-4111-8111-${String(i + 1).padStart(12, '0')}`]));
  const prisma = { $transaction: fn => fn({ $queryRaw: async () => [{ database: 'hrm' }] }) };
  await assert.rejects(seedPayrollMonthlyHandoff({ prisma, databaseUrl: 'postgresql://localhost/handoff',
    fixture: { fictional: true, actors } }), /payroll_handoff_connected_database/);
});
