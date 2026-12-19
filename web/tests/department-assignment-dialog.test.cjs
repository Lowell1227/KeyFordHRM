const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');

const filename = path.resolve(__dirname, '../src/views/admin/components/DepartmentAssignmentDialog.vue');
const { descriptor } = parse(fs.readFileSync(filename, 'utf8'), { filename });
const script = compileScript(descriptor, { id: 'assignment', inlineTemplate: true });
const js = ts.transpileModule(script.content, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

// Exercise the SFC's rendered controls (including the dialog footer), without a browser or live API.
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!vue.isVNode(node)) return [];
  const children = node.children;
  return [node, ...nodes(children?.default?.() ?? children), ...nodes(children?.footer?.())];
}
function text(node) {
  return nodes(node).map(n => typeof n.children === 'string' ? n.children : '').join('');
}
function dialog(t, overrides = {}, submit = async () => ({ submitted: 2 })) {
  const events = [];
  const calls = [];
  const props = vue.reactive({
    modelValue: true, canAssign: true,
    members: [{ id: 'a', name: '员工甲' }, { id: 'b', name: '员工乙' }],
    departments: [{ id: 'root', name: '总部', isActive: true, children: [
      { id: 'sales', name: '销售部', fullPath: '总部 / 销售部', isActive: true },
    ] }],
    ...overrides,
  });
  const compiled = new Module(filename, module);
  compiled.require = id => {
    if (id === 'vue') return { ...vue, resolveComponent: name => ({ name }) };
    assert.equal(id, '@/api/employee-archives.api');
    return { employeeArchivesApi: { submitDepartmentAssignments(...args) { calls.push(args); return submit(...args); } } };
  };
  compiled._compile(js, filename);
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const template = scope.run(() => compiled.exports.default.setup(props, {
    expose() {}, emit: (...args) => events.push(args),
  }));
  const cache = [];
  const render = () => template({}, cache);
  const button = label => nodes(render()).find(n => n.type?.name === 'el-button' && text(n) === label);
  const click = label => {
    const control = button(label);
    assert.ok(control, 'missing button: ' + label);
    assert.ok(!control.props.disabled, 'disabled button: ' + label);
    return control.props.onClick();
  };
  const picker = () => nodes(render()).find(n => n.type?.name === 'el-tree-select')?.props;
  return { props, events, calls, button, click, picker, text: () => text(render()) };
}

test('selection and review show the employees, keep the department on back, and cancel without writing', t => {
  const view = dialog(t);
  assert.match(view.text(), /员工甲.*员工乙/);
  assert.ok(view.button('核对归属').props.disabled);
  assert.equal(view.button('立即更新 2 人'), undefined);
  view.picker()['onUpdate:modelValue']('sales');
  view.click('核对归属');
  assert.match(view.text(), /总部 \/ 销售部/);
  assert.match(view.text(), /立即生效/);
  assert.ok(view.button('立即更新 2 人'));
  view.click('返回修改');
  assert.equal(view.picker().modelValue, 'sales');
  view.click('核对归属');
  view.click('取消');
  assert.deepEqual(view.events, [['update:modelValue', false]]);
  assert.deepEqual(view.calls, []);
});

test('drop starts in review; double click, cancellation in flight and stale clicks cannot repeat the update', async t => {
  let resolve;
  const view = dialog(t, { initialDepartmentId: 'sales' }, () => new Promise(done => { resolve = done; }));
  assert.equal(view.picker(), undefined);
  assert.match(view.text(), /销售部/);
  const save = view.button('立即更新 2 人').props.onClick;
  const cancel = view.button('取消').props.onClick;
  const back = view.button('返回修改').props.onClick;
  const pending = save();
  await save();
  back();
  cancel();
  assert.deepEqual(view.events, []);
  assert.deepEqual(view.calls, [[['a', 'b'], 'sales']]);
  resolve({ submitted: 1 });
  await pending;
  await save();
  assert.equal(view.calls.length, 1);
  assert.deepEqual(view.events, [
    ['update:modelValue', false],
    ['saved', { submitted: 1, departmentId: 'sales', userIds: ['a', 'b'] }],
  ]);
});

