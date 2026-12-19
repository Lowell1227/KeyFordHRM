const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadSource: load } = require('./module-permissions-loader.cjs');

const { routes } = load('router/routes.ts');
const { canAccessRoute, buildNavigation } = load('router/navigation.ts');
const byName = name => routes.find(route => route.name === name);
const actor = { sysRole: 'employee', hrCapabilities: ['recruitment_demand_review'], canViewAll: false };

test('demand review is a narrow entry, not talent reading or hiring confirmation', () => {
  assert.equal(canAccessRoute(byName('RecruitmentDemands'), actor), true);
  assert.equal(canAccessRoute(byName('RecruitmentOverview'), actor), true);
  assert.equal(canAccessRoute(byName('TalentPool'), actor), false);
  assert.equal(canAccessRoute(byName('TalentHiringReview'), actor), false);
  const recruitment = buildNavigation(routes, actor).find(module => module.key === 'recruitment');
  assert.deepEqual(recruitment.groups.flatMap(group => group.items.map(item => item.name)), ['RecruitmentDemands']);
  assert.equal(canAccessRoute(byName('RecruitmentDemands'), { ...actor, isAssessorOnly: true }), false);
});

test('demand permission composable has no implicit HR review or candidate privileges', () => {
  const auth = { user: actor };
  const { useTalentPermissions } = load('views/talent/useTalentPermissions.ts', {
    '@/stores/auth.store': { useAuthStore: () => auth },
    vue: { computed: getter => ({ get value() { return getter(); } }) },
  });
  const permissions = useTalentPermissions();
  assert.equal(permissions.canReadDemand.value, true);
  assert.equal(permissions.canReviewDemand.value, true);
  for (const key of ['canRead', 'canEdit', 'canExport', 'canDelete', 'canShare', 'canOnboard']) assert.equal(permissions[key].value, false);
  for (const sysRole of ['hr', 'hr_user']) {
    auth.user = { ...actor, sysRole, hrCapabilities: [] };
    assert.equal(permissions.canReadDemand.value, false);
    assert.equal(permissions.canReviewDemand.value, false);
    assert.equal(canAccessRoute(byName('RecruitmentDemands'), auth.user), false);
  }
  auth.user = { ...actor, sysRole: 'hr_user', hrCapabilities: ['recruitment_view'] };
  assert.equal(permissions.canReadDemand.value, true);
  assert.equal(permissions.canReviewDemand.value, false);
  auth.user = { ...actor, isAssessorOnly: true };
  assert.equal(permissions.canReadDemand.value, false);
  assert.equal(permissions.canReviewDemand.value, false);
});

test('administrator can maintain the explicit review grant without hardcoded identities', () => {
  // The personnel settings panel now renders the server's catalog for each target.
  const { modulePermissionProjection } = load(path.resolve(__dirname, '../../api/src/auth/module-permission-catalog.ts'));
  const { modules } = modulePermissionProjection({ authVersion: 1, hrCapabilities: [] });
  const review = modules.find(m => m.key === 'recruitment').options.filter(o => o.value === 'recruitment_demand_review');
  assert.deepEqual(review.map(o => o.label), ['招聘需求审核']);
  const { maintainedHrCapabilities } = load('utils/business-permissions.ts');
  assert.deepEqual(maintainedHrCapabilities('employee', ['recruitment_demand_review']), ['recruitment_demand_review']);
  assert.deepEqual(maintainedHrCapabilities('employee', []), []);
});
