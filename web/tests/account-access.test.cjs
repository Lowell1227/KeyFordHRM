const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');

function load(relative, dependencies = {}) {
  const filename = path.resolve(__dirname, '../src', relative);
  const loaded = new Module(filename, module);
  loaded.require = name => name in dependencies ? dependencies[name] : module.require(name);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, filename);
  return loaded.exports;
}

function component(t, relative, dependencies, props = {}) {
  const filename = path.resolve(__dirname, '../src', relative);
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'));
  const script = compileScript(descriptor, { id: 'account-access' });
  const compiled = new Module(filename, module);
  compiled.require = name => name in dependencies ? dependencies[name] : name.endsWith('.vue')
    ? { default: {} } : module.require(name);
  compiled._compile(ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, filename);
  let state;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ setup() {
    state = compiled.exports.default.setup(props, { expose() {}, emit: dependencies.emit ?? (() => {}) });
    return () => null;
  } });
  app.mount({}); t.after(() => app.unmount());
  return state;
}

test('account-security OAuth return only accepts the fixed local security page and expires once', () => {
  const values = new Map();
  const prior = global.sessionStorage;
  global.sessionStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  try {
    const oauth = load('utils/dingtalk-oauth.ts');
    assert.equal(typeof oauth.rememberAccountSecurityOAuthReturn, 'function');
    for (const target of ['https://other.example', '//other.example', '/users', '/change-password?employee=other']) {
      oauth.rememberAccountSecurityOAuthReturn(target);
      assert.equal(oauth.takeAccountSecurityOAuthReturn(), undefined);
    }
    oauth.rememberAccountSecurityOAuthReturn('/change-password');
    assert.equal(oauth.takeAccountSecurityOAuthReturn(), '/change-password');
    assert.equal(oauth.takeAccountSecurityOAuthReturn(), undefined);
    oauth.rememberAccountSecurityOAuthReturn('/change-password');
    for (const key of values.keys()) values.set(key, JSON.stringify({ expiresAt: Date.now() - 1 }));
    assert.equal(oauth.takeAccountSecurityOAuthReturn(), undefined);
  } finally { global.sessionStorage = prior; }
});

test('credential change rotates the whole session with the server response', async () => {
  const values = new Map();
  const priorStorage = global.localStorage;
  global.localStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  try {
    const calls = [];
    const user = { id: 'u1', loginMode: 'formal', authMethod: 'password', personalPasswordConfigured: true };
    const { useAuthStore } = load('stores/auth.store.ts', {
      pinia: { defineStore: (_, options) => () => {
        const state = options.state();
        for (const [key, method] of Object.entries(options.actions)) state[key] = method.bind(state);
        return state;
      } },
      '@/api/auth.api': { authApi: { changePassword: async (...args) => {
        calls.push(args); return { token: 'rotated', user, expiresIn: 60, passwordChangeRequired: false };
      } } },
      '@/stores/notification.store': { useNotificationStore: () => ({ setSession() {} }) },
      '@/api/payroll.api': {},
    });
    const auth = useAuthStore();
    await auth.changePassword('S5ecure291', 'S5ecure291', 'Prior492710');
    assert.deepEqual(calls, [['S5ecure291', 'S5ecure291', 'Prior492710']]);
    assert.equal(auth.token, 'rotated');
    assert.equal(auth.user, user);
    assert.equal(values.get('token'), 'rotated');
    assert.equal(values.get('passwordChangeRequired'), 'false');
  } finally { global.localStorage = priorStorage; }
});

test('account management flag is maintained only for HR; system admins have implicit authority', () => {
  const { maintainedHrCapabilities } = load('utils/business-permissions.ts');
  for (const role of ['employee', 'hr_user', 'hr', 'system_admin']) {
    assert.equal(maintainedHrCapabilities(role, ['employee_account_manage']).includes('employee_account_manage'), ['hr', 'hr_user'].includes(role), role);
  }
});

