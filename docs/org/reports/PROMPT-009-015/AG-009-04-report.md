# Completion report — AG-009-04

Status: agent-reported, awaiting lead review
Owner: CEO

Evidence class of everything below: **agent-reported** (run by the AG-009-04 worker thread in a cloud session, 2026-12-11). Everything external is **simulated**. Nothing here is marked verified; the lead's independent review decides that.

1. **Assignment:** PROMPT-009 AG-009-04, order operations orchestration, sweep jobs and fulfilment notifications ([brief](briefs/AG-009-04-brief.md), [common rules](briefs/AG-0915-00-common-rules.md), [wave 2 addendum](briefs/AG-0915-W2-common-addendum.md), contract `docs/architecture/commerce-operations.md` v1.3 sections 1-3, 2.4, 4.1-4.6, 4.8, 6.1, 11, 12). Checklist rows P009-02, P009-19, P009-20.

2. **Work completed:**
   - Module `order_ops` (key `order_ops`): `order_ops` row per Medusa order (status from the frozen ORDER_OPS table, recorded state for side states, lease, attempts, next attempt), append-only `order_ops_transition` (DB trigger refuses UPDATE, DELETE, TRUNCATE), `order_ops_processed_event` (unique `event_id, consumer`, written in the same transaction as the effect), `order_ops_notice` (unique dedupe key per order and event), `order_ops_job_lease`. Generated writers refuse (`write_forbidden`).
   - Orchestration (`src/workflows/order-ops/`): received → payment_pending → payment_verified → eligibility_pending → ready_for_routing → routed → in_fulfilment → partially_fulfilled → fulfilled → completed. Payment is verified only from the supplier-order `OrderFacts` source (Medusa captured payment of our Stripe provider). Supplier orders are created, submitted and synced only through the `src/workflows/supplier-orders` flows. One worker per order (lease); each transition is conditional on the expected status and the lease; every wait is bounded and counted; stuck states open exceptions (`payment_uncertain`, `no_eligible_supplier`, `tracking_missing`, `shipment_delayed`); exhausted retries stop polling or go to `manual_intervention`. A governance deny on submission → `blocked_by_policy`; resume only by an admin to the recorded state.
   - Subscribers: `order.placed` → ingest (idempotent per order); `ac.supplier_order.accepted|rejected|uncertain|cancelled`, `ac.shipment.updated|delivered` → mark processed + schedule in one transaction, then advance.
   - Jobs (each under a cross-process job lease, bounded, never throw): `order-ops-sweep` (discovers recent orders without a row, advances due orders, recovers crashed notice sends, sends due notices) and `supplier-order-sweep` (`sweepExpiredSubmissions`, events emitted after commit; retries `pending_exception` via `listPendingExceptions` and compare-and-clear `clearPendingException`).
   - Fulfilment notices shipped, partially shipped, delayed, delivered in nl-NL, de-DE and en (`src/modules/notifications/templates/fulfilment/`), sent through the existing mail path (Medusa Notification module, ac-email provider) only after governance `customer_message.send` answers allow. Claim (`sending`, committed) before the provider call; a crashed `sending` row is resolved from Medusa's notification record (success → sent, failure or no record → retry, pending → `uncertain`, never re-sent). A send error that is not a permanent rejection is settled the same way before any retry (success → sent, failure or no record → retry with the next key, pending or unreadable record → `uncertain`).
   - Admin routes `/admin/ac/order-ops`: list, read (transitions and notices), `POST :order_id/advance`, `POST :order_id/resume`, `POST notices/:id/send`. Actions need a signed-in admin user (API keys and deleted users 403); every route checks the store exists (404 `store_not_found`) and filters by it.

3. **Files created:** `apps/backend/src/modules/order-ops/**` (index, errors, service, 5 models, migration `Migration20261211182650.ts` + snapshot, 2 module specs), `apps/backend/src/workflows/order-ops/**` (deps, flows, notices, rules, supplier-sweep, jobs + 6 unit specs), `apps/backend/src/subscribers/order-ops-order-placed.ts`, `apps/backend/src/subscribers/order-ops-supplier-events.ts`, `apps/backend/src/jobs/order-ops-sweep.ts`, `apps/backend/src/jobs/supplier-order-sweep.ts`, `apps/backend/src/api/admin/ac/order-ops/**` (shared + 5 routes), `apps/backend/src/modules/notifications/templates/fulfilment/index.ts`, `apps/backend/src/modules/notifications/__tests__/fulfilment-templates.unit.spec.ts`, `apps/backend/integration-tests/http/order-ops.spec.ts`, this report.

