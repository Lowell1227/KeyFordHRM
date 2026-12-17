import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { RolesGuard } from '@/common/guards/roles.guard';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { AuthUser } from '@/common/types/auth.types';
import { PersonnelReferenceDataService } from './personnel-reference-data.service';
import { PersonnelReferenceDataGuard } from './personnel-reference-data.guard';
import { PersonnelReferenceDataController } from './personnel-reference-data.controller';
import {
  CreatePersonnelReferenceDataDto,
  PersonnelReferenceDataQueryDto,
  PersonnelReferenceDataKind,
  UpdatePersonnelReferenceDataDto,
} from './personnel-reference-data.dto';

const id = '11111111-1111-4111-8111-111111111111';
const actor = (sysRole = 'employee', hrCapabilities: string[] = ['personnel_reference_edit']) =>
  ({ id, name: 'Synthetic operator', deptId: null, isAssessorOnly: false, canViewAll: false, sysRole, hrCapabilities, authVersion: 0, loginMode: 'formal', status: 'active', accountType: 'employee', accountAccessState: 'enabled' }) as AuthUser;
const transform = <T>(dto: new () => T, input: object) =>
  plainToInstance(dto, input, { enableImplicitConversion: true });

describe('recruitment education read-only HTTP scope', () => {
  let app: INestApplication;
  const rows = [
    { id, kind: 'education', name: 'Synthetic active degree', isActive: true },
    { id: '22222222-2222-4222-8222-222222222222', kind: 'education', name: 'Synthetic old degree', isActive: false },
  ];
  const db = { personnelReferenceData: { findMany: jest.fn(async ({ where }) => rows.filter(row =>
    row.kind === where.kind && (where.isActive === undefined || row.isActive === where.isActive))) },
    $transaction: jest.fn() };
  const users = {
    operator: actor('employee', ['recruitment_edit']),
    hrOperator: actor('hr_user', ['recruitment_edit']),
    viewer: actor('employee', ['recruitment_view']),
    reviewer: actor('hr_user', ['employee_archive_review', 'recruitment_edit']),
    editor: actor('hr_user', ['employee_archive_edit', 'recruitment_edit']),
    hr: actor('employee', ['personnel_reference_edit']), admin: actor('employee', ['personnel_reference_edit']),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [PersonnelReferenceDataController], providers: [
      { provide: PersonnelReferenceDataService, useValue: new PersonnelReferenceDataService(db as never) },
      { provide: APP_GUARD, useClass: RolesGuard },
    ] }).compile();
    app = module.createNestApplication();
    app.use((req, _res, next) => { req.user = users[req.headers['x-test-actor'] as string]; next(); });
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
  });
  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => { await app?.close(); });

  it.each(['operator', 'hrOperator'])('%s can read only enabled education even when requesting inactive values', async user => {
    for (const query of ['', '?includeInactive=false', '?includeInactive=true']) {
      const result = await request(app.getHttpServer()).get('/personnel-reference-data/education' + query)
        .set('x-test-actor', user).expect(200);
      expect(result.body).toEqual([rows[0]]);
      expect(db.personnelReferenceData.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: { kind: 'education', isActive: true },
      }));
    }
  });
  it.each(['operator', 'hrOperator'])('%s cannot read other dictionaries or create/update education', async user => {
    for (const kind of Object.values(PersonnelReferenceDataKind).filter(kind => kind !== 'education')) {
      await request(app.getHttpServer()).get('/personnel-reference-data/' + kind).set('x-test-actor', user).expect(403);
    }
    await request(app.getHttpServer()).post('/personnel-reference-data/education')
      .set('x-test-actor', user).send({ name: 'Synthetic new degree' }).expect(403);
    await request(app.getHttpServer()).patch('/personnel-reference-data/education/' + id)
      .set('x-test-actor', user).send({ isActive: false }).expect(403);
    expect(db.personnelReferenceData.findMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it.each(['reviewer', 'editor', 'hr', 'admin'])('preserves %s access to inactive education', async user => {
    const result = await request(app.getHttpServer()).get('/personnel-reference-data/education?includeInactive=true')
      .set('x-test-actor', user).expect(200);
    expect(result.body).toEqual(rows);
    expect(db.personnelReferenceData.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { kind: 'education' } }));
  });
  it('does not grant education to recruitment viewing alone', async () => {
    await request(app.getHttpServer()).get('/personnel-reference-data/education').set('x-test-actor', 'viewer').expect(403);
    expect(db.personnelReferenceData.findMany).not.toHaveBeenCalled();
  });
});

