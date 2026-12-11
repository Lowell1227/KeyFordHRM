'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { task, month, roles, seedGapsFixture } = require('./payroll-readiness-gaps.fixture.cjs');

const ownedName = 'hrm_payroll_gaps_20261211';
const ownedBucket = 'hrm-payroll-gaps-20261211';
const safeServices = new Set(['127.0.0.1', 'localhost', '[::1]']);
const API_ROOT = path.resolve(__dirname, '../..');
const disabled = ['PAYROLL_FORMAL_ENABLED', 'DINGTALK_NOTIFICATION_ENABLED', 'DINGTALK_INTERVIEW_CALENDAR_ENABLED',
  'DINGTALK_BOT_STREAM_ENABLED', 'DINGTALK_ATTENDANCE_SYNC_ENABLED', 'ARCHIVE_ASSISTANT_PILOT_ENABLED', 'AI_RESUME_PARSING_ENABLED'];

function assertGapsEnvironment(env) {
  const db = new URL(env.DATABASE_URL);
  const redis = new URL(env.REDIS_URL);
  const internal = (hostname, service) => hostname === service || safeServices.has(hostname);
  assert.ok(env.NODE_ENV === 'development' && env.HRM_PREVIEW === 'true' && env.PAYROLL_ENABLED === 'true'
    && env.ENABLE_TEST_QUICK_LOGIN === 'true' && disabled.every(key => env[key] === 'false'), 'isolated feature flags required');
  assert.ok(db.protocol === 'postgresql:' && internal(db.hostname, 'postgres') && db.port === '5432'
    && db.pathname === '/' + ownedName && db.username === ownedName && !db.search && !db.hash, 'dedicated PostgreSQL URL required');
  assert.ok(redis.protocol === 'redis:' && internal(redis.hostname, 'redis') && redis.port === '6379'
    && redis.pathname === '/13' && !redis.search && !redis.hash, 'dedicated Redis DB required');
  assert.ok(internal(env.MINIO_ENDPOINT, 'minio') && env.MINIO_PORT === '9000' && env.MINIO_USE_SSL === 'false'
    && env.MINIO_BUCKET === ownedBucket, 'dedicated object storage setting required');
  assert.ok([env.JWT_SECRET, env.EMPLOYEE_ARCHIVE_ENCRYPTION_KEY].every(value => /^[a-f0-9]{64}$/i.test(value ?? '')), 'isolated signing and encryption configuration required');
  const blocksCredential = key => /^(?:DINGTALK_.*(?:SECRET|APP_KEY|CORP_ID|AGENT_ID|ACCESS_TOKEN)|(?:OPENAI|ANTHROPIC|DEEPSEEK|DASHSCOPE|GEMINI|AI_PROVIDER)_.*(?:API_KEY|BASE_URL)|(?:SMTP|IMAP|RESEND)_.*(?:PASSWORD|TOKEN|API_KEY))$/i.test(key);
  assert.ok(!Object.entries(env).some(([key, value]) => blocksCredential(key) && value), 'external integration credentials forbidden');
  const host = env.GAPS_API_BIND ?? '127.0.0.1';
  assert.ok(['127.0.0.1', '0.0.0.0'].includes(host), 'unsupported preview bind host');
  const port = Number(env.GAPS_API_PORT ?? '3000');
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535, 'unsupported preview port');
  if (env.GAPS_MANIFEST_FILE) assert.ok(path.isAbsolute(env.GAPS_MANIFEST_FILE)
    && env.GAPS_MANIFEST_FILE.endsWith('.local'), 'manifest needs explicit absolute .local path');
  return { host, port };
}

