# Recruitment Demand Logical Deletion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Track evidence here rather than creating a second plan.

**Goal:** Remove deleted recruitment demands from current business queues without destroying approval, capacity, application, interview or onboarding history.

**Architecture:** Extend the existing demand model and recruitment lifecycle service. Reuse recruitment editor authorization, the shared demand ledger lock, revision checks and append-only events. Current readers exclude deleted demands; historical reads remain within existing permissions.

**Tech Stack:** NestJS, Prisma/PostgreSQL, Vue 3/Element Plus, Jest and Playwright. No new dependencies or permission grants.

**Spec:** Approved conversation on 2026-12-02; the design below records that decision.

## Design and Boundaries

- Add deletion timestamp, actor and required reason; retain source approval state and frozen application snapshots.
- Existing recruitment editors can delete with a reason and explicit confirmation. Recheck current authorization after acquiring the existing ledger lock. Do not add account grants.
- Use the current revision; reject stale changes without losing the reason. Retrying an already completed deletion is idempotent and creates no duplicate event.
- Current demand lists, review/returned workbench queues and all new-association pickers exclude deleted demands. A separate deleted-record filter and existing historical detail links retain authorized audit access.
- Deleted demands cannot be edited, reviewed, refreshed, remapped, given new tracking updates, selected for new intent, or used for a new hiring submission. Synchronization must not resurrect or overwrite a deleted source instance.
- Existing submitted applications, accept/termination capacity events, interviews, onboarding and employee records are not deleted or terminated by this operation.
- Keep source and approval events append-only. Add database guards, never disable triggers. No restore action or batch-delete UI in this first increment.
- Production cleanup is limited to the exact six previously identified demand IDs after fresh inspection, backup and successful deployment. Preserve newer records and the previously excluded candidate workflow. Do not touch the two intake histories or old backups.

## Baseline and Risk

- Worktree: `performance-response-fix-20261126/HRM`; feature branch `codex/recruitment-demand-logical-delete-20261202` from live main `4f405edc`.
- Production observed API/Web `c49057f9`; six target demands still exist, five approved and one pending, with one accepted application reference and no effective onboarding reference. These are dated observations, not future release assertions.
- Strict risk tier: schema, authorization, workflow eligibility and shared source synchronization. Full API suite plus focused real PostgreSQL ordering and PC/mobile flows required.
- Other worktrees, the existing preview and production services are protected. No real external notifications or platform writes.

## Task 1: Safe Model, Deletion and Eligibility

Files: `api/prisma/schema.prisma`, a new migration, `recruitment-lifecycle.{dto,controller,service}.ts`, `recruitment-demands.{dto,service}.ts`, `talent-workbench.service.ts`, source/intent callers and focused tests.

- [x] Add failing tests for revision/reason, current authorization, idempotence, default visibility, historical detail and new hiring refusal.
- [x] Add model metadata and SQL invariants; implement deletion under the existing lock with one event and audit entry.
- [x] Cover all demand readers and writers, including current intent, postings/intakes and upstream retries. Keep historical downstream workflow intact.
- [x] Verify with real PostgreSQL: delete versus queued submission, deletion versus revoked authorization, immutable history, repeat request and no source resurrection.

## Task 2: Existing List and Detail Actions

Files: `web/src/types/recruitment-demand.types.ts`, `web/src/api/recruitment-demands.api.ts`, `web/src/views/recruitment/RecruitmentDemandsView.vue`, existing summary/lifecycle components and related tests.

- [x] Add a failing UI test for list deletion and deleted-record filtering.
- [x] Add PC/mobile list and detail actions, reason confirmation, inline failure and explicit revision refresh. Preserve local reason on 409; disable submission on lost authorization.
- [x] Show deleted history read-only with actor/date/reason. Refresh the current list/workbench after success; no restore or unrelated redesign.

## Task 3: Integration, Delivery and Scoped Cleanup

- [x] Run focused RED/GREEN checks, full API tests, API build and Web type/build checks.
- [x] Exercise real isolated backend, PC 1440/1024 and mobile 390 layouts, editor/viewer/reviewer boundaries, linked application continuity and source replay.
- [x] Review the final diff and pin the release candidate. Record actual commit/push/release independently; preserve parallel main changes.
- [x] Before any production change, refresh authorization, running versions, migration and backup/rollback checks. Deploy only affected services under the task's confirmed release scope.
- [x] Delete only the approved six test demands through the new audited business deletion service with current revisions; verify current queues/pickers exclude them and existing accepted application plus source events remain intact.

## Review Focus

1. An in-flight proof or upstream response cannot revive eligibility after deletion.
2. Deleted-record history does not grant candidate/resume or salary access to a narrow reviewer.
3. A stale deletion or partial network failure cannot duplicate audits or destroy new business activity.
4. Existing accepted/offer/onboarding flows retain their snapshots and capacity accounting.
5. Current lists, pending counts and pickers agree; deleted history is read-only on both desktop and mobile.

## Progress and Evidence

- Current step: technical delivery and scoped cleanup complete; awaiting business user acceptance.
- Full API run: 308 suites / 6255 tests passed. A final indirect-posting guard was then rechecked with the affected real PostgreSQL suites (4 suites / 64 tests), plus the added queued-deletion revocation test (5 concurrency cases). Do not describe the earlier full run as containing that final SQL assertion.
- API build and Web type check passed. UI-only checks cover 1440/1024/390px and atomic history/work-queue switching; the formal-parameter Linux Web build and fixed API image also passed.
- Full NestJS application, real JWT/current-account checks, disposable PostgreSQL and real Vue pages passed at 1440/390px: stale delete retains input, audited retry is singular, viewer/reviewer writes are denied, existing hiring confirmation and acceptance continue with the original frozen snapshot. Storage is inert and unused in this deletion scenario; no live external adapters or real personal data.
- Independent review identified four concrete continuity/filter/indirect-link problems. Regression tests reproduced them before repair; the reviewer rechecked all four changes without further findings.
- Fixed 5173 belongs to another worktree and was not changed. Owned temporary 3007/5189 verification servers and disposable databases are stopped after each run.
- Feature commit `ada19044` was pushed and fast-forwarded to main. At 2026-12-02 11:01:52 Asia/Shanghai, API/Web both ran that fixed revision (version 0.9.3); only those services changed, over an 18.44-second switch. Configuration, quick-login disabled state and unrelated infrastructure were preserved.
- The new custom backup was restored in an owned network-none database. The final API image migrated it from 101 to 102 completed migrations, and the six-record deletion rehearsal rolled back with all tables unchanged; the temporary real-data copy and its volume were removed.
- Production cleanup used the new service under one controlled transaction and the existing authorized maintenance account, not raw deletion SQL. Exactly six demand records were logically deleted, original events and the linked accepted application remained unchanged, and 98 unrelated tables were unchanged. Re-read confirmed all six gone from current demand scope and retained in history.
- Production verification: public health/DB and final asset hashes passed, 18 read-only HTTP checks and four existing accounts across PC/mobile (8 groups) passed after child panels finished loading. No real approval, offer acceptance, onboarding or external notification was performed during smoke.
- Next owner: HR/business user, check current records and the deleted-history filter. Restore and bulk-delete UI remain out of scope; business sign-off is not claimed.
