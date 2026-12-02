const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
function load(filename) {
  const item = new Module(filename, module);
  item.require = name => name.startsWith('@/') ? load(path.resolve(__dirname, '../src', name.slice(2) + '.ts')) : require(name);
  item._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
  return item.exports;
}
const { talentActivities } = load(path.resolve(__dirname, '../src/views/talent/talent-detail-presentation.ts'));
test('activities preserve each job identity and sort communications by their actual date', () => {
  const rows = talentActivities([
    { id: 'contact', recordType: 'communication', occurredAt: '2037-01-02', createdAt: '2037-01-03', summary: '补记沟通' },
    { id: 'plan', recordType: 'plan', occurredAt: '2037-02-01', createdAt: '2037-01-01', summary: '未来回访' },
  ], [
    { id: 'finance', positionName: '财务', events: [{ id: 'finance-event', action: 'submit_hiring', createdAt: '2037-01-03', note: '提交财务录用' }] },
    { id: 'operations', positionName: '运营', events: [{ id: 'operations-event', action: 'reserve', createdAt: '2037-01-01', note: '暂不推进运营' }] },
  ]);
  assert.deepEqual(rows.slice(0, 2).map(row => row.id), ['application-finance-event', 'follow-contact']);
  assert.equal(rows.find(row => row.applicationId === 'finance').scope, '财务');
  assert.equal(rows.find(row => row.applicationId === 'operations').scope, '运营');
  assert.equal(rows.find(row => row.id === 'follow-plan').at, '2037-01-01');
});
