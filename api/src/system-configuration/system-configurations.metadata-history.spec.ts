import { ConfigService } from "@nestjs/config";
import {
  PATH_METADATA,
  METHOD_METADATA,
  HEADERS_METADATA,
} from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { RuntimeSettingsService } from "./runtime-settings.service";
import { SystemConfigurationsService } from "./system-configurations.service";
import { SystemConfigurationsController } from "./system-configurations.controller";

function fixture() {
  const rows = new Map<string, any>();
  const actor: any = {
    sysRole: "system_admin",
    status: "active",
    deletedAt: null,
    archivedAt: null,
    isAssessorOnly: false,
  };
  const prisma: any = {
    user: { findFirst: jest.fn(async () => actor) },
    systemConfig: {
      findUnique: jest.fn(async ({ where }) => rows.get(where.key) ?? null),
      findMany: jest.fn(async () => [...rows.values()]),
      upsert: jest.fn(async ({ where, create, update }) => {
        const row = { ...(rows.get(where.key) ?? create), ...update };
        rows.set(where.key, row);
        return row;
      }),
    },
    auditLog: {
      create: jest.fn(),
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
  };
  prisma.$transaction = jest.fn(async (work: any) => work(prisma));
  const config = new ConfigService({
    AI_PROVIDER_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString("base64"),
  });
  const runtime = new RuntimeSettingsService(prisma, config);
  const service = new SystemConfigurationsService(
    prisma,
    config,
    runtime,
    {} as any,
  );
  return { service, runtime, prisma, actor, rows, config };
}

describe("configuration runtime metadata", () => {
  it("reports the installed process revision even when database metadata is newer", async () => {
    const f = fixture();
    await f.service.save("ai-resume", { expectedRevision: 0, values: { AI_RESUME_PARSING_ENABLED: false } }, "admin");
    await f.service.test("ai-resume", { expectedRevision: 1 }, "admin");
    await f.service.apply("ai-resume", { expectedRevision: 1 }, "admin");
    const stored = f.rows.get("integration_configuration:ai-resume");
    stored.value.appliedRevision = 9;
    stored.value.revision = 9;
    expect((await f.service.get("ai-resume", "admin")).runtime.revision).toBe(1);
  });
  it("reports the applied switch and revision, never the newer opposite draft", async () => {
    const f = fixture();
    await f.service.save(
      "ai-resume",
      { expectedRevision: 0, values: { AI_RESUME_PARSING_ENABLED: false } },
      "admin",
    );
    await f.service.test("ai-resume", { expectedRevision: 1 }, "admin");
    await f.service.apply("ai-resume", { expectedRevision: 1 }, "admin");
    await f.service.save(
      "ai-resume",
      { expectedRevision: 1, values: { AI_RESUME_PARSING_ENABLED: true } },
      "admin",
    );
    const view = await f.service.get("ai-resume", "admin");
    expect(view).toMatchObject({
      revision: 2,
      appliedRevision: 1,
      runtime: {
        source: "database",
        revision: 1,
        enabled: false,
        flags: [
          {
            key: "AI_RESUME_PARSING_ENABLED",
            label: expect.any(String),
            enabled: false,
          },
        ],
      },
    });
  });

  it("does not turn missing or invalid deployment switches into disabled state", async () => {
    const f = fixture();
    expect(await f.service.get("ai-resume", "admin")).toMatchObject({
      runtime: {
        source: "none",
        revision: 0,
        enabled: null,
        flags: [{ key: "AI_RESUME_PARSING_ENABLED", enabled: null }],
      },
    });
    f.config.set("AI_RESUME_PARSING_ENABLED", "invalid");
    expect(await f.service.get("ai-resume", "admin")).toMatchObject({
      runtime: { source: "deployment", enabled: null },
    });
    f.config.set("AI_RESUME_PARSING_ENABLED", "false");
    expect(await f.service.get("ai-resume", "admin")).toMatchObject({
      runtime: { source: "deployment", revision: 0, enabled: false },
    });
  });

  it("shows unknown runtime on failed reads without returning the error payload", async () => {
    const f = fixture();
    jest.spyOn(f.runtime, "get").mockImplementation(() => {
      throw new Error("synthetic-private-error");
    });
    const view = await f.service.get("ai-resume", "admin");
    expect(view).toMatchObject({
      runtime: { enabled: null, flags: [{ enabled: null }] },
    });
    expect(JSON.stringify(view)).not.toContain("synthetic-private-error");
  });

  it("keeps both payroll switches independent and does not treat permission confirmation as enablement", async () => {
    const f = fixture();
    f.config.set("PAYROLL_ENABLED", "true");
    f.config.set("PAYROLL_FORMAL_ENABLED", "false");
    expect(await f.service.get("payroll-access", "admin")).toMatchObject({
      runtime: {
        enabled: null,
        flags: [
          { key: "PAYROLL_ENABLED", enabled: true },
          { key: "PAYROLL_FORMAL_ENABLED", enabled: false },
        ],
      },
    });
    f.config.set("DINGTALK_ATTENDANCE_SYNC_ENABLED", "false");
    f.config.set("DINGTALK_ATTENDANCE_WORKFLOW_READ_CONFIRMED", "true");
    expect(await f.service.get("payroll-attendance", "admin")).toMatchObject({
      runtime: {
        enabled: false,
        flags: [{ key: "DINGTALK_ATTENDANCE_SYNC_ENABLED", enabled: false }],
      },
    });
    expect(
      ((await f.service.get("payroll-attendance", "admin")) as any).runtime
        .flags,
    ).toHaveLength(1);
  });

  it("uses each applied mailbox rather than the primary mailbox or draft", async () => {
    const f = fixture();
    const mailbox = await f.service.createMailbox("admin");
    await f.service.test(mailbox.id, { expectedRevision: 1 }, "admin");
    await f.service.apply(mailbox.id, { expectedRevision: 1 }, "admin");
    f.config.set("RECRUITMENT_MAIL_ENABLED", "true");
    const list = await f.service.mailboxes("admin");
    expect(list.find((row) => row.id === mailbox.id)).toMatchObject({
      runtime: { source: "database", revision: 1, enabled: false },
    });
    expect(list.find((row) => row.id === "recruitment-mail")).toMatchObject({
      runtime: { source: "deployment", enabled: true },
    });
  });

  it("retains safe runtime metadata when a draft cannot be read", async () => {
    const f = fixture();
    await f.service.save(
      "ai-resume",
      { expectedRevision: 0, values: { AI_RESUME_PARSING_ENABLED: false } },
      "admin",
    );
    await f.service.test("ai-resume", { expectedRevision: 1 }, "admin");
    await f.service.apply("ai-resume", { expectedRevision: 1 }, "admin");
    f.rows.get("integration_configuration:ai-resume").value.draft =
      "unreadable";
    const status = await f.service.status("admin");
    expect(status.find((row) => row.id === "ai-resume")).toMatchObject({
      verification: "unknown",
      runtime: { source: "database", revision: 1, enabled: false },
    });
  });

  it("reports applied corruption as unknown instead of borrowing a deployment switch", async () => {
    const f = fixture();
    await f.service.save(
      "ai-resume",
      { expectedRevision: 0, values: { AI_RESUME_PARSING_ENABLED: false } },
      "admin",
    );
    await f.service.test("ai-resume", { expectedRevision: 1 }, "admin");
    await f.service.apply("ai-resume", { expectedRevision: 1 }, "admin");
    f.rows.get("integration_configuration:ai-resume").value.applied = "corrupt";
    f.config.set("AI_RESUME_PARSING_ENABLED", "true");
    await f.runtime.reloadApplied();
    expect(await f.service.get("ai-resume", "admin")).toMatchObject({
      runtime: {
        source: "database",
        enabled: null,
        flags: [{ enabled: null }],
      },
    });
  });

  it("does not expose raw runtime credentials or infer enablement from credentials", async () => {
    const f = fixture();
    f.config.set("DINGTALK_APP_SECRET", "synthetic-private-runtime-secret");
    f.config.set("DINGTALK_APP_KEY", "synthetic-private-app-key");
    const view = await f.service.get("dingtalk-login", "admin");
    expect(view).toMatchObject({
      runtime: { source: "deployment", revision: 0, enabled: null, flags: [] },
    });
    expect(JSON.stringify((view as any).runtime)).not.toMatch(
      /synthetic-private|APP_KEY|APP_SECRET/,
    );
  });

  it("does not let an extra mailbox borrow primary deployment credentials before apply", async () => {
    const f = fixture();
    f.config.set("RECRUITMENT_MAIL_ENABLED", "true");
    const mailbox = await f.service.createMailbox("admin");
    expect(mailbox).toMatchObject({
      runtime: { source: "none", revision: 0, enabled: null },
    });
  });

  it("reflects the preview runtime safety override for every mailbox", async () => {
    const f = fixture();
    const mailbox = await f.service.createMailbox("admin");
    f.runtime.install(mailbox.id, 1, { RECRUITMENT_MAIL_ENABLED: true });
    f.config.set("HRM_PREVIEW", "true");
    expect(await f.service.get(mailbox.id, "admin")).toMatchObject({
      runtime: { enabled: false },
    });
  });
});

describe("administrator-only safe configuration history", () => {
  function history(
    f: ReturnType<typeof fixture>,
    id = "dingtalk-login",
    query: any = {},
  ) {
    return (f.service as any).history(id, query, "admin");
  }

  it("registers a private read-only history route", () => {
    const method = (SystemConfigurationsController.prototype as any).history;
    expect(method).toEqual(expect.any(Function));
    expect(Reflect.getMetadata(PATH_METADATA, method)).toBe(":id/history");
    expect(Reflect.getMetadata(METHOD_METADATA, method)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(HEADERS_METADATA, method)).toContainEqual({
      name: "Cache-Control",
      value: "no-store, private",
    });
    expect(
      Reflect.getMetadata("roles", SystemConfigurationsController),
    ).toEqual(["system_admin"]);
  });

  it("normalizes the id, restricts audit scope, and uses a stable bounded page", async () => {
    const f = fixture();
    expect(
      await history(f, "dingtalk-login", { page: "2", pageSize: "10" }),
    ).toEqual({ items: [], total: 0, page: 2, pageSize: 10 });
    const where = {
      entityType: "system_configuration",
      action: {
        in: [
          "configuration_saved",
          "configuration_tested",
          "configuration_applied",
        ],
      },
      newValue: { path: ["id"], equals: "dingtalk-app" },
    };
    expect(f.prisma.auditLog.findMany).toHaveBeenCalledWith({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: 10,
      take: 10,
      select: {
        id: true,
        action: true,
        createdAt: true,
        newValue: true,
        user: { select: { name: true } },
      },
    });
    expect(f.prisma.auditLog.count).toHaveBeenCalledWith({ where });
  });

  it("only returns whitelisted fields even when historical payloads contain hostile values", async () => {
    const f = fixture();
    f.prisma.auditLog.findMany.mockResolvedValue([
      {
        id: "event-1",
        action: "configuration_saved",
        createdAt: new Date("2037-01-01T00:00:00.000Z"),
        user: {
          name: "Fictional Admin",
          email: "private@example.invalid",
          passwordHash: "synthetic-private-hash",
        },
        newValue: {
          id: "dingtalk-app",
          revision: 4,
          appliedRevision: 2,
          actorName: "synthetic-forged-name",
          fields: [
            "DINGTALK_APP_SECRET",
            "DINGTALK_APP_SECRET",
            "JWT_SECRET",
            { DINGTALK_APP_KEY: "synthetic-private-value" },
            "DINGTALK_AGENT_ID",
            "DINGTALK_APP_SECRET=synthetic-private-value",
          ],
          values: { DINGTALK_APP_SECRET: "synthetic-private-value" },
          secret: "synthetic-private-value",
        },
        oldValue: { secret: "synthetic-private-value" },
        ipAddress: "127.0.0.1",
      },
      {
        id: "event-2",
        action: "configuration_tested",
        createdAt: new Date("2036-12-01T00:00:00.000Z"),
        user: null,
        newValue: {
          id: "dingtalk-app",
          revision: "synthetic-private-value",
          appliedRevision: { secret: "synthetic-private-value" },
          fields: "synthetic-private-value",
        },
      },
    ]);
    f.prisma.auditLog.count.mockResolvedValue(2);
    const result = await history(f);
    expect(result).toEqual({
      items: [
        {
          id: "event-1",
          action: "configuration_saved",
          createdAt: new Date("2037-01-01T00:00:00.000Z"),
          actorName: "Fictional Admin",
          revision: 4,
          appliedRevision: 2,
          fields: ["AppSecret", "Agent ID"],
        },
        {
          id: "event-2",
          action: "configuration_tested",
          createdAt: new Date("2036-12-01T00:00:00.000Z"),
          actorName: "未记录",
          revision: null,
          appliedRevision: null,
          fields: [],
        },
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /synthetic-private|synthetic-forged|JWT_SECRET|passwordHash|ipAddress|newValue|oldValue/,
    );
  });

  it("uses exact ids for separate mailboxes and rejects unknown configurations", async () => {
    const f = fixture(),
      id = "recruitment-mail:11111111-2222-4333-8444-555555555555";
    await history(f, id);
    expect(f.prisma.auditLog.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          newValue: { path: ["id"], equals: id },
        }),
      }),
    );
    await expect(history(f, "payroll-secret")).rejects.toMatchObject({
      status: 404,
    });
  });

  it.each([
    null,
    [],
    "synthetic-private-value",
    { revision: -1, appliedRevision: 3, fields: null },
    {
      revision: 1,
      appliedRevision: 2,
      fields: ["DINGTALK_APP_KEY=synthetic-private-value"],
    },
  ])("sanitizes malformed historical payload %j", async (payload) => {
    const f = fixture();
    f.prisma.auditLog.findMany.mockResolvedValue([
      {
        id: "event",
        action: "configuration_saved",
        createdAt: new Date("2037-01-01T00:00:00Z"),
        newValue: payload,
        user: null,
      },
    ]);
    const item = (await history(f)).items[0];
    expect(item.fields).toEqual([]);
    expect(item.appliedRevision).toBeNull();
    expect(item.revision).toBe(
      payload &&
        !Array.isArray(payload) &&
        typeof payload === "object" &&
        payload.revision === 1
        ? 1
        : null,
    );
    expect(JSON.stringify(item)).not.toContain("synthetic-private-value");
  });

  it("does not return database errors or emit an audit when history reads fail", async () => {
    const f = fixture();
    f.prisma.auditLog.findMany.mockRejectedValue(
      new Error("synthetic-private-database-error"),
    );
    await expect(history(f)).rejects.toMatchObject({
      status: 503,
      message: "系统配置暂时不可用，请稍后重试",
    });
    expect(f.prisma.auditLog.create).not.toHaveBeenCalled();
    expect(f.prisma.systemConfig.upsert).not.toHaveBeenCalled();
  });

  it.each([
    { sysRole: "employee" },
    { status: "inactive" },
    { archivedAt: new Date() },
    { deletedAt: new Date() },
    { isAssessorOnly: true },
  ])(
    "rechecks the current administrator before reading any audit %j",
    async (change) => {
      const f = fixture();
      Object.assign(f.actor, change);
      await expect(history(f)).rejects.toMatchObject({ status: 403 });
      expect(f.prisma.auditLog.findMany).not.toHaveBeenCalled();
      expect(f.prisma.auditLog.count).not.toHaveBeenCalled();
    },
  );

  it.each([
    { page: "0" },
    { page: "-1" },
    { page: "1.5" },
    { page: "1e2" },
    { page: "10001" },
    { pageSize: "101" },
    { pageSize: "0" },
    { page: ["1", "2"] },
    { page: { value: "1" } },
    { page: "" },
    { pageSize: "999999999999999999999" },
    { unrelated: "value" },
  ])("rejects invalid or unbounded page parameters %j", async (query) => {
    const f = fixture();
    await expect(history(f, "ai-resume", query)).rejects.toMatchObject({
      status: 400,
    });
    expect(f.prisma.auditLog.findMany).not.toHaveBeenCalled();
  });
});
