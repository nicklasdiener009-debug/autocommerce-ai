# Completion report — AG-003-04

Status: authoritative
Owner: CEO

1. **Assignment:** PROMPT-003 workstream D, brief `AG-003-04-brief.md`: the deferred PROMPT-002 payment findings AG6-03 (cart binding), AG6-04 (session reuse re-check), AG6-07 (delayed-webhook tests) and R-024 (Redis rate limits), plus the CEO's request for an `ac.payment.unreconciled` event. Checklist rows D1-01..D4-03 and P1-04.
2. **Work completed:**
   - P1-04: design note [checkout-hardening.md](../../../architecture/checkout-hardening.md), accepted by the CEO.
   - R-024: a shared limiter in Redis and a reusable `rateLimit()` middleware. Merged as PR #28 (`ba2de6f`).
   - AG6-03: a SHA-256 binding of the validated cart, stored in `order_access` and checked in three places: on reuse at start, in the webhook pre-check, and in a `completeCartWorkflow` `validate` hook inside Medusa's cart lock. A mismatch gives no order, marks the cart `needs_attention` at once, logs `payment.binding_mismatch` with ids only, and makes a new start answer 409. Legacy records without a binding fail closed.
   - AG6-04: before reuse, start checks Stripe's own view of the session: `open`, test mode, payment mode, EUR, metadata session, `order_ref`, `client_reference_id` and amount all match, plus the 5-minute margin and the binding. Otherwise start makes a new session, and Medusa's delete step expires the old one. This adds no extra Stripe call, because start reuses the retrieve it already makes for the 409 check.
   - AG6-07: integration tests for the delayed-webhook phase. A real-Stripe E2E test checks that a return page opened before payment turns `paid` by itself, without a reload.
   - Event: `ac.payment.unreconciled` `{ cart_id, payment_session_id }` is emitted once per cart. A conditional `UPDATE` on `attention_reason` makes sure of that, whether the cause is a binding mismatch or the AG6-01 threshold.
3. **Files created (PR 2):**
   - `apps/backend/src/api/store/ac/cart-binding.ts`
   - `apps/backend/src/api/store/ac/session-reuse.ts`
   - `apps/backend/src/workflows/hooks/complete-cart-binding.ts`
   - `apps/backend/src/modules/order-access/migrations/Migration20261127041700.ts`
   - `apps/backend/src/api/__tests__/checkout-hardening.unit.spec.ts`
   - this report

   PR #28 created `apps/backend/src/lib/rate-limit/*`, `apps/backend/src/api/store/ac/rate-limits.ts`, the two-process test and its child fixture, and the design note.
4. **Files modified (PR 2):**
   - start route, status route, webhook guard;
   - `order-access` model, service and snapshot;
   - `integration-tests/http/checkout.spec.ts`;
   - `apps/storefront/e2e/checkout.stripe.spec.ts`;
   - the design note (status accepted).
5. **Important decisions:**
   - The binding is checked at completion too, not only in the webhook, because Medusa waits 5 s before it processes a webhook and a total-preserving edit is still accepted in that window.
   - The webhook answers 200 on a mismatch, so Stripe does not retry. A retry would fail the same way.
   - Refunds stay manual (unchanged rule).
   - Rate limits: failed status lookups fail closed, checkout start fails open. Medusa's `trust proxy=1` makes `req.ip` spoofable, so the limiter uses `TRUSTED_PROXY_HOPS` instead.
   - **Carts without an `order_access` record (CEO question):** the completion hook fails closed with `no_record`. That blocks nothing we need, because in Medusa 2.23.0 only two code paths call `completeCartWorkflow`:
     - `POST /store/carts/:id/complete` (`medusa/dist/api/store/carts/[id]/complete/route.js`), which our middleware blocks for store clients (AG6-02);
     - `completeCartAfterPaymentStep` in `processPaymentWorkflow` (the webhook path), whose carts always come through the start route and so have a record.

     I searched `core-flows`, `medusa` and `@medusajs/draft-order`: draft orders, the admin API and our seed script never complete carts. Only the stripe-checkout provider sends webhooks.
   - **Path note for the CEO:** the completion hook lives in `src/workflows/hooks/`. That folder is outside the brief's allowed paths, but the brief's "completion path" check needs it there. It is also a new custom piece for contract section 9 (first-shopping-journey.md), whose table the CEO owns. Please add it.
6. **Tests performed (exact commands):**
   - `python3 scripts/check_docs.py`
   - `python3 -m unittest discover -s scripts/tests -v`
   - `pnpm check`
   - from `apps/backend`: `DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379 pnpm test:integration:http`

   Environment: Node 26.13.1, pnpm 10.28.0, apt Postgres 16 and Redis 7, on branch `claude/project-thread-1iqq7g` rebased onto `main` `ba2de6f`.
7. **Test results:**
   - check_docs: exit 0. Tooling tests: OK.
   - `pnpm check`: exit 0, including backend unit tests 125/125 (30 of them new in `checkout-hardening.unit.spec.ts`).
   - HTTP integration: 2 suites, 42/42 passed. 11 of those tests are new in PR 2: 5 for binding, 4 for reuse, 2 for delayed webhooks, and the AG6-01 test now also covers the event.
   - The real-Stripe E2E was not run here, because the cloud sandbox blocks api.stripe.com. It runs only in the CI E2E job on the PR.
8. **Known defects:** none known.
9. **Remaining work:**
   - The CEO adds pointers to this note in contract sections 5, 7 and 9.
   - AG-003-03 writes the subscriber for `ac.payment.unreconciled`.
   - AG-003-01: staging sets `TRUSTED_PROXY_HOPS=1` behind Caddy.
10. **Risks:**
    - The new E2E test needs payment plus webhook to finish within the return page's 60 s polling window. If CI's Stripe is slow, it fails visibly. That would be a real UX finding, not something to hide.
    - `start_ip` (300 per minute) is in practice a global ceiling in staging (CEO note).
    - A Redis outage makes failed lookups 429. Valid tokens are unaffected.
11. **Dependencies:** PR #28 (merged). No new dependency in PR 2.
12. **Confidence and limitations:**
    - High for the backend paths. They ran against real Postgres and Redis, with a local Stripe FIXTURE and locally signed events, which prove our code, not Stripe.
    - The real-Stripe confirmation depends on the CI E2E run.
13. **Recommended next steps:**
    - Merge PR 2 once CI, Stack CI and E2E are green.
    - Follow-up: let the storefront forward the customer IP through a trusted hop, so per-IP limits become per customer.
    - D5-01, other deferred items still open: image size trimming (from PROMPT-002 section M). R-014 (Ampere run) belongs to workstream A. I saw no other open code finding while in this code.
14. **Git branch and commit reference:** PR #28 merged as `ba2de6f`. PR 2 is on `claude/project-thread-1iqq7g`; its head is in the PR.

Resource use: project thread tokens n/a (not reported). No subagents. Money spent: none.

## Change log
- 2026-11-27 AG-003-04: created.
