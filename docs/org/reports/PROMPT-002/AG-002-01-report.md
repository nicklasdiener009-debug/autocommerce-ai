# Completion report — AG-002-01 (Backend + Payments engineer)

Status: record
Owner: CEO

Prompt: PROMPT-002 · Task: T-002-01 · Brief: [AG-002-01-brief.md](AG-002-01-brief.md) · Contract: [first-shopping-journey.md](../../../architecture/first-shopping-journey.md) v2

1. **Assignment:** Medusa side of the first shopping journey (contract v2 sections 2 to 7 and 9): idempotent demo seed, `stripe-checkout` payment provider (Stripe-hosted Checkout), `order_access` module, checkout start and order status routes, store-API hardening and webhook middlewares, webhook idempotency, live-key guard, identifier-only logs, `/health` documentation, unit and integration tests.

2. **Work completed:**
   - Seed `src/scripts/seed-demo.ts` (+ data `demo-catalogue.ts`): sales channel `AutoCommerce Demo`, one publishable key `AutoCommerce Demo storefront`, store EUR tax-inclusive with `supported_locales` nl-NL and de-DE, regions `Nederland`/`Deutschland` (one country each, EUR, `automatic_taxes` and `is_tax_inclusive`, provider `pp_stripe-checkout_stripe-checkout`), tax regions NL 21% and DE 19% (`tp_system`, named `TEST CONFIGURATION`), stock location `Demo warehouse (virtual)` with the manual fulfilment provider, fulfilment set with NL and DE zones, one `Demo shipping (test only)` option per zone at EUR 0.00, 8 `demo-` products (metadata `{demo: true}`, `/demo/<name>.svg` images agreed with AG-002-02; 3 single-variant, 4 with option variants; `demo-poster` is draft; `DEMO-TEE-L-WHT` has zero stock), 96 translations (product, variant, option, option value; nl-NL and de-DE). Every object is matched before it is created. `db:reset` script (local only).
   - Provider `src/modules/stripe-checkout/`: Checkout Session with `metadata {session_id, amount_cents, order_ref}`, `client_reference_id = order_ref`, `?ref=` success/cancel URLs, `locale`, `customer_email`, `expires_at` now + 31 min, idempotency key `ac-checkout:<session>:<cents>` (updates add `:r<revision>`); `authorizePayment`/`getPaymentStatus` bind session ID, amount, EUR and `livemode=false` and map status x payment_status per contract; `deletePayment`/`cancelPayment` expire the Checkout Session; `refundPayment` throws and logs `payment.refund_required`; webhook mapping with 3,600 s worker tolerance; BigInt cents conversion; email removed from stored session data.
   - `src/modules/order-access/` (tables `order_access`, `processed_stripe_event`, migration included): opaque 16-byte `order_ref`, SHA-256 of a fresh 32-byte token rotated on every start call, constant-time compare, Stripe event claim by primary key.
   - Routes: `POST /store/ac/checkout/:cart_id/start` (zod/business validation with all eight codes, cart lock, create/refresh payment collection, reuse of an open matching Checkout Session, `{checkout_url, order_ref, access_token}`); `GET /store/ac/orders/:order_ref/status` (`x-ac-order-token`, uniform 404, in-process rate limit on failed lookups, `pending/paid/failed/expired/canceled`, Stripe retrieve when no order exists, minimal order view with masked email).
   - Middlewares (`src/api/middlewares.ts`, functions in `src/api/guards/`): webhook signature pre-check + event de-duplication + `payment.orphaned` and `payment.amount_mismatch` drops; guest `GET /store/orders/:id` blocked (authenticated customer and order ownership required); `metadata` rejected anywhere in store cart and line-item bodies; 404 for completed carts on `/store/carts/:id*`; store `POST /store/payment-collections` and `.../payment-sessions` blocked; line quantity 1 to 10.
   - Live-key guard in `medusa-config.ts` (any Stripe key variable that is not `sk_test_`/`rk_test_`, or any variable holding `sk_live_`/`rk_live_`, stops startup; verified: `medusa start` exits 1).
   - Docs: local-development.md section "First shopping journey backend (PROMPT-002)"; system-overview.md section 6.

3. **Files created:** `apps/backend/src/modules/stripe-checkout/{index,service,client,guard,money,signature,webhook,log}.ts` and `__tests__/{money,webhook,signature,guard}.unit.spec.ts`; `apps/backend/src/modules/order-access/{index,service}.ts`, `models/{order-access,processed-stripe-event}.ts`, `migrations/Migration20261126130853.ts`; `apps/backend/src/api/middlewares.ts`, `src/api/guards/{stripe-webhook,store-hardening}.ts`; `apps/backend/src/api/store/ac/{constants,validation,order-status}.ts`, `checkout/[cart_id]/start/route.ts`, `orders/[order_ref]/status/route.ts`; `apps/backend/src/api/__tests__/checkout-helpers.unit.spec.ts`; `apps/backend/src/scripts/{seed-demo,demo-catalogue}.ts`; `apps/backend/scripts/db-reset.sh`; `apps/backend/integration-tests/{helpers.ts,fixtures/stripe-fixture-server.ts,http/checkout.spec.ts}`; this report.

