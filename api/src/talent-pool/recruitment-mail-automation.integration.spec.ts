import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "@/prisma/prisma.service";
import type { AuthUser } from "@/common/types/auth.types";
import { RecruitmentMailAutomationService } from "./recruitment-mail-automation.service";
import { RecruitmentIntakesService } from "./recruitment-intakes.service";
import {
  reserveIntakeObject,
  materialUsage,
  INTAKE_MATERIAL_LIMIT,
} from "@/storage/intake-storage-quota";

describe("mailbox automation and guarded retention on PostgreSQL", () => {
  let container: StartedPostgreSqlContainer,
    db: PrismaService,
    second: PrismaService,
    admin: AuthUser,
    hr: AuthUser,
    service: RecruitmentMailAutomationService;
  let mailboxId: string, scope: string, stateId: string;
  const objects = new Map<string, Buffer>(),
    storage = {
      removeObject: jest.fn(async (key: string) => {
        objects.delete(key);
        await db.recruitmentMaterialObject.updateMany({
          where: { objectKey: key },
          data: { removedAt: new Date() },
        });
      }),
    };
  const sync = jest.fn(),
    gateway = {
      status: () => ({ configured: true }),
      choices: () => [
        {
          id: mailboxId,
          name: "Synthetic mailbox",
          enabled: true,
          configured: true,
        },
      ],
      select: () => ({
        id: mailboxId,
        name: "Synthetic mailbox",
        sourceKey: scope,
        stateId,
      }),
    };
  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:15-alpine")
      .withDatabase("hrm_mail_automation_owned_test")
      .withStartupTimeout(60000)
      .start();
    const url = container.getConnectionUri();
    if (new URL(url).pathname !== "/hrm_mail_automation_owned_test")
      throw Error("Owned test database required");
    execFileSync(
      process.execPath,
      [require.resolve("prisma/build/index.js"), "migrate", "deploy"],
      {
        cwd: path.resolve(__dirname, "../.."),
        env: { ...process.env, DATABASE_URL: url },
        stdio: "pipe",
        timeout: 90000,
      },
    );
    db = new PrismaService({ datasources: { db: { url } } });
    second = new PrismaService({ datasources: { db: { url } } });
    await db.$connect();
    await second.$connect();
    for (const role of ["system_admin", "employee"] as const) {
      const row = await db.user.create({
        data: {
          name: "Synthetic automation " + role,
          sysRole: role,
          status: "active",
          accountAccessState: "enabled",
          hrCapabilities: ["recruitment_edit"],
        },
      });
      const actor = {
        ...row,
        canViewAll: false,
        isAssessorOnly: false,
        deptId: null,
        loginMode: 'formal',
      } as AuthUser;
      if (role === "system_admin") admin = actor;
      else hr = actor;
    }
    service = new RecruitmentMailAutomationService(
      db,
      new ConfigService({
        JWT_SECRET: "synthetic-preview-signing",
        NODE_ENV: "test",
      }),
      gateway as never,
      { syncMailbox: sync } as never,
      storage as never,
    );
  }, 150000);
  afterAll(async () => {
    try {
      await second?.$disconnect();
      await db?.$disconnect();
    } finally {
      await container?.stop();
    }
  }, 30000);
  beforeEach(() => {
    mailboxId = "recruitment-mail:" + randomUUID();
    scope = mailboxId + "|alimail:" + "a".repeat(64);
    stateId = "m" + randomUUID().replaceAll("-", "").slice(0, 19);
    sync.mockReset();
    sync.mockResolvedValue({
      synced: 0,
      skipped: 0,
      failed: 0,
      complete: true,
      hasMore: false,
      pendingConfirmation: 0,
      ignored: 0,
    });
    storage.removeObject.mockClear();
  });
  const old = () => new Date(Date.now() - 31 * 86400000);
  async function intake(extra: Record<string, unknown> = {}, file = true) {
    const id = randomUUID(),
      key = "recruitment-intake/synthetic/" + randomUUID();
    const row = await db.recruitmentIntake.create({
      data: {
        id,
        transport: "email",
        state: "pending_review",
        createdById: admin.id,
        ownerId: admin.id,
        mailboxKey: scope,
        messageId: randomUUID(),
        sourcePartId: "body",
        receivedAt: old(),
        bodyText: "Synthetic original resume",
        createdAt: old(),
        ...extra,
      } as never,
    });
    if (file) {
      objects.set(key, Buffer.from("synthetic"));
      await db.recruitmentIntakeFile.create({
        data: {
          intakeId: id,
          objectKey: key,
          fileName: "synthetic.pdf",
          mimeType: "application/pdf",
          fileSize: 9,
          fingerprint: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          uploadedById: admin.id,
        },
      });
    }
    return { row, key };
  }
  async function enable(cleanup = true, read = false) {
    const preview = cleanup ? await service.preview(mailboxId, admin) : null;
    return service.savePolicy(
      mailboxId,
      {
        expectedRevision: 0,
        readEnabled: read,
        cleanupEnabled: cleanup,
        ...(preview ? { previewToken: preview.token } : {}),
      },
      admin,
    );
  }
  it("protects undo-restored old receipts for a visible 30-day recovery period",async()=>{
    const item=await intake();await db.recruitmentIntakeEvent.create({data:{intakeId:item.row.id,revision:item.row.revision,actorId:admin.id,action:'undo_merge_source',reason:'Synthetic correction',metadata:{rootIntakeId:randomUUID()}}});
    expect(await service.preview(mailboxId,admin)).toMatchObject({eligible:0,protected:1});await enable();await service.cleanupMailbox(mailboxId,admin);
    expect((await db.recruitmentIntake.findUniqueOrThrow({where:{id:item.row.id}})).materialExpiredAt).toBeNull();expect(objects.has(item.key)).toBe(true);
    const intakes=new RecruitmentIntakesService(db,{} as never,{} as never,storage as never,{} as never,gateway as never);
    expect(Date.parse((await intakes.detail(item.row.id,admin)).materialRetainUntil!)).toBeGreaterThan(Date.now()+29*86400000);
    await expect(db.$transaction(async tx=>{await tx.$executeRaw`SELECT set_config('app.recruitment_retention','on',true)`;await tx.recruitmentIntake.update({where:{id:item.row.id},data:{bodyText:null,parseResult:undefined,materialExpiredAt:new Date(),revision:{increment:1}}});})).rejects.toThrow('protected');
  });
  it("defaults off, permits recruitment status and requires current administrator for policy/preview", async () => {
    expect(await service.status(mailboxId, hr)).toMatchObject({
      readEnabled: false,
      cleanupEnabled: false,
      retentionDays: 30,
      intervalMinutes: 5,
    });
    await expect(service.preview(mailboxId, hr)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      service.savePolicy(
        mailboxId,
        { expectedRevision: 0, readEnabled: true, cleanupEnabled: false },
        hr,
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.savePolicy(
        mailboxId,
        { expectedRevision: 0, readEnabled: false, cleanupEnabled: true },
        admin,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("binds cleanup approval to saved scope, administrator and revision rather than an old preview", async () => {
    const p = await service.preview(mailboxId, admin);
    scope = mailboxId + "|alimail:" + "b".repeat(64);
    await expect(
      service.savePolicy(
        mailboxId,
        {
          expectedRevision: 0,
          readEnabled: false,
          cleanupEnabled: true,
          previewToken: p.token,
        },
        admin,
      ),
    ).rejects.toMatchObject({ status: 409 });
    const next = await service.preview(mailboxId, admin);
    await service.savePolicy(
      mailboxId,
      { expectedRevision: 0, readEnabled: true, cleanupEnabled: false },
      admin,
    );
    await expect(
      service.savePolicy(
        mailboxId,
        {
          expectedRevision: 1,
          readEnabled: true,
          cleanupEnabled: true,
          previewToken: next.token,
        },
        admin,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("cleans only old unreferenced email material and retains source keys, talent files and body-only resumes", async () => {
    const removable = await intake(),
      young = await intake({ createdAt: new Date() }),
      manual = await intake({
        transport: "manual",
        mailboxKey: null,
        messageId: null,
        sourcePartId: null,
      });
    const talent = await db.talentCandidate.create({
      data: {
        name: "Synthetic protected",
        phone: "19900008881",
        sourceChannel: "referral",
        createdById: admin.id,
      },
    });
    const shared = await intake(),
      body = await intake({ candidateId: talent.id }, false),
      linked = await intake({
        associatedToId: young.row.id,
        state: "closed",
        closeReason: "Synthetic linked intake",
      });
    await db.talentResumeFile.create({
      data: {
        candidateId: talent.id,
        objectKey: shared.key,
        fileName: "synthetic.pdf",
        mimeType: "application/pdf",
        fileSize: 9,
        uploadedById: admin.id,
      },
    });
    const p = await service.preview(mailboxId, admin);
    expect(p).toMatchObject({ eligible: 1, protected: 3, bytes: 9 });
    await service.savePolicy(
      mailboxId,
      {
        expectedRevision: 0,
        readEnabled: false,
        cleanupEnabled: true,
        previewToken: p.token,
      },
      admin,
    );
    await service.cleanupMailbox(mailboxId, admin);
    const result = await db.recruitmentIntake.findUniqueOrThrow({
      where: { id: removable.row.id },
    });
    expect(result).toMatchObject({
      bodyText: null,
      mailboxKey: scope,
      messageId: removable.row.messageId,
    });
    expect(result.materialExpiredAt).not.toBeNull();
    expect(result.materialRemovedAt).not.toBeNull();
    expect(objects.has(removable.key)).toBe(false);
    for (const id of [
      young.row.id,
      manual.row.id,
      shared.row.id,
      body.row.id,
      linked.row.id,
    ])
      expect(
        (await db.recruitmentIntake.findUniqueOrThrow({ where: { id } }))
          .materialExpiredAt,
      ).toBeNull();
    expect(objects.has(shared.key)).toBe(true);
    await expect(
      db.talentResumeFile.create({
        data: {
          candidateId: talent.id,
          objectKey: removable.key,
          fileName: "no.pdf",
          mimeType: "application/pdf",
          fileSize: 9,
          uploadedById: admin.id,
        },
      }),
    ).rejects.toThrow();
    await expect(
      db.recruitmentIntake.update({
        where: { id: removable.row.id },
        data: { messageId: randomUUID() },
      }),
    ).rejects.toThrow();
  });
  it("keeps failed physical deletions occupied and retries without reporting success early", async () => {
    const item = await intake();
    await enable();
    storage.removeObject.mockRejectedValueOnce(
      new Error("synthetic provider failure"),
    );
    await service.cleanupMailbox(mailboxId, admin);
    let row = await db.recruitmentIntake.findUniqueOrThrow({
      where: { id: item.row.id },
    });
    expect(row.materialExpiredAt).not.toBeNull();
    expect(row.materialRemovedAt).toBeNull();
    expect(objects.has(item.key)).toBe(true);
    await service.cleanupMailbox(mailboxId, admin);
    row = await db.recruitmentIntake.findUniqueOrThrow({
      where: { id: item.row.id },
    });
    expect(row.materialRemovedAt).not.toBeNull();
    expect(objects.has(item.key)).toBe(false);
  });
  it("atomically reserves unique object space across independent upload connections", async () => {
    await db.recruitmentMaterialObject.create({
      data: {
        objectKey: "recruitment-intake/synthetic/quota",
        fileSize: INTAKE_MATERIAL_LIMIT - (await materialUsage(db)).bytes - 10,
      },
    });
    const a = "recruitment-intake/synthetic/" + randomUUID(),
      b = "recruitment-intake/synthetic/" + randomUUID();
    const results = await Promise.allSettled([
      reserveIntakeObject(db, a, 9),
      reserveIntakeObject(second, b, 9),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await materialUsage(db)).bytes).toBeLessThanOrEqual(
      INTAKE_MATERIAL_LIMIT,
    );
    await db.recruitmentMaterialObject.deleteMany();
  });
  it("dispatches a due read once and pauses partial results instead of silently retrying", async () => {
    await enable(false, true);
    await db.recruitmentMailboxAutomation.update({
      where: { mailboxId },
      data: { nextReadAt: new Date(0) },
    });
    sync.mockResolvedValue({
      synced: 1,
      failed: 1,
      complete: false,
      hasMore: true,
    });
    await Promise.all([service.runDue(new Date()), service.runDue(new Date())]);
    expect(sync).toHaveBeenCalledTimes(1);
    const policy = await db.recruitmentMailboxAutomation.findUniqueOrThrow({
      where: { mailboxId },
    });
    expect(policy.pausedReason).toBeTruthy();
    await service.runDue(new Date(Date.now() + 10 * 60000));
    expect(sync).toHaveBeenCalledTimes(1);
  });
  it("does not use automatic authorization after scope changes or administrator revocation", async () => {
    await enable(false, true);
    await db.recruitmentMailboxAutomation.update({
      where: { mailboxId },
      data: { nextReadAt: new Date(0) },
    });
    scope += "changed";
    await service.runDue(new Date());
    expect(sync).not.toHaveBeenCalled();
    await db.user.update({
      where: { id: admin.id },
      data: { archivedAt: new Date() },
    });
    await expect(service.preview(mailboxId, admin)).rejects.toMatchObject({
      status: 403,
    });
    await db.user.update({
      where: { id: admin.id },
      data: { archivedAt: null },
    });
  });
  it("does not turn ordinary concurrent manual reading into a permanent automatic pause", async () => {
    const { ConflictException } = await import("@nestjs/common");
    await enable(false, true);
    await db.recruitmentMailboxAutomation.update({
      where: { mailboxId },
      data: { nextReadAt: new Date(0) },
    });
    sync.mockRejectedValueOnce(
      new ConflictException("已有邮箱同步正在进行，请稍后查看或重试"),
    );
    await service.runDue(new Date());
    expect(
      (
        await db.recruitmentMailboxAutomation.findUniqueOrThrow({
          where: { mailboxId },
        })
      ).pausedReason,
    ).toBeNull();
  });
  it("keeps a concurrent formal reference and excludes material younger than 30 days", async () => {
    const edge = await intake(
      { createdAt: new Date(Date.now() - 30 * 86400000 + 60000) },
      false,
    );
    const item = await intake();
    await enable();
    const talent = await db.talentCandidate.create({
      data: {
        name: "Synthetic concurrent protection",
        phone: "19900008882",
        sourceChannel: "referral",
        createdById: admin.id,
      },
    });
    let created!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => (created = resolve)),
      gate = new Promise<void>((resolve) => (release = resolve));
    const reference = second.$transaction(async (tx) => {
      await tx.talentResumeFile.create({
        data: {
          candidateId: talent.id,
          objectKey: item.key,
          fileName: "synthetic.pdf",
          mimeType: "application/pdf",
          fileSize: 9,
          uploadedById: admin.id,
        },
      });
      created();
      await gate;
    });
    await ready;
    const cleanup = service.cleanupMailbox(mailboxId, admin);
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await reference;
    await cleanup;
    for (const id of [edge.row.id, item.row.id])
      expect(
        (await db.recruitmentIntake.findUniqueOrThrow({ where: { id } }))
          .materialExpiredAt,
      ).toBeNull();
    expect(objects.has(item.key)).toBe(true);
  });
  it("never applies the current account cleanup approval to a previous source on the same mailbox ID", async () => {
    const previous = await intake();
    scope = mailboxId + "|alimail:" + "c".repeat(64);
    const current = await intake();
    expect(await service.preview(mailboxId, admin)).toMatchObject({
      eligible: 1,
    });
    await enable();
    await service.cleanupMailbox(mailboxId, admin);
    expect(
      (
        await db.recruitmentIntake.findUniqueOrThrow({
          where: { id: previous.row.id },
        })
      ).materialExpiredAt,
    ).toBeNull();
    expect(
      (
        await db.recruitmentIntake.findUniqueOrThrow({
          where: { id: current.row.id },
        })
      ).materialRemovedAt,
    ).not.toBeNull();
  });
  it("does not start a scheduled read after a successful concurrent pause", async () => {
    await db.recruitmentMailboxAutomation.updateMany({
      data: { nextReadAt: null, nextCleanupAt: null },
    });
    await enable(false, true);
    await db.recruitmentMailboxAutomation.update({
      where: { mailboxId },
      data: { nextReadAt: new Date(0) },
    });
    const events: string[] = [];
    let paused: Promise<unknown> | undefined;
    const original = db.recruitmentMailboxAutomation.findFirst.bind(
      db.recruitmentMailboxAutomation,
    );
    const originalTx = db.$transaction.bind(db);
    let intercepted = false;
    const spy = jest
      .spyOn(db as any, "$transaction")
      .mockImplementation((job: any, options: any) =>
        originalTx(
          async (tx: any) =>
            job(
              new Proxy(tx, {
                get(target, property) {
                  if (property !== "recruitmentMailboxAutomation")
                    return Reflect.get(target, property);
                  return new Proxy(target.recruitmentMailboxAutomation, {
                    get(delegate, key) {
                      if (key !== "findFirst")
                        return Reflect.get(delegate, key);
                      return async (args: any) => {
                        const row = await delegate.findFirst(args);
                        if (!intercepted && row?.mailboxId === mailboxId) {
                          intercepted = true;
                          paused = service
                            .savePolicy(
                              mailboxId,
                              {
                                expectedRevision: 1,
                                readEnabled: false,
                                cleanupEnabled: false,
                              },
                              admin,
                            )
                            .then(
                              () => {
                                events.push("paused");
                              },
                              () => {},
                            );
                          await new Promise((resolve) =>
                            setTimeout(resolve, 80),
                          );
                        }
                        return row;
                      };
                    },
                  });
                },
              }),
            ),
          options,
        ),
      );
    sync.mockImplementation(async () => {
      events.push("read");
      return { complete: true, failed: 0 };
    });
    try {
      await service.runDue(new Date());
      await paused;
    } finally {
      spy.mockRestore();
    }
    expect(
      events.indexOf("paused") < 0 ||
        events.indexOf("read") < 0 ||
        events.indexOf("read") < events.indexOf("paused"),
    ).toBe(true);
  });
  it("reclaims expired unbound upload reservations for only their authorized source", async () => {
    const key = "recruitment-intake/synthetic/" + randomUUID();
    await (reserveIntakeObject as Function)(db, key, 9, scope);
    objects.set(key, Buffer.from("synthetic"));
    await db.recruitmentMaterialObject.update({
      where: { objectKey: key },
      data: { createdAt: old() },
    });
    const foreign = "recruitment-intake/synthetic/" + randomUUID(),
      young = "recruitment-intake/synthetic/" + randomUUID();
    await reserveIntakeObject(db, foreign, 9, scope + "-old");
    await reserveIntakeObject(db, young, 9, scope);
    objects.set(foreign, Buffer.from("synthetic"));
    objects.set(young, Buffer.from("synthetic"));
    await db.recruitmentMaterialObject.update({
      where: { objectKey: foreign },
      data: { createdAt: old() },
    });
    await enable();
    await service.cleanupMailbox(mailboxId, admin);
    expect(objects.has(key)).toBe(false);
    expect(objects.has(foreign)).toBe(true);
    expect(objects.has(young)).toBe(true);
    expect(
      (
        await db.recruitmentMaterialObject.findUniqueOrThrow({
          where: { objectKey: key },
        })
      ).removedAt,
    ).not.toBeNull();
    const empty = await intake({}, false);
    await expect(
      db.recruitmentIntakeFile.create({
        data: {
          intakeId: empty.row.id,
          objectKey: key,
          fileName: "synthetic.pdf",
          mimeType: "application/pdf",
          fileSize: 9,
          fingerprint: "d".repeat(64),
          uploadedById: admin.id,
        },
      }),
    ).rejects.toThrow();
  });
  it("rejects expired approval without enabling cleanup", async () => {
    await intake();
    const clock = jest.spyOn(Date, "now"),
      p = await service.preview(mailboxId, admin);
    const original = Date.now();
    clock.mockReturnValue(original + 16 * 60000);
    try {
      await expect(
        service.savePolicy(
          mailboxId,
          {
            expectedRevision: 0,
            readEnabled: false,
            cleanupEnabled: true,
            previewToken: p.token,
          },
          admin,
        ),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      clock.mockRestore();
    }
    expect(
      await db.recruitmentMailboxAutomation.findUnique({
        where: { mailboxId },
      }),
    ).toBeNull();
  });
  it("keeps expired material out of work queues and projects only active cleanup deadlines and actual shared protection", async () => {
    const intakeService = new RecruitmentIntakesService(
      db,
      {} as never,
      {} as never,
      storage as never,
      {} as never,
      gateway as never,
    );
    const item = await intake();
    expect(
      (await intakeService.detail(item.row.id, admin)).materialRetainUntil,
    ).toBeNull();
    await enable();
    expect(
      (await intakeService.detail(item.row.id, admin)).materialRetainUntil,
    ).not.toBeNull();
    await service.cleanupMailbox(mailboxId, admin);
    const list = await intakeService.list(
      {
        page: 1,
        pageSize: 100,
        workQueue: "assignment",
        ownerId: admin.id,
      } as never,
      admin,
    );
    expect(list.items.map((r) => r.id)).not.toContain(item.row.id);
    const shared = await intake(),
      talent = await db.talentCandidate.create({
        data: {
          name: "Synthetic projection protection",
          phone: "19900008883",
          sourceChannel: "referral",
          createdById: admin.id,
        },
      });
    await db.talentResumeFile.create({
      data: {
        candidateId: talent.id,
        objectKey: shared.key,
        fileName: "synthetic.pdf",
        mimeType: "application/pdf",
        fileSize: 9,
        uploadedById: admin.id,
      },
    });
    expect(await intakeService.detail(shared.row.id, admin)).toMatchObject({
      materialProtected: true,
      materialRetainUntil: null,
    });
  });
  it("rechecks automatic rule revision and current administrator before external reading", async () => {
    await enable(false, true);
    const token = randomUUID();
    await db.recruitmentMailboxAutomation.update({
      where: { mailboxId },
      data: { leaseToken: token, leaseUntil: new Date(Date.now() + 180000) },
    });
    const intakeService = new RecruitmentIntakesService(
      db,
      {} as never,
      {} as never,
      storage as never,
      {} as never,
      gateway as never,
    );
    await expect(
      intakeService.syncMailbox({ mailboxId, limit:10 }, admin, {
        trigger: "scheduled",
        scopeKey: scope,
        policyRevision: 0,
        policyLeaseToken: token,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await db.user.update({
      where: { id: admin.id },
      data: { sysRole: "employee" },
    });
    try {
      await expect(
        intakeService.syncMailbox({ mailboxId, limit:10 }, admin, {
          trigger: "scheduled",
          scopeKey: scope,
          policyRevision: 1,
          policyLeaseToken: token,
        }),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await db.user.update({
        where: { id: admin.id },
        data: { sysRole: "system_admin" },
      });
    }
  });
});
