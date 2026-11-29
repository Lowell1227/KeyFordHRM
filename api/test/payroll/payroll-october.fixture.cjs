const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');

exports.runtime = () => {
  const people = new Map(), calls = [];
  const state = { people, calls, brokenEmployee: null, broken: true };
  state.dingtalk = {
    getAccessToken: async () => 'fictional-test-token-never-transmitted',
    fetchUserDetail: async id => {
      const person = people.get(id); assert.ok(person, 'Only owned fictional identities may be read');
      return { userid: id, unionid: person.unionId, name: 'Fictional', corpId: 'fictional-october-corp' };
    },
  };
  state.gateway = { readRange: async query => {
    assert.equal(query.organization.corpId, 'fictional-october-corp');
    assert.equal(query.bindings.length, 1); assert.ok(people.has(query.bindings[0].dingtalkUserId));
    calls.push({ employeeId: query.bindings[0].employeeId, from: query.from, to: query.to });
    const days = [];
    for (let at = +new Date(query.from); at <= +new Date(query.to); at += 86400000) {
      const workDate = new Date(at).toISOString().slice(0, 10), employeeId = query.bindings[0].employeeId;
      const rest = Number(workDate.slice(-2)) > 20;
      const broken = state.broken && employeeId === state.brokenEmployee && workDate === '2026-10-01';
      days.push({ employeeId, workDate, complete: !broken, restsKnown: true, approvals: [],
        rests: rest ? [] : [{ startsAt: `${workDate}T12:00:00+08:00`, endsAt: `${workDate}T13:00:00+08:00` }],
        schedule: rest ? [{ id: 'rest-day', classId: 'fictional-rest', workDate, checkType: 'OnDuty', plannedAt: null, isRest: true, approvalLinked: false }]
          : ['OnDuty', 'OffDuty'].map((checkType, i) => ({ id: String(i + 1), classId: 'fictional-class', workDate,
          checkType, plannedAt: `${workDate}T${i ? '18' : '09'}:00:00+08:00`, isRest: false, approvalLinked: false })),
        punches: rest ? [] : ['OnDuty', 'OffDuty'].map((checkType, i) => ({ id: String(i + 1), planId: String(i + 1), workDate,
          checkType, plannedAt: `${workDate}T${i ? '18' : '09'}:00:00+08:00`, checkedAt: `${workDate}T${i ? '18' : '09'}:00:00+08:00`,
          result: 'Normal', location: 'Normal', approvalLinked: false })),
      });
    }
    const missing = days.filter(day => !day.complete);
    return { month: query.month, organizationKey: 'fictional-october-corp', scope: { employeeIds: query.bindings.map(row => row.employeeId), from: query.from, to: query.to },
      complete: !missing.length, days, pending: missing.map(day => ({ code: 'DAY_COVERAGE_INCOMPLETE', employeeId: day.employeeId, workDate: day.workDate })) };
  } };
  return state;
};

