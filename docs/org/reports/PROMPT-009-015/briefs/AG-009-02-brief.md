# AG-009-02 brief: finance ledger, reconciliation and exception queue

Status: authoritative
Owner: CEO

Stage PROMPT-009 (owner prompt sections 24, 25, 100, 105). Common rules: [AG-0915-00-common-rules.md](AG-0915-00-common-rules.md). Risk: high (financial correctness). Reviewer: independent Opus review. Checklist rows: P009-11..P009-14.

## Goal
An auditable, append-only record of supplier-side money and references to Medusa customer money, a reconciliation that finds discrepancies, a CSV export, and one central exception queue that every later package uses.

## Contract
[commerce-operations.md](../../../../architecture/commerce-operations.md) v1.1 sections 1-3, 4.6, 4.7, 11 and `src/lib/ops/exception-port.ts` (your module service implements `ExceptionPort` and is registered under module key `ops_exception`); decision D-041. Frozen types in `src/lib/ops/` (use `money.ts` for all arithmetic).

## Owned paths
`apps/backend/src/modules/finance-ledger/`, `apps/backend/src/lib/finance/` (pure reconciliation rules `recon-v1`, CSV writer), `apps/backend/src/modules/ops-exception/`, `apps/backend/src/api/admin/ac/finance/`, `apps/backend/src/api/admin/ac/exceptions/`, `apps/backend/src/workflows/finance/`, `apps/backend/integration-tests/http/finance-exceptions.spec.ts`, plus your wiring commit.

## Deliverables
1. Module `ops_exception` exactly as 4.6: idempotent `open` on `dedupe_key` (partial unique index, proven with concurrent opens), bounded retries (`recordAttempt` escalates at `max_attempts`, never loops), append-only events, resolve and dismiss (admin user only), list with store filter.
2. Module `finance_ledger` exactly as 4.7: insert-only service (no update or delete method exists; a test asserts the service surface), idempotent on `idempotency_key`, corrections reference the corrected entry and are validated (same currency and store), status progression by new entries only, totals per order computed by pure functions over entries (estimated, pending and confirmed kept apart).
3. Reconciliation `recon-v1` as pure functions over (ledger entries, Medusa payment facts for the order: captured total, refunds) with a workflow (app container) that reads Medusa payment data (payment module query, read only) and passes the facts into your module service, which stores `reconciliation_run` and `reconciliation_discrepancy`, and opens one `reconciliation_discrepancy` exception per discrepancy (deduped). Property tests: a consistent ledger yields no discrepancy; any single injected mismatch yields exactly the right discrepancy code; refunds above captures are always flagged.
4. CSV export (RFC 4180 quoting, injection-safe: cells starting with `=`, `+`, `-`, `@` are prefixed with `'`), no personal data.
5. Admin routes: `GET /admin/ac/exceptions` (filters), `GET /admin/ac/exceptions/:id`, `POST .../:id/resolve|dismiss|note` (admin user), `GET /admin/ac/finance/entries`, `GET /admin/ac/finance/entries.csv`, `POST /admin/ac/finance/entries` (admin user; kinds `adjustment` and `correction` only), `POST /admin/ac/finance/reconciliations` (admin user), `GET /admin/ac/finance/reconciliations/:id`. Store isolation tested.
6. Tests: unit, module integration (append-only, idempotency, concurrency), HTTP spec including API-key 403. The report states plainly that this is not an accounting system.

## Out of scope
Writing ledger entries from supplier orders, Stripe fees or refunds (later packages call your service), any change to `commerce_analytics`.

## Base
Branch `task/AG-009-02-finance-exceptions` from `claude/prompt-009-015-phase-zero` (head named in the lead's message).