test('dedicated account managers can reach personnel settings without archive permissions', () => {
  const { routes } = load('router/routes.ts');
  const { canAccessRoute } = load('router/navigation.ts');
  const user = { sysRole: 'hr_user', canViewAll: false, canManageEmployeeAccounts: true, loginMode: 'formal' };
  assert.equal(canAccessRoute(routes.find(route => route.name === 'Users'), user), true);
  assert.equal(canAccessRoute(routes.find(route => route.name === 'Organization'), user), false);
  assert.equal(canAccessRoute(routes.find(route => route.name === 'Users'), { ...user, canManageEmployeeAccounts: false }), false);
});

function security(t, user, changePassword = async () => {}) {
  return component(t, 'views/auth/ChangePasswordView.vue', {
    '@/stores/auth.store': { useAuthStore: () => ({ user, changePassword }) },
    'vue-router': { useRoute: () => ({ query: {} }), useRouter: () => ({ replace: async () => {}, push: async () => {} }) },
    '@/utils/preview-mode': { isLocalPreview: false },
    'element-plus': { ElMessage: { warning() {}, success() {}, error() {} } },
  });
}

test('test sessions cannot submit personal credentials', async t => {
  let calls = 0;
  const state = security(t, { loginMode: 'test', accountAccessState: 'pending', authMethod: 'test_password' }, async () => calls++);
  state.form.password = state.form.confirmPassword = 'S5ecure291';
  await state.submit();
  assert.equal(calls, 0);
});

test('password login requires current password before changing own password', async t => {
  const calls = [];
  const state = security(t, { loginMode: 'formal', accountAccessState: 'enabled', authMethod: 'password', personalPasswordConfigured: true }, async (...args) => calls.push(args));
  state.form.password = state.form.confirmPassword = 'S5ecure291';
  await state.submit();
  assert.equal(calls.length, 0);
  assert.ok(state.errors.currentPassword);
  state.form.currentPassword = 'Prior492710';
  await state.submit();
  assert.deepEqual(calls, [['S5ecure291', 'S5ecure291', 'Prior492710']]);
});

test('own DingTalk session can request password setup without the old password', async t => {
  const calls = [];
  const state = security(t, { loginMode: 'formal', accountAccessState: 'enabled', authMethod: 'dingtalk', personalPasswordConfigured: false, credentialSetupAllowed: true }, async (...args) => calls.push(args));
  state.form.password = state.form.confirmPassword = 'S5ecure291';
  await state.submit();
  assert.deepEqual(calls, [['S5ecure291', 'S5ecure291', undefined]]);
});

test('stale DingTalk and emergency service sessions do not submit employee credentials', async t => {
  for (const user of [
    { loginMode: 'formal', accountAccessState: 'enabled', authMethod: 'dingtalk', credentialSetupAllowed: false },
    { loginMode: 'formal', accountAccessState: null, authMethod: 'service' },
  ]) {
    let calls = 0;
    const state = security(t, user, async () => calls++);
    state.form.password = state.form.confirmPassword = 'S5ecure291';
    await state.submit();
    assert.equal(calls, 0);
  }
});

function accountPanel(t, user, api, emit = () => {}) {
  return component(t, 'views/admin/components/EmployeeAccountPanel.vue', {
    '@/stores/auth.store': { useAuthStore: () => ({ user }) },
    '@/api/users.api': { usersApi: api },
    '@/utils/date': { formatDateTime: value => value },
    '@/utils/account-access': load('utils/account-access.ts'),
    'element-plus': { ElMessage: { success() {} } },
    emit,
  }, { userId: 'person-1', userName: '虚构员工' });
}

test('pending account state uses the same unopened label as the directory', () => {
  const { accountAccessLabels } = load('utils/account-access.ts');
  assert.deepEqual(accountAccessLabels, { pending: '未开通', enabled: '已开通', paused: '已暂停' });
});

const managedAccount = { state: 'enabled', version: 7, personalPasswordConfigured: true, bindingState: 'enabled', events: [] };
const manager = { loginMode: 'formal', canManageEmployeeAccounts: true };

