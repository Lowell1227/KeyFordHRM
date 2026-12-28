import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import previewGuard from '../api/prisma/preview-guard.cjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const privateFile = resolve(root, '.env.preview.local');
const { offFlags } = previewGuard;
export const validatePreviewConfig = previewGuard.assertPreviewEnvironment;

export function reuseRunningPreviewConfig(running, owner, hasFictionalMarker) {
  validatePreviewConfig(running);
  if (owner !== 'hrm_preview' || hasFictionalMarker !== true) throw new Error('Unverified existing preview ownership');
  const keys = ['HRM_PREVIEW', 'NODE_ENV', 'PORT', 'DATABASE_URL', 'JWT_SECRET', 'JWT_EXPIRES_IN',
    'EMPLOYEE_ARCHIVE_ENCRYPTION_KEY', 'AI_PROVIDER_ENCRYPTION_KEY', 'ENABLE_TEST_QUICK_LOGIN',
    'REDIS_HOST', 'REDIS_PORT', 'REDIS_PASSWORD', 'REDIS_URL', 'MINIO_ENDPOINT', 'MINIO_PORT',
    'MINIO_USE_SSL', 'MINIO_BUCKET', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY',
    'PAYROLL_FORMAL_ENABLED', 'PAYROLL_FORMAL_VALIDATION_ENABLED', ...offFlags];
  return { ...Object.fromEntries(keys.filter(key => typeof running[key] === 'string').map(key => [key, running[key]])),
    DINGTALK_APP_KEY: '', DINGTALK_APP_SECRET: '', DINGTALK_CORP_ID: '', DINGTALK_AGENT_ID: '',
    DINGTALK_BOT_APP_KEY: '', DINGTALK_BOT_APP_SECRET: '', DINGTALK_REDIRECT_URI: 'http://localhost:5173/auth/callback',
    DINGTALK_BOT_PREFLIGHT_CONFIRMED: 'false', RECRUITMENT_MAIL_ENABLED: 'false', AI_RESUME_PARSING_ENABLED: 'false' };
}

export function parseEnv(text) {
  const result = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Z_]+)=(.*)$/.exec(line);
    if (!match) throw new Error('Invalid preview configuration');
    result[match[1]] = match[2];
  }
  return result;
}