describe('personnel reference data validation', () => {
  it.each(['', '  ', '甲'.repeat(101), null, 123, true])(
    'rejects invalid create name %p',
    async (name) => {
      expect(
        (
          await validate(
            transform(CreatePersonnelReferenceDataDto, { name }) as object,
          )
        ).map((error) => error.property),
      ).toContain('name');
    },
  );
  it('trims names and accepts the 100 character boundary', async () => {
    const input = transform(CreatePersonnelReferenceDataDto, {
      name: `  ${'甲'.repeat(100)}  `,
    });
    expect(input.name).toBe('甲'.repeat(100));
    expect(await validate(input)).toEqual([]);
  });
  it.each(['', ' ', '甲'.repeat(101), null, 123])(
    'rejects invalid update name %p',
    async (name) => {
      expect(
        (
          await validate(transform(UpdatePersonnelReferenceDataDto, { name }))
        ).map((error) => error.property),
      ).toContain('name');
    },
  );
  it.each(['false', 'true', 0, 1, null])(
    'rejects non-boolean status %p despite implicit conversion',
    async (isActive) => {
      expect(
        (
          await validate(
            transform(UpdatePersonnelReferenceDataDto, { isActive }),
          )
        ).map((error) => error.property),
      ).toContain('isActive');
    },
  );
  it.each([true, false])('accepts actual JSON boolean %p', async (isActive) => {
    const input = transform(UpdatePersonnelReferenceDataDto, { isActive });
    expect(input.isActive).toBe(isActive);
    expect(await validate(input)).toEqual([]);
  });
  it.each(['true', 'false'])('strictly parses query %s', async (value) => {
    const input = transform(PersonnelReferenceDataQueryDto, {
      includeInactive: value,
    });
    expect(input.includeInactive).toBe(value === 'true');
    expect(await validate(input)).toEqual([]);
  });
  it.each(['invalid', '1', '0', '', null, ['true', 'false']])(
    'rejects malformed query %p',
    async (value) => {
      expect(
        (
          await validate(
            transform(PersonnelReferenceDataQueryDto, {
              includeInactive: value,
            }),
          )
        ).map((error) => error.property),
      ).toContain('includeInactive');
    },
  );
});

describe('personnel reference data scope in guard and service', () => {
  const permissions = [
    ['hr', [], false, false, false],
    ['employee', ['personnel_reference_edit'], true, true, true],
    ['system_admin', [], false, false, false],
    ['hr_user', ['employee_archive_edit'], true, true, false],
    ['hr_user', ['employee_archive_review'], true, true, false],
    ['hr_user', ['organization_edit'], false, true, false],
    ['hr_user', [], false, false, false],
    [
      'employee',
      ['employee_archive_edit', 'employee_archive_review', 'organization_edit'],
      true,
      true,
      false,
    ],
  ] as const;
  it.each(permissions)(
    'checks %s %j for each kind and action',
    async (role, capabilities, workRead, jobRead, write) => {
      const user = actor(role, [...capabilities]);
      const guard = new PersonnelReferenceDataGuard();
      for (const [kind, readable] of [
        ['work_location', workRead],
        ['job_family', jobRead],
        ['job_grade', workRead],
        ['education', workRead],
        ['marital_status', workRead],
        ['political_status', workRead],
        ['household_type', workRead],
        ['contact_relation', workRead],
        ['bank_name', workRead],
        ['contract_name', workRead],
      ] as const) {
        const service = new PersonnelReferenceDataService({
          personnelReferenceData: { findMany: async () => [] },
          $transaction: async (run: any) =>
            run({
              user: { findUnique: async () => ({ ...user, status: 'active', archivedAt: null, deletedAt: null, accountType: 'employee', accountAccessState: 'enabled', authVersion: 0 }) },
              $queryRaw: async () => [
                { id, kind, name: '原名', isActive: true },
              ],
              personnelReferenceData: {
                create: async ({ data }: any) => ({
                  id,
                  ...data,
                  isActive: true,
                }),
                update: async ({ data }: any) => ({
                  id,
                  kind,
                  name: '原名',
                  isActive: true,
                  ...data,
                }),
              },
              auditLog: { create: async () => ({}) },
            }),
        } as any);
        for (const [method, permitted] of [
          ['GET', readable],
          ['POST', write],
          ['PATCH', write],
        ] as const) {
          const context = {
            switchToHttp: () => ({
              getRequest: () => ({ method, params: { kind }, user }),
            }),
          };
          if (permitted) expect(guard.canActivate(context as any)).toBe(true);
          else
            expect(() => guard.canActivate(context as any)).toThrow(
              ForbiddenException,
            );
          const run = async (): Promise<unknown> =>
            method === 'GET'
              ? service.findAll(kind, {}, user)
              : method === 'POST'
                ? service.create(kind, { name: '新名' }, user)
                : service.update(kind, id, { isActive: false }, user);
          if (permitted)
            await expect(Promise.resolve().then(run)).resolves.toBeDefined();
          else
            await expect(Promise.resolve().then(run)).rejects.toThrow(
              ForbiddenException,
            );
        }
      }
    },
  );
});

