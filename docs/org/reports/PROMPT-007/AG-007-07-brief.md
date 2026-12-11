# Agent brief: AG-007-07 (Backend: launch package, approval, publication, routes)

Status: ready to dispatch (wave 2 merged)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 3 task G of the [implementation plan](implementation-plan.md) · Model: opus-class reasoning for the publication sequence, sonnet for routes (`backend-worker`); the lead reads every write path personally · Permission level: C1

## Objective and context
Everything up to state 5 exists per store: store setup and prices (`src/modules/store-launch/`), pure launch rules (`src/lib/launch/`: `readiness`, `isLaunchReady`, `evidenceHash`, `publicationPlan`, `rollbackPlan`, `productStatusAfter`), validation eligibility per link and store (`readEligibility` in `src/lib/validation/run/run.ts`) and approvals (`src/modules/lifecycle/`). This task wires states 6 and 7 for one store at a time, exactly as [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2 says, and adds the admin routes.

## Task
1. **Launch package** (`src/lib/launch/publish/package.ts`): collect readiness inputs (stock and cost freshness, shipping option per market, open duplicate matches, store setup check, store prices from the store's list), build and store an append-only `launch_package` with `evidence_hash`. Refuse (409 `not_ready`) unless every readiness check is `ready` and the link is eligible for that store.
2. **Approvals**: request a `launch` approval per package (subject `launch`, `store_id`, `evidence_snapshot_hash` = package hash) and a `publication` approval per product and store. Deciding stays on the existing `/admin/ac/approvals/:id/decision` route. A decided `launch` approval moves 5 → 6 through `recordTransition` (evidence_ref = package ID).
3. **Publication** (`src/lib/launch/publish/publish.ts`). The approval lives in the `lifecycle` module and `publication_event` in `store_launch`, which have separate transaction managers, so use this sequence and note it in your report for the contract: (a) insert `publication_event` `pending` with `approval_id` (the unique index stops a second event for one approval) and the before and intended states; (b) `consumeApproval` with the recomputed package hash; on any refusal mark the event `failed` and stop; (c) remove the product's links to stores that have no applied publication of their own (never the target store's or a live store's); (d) run `publicationPlan` steps through Medusa workflows (`batchPriceListPricesWorkflow` for this store's list, `linkProductsToSalesChannelWorkflow` add or remove, `updateProductsWorkflow` with `status` only, never `sales_channels`); (e) read back, write `after`, mark `applied`, and on the first live store record 6 → 7. On a failure undo the applied steps and mark `failed`. Refuse unless the store's `publication_enabled` is true, `restart_required` is false and the store passes `checkStore`. Lock per product (423 when busy).
4. **Unpublish** (signed-in admin only, no approval) and **rollback** (of an `applied` event, through `rollbackPlan`), both recorded as events; the last store's unpublish sets `draft` and moves 7 → 6.
5. **Recovery job** `src/jobs/publication-recovery.ts`: for each `pending` event older than 5 minutes, under the product lock: if its approval is not consumed, mark `failed`; otherwise re-check validation eligibility and the store switch and finish the plan, or undo and mark `failed`.
6. **Routes** under `/admin/ac/stores` (create, list, read, setup check, set prices, set switch) and `/admin/ac/launch` (build and read packages, request approvals, publish, unpublish, rollback, list events). Strict zod schemas. Switch, publish, unpublish and rollback need `auth_context.actor_type` `user` (403 for API keys, tested); `markRestarted` is not exposed. Errors use the section 9 convention.

## Deliverables (exact paths)
`apps/backend/src/lib/launch/publish/**`, `apps/backend/src/api/admin/ac/stores/**`, `apps/backend/src/api/admin/ac/launch/**`, `apps/backend/src/jobs/publication-recovery.ts`, `apps/backend/integration-tests/http/store-launch.spec.ts`. Small additions to `src/modules/store-launch/service.ts` (event and package reads and writes) are allowed; no new migration unless a column is missing (then tell the lead first).

## Acceptance criteria
1. Happy path on real Medusa: two stores, package, both approvals, publish in store A: visible and priced in A only; publish in B; unpublish in A leaves B selling; last unpublish sets `draft` and 7 → 6.
2. Each refusal: missing store price, not ready, approval missing, expired, used, for another store, hash changed after a price edit, switch off, restart required, API key (403).
3. An imported product linked to the demo channel is unlinked from it when published only for store A.
4. Crash simulation after each step leaves a `pending` event that the job finishes or undoes; a second publish with the same approval is refused.
5. Rollback restores that store's link and prices only.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) sections 4, 5.1, 7.2, 9; [multi-store-pricing-spike.md](multi-store-pricing-spike.md) section 4
- `src/lib/launch/*.ts`, `src/modules/store-launch/**`, `src/modules/lifecycle/service.ts`, `src/lib/validation/run/run.ts` (`readEligibility`), `src/api/admin/ac/validation/` (route and auth style)

## Allowed changes
Only the deliverables. The lead adds route middleware entries (rate limit, body size) in `middlewares.ts`: list them in your report.

## Security restrictions
C1; no production access, spending or external messages; secrets by name only.

## Git instructions
Start from `main` after the wave 2 PR (97), or from `claude/prompt-007-wave-3` if 97 is not merged yet; push `claude/prompt-007-w3-g`; no PR, no merge.

## Testing requirements
`backend-worker` gate plus `test:integration:modules` and `test:integration:http` for `store-launch.spec.ts`, `store-pricing.spec.ts`, `validation.spec.ts`.

## Report
[completion-report.md](../../templates/completion-report.md) format; head SHA, gate results, needed lead-owned entries, contract notes.

## Change log
- 2026-12-11 CEO (lead session, thread 3): created.
