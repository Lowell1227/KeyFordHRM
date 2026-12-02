const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

function load(name) {
  const filename = path.resolve(__dirname, '../src/views/recruitment', name + '.ts');
  const item = new Module(filename, module);
  item.require = id => id.startsWith('./') ? load(id.slice(2)) : require(id);
  item._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
  return item.exports;
}
const { demandHistory, demandSteps } = load('demand-history');
const event = (action, revision, seconds, changes = {}) => ({
  id: 'event-' + revision, action, revision, actorName: '虚构经办', actorId: 'operator',
  createdAt: new Date(Date.UTC(2037, 0, 1, 0, 0, seconds)).toISOString(), reason: null, ...changes,
});

test('one new submission displays once and retains distinct application and submission explanations', () => {
  const rows = demandHistory([
    event('local_create', 1, 0, { reason: '业务新增', details: { positionName: '运营', requestedHeadcount: 1 } }),
    event('local_submit', 2, 2, { reason: '主管已沟通' }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, '新建并提交审核');
  assert(rows[0].details.includes('招聘原因：业务新增'));
  assert(rows[0].details.includes('提交说明：主管已沟通'));
});

test('saved drafts, intervening edits and different operators retain separate history', () => {
  assert.equal(demandHistory([event('local_create', 1, 0), event('local_submit', 2, 120)]).length, 2);
  assert.equal(demandHistory([event('local_create', 1, 0), event('local_submit', 2, 2, { actorId: 'other' })]).length, 2);
  assert.equal(demandHistory([event('local_create', 1, 0), event('local_update', 2, 1), event('local_submit', 3, 2)]).length, 3);
});

test('actual field changes explain an edit while missing old snapshots stay factual', () => {
  const rows = demandHistory([
    event('local_create', 1, 0, { details: { requestedHeadcount: 1, positionName: '运营', requestReason: '新增' } }),
    event('local_update', 2, 5, { details: { requestedHeadcount: 2, positionName: '财务', requestReason: '扩岗' } }),
    event('local_return', 3, 10, { reason: '补充依据' }),
  ]);
  assert(rows[1].details.includes('申请人数：1 人 → 2 人'));
  assert(rows[1].details.includes('申请岗位：运营 → 财务'));
  assert(rows[1].details.includes('招聘原因：新增 → 扩岗'));
  assert(rows[2].details.includes('退回意见：补充依据'));
  assert.equal(demandHistory([event('local_update', 7, 0)])[0].details.length, 0);
});

test('pending steps stay grey and returned or paused flows retain the actual current state', () => {
  const pending = demandSteps({ sourceKind: 'local', sourceState: 'pending', events: [] });
  assert.deepEqual(pending.map(step => step.state), ['done', 'current', 'pending', 'pending']);
  assert.equal(demandSteps({ sourceKind: 'local', sourceState: 'rejected', events: [] })[1].description, '已退回，待修改');
  const paused = demandSteps({ sourceKind: 'local', sourceState: 'approved', trackingState: 'paused' });
  assert.equal(paused[2].description, '已暂停');
  assert.equal(paused[3].state, 'pending');
  assert.equal(demandSteps({ sourceKind: 'local', sourceState: 'approved', trackingState: 'filled' })[3].state, 'done');
  assert.equal(demandSteps({ sourceKind: 'local', sourceState: 'withdrawn' })[1].state, 'stopped');
});
