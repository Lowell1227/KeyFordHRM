'use strict';

const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const october = require('./payroll-october.fixture.cjs');

const task = 'payroll-readiness-gaps-20261211';
const markerKey = 'payroll_readiness_gaps_fixture_v1';
const month = '2026-10';
const payDate = '2026-11-10';
const domain = 'validation';
const roles = { admin: 'ADMIN', hr: 'HR001', manager: 'MGR001', approver: 'VP001', employee: 'EMP001', limited: 'EMP002' };
const itemCodes = ['fixed', 'absence', 'overtime', 'performance', 'adjustment'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function identities(db, accounts) {
  const passwordHash = await require('bcrypt').hash(randomBytes(24).toString('base64url'), 4);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${task}, 0))`;
    const existing = await tx.systemConfig.findUnique({ where: { key: markerKey } });
    if (existing) {
      assert.ok(existing.value.task === task && existing.value.fictional && existing.value.subjects.length === 4, 'unowned preview marker');
      assert.equal(await tx.contractSubject.count({ where: { id: { in: existing.value.subjects.map(subject => subject.id) } } }), 4, 'fixture companies missing');
      return existing.value;
    }
    assert.equal(await tx.user.count(), 0, 'dedicated database already contains users');
    assert.equal(await tx.contractSubject.count(), 0, 'dedicated database already contains companies');
    const actorIds = Object.fromEntries(Object.keys(roles).map(role => [role, randomUUID()]));
    const deptId = randomUUID();
    await tx.department.create({ data: { id: deptId, name: '虚构·薪酬验收部门' } });
    for (const [role, employeeNo] of Object.entries(roles)) {
      const account = accounts.find(row => row.employeeNo === employeeNo);
      assert.ok(account, 'controlled quick-login account unavailable');
      await tx.user.create({ data: { id: actorIds[role], employeeNo, name: account.name, sysRole: account.sysRole,
        deptId, status: 'active', accountType: 'service', passwordHash, mustChangePassword: false,
        hrCapabilities: role === 'hr' ? ['employee_archive_edit'] : [] } });
    }
    await tx.user.update({ where: { id: actorIds.hr }, data: { directManagerId: actorIds.manager } });
    const subjects = [];
    for (const [index, label] of ['甲', '乙', '丙', '丁'].entries()) {
      const company = { id: randomUUID(), name: `虚构·发薪公司${label}`, employees: [], batchId: null };
      await tx.contractSubject.create({ data: { id: company.id, name: company.name } });
      for (const mode of ['included_fixed', 'additional']) {
        const mainEmployee = index === 0 && mode === 'included_fixed';
        const id = mainEmployee ? actorIds.employee : randomUUID();
        const employeeNo = mainEmployee ? roles.employee : `PAY-GAPS-${index + 1}-${mode === 'additional' ? 'A' : 'I'}`;
        if (!mainEmployee) await tx.user.create({ data: { id, employeeNo, name: `虚构·${label}公司员工${mode === 'additional' ? '乙' : '甲'}`,
          deptId, status: 'active', accountType: 'service', sysRole: 'employee' } });
        await tx.employmentRecord.create({ data: { userId: id, employeeNo, deptId, contractSubjectId: company.id,
          entryDate: new Date(`${month}-01`), effectiveFrom: new Date(`${month}-01`), employeeStatus: 'active',
          changeType: 'initial', sourceType: 'initial', createdById: actorIds.hr } });
        company.employees.push({ id, employeeNo, mode });
      }
      const grants = [
        [actorIds.hr, ['attendance_edit', 'attendance_seal', 'payroll_edit', 'payroll_view', 'payroll_settle', 'payroll_export']],
        [actorIds.manager, ['payroll_review']], [actorIds.approver, ['payroll_approve']],
        ...(index === 3 ? [[actorIds.limited, ['payroll_edit']]] : []),
      ];
      for (const [userId, capabilities] of grants) await tx.payrollGrant.create({
        data: { subjectId: company.id, userId, capabilities, grantedById: actorIds.admin },
      });
      subjects.push(company);
    }
    const fixture = { task, fictional: true, state: 'preparing', month, payDate, actorIds, subjects };
    await tx.systemConfig.createMany({ data: [
      { key: markerKey, value: fixture },
      { key: 'local_preview_fixture_v1', value: { task, fictional: true } },
      { key: 'payroll_preview_fixture_v1', value: { task, fictional: true, state: 'ready', cycleIds: [], actors: actorIds,
        subjectIds: subjects.map(subject => subject.id), employeeIds: subjects.flatMap(subject => subject.employees.map(employee => employee.id)) } },
    ] });
    return fixture;
  }, { timeout: 30000 });
}

async function seedGapsFixture(db, services, load) {
  const fixture = await identities(db, load('auth/test-accounts', 'TEST_ACCOUNT_MANIFEST'));
  // Archive / shift tests exercise an unconfigured month, before any wage policy is published.
  if (process.env.PAYROLL_ROSTER_FIXTURE === 'true') {
    return require('./payroll-archive-roster.fixture.cjs').withFifthCompany(db, fixture);
  }
  if (fixture.state === 'ready') return fixture;
  const { data, releases, batches, windows, sources, worker } = services;
  const actor = role => ({ id: fixture.actorIds[role] });
  const editor = actor('hr'), manager = actor('manager');
  const days = load('payroll/payroll-data.service', 'payrollDays')(month);
  const effective = { effectiveFrom: days[0], effectiveTo: days.at(-1) };
  const fictionalDeductionsInput = load('payroll/payroll-deductions-preview.fixture', 'fictionalDeductionsInput');
  const convertDingtalkAttendance = load('payroll/payroll-dingtalk-attendance', 'convertDingtalkAttendance');
  const runtime = october.runtime();
  runtime.broken = false;

  async function publish(kind, key, model, where, create) {
    const row = await model.findFirst({ where, orderBy: { version: 'desc' } }) ?? await create();
    if (row.status === 'active') return;
    const release = row.status === 'pending'
      ? await db.payrollParameterRelease.findFirstOrThrow({ where: { [key]: row.id, status: 'pending' } })
      : await releases.submit(kind, row.id, row.version, editor);
    assert.ok(release.reviewerId === manager.id && release.submittedById === editor.id, 'fixture review independence');
    await releases.decide(release.id, { expectedVersion: release.attempt, decision: 'approve', note: '虚构资料独立审核' }, manager);
  }

  for (const [index, company] of fixture.subjects.entries()) {
    const subjectId = company.id, scope = { subjectId, domain };
    const window = await windows.read(subjectId, month, editor);
    if (!window.revision) await windows.save({ subjectId, month, expectedRevision: 0,
      default: { day: 3, time: '18:00', reminderDays: 3 } }, editor);
    await publish('rule', 'ruleId', db.payrollPolicy, scope, () => data.saveRule({ subjectId, ...effective, config: {
      fixedSalaryBasis: 'monthly_workdays', rounding: 'item_half_up', cutoverMonth: '2026-11',
      workCalendars: { [month]: { sourceVersion: `${task}:calendar`, evidenceRef: '虚构应出勤日历',
        days: days.map((workDate, i) => ({ workDate, units: i < 20 ? '1' : '0' })) } },
      attendanceMappings: {}, monthlyUnits: {}, normalHourly: null, paidHourly: {}, overtime: {},
      reviewers: [manager.id], approvers: [fixture.actorIds.approver],
      performance: { [month]: { sourceKind: 'manual', cycleIds: [], coefficients: {}, evidenceRef: '虚构人工绩效审核',
        manualAmounts: { [company.employees[1].id]: '1200.00' } } },
    } }, editor));
    for (const employee of company.employees) {
      const employeeId = employee.id, employeeScope = { ...scope, employeeId };
      await publish('standard', 'standardId', db.payrollStandard, employeeScope, () => data.saveStandard({ subjectId, employeeId,
        ...effective, fixedMonthly: '10000', performanceMode: employee.mode, performanceBase: null, evidence: '虚构审核工资标准' }, editor));
      await publish('deduction', 'deductionId', db.payrollDeductionProfile, { ...employeeScope, payDate: new Date(payDate) }, () => {
        const { subjectId: _subject, employeeId: _employee, payDate: _date, gross: _gross, ...settings } =
          fictionalDeductionsInput({ subjectId, employeeId, month, payDate, gross: '0' });
        const { subjectId: _os, employeeId: _oe, year: _year, ...opening } = settings.tax.opening;
        settings.tax.opening = opening;
        settings.ledger = { startDate: '2026-01-01', priorInPayMonth: Object.fromEntries(Object.keys(settings.tax.current).map(key => [key, '0'])),
          priorSocialInsurance: '0', priorHousingFund: '0' };
        return data.saveDeductions({ subjectId, employeeId, payDate, settings }, editor);
      });
      for (const itemCode of itemCodes) {
        const where = { ...employeeScope, attributionMonth: month, itemCode };
        if (!await db.payrollOpeningBalance.findFirst({ where: { ...where, confirmedAt: { not: null } } })) {
          await data.confirmOpening({ subjectId, employeeId, month, itemCode, amount: '0', reference: '虚构期初确认' }, editor);
        }
      }
    }
    let attendance = await db.payrollAttendanceSnapshot.findFirst({ where: { ...scope, month }, orderBy: { version: 'desc' } });
    if (!attendance) {
      const from = days[0], to = days.at(-1), employeeIds = company.employees.map(employee => employee.id);
      const reads = await Promise.all(employeeIds.map(async employeeId => {
        const stubId = `gaps-stub-${employeeId}`;
        runtime.people.set(stubId, { unionId: `${stubId}-union` });
        return runtime.gateway.readRange({ month, from, to, organization: { corpId: 'fictional-october-corp' },
          bindings: [{ employeeId, dingtalkUserId: stubId }] });
      }));
      const expected = employeeIds.flatMap(employeeId => days.map((workDate, i) => ({
        employeeId, workDate, required: i < 20, units: i < 20 ? '1' : '0',
      })));
      const converted = convertDingtalkAttendance({ ...reads[0], scope: { employeeIds, from, to },
        days: reads.flatMap(read => read.days) }, { expected, observationVersion: 1, previous: [], approvalMappings: {} });
      assert.ok(converted.complete, 'fictional attendance conversion incomplete');
      attendance = await data.sync({ subjectId, month, sourceKey: converted.sourceKey, input: converted.input,
        scope: converted.scope, complete: true }, editor);
    }
    if (attendance.status === 'draft') {
      if (!attendance.review.length) await data.review(attendance.id, { note: '虚构考勤覆盖已核对' }, editor);
      await worker.tick(new Date('2026-11-04T09:00:00+08:00'));
      const frozen = await db.payrollAttendanceSnapshot.findUniqueOrThrow({ where: { id: attendance.id } });
      assert.ok(frozen.status === 'sealed' && frozen.payload.cutoff?.cutoffAt === '2026-11-03T10:00:00.000Z', 'scheduled cutoff did not freeze fixture attendance');
    }
    if (index === 0) {
      const legacy = { ...scope, employeeId: company.employees[0].id, month, itemCode: 'adjustment', sourceKey: null };
      if (!await db.payrollAdjustment.findFirst({ where: legacy })) {
        await db.payrollAdjustment.create({ data: { ...legacy, amount: '0', createdById: editor.id,
          reason: '虚构旧数据兼容', reference: '虚构历史依据' } });
      }
    }
    const batch = await db.payrollBatch.findFirst({ where: { subjectId, purpose: domain, month } })
      ?? await batches.create({ subjectId, month, payMonth: payDate.slice(0, 7), purpose: domain }, editor);
    let detail = await batches.detail(batch.id, editor);
    if (batch.status === 'draft' || batch.status === 'calculated' && detail.versions[0]?.needsUpdate) {
      await batches.calculate(batch.id, { expectedVersion: batch.version, payDate }, editor);
      detail = await batches.detail(batch.id, editor);
    }
    assert.ok(detail.versions[0]?.issues.length === 0 && detail.versions[0]?.netSnapshot, 'fictional payroll calculation incomplete');
    company.batchId = batch.id;
    if (index === 0) {
      const { sources: captured } = await db.$transaction(tx => sources.capture(tx, subjectId, month, domain));
      const expectedOldHash = hash([{ month, sourceHash: hash({ ...captured,
        adjustments: captured.adjustments.map(({ sourceKey, ...row }) => row) }) }]);
      assert.ok(detail.versions[0].sourceHash === expectedOldHash, 'legacy null source unexpectedly changes fingerprint');
      fixture.legacySourceHash = expectedOldHash;
    }
  }
  fixture.state = 'ready';
  await db.systemConfig.update({ where: { key: markerKey }, data: { value: fixture } });
  return fixture;
}

module.exports = { task, markerKey, month, payDate, roles, seedGapsFixture };
