import 'reflect-metadata';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import type { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { RecruitmentDemandsController } from './recruitment-demands.controller';
import { RecruitmentDemandsService } from './recruitment-demands.service';
import { RecruitmentDemandApplicationsService } from './recruitment-demand-applications.service';
import { TalentRecruitmentService } from './talent-recruitment.service';
import { TalentRecruitmentController } from './talent-recruitment.controller';
import { RecruitmentPostingsController } from './recruitment-postings.controller';
import { RecruitmentPostingsService } from './recruitment-postings.service';

describe('local recruitment demands: isolated HTTP and PostgreSQL', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let db: PrismaService, other: PrismaService, app: INestApplication;
  let service: RecruitmentDemandsService;
  let editor: AuthUser, secondEditor: AuthUser, reviewer: AuthUser, selfReviewer: AuthUser, reader: AuthUser, hiringConfirmer: AuthUser;
  let departmentId: string, positionId: string;
  const identities = new Map<string, AuthUser>();
  const gateway = { status: () => ({ configured: false, missing: ['fictional_missing_source'], readOnly: true as const }),
    listIds: jest.fn(), readInstance: jest.fn(), verifyForSubmission: jest.fn() };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:14-alpine').withDatabase('hrm_local_demands_owned_test').withStartupTimeout(60000).start();
    const databaseUrl = container.getConnectionUri(), url = new URL(databaseUrl);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/hrm_local_demands_owned_test') throw new Error('Owned loopback database required');
    try {
      execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
        cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe', timeout: 90000,
      });
    } catch { throw new Error('Owned local demand migration failed'); }
    db = new PrismaService({ datasources: { db: { url: databaseUrl } } });
    other = new PrismaService({ datasources: { db: { url: databaseUrl } } });
    await db.$connect(); await other.$connect();
    const accounts = await Promise.all([
      ['Synthetic local operator', ['recruitment_edit']], ['Synthetic second local operator', ['recruitment_edit']],
      ['Synthetic independent demand reviewer', ['recruitment_demand_review']],
      ['Synthetic dual-capability operator', ['recruitment_edit', 'recruitment_demand_review']],
      ['Synthetic local demand viewer', ['recruitment_view']],
      ['Synthetic narrow hiring confirmer', ['talent_hiring_confirm']],
    ].map(([name, hrCapabilities]) => db.user.create({ data: { accountAccessState: 'enabled', name: name as string, sysRole: 'employee', status: 'active', hrCapabilities: hrCapabilities as string[] } })));
    [editor, secondEditor, reviewer, selfReviewer, reader, hiringConfirmer] = accounts.map(account => ({ id: account.id, name: account.name, sysRole: account.sysRole,
      hrCapabilities: account.hrCapabilities, deptId: null, isAssessorOnly: false, canViewAll: false, loginMode: 'formal' as const, authVersion: 0 }));
    for (const actor of [editor, secondEditor, reviewer, selfReviewer, reader, hiringConfirmer]) identities.set(actor.id, actor);
    departmentId = (await db.department.create({ data: { name: 'Synthetic local department' } })).id;
    positionId = (await db.position.create({ data: { code: 'LOCAL-SYN', name: 'Synthetic local position' } })).id;
    service = new RecruitmentDemandsService(db, gateway);
    const module = await Test.createTestingModule({ controllers: [RecruitmentDemandsController, TalentRecruitmentController, RecruitmentPostingsController], providers: [
      { provide: RecruitmentDemandsService, useValue: service }, { provide: RecruitmentDemandApplicationsService, useValue: new RecruitmentDemandApplicationsService(db) },
      { provide: TalentRecruitmentService, useValue: new TalentRecruitmentService(db, service) },
      { provide: RecruitmentPostingsService, useValue: new RecruitmentPostingsService(db, service) },
    ] }).compile();
    app = module.createNestApplication({ logger: false });
    app.use((req, _res, next) => { req.user = identities.get(req.headers['x-test-user']); next(); });
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
  }, 150000);

  afterAll(async () => {
    try { await app?.close(); await other?.$disconnect(); await db?.$disconnect(); } finally { await container?.stop(); }
  }, 30000);

  function payload(changes = {}) { return { requestId: randomUUID(), deptId: departmentId, positionId, headcount: 2, reason: 'Synthetic local business justification', ...changes }; }
  const api = (actor: AuthUser) => ({
    create: (body: object) => request(app.getHttpServer()).post('/recruitment-demands/local').set('x-test-user', actor.id).send(body),
    update: (id: string, body: object) => request(app.getHttpServer()).patch(`/recruitment-demands/${id}/local`).set('x-test-user', actor.id).send(body),
    act: (id: string, body: object) => request(app.getHttpServer()).post(`/recruitment-demands/${id}/local-actions`).set('x-test-user', actor.id).send(body),
    get: (path: string) => request(app.getHttpServer()).get(`/recruitment-demands${path}`).set('x-test-user', actor.id),
  });

  async function approvedLocal(actor = editor, fields = {}) {
    const draft = (await api(actor).create(payload(fields)).expect(201)).body;
    const submitted = (await api(actor).act(draft.id, { expectedRevision: draft.revision, action: 'submit' }).expect(201)).body;
    return (await api(reviewer).act(draft.id, { expectedRevision: submitted.revision, action: 'approve' }).expect(201)).body;
  }
  async function applicationFixture() {
    const candidate = await db.talentCandidate.create({ data: { name: 'Synthetic native demand candidate', phone: `test-${randomUUID().slice(0, 12)}`,
      sourceChannel: 'referral', createdById: editor.id } });
    const recruitment = new TalentRecruitmentService(db, service);
    const application = await recruitment.create(candidate.id, { positionName: 'Synthetic local position', deptId: departmentId }, editor);
    return { recruitment, application };
  }

  const rename = (actor: AuthUser, id: string, body: object) => request(app.getHttpServer())
    .patch(`/recruitment-demands/${id}/name`).set('x-test-user', actor.id).send(body);

  it('combines one approved capacity while preserving old applications, intakes, and approval evidence', async () => {
    const targetPosition = await db.position.create({ data: { code: 'LOCAL-CONSOL', name: 'Synthetic main position' } });
    const source = await approvedLocal(editor, { headcount: 1 });
    const target = await approvedLocal(editor, { positionId: targetPosition.id, headcount: 1 });
    const { recruitment, application } = await applicationFixture();
    const sourceApp = await recruitment.update(application.id, { expectedRevision: application.revision, intentDemandId: source.id,
      positionName: 'Synthetic local position', deptId: departmentId, intentChangeReason: 'Fixture linked to the original demand' }, editor);
    const mainApp = await recruitment.create(application.candidateId, { positionName: targetPosition.name, deptId: departmentId }, editor);
    let current = await recruitment.act(mainApp.id, { action: 'submit_hiring', expectedRevision: mainApp.revision, note: 'Fictional hiring decision',
      recruitmentDemandId: target.id, expectedDemandRevision: target.revision }, editor);
    current = await recruitment.act(mainApp.id, { action: 'approve_hiring', expectedRevision: current.revision }, hiringConfirmer);
    await recruitment.act(mainApp.id, { action: 'accept_offer', expectedRevision: current.revision }, editor);
    const arrived = await db.talentApplication.update({ where: { id: mainApp.id }, data: { stage: 'hired' } });
    const receipts = await Promise.all([source.id, target.id].map(demandId => db.recruitmentIntake.create({ data: {
      transport: 'manual', state: 'pending_review', createdById: editor.id, ownerId: editor.id, demandId,
    } })));
    const preview = (await api(editor).get(`/${source.id}/merge-preview?targetId=${target.id}`).expect(200)).body;
    expect(preview).toMatchObject({ approvedHeadcount: 1, occupiedCount: 1, hiredCount: 1, remainingCount: 0,
      source: { formalPositionName: 'Synthetic local position' }, target: { formalPositionName: 'Synthetic main position' } });
    await api(reader).get(`/${source.id}/merge-preview?targetId=${target.id}`).expect(403);
    const merge = (actor: AuthUser, data: object) => request(app.getHttpServer())
      .post(`/recruitment-demands/${source.id}/merge`).set('x-test-user', actor.id).send(data);
    const body = { targetId: target.id, sourceRevision: source.revision, targetRevision: target.revision, occupiedCount: 1, reason: 'Same fictional headcount' };
    await merge(reader, body).expect(403);
    await merge(editor, { ...body, occupiedCount: 0 }).expect(409);
    await merge(editor, body).expect(201);
    const summary = (await api(editor).get(`/${target.id}`).expect(200)).body;
    expect(summary).toMatchObject({ approvedHeadcount: 1, hiredCount: 1, remainingCount: 0, mergedSourceId: source.id });
    expect((await api(editor).get(`/${target.id}/progress`).expect(200)).body).toMatchObject({
      applications: { screening: 1, hired: 1 }, intakes: { pending_review: 2 },
    });
    expect((await api(editor).get(`/${target.id}/applications`).expect(200)).body.items.map(row => row.id)).toEqual(expect.arrayContaining([sourceApp.id, mainApp.id]));
    expect((await api(editor).get(`?keyword=${source.id}`).expect(200)).body.items.map(row => row.id)).toEqual([target.id]);
    expect((await api(editor).get(`?recordScope=merged&keyword=${source.id}`).expect(200)).body.items.map(row => row.id)).toEqual([source.id]);
    expect(await db.talentApplication.findUniqueOrThrow({ where: { id: mainApp.id } })).toEqual(arrived);
    expect(await db.recruitmentIntake.findMany({ where: { id: { in: receipts.map(row => row.id) } }, orderBy: { id: 'asc' } }))
      .toEqual([...receipts].sort((a, b) => a.id.localeCompare(b.id)));
    const prior = (await api(editor).get(`/${source.id}`).expect(200)).body;
    expect(prior).toMatchObject({ mergedIntoId: target.id, positionId, approvedAt: source.approvedAt });
    const options = (await api(editor).get(`/options?applicationId=${sourceApp.id}&keyword=${source.id}`).expect(200)).body.items;
    expect(options).toEqual([expect.objectContaining({ id: source.id, usable: true, hiredCount: 1, remainingCount: 0 })]);
    current = await recruitment.act(sourceApp.id, { action: 'submit_hiring', expectedRevision: sourceApp.revision, note: 'Fictional existing application',
      recruitmentDemandId: source.id, expectedDemandRevision: prior.revision }, editor);
    current = await recruitment.act(sourceApp.id, { action: 'approve_hiring', expectedRevision: current.revision }, hiringConfirmer);
    await expect(recruitment.act(sourceApp.id, { action: 'accept_offer', expectedRevision: current.revision }, editor))
      .rejects.toThrow('该候选人已占用此需求名额');
    await request(app.getHttpServer()).post(`/recruitment-demands/${target.id}/unmerge`).set('x-test-user', editor.id)
      .send({ expectedRevision: summary.revision, reason: 'Undo fictional merge' }).expect(201);
    expect((await api(editor).get(`/${source.id}`).expect(200)).body).toMatchObject({ mergedIntoId: null, usable: true, approvedAt: source.approvedAt });
    expect(await db.talentApplication.findUniqueOrThrow({ where: { id: mainApp.id } })).toEqual(arrived);
  });

  it('restores the same approved demand and its existing application evidence after withdrawal', async () => {
    const demand = await approvedLocal(), fixture = await applicationFixture();
    await fixture.recruitment.act(fixture.application.id, { expectedRevision: 0, action: 'submit_hiring', note: 'Synthetic hiring decision',
      recruitmentDemandId: demand.id, expectedDemandRevision: demand.revision }, editor);
    const application = await db.talentApplication.findUniqueOrThrow({ where: { id: fixture.application.id } });
    const withdrawn = (await api(editor).act(demand.id, { expectedRevision: demand.revision, action: 'withdraw', reason: 'Synthetic withdrawal' }).expect(201)).body;
    const old = await db.recruitmentDemand.findUniqueOrThrow({ where: { id: demand.id } });
    const beforeHistory = await db.recruitmentDemandEvent.findMany({ where: { demandId: demand.id }, orderBy: { revision: 'asc' } });
    const restore = { expectedRevision: withdrawn.revision, action: 'restore', reason: 'Synthetic recruitment continues' };
    await api(reader).act(demand.id, restore).expect(403);
    await api(editor).act(demand.id, { ...restore, reason: '  ' }).expect(400);
    await api(editor).act(demand.id, { ...restore, expectedRevision: demand.revision }).expect(409);
    await expect(db.$transaction(tx => tx.recruitmentDemand.update({ where: { id: demand.id },
      data: { sourceState: 'approved', revision: old.revision + 1 } }))).rejects.toThrow('requires its action record');
    expect(await db.recruitmentDemand.findUniqueOrThrow({ where: { id: demand.id } })).toEqual(old);
    const outcomes = await Promise.all([api(editor).act(demand.id, restore), api(secondEditor).act(demand.id, restore)]);
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual([201, 409]);
    const stored = await db.recruitmentDemand.findUniqueOrThrow({ where: { id: demand.id } });
    expect(stored).toEqual({ ...old, sourceState: 'approved', revision: old.revision + 1, updatedAt: stored.updatedAt });
    expect(await db.talentApplication.findUniqueOrThrow({ where: { id: application.id } })).toEqual(application);
    const events = await db.recruitmentDemandEvent.findMany({ where: { demandId: demand.id }, orderBy: { revision: 'asc' } });
    expect(events.slice(0, -1)).toEqual(beforeHistory);
    expect(events.at(-1)).toMatchObject({ action: 'local_restore', reason: restore.reason, revision: stored.revision });
    const next = await applicationFixture();
    expect((await api(editor).get(`/options?applicationId=${next.application.id}&keyword=${demand.id}`).expect(200)).body.items).toEqual([expect.objectContaining({ id: demand.id, usable: true })]);
  });

  it('lets only one candidate take the last shared seat when both demands accept concurrently', async () => {
    const [source, target] = await Promise.all([approvedLocal(editor, { headcount: 1 }), approvedLocal(editor, { headcount: 1 })]);
    const ready = await Promise.all([source, target].map(async demand => {
      const { recruitment, application } = await applicationFixture();
      const submitted = await recruitment.act(application.id, { action: 'submit_hiring', expectedRevision: application.revision,
        note: 'Fictional last-seat decision', recruitmentDemandId: demand.id, expectedDemandRevision: demand.revision }, editor);
      const offered = await recruitment.act(application.id, { action: 'approve_hiring', expectedRevision: submitted.revision }, hiringConfirmer);
      return { recruitment, offered };
    }));
    await request(app.getHttpServer()).post(`/recruitment-demands/${source.id}/merge`).set('x-test-user', editor.id)
      .send({ targetId: target.id, sourceRevision: source.revision, targetRevision: target.revision, occupiedCount: 0, reason: 'Shared fictional seat' }).expect(201);
    const outcomes = await Promise.allSettled(ready.map(({ recruitment, offered }) => recruitment.act(offered.id,
      { action: 'accept_offer', expectedRevision: offered.revision }, editor)));
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find(result => result.status === 'rejected')).toMatchObject({ reason: { message: '归并需求的名额已用完，请核对主需求' } });
    expect((await api(editor).get(`/${target.id}`).expect(200)).body).toMatchObject({ approvedHeadcount: 1, occupiedCount: 1, remainingCount: 0 });
  });

  it('resumes a previously self-approved demand with its original approval and reopens unapproved demands as drafts', async () => {
    const draft = (await api(selfReviewer).create(payload()).expect(201)).body;
    const approved = (await api(selfReviewer).act(draft.id, { expectedRevision: draft.revision, action: 'submit_approve' }).expect(201)).body;
    const withdrawn = (await api(editor).act(draft.id, { expectedRevision: approved.revision, action: 'withdraw', reason: 'Synthetic withdrawal' }).expect(201)).body;
    const restored = (await api(editor).act(draft.id, { expectedRevision: withdrawn.revision, action: 'restore', reason: 'Synthetic correction' }).expect(201)).body;
    expect(restored).toMatchObject({ sourceState: 'approved', approvedAt: approved.approvedAt, approvalMode: 'self_created', approvedById: selfReviewer.id });
    const other = (await api(editor).create(payload()).expect(201)).body;
    const pending = (await api(editor).act(other.id, { expectedRevision: other.revision, action: 'submit' }).expect(201)).body;
    const stopped = (await api(editor).act(other.id, { expectedRevision: pending.revision, action: 'withdraw', reason: 'Synthetic review pause' }).expect(201)).body;
    const draftAgain = (await api(editor).act(other.id, { expectedRevision: stopped.revision, action: 'restore', reason: 'Synthetic review resumption' }).expect(201)).body;
    expect(draftAgain).toMatchObject({ id: other.id, sourceState: 'draft', approvedHeadcount: null, usable: false });
    expect((await api(editor).act(other.id, { expectedRevision: draftAgain.revision, action: 'submit' }).expect(201)).body.sourceState).toBe('pending');
  });

  it('renames only the recruitment label, finds previous partial names, and preserves hiring evidence and seats', async () => {
    const demand = await approvedLocal(), fixture = await applicationFixture();
    const original = await db.recruitmentDemand.findUniqueOrThrow({ where: { id: demand.id } });
    const submitted = await fixture.recruitment.act(fixture.application.id, { expectedRevision: 0, action: 'submit_hiring', note: 'Synthetic hiring decision',
      recruitmentDemandId: demand.id, expectedDemandRevision: demand.revision }, editor);
    const beforeEvents = await db.recruitmentDemandEvent.findMany({ where: { demandId: demand.id }, orderBy: { revision: 'asc' } });
    const first = (await rename(editor, demand.id, { expectedRevision: demand.revision, name: '  Synthetic tennis designer  ', reason: 'Synthetic label clarification' }).expect(200)).body;
    expect(first).toMatchObject({ id: demand.id, recruitmentName: 'Synthetic tennis designer', positionId, positionName: 'Synthetic local position',
      sourceState: 'approved', approvedHeadcount: 2, revision: demand.revision + 1 });
    const second = (await rename(editor, demand.id, { expectedRevision: first.revision, name: 'Synthetic sports designer', reason: 'Synthetic second clarification' }).expect(200)).body;
    for (const keyword of ['TENNIS', 'sports', 'local position']) {
      const result = (await api(editor).get(`?keyword=${encodeURIComponent(keyword)}`).expect(200)).body;
      expect(result.items.some(row => row.id === demand.id)).toBe(true);
    }
    const stored = await db.recruitmentDemand.findUniqueOrThrow({ where: { id: demand.id } });
    for (const key of ['positionId', 'deptId', 'approvedHeadcount', 'approvedAt', 'sourceFingerprint', 'mappedFingerprint', 'approvedById', 'submittedById', 'sourceState']) {
      expect(stored[key]).toEqual(original[key]);
    }
    const after = await db.talentApplication.findUniqueOrThrow({ where: { id: fixture.application.id } });
    expect(after.recruitmentDemandSnapshot).toEqual(submitted.recruitmentDemandSnapshot);
    expect(await db.recruitmentDemandEvent.findMany({ where: { id: { in: beforeEvents.map(event => event.id) } }, orderBy: { revision: 'asc' } })).toEqual(beforeEvents);
    const detail = (await api(editor).get(`/${demand.id}`).expect(200)).body;
    expect(detail.events.at(-1)).toMatchObject({ action: 'rename', reason: 'Synthetic second clarification',
      details: { previousRecruitmentName: 'Synthetic tennis designer', recruitmentName: 'Synthetic sports designer' } });
    expect(detail).toMatchObject({ remainingCount: 2 });
    const next = await applicationFixture();
    expect((await api(editor).get(`/options?applicationId=${next.application.id}&keyword=sports`).expect(200)).body.items.some(row => row.id === demand.id)).toBe(true);
    await expect(next.recruitment.act(next.application.id, { expectedRevision: 0, action: 'submit_hiring', note: 'Synthetic later submission',
      recruitmentDemandId: demand.id, expectedDemandRevision: second.revision }, editor)).resolves.toMatchObject({ stage: 'hiring_review' });
  });

  it('rejects unauthorized, stale, invalid, non-approved and source-owned name changes', async () => {
    const demand = await approvedLocal();
    const body = { expectedRevision: demand.revision, name: 'Synthetic new label', reason: 'Synthetic reason' };
    await rename(reader, demand.id, body).expect(403);
    await rename(reviewer, demand.id, body).expect(403);
    await rename(editor, demand.id, { ...body, expectedRevision: demand.revision - 1 }).expect(409);
    for (const name of ['', '   ', 'x'.repeat(101), 'invalid\nname']) await rename(editor, demand.id, { ...body, name }).expect(400);
    await rename(editor, demand.id, { ...body, reason: '  ' }).expect(400);
    await rename(editor, demand.id, { ...body, positionId: randomUUID() }).expect(400);
    const draft = (await api(editor).create(payload()).expect(201)).body;
    await rename(editor, draft.id, { ...body, expectedRevision: draft.revision }).expect(400);
    const external = await db.recruitmentDemand.create({ data: { sourceKind: 'dingtalk', organizationKey: 'fictional', processCode: 'fictional',
      instanceId: randomUUID(), lastSyncedAt: new Date(), sourceState: 'approved', sourceFingerprint: 'a'.repeat(64), deptId: departmentId, positionId, approvedHeadcount: 2 } });
    await rename(editor, external.id, { ...body, expectedRevision: external.revision }).expect(400);
  });

  it('serializes concurrent renames and treats the unchanged label as a no-op', async () => {
    const demand = await approvedLocal();
    const body = { expectedRevision: demand.revision, name: 'Synthetic race label', reason: 'Synthetic reason' };
    const results = await Promise.all([rename(editor, demand.id, body), rename(secondEditor, demand.id, { ...body, name: 'Synthetic other race label' })]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const latest = (await api(editor).get(`/${demand.id}`).expect(200)).body;
    const same = (await rename(editor, demand.id, { ...body, name: latest.recruitmentName, expectedRevision: latest.revision }).expect(200)).body;
    expect(same.revision).toBe(latest.revision);
    expect(await db.recruitmentDemandEvent.count({ where: { demandId: demand.id, action: 'rename' } })).toBe(1);
    await api(editor).act(demand.id, { expectedRevision: latest.revision, action: 'withdraw', reason: 'Synthetic closure' }).expect(201);
    await rename(editor, demand.id, { ...body, expectedRevision: latest.revision + 1 }).expect(400);
  });

  (process.env.RECRUITMENT_NAME_UI === '1' ? it : it.skip)('uses real isolated HTTP and PostgreSQL for the three-size rename UI', async () => {
    const web = path.resolve(__dirname, '../../../web');
    const { chromium } = require(path.join(web, 'node_modules/playwright'));
    const vite = spawn(process.execPath, [path.join(web, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '5202', '--strictPort'], { cwd: web, windowsHide: true, stdio: 'ignore' });
    let browser: any;
    try {
      for (let n = 0; n < 80; n++) { try { if ((await fetch('http://127.0.0.1:5202')).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 250)); }
      await app.listen(0, '127.0.0.1'); const origin = await app.getUrl();
      const demand = await approvedLocal(); let title = 'Synthetic local position';
      browser = await chromium.launch();
      for (const width of [1440, 1024, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 900 } }), page = await context.newPage();
        await page.addInitScript(() => { localStorage.setItem('token', 'synthetic-isolated-identity'); localStorage.setItem('expiresAt', String(Date.now()+600000)); });
        await page.route('**/api/v1/**', async route => {
          const url = new URL(route.request().url()), pathname = url.pathname.replace('/api/v1', '');
          if (pathname === '/auth/me') return route.fulfill({ json: { code: 0, data: { ...editor, businessCapabilities: {} } } });
          const response = await route.fetch({ url: origin + pathname + url.search, headers: { ...route.request().headers(), 'x-test-user': editor.id } });
          const data = await response.json();
          return route.fulfill({ status: response.status(), json: response.ok() ? { code: 0, data } : data });
        });
        await page.goto(`http://127.0.0.1:5202/recruitment/demands?demandId=${demand.id}`);
        const detail = page.getByRole('dialog', { name: '招聘需求详情', exact: true });
        await detail.getByRole('button', { name: '修改名称', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '修改名称', exact: true });
        const name = `Synthetic UI designer ${width}`;
        await dialog.getByRole('textbox', { name: '新名称', exact: true }).fill(name);
        await dialog.getByRole('textbox', { name: '修改原因', exact: true }).fill('Synthetic UI label correction');
        expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        await page.screenshot({ path: path.join(web, `test-results/demand-rename/real-form-${width}.png`), animations: 'disabled' });
        await dialog.getByRole('button', { name: '保存', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        await detail.getByRole('heading', { name, exact: true }).waitFor();
        await detail.getByText('办理记录', { exact: true }).click();
        await detail.getByText(`招聘名称：${title} → ${name}`, { exact: true }).waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1)).toBe(true);
        const stored = await db.recruitmentDemand.findUniqueOrThrow({ where: { id: demand.id } });
        expect(stored).toMatchObject({ recruitmentName: name, positionId, sourceState: 'approved', approvedHeadcount: 2 });
        title = name; await context.close();
      }
    } finally { await browser?.close(); vite.kill(); }
  }, 120000);

  it('gives narrow hiring confirmers only approved association evidence, not the local demand request context', async () => {
    const demand = await approvedLocal(), fixture = await applicationFixture();
    const submitted = await fixture.recruitment.act(fixture.application.id, { expectedRevision: 0, action: 'submit_hiring', note: 'Synthetic hiring decision',
      recruitmentDemandId: demand.id, expectedDemandRevision: demand.revision }, editor);
    const path = `/talent-recruitment/applications/${fixture.application.id}`;
    const narrow = (await request(app.getHttpServer()).get(path).set('x-test-user', hiringConfirmer.id).expect(200)).body;
    const full = (await request(app.getHttpServer()).get(path).set('x-test-user', editor.id).expect(200)).body;
    expect(narrow.recruitmentDemandCurrent).toMatchObject({ id: demand.id, sourceKind: 'local', instanceId: null, sourceState: 'approved', approvedHeadcount: 2 });
    for (const field of ['requestReason', 'requestedHeadcount', 'createdById', 'submittedById', 'approvedById', 'allowedActions', 'rawDepartment', 'rawPosition', 'rawHeadcount']) {
      expect(narrow.recruitmentDemandCurrent).not.toHaveProperty(field);
    }
    expect(full.recruitmentDemandCurrent).toMatchObject({ requestReason: 'Synthetic local business justification', requestedHeadcount: 2,
      createdById: editor.id, submittedById: editor.id, approvedById: reviewer.id, allowedActions: ['withdraw', 'rename', 'merge', 'delete'] });
    expect(narrow.recruitmentDemandSnapshot).toEqual(submitted.recruitmentDemandSnapshot);
    await api(hiringConfirmer).get('').expect(403);
    await request(app.getHttpServer()).get(path).set('x-test-user', reviewer.id).expect(403);
  });

  it('creates one native local draft for the same request and actor, refusing mismatched intents or another actor', async () => {
    const body = payload();
    const first = await api(editor).create(body).expect(201);
    expect(first.body).toMatchObject({ sourceKind: 'local', sourceState: 'draft', instanceId: null, lastSyncedAt: null,
      requestedHeadcount: 2, requestReason: body.reason, createdById: editor.id, submittedById: null, approvedById: null,
      approvedHeadcount: null, usable: false, allowedActions: ['edit', 'submit', 'withdraw', 'delete'] });
    expect(first.body.issues).not.toContain('请核对批准人数');
    expect(first.body.issues.join('')).toContain('先提交');
    expect((await api(editor).create(body).expect(201)).body.id).toBe(first.body.id);
    await api(editor).create({ ...body, headcount: 3 }).expect(409);
    await api(secondEditor).create(body).expect(403);
    expect(await db.recruitmentDemandEvent.count({ where: { demandId: first.body.id } })).toBe(1);
    expect(gateway.readInstance).not.toHaveBeenCalled();
    expect(gateway.verifyForSubmission).not.toHaveBeenCalled();
  });

  it('uses independent review, immutable pending/approved fields, return-edit-resubmit and source-specific actions', async () => {
    const draft = (await api(editor).create(payload()).expect(201)).body;
    const submitted = (await api(editor).act(draft.id, { expectedRevision: draft.revision, action: 'submit' }).expect(201)).body;
    expect(submitted).toMatchObject({ sourceState: 'pending', submittedById: editor.id, allowedActions: ['withdraw', 'delete'] });
    expect(submitted.issues).not.toContain('请核对批准人数');
    expect(submitted.issues.join('')).toContain('待审核');
    await api(editor).update(draft.id, { expectedRevision: submitted.revision, headcount: 3 }).expect(400);
    await api(editor).act(draft.id, { expectedRevision: submitted.revision, action: 'approve' }).expect(403);
    const returned = (await api(reviewer).act(draft.id, { expectedRevision: submitted.revision, action: 'return', reason: 'Synthetic missing justification' }).expect(201)).body;
    expect(returned).toMatchObject({ sourceState: 'rejected' });
    expect(returned.issues).not.toContain('请核对批准人数');
    expect(returned.issues.join('')).toContain('退回意见');
    const edited = (await api(editor).update(draft.id, { expectedRevision: returned.revision, headcount: 3, reason: 'Synthetic clarified justification' }).expect(200)).body;
    const resubmitted = (await api(editor).act(draft.id, { expectedRevision: edited.revision, action: 'submit' }).expect(201)).body;
    const approved = (await api(reviewer).act(draft.id, { expectedRevision: resubmitted.revision, action: 'approve' }).expect(201)).body;
    expect(approved).toMatchObject({ sourceKind: 'local', sourceState: 'approved', approvedById: reviewer.id, requestedHeadcount: 3, approvedHeadcount: 3, usable: true });
    await api(editor).update(draft.id, { expectedRevision: approved.revision, headcount: 4 }).expect(400);
    await request(app.getHttpServer()).post(`/recruitment-demands/${draft.id}/refresh`).set('x-test-user', editor.id).expect(400);
    await request(app.getHttpServer()).patch(`/recruitment-demands/${draft.id}/mapping`).set('x-test-user', editor.id)
      .send({ expectedRevision: approved.revision, deptId: departmentId, positionId, approvedHeadcount: 4, reason: 'Synthetic invalid cross-source edit' }).expect(400);
    expect(gateway.readInstance).not.toHaveBeenCalled(); expect(gateway.verifyForSubmission).not.toHaveBeenCalled();
  });

  it('searches and paginates local directory names and exact native ids without an external source', async () => {
    const suffix = randomUUID();
    const department = await db.department.create({ data: { name: `Synthetic searchable department ${suffix}` } });
    const position = await db.position.create({ data: { code: suffix, name: `Synthetic searchable position ${suffix}` } });
    const approved: Array<{ id: string }> = [];
    for (let i = 0; i < 2; i++) {
      const draft = (await api(editor).create(payload({ deptId: department.id, positionId: position.id })).expect(201)).body;
      const pending = (await api(editor).act(draft.id, { expectedRevision: draft.revision, action: 'submit' }).expect(201)).body;
      approved.push((await api(reviewer).act(draft.id, { expectedRevision: pending.revision, action: 'approve' }).expect(201)).body);
    }
    const first = (await api(editor).get(`?keyword=${encodeURIComponent(position.name)}&page=1&pageSize=1`).expect(200)).body;
    const second = (await api(editor).get(`?keyword=${encodeURIComponent(position.name)}&page=2&pageSize=1`).expect(200)).body;
    expect(first.total).toBe(2); expect(second.total).toBe(2);
    expect(first.items).toHaveLength(1); expect(second.items).toHaveLength(1);
    expect(new Set([first.items[0].id, second.items[0].id])).toEqual(new Set(approved.map(row => row.id)));
    const byDepartment = (await api(editor).get(`?keyword=${encodeURIComponent(department.name)}`).expect(200)).body;
    expect(byDepartment.total).toBe(2);
    const byId = (await api(editor).get(`?keyword=${approved[0].id}`).expect(200)).body;
    expect(byId.total).toBe(1); expect(byId.items[0].id).toBe(approved[0].id);
    const candidate = await db.talentCandidate.create({ data: { name: 'Synthetic search candidate', phone: `test-${suffix.slice(0, 12)}`,
      sourceChannel: 'referral', createdById: editor.id } });
    const application = await new TalentRecruitmentService(db, service).create(candidate.id, { deptId: department.id, positionName: position.name }, editor);
    const options = (await api(editor).get(`/options?applicationId=${application.id}&keyword=${encodeURIComponent(position.name)}&pageSize=1`).expect(200)).body;
    expect(options.total).toBe(2); expect(options.items).toHaveLength(1);
    expect(options.items[0].sourceKind).toBe('local'); expect(options.items[0].usable).toBe(true);
    expect(gateway.listIds).not.toHaveBeenCalled(); expect(gateway.verifyForSubmission).not.toHaveBeenCalled();
  });
});
