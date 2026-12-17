import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { EmployeeDingtalkBindingController } from './employee-dingtalk-binding.controller';
import { EmployeeDingtalkBindingService } from './employee-dingtalk-binding.service';

describe('employee DingTalk binding request boundary', () => {
  let app: INestApplication;
  const id = '00000000-0000-4000-a000-000000000002';
  const actor: any = { id: '00000000-0000-4000-a000-000000000001', loginMode: 'formal', authVersion: 4 };
  const service = { preview: jest.fn(async () => ({ proof: 'opaque', simulation: true })), confirm: jest.fn(async () => ({ state: 'enabled', version: 3 })) };
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [EmployeeDingtalkBindingController],
      providers: [{ provide: EmployeeDingtalkBindingService, useValue: service }] }).compile();
    app = module.createNestApplication({ logger: false });
    app.use((req, _res, next) => { req.user = actor; next(); });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(() => jest.clearAllMocks());
  it('passes only lookup version/mobile with authenticated operator', async () => {
    await request(app.getHttpServer()).post(`/users/${id}/dingtalk-binding/preview`).send({ version: 2, mobile: '10000000001' }).expect(201);
    expect(service.preview).toHaveBeenCalledWith(id, { version: 2, mobile: '10000000001' }, actor);
  });
  it.each(['externalUserId', 'externalUnionId', 'name', 'operatorId', 'status', 'simulation'])('rejects client %s rather than binding an arbitrary supplied identity', async field => {
    await request(app.getHttpServer()).post(`/users/${id}/dingtalk-binding/preview`).send({ version: 2, [field]: 'forged' }).expect(400);
    expect(service.preview).not.toHaveBeenCalled();
  });
  it('requires true confirmation and never accepts client identity details', async () => {
    await request(app.getHttpServer()).post(`/users/${id}/dingtalk-binding/confirm`).send({ proof: 'opaque', confirmed: false }).expect(400);
    await request(app.getHttpServer()).post(`/users/${id}/dingtalk-binding/confirm`).send({ proof: 'opaque', confirmed: true, externalUserId: 'forged' }).expect(400);
    expect(service.confirm).not.toHaveBeenCalled();
    await request(app.getHttpServer()).post(`/users/${id}/dingtalk-binding/confirm`).send({ proof: 'opaque', confirmed: true, reason: '已人工核对' }).expect(201);
    expect(service.confirm).toHaveBeenCalledWith(id, { proof: 'opaque', confirmed: true, reason: '已人工核对' }, actor);
  });
});
