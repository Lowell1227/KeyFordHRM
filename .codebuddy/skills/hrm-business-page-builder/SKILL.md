---
name: hrm-business-page-builder
description: Use when adding an HRM page with query, list, pagination, detail, or maintenance actions, or when unifying an existing Vue and Element Plus list page across desktop and mobile.
---

# HRM Business Page Builder

Build new HRM list pages from the shared page shells and migrate existing pages without changing business meaning. The repository standard is authoritative; this skill is the reusable execution layer.

## Start here

1. Read the repository `AGENTS.md`, `docs/project-memory.md`, `docs/ui/business-list-page-standard.md`, and the approved design spec linked there.
2. Run `git status --short --branch` and inspect the target page, its routes, recent commits, requests, permission predicates, and focused tests. Leave overlapping dirty files untouched.
3. Record the business object, filters, data scope, desktop columns, 3–5 mobile fields, statuses, role actions, detail complexity, and current request parameters.
4. Select one template. Read and copy only that file:
   - ordinary ledger or maintenance list: `templates/record-list-page.vue`
   - multi-role workflow or approval queue: `templates/workflow-list-page.vue`
   - organization/category scope plus records: `templates/split-master-list-page.vue`
5. If none fits without turning the shell into a configurable engine, keep the page specialized and reuse only applicable primitives.
6. Add a focused Playwright assertion and confirm it fails for the missing structure or behavior before implementing.
7. Preserve the page's API calls, request parameters, permission predicates, status transitions, and data source. Fill the template's business regions with actual code.
8. Read `references/acceptance-checklist.md`, run the relevant checks, and visually verify 1440×900, 1024×768, and 390×844.
9. Report implemented, tested, committed, pushed, deployed, and business-accepted as separate facts.

## Template decision

| Page shape | Template | Detail default |
|---|---|---|
| Flat query/maintenance ledger | `record-list-page.vue` | `standard` drawer |
| Workflow queue with stable detail URL | `workflow-list-page.vue` | routed `workflow` drawer; mobile fullscreen |
| Select scope before viewing records | `split-master-list-page.vue` | `standard` or dedicated long detail |

Use a dialog only for confirmation, rejection reason, or a few fields. Do not nest drawers.

## Stop conditions

Stop and align with the user when business meaning has two reasonable interpretations, permissions or data visibility would expand, real employee/payroll/assessment data would change, production work is implied but not authorized, or a dirty overlapping file exists. Reject the templates for dashboards, reports, calibration workbenches, and other dense multi-panel workspaces that do not have a real list-page shape.

## Common mistakes

- Adding variants for business fields or actions: keep those in the page slots.
- Rendering the desktop table on mobile: use `MobileResultCard` over the same rows and permission predicates.
- Using local drawer state for workflow details: use a child route so refresh, links, and browser back work.
- Resetting filters or page when a drawer closes: keep list state mounted and refresh only after a successful change.
- Treating type-check or a mocked role as business acceptance: report the evidence accurately.
