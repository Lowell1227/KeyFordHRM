'use strict';

const assert = require('node:assert/strict');
const { task, month, roles } = require('./payroll-readiness-gaps.fixture.cjs');

const database = 'hrm_payroll_gaps_20261211';
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const requestIds = {
  initial: 'bcb39802-35cf-4d8c-86a1-8def1f719a51',
  alias: 'bc39891e-9562-42c5-88aa-c64576076f84',
  badSourceMonth: '30ba80f6-6f2b-4f1a-b2cb-f4ff227cc094',
  badSourceItem: '932a5394-3ef8-47fa-979b-7097114eee40',
};
const financialKeys = new Set(['amount', 'gross', 'net', 'netSnapshot', 'entitlement', 'paidBefore', 'fixedMonthly',
  'performanceBase', 'individualIncomeTax', 'incomeTax', 'socialInsurance', 'housingFund', 'lines', 'sources', 'employeeName', 'employeeNo']);
const query = (subjectId, selectedMonth = month) => new URLSearchParams({ subjectId, month: selectedMonth }).toString();

function noMoney(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!financialKeys.has(key), 'company summary exposed private financial fields');
    noMoney(child);
  }
}

async function main() {
  let stage = 'loopback-identity';
  try {
    const base = new URL(process.env.GAPS_API_BASE ?? 'http://127.0.0.1:3008');
    assert.ok(base.protocol === 'http:' && loopback.has(base.hostname) && base.port && base.pathname === '/'
      && !base.username && !base.password && !base.search && !base.hash, 'dedicated loopback base URL required');
    const tokens = new Map();
    const api = async (role, method, route, body, status = method === 'POST' ? 201 : 200) => {
      assert.ok(route.startsWith('/') && !route.startsWith('//'), 'relative API route required');
      const response = await fetch(base.origin + '/api/v1' + route, { method, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { ...(role ? { authorization: 'Bearer ' + tokens.get(role) } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      assert.equal(response.status, status, stage + ' HTTP status');
      const json = await response.json();
      return json.data ?? json;
    };
    const identity = await api(null, 'GET', '/__payroll-gaps/identity');
    assert.ok(identity.task === task && identity.database === database && identity.domain === 'validation'
      && identity.month === month && identity.companyCount === 4, 'wrong or unsafe API target');

    stage = 'controlled-role-login';
    await Promise.all(['hr', 'manager', 'approver', 'employee', 'limited'].map(async role => {
      const result = await api(null, 'POST', '/auth/test-login', { employeeNo: roles[role] }, 200);
      assert.ok(typeof result.token === 'string' && result.token.length > 20, 'controlled login missing');
      tokens.set(role, result.token);
    }));
    const fixture = await api('hr', 'GET', '/__payroll-gaps/fixture');
    assert.ok(fixture.task === task && fixture.fictional === true && fixture.state === 'ready'
      && fixture.subjects.length === 4 && fixture.subjects.every(subject => uuid.test(subject.id) && uuid.test(subject.batchId)), 'unowned fixture response');
    const [first, , , last] = fixture.subjects;

    stage = 'company-summary-permissions';
    const access = await api('hr', 'GET', '/payroll/access');
    assert.ok(access.subjects.length === 4 && fixture.subjects.every(company => access.subjects.some(row => row.id === company.id && row.capabilities.includes('attendance_seal'))),
      'editor is missing one or more company grants');
    for (const company of fixture.subjects) {
      const board = await api('hr', 'GET', '/payroll/monthly?' + query(company.id));
      assert.ok(board.subjectId === company.id && board.month === month && board.domain === 'validation'
        && Array.isArray(board.steps) && board.steps.length > 0, 'company summary missing');
      noMoney(board);
      const window = await api('hr', 'GET', '/payroll/attendance/window?' + query(company.id));
      assert.equal(window.cutoffAt, '2026-11-03T10:00:00.000Z', 'original cutoff was replaced by a later company default');
      assert.ok(board.steps.find(step => step.key === 'attendance')?.detail.includes('补卡与封账截止：2026-11-03 18:00（北京时间）'),
        'monthly board and attendance do not share the original frozen cutoff');
    }
    await api('employee', 'GET', '/payroll/monthly?' + query(first.id), undefined, 403);
    await api('limited', 'GET', '/payroll/monthly?' + query(first.id), undefined, 403);
    noMoney(await api('limited', 'GET', '/payroll/monthly?' + query(last.id)));
    await api('hr', 'POST', '/payroll/batches', { subjectId: first.id, month, payMonth: '2026-11', purpose: 'formal' }, 403);

    stage = 'included-versus-additional';
    for (const company of fixture.subjects) {
      const batch = await api('hr', 'GET', '/payroll/batches/' + company.batchId);
      const version = batch.versions.at(-1);
      assert.ok(batch.purpose === 'validation' && version.issues.length === 0 && version.netSnapshot, 'fixture calculation missing');
      for (const employee of company.employees) {
        const fixed = version.lines.find(row => row.employeeId === employee.id && row.itemCode === 'fixed');
        const performance = version.lines.find(row => row.employeeId === employee.id && row.itemCode === 'performance');
        const expectedPerformance = employee.mode === 'included_fixed' ? 0 : 1200;
        assert.ok(Number(fixed?.amount) === 10000 && Number(performance?.amount) === expectedPerformance, 'fictional salary formula differs');
      }
      assert.ok(Number(version.gross) === 21200, 'fixture contains unexpected duplicate performance');
      if (company.id === first.id) {
        const legacy = version.sources.months[0].sources.adjustments;
        assert.ok(Array.isArray(legacy) && legacy.length === 1 && !Object.hasOwn(legacy[0], 'sourceKey')
          && version.sourceHash === fixture.legacySourceHash, 'legacy adjustment changed the previous source fingerprint');
      }
    }

    stage = 'adjustment-concurrent-replay';
    const draft = { subjectId: last.id, employeeId: last.employees[0].id, month, itemCode: 'adjustment', amount: '25.00',
      reason: '虚构调整回归', reference: '虚构共享凭证', sourceKey: 'gaps-http-regression#1', requestId: requestIds.initial };
    const { sourceKey: _source, ...noSource } = draft, { requestId: _request, ...noRequest } = draft;
    await api('hr', 'POST', '/payroll/adjustments', noSource, 400);
    await api('hr', 'POST', '/payroll/adjustments', noRequest, 400);
    const [written, replay] = await Promise.all([api('hr', 'POST', '/payroll/adjustments', draft), api('hr', 'POST', '/payroll/adjustments', draft)]);
    assert.ok(uuid.test(written.id) && written.id === replay.id, 'simultaneous retries created separate money rows');
    await api('hr', 'POST', '/payroll/adjustments', { ...draft, sourceKey: 'gaps-http-regression#2' }, 409);
    await api('hr', 'POST', '/payroll/adjustments', { ...draft, subjectId: first.id, employeeId: first.employees[0].id }, 409);
    await api('hr', 'POST', '/payroll/adjustments', { ...draft, requestId: requestIds.badSourceMonth, month: '2026-11' }, 409);
    await api('hr', 'POST', '/payroll/adjustments', { ...draft, requestId: requestIds.badSourceItem, itemCode: 'fixed' }, 409);
    const alias = { ...draft, requestId: requestIds.alias, amount: '25', sourceKey: ' gaps-http-regression#1 ' };
    const sameSource = await api('limited', 'POST', '/payroll/adjustments', alias);
    assert.ok(written.id === sameSource.id, 'other authorized editor duplicated the same source');
    await api('limited', 'POST', '/payroll/adjustments', { ...alias, sourceKey: 'gaps-http-regression#2' }, 409);
    await api('manager', 'POST', '/payroll/adjustments', draft, 403);
    const rows = await api('hr', 'GET', '/payroll/adjustments?' + query(last.id));
    assert.ok(rows.filter(row => row.sourceKey === draft.sourceKey).length === 1, 'duplicate adjustment persisted');

    stage = 'company-window';
    const windowMonth = '2026-09', route = '/payroll/attendance/window';
    const before = await api('hr', 'GET', route + '?' + query(last.id, windowMonth));
    assert.ok(before.default.day === 3 && before.default.time === '18:00' && before.makeup.monthlyLimit === 3
      && before.makeup.quotaStatus === 'unverified', 'fictional cutoff defaults changed');
    const next = { subjectId: last.id, month: windowMonth, expectedRevision: before.revision,
      override: { date: '2026-10-04', time: '17:30', reminderDays: 2 } };
    await api('limited', 'PUT', route, next, 403);
    const after = await api('hr', 'PUT', route, next);
    assert.ok(after.revision === before.revision + 1 && after.cutoffAt === '2026-10-04T09:30:00.000Z', 'Beijing cutoff changed');
    await api('hr', 'PUT', route, next, 409);
    const october = await api('hr', 'GET', route + '?' + query(last.id));
    assert.ok(october.sealed && october.cutoffAt === '2026-11-03T10:00:00.000Z', 'single-month override changed the frozen October cutoff');
    const notices = await api('hr', 'GET', route + '/reminders?' + query(last.id));
    assert.ok(Array.isArray(notices) && notices.length === 0, 'notifications unexpectedly appeared in isolated validation');

    process.stdout.write(JSON.stringify({ passed: true, companies: 4, calculationCases: 8, windows: 1, amountFieldsExposed: 0,
      adjustmentRowsForSource: 1, productionTouched: false }) + '\n');
  } catch (error) {
    process.stderr.write(`Payroll gaps HTTP check stopped at ${stage}${Number.isInteger(error.actual) ? ' (status ' + error.actual + ')' : ''}.\n`);
    const frame = error instanceof Error ? error.stack?.split('\n').find(line => /payroll-readiness-gaps-http\.cjs:\d+/.test(line)) : '';
    if (frame) process.stderr.write(frame.trim() + '\n');
    process.exitCode = 1;
  }
}

void main();
