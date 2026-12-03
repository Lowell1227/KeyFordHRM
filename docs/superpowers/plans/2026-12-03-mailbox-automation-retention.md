# Mailbox Automation and Retention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 自动收信、30天安全清理及简约可见的规则/结果，开发隔离预览，不发布。
**Architecture:** 现有Nest调度/收件事务/网关/MinIO；新增邮箱规则与运行表，收件清理生命周期。前端复用进度区和配置页，细节按需展开。
**Tech Stack:** NestJS/Prisma/PostgreSQL/Vue/Element Plus，无新依赖。
**Spec:** docs/superpowers/specs/2026-12-03-mailbox-automation-retention-design.md

## Global Constraints

5分钟10封、30天（从HRM接收开始）、北京时间03:00清理、2GiB材料上限及40MiB批次余量。默认关闭，管理员规则变更，招聘经办只读。正式引用保护、原信只读、保留来源去重。工作区隔离分支codex/mailbox-automation-retention-20261203，原WIP/预览密钥和数据不覆盖；本轮无生产写入或发布。

## Review Focus

- 清理与人才入库/解析并行：共用原收件锁，标记后不能引用，正式/关联/正文型简历始终保护。
- 预览授权过期、规则修订或邮箱来源变化：拒绝保存开启清理，不把旧范围授权用于新邮箱。
- 对象删除失败或进程退出：记录待清理，幂等重试，不能误报释放成功或恢复原材料。
- 并发调度/手动收信、容量边界：原租约复用、每邮箱自动串行，失败暂停，真实进度可见。
- 页面离开/换邮箱/失权：请求隔离，凭据不回显，不自动触发收信或清理。

### Task 1: Policy, run log and guarded material lifecycle

**Files:** schema.prisma/new migration; api/src/talent-pool/recruitment-mail-automation.service.ts and dto/types/controller; recruitment-intakes.service.ts/types; talent-workbench and demand count consumers; integration tests.
**Interfaces:** status(mailboxId,user), preview(mailboxId,user), savePolicy(mailboxId,{expectedRevision,readEnabled,cleanupEnabled,previewToken?},user), runs(mailboxId,page,user); scheduler runDue(now), cleanupMailbox(mailboxId,user). Existing syncMailbox gains internal trigger metadata only, client contract unchanged.
- [x] Write failing integration cases for policy permission/revision/scope-preview binding and30day/ref/delete races; observe RED.
- [x] Add policy/run models, expiration/removal fields and restricted DB transitions; reusable policy auth and lease; mark then remove lifecycle with retry and audit.
- [x] Integrate manual read run records, retained-source guards and material projection; test GREEN including exact references, failure and dedup.
- [x] Commit only task files.

### Task 2: Scheduled reading, quota and cleanup

**Files:** automation service/scheduler tests, gateway adapters only if required, talent-pool.module.ts; storage prefix operation guard.
**Interfaces:** scheduled tick calls saved-policy current actor/scope and original syncMailbox; run records feed status; cleanup lifecycle from Task1.
- [x] RED for disabled defaults/revoked actor/scope change/quota/overlap and failed deletion; confirm no external reads under preview gate.
- [x] Every-minute dispatcher executes due5min reads and daily03:00 cleanup; single-policy dispatch/heartbeat lease, existing mailbox lease, bounded batches and30day run log prune.
- [x] GREEN, related API tests/build; update ledger with remaining boundary evidence.
- [x] Commit.

### Task 3: Quiet, compact UI and delivery

**Files:** mailbox automation API/types, settings small panel, run-history drawer, existing progress/intake detail composables and presentation; Node/Playwright tests.
**Interfaces:** status and run records from Task1; only administrator updates rules; no auto HTTP writes on page entry.
- [x] RED for compact status, settings/preview/save, expired material messaging, role/identity switching and PC/mobile.
- [x] Implement existing surface integration and bounded paginated history; add expiry guidance and read-only expired handling, preserve unsaved navigation.
- [x] Full API and builds/types, focused frontend checks, real isolated backend three widths including storage deletion/policy ticks with fictional providers. Independent whole-branch review and RED/GREEN correction if needed.
- [x] Commit, fixed preview handoff, project-memory status; retain source/run evidence. Production and business acceptance remain distinct and pending.

验收记录：docs/acceptance/2026-12-03-mailbox-automation-retention-preview.md。最终API312套6315项、Node101项、针对性UI7项、两端构建及真实隔离后端三屏通过。独立评审与一次修复已完成，40MiB批次不独占及慢任务状态估计的小项明确记录；无生产发布或业务签收。
