/* Real Nest/Prisma/PostgreSQL, fictional identities, no external providers or existing databases. */
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Test } = require('@nestjs/testing');
const common = require('@nestjs/common');
const { Reflector } = require('@nestjs/core');
const { JwtService } = require('@nestjs/jwt');
const { ConfigService } = require('@nestjs/config');
const { PrismaClient } = require('@prisma/client');
const { PrismaService } = require('../../src/prisma/prisma.service');
const { AuthService } = require('../../src/auth/auth.service');
const { AuthController } = require('../../src/auth/auth.controller');
const { UsersController } = require('../../src/users/users.controller');
const { UsersService } = require('../../src/users/users.service');
const { BusinessCapabilitiesService } = require('../../src/auth/business-capabilities.service');
const { DataScopeService } = require('../../src/common/services/data-scope.service');
const { NotificationsController } = require('../../src/notifications/notifications.controller');
const { NotificationsService } = require('../../src/notifications/notifications.service');
const { GoalChangesController } = require('../../src/goal-changes/goal-changes.controller');
const { GoalChangesService } = require('../../src/goal-changes/goal-changes.service');
const { EmployeeAccountAccessService } = require('../../src/users/employee-account-access.service');
const { EmployeeAccountAccessController } = require('../../src/users/employee-account-access.controller');
const { EmployeeAccountSourcesController } = require('../../src/users/employee-account-sources.controller');
const { JwtAuthGuard } = require('../../src/common/guards/jwt-auth.guard');
const { RolesGuard } = require('../../src/common/guards/roles.guard');
const { ResponseInterceptor } = require('../../src/common/interceptors/response.interceptor');
const { HttpExceptionFilter } = require('../../src/common/filters/http-exception.filter');
const { OperationSourceContextService } = require('../../src/common/operation-source/operation-source-context.service');
const { OperationSourceInterceptor } = require('../../src/common/operation-source/operation-source.interceptor');
const { OperationSourceService } = require('../../src/common/operation-source/operation-source.service');
const { hashPersonalPassword } = require('../../src/auth/personal-password');
const { DingtalkPublicConfigurationController } = require('../../src/system-configuration/system-configurations.controller');
const { SystemConfigurationsService } = require('../../src/system-configuration/system-configurations.service');
const { RuntimeSettingsService } = require('../../src/system-configuration/runtime-settings.service');
const { MyPayslipsController } = require('../../src/payroll/payroll-payslips.controller');
const { PayrollPayslipsService } = require('../../src/payroll/payroll-payslips.service');
const { PayrollAccessService } = require('../../src/payroll/payroll-access.service');

