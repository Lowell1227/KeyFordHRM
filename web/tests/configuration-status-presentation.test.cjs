const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const file = path.join(__dirname, '../src/views/system/configuration-status-presentation.ts');
const m = new Module(file, module);
m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, file);
const { configurationSource, configurationDraft, verificationText, businessState, configurationAction,
  configurationWork, matchesConfiguration, verificationTime, configurationGroups } = m.exports;
const row = (extra = {}) => ({ id: 'dingtalk-login', fields: [], verification: 'unknown', verifiedAt: null,
  enabled: true, revision: 0, appliedRevision: 0, testKind: 'connection', ...extra });

test('deployment login keeps its existing runtime separate from missing page verification', () => {
  const value = row({ fields: [{ label: 'AppKey', state: 'present' }] });
  assert.equal(configurationSource(value), '系统内配置尚未应用；运行时读取部署设置');
  assert.equal(verificationText(value), '本页面无核验记录');
  assert.equal(businessState(value), '登录入口已启用');
});

test('an absent or unknown deployment configuration does not claim it exists', () => {
  assert.equal(configurationSource(row({ fields: [{ label: 'AppKey', state: 'missing' }] })), '系统内配置尚未应用；运行时读取部署设置');
  assert.equal(configurationSource(row({ fields: [{ label: 'AppKey', state: 'unknown' }] })), '系统内配置尚未应用；运行时读取部署设置');
});

test('draft verification never replaces the older applied version', () => {
  const value = row({ id: 'dingtalk-calendar', revision: 5, appliedRevision: 3, verification: 'passed', testKind: 'configuration' });
  assert.equal(configurationSource(value), '当前使用系统配置 · 版本 3');
  assert.equal(configurationDraft(value), '草稿版本 5 · 尚未应用');
  assert.equal(verificationText(value), '草稿配置核验通过');
});

test('the overview reports process version drift as pending instead of claiming a newer version is running', () => {
  const value = row({ revision: 9, appliedRevision: 9, verification: 'passed', runtime: { source: 'database', revision: 1 } });
  assert.match(configurationSource(value), /版本 1/);
  assert.equal(configurationWork(value).kind, 'pending');
  assert.match(configurationWork(value).reason, /运行版本不一致/);
  assert.equal(configurationWork({ ...value, runtime: { source: 'deployment', revision: 0 } }).kind, 'pending');
});

test('business-specific statuses describe the right action and verification scope', () => {
  assert.equal(businessState(row({ id: 'ai-progress-deepseek', enabled: false })), '目标进展识别未使用');
  assert.equal(businessState(row({ id: 'recruitment-demand', enabled: false })), '审批表接入配置不完整');
  assert.equal(verificationText(row({ id: 'recruitment-demand', revision: 2, appliedRevision: 2, verification: 'passed', testKind: 'scope' })), '指定样本核验通过');
  assert.equal(businessState(row({ id: 'dingtalk-notifications', enabled: false })), '通知实际开关未启用');
  assert.equal(businessState(row({ id: 'recruitment-mail', configuredCount: 2, enabledCount: 1 })), '已配置 2 个 · 已启用 1 个');
  assert.equal(verificationText(row({ id: 'recruitment-mail', verification: 'passed' })), '各邮箱核验状态请查看邮箱管理');
  assert.equal(configurationAction(row({ id: 'recruitment-mail' })), '管理招聘邮箱');
});

test('verified but unapplied revisions remain actionable even with all runtime fields present', () => {
  const value = row({ revision: 5, appliedRevision: 3, verification: 'passed', fields: [{ label: 'AppKey', state: 'present' }] });
  assert.equal(configurationWork(value).kind, 'apply');
  assert.match(configurationWork(value).reason, /5.*尚未应用/);
  assert.equal(matchesConfiguration(value, 'pending', ''), true);
  assert.equal(matchesConfiguration(value, 'apply', ''), true);
  assert.equal(configurationWork({ ...value, appliedRevision: 5 }).kind, 'current');
});

test('unverified draft is pending but never presented as ready to apply', () => {
  const value = row({ enabled: false, revision: 2, appliedRevision: 1, verification: 'untested' });
  assert.equal(configurationWork(value).kind, 'pending');
  assert.match(configurationWork(value).reason, /核验.*应用/);
  assert.equal(matchesConfiguration(value, 'apply', ''), true, 'the unapplied filter also includes drafts needing verification');
});

test('optional unused and unconfigured providers are not runtime faults', () => {
  for (const id of ['ai-progress-kimi', 'recruitment-mail', 'recruitment-demand', 'payroll-attendance', 'payroll-access']) {
    const value = row({ id, enabled: false, verification: 'untested', ready: false, fields: [{ label: '凭据', state: 'missing' }] });
    assert.equal(configurationWork(value).kind, 'inactive', id);
    assert.equal(matchesConfiguration(value, 'pending', ''), false, id);
    assert.equal(matchesConfiguration(value, 'inactive', ''), true, id);
    assert.doesNotMatch(configurationWork(value).reason, /故障|正常|已接通/);
  }
});

