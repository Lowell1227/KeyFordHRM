import { assertScheduledModuleCapability, ModuleSession } from '@/auth/current-module-capability';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { Prisma, RecruitmentMailboxAutomation } from "@prisma/client";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { PrismaService } from "@/prisma/prisma.service";
import { StorageService } from "@/storage/storage.service";
import {
  INTAKE_BATCH_RESERVE,
  INTAKE_MATERIAL_LIMIT,
  materialUsage,
} from "@/storage/intake-storage-quota";
import type { AuthUser } from "@/common/types/auth.types";
import { RecruitmentMailboxGateway } from "./recruitment-mail-gateway";
import { RecruitmentIntakesService } from "./recruitment-intakes.service";
import {
  assertRecruitmentEditor,
  isCurrentRecruitmentActor,
  recruitmentActorSelect,
} from "./talent-recruitment-policy";
import { recruitmentSourceTx } from "./recruitment-postings.service";
import { SaveMailboxAutomationDto } from "./recruitment-mail-automation.dto";

const DAY = 86400000,
  RETENTION_DAYS = 30;
const nextCleanup = (now: Date) => {
  const next = new Date(now);
  next.setUTCHours(19, 0, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
};
@Injectable()
export class RecruitmentMailAutomationService {
  private readonly logger = new Logger(RecruitmentMailAutomationService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly config: ConfigService,
    private readonly gateway: RecruitmentMailboxGateway,
    private readonly intakes: RecruitmentIntakesService,
    private readonly storage: StorageService,
  ) {}
  private async actor(
    db: Prisma.TransactionClient | PrismaService,
    user: ModuleSession,
    admin = false,
  ) {
    await assertRecruitmentEditor(db, user as AuthUser);
    const actor = await db.user.findUnique({
      where: { id: user.id },
      select: recruitmentActorSelect,
    });
    if (
      !actor ||
      !isCurrentRecruitmentActor(actor) ||
      (admin && actor.sysRole !== "system_admin")
    )
      throw new ForbiddenException("仅当前系统管理员可维护自动收信与清理规则");
    return actor as AuthUser;
  }
  private async backgroundActor(id: string): Promise<AuthUser> {
    const actor = await assertScheduledModuleCapability(this.db, id, 'recruitment_edit');
    if (actor.sysRole !== 'system_admin') throw new ForbiddenException('自动收信授权已失效');
    return { ...actor, loginMode: 'formal', authMethod: actor.accountType === 'service' ? 'service' : 'password' };
  }
  private selection(id: string) {
    if (!/^recruitment-mail(?::[0-9a-f-]{36})?$/.test(id))
      throw new BadRequestException("邮箱标识无效");
    const item = this.gateway.choices().find((v) => v.id === id);
    if (!item) throw new BadRequestException("招聘邮箱不存在");
    return this.gateway.select(id);
  }
  private scopeWhere(id: string, scope: string) {
    return Prisma.sql`i.mailbox_key=${scope}`;
  }
  private async materials(id: string, scope: string, now = new Date()) {
    const rows = await this.db.$queryRaw<
      Array<{ id: string; protected: boolean; bytes: bigint }>
    >`SELECT i.id,
   (i.candidate_id IS NOT NULL OR i.application_id IS NOT NULL OR i.associated_to_id IS NOT NULL OR i.parse_status='processing'
    OR EXISTS(SELECT 1 FROM recruitment_intake_events e WHERE e.intake_id=i.id AND e.action IN ('undo_merge','undo_merge_source') AND e.created_at>${new Date(now.getTime()-RETENTION_DAYS*DAY)})
    OR EXISTS(SELECT 1 FROM recruitment_intakes r WHERE r.associated_to_id=i.id)
    OR EXISTS(SELECT 1 FROM recruitment_intake_files f JOIN talent_resume_files t ON t.object_key=f.object_key WHERE f.intake_id=i.id)
    OR EXISTS(SELECT 1 FROM recruitment_intake_files f JOIN recruitment_intake_files other ON other.object_key=f.object_key AND other.intake_id<>i.id JOIN recruitment_intakes origin ON origin.id=other.intake_id WHERE f.intake_id=i.id AND origin.material_removed_at IS NULL)) AS protected,
   (SELECT coalesce(sum(file_size),0) FROM recruitment_intake_files WHERE intake_id=i.id)::bigint AS bytes
   FROM recruitment_intakes i WHERE i.transport='email' AND i.created_at<=${new Date(now.getTime() - RETENTION_DAYS * DAY)} AND i.material_removed_at IS NULL
   AND ${this.scopeWhere(id, scope)} AND (i.body_text IS NOT NULL OR i.material_expired_at IS NOT NULL OR EXISTS(SELECT 1 FROM recruitment_intake_files f WHERE f.intake_id=i.id)) ORDER BY i.created_at,i.id`;
    return rows;
  }
  private signed(value: unknown) {
    const text = Buffer.from(JSON.stringify(value)).toString("base64url"),
      secret = this.config.getOrThrow<string>("JWT_SECRET");
    return (
      text + "." + createHmac("sha256", secret).update(text).digest("base64url")
    );
  }
  private async orphaned(scope: string) {
    return this.db.$queryRaw<
      Array<{ objectKey: string; fileSize: number }>
    >`SELECT o.object_key AS "objectKey",o.file_size AS "fileSize" FROM recruitment_material_objects o WHERE o.scope_key=${scope} AND o.created_at<=${new Date(Date.now() - RETENTION_DAYS * DAY)} AND o.removed_at IS NULL AND o.object_key LIKE 'recruitment-intake/%'
    AND NOT EXISTS(SELECT 1 FROM recruitment_intake_files f WHERE f.object_key=o.object_key) AND NOT EXISTS(SELECT 1 FROM talent_resume_files t WHERE t.object_key=o.object_key) ORDER BY o.created_at,o.object_key`;
  }
  private approval(
    token: string | undefined,
    id: string,
    scope: string,
    revision: number,
    actorId: string,
  ) {
    try {
      const [text, signature, ...extra] = (token ?? "").split(".");
      if (extra.length || !signature) throw Error();
      const expected = createHmac(
          "sha256",
          this.config.getOrThrow<string>("JWT_SECRET"),
        )
          .update(text)
          .digest(),
        actual = Buffer.from(signature, "base64url");
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      )
        throw Error();
      const p = JSON.parse(Buffer.from(text, "base64url").toString());
      if (
        p.id !== id ||
        p.scope !== scope ||
        p.revision !== revision ||
        p.actorId !== actorId ||
        p.expires < Date.now()
      )
        throw Error();
    } catch {
      throw new ConflictException("请先查看当前清理范围，再保存开启清理规则");
    }
  }
  async preview(id: string, user: AuthUser) {
    await this.actor(this.db, user, true);
    const selected = this.selection(id),
      policy = await this.db.recruitmentMailboxAutomation.findUnique({
        where: { mailboxId: id },
      }),
      rows = await this.materials(id, selected.sourceKey);
    const eligible = rows.filter((r) => !r.protected),
      orphaned = await this.orphaned(selected.sourceKey);
    return {
      eligible: eligible.length,
      orphaned: orphaned.length,
      protected: rows.length - eligible.length,
      bytes: eligible.reduce((n, r) => n + Number(r.bytes), 0),
      retentionDays: RETENTION_DAYS,
      token: this.signed({
        id,
        scope: selected.sourceKey,
        revision: policy?.revision ?? 0,
        actorId: user.id,
        expires: Date.now() + 15 * 60000,
      }),
    };
  }
  async status(id: string, user: AuthUser) {
    await this.actor(this.db, user);
    if (
      !/^recruitment-mail(?::[0-9a-f-]{36})?$/.test(id) ||
      !this.gateway.choices().some((v) => v.id === id)
    )
      throw new BadRequestException("招聘邮箱不存在");
    const policy = await this.db.recruitmentMailboxAutomation.findUnique({
        where: { mailboxId: id },
      }),
      usage = await materialUsage(this.db);
    let reason = policy?.pausedReason ?? null;
    if (policy && (policy.readEnabled || policy.cleanupEnabled)) {
      try {
        const current = this.selection(id);
        if (
          current.sourceKey !== policy.scopeKey ||
          current.stateId !== policy.stateId
        )
          reason = "邮箱范围已变化，请管理员重新核对规则";
        await this.backgroundActor(policy.authorizedById);
      } catch {
        reason = "邮箱配置或自动任务授权已失效，请管理员核对";
      }
    }
    const choice = this.gateway.choices().find((v) => v.id === id);
    return {
      revision: policy?.revision ?? 0,
      ready: !!(choice?.enabled && choice.configured),
      readEnabled: policy?.readEnabled ?? false,
      cleanupEnabled: policy?.cleanupEnabled ?? false,
      pausedReason: reason,
      intervalMinutes: 5,
      retentionDays: RETENTION_DAYS,
      cleanupTime: "03:00",
      usage,
      nextReadAt:
        policy?.readEnabled && !reason
          ? (policy.nextReadAt?.toISOString() ?? null)
          : null,
      nextCleanupAt: policy?.cleanupEnabled
        ? (policy.nextCleanupAt?.toISOString() ?? null)
        : null,
    };
  }
  async savePolicy(
    id: string,
    input: SaveMailboxAutomationDto,
    user: AuthUser,
  ) {
    if (
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 0 ||
      typeof input.readEnabled !== "boolean" ||
      typeof input.cleanupEnabled !== "boolean"
    )
      throw new BadRequestException("规则格式无效");
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('recruitment-mail-automation-policy',0))`;
      await tx.$queryRaw`SELECT id FROM users WHERE id=${user.id}::uuid FOR SHARE`;
      await this.actor(tx, user, true);
      const old = await tx.recruitmentMailboxAutomation.findUnique({
        where: { mailboxId: id },
      });
      if ((old?.revision ?? 0) !== input.expectedRevision)
        throw new ConflictException("规则已更新，请刷新后重试");
      const selected =
        !input.readEnabled && !input.cleanupEnabled && old
          ? { sourceKey: old.scopeKey, stateId: old.stateId }
          : this.selection(id);
      if (old?.leaseUntil && old.leaseUntil > new Date())
        throw new ConflictException("当前任务正在执行，请结束后再修改规则");
      if (
        input.cleanupEnabled &&
        (!old?.cleanupEnabled ||
          old.scopeKey !== selected.sourceKey ||
          old.authorizedById !== user.id)
      )
        this.approval(
          input.previewToken,
          id,
          selected.sourceKey,
          input.expectedRevision,
          user.id,
        );
      const now = new Date(),
        data = {
          revision: (old?.revision ?? 0) + 1,
          readEnabled: input.readEnabled,
          cleanupEnabled: input.cleanupEnabled,
          authorizedById: user.id,
          scopeKey: selected.sourceKey,
          stateId: selected.stateId,
          leaseToken: null,
          leaseUntil: null,
          nextReadAt: input.readEnabled
            ? new Date(now.getTime() + 5 * 60000)
            : null,
          nextCleanupAt: input.cleanupEnabled ? nextCleanup(now) : null,
          cleanupApprovedAt: input.cleanupEnabled
            ? (old?.cleanupApprovedAt ?? now)
            : null,
          pausedReason: null,
          updatedAt: now,
        };
      await tx.recruitmentMailboxAutomation.upsert({
        where: { mailboxId: id },
        create: { mailboxId: id, ...data },
        update: data,
      });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "mailbox_automation_updated",
          entityType: "recruitment_mailbox",
          newValue: {
            mailboxId: id,
            readEnabled: input.readEnabled,
            cleanupEnabled: input.cleanupEnabled,
            retentionDays: RETENTION_DAYS,
            revision: data.revision,
          },
        },
      });
    }, recruitmentSourceTx);
    return this.status(id, user);
  }
  async runs(id: string, page: number, user: AuthUser) {
    await this.actor(this.db, user);
    if (!this.gateway.choices().some((v) => v.id === id))
      throw new BadRequestException("招聘邮箱不存在");
    page = Number.isInteger(page) && page > 0 ? Math.min(page, 10000) : 1;
    const where = {
      mailboxId: id,
      startedAt: { gte: new Date(Date.now() - 30 * DAY) },
    };
    const [items, total] = await this.db.$transaction([
      this.db.recruitmentMailboxRun.findMany({
        where,
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        take: 20,
        skip: (page - 1) * 20,
      }),
      this.db.recruitmentMailboxRun.count({ where }),
    ]);
    const actors = await this.db.user.findMany({
        where: { id: { in: [...new Set(items.map((r) => r.actorId))] } },
        select: { id: true, name: true },
      }),
      names = new Map(actors.map((a) => [a.id, a.name]));
    return {
      items: items.map(({ actorId, ...r }) => ({
        ...r,
        actorName: names.get(actorId) ?? null,
        status:
          r.status === "running" &&
          r.startedAt.getTime() < Date.now() - 10 * 60000
            ? "interrupted"
            : r.status,
        startedAt: r.startedAt.toISOString(),
        finishedAt: r.finishedAt?.toISOString() ?? null,
      })),
      total,
      page,
      pageSize: 20,
    };
  }
  private async valid(policy: RecruitmentMailboxAutomation) {
    const user = await this.backgroundActor(policy.authorizedById),
      selected = this.selection(policy.mailboxId);
    if (
      selected.sourceKey !== policy.scopeKey ||
      selected.stateId !== policy.stateId
    )
      throw new ConflictException("邮箱范围已变化，请重新核对规则");
    return user;
  }
  async cleanupMailbox(
    id: string,
    user: AuthUser,
    execution?: { token: string },
  ) {
    await this.actor(this.db, user, true);
    const policy = await this.db.recruitmentMailboxAutomation.findUnique({
      where: { mailboxId: id },
    });
    if (!policy?.cleanupEnabled) throw new ConflictException("定期清理未启用");
    await this.valid(policy);
    const run = await this.db.recruitmentMailboxRun.create({
      data: {
        mailboxId: id,
        kind: "cleanup",
        trigger: "scheduled",
        status: "running",
        actorId: user.id,
      },
    });
    let removed = 0,
      failed = 0,
      bytes = 0,
      protectedCount = 0;
    const owned = async () => {
      if (execution) {
        const current = await this.db.recruitmentMailboxAutomation.findUnique({
          where: { mailboxId: id },
        });
        if (
          current?.leaseToken !== execution.token ||
          current.revision !== policy.revision ||
          !current.leaseUntil ||
          current.leaseUntil <= new Date()
        )
          throw new ConflictException("清理任务已中断");
      }
    };
    let pending = 0,
      orphanedRemoved = 0;
    try {
      const candidates = await this.materials(id, policy.scopeKey);
      protectedCount = candidates.filter((r) => r.protected).length;
      const eligible = candidates.filter((r) => !r.protected);
      pending = Math.max(0, eligible.length - 100);
      for (const candidate of eligible.slice(0, 100)) {
        await owned();
        const files = await this.db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('recruitment-intake-ledger',0))`;
          await tx.$queryRaw`SELECT id FROM users WHERE id=${user.id}::uuid FOR SHARE`;
          await this.actor(tx, user, true);
          await this.valid(policy);
          await tx.$queryRaw`SELECT id FROM recruitment_intakes WHERE id=${candidate.id}::uuid FOR UPDATE`;
          const row = await tx.recruitmentIntake.findUniqueOrThrow({
            where: { id: candidate.id },
            include: { files: true },
          });
          if (row.mailboxKey !== policy.scopeKey)
            throw new ConflictException("材料来源与当前清理授权不一致");
          const keys = row.files.map((f) => f.objectKey),
            refs = await tx.talentResumeFile.count({
              where: { objectKey: { in: keys } },
            }),
            otherFiles = await tx.recruitmentIntakeFile.count({
              where: {
                objectKey: { in: keys },
                intakeId: { not: row.id },
                intake: { materialRemovedAt: null },
              },
            });
          if (
            row.candidateId ||
            row.applicationId ||
            row.associatedToId ||
            row.parseStatus === "processing" ||
            (await tx.recruitmentIntakeEvent.count({where:{intakeId:row.id,action:{in:['undo_merge','undo_merge_source']},createdAt:{gt:new Date(Date.now()-RETENTION_DAYS*DAY)}}})) ||
            refs ||
            otherFiles ||
            (await tx.recruitmentIntake.count({
              where: { associatedToId: row.id },
            }))
          ) {
            protectedCount++;
            return null;
          }
          if (row.materialRemovedAt) return null;
          if (!row.materialExpiredAt) {
            await tx.$executeRaw`SELECT set_config('app.recruitment_retention','on',true)`;
            await tx.recruitmentIntake.update({
              where: { id: row.id },
              data: {
                bodyText: null,
                parseResult: Prisma.DbNull,
                materialExpiredAt: new Date(),
                revision: { increment: 1 },
                updatedAt: new Date(),
              },
            });
            await tx.recruitmentIntakeEvent.create({
              data: {
                intakeId: row.id,
                revision: row.revision + 1,
                actorId: user.id,
                action: "expire_intake_material",
                metadata: { rule: "30_days", trigger: "scheduled" },
              },
            });
          }
          return row.files;
        }, recruitmentSourceTx);
        if (!files) continue;
        try {
          for (const file of files) {
            await owned();
            if (!file.objectKey.startsWith("recruitment-intake/"))
              throw new Error("Invalid storage scope");
            await this.storage.removeObject(file.objectKey);
          }
          await this.db.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT set_config('app.recruitment_retention','on',true)`;
            await tx.recruitmentIntake.update({
              where: { id: candidate.id },
              data: {
                materialRemovedAt: new Date(),
                revision: { increment: 1 },
                updatedAt: new Date(),
              },
            });
          });
          removed++;
          bytes += files.reduce((n, f) => n + f.fileSize, 0);
        } catch {
          failed++;
        }
      }
      const orphans = await this.orphaned(policy.scopeKey);
      pending += Math.max(0, orphans.length - 100);
      for (const object of orphans.slice(0, 100)) {
        try {
          await owned();
          const eligible = await this.db.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('recruitment-intake-ledger',0))`;
            await this.actor(tx, user, true);
            await this.valid(policy);
            const reserved = await tx.recruitmentMaterialObject.findUnique({
              where: { objectKey: object.objectKey },
            });
            if (
              !reserved ||
              reserved.scopeKey !== policy.scopeKey ||
              reserved.removedAt ||
              reserved.createdAt > new Date(Date.now() - RETENTION_DAYS * DAY)
            )
              return false;
            if (
              (await tx.recruitmentIntakeFile.count({
                where: { objectKey: object.objectKey },
              })) ||
              (await tx.talentResumeFile.count({
                where: { objectKey: object.objectKey },
              }))
            )
              return false;
            await tx.recruitmentMaterialObject.update({
              where: { objectKey: object.objectKey },
              data: { expiredAt: reserved.expiredAt ?? new Date() },
            });
            return true;
          }, recruitmentSourceTx);
          if (eligible) {
            await owned();
            await this.storage.removeObject(object.objectKey);
            orphanedRemoved++;
            bytes += object.fileSize;
          }
        } catch {
          failed++;
        }
      }
    } catch {
      failed++;
    }
    await this.db.recruitmentMailboxRun.update({
      where: { id: run.id },
      data: {
        status: failed ? "partial" : "completed",
        finishedAt: new Date(),
        counts: {
          removed,
          bytes,
          failed,
          pending,
          orphaned: orphanedRemoved,
          protected: protectedCount,
        },
        message: failed
          ? "部分材料未清理，将在下次重试；原件和业务引用仍受保护"
          : pending
            ? "本批清理100份，剩余材料将在后续批次处理"
            : null,
      },
    });
    return {
      removed,
      bytes,
      failed,
      pending,
      orphaned: orphanedRemoved,
      protected: protectedCount,
    };
  }
  @Cron("* * * * *") async scheduledTick() {
    if (
      this.config.get("NODE_ENV") !== "production" ||
      this.config.get("HRM_PREVIEW") === "true"
    )
      return;
    try {
      await this.runDue(new Date());
    } catch {
      this.logger.warn("自动收信调度未完成，保留断点等待检查");
    }
  }
  async runDue(now: Date) {
    for (let batch = 0; batch < 20; batch++) {
      const token = randomUUID();
      const policy = await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('recruitment-mail-automation-policy',0))`;
        const [lock] = await tx.$queryRaw<
          Array<{ locked: boolean }>
        >`SELECT pg_try_advisory_xact_lock(hashtextextended('recruitment-mail-dispatch',0)) AS locked`;
        if (!lock.locked) return null;
        const row = await tx.recruitmentMailboxAutomation.findFirst({
          where: {
            OR: [
              {
                readEnabled: true,
                pausedReason: null,
                nextReadAt: { lte: now },
              },
              { cleanupEnabled: true, nextCleanupAt: { lte: now } },
            ],
            AND: [
              {
                OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
              },
            ],
          },
          orderBy: { mailboxId: "asc" },
        });
        if (row)
          await tx.recruitmentMailboxAutomation.update({
            where: { mailboxId: row.mailboxId },
            data: {
              leaseToken: token,
              leaseUntil: new Date(Date.now() + 180000),
            },
          });
        return row;
      });
      if (!policy) break;
      const heartbeat = setInterval(() => {
        void this.db.recruitmentMailboxAutomation
          .updateMany({
            where: {
              mailboxId: policy.mailboxId,
              leaseToken: token,
              revision: policy.revision,
            },
            data: { leaseUntil: new Date(Date.now() + 180000) },
          })
          .catch(() => {});
      }, 30000);
      heartbeat.unref();
      let reason: string | null = null,
        cleanupPending = false,
        readAttempted = false;
      const startedAt = new Date();
      try {
        const user = await this.valid(policy);
        if (
          policy.cleanupEnabled &&
          policy.nextCleanupAt &&
          policy.nextCleanupAt <= now
        )
          cleanupPending = !!(
            await this.cleanupMailbox(policy.mailboxId, user, { token })
          ).pending;
        if (
          policy.readEnabled &&
          !policy.pausedReason &&
          policy.nextReadAt &&
          policy.nextReadAt <= now
        ) {
          if (
            (await materialUsage(this.db)).bytes + INTAKE_BATCH_RESERVE >
            INTAKE_MATERIAL_LIMIT
          )
            reason = "收件材料已达2GB保护上限，请核对清理后恢复";
          else {
            readAttempted = true;
            const result = await this.intakes.syncMailbox(
              { mailboxId: policy.mailboxId, limit: 10 },
              user,
              {
                trigger: "scheduled",
                scopeKey: policy.scopeKey,
                policyRevision: policy.revision,
                policyLeaseToken: token,
              },
            );
            if (result.failed || !result.complete)
              reason = "自动收信部分失败，请核对结果后恢复";
          }
        }
      } catch (error) {
        if (
          !(
            error instanceof ConflictException &&
            error.message.startsWith("已有邮箱同步")
          )
        )
          reason = "自动收信或授权核验失败，请管理员检查后恢复";
      } finally {
        clearInterval(heartbeat);
        await this.db.recruitmentMailboxAutomation.updateMany({
          where: {
            mailboxId: policy.mailboxId,
            leaseToken: token,
            revision: policy.revision,
          },
          data: {
            leaseToken: null,
            leaseUntil: null,
            ...(reason ? { pausedReason: reason } : {}),
            ...(policy.nextReadAt && policy.nextReadAt <= now
              ? { nextReadAt: new Date(now.getTime() + 5 * 60000) }
              : {}),
            ...(policy.nextCleanupAt && policy.nextCleanupAt <= now
              ? {
                  nextCleanupAt: cleanupPending
                    ? new Date(now.getTime() + 5 * 60000)
                    : nextCleanup(now),
                }
              : {}),
          },
        });
      }
      if (
        reason &&
        (!readAttempted ||
          !(await this.db.recruitmentMailboxRun.count({
            where: {
              mailboxId: policy.mailboxId,
              kind: "read",
              startedAt: { gte: startedAt },
            },
          })))
      )
        await this.db.recruitmentMailboxRun.create({
          data: {
            mailboxId: policy.mailboxId,
            kind: policy.readEnabled ? "read" : "cleanup",
            trigger: "scheduled",
            status: "paused",
            actorId: policy.authorizedById,
            finishedAt: new Date(),
            message: reason,
          },
        });
    }
    await this.db.recruitmentMailboxRun.deleteMany({
      where: { startedAt: { lt: new Date(now.getTime() - 30 * DAY) } },
    });
  }
}
