const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const read = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');

function attentionPredicate() {
  const source = read('views/system/configuration-status-presentation.ts'), exports = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports });
  return row => ['pending', 'apply'].includes(exports.configurationWork({ id: 'ai-resume', enabled: true, revision: 1, appliedRevision: 1, ...row }).kind);
}

test('unknown field or verification states remain pending instead of disappearing as no work', () => {
  const check = attentionPredicate();
  assert.equal(check({ fields: [{ state: 'unknown' }], verification: 'passed' }), true);
  assert.equal(check({ fields: [{ state: 'present' }], verification: 'unknown' }), true);
  assert.equal(check({ fields: [{ state: 'present' }], verification: 'passed' }), false);
});

test('the overview prioritizes actual configuration and omits outdated capability documentation', () => {
  const overview = read('views/system/SystemOverviewView.vue');
  assert.match(overview, /<ConfigurationStatusPanel/);
  assert.ok(!overview.includes('能力清单'));
  const panel = read('views/system/ConfigurationStatusPanel.vue');
  for (const label of ['需处理', '待应用', '最近核验', '当前生效']) assert.ok(panel.includes(label));
});

test('known recruitment configuration blockers use contextual settings links', () => {
  for (const [file, target] of [
    ['views/recruitment/RecruitmentIntakesView.vue', 'recruitment-mail'],
    ['views/recruitment/RecruitmentDemandsView.vue', 'recruitment-demand'],
    ['views/talent/components/TalentFormDrawer.vue', 'ai-resume'],
  ]) {
    assert.ok(read(file).includes('ConfigurationLink'));
    assert.ok(read(file).includes(`setting="${target}"`));
  }
  assert.match(read('components/common/ConfigurationLink.vue'), /:target="sameTab \? undefined : '_blank'"/);
  assert.match(read('views/system/ConfigurationStatusPanel.vue'), /same-tab/);
});
