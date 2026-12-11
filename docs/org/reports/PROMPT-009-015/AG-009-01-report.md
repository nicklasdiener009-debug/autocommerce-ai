# Completion report — AG-009-01

Status: agent-reported, awaiting lead review
Owner: CEO

Evidence class of everything below: **agent-reported** (run by the AG-009-01 worker thread in a cloud session, 2026-12-11). Nothing here is marked verified; the lead's test-reviewer decides that.

1. **Assignment:** PROMPT-009 AG-009-01, supplier order routing and submission ([brief](briefs/AG-009-01-brief.md), contract `docs/architecture/commerce-operations.md` v1.2.1 at `25caec4`, sections 4.1, 4.2, 4.4, 4.5).

2. **Work completed:**
   - State machines for order ops, supplier order, shipment, return and refund requests exactly as contract 4.1 (v1.2.1 transitions included), with property tests (`src/lib/order-ops/states.ts`).
   - Deterministic `routeOrder` per 4.2 with zod input, block reasons, `allow_split`, and property tests (`src/lib/order-ops/routing.ts`).
   - Connector framework (`src/lib/supplier-orders/`): connector interface and capabilities, strict zod response schemas, carrier tracking-URL allow-list (https, exact hosts, no credentials or ports), request hash, registry (shared simulation outside production, no connectors in production), and a scriptable **simulation** connector with the 8 brief scenarios, checked by a shared connector contract suite.
   - Module `supplier_order` with 8 models and one migration: idempotent create from routing (advisory lock, generations, a repeat must match the live order's lines), atomic claim (partial unique index, 20 concurrent claims → one winner), governance answer stored per attempt, send only after an `allow` that matches a live lease, outcome mapping with backoff and max 3 sent attempts, crash rule (expired claimed/sent → uncertain, never reclaimed), reconciliation, shipments with status events, store-scoped reads and a traceability read.
   - Workflow functions (`src/workflows/supplier-orders/`): payment precondition (captured − refunded ≥ order total, Stripe provider), claim → `resolveGovernance(container).authorize` → markSent → send with timeout → record → `confirm` from the recorded outcome; exceptions through `EXCEPTION_PORT_KEY`, failing closed into `pending_exception`; events emitted after commit with `assertEventSafe`.
   - Admin routes under `/admin/ac/supplier-orders` (list, read, create from routing, submit, reconcile, reset, sync, record shipment, shipment status, trace). Decisions need an admin user (API keys and deleted users get 403); store B gets 404 for store A's data.
   - Independent review (subagent that did not write the code, SHA `14b8f5c`): changes required, no critical or high. Fixed in `46a692d`: M1, M2, M4, L3, L4, L7, L8 and the M5 comment.
   - Lead review of `82dbc10` (accept with fixes), fixed in round 2: M3 settle window (409 `reconcile_too_early`, env `SUPPLIER_RECONCILE_SETTLE_MS`, default 15 min); L1 cancelled order refused (`order_cancelled`, order facts read `status` and `canceled_at`); L3 reconcile sweeps only the target order under its lock (`sweepSupplierOrder`); L4 governance `confirm` in `finally` after a send (uncertain when recording fails); L5 admin shipments require `idempotency_key` (stored as `admin:<key>`, a repeat returns the first parcel with 200); flows unit tests; extra service edge tests. These found and fixed a crash when a refusal had no `policy_version`.
   - For the sweep job AG-009-04: `listPendingExceptions({ limit })` (oldest update first, 1..500, default 100) and `clearPendingException({ supplier_order_id, store_id, kind, reason_code })` (compare-and-clear, store scoped, returns `{ cleared }`).

3. **Files created:** `apps/backend/src/lib/order-ops/**` (3 files + 2 specs), `apps/backend/src/lib/supplier-orders/**` (8 files + contract suite + spec), `apps/backend/src/modules/supplier-order/**` (index, errors, service, 8 models, migration `Migration20261211165614.ts` + snapshot, module spec), `apps/backend/src/workflows/supplier-orders/**` (sources, steps, flows + spec), `apps/backend/src/api/admin/ac/supplier-orders/**` (shared + 9 route files), `apps/backend/integration-tests/http/supplier-orders.spec.ts`, this report.

4. **Files modified:** `apps/backend/medusa-config.ts` (one appended module entry) and `apps/backend/src/api/middlewares.ts` (one import, two matchers), both in wiring commit `c867909`. Note: style and fix commits came after the wiring commit, so it is no longer the last commit.

5. **Important decisions (interpretations for the lead):**
   - Money as integers in int4 columns; cap `MAX_MINOR = 2 147 483 647` minor units per value.
   - Exception kinds: retries exhausted / not retryable → `supplier_submission_uncertain`; lost or returned parcel → `shipment_delayed` (reason `shipment_lost` / `shipment_returned_to_sender`).
   - Shipment facts never take an admin-only transition: a parcel after `manual_intervention` is stored as evidence and the order stays for an admin.
   - Reconciliation: `found` with another idempotency key is inconclusive (→ manual intervention); found/absent settle the latest uncertain attempt and confirm it to governance (`succeeded` with confirmed cost, or `failed`).
   - Workflow functions are plain async functions using the module service's transactions, not the Medusa workflow engine.
   - Routing sources: `ships_to` = supplier markets, reliability null, preferred false, approved cost = baseline in the same currency; rules from env (`SUPPLIER_ORDER_MAX_STOCK_AGE_S`, `SUPPLIER_ORDER_ALLOW_SPLIT`, `SUPPLIER_ORDER_COST_ALERT_BP`).
   - Admin route rate limit from `SUPPLIER_ORDERS_ADMIN_RATE_LIMIT`.

6. **Tests performed (exact commands, in `apps/backend`, Node 26.15.0, pnpm 10.28, local Postgres + Redis):**
   ```
   npx tsc --noEmit -p .
   pnpm lint
   npx prettier --check src/modules/supplier-order src/workflows/supplier-orders src/lib/order-ops src/lib/supplier-orders src/api/admin/ac/supplier-orders integration-tests/http/supplier-orders.spec.ts
   pnpm test:unit
   DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> pnpm test:integration:modules -- src/modules/supplier-order
   TEST_TYPE=integration:modules NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand --forceExit --coverage --collectCoverageFrom='src/modules/supplier-order/**/*.ts' --collectCoverageFrom='!**/__tests__/**' --collectCoverageFrom='!**/migrations/**' src/modules/supplier-order
   DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> REDIS_URL=redis://localhost:6379 pnpm test:integration:http -- integration-tests/http/supplier-orders.spec.ts
   ```

7. **Test results (round 2, on the head named in item 14):**
   - tsc: exit 0. lint: exit 0, 0 errors; warnings only in files outside AG-009-01. prettier: all matched files formatted.
   - `pnpm test:unit`: 90 suites, 3304 tests passed, exit 0 (coverage thresholds met).
   - Module tests: 57 passed of 57, exit 0.
   - HTTP spec: 14 passed of 14, exit 0.
   - Coverage (lines / branches): `lib/order-ops` 100 / 97.53; `lib/supplier-orders` 100 / 97.29; `workflows/supplier-orders` flows.ts 100 / 100, sources.ts 100 / 96.8, steps.ts 100 / 93.1 (unit); `modules/supplier-order/service.ts` 98.78 / 89.37 (module tests). Of 367 service branches, 28 are the `sharedContext = {}` defaults that the Medusa decorators always fill and cannot be reached; without them branches are 96.76 %. The remaining 11 are race paths (23505 on claim, a row gone between statements, a skip-locked sweep) and nullish fallbacks. Admin routes 90–100 % lines (HTTP spec).
   - Not run: the full HTTP and full module suites of other packages (not in scope), CI (no PR by brief).

8. **Known defects / open issues (moved to wave 2 by the lead):**
   - M5: the sweep job (AG-009-04) uses the methods above. Order-level exceptions (no supplier order id) are only logged when the port fails.
   - Pending-refund check before submit: wave 2 refund package.
   - L2: `data_observed_at` is not passed to `authorize`.
   - L6: Medusa's generated unscoped readers remain on the service (writers refuse); routes use the scoped reads only.
   - No cancellation flow (`cancellation_requested` is in the table but not implemented).

9. **Remaining work:** lead re-review of round 2; merge into the integration branch (expect a conflict in `middlewares.ts` against main `0320d8e`, `medusa-config.ts` merges cleanly).

10. **Risks:** money and supplier-order logic is high risk; the real-supplier path is untested because only the simulation connector exists. M3 could cause a duplicate supplier order if a supplier is very slow and an operator re-creates after `not_received`.

11. **Dependencies:** frozen `src/lib/ops` ports (governance, exceptions, events, money) from phase zero; supplier, supplier_catalogue and supplier_offer modules for routing offers; Medusa payments for the payment precondition. AG-009-02 needs accepted supplier orders for its supplier-cost reconciliation.

12. **Confidence and limitations:** good for the tested paths. Everything external is **simulated**: the simulation connector, fake governance, fake order facts and routing offers in the HTTP spec. No live supplier, carrier, Stripe or e-mail was used; €0 spent. Synthetic data only.

13. **Recommended next steps:** run test-reviewer on `46a692d`; decide M3; add the sweep job; integrate with AG-009-02 and the governance module (AG-011-01) so the real governance port is bound.

14. **Git branch and commit reference:** `task/AG-009-01-supplier-orders`, base `25caec4`, wiring commit `c867909`, fix commits `46a692d`, `dd2226d` and the round-2 commit that carries this report version. No PR, nothing merged.

## Change log
- 2026-12-11 AG-009-01 worker: first version.
- 2026-12-11 AG-009-01 worker: round 2 after the lead review (M3, L1, L3, L4, L5, coverage, sweep-job methods).