test('account pause uses fresh version, preserves credentials and reloads audit metadata', async t => {
  const writes = [];
  const state = accountPanel(t, manager, {
    getAccountAccess: async () => managedAccount,
    updateAccountAccess: async (...args) => writes.push(args),
  });
  await state.load();
  state.action.value = 'paused';
  await state.confirmAction();
  assert.equal(writes.length, 0);
  assert.ok(state.reasonError.value);
  state.reason.value = '已向员工说明';
  await state.confirmAction();
  assert.deepEqual(writes, [['person-1', { state: 'paused', version: 7, reason: '已向员工说明' }]]);
});

test('reset clears personal password through dedicated endpoint and requires a reason', async t => {
  const writes = [];
  const state = accountPanel(t, manager, {
    getAccountAccess: async () => managedAccount,
    resetAccountPassword: async (...args) => writes.push(args),
  });
  await state.load();
  state.action.value = 'reset';
  await state.confirmAction();
  assert.equal(writes.length, 0);
  assert.ok(state.reasonError.value);
  state.reason.value = '员工本人提出重设';
  await state.confirmAction();
  assert.deepEqual(writes, [['person-1', { version: 7, reason: '员工本人提出重设' }]]);
});

test('test-as-admin cannot load or mutate employee account settings', async t => {
  let calls = 0;
  const state = accountPanel(t, { ...manager, loginMode: 'test' }, {
    getAccountAccess: async () => { calls++; return managedAccount; },
    updateAccountAccess: async () => calls++,
  });
  await state.load();
  state.action.value = 'enabled';
  await state.confirmAction();
  assert.equal(calls, 0);
});

test('version conflict leaves the account panel open and requires a refreshed retry', async t => {
  const state = accountPanel(t, manager, {
    getAccountAccess: async () => managedAccount,
    updateAccountAccess: async () => { throw { response: { status: 409, data: { message: '账号状态已变更，请刷新后重试' } } }; },
  });
  await state.load();
  state.action.value = 'paused';
  state.reason.value = '虚构暂停原因';
  await state.confirmAction();
  assert.match(state.error.value, /刷新/);
  assert.equal(state.action.value, 'paused');
});

test('account action reports busy until the submitted write finishes', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const emitted = [];
  const state = accountPanel(t, manager, {
    getAccountAccess: async () => managedAccount,
    updateAccountAccess: () => pending,
  }, (...args) => emitted.push(args));
  await state.load(); state.action.value = 'paused'; state.reason.value = '虚构暂停原因';
  const saving = state.confirmAction();
  assert.deepEqual(emitted.filter(event => event[0] !== 'dirty'), [['busy', true]]);
  finish(); await saving;
  assert.deepEqual(emitted.filter(event => event[0] !== 'dirty'), [['busy', true], ['changed'], ['busy', false]]);
});

test('test session cannot use the old export shortcut to establish credentials', async t => {
  const navigations = []; let downloads = 0;
  const state = component(t, 'views/admin/components/RosterExportDialog.vue', {
    vue: { ...vue, useModel: () => vue.ref(false) },
    '@/stores/auth.store': { useAuthStore: () => ({ user: { loginMode: 'test', authMethod: 'preview' } }) },
    '@/api/users.api': { usersApi: {} },
    '@/utils/preview-mode': { isLocalPreview: true },
    '@/composables/useExport': { useExport: () => ({ loading: vue.ref(false), download: async () => downloads++ }) },
    'vue-router': { useRouter: () => ({ push: target => navigations.push(target) }) },
  }, { query: {}, total: 1, modelValue: false });
  state.modules.value = [{ key: 'profile', label: '虚构', fields: [{ key: 'idNumber', label: '身份证号' }] }];
  state.selected.value = ['idNumber'];
  await vue.nextTick();
  state.accountPassword.value = 'Fictional-Account'; state.filePassword.value = state.confirmFilePassword.value = 'Fictional-File';
  state.openAccountPasswordSettings();
  await state.exportRoster();
  assert.deepEqual(navigations, []);
  assert.equal(downloads, 0);
  assert.match(state.passwordErrors.value.account, /测试登录/);
});
