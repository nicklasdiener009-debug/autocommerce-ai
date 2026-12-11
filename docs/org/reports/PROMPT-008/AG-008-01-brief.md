# Agent brief: AG-008-01 (Backend: `commerce_analytics` module, migration, service)

Status: authoritative (ready to dispatch; wave 0 done in PR 88)
Owner: CEO

Prompt: PROMPT-008 · Task: wave 1 task A of the [implementation plan](implementation-plan.md) · Model: opus (`backend-worker`; migration and append-only storage) · Permission level: C1

## Objective and context
PROMPT-008 measures products per store from records Medusa already holds. Two things have no home in Medusa: values an admin enters (real supplier invoices, shipping, payment fees, refunds, "refunds checked until") and fixed reports that must read the same later. This task stores both, append-only. It does not compute anything and does not check who is calling.

## Task
Create the module `commerce_analytics` with the models `measurement_entry` and `measurement_report` exactly as in contract section 8.1, one migration, and a service whose generated writers are disabled. Add three writes and four reads:
- `addEntry(input)`: validates `kind` against `ENTRY_KINDS`, `value` as a non-negative integer decimal string (for `refunds_checked_until`, an ISO date `YYYY-MM-DD` instead), `source_note_code` from a fixed list (`invoice`, `stripe_dashboard`, `carrier_invoice`, `estimate`, `correction`), and `entered_by` non-empty. `entered_at` rises strictly per key (`kind`, `store_id`, `order_line_id`) under an advisory lock, as in `product-validation`'s cost inputs.
- `storeReport(input)`: validates that `body` contains none of the keys `order_id`, `cart_id`, `customer_id`, `email`, `line_id` at any depth and refuses with `report_contains_identifier` otherwise.
- `entriesAsOf({ kind, store_id?, order_line_id?, at })`: the newest entry per key with `entered_at <= at`, ties by `id`.
- `refundsCheckedUntil(store_id)`: the newest `refunds_checked_until` date for the store, or null.
- `refundsForLines(order_line_ids)`: every `refund_minor` entry for those lines.
- `getReport(id)` and `listReports({ store_id, market })`.

## Deliverables (exact paths)
- `apps/backend/src/modules/commerce-analytics/index.ts` (export `COMMERCE_ANALYTICS_MODULE = "commerce_analytics"`)
- `apps/backend/src/modules/commerce-analytics/models/measurement-entry.ts`, `models/measurement-report.ts`
- `apps/backend/src/modules/commerce-analytics/migrations/` (generated migration and snapshot)
- `apps/backend/src/modules/commerce-analytics/service.ts`, `errors.ts`
- `apps/backend/src/modules/commerce-analytics/__tests__/storage.spec.ts` (module integration test) and `__tests__/*.unit.spec.ts`

## Acceptance criteria
1. Every generated create, update, delete, soft-delete and restore writer throws `write_forbidden`; reads still work.
2. A correction is a new row; `entriesAsOf` returns the older value for a time before the correction and the newer one after it. Two entries in the same millisecond still order deterministically.
3. Invalid kind, negative or non-integer value, bad date, unknown note code, empty `entered_by` are each refused with `INVALID_DATA`, one test per case.
4. A report body with an identifier key at any depth is refused; a clean body is stored and read back unchanged.
5. The down migration drops only the two new tables.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 8.1 (data) and section 9 (errors, ownership)
- `apps/backend/src/lib/analytics/types.ts` (`ENTRY_KINDS`)
- `apps/backend/src/modules/product-validation/` as the pattern: `service.ts` (disabled writers, advisory lock, strictly rising `entered_at`), `models/validation-cost-input.ts`, `__tests__/storage.spec.ts`

## Interfaces / contracts to respect
- Contract section 8.1. The shared types in `src/lib/analytics/types.ts` belong to the lead; ask for changes in your report.
- Task C (AG-008-03) calls the reads above by these names. Keep the signatures, or report the change.

## Allowed changes
Only `apps/backend/src/modules/commerce-analytics/**`. The lead registers the module in `medusa-config.ts`; send the exact entry in your report.

## Must not modify
`medusa-config.ts`, `middlewares.ts`, `package.json`, `pnpm-lock.yaml`, `src/lib/analytics/**`, any other module or migration, anything outside `apps/backend/`.

## Security restrictions
C1. No free-text field. No order, cart or customer identifier in report bodies. Secrets by name only; no production access, spending or external messages.

## Git instructions
Branch `task/AG-008-01-analytics-module` from `claude/prompt-008-measurement-plan` (or from `main` once PR 88 is merged). Conventional Commits with `PROMPT-008`. Push only the task branch; never push `main`, never merge.

## Dependencies
Wave 0 (PR 88). Independent of AG-008-02.

## Testing requirements
The `backend-worker` gate: `pnpm --dir apps/backend run typecheck`, `lint`, `test:unit`, and `test:integration:modules` (needs Postgres; if none is available, say BLOCKED and the lead runs it in CI). Prettier check on the changed files.

## Restrictions
No new dependency. Report conflicts instead of working around them.

## Report
[completion-report.md](../../templates/completion-report.md) format, plus the `medusa-config.ts` entry.

## Change log
- 2026-12-11 CEO (PROMPT-008 thread): created.
