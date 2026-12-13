const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const folder = path.resolve(__dirname, '../src/views/compensation/payroll');
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
function load(filename) {
  const file = path.resolve(folder, filename), m = new Module(file, module);
  m.paths = Module._nodeModulePaths(path.dirname(file));
  const original = m.require.bind(m);
  m.require = id => id.startsWith('.') ? load(`${id}.ts`) : original(id);
  const source = fs.readFileSync(file, 'utf8');
  const script = filename.endsWith('.vue') ? compileScript(parse(source).descriptor, { id: filename }).content : source;
  m._compile(ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
function fixture(t) {
  const component = load('PayrollCompanySelect.vue').default, setup = component.setup;
  const props = vue.reactive({ modelValue: [...ids], subjects: ids.map((id, index) => ({ id, name: `虚构公司${index + 1}`, capabilities: ['payroll_edit'] })), disabled: false });
  const events = []; let state;
  component.setup = (input, context) => { state = setup(input, context); return state; }; component.render = () => null;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ setup: () => () => vue.h(component, { ...props, 'onUpdate:modelValue': value => { events.push(value); props.modelValue = value; } }) });
  app.mount({}); t.after(() => app.unmount());
  return { props, events, get state() { return state; } };
}
test('company selector distinguishes all, partial and empty and can cancel all without inventing a selection', async t => {
  const f = fixture(t);
  assert.equal(f.state.allSelected.value, true); assert.equal(f.state.someSelected.value, false); assert.match(f.state.selectionLabel.value, /全选.*3家/);
  f.state.changeSelection(ids.slice(0, 2)); await vue.nextTick();
  assert.equal(f.state.allSelected.value, false); assert.equal(f.state.someSelected.value, true); assert.equal(f.state.selectionLabel.value, '已选2家');
  f.state.toggleAll(false); await vue.nextTick();
  assert.deepEqual(f.events.at(-1), []); assert.equal(f.state.selectionLabel.value, ''); assert.equal(f.state.someSelected.value, false);
  f.state.toggleAll(true); await vue.nextTick(); assert.deepEqual(f.events.at(-1), ids); assert.equal(f.state.allSelected.value, true);
});
test('disabled and invalid selection events cannot introduce unauthorized companies or mutate props', async t => {
  const f = fixture(t); f.props.disabled = true; await vue.nextTick();
  f.state.toggleAll(false); f.state.changeSelection([]); assert.deepEqual(f.events, []); assert.deepEqual(f.props.modelValue, ids);
  f.props.disabled = false; await vue.nextTick();
  f.state.changeSelection([ids[0], '99999999-9999-4999-8999-999999999999']);
  f.state.changeSelection([ids[0], ids[0]]); assert.deepEqual(f.events, []); assert.deepEqual(f.props.modelValue, ids);
});
