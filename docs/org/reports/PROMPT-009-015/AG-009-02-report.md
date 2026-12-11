# Completion report — AG-009-02

Status: agent-reported (not verified; the lead's independent review verifies)
Owner: CEO

**This is not an accounting system.** Medusa stays the truth for customer money (D-041). The ledger holds supplier-side money, fees, chargebacks, corrections and references to Medusa facts, so reconciliation can compare them. It never overwrites Medusa or a ledger row (contract 1.1).

1. **Assignment:** [AG-009-02 brief](briefs/AG-009-02-brief.md): `ops_exception` (4.6), `finance_ledger` (4.7), reconciliation `recon-v1`, CSV export and admin routes, against [commerce-operations.md](../../../architecture/commerce-operations.md) v1.2 and `src/lib/ops/exception-port.ts`.
2. **Work completed:**
   - `ops_exception` module (key `ops_exception` = `EXCEPTION_PORT_KEY`, implements `ExceptionPort`). `open` is one `INSERT ... ON CONFLICT` on the partial unique index `dedupe_key WHERE status NOT IN (resolved, dismissed)`, proven with 10 concurrent opens. `recordAttempt` counts failed attempts under a row lock. At `max_attempts` (default 3, max 10) it turns retries off, raises the severity one step and writes an `escalated` event. Later calls get 409 `retry_not_eligible`, so nothing loops (8 concurrent attempts against max 3 give exactly 3 plus one escalation). `resolve` and `dismiss` need an admin actor, are scoped to the store and happen once. Notes use fixed codes. `list` needs `store_id`. Evidence passes `assertEventSafe` (no personal data, max 8 KB). Events are append-only (the generated writers throw, and a DB trigger blocks UPDATE and DELETE).
   - `finance_ledger` module, insert only. The generated `create/update/upsert/delete/softDelete/restore` methods are removed from the instance, and a test asserts the surface. DB triggers on all three tables reject UPDATE and DELETE. Writers: `record`, `correct`, `progress`, `runReconciliation`. Each write is idempotent on `idempotency_key`: the same content returns the first row, and different content gets 409 `idempotency_conflict`.
   - Corrections: same store (otherwise 404) and same currency. The correction inherits the target's scope and status. A correction of a correction is refused. The corrected net may reach zero but never change sign. The target row is locked, so concurrent corrections are checked one after another.
   - `progress`: writes a new entry with a later status plus a correction that brings the old entry to zero, in one transaction (keys `k` and `k:supersede`).
   - Direction per kind: capture ref and supplier refund are positive; refund ref, fee, supplier cost and shipping, and chargeback are negative; an adjustment is either sign but never zero.
   - `amount_minor` is `bigNumber` (numeric), exact up to 2^53.
   - `src/lib/finance/` (pure): entry rules, `orderTotals` (estimated, pending and confirmed kept apart; corrections count where their target counts), `recon-v1`, RFC 4180 CSV writer, and exact major-to-minor conversion of Medusa amounts (currency exponents 0, 2 and 3; an amount that does not convert exactly is refused, never rounded).
   - `src/workflows/finance/reconcile.ts`: a workflow in the app container. (1) It reads Medusa payment facts through Query, read only. Fields: order → payment_collections → payments → captures and refunds. (2) It passes them into `finance_ledger.runReconciliation`, which stores the run and its discrepancies in one transaction. (3) It opens one `reconciliation_discrepancy` exception per finding through `ExceptionPort`, deduped on `recon-v1:<store>:<order>:<code>:<ref>`, so a repeated run reuses the open exceptions.
   - Admin routes are listed in item 3. They all need `store_id` and filter in the query; a record of another store gives 404.
3. **Files created** (all under `apps/backend/`):
   - `src/lib/finance/{types,errors,entries,totals,recon,csv,medusa-facts,index}.ts`
   - `src/modules/finance-ledger/{index,service}.ts`, `models/*`, `migrations/Migration20261211164431.ts` with `.snapshot`
   - `src/modules/ops-exception/{index,service,rules}.ts`, `models/*`, `migrations/Migration20261211164430.ts` with `.snapshot`
   - `src/workflows/finance/{logic,reconcile}.ts`
   - `src/api/admin/ac/finance/{shared.ts, entries/route.ts, entries.csv/route.ts, reconciliations/route.ts, reconciliations/[id]/route.ts}`
   - `src/api/admin/ac/exceptions/{shared.ts, decide.ts, route.ts, [id]/route.ts, [id]/{resolve,dismiss,note}/route.ts}`
   - Tests: `src/lib/finance/__tests__/finance.unit.spec.ts`, `src/modules/ops-exception/__tests__/{rules.unit.spec,storage.spec}.ts`, `src/modules/finance-ledger/__tests__/storage.spec.ts`, `src/workflows/finance/__tests__/logic.unit.spec.ts`, `src/api/admin/ac/finance/__tests__/shared.unit.spec.ts`, `integration-tests/http/finance-exceptions.spec.ts`
   - This report
4. **Files modified:** only the wiring commit `chore(AG-009-02): wiring for integration`. In `medusa-config.ts` it appends two module entries at the end of `modules` (`./src/modules/ops-exception`, `./src/modules/finance-ledger`). In `src/api/middlewares.ts` it adds two imports and three matchers (`/admin/ac/finance/*`, `/admin/ac/exceptions` and `/admin/ac/exceptions/*`, GET and POST, own rate limiters `finance_admin_ip` and `exceptions_admin_ip`). Nothing else.
5. **Important decisions (interpretations of the contract for the lead to confirm):**
   - **Store scope:** taken from a required `store_id` query or body parameter, because no store-resolution helper exists yet (2.3).
   - **Which orders a run covers:** orders with ledger entries in the period, Medusa orders with `sales_channel_id = store_id` created in the period (the 2.3 stand-in), and explicit `order_ids`. An explicit order of another store gives 404 `order_not_in_store`.
   - **recon-v1 counts only confirmed entries that still count.** Estimated and pending references are ignored. Codes:
     - `capture_ref_mismatch`: expected = Medusa captured total, actual = ledger.
     - `refunds_exceed_captures`: Medusa refunds or ledger refund references above captures; always flagged (property test).
     - `refund_ref_missing`, `refund_ref_mismatch`, `refund_ref_unmatched`: matched on `source_ref` = Medusa refund id.
     - `customer_currency_mismatch`
     - `medusa_facts_missing`: references without Medusa payments, or Medusa payments that cannot be read exactly; the reason is stored.
     - `supplier_cost_missing`, `supplier_cost_currency_mismatch`
   - **Supplier-cost check:** no source exists in wave 1 (the supplier_order module belongs to AG-009-01), so the workflow passes `supplier_orders: null` and the run summary records `supplier_cost_check: "not_run_no_source"`. The pure rule and the storage support it once AG-009-01 provides accepted supplier orders.
   - **CSV:** text cells starting with `= + - @`, tab or CR get a leading `'`. `amount_minor` is written as a validated integer, so `-500` stays a number. Prefixing it would corrupt the data and an integer cannot be a formula. `source_ref` and keys are also restricted to `[A-Za-z0-9_:./-]` at input, so formula characters other than `-` never reach storage. Columns are IDs, codes, amounts and times only; `recorded_by` is an admin user ID or a system name.
   - **Routes:** reads accept a secret API key (no decision is recorded); writes, reconciliation runs and exception decisions need an existing admin user (API keys and deleted users get 403).
   - **Exception statuses:** `in_progress` and `waiting_approval` exist in the schema, but no wave 1 method sets them (4.6 lists no API for them).
   - **Governance:** no governance call. Recording a ledger entry or running a read-only reconciliation moves no money and calls nothing external. Tell me if the lead wants admin adjustments behind `authorize`.
   - **Workflow step ids** (`collect-recon-input`, `store-reconciliation`, `open-discrepancy-exceptions`, workflow `reconcile-finance`) follow the repo's lint rule.
6. **Tests performed** (from `apps/backend`, Node 26.15.0, pnpm 10.28, local Postgres 16 and Redis in the cloud session):
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm test:unit`
   - `TEST_TYPE=integration:modules ... jest src/modules/finance-ledger src/modules/ops-exception`
   - `TEST_TYPE=integration:http ... jest integration-tests/http/finance-exceptions.spec.ts`
   - Coverage runs of the same commands restricted to my folders
7. **Test results:**
   - typecheck: 0 errors.
   - lint: 0 errors, 5 warnings, all in files I did not touch (as on the base).
   - `test:unit`: 83 suites, 3030 tests passed, thresholds met. My suites hold 98 tests, including 13 fast-check properties.
   - Module integration: 46 passed.
   - HTTP spec: 8 passed. It covers 403 for API keys and deleted users on every decision route, store isolation, idempotency, corrections, CSV, DB triggers, a consistent ledger giving no discrepancy, mismatches against real Medusa payment data opening deduped exceptions, refunds above captures, and resolve, dismiss and note.
   - **Coverage (lines / branches):**

     | Code | Measured in | Lines | Branches |
     |---|---|---|---|
     | `src/lib/finance` | unit run | 92–100 % | 85–100 % |
     | `src/workflows/finance/logic.ts` | unit run | 100 % | 100 % |
     | `ops-exception/rules.ts` | unit run | 98 % | 100 % |
     | `finance-ledger/service.ts` | module run | 99.3 % | 72.7 % |
     | `ops-exception/service.ts` | module run | 100 % | 70.7 % |
     | Routes and workflow wiring | HTTP run | 85 % (my folders together) | 52 % |

     The service branch gaps are mostly decorator default parameters and `?.`/`??` guards on malformed input. Below the 95 % branch target there; stated, not hidden.
8. **Known defects:** none known.
   - The full HTTP suite and the module suites of other packages were not run here (only my spec), so their interaction with the two new modules' migrations is untested in this session.
9. **Remaining work:**
   - Supplier-order facts for `supplier_cost_*` (after AG-009-01).
   - Writers for capture, refund, fee and supplier entries (later packages, out of scope).
   - `resolveStoreId` once `store_profile` lands.
   - `.env.example` entries `FINANCE_ADMIN_RATE_LIMIT` and `EXCEPTIONS_ADMIN_RATE_LIMIT` (default 60; CEO-owned file).
10. **Risks:**
    - The DB triggers block UPDATE and DELETE on ledger tables for everyone, including future data repair. That is intended (append-only), but a repair needs a migration.
    - The Medusa Query field paths for payments depend on the order↔payment_collection link. They are tested against real Medusa 2.23.1 data in the HTTP spec.
11. **Dependencies:**
    - `src/lib/ops/{money,events,exception-port}.ts` (v1.2).
    - No new packages.
12. **Confidence and limitations:** high for the storage, idempotency and recon rules (property-tested and run against Postgres).
    - Medusa payment data in the HTTP spec comes from Medusa's built-in system payment provider: a simulated payment, but real Medusa records. No Stripe, no network, EUR 0.
13. **Recommended next steps:**
    - Independent review (risk: high, financial correctness).
    - The lead integrates the wiring commit.
    - AG-009-01 calls `ExceptionPort.open` and later records `supplier_cost` entries with `supplier_order_id`.
14. **Git:** branch `task/AG-009-02-finance-exceptions`, based on `601cf2e` (contract v1.2). Commits: modules `b4ced8c`, routes and workflow `fea39e4`, wiring `chore(AG-009-02): wiring for integration`, then this report (head in the lead message). No PR, nothing merged.

## Review fixes (IR of 474dd0d, accepted with fixes)
- **M1:** `ops_exception.open` refuses with 409 `dedupe_key_store_mismatch` when the open exception for that `dedupe_key` belongs to another store. Tested.
- **M2:** `discrepancyDedupeKey` falls back to `recon-v1:sha256:<hex>` when the plain key is longer than 300 characters or holds characters outside the port's alphabet. It stays stable across runs. Tested.
- **M3:** prettier applied to every file I own, and to my hunk in `middlewares.ts`. `pnpm format:check` now flags only CEO-owned files in `src/lib/ops/` (`events.ts`, `exception-port.ts`, `governance-port.ts`, `money.ts`, `__tests__/ops.unit.spec.ts`), which I may not edit.
- **L4:** the workflow first reads only `id` and `sales_channel_id`, and reads payments only for orders of this store. An order reached through this store's ledger that Medusa files under another store gets null facts with reason `order_store_mismatch`, reported as `medusa_facts_missing`. Its payments are never requested. Tested.
- **L5:** until something writes `customer_capture_ref` and `customer_refund_ref` entries (wave 2), every reconciliation run opens `capture_ref_mismatch`, and `refund_ref_missing` where there are refunds, for every paid Medusa order of the store. This is expected in wave 1; the lead handles it in wave 2.
- **L6:** the open-race retry is bounded to 3 attempts, then 409 `dedupe_retry_exhausted`.
- **L7:** idempotency keys are global, so callers put the store and the source object in the key, for example `<store_id>:supplier_cost:<supplier_order_id>:v1`. This is documented on the ledger service.
- **L8:** a correction of an entry whose net is already zero (for example an estimate replaced by a confirmed successor) is refused with 409 `entry_superseded`. Record a new entry instead. Tested.
- **L9:** a `BEFORE TRUNCATE` statement trigger is added on the three ledger tables. Tested at module level; the HTTP spec still passes, so the runner's teardown does not truncate these tables.
- **Re-review fixes:**
  - The L6 bound is now tested: three forced null re-reads give 409 `dedupe_retry_exhausted` and still one row.
  - `ops_exception_event` gets a `BEFORE TRUNCATE` trigger too. Tested.
  - `open_` passes plain values to its helpers, so lint shows no warnings in my files.
  - Lint shows 0 errors overall; the 5 warnings that remain are in files I don't own.

## Change log
- 2026-12-11 AG-009-02 worker: created.
- 2026-12-11 AG-009-02 worker: review fixes M1-M3, L4-L9.
- 2026-12-11 AG-009-02 worker: re-review fixes (L6 test, events TRUNCATE trigger, lint).