test('a rejected department keeps the selection and supports editing, reviewing and saving again', async t => {
  const view = dialog(t, { initialDepartmentId: 'sales' }, async (_ids, departmentId) => {
    if (departmentId === 'sales') {
      throw { response: { status: 400, data: { code: 4001, message: '目标部门不存在或已停用' } } };
    }
    return { submitted: 0 };
  });
  await view.click('立即更新 2 人');
  assert.match(view.text(), /未保存.*目标部门不存在或已停用/);
  assert.equal(view.picker().modelValue, 'sales');
  assert.match(view.text(), /员工甲.*员工乙/);
  assert.deepEqual(view.events, []);
  view.picker()['onUpdate:modelValue']('root');
  view.click('核对归属');
  assert.doesNotMatch(view.text(), /未保存|销售部/);
  assert.equal(view.calls.length, 1);
  await view.click('立即更新 2 人');
  assert.deepEqual(view.calls[1], [['a', 'b'], 'root']);
  assert.deepEqual(view.events, [
    ['update:modelValue', false],
    ['saved', { submitted: 0, departmentId: 'root', userIds: ['a', 'b'] }],
  ]);
});

for (const [label, response, reason, expected] of [
  ['missing employee', { status: 400, data: { code: 4009, message: '部分员工不存在或已停用' } }, 'conflict', /未保存.*员工不存在/],
  ['pending review', { status: 409, data: { message: '员工甲已有档案变更待审' } }, 'conflict', /未保存.*档案变更待审/],
  ['denied', { status: 403 }, 'forbidden', /没有.*权限/],
  ['timeout', undefined, 'unknown', /结果未知.*不要重复/],
  ['gateway error', { status: 502 }, 'unknown', /结果未知.*不要重复/],
]) {
  test(label + ': no blind retry and only one recheck receipt; a fresh selection can proceed', async t => {
    const view = dialog(t, { initialDepartmentId: 'sales' }, async () => {
      if (view.calls.length === 1) throw { response };
      return { submitted: 1 };
    });
    const save = view.button('立即更新 2 人').props.onClick;
    await save();
    assert.match(view.text(), expected);
    assert.equal(view.button('立即更新 2 人'), undefined);
    assert.equal(view.button('返回修改'), undefined);
    await save();
    assert.equal(view.calls.length, 1);
    assert.deepEqual(view.events, []);
    const recheck = view.button('返回列表核对').props.onClick;
    recheck();
    recheck();
    assert.deepEqual(view.events, [
      ['update:modelValue', false],
      ['recheck', { reason, departmentId: 'sales', userIds: ['a', 'b'] }],
    ]);
    view.props.modelValue = false;
    await vue.nextTick();
    view.props.members = [{ id: 'c', name: '员工丙' }];
    view.props.initialDepartmentId = undefined;
    view.props.modelValue = true;
    await vue.nextTick();
    assert.doesNotMatch(view.text(), /结果未知|未保存|权限|员工甲|销售部/);
    assert.equal(view.picker().modelValue, '');
    view.picker()['onUpdate:modelValue']('root');
    view.click('核对归属');
    await view.click('立即更新 1 人');
    assert.deepEqual(view.calls[1], [['c'], 'root']);
    assert.deepEqual(view.events.at(-1), ['saved', { submitted: 1, departmentId: 'root', userIds: ['c'] }]);
  });
}

test('changing the people, target or capability invalidates prior review even through a stale click', async t => {
  for (const change of [
    props => { props.members[1].id = 'c'; },
    props => { props.departments[0].children[0].isActive = false; },
    props => { props.canAssign = false; },
  ]) {
    const view = dialog(t, { initialDepartmentId: 'sales' });
    const save = view.button('立即更新 2 人').props.onClick;
    change(view.props);
    await save();
    assert.ok(view.button('返回列表核对'));
    assert.deepEqual(view.calls, []);
  }
});

test('no unauthorized or invalid batch has a write action, and an unavailable drop target needs a fresh selection', t => {
  for (const overrides of [
    { canAssign: false }, { members: [] },
    { members: [{ id: 'a', name: '甲' }, { id: 'a', name: '甲' }] },
    { members: Array.from({ length: 101 }, (_, i) => ({ id: String(i), name: '员工' + i })) },
  ]) {
    const view = dialog(t, { initialDepartmentId: 'sales', ...overrides });
    assert.ok(view.button('返回列表核对'));
    assert.doesNotMatch(view.text(), /立即更新|核对归属/);
    assert.deepEqual(view.calls, []);
  }
  const view = dialog(t, { initialDepartmentId: 'gone' });
  assert.match(view.text(), /不可用/);
  assert.ok(view.button('核对归属').props.disabled);
  assert.equal(view.picker().modelValue, '');
  assert.deepEqual(view.calls, []);
});
