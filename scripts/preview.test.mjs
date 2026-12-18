import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as preview from './preview.mjs';
import { validatePreviewConfig, assertDevContainer, parseEnv, reuseRunningPreviewConfig } from './preview.mjs';

const valid = () => ({
  HRM_PREVIEW: 'true', NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://hrm_preview:fixture@postgres:5432/hrm_preview',
  REDIS_URL: 'redis://:fixture@redis:6379/9', MINIO_BUCKET: 'hrm-preview',
  MINIO_ENDPOINT: 'minio', MINIO_PORT: '9000', MINIO_USE_SSL: 'false',
  JWT_SECRET: 'a'.repeat(64), EMPLOYEE_ARCHIVE_ENCRYPTION_KEY: 'b'.repeat(64),
  ENABLE_TEST_QUICK_LOGIN: 'true',
  DINGTALK_NOTIFICATION_ENABLED: 'false', DINGTALK_INTERVIEW_CALENDAR_ENABLED: 'false',
  DINGTALK_BOT_STREAM_ENABLED: 'false', ARCHIVE_ASSISTANT_PILOT_ENABLED: 'false',
});

test('a task preview namespace has a separate matching database, bucket and cache without accepting production', () => {
  const env = { ...valid(), HRM_PREVIEW_NAMESPACE: 'modules20261217',
    DATABASE_URL: 'postgresql://hrm_preview_modules20261217:fixture@postgres:5432/hrm_preview_modules20261217',
    REDIS_URL: 'redis://:fixture@redis:6379/10', MINIO_BUCKET: 'hrm-preview-modules20261217' };
  assert.doesNotThrow(() => validatePreviewConfig(env));
  for (const change of [{ HRM_PREVIEW_NAMESPACE: '../production' }, { NODE_ENV: 'production' },
    { DATABASE_URL: valid().DATABASE_URL }, { MINIO_BUCKET: 'hrm-preview' },
    { REDIS_URL: valid().REDIS_URL }, { DINGTALK_NOTIFICATION_ENABLED: 'true' }]) {
    assert.throws(() => validatePreviewConfig({ ...env, ...change }));
  }
});