exports.create = async ({ db, services, fixtures, runtime, guard }) => {
  guard();
  const runId = randomUUID(), prefix = `POCT_${runId.slice(0, 8)}`, subjectId = randomUUID(), departmentId = randomUUID();
  const roles = ['admin', 'hr', 'manager', 'reviewer', 'approver', 'employee', 'second', 'excluded', 'conflict',
    ...Array.from({ length: 21 }, (_, i) => `unassigned${i}`)];
  const users = Object.fromEntries(roles.map(role => [role, randomUUID()]));
  const password = randomBytes(24).toString('base64url'), passwordHash = await require('bcrypt').hash(password, 4);
  const names = { admin: '演示管理员', hr: '演示薪酬经办', manager: '演示资料主管', reviewer: '演示工资复核', approver: '演示最终签收',
    employee: '演示员工甲', second: '演示员工乙', excluded: '演示已排除员工', conflict: '演示任职冲突员工' };
  const name = role => names[role] ?? `演示待定员工${Number(role.replace('unassigned', '')) + 1}`;
  const fixture = { runId, prefix, subjectId, departmentId, users, key: `payroll_october_ui_run:${runId}`,
    employmentIds: [], month: '2026-10', payDate: '2026-11-10' };
  fixtures.push(fixture);
  const actor = role => ({ id: users[role], name: name(role), sysRole: role === 'admin' ? 'system_admin' : role === 'hr' ? 'hr' : 'employee', deptId: departmentId,
    hrCapabilities: role === 'hr' ? ['employee_archive_edit'] : [], isAssessorOnly: false });
  const payable = [users.employee, users.second];
  await db.$transaction(async tx => {
    await tx.systemConfig.create({ data: { key: fixture.key, value: { fictional: true, manifest: fixture } } });
    await tx.contractSubject.create({ data: { id: subjectId, name: `十月演示发薪公司_${prefix.slice(-4)}` } });
    await tx.department.create({ data: { id: departmentId, name: `${prefix}_虚构部门` } });
    for (const [role, id] of Object.entries(users)) {
      const bound = ['hr', 'employee', 'second'].includes(role), dingtalkId = bound ? `${prefix}_${role}_dt` : null;
      if (bound) runtime.people.set(dingtalkId, { unionId: `${prefix}_${role}_union` });
      await tx.user.create({ data: { id, name: name(role), employeeNo: `${prefix}_${role}`,
        deptId: departmentId, status: 'active', accountType: 'service', sysRole: actor(role).sysRole,
        hrCapabilities: actor(role).hrCapabilities, passwordHash, mustChangePassword: false,
        dingtalkId, dingtalkUnionId: bound ? `${prefix}_${role}_union` : null } });
      if (!['admin', 'hr', 'manager', 'reviewer', 'approver'].includes(role)) {
        const copies = role === 'conflict' ? 2 : 1;
        for (let i = 0; i < copies; i++) {
          const employmentId = randomUUID(); fixture.employmentIds.push(employmentId);
          await tx.employmentRecord.create({ data: { id: employmentId, userId: id, employeeNo: `${prefix}_${role}`, deptId: departmentId,
            contractSubjectId: role.startsWith('unassigned') ? null : subjectId,
            effectiveFrom: new Date(role === 'second' || i ? '2026-10-16' : '2026-10-01'), effectiveTo: new Date('2026-10-31'),
            entryDate: new Date(role === 'second' ? '2026-10-16' : '2026-10-01'), leaveDate: null, employeeStatus: 'active',
            changeType: 'initial', sourceType: 'payroll_october_fictional', createdById: users.hr } });
        }
      }
    }
    await tx.user.update({ where: { id: users.hr }, data: { directManagerId: users.manager } });
    await tx.systemConfig.update({ where: { key: fixture.key }, data: { value: { fictional: true, manifest: fixture } } });
  });
  for (const [role, capabilities] of [['hr', ['attendance_edit', 'attendance_seal', 'payroll_edit', 'payroll_view', 'payroll_export', 'payroll_settle']],
    ['reviewer', ['payroll_review']], ['approver', ['payroll_approve']]]) {
    await services.grants.save({ subjectId, userId: users[role], capabilities, expectedUpdatedAt: null, reason: `${prefix}:fictional` }, actor('admin'));
  }
  const publish = async (kind, parameter) => {
    const release = await services.releases.submit(kind, parameter.id, parameter.version, actor('hr'));
    assert.equal(release.reviewerId, users.manager);
    await services.releases.decide(release.id, { expectedVersion: release.attempt, decision: 'approve', note: 'Fictional independent review' }, actor('manager'));
  };
  const { payrollDays } = require('/app/src/payroll/payroll-data.service');
  const { fictionalDeductionsInput } = require('/app/src/payroll/payroll-deductions-preview.fixture');
  const days = payrollDays(fixture.month);
  await publish('rule', await services.data.saveRule({ subjectId, effectiveFrom: days[0], effectiveTo: days.at(-1), config: {
    employeeScope: { employeeIds: [users.second], affiliationCompanyIds: [subjectId], excludedEmployeeIds: [users.excluded, users.conflict],
      evidenceRef: 'Fictional reviewed company scope, individual exception and explicit exclusions' }, fixedSalaryBasis: 'monthly_workdays',
    workCalendars: { [fixture.month]: { sourceVersion: `${prefix}:calendar`, evidenceRef: 'Fictional calendar only',
      days: days.map((workDate, index) => ({ workDate, units: index < 20 ? '1' : '0' })) } },
    attendanceMappings: {}, monthlyUnits: {}, rounding: 'item_half_up', normalHourly: null, paidHourly: {}, overtime: {},
    reviewers: [users.reviewer], approvers: [users.approver], cutoverMonth: '2026-11',
    performance: { [fixture.month]: { sourceKind: 'manual', cycleIds: [], coefficients: {},
      manualAmounts: Object.fromEntries(payable.map(id => [id, '1234.56'])), evidenceRef: 'Fictional manual performance approved' } },
  } }, actor('hr')));
  for (const employeeId of payable) {
    await publish('standard', await services.data.saveStandard({ subjectId, employeeId, effectiveFrom: days[0], effectiveTo: days.at(-1),
      fixedMonthly: '10000', performanceBase: null, performanceMode: 'additional', evidence: 'Fictional approved salary' }, actor('hr')));
    const { subjectId: _s, employeeId: _e, payDate: _p, gross: _g, ...settings } = fictionalDeductionsInput({ subjectId, employeeId, month: fixture.month, payDate: fixture.payDate, gross: '0' });
    const { subjectId: _os, employeeId: _oe, year: _y, ...opening } = settings.tax.opening;
    settings.tax.opening = opening; settings.ledger = { startDate: '2026-01-01', priorInPayMonth: Object.fromEntries(Object.keys(settings.tax.current).map(field => [field, '0'])), priorSocialInsurance: '0', priorHousingFund: '0' };
    await publish('deduction', await services.data.saveDeductions({ subjectId, employeeId, payDate: fixture.payDate, settings }, actor('hr')));
    for (const itemCode of ['fixed', 'absence', 'overtime', 'performance', 'adjustment']) await services.data.confirmOpening({ subjectId, employeeId,
      month: fixture.month, itemCode, amount: '0', reference: 'Fictional prior paid zero confirmed' }, actor('hr'));
  }
  runtime.brokenEmployee = users.employee; runtime.broken = true;
  const runJob = async id => {
    for (let i = 0; i < 40; i++) {
      const claim = await services.sync.claim(id); if (!claim) return;
      await services.sync.execute(claim);
    }
    assert.fail('Owned attendance task did not settle');
  };
  const job = await services.sync.start({ subjectId, month: fixture.month, requestId: randomUUID() }, actor('hr'));
  await runJob(job.id);
  const partial = (await services.sync.list(subjectId, fixture.month, actor('hr'))).find(row => row.id === job.id);
  assert.equal(partial.status, 'blocked'); assert.equal(partial.pendingCells, 1); assert.equal(partial.completedCells, 46);
  const draft = await db.payrollAttendanceSnapshot.findFirstOrThrow({ where: { subjectId }, orderBy: { version: 'desc' } });
  await assert.rejects(() => services.data.seal(draft.id, draft.version, actor('hr')));
  runtime.broken = false; const before = runtime.calls.length;
  const retried = await services.sync.retry(job.id, { requestId: randomUUID() }, actor('hr')); await runJob(retried.id);
  const finished = (await services.sync.list(subjectId, fixture.month, actor('hr'))).find(row => row.id === retried.id);
  assert.equal(finished.status, 'completed'); assert.equal(finished.completedCells, 47);
  assert.deepEqual(runtime.calls.slice(before), [{ employeeId: users.employee, from: '2026-10-01', to: '2026-10-01' }]);
  const attendance = await db.payrollAttendanceSnapshot.findFirstOrThrow({ where: { subjectId }, orderBy: { version: 'desc' } });
  await services.data.review(attendance.id, { note: 'Fictional coverage verified' }, actor('hr'));
  const reviewed = await db.payrollAttendanceSnapshot.findUniqueOrThrow({ where: { id: attendance.id } });
  await services.data.seal(reviewed.id, reviewed.version, actor('hr'));
  const batch = await services.batches.create({ subjectId, month: fixture.month, payMonth: '2026-11', purpose: 'reconciliation' }, actor('hr'));
  const calculated = await services.batches.calculate(batch.id, { expectedVersion: batch.version, payDate: fixture.payDate }, actor('hr'));
  const detail = await services.batches.detail(batch.id, actor('hr'));
  assert.deepEqual(detail.versions[0].issues, []); assert.ok(detail.versions[0].netSnapshot.totals);
  fixture.batchId = batch.id;
  const credentials = Object.fromEntries(['hr', 'manager', 'reviewer', 'approver', 'admin'].map(role => [role, { employeeNo: `${prefix}_${role}`, password }]));
  return { fictional: true, subjectId, subjectName: `十月演示发薪公司_${prefix.slice(-4)}`, month: fixture.month, arbitraryMonth: '2027-01', batchId: batch.id,
    batchVersion: calculated.version, firstMonth: '2026-11', payDate: fixture.payDate, credentials,
    actors: { editor: credentials.hr, restricted: credentials.reviewer, noAccess: credentials.admin },
    attendanceEvidence: { total: 47, partialCompleted: 46, partialPending: 1, retryCalls: 1, complete: true, incompleteSealRejected: true } };
};