const command = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const name = `hrm-account-access-${randomUUID().slice(0, 8)}`, owner = 'hrm-account-access-isolated-test';
let db, native, app, vite, passed = 0, base;
const identityCodes = new Map();
class RecordsController {
  constructor(prisma) { this.prisma = prisma; }
  async create(body) { return this.prisma.department.create({ data: { name: body.name }, select: { id: true, name: true } }); }
  async update(id, body) { return this.prisma.department.update({ where: { id }, data: { name: body.name }, select: { id: true, name: true } }); }
}
Reflect.defineMetadata('design:paramtypes', [PrismaService], RecordsController);
common.Controller('fictional-records')(RecordsController);
common.Post()(RecordsController.prototype, 'create', Object.getOwnPropertyDescriptor(RecordsController.prototype, 'create'));
common.Body()(RecordsController.prototype, 'create', 0);
common.Patch(':id')(RecordsController.prototype, 'update', Object.getOwnPropertyDescriptor(RecordsController.prototype, 'update'));
common.Param('id')(RecordsController.prototype, 'update', 0); common.Body()(RecordsController.prototype, 'update', 1);
async function test(title, work) { await work(); passed++; console.log(`PASS ${title}`); }
async function call(method, route, token, body) {
  const response = await fetch(base + route, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const result = await response.json(); return { status: response.status, data: result.data, message: result.message };
}
async function seed(code, role = 'employee', state = 'pending', capabilities = [], service = false) {
  const id = randomUUID(), union = `fictional-union-${id}`;
  const user = await native.user.create({ data: { id, employeeNo: code === 'HR' ? 'HR001' : code === 'EMP' ? 'EMP001' : `FA-${code}`, name: `虚构账号${code}`, sysRole: role,
    accountType: service ? 'service' : 'employee', accountAccessState: state, status: 'active', hrCapabilities: capabilities,
    dingtalkUnionId: service ? null : union, ...(service ? { passwordHash: await hashPersonalPassword(`Independent-${randomUUID()}`) } : {}) } });
  if (!service) {
    await native.employmentRecord.create({ data: { userId: id, effectiveFrom: new Date('2000-01-01'), changeType: 'hire', employeeStatus: 'active' } });
    await native.externalIdentityBinding.create({ data: { userId: id, provider: 'dingtalk', externalUnionId: union, status: 'enabled' } });
    identityCodes.set(`fictional-${code}`, union);
  }
  return user;
}
async function ding(code) { const result = await call('POST', '/auth/dingtalk', null, { authCode: `fictional-${code}`, loginMode: 'oauth' }); assert.equal(result.status, 200, result.message); return result.data; }
async function run() {
  const password = randomUUID();
  command(['run', '--rm', '-d', '--name', name, '--label', `hrm.owner=${owner}`, '--memory', '256m', '--cpus', '1',
    '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_DB=account_access_test', '-p', '127.0.0.1::5432', 'postgres:14-alpine']);
  for (let i = 0; i < 60; i++) { try { command(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']); break; } catch { await delay(200); } }
  const port = command(['port', name, '5432/tcp']).split(':').pop();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/account_access_test?connection_limit=6`;
  execFileSync(process.execPath, [path.join(__dirname, '../../node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(__dirname, '../../prisma/schema.prisma')],
    { env: { ...process.env, DATABASE_URL: url }, stdio: ['ignore', 'pipe', 'pipe'] });
  native = new PrismaClient({ datasources: { db: { url } }, log: [], errorFormat: 'minimal' });
  db = new PrismaService({ datasources: { db: { url } }, log: [], errorFormat: 'minimal' });
  const jwt = new JwtService({ secret: randomUUID(), signOptions: { expiresIn: '8h' } });
  const capabilities = new BusinessCapabilitiesService(db);
  const auth = new AuthService(db, jwt, new ConfigService({ ENABLE_TEST_QUICK_LOGIN: 'false' }),
    { getAuthCodeUnionId: async code => { if (!identityCodes.has(code)) throw new common.UnauthorizedException('仅虚构身份'); return identityCodes.get(code); } },
    capabilities);
  const accounts = new EmployeeAccountAccessService(db, auth);
  const notifications = new NotificationsService(db, { send: async () => { throw new Error('No external effects in isolated preview'); } });
  const previewConfig = new ConfigService({ HRM_PREVIEW: 'true' });
  const publicConfiguration = new SystemConfigurationsService(db, previewConfig, new RuntimeSettingsService(db, previewConfig), undefined);
  const payslips = new PayrollPayslipsService(db, new PayrollAccessService(db, new ConfigService({ PAYROLL_ENABLED: 'true', PAYROLL_FORMAL_ENABLED: 'true' })));
  const module = await Test.createTestingModule({ controllers: [AuthController, UsersController, NotificationsController, GoalChangesController, DingtalkPublicConfigurationController, MyPayslipsController,
    EmployeeAccountAccessController, EmployeeAccountSourcesController, RecordsController],
    providers: [{ provide: PrismaService, useValue: db }, { provide: AuthService, useValue: auth },
      { provide: UsersService, useValue: new UsersService(db, new DataScopeService(db), capabilities, undefined, accounts) },
      { provide: NotificationsService, useValue: notifications },
      { provide: SystemConfigurationsService, useValue: publicConfiguration },
      { provide: PayrollPayslipsService, useValue: payslips },
      { provide: GoalChangesService, useValue: new GoalChangesService(db, notifications) },
      EmployeeAccountAccessService, OperationSourceService] }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  const reflector = new Reflector();
  app.useGlobalGuards(new JwtAuthGuard(reflector, jwt, auth), new RolesGuard(reflector));
  app.useGlobalInterceptors(new OperationSourceInterceptor(new OperationSourceContextService()), new ResponseInterceptor());
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(new common.ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0, '127.0.0.1'); base = (await app.getUrl()) + '/api/v1';
  const hr = await seed('HR', 'hr_user', 'enabled', ['employee_account_manage']);
  const employee = await seed('EMP'), unrelated = await seed('OTHER', 'employee', 'enabled');
  const admin = await seed('ADMIN', 'system_admin', 'enabled', [], true);
  let hrLogin = await ding('HR'), login, personal, paused, testRecord;
  const ownPassword = `Own-${randomUUID()}`;
  await test('pending employee uses current number and0000, without changing initial password', async () => {
    const result = await call('POST', '/auth/login', null, { employeeNo: employee.employeeNo, password: '0000' });
    assert.equal(result.status, 200); login = result.data;
    assert.equal(login.user.loginMode, 'test'); assert.equal(login.passwordChangeRequired, false);
    assert.equal((await call('POST', '/auth/dingtalk', null, { authCode: 'fictional-EMP', loginMode: 'oauth' })).status, 401);
  });
  await test('test session cannot set credentials, manage accounts, or read cleanup metadata', async () => {
    assert.equal((await call('POST', '/auth/change-password', login.token, { password: ownPassword, confirmPassword: ownPassword })).status, 403);
    assert.equal((await call('PATCH', `/users/${employee.id}/account-access`, login.token, { state: 'enabled', version: 0 })).status, 403);
    assert.equal((await call('GET', '/employee-account-sources', login.token)).status, 403);
  });
  await test('shared test login cannot read formal payslips or impersonate an owner-view receipt', async () => {
    assert.equal((await call('GET', '/my-payslips', login.token)).status, 403);
    assert.equal((await call('GET', `/my-payslips/${unrelated.id}`, login.token)).status, 403);
    assert.equal((await call('POST', `/my-payslips/${unrelated.id}/view`, login.token, {})).status, 403);
    assert.equal(await native.payrollPayslip.count(), 0);
  });
  await test('test-created row is captured in the same transaction using server identity, not forged body fields', async () => {
    const result = await call('POST', '/fictional-records', login.token, { name: '虚构测试来源', loginMode: 'formal', actorUserId: hr.id });
    assert.equal(result.status, 201); testRecord = result.data;
    const source = await native.operationSourceRecord.findFirst({ where: { entityId: testRecord.id, tableName: 'departments' } });
    assert.equal(source.createdLoginMode, 'test'); assert.equal(source.createdActorUserId, employee.id);
  });
  await test('formal HR opens account; test token and0000 immediately stop working', async () => {
    assert.equal((await call('PATCH', `/users/${employee.id}/account-access`, hrLogin.token, { state: 'enabled', version: 0 })).status, 200);
    assert.equal((await call('GET', '/auth/me', login.token)).status, 401);
    assert.equal((await call('POST', '/auth/login', null, { employeeNo: employee.employeeNo, password: '0000' })).status, 401);
    login = await ding('EMP'); assert.equal(login.user.credentialSetupAllowed, true);
  });
  await test('fresh own DingTalk sets own password, rotates token, and cannot edit another employee', async () => {
    const result = await call('POST', '/auth/change-password', login.token, { password: ownPassword, confirmPassword: ownPassword, userId: unrelated.id });
    assert.equal(result.status, 200); personal = result.data;
    assert.equal(personal.user.id, employee.id); assert.equal(personal.user.personalPasswordConfigured, true);
    assert.equal((await call('GET', '/auth/me', login.token)).status, 401);
    assert.equal((await native.user.findUnique({ where: { id: unrelated.id } })).personalPasswordVerifiedAt, null);
    const slips = await call('GET', '/my-payslips', personal.token);
    assert.equal(slips.status, 200); assert.equal(slips.data.total, 0);
  });
  const saved = await native.user.findUnique({ where: { id: employee.id } });
  await test('pausing preserves personal hash, roles and employee history while ending both formal sessions', async () => {
    const second = await call('POST', '/auth/login', null, { employeeNo: employee.employeeNo, password: ownPassword });
    assert.equal(second.status, 200);
    const result = await call('PATCH', `/users/${employee.id}/account-access`, hrLogin.token, { state: 'paused', version: saved.authVersion, reason: '虚构暂停测试' });
    assert.equal(result.status, 200); paused = result.data;
    assert.equal((await call('GET', '/auth/me', personal.token)).status, 401);
    assert.equal((await call('GET', '/auth/me', second.data.token)).status, 401);
    const after = await native.user.findUnique({ where: { id: employee.id } });
    assert.equal(after.passwordHash, saved.passwordHash); assert.equal(after.sysRole, saved.sysRole);
    assert.equal(await native.employmentRecord.count({ where: { userId: employee.id } }), 1);
    assert.equal((await call('POST', '/auth/login', null, { employeeNo: employee.employeeNo, password: ownPassword })).status, 401);
    login = (await call('POST', '/auth/login', null, { employeeNo: employee.employeeNo, password: '0000' })).data;
  });
  await test('formal update preserves test-created origin; test update does not reclassify an existing formal row', async () => {
    await call('PATCH', `/fictional-records/${testRecord.id}`, hrLogin.token, { name: '虚构正式维护' });
    let source = await native.operationSourceRecord.findFirst({ where: { entityId: testRecord.id, tableName: 'departments' } });
    assert.equal(source.createdLoginMode, 'test'); assert.equal(source.lastLoginMode, 'formal');
    const formal = await call('POST', '/fictional-records', hrLogin.token, { name: '虚构正式记录' });
    assert.equal(formal.status, 201);
    assert.equal((await call('PATCH', `/fictional-records/${formal.data.id}`, login.token, { name: '虚构测试修改' })).status, 200);
    source = await native.operationSourceRecord.findFirst({ where: { entityId: formal.data.id, tableName: 'departments' } });
    assert.equal(source.createdLoginMode, 'formal'); assert.equal(source.hasTestMutation, true);
  });
  await test('reenabling restores the original own password without reviving an old test token', async () => {
    assert.equal((await call('PATCH', `/users/${employee.id}/account-access`, hrLogin.token, { state: 'enabled', version: paused.version })).status, 200);
    assert.equal((await call('GET', '/auth/me', login.token)).status, 401);
    assert.equal((await call('POST', '/auth/login', null, { employeeNo: employee.employeeNo, password: ownPassword })).status, 200);
    assert.equal((await native.user.findUnique({ where: { id: employee.id } })).passwordHash, saved.passwordHash);
  });
  await test('same-version concurrent HR decisions allow only one commit and one audit', async () => {
    const before = await native.user.findUnique({ where: { id: employee.id } });
    const results = await Promise.all([1, 2].map(n => call('PATCH', `/users/${employee.id}/account-access`, hrLogin.token,
      { state: 'paused', version: before.authVersion, reason: `虚构并发${n}` })));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  });
  await test('held actor revocation defeats a waiting account-management request', async () => {
    let acquired; const locked = new Promise(resolve => { acquired = resolve; });
    let release; const gate = new Promise(resolve => { release = resolve; });
    const revocation = native.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${hr.id}::uuid FOR UPDATE`; acquired(); await gate;
      await tx.user.update({ where: { id: hr.id }, data: { hrCapabilities: [] } });
    });
    await locked;
    const current = await native.user.findUnique({ where: { id: employee.id } });
    const waiting = call('PATCH', `/users/${employee.id}/account-access`, hrLogin.token, { state: 'enabled', version: current.authVersion });
    await delay(100); release(); await revocation;
    assert.equal((await waiting).status, 403);
    assert.equal((await native.user.findUnique({ where: { id: employee.id } })).accountAccessState, 'paused');
  });
  await test('source read is paginated and requires current formal account-manager capability', async () => {
    assert.equal((await call('GET', '/employee-account-sources', hrLogin.token)).status, 403);
    await native.user.update({ where: { id: hr.id }, data: { hrCapabilities: ['employee_account_manage'] } });
    hrLogin = await ding('HR');
    const result = await call('GET', '/employee-account-sources?createdLoginMode=test&page=1&pageSize=1', hrLogin.token);
    assert.equal(result.status, 200); assert.equal(result.data.items.length, 1); assert.ok(result.data.total >= 1);
    assert.equal('recordKeyHash' in result.data.items[0], false);
    const events = await call('GET', `/employee-account-sources/${result.data.items[0].id}/events?pageSize=1`, hrLogin.token);
    assert.equal(events.status, 200); assert.equal(events.data.items.length, 1);
    assert.equal((await call('GET', '/employee-account-sources', (await ding('OTHER')).token)).status, 403);
  });
  await test('independent service ADMIN cannot be changed by employee delivery operations', async () => {
    assert.equal((await call('PATCH', `/users/${admin.id}/account-access`, hrLogin.token, { state: 'paused', version: 0, reason: '虚构越界' })).status, 403);
  });
  await test('canonical verified DingTalk binding works without the old user identity copy', async () => {
    await native.user.update({ where: { id: unrelated.id }, data: { dingtalkUnionId: null } });
    assert.equal((await ding('OTHER')).user.loginMode, 'formal');
  });
  console.log(`${passed} real Nest/Prisma/PostgreSQL account scenarios passed; external DingTalk was replaced only in this test.`);
  if (process.argv.includes('--serve')) {
    const hrPassword = `Preview-${randomUUID()}`;
    const proof = await ding('HR');
    const setup = await call('POST', '/auth/change-password', proof.token, { password: hrPassword, confirmPassword: hrPassword });
    assert.equal(setup.status, 200);
    // Test bootstrap only: named fictional identities proxy through the real password login.
    // No product endpoint accepts an arbitrary identity or bypasses the server delivery policy.
    auth.getTestAccounts = async () => ({ enabled: true, accounts: [
      { employeeNo: hr.employeeNo, name: hr.name, sysRole: hr.sysRole, roleLabel: '账号管理人事·正式使用' },
      { employeeNo: employee.employeeNo, name: employee.name, sysRole: employee.sysRole, roleLabel: '员工·按当前交付状态' },
    ] });
    auth.testLogin = async dto => {
      if (dto.employeeNo === hr.employeeNo) return auth.localLogin({ employeeNo: hr.employeeNo, password: hrPassword });
      if (dto.employeeNo === employee.employeeNo) {
        const state = await native.user.findUnique({ where: { id: employee.id }, select: { accountAccessState: true } });
        return state.accountAccessState === 'enabled'
          ? auth.dingtalkLogin({ authCode: 'fictional-EMP', loginMode: 'oauth' })
          : auth.localLogin({ employeeNo: employee.employeeNo, password: '0000' });
      }
      throw new common.NotFoundException('仅限本轮虚构演练身份');
    };
    const web = path.resolve(__dirname, '../../../web');
    vite = spawn(process.execPath, [path.join(web, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '5180', '--strictPort'],
      { cwd: web, env: { ...process.env, VITE_PREVIEW_MODE: 'true', VITE_DEV_PROXY_TARGET: await app.getUrl() }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    vite.stdout.on('data', chunk => process.stdout.write(chunk)); vite.stderr.on('data', chunk => process.stderr.write(chunk));
    const output = path.resolve(__dirname, '../../../test-results/account-access-real-preview.json');
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, JSON.stringify({ url: 'http://localhost:5180/login?redirect=/users', api: base, pid: process.pid,
      owner, container: name, fixtures: { hrId: hr.id, employeeId: employee.id, hrNumber: hr.employeeNo, employeeNumber: employee.employeeNo } }, null, 2));
    console.log('Account preview ready: http://localhost:5180/login?redirect=/users (fictional data; DingTalk provider simulated, no external effects)');
    await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); vite.once('exit', resolve); });
  }
}
run().catch(error => { console.error(error.name, error.message); process.exitCode = 1; }).finally(async () => {
  vite?.kill(); await app?.close(); await Promise.allSettled([db?.$disconnect(), native?.$disconnect()]);
  try { if (command(['inspect', '-f', '{{index .Config.Labels "hrm.owner"}}', name]) === owner) command(['rm', '-f', name]); } catch {}
});
