import { test, expect } from "@playwright/test";
for (const width of [1440, 1024, 390])
  test(`quiet automation rules and expired-material safety at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem("token", "fictional-automation");
      localStorage.setItem("expiresAt", String(Date.now() + 600000));
    });
    let policy = {
      revision: 0,
      ready: true,
      readEnabled: false,
      cleanupEnabled: false,
      pausedReason: null,
      intervalMinutes: 5,
      retentionDays: 30,
      cleanupTime: "03:00",
      usage: { bytes: 1024, limitBytes: 2147483648 },
      nextReadAt: null as string | null,
      nextCleanupAt: null as string | null,
    };
    const writes: string[] = [];
    await page.route("**/api/v1/**", async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname.replace("/api/v1", "");
      let data: unknown = { items: [], total: 0 };
      if (req.method() !== "GET") writes.push(path);
      if (path === "/auth/me")
        data = {
          id: "admin",
          name: "虚构管理员",
          sysRole: "system_admin",
          hrCapabilities: ["recruitment_edit"],
          businessCapabilities: {},
        };
      if (path === "/system/configurations/recruitment-mail")
        data = {
          id: "recruitment-mail",
          title: "招聘邮箱",
          revision: 1,
          appliedRevision: 1,
          source: "database",
          encryptionReady: true,
          verification: "passed",
          testKind: "connection",
          fields: [
            {
              key: "RECRUITMENT_MAIL_ACCOUNT",
              label: "邮箱账号",
              type: "text",
              value: "fictional@example.invalid",
              configured: true,
              required: true,
            },
          ],
        };
      if (path === "/recruitment-mailboxes/recruitment-mail/automation") {
        if (req.method() === "PUT") {
          const body = req.postDataJSON();
          expect(body).toMatchObject({
            expectedRevision: 0,
            readEnabled: true,
            cleanupEnabled: true,
            previewToken: "fictional-preview",
          });
          policy = {
            ...policy,
            revision: 1,
            readEnabled: true,
            cleanupEnabled: true,
            nextReadAt: "2037-01-02T00:05:00Z",
            nextCleanupAt: "2037-01-02T19:00:00Z",
          };
        }
        data = policy;
      }
      if (path.endsWith("/automation/preview"))
        data = {
          eligible: 2,
          protected: 1,
          bytes: 512,
          retentionDays: 30,
          token: "fictional-preview",
        };
      if (path.endsWith("/automation/runs"))
        data = {
          items: [
            {
              id: "run",
              kind: "cleanup",
              trigger: "scheduled",
              status: "partial",
              startedAt: "2037-01-01T19:00:00Z",
              finishedAt: "2037-01-01T19:01:00Z",
              counts: { removed: 2, failed: 1, protected: 1, bytes: 512 },
              message: "部分材料未清理，将在下次重试",
            },
          ],
          total: 1,
          page: 1,
          pageSize: 20,
        };
      if (path === "/recruitment-intakes/mailboxes")
        data = [
          {
            id: "recruitment-mail",
            name: "虚构邮箱",
            enabled: true,
            configured: true,
            lastSyncedAt: "2037-01-01T00:00:00Z",
          },
        ];
      if (path === "/recruitment-intakes/mailbox/status")
        data = {
          configured: true,
          lastSyncedAt: "2037-01-01T00:00:00Z",
          progress: null,
        };
      if (path === "/recruitment-intakes/expired")
        data = {
          id: "expired",
          revision: 3,
          state: "pending_review",
          transport: "email",
          materialExpiredAt: "2037-01-01T00:00:00Z",
          materialRemovedAt: "2037-01-01T00:00:00Z",
          candidateDraft: { name: "虚构到期候选人" },
          ownerId: "admin",
          files: [],
          associatedFromIds: [],
          issues: [],
          parseStatus: "idle",
          createdAt: "2036-12-01T00:00:00Z",
          updatedAt: "2037-01-01T00:00:00Z",
          mail: {
            receivedAt: "2036-12-01T00:00:00Z",
            subject: "虚构简历",
            bodyText: "",
            mailboxName: "虚构邮箱",
          },
        };
      await route.fulfill({ json: { code: 0, data } });
    });
    await page.goto(
      "/system/configurations/recruitment-mail?mailbox=recruitment-mail",
    );
    const panel = page.getByRole("region", {
      name: "自动收信与清理",
      exact: true,
    });
    await expect(panel).toBeVisible();
    await expect(
      panel.getByText("每5分钟接收新邮件", { exact: false }),
    ).toBeVisible();
    await panel
      .getByRole("switch", { name: "自动收信", exact: true })
      .locator("..")
      .click();
    await panel
      .getByRole("switch", { name: "定期清理", exact: true })
      .locator("..")
      .click();
    await panel.getByRole("button", { name: "保存规则", exact: true }).click();
    const preview = page.getByRole("dialog", {
      name: "开启定期清理",
      exact: true,
    });
    await expect(preview).toContainText("2 份");
    await expect(preview).toContainText("1 份");
    await expect(preview).toContainText("原邮箱邮件不动");
    await preview
      .getByRole("button", { name: "保存并开启", exact: true })
      .click();
    await expect(panel.getByText("规则已保存", { exact: false })).toBeVisible();
    await panel.getByRole("button", { name: "运行记录", exact: true }).click();
    const history = page.getByRole("dialog", { name: "运行记录", exact: true });
    await expect(history).toContainText("自动清理");
    await expect(history).toContainText("部分失败");
    await expect(history).toContainText("受保护 1"); await expect(history.getByRole("combobox")).toHaveCount(0);
    await history.getByRole("button", { name: "关闭", exact: true }).click();
    await page.goto("/recruitment/intakes?intakeId=expired");
    await expect(
      page.getByRole("region", { name: "邮箱读取进度", exact: true }),
    ).toContainText("自动收信：已开启");
    const detail = page.getByRole("dialog", {
      name: "简历收件详情",
      exact: true,
    });
    await expect(detail).toContainText("原收件材料已清理");
    await expect(
      detail.getByRole("textbox", { name: "候选人姓名", exact: true }),
    ).toHaveCount(0);
    await expect(
      detail.getByRole("button", { name: "解析简历", exact: true }),
    ).toHaveCount(0);
    expect(writes).toEqual([
      "/recruitment-mailboxes/recruitment-mail/automation/preview",
      "/recruitment-mailboxes/recruitment-mail/automation",
    ]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
  });

test("quarantined notification text does not enable retrying resume parsing", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("token", "fictional");
    localStorage.setItem("expiresAt", String(Date.now() + 600000));
  });
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = { items: [], total: 0 };
    if (path.endsWith("/auth/me"))
      data = {
        id: "admin",
        name: "虚构管理员",
        sysRole: "system_admin",
        hrCapabilities: ["recruitment_edit"],
        businessCapabilities: {},
      };
    if (path.endsWith("/recruitment-intakes/quarantined"))
      data = {
        id: "quarantined",
        revision: 1,
        state: "needs_material",
        transport: "email",
        candidateDraft: {},
        ownerId: "admin",
        files: [],
        associatedFromIds: [],
        issues: ["file_too_large", "notification_only"],
        parseStatus: "failed",
        createdAt: "2037-01-01T00:00:00Z",
        updatedAt: "2037-01-01T00:00:00Z",
        mail: {
          subject: "虚构投递",
          receivedAt: "2037-01-01T00:00:00Z",
          bodyText: "平台通知，并非简历正文",
        },
      };
    if (path.endsWith("/mailboxes")) data = [];
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto("/recruitment/intakes?intakeId=quarantined");
  const detail = page.getByRole("dialog", {
    name: "简历收件详情",
    exact: true,
  });
  await expect(
    detail.getByRole("button", { name: "重试解析", exact: true }),
  ).toBeDisabled();
});