function writePrivateConfig(content) {
  const temporary = resolve(root, '.env.preview.next.local');
  writeFileSync(temporary, '', { flag: 'wx', mode: 0o600 });
  try {
    if (process.platform === 'win32') {
      const script = `$ErrorActionPreference='Stop'
$path='${temporary.replaceAll("'", "''")}'
$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=New-Object System.Security.AccessControl.FileSecurity
$acl.SetOwner($sid)
$acl.SetAccessRuleProtection($true,$false)
$rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow')
$acl.SetAccessRule($rule)
[System.IO.File]::SetAccessControl($path,$acl)
$actual=[System.IO.File]::GetAccessControl($path)
$rules=@($actual.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]))
if(-not $actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl') { throw 'Private ACL verification failed' }`;
      const acl = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8' });
      if (acl.status !== 0) throw new Error(`Cannot restrict preview secret file permissions: ${acl.error?.message || acl.stderr.slice(0, 1800)}`);
    } else chmodSync(temporary, 0o600);
    writeFileSync(temporary, content, { mode: 0o600 });
    renameSync(temporary, privateFile);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export function assertDevContainer(container, service) {
  const labels = container?.Config?.Labels ?? {};
  if (labels['com.docker.compose.project'] !== 'hrm' || labels['com.docker.compose.service'] !== service) {
    throw new Error(`Refusing non-development ${service} container`);
  }
}

// Docker Desktop reports Windows bind paths in either host or VM notation.
function normalizeMountPath(path) {
  if (process.platform !== 'win32') return path.replace(/\/$/, '');
  return path.replaceAll('\\', '/')
    .replace(/^\/(?:run\/desktop\/mnt\/host|host_mnt)\/([a-z])\//i, '$1:/')
    .replace(/\/$/, '').toLowerCase();
}

export function assertPreviewSource(container, service, workspace) {
  assertDevContainer(container, service);
  const source = container.Mounts?.filter(item => item.Destination === '/app') ?? [];
  const expected = normalizeMountPath(resolve(workspace, service));
  if (source.length !== 1 || source[0].Type !== 'bind' || typeof source[0].Source !== 'string'
      || normalizeMountPath(source[0].Source) !== expected) {
    throw new Error(`Shared preview ${service} belongs to a different or unverified worktree; refusing to replace it`);
  }
}

export function assertPreviewSources(containers, workspace) {
  for (const service of ['api', 'web']) assertPreviewSource(containers[service], service, workspace);
}

export function resolvePreviewOrigin(value = 'http://localhost:5173') {
  if (!['http://localhost:5173', 'http://localhost:5174'].includes(value)) {
    throw new Error('Preview verification requires an explicitly supported local-only URL');
  }
  return value;
}

// A different browser origin cannot redirect a fixture's docker exec. Limit
// discovery on the alternate stack to suites that support independent fixtures.
export function previewSpecScope(origin) {
  if (resolvePreviewOrigin(origin) === 'http://localhost:5173') {
    return { testIgnore: /[\\/](?:hr-dingtalk-binding|module-permissions|onboarding-regular-date|resignation-two-dates|payroll-october-reconciliation)\.spec\.ts$/ };
  }
  return { testMatch: /[\\/](?:hr-dingtalk-binding|module-permissions|onboarding-regular-date|resignation-two-dates|cycle-termination-real|payroll-grants|payroll-october-(?:monthly|reconciliation|role-entry))\.spec\.ts$/ };
}

export function assertGrantsTarget(origin, container = 'hrm-api-1') {
  const expected = resolvePreviewOrigin(origin) === 'http://localhost:5173'
    ? 'hrm-api-1' : 'hrm-payroll-verify-payrollverifyapi-1';
  if (container !== expected) throw new Error('PAYROLL_VERIFY_CONTAINER must match the selected grants preview');
}

export function assertFixedPreviewOrigin(baseURL) {
  if (baseURL !== 'http://localhost:5173') {
    throw new Error('This fixed fixture uses hrm-api-1; select http://localhost:5173 from its owning worktree');
  }
}

// These fixtures access the fixed container directly. Prove the browser connects
// to that same API, rather than merely checking that the URL uses a loopback port.
export function assertFixedPreviewTarget(containers, workspace, baseURL) {
  assertFixedPreviewOrigin(baseURL);
  assertPreviewSources(containers, workspace);
  const { api, web } = containers;
  if (!api.State?.Running || !web.State?.Running) throw new Error('Both owned preview services must be running');
  const bindings = web.NetworkSettings?.Ports?.['5173/tcp'] ?? [];
  const apiNetworks = Object.keys(api.NetworkSettings?.Networks ?? {});
  const webEnv = containerEnv(web);
  if (bindings.length !== 1 || bindings[0].HostIp !== '127.0.0.1' || bindings[0].HostPort !== '5173'
      || apiNetworks.length !== 1 || apiNetworks[0] !== 'hrm_internal'
      || !web.NetworkSettings?.Networks?.hrm_internal
      || Object.values(api.NetworkSettings?.Ports ?? {}).some(ports => ports?.length)
      || webEnv.VITE_PREVIEW_MODE !== 'true' || webEnv.VITE_API_BASE_URL !== ''
      || webEnv.VITE_DEV_PROXY_TARGET !== 'http://api:3000') {
    throw new Error('Refusing a fixed fixture with an unverified preview network or Web proxy');
  }
  try {
    const env = containerEnv(api);
    validatePreviewConfig(env);
    if (env.HRM_PREVIEW_NAMESPACE) throw new Error('Wrong preview namespace');
  } catch {
    // URL parsing errors may include credentials.
    throw new Error('Refusing a non-isolated fixed preview environment');
  }
}

export function previewLockPath(workspace) {
  const result = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: workspace, encoding: 'utf8', timeout: 10000,
  });
  if (result.status !== 0 || !result.stdout?.trim()) throw new Error('Cannot resolve the shared Git directory for preview locking');
  return resolve(realpathSync(result.stdout.trim()), 'hrm-preview-start.lock.local');
}

export function acquirePreviewLock(workspace) {
  const lock = previewLockPath(workspace);
  let descriptor;
  try {
    descriptor = openSync(lock, 'wx', 0o600);
  } catch {
    throw new Error('Shared preview is locked. Wait for the owning run; inspect a stale lock before removing it.');
  }
  const owner = JSON.stringify({ pid: process.pid, workspace, startedAt: new Date().toISOString() });
  try {
    writeFileSync(descriptor, owner);
  } catch (error) {
    closeSync(descriptor);
    unlinkSync(lock);
    throw error;
  }
  return () => {
    closeSync(descriptor);
    if (existsSync(lock) && readFileSync(lock, 'utf8') === owner) unlinkSync(lock);
  };
}

export async function withPreviewLock(workspace, operation) {
  const release = acquirePreviewLock(workspace);
  try { return await operation(); }
  finally { release(); }
}

function docker(args, input) {
  const result = spawnSync('docker', args, { cwd: root, input, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    // SQL and environment values may contain secrets. Do not echo command input/output.
    throw new Error(`Docker ${args[0]} failed; inspect the local service safely before retrying`);
  }
  return result.stdout.trim();
}
const inspect = (name) => JSON.parse(docker(['inspect', name]))[0];
const containerEnv = (container) => Object.fromEntries(container.Config.Env.map((line) => {
  const index = line.indexOf('=');
  return [line.slice(0, index), line.slice(index + 1)];
}));
const productionIds = () => docker(['ps', '-aq', '--filter', 'label=com.docker.compose.project=kayford-deploy']).split(/\r?\n/).sort().join(',');
const hex = () => randomBytes(32).toString('hex');

export function inspectFixedPreview(workspace, baseURL) {
  // Refuse a mismatched selected URL before even inspecting Docker.
  assertFixedPreviewOrigin(baseURL);
  const containers = { api: inspect('hrm-api-1'), web: inspect('hrm-web-1') };
  assertFixedPreviewTarget(containers, workspace, baseURL);
  return { apiId: containers.api.Id, webId: containers.web.Id };
}

export function acquireFixedPreviewFixture(workspace, baseURL) {
  assertFixedPreviewOrigin(baseURL);
  const release = acquirePreviewLock(workspace);
  try {
    const initial = inspectFixedPreview(workspace, baseURL);
    return {
      release,
      assertCurrent() {
        const current = inspectFixedPreview(workspace, baseURL);
        if (current.apiId !== initial.apiId || current.webId !== initial.webId) {
          throw new Error('Fixed preview services changed during verification; refusing to use stale fixture data');
        }
        return current;
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

function previewApiImageWithPdfTools(image) {
  const available = docker(['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
    '--entrypoint', 'sh', image, '-c', 'if command -v qpdf >/dev/null && command -v prlimit >/dev/null; then echo yes; else echo no; fi']).trim();
  if (available === 'yes') return image;
  if (available !== 'no' || !/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('Cannot verify preview PDF tools');
  const config = JSON.parse(docker(['image', 'inspect', image]))[0].Config;
  const user = config.User || 'root';
  if (!/^[a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)?$/.test(user)) throw new Error('Cannot preserve preview API image user');
  const digest = image.slice(7, 19);
  const base = 'hrm-preview-api-pdf-base:' + digest;
  const target = 'hrm-preview-api-pdf:' + digest;
  if (!docker(['image', 'ls', '--quiet', target]).trim()) {
    docker(['image', 'tag', image, base]);
    docker(['build', '--pull=false', '-t', target, '-'], [
      'FROM ' + base, 'USER root',
      'RUN apt-get update -y && apt-get install -y --no-install-recommends qpdf util-linux && rm -rf /var/lib/apt/lists/*',
      'USER ' + user, '',
    ].join('\n'));
  }
  docker(['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
    '--entrypoint', 'sh', target, '-c', 'qpdf --version && prlimit --version']);
  return target;
}

// The entrypoint and recruitment wrapper both hold the shared lock for this operation.
export async function startPreviewUnderLock() {
  const before = productionIds();
  const containers = Object.fromEntries(['api', 'web', 'postgres', 'redis', 'minio'].map((service) => {
    const item = inspect(`hrm-${service}-1`);
    assertDevContainer(item, service);
    return [service, item];
  }));
  assertPreviewSources(containers, root);
  const network = JSON.parse(docker(['network', 'inspect', 'hrm_internal']))[0];
  if (!network.Internal) throw new Error('Preview backend requires an internal-only network');
  const pgEnv = containerEnv(containers.postgres);
  const minioEnv = containerEnv(containers.minio);
  const oldApiEnv = containerEnv(containers.api);
  const sql = (query) => docker(['exec', '-i', 'hrm-postgres-1', 'psql', '-U', pgEnv.POSTGRES_USER, '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], query);
  const databaseOwner = sql("SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='hrm_preview';");
  let env;
  if (existsSync(privateFile)) {
    env = parseEnv(readFileSync(privateFile, 'utf8'));
    validatePreviewConfig(env);
  } else {
    if (databaseOwner && process.argv.includes('--reuse-verified-preview')) {
      const marker = docker(['exec', '-i', 'hrm-postgres-1', 'psql', '-U', pgEnv.POSTGRES_USER,
        '-d', 'hrm_preview', '-At', '-v', 'ON_ERROR_STOP=1'],
      "SELECT EXISTS(SELECT 1 FROM system_configs WHERE key='local_preview_fixture_v1' AND value->>'fictional'='true');");
      env = reuseRunningPreviewConfig(oldApiEnv, databaseOwner, marker === 't');
    } else {
    if (databaseOwner || sql("SELECT rolname FROM pg_roles WHERE rolname='hrm_preview';")) {
      throw new Error('Existing preview database/role has no local ownership configuration; refusing to adopt it');
    }
    const redisPassword = oldApiEnv.REDIS_PASSWORD ?? '';
    env = {
      HRM_PREVIEW: 'true', NODE_ENV: 'development', PORT: '3000',
      DATABASE_URL: `postgresql://hrm_preview:${hex()}@postgres:5432/hrm_preview`,
      JWT_SECRET: hex(), JWT_EXPIRES_IN: '8h', EMPLOYEE_ARCHIVE_ENCRYPTION_KEY: hex(), AI_PROVIDER_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      ENABLE_TEST_QUICK_LOGIN: 'true',
      REDIS_HOST: 'redis', REDIS_PORT: '6379', REDIS_PASSWORD: redisPassword,
      REDIS_URL: `redis://:${encodeURIComponent(redisPassword)}@redis:6379/9`,
      MINIO_ENDPOINT: 'minio', MINIO_PORT: '9000', MINIO_USE_SSL: 'false', MINIO_BUCKET: 'hrm-preview',
      MINIO_ACCESS_KEY: minioEnv.MINIO_ROOT_USER, MINIO_SECRET_KEY: minioEnv.MINIO_ROOT_PASSWORD,
      DINGTALK_APP_KEY: '', DINGTALK_APP_SECRET: '', DINGTALK_CORP_ID: '', DINGTALK_AGENT_ID: '',
      DINGTALK_BOT_APP_KEY: '', DINGTALK_BOT_APP_SECRET: '', DINGTALK_BOT_PREFLIGHT_CONFIRMED: 'false',
      DINGTALK_REDIRECT_URI: 'http://localhost:5173/auth/callback', DINGTALK_BOT_HRM_URL: '',
      ...Object.fromEntries(offFlags.map((key) => [key, 'false'])),
    };
    }
  }
  if (databaseOwner && databaseOwner !== 'hrm_preview') throw new Error('Unexpected preview database owner');
  if (!/^[A-Za-z0-9+/]{43}=$/.test(env.AI_PROVIDER_ENCRYPTION_KEY ?? '')) {
    const count = databaseOwner ? docker(['exec', '-i', 'hrm-postgres-1', 'psql', '-U', pgEnv.POSTGRES_USER,
      '-d', 'hrm_preview', '-At', '-v', 'ON_ERROR_STOP=1'], 'SELECT count(*) FROM ai_provider_credentials;') : '0';
    if (count !== '0') throw new Error('Preview AI credentials exist; refusing to replace their master key');
    env.AI_PROVIDER_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  }
  for (const service of ['api', 'web']) {
    const mount = containers[service].Mounts.find((item) => item.Destination === '/app/node_modules' && item.Type === 'volume');
    if (!mount && service === 'web' && process.argv.includes('--reuse-verified-preview')) {
      const web = containers.web;
      const bindings = web.NetworkSettings.Ports?.['5173/tcp'] ?? [];
      if (web.Config.WorkingDir !== '/app' || !web.Config.Cmd?.includes('dev')
        || !bindings.length || bindings.some(binding => binding.HostIp !== '127.0.0.1')) {
        throw new Error('Cannot reuse dependencies from an unverified local preview Web');
      }
      docker(['exec', web.Id, 'test', '-x', '/app/node_modules/.bin/vite']);
      const existingVolumes = docker(['volume', 'ls', '--filter', 'name=^hrm_preview_web_modules$', '--format', '{{.Name}}']);
      if (existingVolumes) {
        const volume = JSON.parse(docker(['volume', 'inspect', 'hrm_preview_web_modules']))[0];
        if (volume.Driver !== 'local' || volume.Options && Object.keys(volume.Options).length
          || volume.Labels?.['hrm.preview.dependencies'] !== 'true') throw new Error('Refusing an unrelated preview dependency volume');
      }
      env.PREVIEW_WEB_MODULES = docker(['volume', 'create', '--label', 'hrm.preview.dependencies=true', 'hrm_preview_web_modules']);
    } else {
      if (!mount) throw new Error(`Missing existing ${service} dependencies volume`);
      env[`PREVIEW_${service.toUpperCase()}_MODULES`] = mount.Name;
    }
    env[`PREVIEW_${service.toUpperCase()}_IMAGE`] = service === 'api'
      ? previewApiImageWithPdfTools(containers.api.Image) : containers[service].Image;
  }
  validatePreviewConfig(env);
  if (Object.values(env).some((value) => typeof value !== 'string' || /[\r\n]/.test(value))) throw new Error('Invalid environment value');
  writePrivateConfig(Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n') + '\n');
  const password = new URL(env.DATABASE_URL).password;
  if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Invalid generated preview database password');
  if (!databaseOwner) {
    if (!sql("SELECT rolname FROM pg_roles WHERE rolname='hrm_preview';")) {
      sql(`CREATE ROLE hrm_preview LOGIN PASSWORD '${password}';`);
    }
    sql('CREATE DATABASE hrm_preview OWNER hrm_preview;');
  }
  console.log('Starting isolated preview API/Web; keeping existing infrastructure and production unchanged.');
  const compose = ['compose', '--env-file', '.env.preview.local', '-f', 'docker-compose.preview.yml', '-p', 'hrm'];
  // Refuse an unexpected ownership change before recreating either service.
  const current = { api: inspect('hrm-api-1'), web: inspect('hrm-web-1') };
  assertPreviewSources(current, root);
  if (current.api.Id !== containers.api.Id || current.web.Id !== containers.web.Id) {
    throw new Error('Shared preview services changed independently during startup; refusing to recreate them');
  }
  docker([...compose, 'up', '-d', '--no-build', '--no-deps', '--force-recreate', 'api']);
  const webBeforeUpdate = inspect('hrm-web-1');
  assertPreviewSource(webBeforeUpdate, 'web', root);
  if (webBeforeUpdate.Id !== containers.web.Id) throw new Error('Shared preview Web changed independently; refusing to recreate it');
  docker([...compose, 'up', '-d', '--no-build', '--no-deps', 'web']);
  assertPreviewSources({ api: inspect('hrm-api-1'), web: inspect('hrm-web-1') }, root);
  const deadline = Date.now() + 240000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://127.0.0.1:5173/api/v1/health', { signal: AbortSignal.timeout(4000) });
      const body = await response.json();
      if (response.ok && (body.status === 'ok' || body.data?.status === 'ok')) { ready = true; break; }
    } catch { /* API compilation and migrations may still be running. */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 3000));
  }
  if (productionIds() !== before) throw new Error('Production container inventory changed during preview setup; investigate before continuing');
  if (!ready) throw new Error('Preview not healthy yet. Check hrm-api-1 logs; production was not restarted.');
  inspectFixedPreview(root, 'http://localhost:5173');
  console.log('Preview ready: http://localhost:5173 (fictional data, local-only). Production container IDs unchanged.');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  withPreviewLock(root, startPreviewUnderLock)
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
