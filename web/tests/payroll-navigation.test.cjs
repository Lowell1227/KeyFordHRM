const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
function load(file) {
  const filename = path.resolve(__dirname, '../src/router', file), m = new Module(filename, module);
  const originalRequire = m.require.bind(m);
  m.require = id => id.startsWith('.') ? load(path.resolve(path.dirname(filename), `${id}.ts`)) : originalRequire(id);
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
  return m.exports;
}
const { routes } = load('routes.ts');
const { canAccessRoute, buildNavigation, navigationTarget } = load('navigation.ts');
const actor = (capabilities = [], sysRole = 'employee', enabled = true) => ({ sysRole, canViewAll: true, payrollAccess: { enabled, subjects: [{ id: 'a', name: '虚构主体', capabilities }] } });
const payroll = () => routes.filter(r => r.path.startsWith('/payroll/'));

test('monthly and attendance comparison preserve multi-company selections while schedule entry stays single-company', () => {
  const ids = '11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222';
  for (const subjectIds of [ids, '']) {
    const current = { path: '/payroll/monthly', query: { subjectIds, month: '2026-10' } };
    assert.deepEqual(navigationTarget('/payroll/monthly', current), { path: '/payroll/monthly', query: { subjectIds, month: '2026-10' } });
    assert.deepEqual(navigationTarget('/payroll/attendance', current), { path: '/payroll/attendance', query: { subjectIds, month: '2026-10' } });
    assert.deepEqual(navigationTarget('/payroll/schedules', current), { path: '/payroll/schedules', query: { month: '2026-10' } });
  }
  const single = { subjectId: ids.split(',')[1], month: '2026-10' };
  for (const path of ['/payroll/schedules', '/payroll/attendance'])
    assert.deepEqual(navigationTarget(path, { path: '/payroll/monthly', query: single }), { path, query: single });
  for (const path of ['/payroll/monthly', '/payroll/attendance']) {
    const invalid = navigationTarget(path, { path: '/payroll/monthly', query: { subjectIds: ['bad'], month: '2026-10' } });
    assert.equal(invalid.query.subjectIds, '', 'invalid multi-company context cannot become an implicit all-company selection');
  }
});
test('all payroll entries exist, with both guard metadata fields', () => {
  assert.deepEqual(payroll().map(route => route.path), [
    '/payroll/monthly', '/payroll/schedules', '/payroll/attendance', '/payroll/standards', '/payroll/special-plans', '/payroll/deductions', '/payroll/parameter-reviews',
    '/payroll/batches', '/payroll/approvals', '/payroll/results', '/payroll/memos', '/payroll/insights', '/payroll/my-access',
  ]);
  for (const r of payroll()) { assert.equal(r.meta.payrollOnly, true); assert.ok(r.meta.payrollCapabilities.length); }
});
test('admin and HR have no implicit salary access; disabled and empty scopes fail closed', () => {
  for (const r of payroll()) for (const u of [actor([], 'system_admin'), actor([], 'hr'), actor(['payroll_edit'], 'hr', false)]) assert.equal(canAccessRoute(r, u), false);
});
test('attendance-only sees monthly summary, attendance and own access, with unrelated menus unchanged', () => {
  for (const cap of ['attendance_edit', 'attendance_seal']) {
    const u = actor([cap]);
    assert.deepEqual(payroll().filter(r => canAccessRoute(r, u)).map(r => r.path), ['/payroll/monthly', '/payroll/schedules', '/payroll/attendance', '/payroll/my-access']);
    const nav = buildNavigation(routes, u), comp = nav.find(n => n.key === 'compensation');
    assert.equal(comp.defaultPath, '/payroll/monthly'); assert.equal(comp.status, undefined);
    for (const key of ['performance', 'people', 'recruitment']) assert.deepEqual(nav.find(n => n.key === key), buildNavigation(routes, actor([])).find(n => n.key === key));
  }
});
test('capability-specific pages and original admin planning fallback', () => {
  for (const cap of ['payroll_review', 'payroll_approve']) assert.deepEqual(payroll().filter(r => canAccessRoute(r, actor([cap]))).map(r => r.path), ['/payroll/monthly', '/payroll/approvals', '/payroll/my-access']);
  assert.deepEqual(payroll().filter(r => canAccessRoute(r, actor(['payroll_export']))).map(r => r.path), ['/payroll/monthly', '/payroll/results', '/payroll/my-access']);
  const planning = routes.find(r => r.path === '/compensation');
  assert.equal(canAccessRoute(planning, actor([], 'system_admin')), true);
  assert.equal(canAccessRoute(planning, actor(['attendance_seal'], 'system_admin')), false);
});