async function writePrivateManifest(file, fixture, auth) {
  if (!file) return;
  const logins = await Promise.all(Object.entries(roles).map(async ([role, employeeNo]) => {
    const { token, expiresIn } = await auth.testLogin({ employeeNo });
    assert.ok(typeof token === 'string' && token.length > 20, 'controlled manifest login missing');
    return [role, { employeeNo, token, expiresIn }];
  }));
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify({ ...fixture, logins: Object.fromEntries(logins) }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function main() {
  let stage = 'environment', app, db;
  try {
    const { host, port } = assertGapsEnvironment(process.env);
    process.chdir(API_ROOT);
    require('reflect-metadata');
    require('ts-node').register({ project: path.join(API_ROOT, 'tsconfig.json'), transpileOnly: true });
    require('tsconfig-paths').register({ baseUrl: API_ROOT, paths: { '@/*': ['src/*'] } });
    const load = (file, symbol) => require(path.join(API_ROOT, 'src', file))[symbol];
    const { Test } = require('@nestjs/testing');
    const { SchedulerRegistry } = require('@nestjs/schedule');
    const { Controller, Get, ForbiddenException, Logger, ValidationPipe, Req } = require('@nestjs/common');
    Logger.overrideLogger(false);
    const Public = load('common/decorators/public.decorator', 'Public');
    const PrismaService = load('prisma/prisma.service', 'PrismaService');
    const AuthService = load('auth/auth.service', 'AuthService');
    const PayrollAccessService = load('payroll/payroll-access.service', 'PayrollAccessService');
    const RuntimeSettingsService = load('system-configuration/runtime-settings.service', 'RuntimeSettingsService');
    const PayrollSourcesService = load('payroll/payroll-sources.service', 'PayrollSourcesService');
    const PayrollAttendanceWindowService = load('payroll/payroll-attendance-window.service', 'PayrollAttendanceWindowService');
    const PayrollAttendanceWindowWorker = load('payroll/payroll-attendance-window.worker', 'PayrollAttendanceWindowWorker');
    const PayrollDataService = load('payroll/payroll-data.service', 'PayrollDataService');
    const PayrollBatchesService = load('payroll/payroll-batches.service', 'PayrollBatchesService');
    const PayrollParameterReleasesService = load('payroll/payroll-parameter-releases.service', 'PayrollParameterReleasesService');
    const externalDenied = async () => {
      throw new ForbiddenException('该隔离服务禁止外部访问');
    };
    const disabledDingtalk = Object.freeze({
      getIdentitySnapshot: () => Object.freeze({}),
      clearTokenCache() {},
      getAccessToken: externalDenied,
      getAuthCodeUnionId: externalDenied,
      fetchUserDetail: externalDenied,
      fetchDepartments: externalDenied,
      fetchUsersByDepartment: externalDenied,
      sendWorkNotification: externalDenied,
      sendAttendanceMakeupNotification: externalDenied,
    });
    const DingtalkService = load('dingtalk/dingtalk.service', 'DingtalkService');
    const DingtalkAttendanceService = load('dingtalk/dingtalk-attendance.service', 'DingtalkAttendanceService');
    const { MESSAGE_PUSH_PROVIDER, StubPushProvider } = require(path.join(API_ROOT, 'src/notifications/message-push.provider'));
    const AppModule = load('app.module', 'AppModule');
    // ConfigModule can load a local .env while importing AppModule.
    assertGapsEnvironment(process.env);
    assert.ok(process.env.MINIO_ACCESS_KEY && process.env.MINIO_SECRET_KEY, 'dedicated MinIO access configuration required');
    let fixture;
    class FixtureController {
      identity() { return { task, database: ownedName, domain: 'validation', month, companyCount: fixture.subjects.length }; }
      privateFixture(request) {
        if (request.user?.id !== fixture.actorIds.hr) throw new ForbiddenException();
        return fixture;
      }
    }
    Controller('__payroll-gaps')(FixtureController);
    Get('identity')(FixtureController.prototype, 'identity', Object.getOwnPropertyDescriptor(FixtureController.prototype, 'identity'));
    Public()(FixtureController.prototype, 'identity', Object.getOwnPropertyDescriptor(FixtureController.prototype, 'identity'));
    Get('fixture')(FixtureController.prototype, 'privateFixture', Object.getOwnPropertyDescriptor(FixtureController.prototype, 'privateFixture'));
    Req()(FixtureController.prototype, 'privateFixture', 0);
    class DedicatedPayrollAccess extends PayrollAccessService {
      async assertDomain(tx, purpose) {
        if (purpose !== 'trial' && purpose !== 'validation') return super.assertDomain(tx, purpose);
        assertGapsEnvironment(process.env);
        const marker = await tx.systemConfig.findUnique({ where: { key: 'local_preview_fixture_v1' } });
        if (!this.enabled() || marker?.value?.task !== task || marker.value.fictional !== true) {
          throw new ForbiddenException('该数据库缺少本轮专属虚构资料标记');
        }
        return 'validation';
      }
    }
    stage = 'database-identity';
    db = new PrismaService({ log: [], errorFormat: 'minimal' });
    await db.$connect();
    const [identity] = await db.$queryRaw`SELECT current_database() AS db, current_user AS role`;
    assert.ok(identity?.db === ownedName && identity.role === ownedName, 'unexpected database identity');

    stage = 'nest-module';
    const module = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [FixtureController],
    })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(PayrollAccessService).useFactory({
        factory: (client, settings) => new DedicatedPayrollAccess(client, settings),
        inject: [PrismaService, RuntimeSettingsService],
      })
      .overrideProvider(DingtalkService).useValue(disabledDingtalk)
      .overrideProvider(DingtalkAttendanceService).useValue(Object.freeze({ readRange: externalDenied }))
      .overrideProvider(MESSAGE_PUSH_PROVIDER).useClass(StubPushProvider)
      .compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    app.useGlobalInterceptors(new (load('common/interceptors/response.interceptor', 'ResponseInterceptor'))());
    app.useGlobalFilters(new (load('common/filters/http-exception.filter', 'HttpExceptionFilter'))());
    app.enableCors({ origin: ['http://localhost:5186', 'http://127.0.0.1:5186'], credentials: true });
    app.use((request, response, next) => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || request.path.startsWith('/api/v1/payroll/')
        || (request.method === 'POST' && ['/api/v1/auth/login', '/api/v1/auth/test-login'].includes(request.path))) {
        return next();
      }
      return response.status(403).json({ code: 4030, message: '该预览仅开放薪酬演练写入' });
    });
    app.enableShutdownHooks();
    stage = 'fixtures';
    fixture = await seedGapsFixture(db, { data: app.get(PayrollDataService), releases: app.get(PayrollParameterReleasesService),
      batches: app.get(PayrollBatchesService), windows: app.get(PayrollAttendanceWindowService), sources: app.get(PayrollSourcesService),
      worker: app.get(PayrollAttendanceWindowWorker) }, load);
    stage = 'application-init';
    await app.init();
    assert.ok(app.get(SchedulerRegistry).getCronJobs().size > 0, 'payroll cron registration missing');
    stage = 'manifest';
    await writePrivateManifest(process.env.GAPS_MANIFEST_FILE, fixture, app.get(AuthService));
    stage = 'listen';
    await app.listen(port, host);
    process.stdout.write(JSON.stringify({ ready: true, companies: fixture.subjects.length, employees: fixture.subjects.flatMap(row => row.employees).length,
      api: `http://127.0.0.1:${port}/api/v1/__payroll-gaps/identity` }) + '\n');
  } catch (error) {
    process.stderr.write(`Payroll gaps preview stopped at ${stage} (details withheld).\n`);
    const frame = error instanceof Error ? error.stack?.split('\n').find(line => /payroll-readiness-gaps[^:]*\.cjs:\d+/.test(line)) : '';
    if (frame) process.stderr.write(frame.trim() + '\n');
    if (app) await app.close();
    else if (db) await db.$disconnect();
    process.exitCode = 1;
  }
}

if (require.main === module) void main();
module.exports = { assertGapsEnvironment };