test('missing dependencies block enabled configurations without claiming a live connection', () => {
  const value = row({ verification: 'passed', ready: false, fields: [{ label: 'AppKey', state: 'missing' }] });
  assert.equal(configurationWork(value).kind, 'pending');
  assert.match(configurationWork(value).reason, /AppKey/);
  assert.doesNotMatch(businessState(value), /已接通|正常/);
});

test('unknown or failed evidence is actionable even when the optional switch is off', () => {
  for (const extra of [{ verification: 'failed' }, { verification: 'unknown', revision: 1, appliedRevision: 1 }, { enabled: null },
    { fields: [{ label: '凭据', state: 'unknown' }] }, { verification: 'unexpected' }, { enabled: undefined }]) {
    const value = row({ enabled: false, verification: 'passed', ...extra });
    assert.equal(configurationWork(value).kind, 'pending', JSON.stringify(extra));
    assert.equal(matchesConfiguration(value, 'pending', ''), true);
    assert.doesNotMatch(configurationWork(value).reason, /当前无待办|运行正常|已接通/);
  }
  assert.equal(businessState(row({ enabled: undefined })), '状态待核实');
  assert.match(verificationText(row({ revision: 1, verification: 'unexpected' })), /待核实/);
});

test('controller optional disabled revision zero has no page verification, not a runtime failure', () => {
  for (const state of ['present', 'missing', 'managed']) {
    const value = row({ id: 'dingtalk-calendar', enabled: false, fields: [{ label: 'AppKey', state }],
      revision: 0, appliedRevision: 0, verification: 'unknown', verifiedAt: null });
    assert.equal(configurationWork(value).kind, 'inactive', state);
    assert.equal(matchesConfiguration(value, 'pending', ''), false);
    assert.equal(verificationText(value), '本页面无核验记录');
  }
});

test('an optional unused switch does not hide unknown fields, invalid versions or recorded failures', () => {
  for (const extra of [{ fields: [{ label: 'AppKey', state: 'unknown' }] }, { revision: null, appliedRevision: null },
    { revision: -1 }, { revision: 1.5 }, { revision: '0' }, { revision: 0, appliedRevision: 2 },
    { revision: 2, appliedRevision: undefined }, { verification: 'failed' }, { verifiedAt: '2026-12-05T01:02:00Z' }]) {
    const value = row({ enabled: false, fields: [{ label: 'AppKey', state: 'missing' }], verification: 'unknown', ...extra });
    assert.equal(configurationWork(value).kind, 'pending', JSON.stringify(extra));
  }
  for (const revision of [-1, 1.5, '0', null]) {
    const value = row({ enabled: false, verification: 'passed', revision });
    assert.equal(configurationWork(value).kind, 'pending');
    assert.equal(configurationDraft(value), null);
    assert.equal(configurationSource(value), '当前生效来源待核实');
  }
});

test('a recorded failure or unknown verification is not relabeled as having no page record', () => {
  assert.match(verificationText(row({ verification: 'failed' })), /核验失败/);
  assert.match(verificationText(row({ verification: 'unknown', verifiedAt: '2026-12-05T01:02:00Z' })), /待核实/);
});

test('mailbox summary never infers verification from configured or enabled counts', () => {
  const value = row({ id: 'recruitment-mail', configuredCount: 2, enabledCount: 1, verification: 'unknown' });
  assert.match(configurationWork(value).reason, /邮箱.*核验/);
  assert.doesNotMatch(configurationWork(value).reason, /正常|已接通/);
});

test('filters combine names, purpose and field keywords without bypassing status scope', () => {
  const value = row({ id: 'ai-progress-deepseek', enabled: false, verification: 'passed', fields: [{ label: 'API Key', state: 'present' }] });
  assert.equal(matchesConfiguration(value, 'all', 'deepSEEK'), true);
  assert.equal(matchesConfiguration(value, 'all', '进展识别'), true);
  assert.equal(matchesConfiguration(value, 'all', ' api KEY '), true);
  assert.equal(matchesConfiguration(value, 'pending', 'DeepSeek'), false);
  assert.equal(matchesConfiguration(value, 'all', '不存在的字段'), false);
});

test('the four business groups cover platform configuration exactly once', () => {
  assert.deepEqual(configurationGroups.map(group => group.name), ['钉钉连接', '招聘接入', 'AI 能力', '薪酬设置']);
  const ids = configurationGroups.flatMap(group => group.ids);
  assert.equal(new Set(ids).size, 11);
  assert.equal(ids.length, 11);
});

test('bad verification dates stay explicitly unknown instead of crashing the overview', () => {
  assert.equal(verificationTime(null), '无核验记录');
  assert.equal(verificationTime('invalid'), '核验时间待核实');
  assert.equal(verificationTime('2026-12-05T01:02:00Z'), '12/05 09:02');
});