test('payroll menus prioritize monthly actions and place personal access after operating tools', () => {
  const all = actor(['attendance_edit', 'attendance_seal', 'payroll_edit', 'payroll_view', 'payroll_review', 'payroll_approve', 'payroll_export', 'payroll_settle']);
  const group = buildNavigation(routes, all).find(row => row.key === 'compensation');
  assert.deepEqual(group.groups.flatMap(row => row.items.map(item => item.label)), ['月度工资', '月度排班', '考勤核对', '工资审批', '工资资料', '特殊计薪方案', '社保、公积金与个税', '资料审核', '工资计算记录', '工资与付款记录', '薪资备忘录', '薪酬分析', '我的薪酬权限']);
  for (const route of payroll()) assert.equal(route.meta.title, route.meta.navigation.label);
  assert.equal(group.defaultPath, '/payroll/monthly');
  for (const cap of ['payroll_review', 'payroll_approve']) assert.deepEqual(buildNavigation(routes, actor([cap])).find(row => row.key === 'compensation').groups.flatMap(row => row.items.map(item => item.label)), ['月度工资', '工资审批', '我的薪酬权限']);
  assert.deepEqual(buildNavigation(routes, actor(['payroll_export'])).find(row => row.key === 'compensation').groups.flatMap(row => row.items.map(item => item.label)), ['月度工资', '工资与付款记录', '我的薪酬权限']);
  const monthly = payroll().find(row => row.path === '/payroll/monthly');
  assert.equal(monthly.meta.navigation.order, 0);
  for (const cap of ['attendance_edit', 'attendance_seal', 'payroll_edit', 'payroll_view', 'payroll_review', 'payroll_approve', 'payroll_export', 'payroll_settle', 'payroll_parameter_review']) {
    assert.equal(buildNavigation(routes, actor([cap])).find(row => row.key === 'compensation').defaultPath, '/payroll/monthly');
  }
});

test('payroll setup and historical records are separate collapsed groups with unchanged capability paths', () => {
  const all = actor(['attendance_edit', 'attendance_seal', 'payroll_edit', 'payroll_view', 'payroll_review', 'payroll_approve', 'payroll_export', 'payroll_settle', 'payroll_parameter_review']);
  const groups = buildNavigation(routes, all).find(row => row.key === 'compensation').groups;
  const attendance = groups.find(row => row.key === 'compensation:attendance');
  assert.equal(attendance.label, '考勤管理');
  assert.deepEqual(attendance.items.map(row => [row.path, row.order]), [['/payroll/schedules', 39], ['/payroll/attendance', 40]]);
  const materials = groups.find(row => row.key === 'compensation:materials');
  const records = groups.find(row => row.key === 'compensation:records');
  assert.ok(materials); assert.ok(records, 'payroll records must have their own navigation group');
  assert.equal(materials.label, '基础资料'); assert.equal(materials.collapsedByDefault, true);
  assert.deepEqual(materials.items.map(row => [row.path, row.order]), [
    ['/payroll/standards', 80], ['/payroll/special-plans', 85], ['/payroll/deductions', 90], ['/payroll/parameter-reviews', 100],
  ]);
  assert.equal(records.label, '工资记录'); assert.equal(records.collapsedByDefault, true);
  assert.deepEqual(records.items.map(row => [row.path, row.order]), [['/payroll/batches', 110], ['/payroll/results', 120], ['/payroll/memos', 125], ['/payroll/insights', 130]]);
  assert.ok(groups.indexOf(materials) < groups.indexOf(records));
  for (const [path, order] of [['/payroll/attendance', 40], ['/payroll/approvals', 60], ['/payroll/my-access', 150]]) {
    assert.equal(payroll().find(route => route.path === path).meta.navigation.order, order);
  }
  const expected = [
    ['payroll_edit', ['/payroll/standards', '/payroll/special-plans', '/payroll/deductions', '/payroll/parameter-reviews'], ['/payroll/batches', '/payroll/memos']],
    ['payroll_view', [], ['/payroll/batches', '/payroll/results', '/payroll/insights']],
    ['payroll_export', [], ['/payroll/results']], ['payroll_settle', [], ['/payroll/results']],
    ['payroll_parameter_review', ['/payroll/parameter-reviews'], []],
    ['payroll_review', [], []], ['payroll_approve', [], []], ['attendance_edit', [], []], ['attendance_seal', [], []],
  ];
  for (const [capability, materialPaths, recordPaths] of expected) {
    const visible = buildNavigation(routes, actor([capability])).find(row => row.key === 'compensation').groups;
    assert.deepEqual(visible.find(row => row.key === 'compensation:attendance')?.items.map(row => row.path) ?? [],
      ['attendance_edit', 'attendance_seal'].includes(capability) ? ['/payroll/schedules', '/payroll/attendance'] : [], capability);
    assert.deepEqual(visible.find(row => row.key === 'compensation:materials')?.items.map(row => row.path) ?? [], materialPaths, capability);
    assert.deepEqual(visible.find(row => row.key === 'compensation:records')?.items.map(row => row.path) ?? [], recordPaths, capability);
  }
});

