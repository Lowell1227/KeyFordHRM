# Resume Intake Manual Attachment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 简历接收简化入口，批量10MiB/人工20MiB并打通原邮件单部件提取、保存、预览、入库，验证后直接上线。
**Architecture:** 原收件/容量/审计事务，IMAP只读单邮件目录和选定部件；共享附件上限与批量上限分开。旧规则默认关闭。
**Tech Stack:** Nest/Prisma/PostgreSQL/MinIO/Vue/Element Plus，无新依赖。
**Spec:** docs/superpowers/specs/2026-12-03-resume-intake-manual20-design.md

## Global Constraints
批量10MiB；人工20MiB；附件最多3份；不改原信、断点及已有正式数据；新增迁移只放宽附件大小检查，不回填业务资料。已有自动保留105/106迁移随本轮上线，先备份并隔离恢复验证；只发布API/Web。

## Review Focus
- 同一配置换账号、UIDVALIDITY变化或原邮件被删：不能取错邮件。
- 一个大信含多个部件或Base64编码：只取指定部件，按解码后真实字节20MiB限制，目录有界。
- 网络/权限/版本在下载期间变化：不绑定错误收件，不丢草稿，不留下无保护对象。
- 手工大附件能预览及入库，批量同大小仍拒绝，解析失败不阻塞手工核对。
- 页签/登记菜单/PC手机及换身份：动作不混淆，切页不自动提取，保持原权限。

### Task 1: Server manual20 and source-bound extraction
**Files:** talent-file-limits.ts; recruitment-alimail-adapter.ts/gateway.ts; recruitment-intakes controller/dto/service; talent-resume client/service; storage quota/service; new migration; API specs.
**Interfaces:** adapter.listAttachments(messageId,receivedAt),readAttachment(messageId,receivedAt,partId); selected gateway same methods; service.mailAttachments(id,user),extractAttachment(id,{expectedRevision,partId},user); GET:id/mail-attachments,POST:id/extract; existing upload gains internal provenance only.
- [ ] RED: 13MiB manual accepted/21 rejected; bulk13 still rejected; exact UID/date/part and decoded-stream bounds; cross-source/version/permission; duplicate and retained candidate file.
- [ ] Implement shared20MiB manual and separate10MiB mail limits; migrate private-file check; bounded IMAP PEEK part and reuse upload/event transaction with current source guards.
- [ ] Focused GREEN and API build; record boundaries.

### Task 2: Quiet UI and terminology
**Files:** recruitment route/menu labels; RecruitmentIntakesView/composable/API/types; small inline extraction panel; shared talent upload limits/copy; Node/Playwright.
- [ ] RED: 添加简历/收取邮件 only primary actions; 登记待收 in更多; 待确认邮件 as tab; extraction list/no implicit writes/20MiB/role and context switching.
- [ ] Implement same routes and state flow, preserve uncertain-upload recovery and drafts; large-file labels across intake/talent.
- [ ] Node/type-build, PC1440/tablet1024/mobile390 mock and real owned backend upload/extract/preview/confirm.

### Task 3: Strict validation, review and release
- [ ] Final whole API and builds; one fresh independent whole-change review, Important fixes RED→GREEN.
- [ ] Fix target commit, inspect main/worktrees; merge only task branch, push main/hash proof; keep original generated WIP separate.
- [ ] Snapshot live protected data and configs; fresh backup/readable+isolated restore/migrations/protection checks; preserve rollback images. Build final API/Web once, publish only affected services.
- [ ] Public health JSON/resources/migrations and real-role read-only smoke; protected-data equality, no mailbox/model/business writes; record implemented/committed/deployed and business pending separately.