4. **Files modified:** `apps/backend/src/modules/notifications/templates/index.ts` (render hook, default branch only, approved by the lead, own commit `688dba1`); `apps/backend/medusa-config.ts` (one module entry) and `apps/backend/src/api/middlewares.ts` (one import, two matchers) and `apps/backend/.env.example` (ORDER_OPS_* lines) in the wiring commit, which is the last commit again (the first wiring commit `81f3511` was reverted and re-applied at the end, no history rewrite).

5. **Important decisions (interpretations):**
   - Full shipment records `in_fulfilment → partially_fulfilled → fulfilled` in one transaction, same `at` (lead decision).
   - Risk screening is not in this package: `payment_verified → eligibility_pending` with reason `risk_screening_not_configured`.
   - Notice dedupe keys: `<order>:shipped`, `<order>:delivered` per order; `<order>:partially_shipped:<shipment>` and `<order>:delayed:<shipment>` per parcel. No partial notice once everything shipped; no shipped notice once everything is delivered.
   - Notice effect mode is `live` only when `MAIL_TRANSPORT=smtp`, else `simulation`. Governance deny → notice `denied`, require approval → `awaiting_approval`; neither retries by itself; an admin requeues through `POST notices/:id/send` (with `approval_id`). `sent` and `uncertain` are never requeued.
   - A rejected or cancelled supplier order stops the order (manual intervention) unless a newer generation for the same supplier replaced it.
   - Uncertain submissions are not reconciled automatically (settle window, contract 12); the order waits (bounded) for the admin reconcile.
   - Tunables (all optional, bounded): `ORDER_OPS_SYNC_INTERVAL_S` (3600), `ORDER_OPS_TRACKING_MISSING_AFTER_S` (5 days), `ORDER_OPS_FULFILMENT_MAX_DAYS` (45), `ORDER_OPS_DISCOVERY_WINDOW_S` (2 days), `ORDER_OPS_ADMIN_RATE_LIMIT` (60). For `.env.example` at integration.
   - **Contract text proposed (4.8):** the notice model and rules above; events consumed by order ops (`WAKE_EVENTS` list); no new action keys (uses `supplier_order.submit` through the supplier flows and `customer_message.send`).

6. **Tests performed (from `apps/backend`, Node 26.15.0, Postgres 16, Redis local):** `pnpm typecheck`; `pnpm lint`; `pnpm test:unit`; `pnpm test:integration:modules` restricted to `src/modules/order-ops src/modules/supplier-order`; `pnpm test:integration:http -- integration-tests/http/order-ops.spec.ts`; before the main merge also `notifications.spec.ts` and `supplier-orders.spec.ts`; a combined unit + module coverage run limited to the package's files; `python3 scripts/check_docs.py`.

7. **Test results (head after merging `origin/main` d60a524):** typecheck 0 errors; lint 0 errors, 5 warnings (none in AG-009-04 files); unit 4169/4169 passed (coverage thresholds met, including `src/jobs` and `src/subscribers` at 100 %); modules 89/89 (order-ops 31: storage 16, orchestration 15); HTTP order-ops 9/9. Before the merge: HTTP notifications 7/7, supplier-orders 14/14. Coverage (unit + module, package files): statements 98.2 %, lines 98.9 %, branches 89.6 %; `rules.ts`, `supplier-sweep.ts`, `jobs.ts`, subscribers and jobs 100 %; `flows.ts` lines 100 % / branches 89.7 %; `service.ts` lines 99.6 % / branches 80.9 % (remaining branches are `??` defaults in row mappers and input guards). Branch target of 95 % not reached for `service.ts` and `flows.ts`.

8. **Known defects / open issues:**
   - Order-level exceptions go through the port directly; if the port fails they are only logged (no pending store on order_ops).
   - `order.placed` has no event id; dedupe is the unique order row (a repeat advance is a no-op).
   - Discovery reads recent Medusa orders by `created_at` only (bounded window); older orders without a row need an admin advance.
   - Notice `uncertain` has no admin resolve route yet (visible in the read).
   - No cancellation flow (out of scope).