test('the container refuses a non-preview environment before running migrations', () => {
  const result = spawnSync(process.execPath, ['api/prisma/preview-guard.cjs'], {
    env: { ...process.env, ...valid(), HRM_PREVIEW: 'false' }, encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /before migrations/);
  const compose = readFileSync('docker-compose.preview.yml', 'utf8');
  assert.ok(compose.indexOf('node prisma/preview-guard.cjs') < compose.indexOf('prisma migrate deploy'));
});

test('preview config accepts only isolated data and disabled integrations', () => {
  assert.doesNotThrow(() => validatePreviewConfig(valid()));
  for (const change of [
    { DATABASE_URL: 'postgresql://hrm_preview:fixture@postgres:5432/kayford_perf' },
    { DATABASE_URL: 'postgresql://postgres:fixture@postgres:5432/hrm_preview' },
    { REDIS_URL: 'redis://redis:6379/0' }, { MINIO_BUCKET: 'kayford-perf' },
    { NODE_ENV: 'production' }, { HRM_PREVIEW: 'false' },
    { DINGTALK_NOTIFICATION_ENABLED: 'true' }, { DINGTALK_APP_SECRET: 'real-secret' },
    { DINGTALK_INTERVIEW_CALENDAR_ENABLED: 'true' }, { JWT_SECRET: 'short' },
  ]) assert.throws(() => validatePreviewConfig({ ...valid(), ...change }));
});

test('container checks reject production and unrelated services', () => {
  const container = (project, service) => ({ Config: { Labels: {
    'com.docker.compose.project': project, 'com.docker.compose.service': service,
  } } });
  assert.doesNotThrow(() => assertDevContainer(container('hrm', 'api'), 'api'));
  assert.throws(() => assertDevContainer(container('kayford-deploy', 'api'), 'api'));
  assert.throws(() => assertDevContainer(container('hrm', 'postgres'), 'api'));
});

test('private generated env parsing does not evaluate shell syntax', () => {
  assert.deepEqual(parseEnv('# comment\nA=one=two\nB=\n'), { A: 'one=two', B: '' });
  assert.throws(() => parseEnv('not an env assignment'));
});

test('explicit preview reuse needs the original isolated running environment, database owner and fictional marker', () => {
  const input = { ...valid(), AI_PROVIDER_ENCRYPTION_KEY: 'a'.repeat(43) + '=', UNRELATED_SECRET: 'not-copied' };
  const result = reuseRunningPreviewConfig(input, 'hrm_preview', true);
  assert.equal(result.JWT_SECRET, input.JWT_SECRET);
  assert.equal(result.EMPLOYEE_ARCHIVE_ENCRYPTION_KEY, input.EMPLOYEE_ARCHIVE_ENCRYPTION_KEY);
  assert.equal(result.UNRELATED_SECRET, undefined);
  assert.equal(result.RECRUITMENT_MAIL_ENABLED, 'false');
  assert.equal(result.AI_RESUME_PARSING_ENABLED, 'false');
  assert.throws(() => reuseRunningPreviewConfig(input, 'postgres', true));
  assert.throws(() => reuseRunningPreviewConfig(input, 'hrm_preview', false));
  assert.throws(() => reuseRunningPreviewConfig({ ...input, NODE_ENV: 'production' }, 'hrm_preview', true));
});


const workspace = process.platform === 'win32' ? 'C:/work/HRM' : '/work/HRM';
function fixedContainers() {
  const service = (name, env, ports) => ({
    Id: name + '-id',
    State: { Running: true },
    Config: {
      Labels: { 'com.docker.compose.project': 'hrm', 'com.docker.compose.service': name },
      Env: Object.entries(env).map(([key, value]) => key + '=' + value),
    },
    Mounts: [{ Type: 'bind', Destination: '/app', Source: workspace + '/' + name }],
    NetworkSettings: { Ports: ports, Networks: { hrm_internal: {} } },
  });
  return {
    api: service('api', valid(), { '3000/tcp': null }),
    web: service('web', { VITE_PREVIEW_MODE: 'true', VITE_API_BASE_URL: '', VITE_DEV_PROXY_TARGET: 'http://api:3000' },
      { '5173/tcp': [{ HostIp: '127.0.0.1', HostPort: '5173' }] }),
  };
}

test('shared preview source proof requires both current-worktree bind mounts even for stopped services', () => {
  const containers = fixedContainers();
  containers.api.State.Running = false; // bootstrap also allows an existing stopped owned container
  assert.doesNotThrow(() => preview.assertPreviewSources(containers, workspace));
  for (const service of ['api', 'web']) {
    const other = fixedContainers();
    other[service].Mounts[0].Source += '-another-worktree';
    assert.throws(() => preview.assertPreviewSources(other, workspace), /worktree/);
    const unknown = fixedContainers();
    unknown[service].Mounts[0].Type = 'volume';
    assert.throws(() => preview.assertPreviewSources(unknown, workspace), /worktree/);
  }
  const unknown = fixedContainers();
  unknown.web.Mounts = [];
  assert.throws(() => preview.assertPreviewSources(unknown, workspace), /worktree/);
});

test('Docker Desktop mount paths normalize only to the exact Windows workspace', () => {
  if (process.platform !== 'win32') return;
  const containers = fixedContainers();
  containers.api.Mounts[0].Source = '/run/desktop/mnt/host/c/work/HRM/api';
  containers.web.Mounts[0].Source = '/host_mnt/c/work/hrm/web';
  assert.doesNotThrow(() => preview.assertPreviewSources(containers, workspace));
  containers.web.Mounts[0].Source = '/host_mnt/c/work/hrm-other/web';
  assert.throws(() => preview.assertPreviewSources(containers, workspace), /worktree/);
});

test('fixed fixture origin is tied to the owner Web proxy and fixed isolated API', () => {
  assert.doesNotThrow(() => preview.assertFixedPreviewTarget(fixedContainers(), workspace, 'http://localhost:5173'));
  for (const origin of ['http://localhost:5174', 'https://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:5173/', undefined]) {
    assert.throws(() => preview.assertFixedPreviewTarget(fixedContainers(), workspace, origin), /5173/);
  }
  const mutations = [
    c => c.web.NetworkSettings.Ports['5173/tcp'][0].HostPort = '5174',
    c => c.web.NetworkSettings.Ports['5173/tcp'][0].HostIp = '0.0.0.0',
    c => c.web.Config.Env.push('VITE_DEV_PROXY_TARGET=http://payrollverifyapi:3000'),
    c => c.api.NetworkSettings.Ports['3000/tcp'] = [{ HostIp: '127.0.0.1', HostPort: '3000' }],
    c => c.api.NetworkSettings.Networks.hrm_external = {},
    c => c.api.Config.Env.push('HRM_PREVIEW_NAMESPACE=other'),
    c => c.api.Config.Env.push('DINGTALK_NOTIFICATION_ENABLED=true'),
    c => c.api.State.Running = false,
  ];
  for (const mutate of mutations) {
    const containers = fixedContainers();
    mutate(containers);
    assert.throws(() => preview.assertFixedPreviewTarget(containers, workspace, 'http://localhost:5173'));
  }
});

test('only explicit registered local origins are accepted; a fixed fixture rejects 5174 before any lock or Docker inspection', () => {
  assert.equal(preview.resolvePreviewOrigin(), 'http://localhost:5173');
  assert.equal(preview.resolvePreviewOrigin('http://localhost:5174'), 'http://localhost:5174');
  for (const origin of ['http://localhost:5186', 'http://127.0.0.1:5173', 'https://example.com', 'http://localhost:5173/']) {
    assert.throws(() => preview.resolvePreviewOrigin(origin), /local-only/);
  }
  assert.throws(() => preview.acquireFixedPreviewFixture('missing-workspace', 'http://localhost:5174'), /5173/);
});

test('alternate port discovery excludes fixed fixtures and pairs grants with the right API', () => {
  const base = 'http://localhost:5173', other = 'http://localhost:5174';
  const verify = 'hrm-payroll-verify-payrollverifyapi-1';
  const scope = preview.previewSpecScope(other);
  for (const file of ['archive-maintenance-markers', 'payroll-deductions', 'ia-alignment', 'ledgers-workbench']) {
    assert.equal(scope.testMatch.test('/tmp/' + file + '.spec.ts'), false);
  }
  for (const file of ['module-permissions', 'hr-dingtalk-binding', 'cycle-termination-real', 'payroll-october-reconciliation']) {
    assert.equal(scope.testMatch.test('/tmp/' + file + '.spec.ts'), true);
  }
  assert.equal(preview.previewSpecScope(base).testIgnore.test('/tmp/archive-maintenance-markers.spec.ts'), false);
  assert.equal(preview.previewSpecScope(base).testIgnore.test('/tmp/module-permissions.spec.ts'), true);
  assert.doesNotThrow(() => preview.assertGrantsTarget(base, undefined));
  assert.doesNotThrow(() => preview.assertGrantsTarget(other, verify));
  assert.throws(() => preview.assertGrantsTarget(other, undefined));
  assert.throws(() => preview.assertGrantsTarget(base, verify));
});

test('preview start lock is shared by different worktrees and released after success or failure', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'hrm-preview-lock-test-'));
  try {
    const first = join(temp, 'first'), second = join(temp, 'second');
    const git = (cwd, args) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    git(temp, ['init', first]);
    git(first, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture']);
    git(first, ['worktree', 'add', '--detach', second]);
    assert.equal(preview.previewLockPath(first), preview.previewLockPath(second));
    const release = preview.acquirePreviewLock(first);
    try {
      assert.throws(() => preview.acquirePreviewLock(second), /locked/);
    } finally { release(); }
    preview.acquirePreviewLock(second)();
    await assert.rejects(preview.withPreviewLock(first, async () => {
      assert.throws(() => preview.acquirePreviewLock(second), /locked/);
      throw new Error('fixture failure');
    }), /fixture failure/);
    preview.acquirePreviewLock(second)();
  } finally {
    // Removes only the exact temporary directory created by this test.
    assert.ok(resolve(temp).startsWith(resolve(tmpdir(), 'hrm-preview-lock-test-')));
    rmSync(temp, { recursive: true, force: true });
  }
});