test('monthly employee detail keeps the monthly parent selected and requires readable payroll capabilities', () => {
  const monthly = payroll().find(route => route.path === '/payroll/monthly');
  const detail = monthly.children?.find(route => route.name === 'PayrollMonthlyEmployeeDetail');
  assert.ok(detail, 'monthly employee detail route must exist');
  assert.equal(detail.path, 'batches/:batchId/people/:employeeId');
  assert.equal(detail.meta.title, '个人工资明细');
  assert.equal(detail.meta.activeNavigationPath, '/payroll/monthly');
  assert.equal(detail.meta.requiresAuth, true);
  assert.equal(detail.meta.payrollOnly, true);
  const readable = ['payroll_edit', 'payroll_view', 'payroll_review', 'payroll_approve', 'payroll_export', 'payroll_settle'];
  assert.deepEqual(detail.meta.payrollCapabilities, readable);
  for (const capability of readable) assert.equal(canAccessRoute(detail, actor([capability])), true, capability);
  for (const capability of ['attendance_edit', 'attendance_seal', 'payroll_parameter_review']) {
    const user = actor([capability]);
    assert.equal(canAccessRoute(monthly, user), true, capability);
    assert.equal(canAccessRoute(detail, user), false, capability);
  }
  for (const user of [actor([], 'system_admin'), actor([], 'hr'), actor(['payroll_view'], 'hr', false)]) {
    assert.equal(canAccessRoute(detail, user), false);
  }
});

test('navigation between payroll work pages carries the current company and valid business month', () => {
  const subjectId = '11111111-1111-4111-8111-111111111111';
  const from = { path: '/payroll/standards', query: { subjectId, month: '2026-10', tab: 'rules', readiness: 'list', releaseId: 'private' } };
  assert.deepEqual(navigationTarget('/payroll/monthly', from), { path: '/payroll/monthly', query: { subjectId, month: '2026-10' } });
  assert.deepEqual(navigationTarget('/payroll/attendance', from), { path: '/payroll/attendance', query: { subjectId, month: '2026-10' } });
  assert.deepEqual(navigationTarget('/payroll/approvals', from), { path: '/payroll/approvals', query: { month: '2026-10' } });
  assert.deepEqual(navigationTarget('/payroll/approvals', { ...from, path: '/payroll/approvals' }),
    { path: '/payroll/approvals', query: { subjectId, month: '2026-10' } });
  assert.equal(navigationTarget('/dashboard', from), '/dashboard');
  assert.equal(navigationTarget('/payroll/my-access', from), '/payroll/my-access');
  assert.equal(navigationTarget('/payroll/attendance', { ...from, path: '/dashboard' }), '/payroll/attendance');
  assert.deepEqual(navigationTarget('/payroll/batches', { ...from, query: { subjectId: 'bad', month: '2026-13' } }), { path: '/payroll/batches', query: {} });
});
