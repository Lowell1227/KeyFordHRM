const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const file = path.resolve(__dirname, '../src/views/system/AiServiceConfigView.vue');
const flush = () => new Promise(resolve => setImmediate(resolve));
const snapshot = () => ({ encryptionReady: true, activeProvider: 'kimi', botEnabled: true, allowlist: ['member-a'],
  providers: ['kimi', 'deepseek', 'qwen'].map(provider => ({ provider, configured: true, modelId: 'sample-model',
    region: null, workspaceId: null, configVersion: 3, testedVersion: 3, tested: true, testedAt: '2038-01-01T00:00:00Z', active: provider === 'kimi' })) });

async function editor(t, options = {}) {
  let current = snapshot(), confirmation = true;
  const writes = [], guards = {}, listeners = new Map(), confirmations = [];
  const route = vue.reactive({ query: {} });
  const api = {
    getConfig: async () => { if (options.readError) throw new Error('unavailable'); return structuredClone(current); },
    saveProvider: async (provider, body) => {
      writes.push(['save', provider, body]);
      if (options.save) return options.save(provider, body);
      const row = current.providers.find(item => item.provider === provider);
      Object.assign(row, { modelId: body.modelId, configVersion: row.configVersion + 1, tested: false, testedVersion: null });
      return structuredClone(current);
    },
    testProvider: async provider => { writes.push(['test', provider]); return { success: true, configVersion: 3 }; },
    activateProvider: async provider => { writes.push(['activate', provider]); return structuredClone(current); },
    setBotEnabled: async enabled => { writes.push(['bot', enabled]); current.botEnabled = enabled; return structuredClone(current); },
    setAllowlist: async ids => { writes.push(['allowlist', ids]); current.allowlist = ids; return structuredClone(current); },
  };
  const dependencies = { vue,
    'vue-router': { useRoute: () => route, onBeforeRouteUpdate: guard => { guards.update = guard; }, onBeforeRouteLeave: guard => { guards.leave = guard; } },
    'element-plus': { ElMessageBox: { confirm: async (...args) => { confirmations.push(args); if (!confirmation) throw 'cancel'; } } },
    '@/api/ai-progress.api': { aiProgressApi: api },
    '@/api/users.api': { usersApi: { findAll: async () => ({ items: [] }), findOne: async id => ({ id, name: 'fictional' }) } },
  };
  const m = new Module(file, module); m.paths = Module._nodeModulePaths(path.dirname(file));
  const original = m.require.bind(m); m.require = name => name in dependencies ? dependencies[name] : original(name);
  m._compile(ts.transpileModule(compileScript(parse(fs.readFileSync(file, 'utf8')).descriptor, { id: file }).content,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  const originalWindow = global.window;
  global.window = { addEventListener: (name, listener) => listeners.set(name, listener), removeEventListener: name => listeners.delete(name) };
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  let state;
  const app = renderer.createApp({ setup() { state = m.exports.default.setup({}, { expose() {} }); return () => null; } });
  app.mount({}); await flush();
  t.after(() => { app.unmount(); global.window = originalWindow; });
  return { state, writes, guards, listeners, confirmations, route, api, current, options, confirm: value => { confirmation = value; } };
}

test('unchanged provider and allowlist cannot write, including equivalent default region', async t => {
  const f = await editor(t);
  await f.state.save(); await f.state.saveAllowlist();
  f.state.selected.value = 'qwen'; f.state.drafts.qwen.region = 'cn-beijing';
  await f.state.save();
  assert.deepEqual(f.writes, []);
});

test('legacy empty optional fields are not shown as unsaved Qwen changes after reading', async t => {
  const f = await editor(t);
  const row = f.current.providers.find(item => item.provider === 'qwen');
  row.region = ''; row.workspaceId = '';
  await f.state.load(); f.state.selected.value = 'qwen';
  assert.equal(f.state.dirty.value, false);
  await f.state.save(); assert.deepEqual(f.writes, []);
});

test('all provider drafts and hidden allowlist guard route updates, exits and refresh', async t => {
  const f = await editor(t); f.confirm(false);
  f.state.drafts.qwen.apiKey = 'synthetic-unsaved-key';
  assert.equal(await f.guards.update(), false);
  assert.equal(await f.guards.leave(), false);
  assert.equal(f.state.drafts.qwen.apiKey, 'synthetic-unsaved-key');
  let prevented = false;
  f.listeners.get('beforeunload')({ preventDefault() { prevented = true; }, returnValue: undefined });
  assert.equal(prevented, true);
  f.state.drafts.qwen.apiKey = ''; f.state.userIds.value = ['member-b'];
  f.route.query = { feature: 'resume' }; await flush();
  assert.equal(await f.guards.update(), false);
  assert.equal(f.state.userIds.value[0], 'member-b');
});

test('confirmed abandonment clears drafts, saved forms leave without prompting, busy actions block', async t => {
  const f = await editor(t);
  f.state.drafts.deepseek.modelId = 'abandoned'; f.state.userIds.value = [];
  assert.equal(await f.guards.update(), true);
  assert.equal(f.state.drafts.deepseek.modelId, 'sample-model');
  assert.deepEqual(f.state.userIds.value, ['member-a']);
  f.confirm(false);
  assert.equal(await f.guards.leave(), true);
  f.state.busy.value = 'save'; assert.equal(await f.guards.update(), false);
  let prevented = false;
  f.listeners.get('beforeunload')({ preventDefault() { prevented = true; }, returnValue: undefined });
  assert.equal(prevented, true);
});

test('saving one provider keeps every other draft and unsaved trial list', async t => {
  const f = await editor(t);
  f.state.drafts.kimi.modelId = 'saved-model';
  f.state.drafts.deepseek.apiKey = 'synthetic-other-key'; f.state.userIds.value = ['member-b'];
  await f.state.save();
  assert.equal(f.state.drafts.kimi.modelId, 'saved-model');
  assert.equal(f.state.drafts.deepseek.apiKey, 'synthetic-other-key');
  assert.deepEqual(f.state.userIds.value, ['member-b']);
  assert.equal(f.state.dirty.value, false);
  f.confirm(false); assert.equal(await f.guards.leave(), false);
});

test('test, activation, bot and list writes never discard unrelated input', async t => {
  const f = await editor(t);
  f.state.drafts.qwen.modelId = 'pending-qwen'; f.state.userIds.value = ['member-b'];
  await f.state.testConnection();
  f.state.selected.value = 'deepseek';
  await f.state.activate();
  await f.state.toggleBot(false);
  assert.deepEqual(f.state.userIds.value, ['member-b']);
  await f.state.saveAllowlist();
  assert.equal(f.state.drafts.qwen.modelId, 'pending-qwen');
  assert.equal(f.state.allDirty.value, true);
  assert.ok(f.confirmations.some(args => /停用/.test(args[0])));
});

test('cancelled robot command makes no write and leaves current status and input alone', async t => {
  const f = await editor(t); f.confirm(false);
  f.state.drafts.kimi.modelId = 'pending';
  await f.state.toggleBot(false);
  assert.equal(f.state.state.value.botEnabled, true);
  assert.deepEqual(f.writes, []);
  assert.equal(f.state.drafts.kimi.modelId, 'pending');
});

test('unknown write outcome blocks all mutations until explicit readback without losing inputs', async t => {
  const f = await editor(t, { save: async () => { throw new Error('lost response'); } });
  f.state.drafts.kimi.modelId = 'pending-model'; f.state.drafts.deepseek.apiKey = 'synthetic-kept'; f.state.userIds.value = [];
  await f.state.save(); await f.state.save(); await f.state.testConnection();
  await f.state.activate(); await f.state.toggleBot(false); await f.state.saveAllowlist();
  assert.equal(f.writes.length, 1);
  assert.equal(f.state.needsReadback.value, true);
  await f.state.load();
  assert.equal(f.state.needsReadback.value, false);
  assert.equal(f.state.drafts.kimi.modelId, 'pending-model');
  assert.equal(f.state.drafts.deepseek.apiKey, 'synthetic-kept'); assert.deepEqual(f.state.userIds.value, []);
});

test('failed readback and 403/409 retain input and never permit blind retries', async t => {
  for (const status of [403, 409]) {
    await t.test(String(status), async subtest => {
      const options = { save: async () => { throw { response: { status } }; } };
      const f = await editor(subtest, options); f.state.drafts.kimi.modelId = 'pending-model';
      await f.state.save(); options.readError = true; await f.state.load(); await f.state.save();
      assert.equal(f.writes.length, 1);
      assert.equal(f.state.drafts.kimi.modelId, 'pending-model');
      assert.equal(f.state.needsReadback.value, true);
    });
  }
});

test('reentrant actions do not write while another action is pending', async t => {
  let resolve;
  const f = await editor(t, { save: () => new Promise(done => { resolve = done; }) });
  f.state.drafts.kimi.modelId = 'pending-model';
  const saving = f.state.save(); await flush();
  const repeated = f.state.save(); await f.state.toggleBot(false); await f.state.saveAllowlist();
  resolve(snapshot()); await Promise.all([saving, repeated]);
  assert.equal(f.writes.length, 1);
});

test('replacement key is cleared only for the successful provider and remains memory-only before that', async t => {
  const f = await editor(t);
  f.state.drafts.kimi.replaceKey = true; f.state.drafts.kimi.apiKey = 'synthetic-replacement';
  f.state.drafts.deepseek.apiKey = 'synthetic-pending'; await f.state.save();
  assert.equal(f.writes[0][2].apiKey, 'synthetic-replacement');
  assert.equal(f.state.drafts.kimi.apiKey, '');
  assert.equal(f.state.drafts.deepseek.apiKey, 'synthetic-pending');
  const source = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(source, /(?:localStorage|sessionStorage)\./);
  assert.doesNotMatch(source, /<el-switch/);
});

test('saving the only dirty form permits leaving without another abandonment prompt', async t => {
  const f = await editor(t);
  f.state.drafts.kimi.modelId = 'saved-model'; await f.state.save();
  f.confirm(false);
  assert.equal(await f.guards.leave(), true);
  assert.equal(f.confirmations.length, 0);
});

test('each uncertain action requires readback even when unrelated drafts are hidden', async t => {
  for (const action of ['testConnection', 'activate', 'toggleBot', 'saveAllowlist']) {
    await t.test(action, async subtest => {
      const f = await editor(subtest); let attempts = 0;
      f.state.drafts.qwen.modelId = 'pending'; f.state.userIds.value = [];
      if (action === 'activate') f.state.selected.value = 'deepseek';
      await f.state.load();
      const method = { testConnection: 'testProvider', activate: 'activateProvider', toggleBot: 'setBotEnabled', saveAllowlist: 'setAllowlist' }[action];
      f.api[method] = async () => { attempts++; throw new Error('response missing'); };
      await f.state[action](false); await f.state[action](false);
      assert.equal(attempts, 1);
      assert.equal(f.state.needsReadback.value, true);
      assert.equal(f.state.drafts.qwen.modelId, 'pending'); assert.deepEqual(f.state.userIds.value, []);
      assert.equal(f.state.allDirty.value, true);
    });
  }
});

test('a successful test followed by a failed read never leaves stale activation actionable', async t => {
  const options = {};
  const f = await editor(t, options);
  f.state.drafts.deepseek.modelId = 'pending-deepseek'; f.state.userIds.value = [];
  f.api.testProvider = async () => { options.readError = true; return { success: true, configVersion: 3 }; };
  await f.state.testConnection();
  await f.state.activate(); await f.state.toggleBot(false);
  assert.equal(f.state.needsReadback.value, true);
  assert.deepEqual(f.writes, []);
  assert.equal(f.state.drafts.deepseek.modelId, 'pending-deepseek');
  assert.deepEqual(f.state.userIds.value, []);
});

test('refresh recovery shows a committed version while keeping the unacknowledged key out of storage', async t => {
  const f = await editor(t);
  f.state.drafts.kimi.replaceKey = true; f.state.drafts.kimi.apiKey = 'synthetic-uncertain-key';
  f.api.saveProvider = async () => { f.current.providers[0].configVersion = 4; throw new Error('response missing'); };
  await f.state.save(); await f.state.load();
  assert.equal(f.state.summary.value.configVersion, 4);
  assert.equal(f.state.drafts.kimi.apiKey, 'synthetic-uncertain-key');
  assert.equal(f.state.needsReadback.value, false);
  assert.match(f.state.feedback.value, /当前状态.*输入已保留/);
});

test('the real template compiles and presents separate guarded robot commands and no-change saves', () => {
  const source = fs.readFileSync(file, 'utf8');
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id: file });
  const template = compileTemplate({ source: descriptor.template.content, filename: file, id: file,
    compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  assert.match(source, /:disabled="disabled \|\| !dirty" @click="save"/);
  assert.match(source, /:disabled="actionBlocked \|\| !allowlistDirty"/);
  assert.match(source, /@click="toggleBot\(false\)"/);
  assert.match(source, /@click="toggleBot\(true\)"/);
});
