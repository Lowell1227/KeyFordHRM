const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const src = path.resolve(__dirname, '../../../..');
function load(file) {
  const mod = new Module(file, module);
  mod.require = id => load(id.startsWith('@/') ? path.join(src, id.slice(2) + '.ts') : path.resolve(path.dirname(file), id + '.ts'));
  mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return mod.exports;
}
const { matchesIndicatorWrite, uncertainIndicatorWrite, canContinueIndicatorEditing } = load(path.join(src, 'views/task/indicator-write-reconciliation.ts'));

function fixture(action = 'submit') {
  const before = { id: 'fictional-task', cycleId: 'fictional-cycle', employeeId: 'employee', managerId: 'manager', status: 'indicator_drafting', updatedAt: '2026-01-01T00:00:00.000Z', flowRecords: [], indicatorInstances: [] };
  const item = { name: '  Fictional target ', weight: 1, description: 'Target detail', visibilityScope: 'custom', visibilityScopes: ['custom'], visibleDepartmentIds: ['b', 'a'], visibleUserIds: [], alignedObjectiveIds: ['objective'], alignedParentIndicatorIds: [] };
  const body = { action, expectedUpdatedAt: before.updatedAt, instances: [item] };
  const latest = { ...before, updatedAt: '2026-01-01T00:00:01.000Z', status: action === 'save' ? before.status : 'indicator_reviewing',
    indicatorInstances: [{ ...item, id: 'new-indicator', name: item.name.trim(), visibleDepartmentIds: ['a', 'b'], alignedObjectives: [{ id: 'objective' }], alignedParentIndicators: [] }],
    flowRecords: [{ id: 'new-record', taskId: before.id, cycleId: before.cycleId, nodeType: 'indicator_setting', actorId: 'employee', action: action === 'save' ? 'comment' : 'submit', extraData: { type: action === 'save' ? 'indicator_draft_saved' : 'indicator_employee_submitted' } }] };
  return { before, body, latest };
}

for (const action of ['save', 'submit']) {
  test(`matches only new version, matching ${action} event and equivalent fields`, () => {
    const { before, body, latest } = fixture(action);
    assert.equal(matchesIndicatorWrite(before, body, 'employee', latest), true);
    assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, updatedAt: before.updatedAt }), false);
    assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, id: 'other' }), false);
    assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, lifecycleStatus: 'terminated' }), false);
    assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, flowRecords: [] }), false);
    assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, flowRecords: [{ ...latest.flowRecords[0], actorId: 'manager' }] }), false);
    assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, flowRecords: [...latest.flowRecords, { id: 'other-write', actorId: 'manager' }] }), false);
    assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, indicatorInstances: [{ ...latest.indicatorInstances[0], description: 'Someone else changed this' }] }), false);
    assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, indicatorInstances: [{ ...latest.indicatorInstances[0], alignedObjectives: [] }] }), false);
  });
}

test('ambiguous responses require a read, not another write; definitive permission errors do not', () => {
  for (const error of [{ code: 'ECONNABORTED' }, { code: 'ERR_NETWORK' }, { response: { status: 408 } }, { response: { status: 503 } }]) assert.equal(uncertainIndicatorWrite(error), true);
  for (const status of [400, 401, 403, 404, 409]) assert.equal(uncertainIndicatorWrite({ response: { status } }), false);
});

test('only an unchanged authorized original task can resume using the old version', () => {
  const { before, body, latest } = fixture();
  assert.equal(canContinueIndicatorEditing(before, body, 'employee', structuredClone(before)), true);
  assert.equal(canContinueIndicatorEditing(before, body, 'employee', latest), false);
  assert.equal(canContinueIndicatorEditing(before, body, 'manager', before), false);
  assert.equal(canContinueIndicatorEditing(before, body, 'employee', { ...before, status: 'indicator_reviewing' }), false);
  assert.equal(canContinueIndicatorEditing(before, body, 'employee', { ...before, lifecycleStatus: 'terminated' }), false);
  assert.equal(canContinueIndicatorEditing(before, body, 'employee', { ...before, indicatorInstances: latest.indicatorInstances }), false);
  const review = { ...before, status: 'indicator_reviewing' };
  assert.equal(canContinueIndicatorEditing(review, body, 'manager', review), true);
  assert.equal(canContinueIndicatorEditing(review, body, 'manager', { ...review, managerId: 'other' }), false);
});

test('matches numeric API values and rejects non-equivalent numbers or a batch event', () => {
  const { before, body, latest } = fixture();
  body.instances[0].targetValue = 0;
  body.instances[0].dimensionWeight = 0.375;
  latest.indicatorInstances[0].targetValue = 0;
  latest.indicatorInstances[0].dimensionWeight = 0.375;
  assert.equal(matchesIndicatorWrite(before, body, 'employee', latest), true);
  assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, indicatorInstances: [{ ...latest.indicatorInstances[0], targetValue: null }] }), false);
  assert.equal(matchesIndicatorWrite(before, body, 'employee', { ...latest, flowRecords: [{ ...latest.flowRecords[0], extraData: { type: 'indicator_employee_submitted', batchId: 'other-operation' } }] }), false);
});
