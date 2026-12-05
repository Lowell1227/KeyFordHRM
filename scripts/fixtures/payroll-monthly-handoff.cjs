'use strict';

const { randomUUID, createHash } = require('node:crypto');
const roles = ['editor', 'reviewer', 'manager', 'employee', 'stranger'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const check = (ok, code) => { if (!ok) throw new Error(`payroll_handoff_${code}`); };
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function guardDatabaseUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('payroll_handoff_database_url'); }
  const database = decodeURIComponent(url.pathname.slice(1));
  check(['postgres:', 'postgresql:'].includes(url.protocol)
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && /^(?:[a-z0-9]+_)*handoff(?:_[a-z0-9]+)*$/i.test(database)
    && !['host', 'hostaddr', 'service', 'dbname'].some(key => url.searchParams.has(key)), 'database_url');
  return database;
}

// Called by the integration owner. No env/config discovery, login, runtime flags, or automatic execution.
async function seedPayrollMonthlyHandoff({ prisma, databaseUrl, fixture }) {
  const database = guardDatabaseUrl(databaseUrl);
  check(fixture?.fictional === true, 'fictional_marker');
  const actors = Object.fromEntries(roles.map(role => [role, typeof fixture.actors?.[role] === 'string'
    ? fixture.actors[role] : fixture.actors?.[role]?.id]));
  check(roles.every(role => uuid.test(actors[role])) && new Set(Object.values(actors)).size === roles.length, 'actor_ids');
  const own = !prisma;
  const db = prisma ?? new (require('@prisma/client').PrismaClient)({ datasources: { db: { url: databaseUrl } }, log: [], errorFormat: 'minimal' });
  let stage = 'identity';
  try {
    return await db.$transaction(async tx => {
      const [identity] = await tx.$queryRaw`SELECT current_database() AS database`;
      check(identity?.database === database, 'connected_database');
      stage = 'actors';
      const users = await tx.user.findMany({ where: { id: { in: Object.values(actors) } }, select: {
        id: true, directManagerId: true, status: true, archivedAt: true, deletedAt: true, isAssessorOnly: true,
        dingtalkId: true, dingtalkUnionId: true,
      } });
      check(users.length === roles.length && users.every(row => ['active', 'probation'].includes(row.status)
        && !row.archivedAt && !row.deletedAt && !row.isAssessorOnly && !row.dingtalkId && !row.dingtalkUnionId), 'eligible_fictional_actors');
      // Do not rewrite a shared identity to manufacture parameter-review authority.
      check(users.find(row => row.id === actors.editor)?.directManagerId === actors.manager, 'editor_manager_relationship');
      const run = randomUUID(), month = '2026-10', payMonth = '2026-11', payDate = '2026-11-10';
      stage = 'subjects';
      const subjects = {};
      for (const label of ['undated', 'results', 'foreign']) {
        subjects[label] = (await tx.contractSubject.create({ data: { name: `HANDOFF fictional payroll ${label} ${run}` } })).id;
      }
      for (const [subjectId, userId, capabilities] of [
        [subjects.undated, actors.editor, ['payroll_edit']],
        [subjects.results, actors.editor, ['payroll_view', 'payroll_settle']],
        [subjects.results, actors.reviewer, ['payroll_settle']],
      ]) await tx.payrollGrant.create({ data: { subjectId, userId, capabilities, grantedById: actors.editor } });
      stage = 'deduction';
      const contribution = { status: 'not_applicable', ruleVersion: 'fictional-only', evidenceRef: 'HANDOFF fictional no contribution',
        contributionDate: '2026-10-31', effectiveFrom: '2026-10-01', effectiveTo: '2026-10-31', items: [] };
      const zero = { exemptIncome: '0', standardDeduction: '0', specialDeduction: '0', additionalDeduction: '0', otherDeduction: '0', taxRelief: '0' };
      const settings = { rounding: 'component_half_up', socialInsurance: contribution, housingFund: contribution,
        tax: { method: 'resident_cumulative_wage', ruleVersion: 'fictional-only', evidenceRef: 'HANDOFF fictional tax, not a real rule',
          effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', brackets: [{ upTo: null, rate: '0.1', quickDeduction: '0' }],
          opening: { ...zero, income: '0', taxPaid: '0', confirmed: true, sourceVersion: 'fictional-only', evidenceRef: 'HANDOFF fictional opening' }, current: zero } };
      const profile = await tx.payrollDeductionProfile.create({ data: { subjectId: subjects.undated, employeeId: actors.employee,
        domain: 'formal', payDate: new Date(payDate), effectiveFrom: new Date(payDate), effectiveTo: new Date(payDate),
        version: 1, status: 'pending', settings, createdById: actors.editor } });
      const snapshot = { id: profile.id, kind: 'deduction', subjectId: subjects.undated, domain: 'formal', version: 1,
        effectiveFrom: payDate, effectiveTo: payDate, employeeId: actors.employee, payDate, settings };
      const release = await tx.payrollParameterRelease.create({ data: { subjectId: subjects.undated, domain: 'formal', kind: 'deduction',
        deductionId: profile.id, attempt: 1, parameterVersion: 1, status: 'pending', submittedById: actors.editor,
        reviewerId: actors.manager, snapshot, snapshotHash: hash(snapshot) } });
      const approvalPath = [actors.manager, actors.employee], baseTime = Date.UTC(2026, 9, 1);
      stage = 'batches';
      async function batch(subjectId, purpose, status, offset) {
        const row = await tx.payrollBatch.create({ data: { subjectId, month, payMonth, purpose, status,
          version: status === 'draft' ? 0 : 1, createdById: actors.editor, createdAt: new Date(baseTime + offset) } });
        const { netSnapshotHash, assertPayrollNetShape } = require('../../api/dist/src/payroll/payroll-net.js');
        const amounts = { gross: '98765.43', socialInsurance: '0.00', housingFund: '0.00', incomeTax: '0.00', net: '98765.43' };
        const body = { schema: 1, subjectId, domain: 'formal', payDate,
          rows: [{ employeeId: actors.employee, employeeName: 'HANDOFF fictional employee', employeeNo: 'HF-employee',
            result: { status: 'ready', issues: [], ...amounts, evidence: { parameter: { id: profile.id, fictional: true } } }, ledger: {} }], totals: amounts };
        const netSnapshot = { ...body, sourceHash: netSnapshotHash(body) };
        assertPayrollNetShape(netSnapshot);
        if (status !== 'draft') await tx.payrollVersion.create({ data: { batchId: row.id, version: 1, status,
          sourceHash: hash({ fictional: true, run, batchId: row.id }), sources: { fictional: true, months: [] }, issues: [],
          approvalPath, reviewerCount: 1, approvalStep: status === 'approved' ? 2 : 0,
          gross: '98765.43', payDate: new Date(payDate), netSnapshot, calculatedById: actors.editor, submittedById: actors.editor,
          ...(status === 'approved' ? { approvedAt: new Date(baseTime), decisions: { create: approvalPath.map((actorId, step) => ({
            actorId, step, action: 'approve', note: 'HANDOFF directly seeded fictional approval metadata, not business acceptance',
          })) } } : {}) } });
        return row.id;
      }
      const approvedId = await batch(subjects.results, 'formal', 'approved', 0);
      const reconciliationId = await batch(subjects.results, 'reconciliation', 'calculated', 1000);
      const draftId = await batch(subjects.results, 'formal', 'draft', 2000);
      const foreignBatchId = await batch(subjects.foreign, 'formal', 'approved', 0);
      return { fictional: true, month, payDate, subjects, releaseId: release.id, approvedId, reconciliationId, draftId, foreignBatchId,
        sentinelAmount: '98765.43', scope: 'projection-and-read-links-only' };
    }, { timeout: 15000 });
  } catch (error) {
    if (/^payroll_handoff_[a-z_]+$/.test(error?.message ?? '')) throw error;
    throw new Error(`payroll_handoff_${stage}_failed`);
  } finally { if (own) await db.$disconnect(); }
}

module.exports = { guardDatabaseUrl, seedPayrollMonthlyHandoff };