9. **Remaining work:** lead review and test-reviewer run; `.env.example` entries; freeze 4.8 notice text in the contract.

10. **Risks:** order and customer-message logic is high risk. Real Stripe capture, real supplier and real mail were not used: governance, exception port, order facts, routing offers and the supplier connector are fakes or the simulation in tests.

11. **Dependencies:** wave 1 on main (supplier_order flows and service, ops_exception port, governance port), Medusa Notification module with the ac-email provider, the render hook in `templates/index.ts`.

12. **Confidence and limitations:** good for the tested paths (duplicate deliveries, crash between steps with an unreleased lease, concurrent sweeps and job lease, governance deny and approval, bounded waits). NL and DE copy is a first draft (native review is an owner task). EUR 0 spent; synthetic data only.

13. **Recommended next steps:** independent review of the module, flows and notices; decide whether `uncertain` notices need an admin resolve route; enable the sweeps with `ORDER_OPS_SCHEDULE=on` only when the store goes operational.

14. **Git branch and commit reference:** `task/AG-009-04-order-orchestration`, base `c39b4e8`, merged `claude/prompt-009-015-wave-1` and `origin/main` (`d60a524`); head in the lead message.

## Review round (IR-W2-06, SEC-W2-10)
- LOW-1: ambiguous send errors are settled from Medusa's notification record (`notices.ts`), unit test added.
- LOW-2: `release` with a wait applies reason, due time and attempts only if the status is still the one the worker saw; module test with a concurrent admin transition.
- LOW-3: `advanceOrder` always records automated steps as the system actor; only the admin's resume transition carries the admin; HTTP test checks the history.
- LOW-4: the append-only test asserts TRUNCATE is refused.
- SEC-W2-10: `src/jobs/order-ops-sweep.ts` and `src/jobs/supplier-order-sweep.ts` run only when `ORDER_OPS_SCHEDULE=on` (default off), documented in `.env.example`.
- Coordinator addition: lost-order discovery pages through every order of the window (oldest first, 500 per page, at most 20 pages, logs `discovery.window_truncated` past that) and ingests at most the run limit; module tests with 1,100 orders and the caps.
- Coordinator addition: a governance outage on `customer_message.send` is no longer a final `denied`: it retries with backoff (nothing sent), and after the last attempt the notice fails and opens a `governance_denied` exception with reason `governance_unavailable`. `integration-tests/http/order-ops-governance.spec.ts` (new file, beside order-ops.spec) runs against the real governance module: level 0 deny, a simulated outage (spy on the real instance), and requeue once it is back.
- Second review (M2 rest, L1-L5): denied notices log `notice.parked` and open one `governance_denied` exception per store (dedupe `governance_denied:<store>:customer_message.send`); `awaiting_approval` logs `notice.parked`. Superseded notices are skipped (`partially_shipped` after shipped/delivered, `delayed` after delivered); parcels of rejected or cancelled supplier orders are never shown. The order lease is renewed before every further step (lost → stop, `busy`/`lease_lost`). The admin send route passes the admin as governance actor and logs who requeued (ids only; no column, the migration is unchanged). `not_confirmed` → `uncertain` without a lookup. Tests: an invalid later path step writes nothing; lease renewal and loss; real-governance level 0 deny with one store exception.
- Lead review r2 (IR-W2-25): a send error is retried only for codes that fail before the server accepts the message (`smtp_4xx`, `econnrefused`, `econnection`, `enotfound`, `edns`, `eauth`, `etls`, `eenvelope`); every other error, including timeouts, resets, `send_failed` and `not_confirmed`, is `uncertain` and never re-sent (this replaces the earlier lookup-based settling on the send path). The governance-outage exception is deduped per store (`governance_unavailable:<store>`). Only real ingests count toward the discovery limit. `order-ops-governance.spec` fails when the governance module is missing.
- INFO-5: risk screening stays skipped (`risk_screening_not_configured`); AG-009-03 owns risk.ts, the lead wires `screenOrderRisk` at integration.
- The list route is `GET /admin/ac/order-ops?store_id=` (not `/orders`); history is `GET /admin/ac/order-ops/:order_id?store_id=`.

## Change log
- 2026-12-11 AG-009-04 worker: created.
- 2026-12-11 AG-009-04 worker: review round IR-W2-06 / SEC-W2-10.
