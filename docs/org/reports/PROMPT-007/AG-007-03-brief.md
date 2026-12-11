# Agent brief: AG-007-03 (Backend: pure launch rules)

Status: ready to dispatch (PR 85 merged, section 7.2 frozen in v1.5)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 1 task C of the [implementation plan](implementation-plan.md) · Model: sonnet (`backend-worker`) · Permission level: C1

## Objective and context
Publication, rollback and the launch package all depend on a few decisions that must be pure functions of stored inputs (contract principle 3), so they can be tested without Medusa and reviewed in one place.

## Task
In `src/lib/launch/`, against the shared types the lead writes in wave 0 (`types.ts`):
- `readiness(inputs)`: the checks of section 7.2 (fresh stock and cost, a shipping option per market, no open duplicate match, store switch on, a store price for every variant and market, a store setup that passes `checkStore`, `restart_required` false). Each check returns `ready`, `not_ready` with a reason, or `unknown`, which is never ready.
- `evidenceHash(package)`: stable SHA-256 over store, link, validation run, prices per variant and market (amount, currency, VAT basis, margin) and catalogue hash, independent of input order.
- `publicationPlan(before, intended)` and `rollbackPlan(event, current)`: the ordered Medusa steps for one store (prices, link, status last), with the product status recalculated from the stores that are live now. Never a step for another store, stock or the base price.
- `productStatusAfter(live_stores)`: `published` when at least one store is live, else `draft`.

## Deliverables (exact paths)
`apps/backend/src/lib/launch/**` except `types.ts` and `__fixtures__/` (lead), with unit and property tests (`fast-check`, already a dependency).

## Acceptance criteria
1. Property tests: input order never changes readiness or the hash; any `unknown` or missing input never gives ready; a plan never contains another store's ID; status is `draft` exactly when no store is live.
2. Every readiness check has a ready, a not-ready and an unknown case.
3. No import of a module, the database, the network or `src/lib/ai/`.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2
- [multi-store-pricing-spike.md](multi-store-pricing-spike.md) sections 4.1 and 4.2
- `apps/backend/src/lib/validation/run/hash.ts` (existing hash style)

## Interfaces / contracts to respect
[product-lifecycle.md](../../../architecture/product-lifecycle.md) sections 1, 7.2 and 9.

## Allowed changes
Only `apps/backend/src/lib/launch/**`, except `types.ts`, `__fixtures__/` and `publish/` (wave 3).

## Must not modify
Anything else, including `types.ts`: ask the lead for a type change.

## Security restrictions
C1; no production access, spending or external messages.

## Git instructions
Worktree from the lead's feature branch, Conventional Commits with `PROMPT-007`; never push.

## Dependencies
Wave 0 done (types and fixtures).

## Testing requirements
The `backend-worker` gate (unit tests only).

## Restrictions
No new dependency. Report conflicts instead of working around them.

## Report
[completion-report.md](../../templates/completion-report.md) format.

## Change log
- 2026-12-11 CEO (lead session, thread 3): draft.