4. **Files modified:** `apps/backend/medusa-config.ts` (guard, payment module with provider, `order_access` module, webhook delay env), `apps/backend/package.json` (`stripe` 23.2.0, scripts `seed:demo`, `db:reset`), `apps/backend/.env.example` (names only), `pnpm-lock.yaml`, `docs/engineering/local-development.md`, `docs/architecture/system-overview.md`.

5. **Important decisions:**
   - npm package added: `stripe@23.2.0` (official SDK, the exact version `@medusajs/payment-stripe` already installs). Nothing else added. (`ioredis` was tried for the event store and removed when contract v2 moved idempotency into `order_access`.)
   - Idempotency store: the `order_access` module's `processed_stripe_event` table (primary key = Stripe event ID). Claimed at ingress; released if anything downstream answers non-2xx so a Stripe retry is processed.
   - **Stricter than the contract (please confirm):** `deletePayment` expires an open session, but when Stripe shows the session already complete and paid (or an async payment still processing), it refuses instead of deleting, so Medusa keeps the payment session and rejects the cart change. Reason: deleting it would orphan a real payment. The start route answers such a repeat call with `409 { code: "payment_pending" }`, a code not in the contract list. Test: "refuses to replace a session that Stripe already shows as paid".
   - The webhook middleware also compares Stripe `amount_total` with the Medusa payment session amount (not only with `metadata.amount_cents`) before handing an event to Medusa.
   - Status `canceled` = no Stripe Checkout payment session left on the cart and no order (the cart changed after checkout started). `failed` also covers a Stripe-side binding/amount mismatch.
   - Order access token rotates on every successful start call; the old token stops working. A failed start leaves the old token valid (B-03).
   - Security review fixes (PR #17 review, B-01..B-05): status limiter counts only failed lookups per IP (default 30/min, `STATUS_RATE_LIMIT`), so valid tokens are never throttled; per-cart start throttle (default 10/min, `START_RATE_LIMIT`), both answering `429 { code: "rate_limited" }`; event bus `jobOptions.removeOnFail: true`; token rotated only after reuse or create succeeded; `updatePayment` idempotency key `ac-checkout:<session>:<cents>:r<revision>`, unique per update. Contract code list needs `payment_pending` (409) and `rate_limited` (429).
   - Tests use a local Stripe **fixture** server through the real SDK (`STRIPE_FIXTURE_API_URL`, honoured only with `NODE_ENV=test` and a localhost URL).

6. **Tests performed (exact commands):** run in the cloud container with Node 26.13.1, pnpm 10.28.0, apt PostgreSQL 16, redis-server.
   ```
   python3 scripts/check_docs.py
   python3 -m unittest discover -s scripts/tests
   pnpm check
   DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379 pnpm --filter @autocommerce/backend test:integration:http
   pnpm --filter @autocommerce/backend seed:demo   # twice, against a migrated local DB
   STRIPE_TEST_SECRET_KEY=sk_live_refuse_me npx medusa start   # in apps/backend after build
   ```

7. **Test results:** all green on 2026-11-26 (cloud container).
   - `check_docs.py`: exit 0. `unittest discover -s scripts/tests`: `Ran 58 tests ... OK`.
   - `pnpm check`: exit 0. "All matched files use Prettier code style!"; lint 0 errors (1 warning, item 8); typecheck both apps; backend `Tests: 81 passed, 81 total`; storefront `Test Files 1 passed (1)`; "Backend build completed successfully", "Frontend build completed successfully".
   - `test:integration:http`: `Tests: 26 passed, 26 total` (after the B-01..B-05 fixes; real Postgres 16 + Redis, Stripe **fixture** server and locally signed **fixture** events). Covers: seed twice without duplicates; draft hidden, exact-locale translation, out-of-stock/draft/unpriced not addable; price in body ignored or rejected; `metadata` rejected (top level and nested); quantity 1 to 10; store payment-collection/session creation blocked; all eight start codes (unknown/malformed/empty cart, completed cart, missing field, invalid email, invalid address, unsupported country, billing differs, item unavailable via stock and via draft, no shipping method); session bound to Medusa session and amount, idempotency key, 31-minute expiry, no email stored; repeat start reuses the session and rotates the token; cart change expires the old Checkout Session (expire call asserted) and a late paid webhook logs `payment.orphaned` with no order; paid session not replaceable; signed `checkout.session.completed` gives exactly one paid order with the minimal masked view; 5 identical + 2 async-succeeded concurrent deliveries give one order, redelivery ignored; forged, missing, tampered and 600 s old signatures are 400 with no order and no processed-event row; Stripe-side, Medusa-side and livemode amount mismatches never paid; async failed gives `failed`, expired gives `expired`; status route 404 identical for unknown ref, missing and wrong token; guest `GET /store/orders/:id` 401; completed cart 404 on GET and POST; no email, address, token or secret in logs; a start that fails at Stripe keeps the old token valid (B-03); the 11th start in a minute on one cart is 429 (B-04); failed status lookups hit 429 while the valid token keeps getting 200 (B-01).
   - Unit (in the 81): cents conversion incl. rounding and a 0 to 10,000 cent round trip; webhook mapping per event type and per status x payment_status pair; session-ID and amount binding; signature failures; delayed retry accepted at 1,800 s and refused beyond 3,600 s in the worker; live-key guard (incl. `medusa-config.ts` throwing); token hashing and `timingSafeEqual`; address/postal validation; masked email; limiter; log redaction; A to B to A amount updates use distinct idempotency keys (B-05); event bus `removeOnFail` set (B-02).
   - Seed twice on the local DB: second run `created={}`; 8 products, 96 translations, 2 regions.
   - Live key: `medusa start` prints "STRIPE_TEST_SECRET_KEY is not a Stripe test key ... refusing to start" and exits 1. With a test key: `GET /health` 200; unsigned webhook `400 {"code":"invalid_signature"}`.
   - Not run: anything against real Stripe (blocked in the cloud by D-020; T-002-03), CI, the owner's Mac.

8. **Known defects:** None known. Lint shows `@medusajs/no-service-mutations-in-api-route` warnings for `orderAccess.ensureOrderRef`/`rotateToken` in the start route; it runs inside the cart lock and is a single insert/update, so I left it rather than adding a workflow that section 9 does not list.

9. **Remaining work:** Provider against real Stripe test mode (T-002-03 CI E2E with `stripe listen`; nothing in this PR has talked to api.stripe.com). Storefront integration (AG-002-02). CI job for `test:integration:http` with Postgres and Redis services (T-002-03; command above).

10. **Risks:**
    - Payment correctness is proven against a fixture, not Stripe: field names and `expand` behaviour come from the stripe 23.2.0 types. The E2E job is the real check.
    - Rate limits are per process. The status limit counts only failed lookups, but those still share one bucket for all storefront visitors (server-side calls), so a burst of bad links can make other visitors' bad links 429 for a minute; valid tokens are unaffected.
    - Medusa's Redis event bus keeps the raw webhook payload (email, address) in Redis while a job is queued or retrying; completed and (since B-02) failed jobs are removed.
    - A refund case (paid Checkout Session whose cart could not be completed) is only logged (`payment.refund_required` / `payment.orphaned`), handled by hand per market-and-checkout-rules.md.

11. **Dependencies:** Contract v2 (merged in PR #11). AG-002-02 uses `x-medusa-locale`, the seed's publishable key and `/demo/*.svg`. T-002-03 needs `STRIPE_TEST_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STOREFRONT_URL`, Postgres and Redis.

12. **Confidence and limitations:** High for the code paths the 26 integration and unit tests cover; medium for live Stripe behaviour until E2E runs. `pnpm check` and the integration suite ran in the cloud container, not on the owner's Mac or in CI.

13. **Recommended next steps:** Run the CI integration job and the Stripe E2E on this branch; decide on the stricter delete behaviour and the `payment_pending` 409 (contract wording).

14. **Git branch and commit reference:** branch `claude/project-thread-b4gv4s`, implementation commit 9ecab33 (based on `main` 886ea24); this report line is updated in the following commit.

## Addendum: code review AG-002-06 (2026-11-26)
- AG6-02: `POST /store/carts/:id/complete` answers `404` for store clients (same guard as payment-collection creation). Verified the test fails without it: Medusa answered `200` and completed the cart while the payment was only processing.
- AG6-06: the `409 payment_pending` path did not work through Medusa: the core `delete-payment-sessions` step catches the provider's refusal and the workflow then fails with "Could not delete all payment sessions", so the start route answered `500`. The paid session was still kept, so no payment was orphaned. The start route now retrieves the cart's existing Checkout Sessions itself and answers `409` before any workflow runs. The error carries a typed code (`payment_pending`, `src/modules/stripe-checkout/errors.ts`). Side effect: a paid session is no longer handed out again by the reuse path (part of AG6-04).
- AG6-01: when Stripe shows the payment captured, no order exists, and the PaymentIntent is older than `PAYMENT_UNRECONCILED_MINUTES` (default 10), the status route answers `{ state: "needs_attention" }` and logs `payment.unreconciled` (cart, payment session and Checkout Session IDs only). Nothing is refunded.
- AG6-05: the lock comment in `constants.ts` is corrected. Only the start route takes that lock.
- Tests: `test:integration:http` 29 of 29, with three new tests: cart completion blocked, 409 `payment_pending`, `needs_attention` after a stock race.

## Change log
- 2026-11-26 PROMPT-002 AG-002-01: created.
- 2026-11-26 PROMPT-002 AG-002-01: security review fixes B-01..B-05.
- 2026-11-26 PROMPT-002 AG-002-01: addendum for code review AG-002-06.