describe('personnel reference data writes', () => {
  const before = { id, kind: 'work_location', name: '原名', isActive: true };
  let rows: any[];
  let audits: any[];
  let service: PersonnelReferenceDataService;
  let failAudit: boolean;
  let failWrite: object | null;
  beforeEach(() => {
    rows = [];
    audits = [];
    failAudit = false;
    failWrite = null;
    service = new PersonnelReferenceDataService({
      personnelReferenceData: {
        findMany: async ({ where }: any) =>
          rows.filter(
            (row) =>
              row.kind === where.kind &&
              (where.isActive === undefined || row.isActive === where.isActive),
          ),
      },
      $transaction: async (run: any) => {
        const draftRows = rows.map((row) => ({ ...row }));
        const draftAudits = [...audits];
        const result = await run({
          user: { findUnique: async () => ({ ...actor(), status: 'active', archivedAt: null, deletedAt: null, accountType: 'employee', accountAccessState: 'enabled', authVersion: 0 }) },
          $queryRaw: async (
            _query: TemplateStringsArray,
            queryId: string,
            queryKind: string,
          ) =>
            draftRows.filter(
              (row) => row.id === queryId && row.kind === queryKind,
            ),
          personnelReferenceData: {
            create: async ({ data }: any) => {
              if (failWrite) throw failWrite;
              const row = { id, isActive: true, ...data };
              draftRows.push(row);
              return row;
            },
            update: async ({ where, data }: any) => {
              if (failWrite) throw failWrite;
              const index = draftRows.findIndex((row) => row.id === where.id);
              draftRows[index] = { ...draftRows[index], ...data };
              return draftRows[index];
            },
          },
          auditLog: {
            create: async ({ data }: any) => {
              if (failAudit) throw new Error('audit unavailable');
              draftAudits.push(data);
            },
          },
        });
        rows = draftRows;
        audits = draftAudits;
        return result;
      },
    } as any);
  });
  it('creates a trimmed name with a transactional audit', async () => {
    expect(
      await service.create('work_location', { name: '  新地点  ' }, actor()),
    ).toMatchObject({
      id,
      kind: 'work_location',
      name: '新地点',
      isActive: true,
    });
    expect(audits).toEqual([
      expect.objectContaining({
        userId: id,
        action: 'create_personnel_reference_data',
        entityType: 'personnel_reference_data',
        entityId: id,
        newValue: { kind: 'work_location', name: '新地点', isActive: true },
      }),
    ]);
  });
  it.each([
    ['job_grade', 30], ['education', 50], ['marital_status', 30],
    ['political_status', 50], ['household_type', 50], ['contact_relation', 50],
    ['bank_name', 100], ['contract_name', 100],
  ])('enforces the writable field length for %s', async (kind: string, limit: number) => {
    const name = 'A'.repeat(limit);
    await expect(service.create(kind, { name: ` ${name} ` }, actor())).resolves.toMatchObject({ kind, name });
    await expect(service.create(kind, { name: `${name}X` }, actor())).rejects.toThrow(BadRequestException);
    await expect(service.update(kind, id, { name: `${name}X` }, actor())).rejects.toThrow(BadRequestException);
    await expect(service.update(kind, id, { isActive: false }, actor())).resolves.toMatchObject({ name, isActive: false });
    expect(await service.findAll(kind, {}, actor())).toEqual([]);
    expect(await service.findAll(kind, { includeInactive: true }, actor())).toHaveLength(1);
  });
  it.each(['employment_type', 'contract_type', 'sys_role', '__proto__', 'constructor'])('rejects non-directory kind %s', async kind => {
    await expect(service.findAll(kind, {}, actor())).rejects.toThrow(BadRequestException);
    expect(rows).toEqual([]);
  });
  it.each(['19900000000', '+86 199-0000-0000', '008619900000000', '000000000000000',
    '000000000000000000', '00000000000000000X', '00000000000000000x'])
    ('rejects identifier-shaped directory names without echoing the input (case %#)', async name => {
      rows = [{ ...before, kind: 'political_status' }];
      for (const operation of [
        () => service.create('political_status', { name }, actor()),
        () => service.update('political_status', id, { name }, actor()),
      ]) {
        let caught: unknown;
        try { await operation(); } catch (error) { caught = error; }
        expect(caught).toBeInstanceOf(BadRequestException);
        const response = (caught as BadRequestException).getResponse();
        expect(response).toMatchObject({ data: { fieldErrors: { name: expect.any(String) } } });
        expect(JSON.stringify(response)).not.toContain(name);
      }
      expect(rows).toEqual([{ ...before, kind: 'political_status' }]);
      expect(audits).toEqual([]);
    });
  it('updates the requested kind and records before and after snapshots', async () => {
    rows = [before];
    expect(
      await service.update(
        'work_location',
        id,
        { name: '  新名  ', isActive: false },
        actor(),
      ),
    ).toMatchObject({ name: '新名', isActive: false });
    expect(audits[0]).toMatchObject({
      action: 'update_personnel_reference_data',
      oldValue: { kind: 'work_location', name: '原名', isActive: true },
      newValue: { kind: 'work_location', name: '新名', isActive: false },
    });
    expect(await service.findAll('work_location', {}, actor())).toEqual([]);
    expect(
      await service.findAll(
        'work_location',
        { includeInactive: true },
        actor(),
      ),
    ).toHaveLength(1);
    expect(
      await service.findAll('job_family', { includeInactive: true }, actor()),
    ).toEqual([]);
  });
  it('rejects absent IDs and IDs belonging to another kind without auditing', async () => {
    await expect(
      service.update('work_location', id, { name: '新名' }, actor()),
    ).rejects.toThrow(NotFoundException);
    rows = [before];
    await expect(
      service.update('job_family', id, { name: '新名' }, actor()),
    ).rejects.toThrow(NotFoundException);
    expect(rows).toEqual([before]);
    expect(audits).toEqual([]);
  });
  it('maps unique constraint conflicts into 409', async () => {
    failWrite = { code: 'P2002' };
    await expect(
      service.create('work_location', { name: '重复' }, actor()),
    ).rejects.toThrow(ConflictException);
    rows = [before];
    await expect(
      service.update('work_location', id, { name: '重复' }, actor()),
    ).rejects.toThrow(ConflictException);
    expect(audits).toEqual([]);
  });
  it('rolls back both creates and updates when audit persistence fails', async () => {
    failAudit = true;
    await expect(
      service.create('work_location', { name: '新名' }, actor()),
    ).rejects.toThrow('audit unavailable');
    expect(rows).toEqual([]);
    rows = [before];
    await expect(
      service.update('work_location', id, { isActive: false }, actor()),
    ).rejects.toThrow('audit unavailable');
    expect(rows).toEqual([before]);
    expect(audits).toEqual([]);
  });
  it('validates kind and direct service inputs before database access', async () => {
    await expect(service.findAll('unknown', {}, actor())).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.findAll(
        'work_location',
        { includeInactive: 'false' } as any,
        actor(),
      ),
    ).rejects.toThrow(BadRequestException);
    for (const name of ['', ' ', '甲'.repeat(101), null, 42]) {
      await expect(
        service.create('work_location', { name } as any, actor()),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.update('work_location', id, { name } as any, actor()),
      ).rejects.toThrow(BadRequestException);
    }
    for (const isActive of ['false', 0, null])
      await expect(
        service.update('work_location', id, { isActive } as any, actor()),
      ).rejects.toThrow(BadRequestException);
    await expect(
      service.update('work_location', 'bad-id', { name: '新名' }, actor()),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.update('work_location', id, {}, actor()),
    ).rejects.toThrow(BadRequestException);
    expect(rows).toEqual([]);
    expect(audits).toEqual([]);
  });
});
