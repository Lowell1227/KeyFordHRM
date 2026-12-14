const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const filename = path.resolve(__dirname, '../src/views/compensation/payroll/payroll-company-selection.ts');
function load() { const m = new Module(filename, module); m.paths = Module._nodeModulePaths(path.dirname(filename)); m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename); return m.exports; }
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const empty = () => ({ past: [], future: [] });

test('selection undo and redo restore each option set, including explicit empty selection', () => {
  const { rememberCompanySelection, replayCompanySelection } = load();
  let history = rememberCompanySelection(empty(), ids, ids.slice(0, 2), ids);
  history = rememberCompanySelection(history, ids.slice(0, 2), [], ids);
  let result = replayCompanySelection(history, [], ids, 'undo'); assert.deepEqual(result.ids, ids.slice(0, 2));
  result = replayCompanySelection(result.history, result.ids, ids, 'undo'); assert.deepEqual(result.ids, ids);
  result = replayCompanySelection(result.history, result.ids, ids, 'redo'); assert.deepEqual(result.ids, ids.slice(0, 2));
  result = replayCompanySelection(result.history, result.ids, ids, 'redo'); assert.deepEqual(result.ids, []);
  assert.equal(replayCompanySelection(result.history, result.ids, ids, 'redo'), undefined);
});
test('a new selection after undo discards redo while an unchanged option set does not', () => {
  const { rememberCompanySelection, replayCompanySelection } = load();
  const initial = rememberCompanySelection(empty(), ids, [ids[0]], ids), undone = replayCompanySelection(initial, [ids[0]], ids, 'undo');
  assert.equal(rememberCompanySelection(undone.history, ids, [...ids].reverse(), ids), undone.history);
  const changed = rememberCompanySelection(undone.history, ids, [ids[1]], ids); assert.deepEqual(changed.future, []);
});
test('history restores only currently authorized options and never expands empty to all', () => {
  const { replayCompanySelection } = load();
  const result = replayCompanySelection({ past: [ids], future: [] }, [], ids.slice(0, 2), 'undo');
  assert.deepEqual(result.ids, ids.slice(0, 2));
  assert.equal(replayCompanySelection({ past: [[ids[2]]], future: [] }, [], ids.slice(0, 2), 'undo'), undefined);
  assert.deepEqual(replayCompanySelection({ past: [[]], future: [] }, ids.slice(0, 2), ids, 'undo').ids, []);
});
test('invalid or unauthorized manual choices cannot become restorable history', () => {
  const { rememberCompanySelection, replayCompanySelection } = load(), prior = { past: [[ids[1]]], future: [] };
  for (const invalid of [[ids[0], ids[0]], ['invalid'], [ids[2]]]) {
    const history = rememberCompanySelection(prior, [ids[0]], invalid, ids.slice(0, 2));
    assert.deepEqual(history, empty()); assert.equal(replayCompanySelection(history, [ids[0]], ids, 'undo'), undefined);
  }
});
test('history snapshots are independent of mutable selections and have a bounded depth', () => {
  const { rememberCompanySelection } = load(), current = [...ids];
  let history = rememberCompanySelection(empty(), current, [], ids); current.length = 0; assert.deepEqual(history.past[0], ids);
  for (let index = 0; index < 30; index++) history = rememberCompanySelection(history, index % 2 ? ids : [], index % 2 ? [] : ids, ids);
  assert.equal(history.past.length, 20);
});
