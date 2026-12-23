import { ForbiddenException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PayrollMonthlyController } from './payroll-monthly.controller';
import { PayrollMonthlyService } from './payroll-monthly.service';

describe('monthly payroll HTTP boundary', () => {
  let app: INestApplication;
  const subjectId = '11111111-1111-4111-8111-111111111111', actor = { id: '22222222-2222-4222-8222-222222222222' };
  const service = { companies: jest.fn(), board: jest.fn(), roster: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [PayrollMonthlyController], providers: [{ provide: PayrollMonthlyService, useValue: service }] }).compile();
    app = module.createNestApplication(); app.setGlobalPrefix('api/v1');
    app.use((req: any, _res: unknown, next: () => void) => { req.user = actor; next(); }); await app.init();
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(() => { service.board.mockReset().mockResolvedValue({ month: '2026-10' }); service.roster.mockReset().mockResolvedValue({ total: 21 }); });
  it('uses the authenticated actor, a validated month and no-store private responses', async () => {
    const result = await request(app.getHttpServer()).get('/api/v1/payroll/monthly').query({ subjectId, month: '2026-10' }).expect(200);
    expect(result.headers['cache-control']).toBe('no-store, private');
    expect(service.board).toHaveBeenCalledWith({ subjectId, month: '2026-10' }, actor);
  });
  it.each([{ subjectId: 'invalid', month: '2026-10' }, { subjectId, month: '2026-13' }, { subjectId, month: '2026-10', actorId: subjectId }])('rejects invalid or injected scope %p', async query => {
    await request(app.getHttpServer()).get('/api/v1/payroll/monthly').query(query).expect(400);
    expect(service.board).not.toHaveBeenCalled();
  });
  it('limits company counts to the authenticated actor and a single validated month', async () => {
    const path = '/api/v1/payroll/monthly/companies';
    service.companies.mockResolvedValue({ month: '2026-10', companies: [] });
    const result = await request(app.getHttpServer()).get(path).query({ month: '2026-10' }).expect(200);
    expect(result.headers['cache-control']).toBe('no-store, private');
    expect(service.companies).toHaveBeenCalledWith({ month: '2026-10' }, actor);
    for (const query of [{}, { subjectId, month: '2026-10' }, { month: '2026-13' }, { actorId: subjectId, month: '2026-10' }]) {
      await request(app.getHttpServer()).get(path).query(query).expect(400);
    }
    expect(service.companies).toHaveBeenCalledTimes(1);
  });
  it('coerces only the declared bounded pagination fields', async () => {
    await request(app.getHttpServer()).get('/api/v1/payroll/monthly/roster').query({ subjectId, month: '2026-10', page: 2, pageSize: 100, status: 'conflict' }).expect(200);
    expect(service.roster).toHaveBeenCalledWith({ subjectId, month: '2026-10', page: 2, pageSize: 100, status: 'conflict' }, actor);
    service.roster.mockClear();
    for (const invalid of [{ page: 0 }, { pageSize: 101 }, { page: 1.2 }, { status: 'all' }, { allCompanies: true }]) {
      await request(app.getHttpServer()).get('/api/v1/payroll/monthly/roster').query({ subjectId, month: '2026-10', ...invalid }).expect(400);
    }
    expect(service.roster).not.toHaveBeenCalled();
  });
  it('preserves explicit permission refusal instead of an empty board', async () => {
    service.board.mockRejectedValueOnce(new ForbiddenException('No subject grant'));
    await request(app.getHttpServer()).get('/api/v1/payroll/monthly').query({ subjectId, month: '2026-10' }).expect(403);
  });
});
