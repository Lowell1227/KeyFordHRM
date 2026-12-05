const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const turn = () => new Promise(resolve => setImmediate(resolve));

function view(extra = {}) {
  return { id: 'recruitment-mail', title: '招聘邮箱', description: '', revision: 2, appliedRevision: 2,
    source: 'database', encryptionReady: true, verification: 'passed', verifiedAt: null,
    verificationMessage: '', testKind: 'connection', requiresSample: false,
    runtime: { source: 'database', revision: 2, enabled: true, flags: [{ key: 'RECRUITMENT_MAIL_ENABLED', label: '启用招聘邮箱', enabled: true }] },
    fields: [{ key: 'RECRUITMENT_MAIL_ENABLED', label: '启用招聘邮箱', type: 'boolean', value: true, required: false, configured: true },
      { key: 'RECRUITMENT_MAIL_ACCOUNT', label: '邮箱账号', type: 'text', value: 'fictional@example.invalid', required: true, configured: true },
      { key: 'RECRUITMENT_MAIL_PASSWORD', label: '客户端授权码', type: 'secret', required: true, configured: true },
      { key: 'RECRUITMENT_MAIL_PROVIDER', label: '邮箱服务商', type: 'select', value: 'alimail', options: [{ label: '阿里邮箱', value: 'alimail' }], required: true, configured: true }], ...extra };
}

async function editor(t, options = {}) {
  const writes = [], checks = [], applications = [], confirmations = [];
  let stored = view(options.view);
  const file = path.resolve(__dirname, '../src/views/system/SystemConfigurationView.vue');
  const m = new Module(file, module); m.paths = Module._nodeModulePaths(path.dirname(file));
  const original = m.require.bind(m);
  const dependencies = {
    vue, 'vue-router': { useRoute: () => ({ params: { setting: 'recruitment-mail' }, query: { mailbox: 'recruitment-mail' } }), onBeforeRouteLeave() {}, onBeforeRouteUpdate() {} },
    'element-plus': { ElMessageBox: { confirm: async (...args) => { confirmations.push(args); if (options.cancel) throw Error('cancel'); } } },
    '@/api/system-configuration.api': { systemConfigurationApi: {
      get: async () => structuredClone(stored),
      save: async (_id, body) => { writes.push(body); if (options.saveError) throw options.saveError;
        stored = view({ revision: 3, fields: stored.fields.map(f => ({ ...f, ...(f.type !== 'secret' ? { value: body.values[f.key] } : {}) })) }); return structuredClone(stored); },
      test: async (_id, body) => { checks.push(body); stored = { ...stored, verification: 'passed', testKind: stored.fields.find(f => f.key === 'RECRUITMENT_MAIL_ENABLED').value ? 'connection' : 'configuration' }; return structuredClone(stored); },
      apply: async (_id, body) => { applications.push(body); stored = { ...stored, appliedRevision: stored.revision, runtime: { ...stored.runtime, enabled: stored.fields.find(f => f.key === 'RECRUITMENT_MAIL_ENABLED').value } }; return structuredClone(stored); },
    } },
    './RecruitmentMailboxesPanel.vue': {}, './MailboxAutomationPanel.vue': {}, './ConfigurationHistoryPanel.vue': {},
  };
  m.require = name => name in dependencies ? dependencies[name] : original(name);
  m._compile(ts.transpileModule(compileScript(parse(fs.readFileSync(file, 'utf8')).descriptor, { id: 'settings-editor' }).content,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  let state;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ setup() { state = m.exports.default.setup({}, { expose() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount()); await turn();
  return { state, writes, checks, applications, confirmations };
}

test('mailbox stop intent is explicit, stays false and applies only its checked revision', async t => {
  const f = await editor(t); f.state.draft.RECRUITMENT_MAIL_ENABLED = false;
  await f.state.saveMailboxIntent();
  assert.equal(f.confirmations.length, 1);
  assert.equal(f.writes[0].values.RECRUITMENT_MAIL_ENABLED, false);
  assert.deepEqual(f.checks, [{ expectedRevision: 3 }]);
  assert.deepEqual(f.applications, [{ expectedRevision: 3 }]);
  assert.equal(f.state.config.value.runtime.enabled, false);
  assert.match(f.state.feedback.value, /已停用/);
});

test('cancelled mailbox stop does not write, verify or apply', async t => {
  const f = await editor(t, { cancel: true }); f.state.draft.RECRUITMENT_MAIL_ENABLED = false;
  await f.state.saveMailboxIntent();
  assert.equal(f.writes.length + f.checks.length + f.applications.length, 0);
  assert.equal(f.state.draft.RECRUITMENT_MAIL_ENABLED, false);
});

test('runtime flags remain different from an unapplied edited switch', async t => {
  const f = await editor(t); f.state.draft.RECRUITMENT_MAIL_ENABLED = false;
  assert.equal(f.state.runtimeState.value, '已开启');
  assert.equal(f.state.dirty.value, true);
});

test('ambiguous write locks repeat writes until an explicit readback retains input', async t => {
  const f = await editor(t, { saveError: { response: { status: 503 } } });
  f.state.draft.RECRUITMENT_MAIL_ACCOUNT = 'kept@example.invalid';
  await f.state.save(); await f.state.save();
  assert.equal(f.writes.length, 1);
  assert.equal(f.state.writeUncertain.value, true);
  assert.equal(f.state.draft.RECRUITMENT_MAIL_ACCOUNT, 'kept@example.invalid');
  await f.state.syncRevision();
  assert.equal(f.state.writeUncertain.value, false);
  assert.equal(f.state.draft.RECRUITMENT_MAIL_ACCOUNT, 'kept@example.invalid');
});

test('missing runtime is unknown rather than guessed from draft or applied revision', async t => {
  const f = await editor(t, { view: { runtime: undefined } });
  assert.equal(f.state.runtimeState.value, '状态待核实');
});

test('runtime version uses the installed process metadata and unknown application blocks old state claims', async t => {
  const f = await editor(t, { view: { appliedRevision: 9, revision: 9,
    runtime: { source: 'database', revision: 1, enabled: false, flags: [{ key: 'RECRUITMENT_MAIL_ENABLED', label: '邮箱', enabled: false }] } } });
  assert.match(f.state.runtimeLabel.value, /版本 1/);
  assert.match(f.state.nextAction.value, /不一致|待核实|重新读取/);
  f.state.writeUncertain.value = true;
  assert.equal(f.state.runtimeState.value, '状态待核实');
});

test('runtime mismatch blocks mailbox compound actions and exposes explicit readback', async t => {
  const f = await editor(t, { view: { appliedRevision: 9, revision: 9 } });
  f.state.draft.RECRUITMENT_MAIL_ENABLED = false;
  await f.state.saveMailboxIntent();
  await f.state.save(false, true);
  assert.equal(f.confirmations.length + f.writes.length + f.checks.length + f.applications.length, 0);
  const source = fs.readFileSync(path.resolve(__dirname, '../src/views/system/SystemConfigurationView.vue'), 'utf8');
  assert.match(source, /v-if="[^"]*runtimeMismatch[^"]*"[^>]*@click="syncRevision"/);
});

test('an applied record falling back to deployment also requires reconciliation', async t => {
  const f = await editor(t, { view: { runtime: { source: 'deployment', revision: 0, enabled: false, flags: [] } } });
  assert.equal(f.state.runtimeMismatch.value, true);
  await f.state.saveMailboxIntent();
  assert.equal(f.writes.length, 0);
});
