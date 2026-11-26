# Security review: first shopping journey (AG-002-05)

Status: complete for the heads in section 1 (re-review needed if those PRs change security-relevant code)
Owner: CEO

Independent security review for PROMPT-002, agent AG-002-05, permission R1 (read-only on the code under review, local test runs only). Scope is owner prompt section 13: guest order access, cart/session handling, API validation, XSS, CSRF, webhook signature and idempotency, rate limiting, secrets, error messages, logging/PII, dependencies, CORS and the frontend/backend trust boundary. The contract reviewed against is [first-shopping-journey.md](../../../architecture/first-shopping-journey.md) v2.

Rule: a critical or high finding blocks merge of the PR it is in.

## 1. What was reviewed
| Input | Head reviewed | State |
|---|---|---|
| Storefront PR #15 (`feat(T-002-02)`) | `2ab1610` | reviewed in full (all `app/`, `components/`, `lib/`, `next.config.ts`, `.env.example`) |
| E2E PR #13 (`test(T-002-03)`, draft) | `0c631f3` | reviewed: `.github/workflows/e2e.yml`, `e2e/ci/*`, `e2e/support/*` |
| Docker/staging PR #12 (`T-002-04`) | `1a091b4` | reviewed: both Dockerfiles, `.dockerignore`, `docker-compose.staging.yml`, staging design doc |
| Backend + Stripe PR #16 (`T-002-01`) | `428d259` | reviewed: `src/api/**` (middlewares, guards, start and status routes, validation), `src/modules/stripe-checkout/**`, `src/modules/order-access/**`, `medusa-config.ts`, `.env.example`, integration tests |

## 2. Verdict
| PR | Critical | High | Medium | Low | Info | Merge blocked by security? |
|---|---|---|---|---|---|---|
| #16 backend | 0 | 0 | 1 | 4 | 2 | No |
| #15 storefront | 0 | 0 | 1 | 3 | 2 | No (B-01 needs a storefront part) |
| #13 E2E | 0 | 0 | 0 | 2 | 1 | No |
| #12 Docker/staging | 0 | 0 | 1 | 2 | 0 | No (design only, nothing deployed; fix before any deployment) |

**No critical or high findings, so nothing is blocked from merging on security grounds.** The core controls hold and are tested: the webhook signature is checked on the raw body before the event bus, event IDs are de-duplicated atomically, the amount, currency, test mode and session are bound, the guest token is a hashed 256-bit value compared in constant time, the built-in guest order route is blocked, and so are `metadata` writes, completed carts and store payment-session creation. A live key also stops startup.

The three Medium findings should be fixed before the first public deployment (staging), not necessarily before merge: B-01 lets anyone hide order confirmations for every customer, S-01 adds the missing security headers, and D-01 stops the storefront container getting all backend secrets.

## 3. Findings

### Backend PR #16

**B-01 (Medium): one shared rate-limit bucket lets anyone hide every customer's order confirmation.**
`src/api/store/ac/orders/[order_ref]/status/route.ts:177` limits by `req.ip`, at 120 requests per minute (`src/api/store/ac/order-status.ts:56-58`). All customers reach this route through the storefront server, so they share one bucket. The limiter also runs before the ref format check. The storefront then turns any non-2xx answer, including 429, into `null` (`apps/storefront/lib/store.ts:192`), which `paymentView` shows as `no_access` (`apps/storefront/lib/payment-state.ts:15`): "open this page from the browser you ordered with".
Reproduce: send about 2 requests per second to the storefront, e.g. `curl -s -b 'ac_order_AAAAAAAAAAAAAAAAAAAAAA=x' https://shop/nl/order/AAAAAAAAAAAAAAAAAAAAAA`. Each request makes one backend status call. Once the bucket is full, every real customer's return page and order page shows "no access" for the rest of the minute. Only 4 customers polling at once (one call every 2 s) already use the whole budget. Behind Caddy without trust-proxy, direct API callers share the same bucket too. No data leaks and payments are unaffected; the damage is to availability and trust.
Fix (both parts):
1. Backend: count only failed lookups (404) per IP, or drop the limiter for this route. The token is 256 bits, so brute force is not a real risk; the limiter mainly protects load.
2. Storefront: treat 429 and other non-404 errors as "unavailable, try again", never as `no_access`.

**B-02 (Low): raw webhook payloads with customer PII stay in Redis after failed jobs.**
The backend author's note is confirmed. Medusa's payment module emits the verified webhook (raw body and headers) onto the Redis event bus. `@medusajs/event-bus-redis` 2.23.0 sets `removeOnComplete: true` but no `removeOnFail` (`dist/services/event-bus-redis.js:153`), and `medusa-config.ts:22-25` passes no `jobOptions`. A webhook job that fails all its attempts keeps the Stripe Checkout Session payload, including the customer's email, name and address, in Redis indefinitely. That conflicts with "no personal data at rest outside the order", and D-03 (no Redis password) makes it worse.
Fix: set `jobOptions: { removeOnFail: { age: 604800 } }` (7 days, enough for diagnosis) on the event-bus-redis module, and record the retention in the security baseline.

**B-03 (Low): the access token is rotated before the start route has succeeded.**
`src/api/store/ac/checkout/[cart_id]/start/route.ts:284` calls `issueAccess` (new token, old hash overwritten) before reuse or creation of the payment session. If the call then fails, the customer's existing cookie token is already invalid and no new token comes back. Failure here means 409 `payment_pending` from `expireOrRefuse`, or a 500 on a Stripe error. Example: the customer pays, the webhook is still pending, the open session is within 5 minutes of expiry, and the customer presses "pay" again from another tab. The paid order is then readable by nobody until a new start succeeds, which it cannot do while payment is pending.
Fix: rotate the token only after the payment session has been reused or created, inside the same lock. Return the existing ref with the new token only on success.

**B-04 (Low): no throttle on the checkout start route.**
Every start for a cart whose amount changed creates a Stripe Checkout Session, and expires the old one. A script holding its own cart can alternate quantity changes and starts, using up the account's Stripe API rate limit (shared by all customers) and blocking checkout for everyone. The Store API is public with the publishable key.
Fix: a per-cart limit in the start route, for example 10 starts per cart per 10 minutes. This works whatever `req.ip` is behind the proxy.

**B-05 (Low, functional): Stripe idempotency key reused across amount changes in `updatePayment`.**
`src/modules/stripe-checkout/service.ts:175` keys session creation by `ac-checkout:<payment session>:<cents>`. If one Medusa session goes amount A → B → A within 24 h, the third create reuses the first key with different parameters (`expires_at`), and Stripe answers with an idempotency error or replays the expired session. The customer cannot pay. This is not exploitable, but it is a checkout failure.
Fix: add a nonce (e.g. the creation timestamp) to the key, or never update in place (Medusa normally deletes and recreates sessions).

**B-06 (Info): storefront does not know the new 409 `payment_pending` code.** The backend added it (route.ts:346-350, flagged to the CEO). `apps/storefront/lib/checkout-form.ts` `KNOWN_CODES` lacks it, so the customer sees the generic error instead of "your payment is being confirmed". Add it to the contract section 5 and the dictionaries.

**B-07 (Info): checks that passed** (evidence: code read at `428d259` plus 81 unit and 23 HTTP integration tests run locally, all green, section 6).
- Webhook: `stripe-signature` verified with `Stripe.webhooks.constructEvent` on `req.rawBody` at ingress, 300 s tolerance (`src/api/guards/stripe-webhook.ts:141-153`); repeated or missing headers are rejected (`signature.ts:34`); the worker verifies again at 3,600 s (`service.ts` `getWebhookActionAndData`). Tests: bad or missing signature gives 400 and no state change.
- Idempotency: Stripe event ID is the primary key of `processed_stripe_event`; a duplicate insert gives 200 and no work; the claim is released on non-2xx (`stripe-webhook.ts:159-184`). Tests: duplicate and concurrent deliveries give one order.
- Payment binding: `metadata.session_id`, `amount_cents`, `amount_total`, `currency=eur`, `livemode=false` and `mode=payment` are checked in the webhook mapping, the ingress guard (against the Medusa session amount) and `authorizePayment`. `no_payment_required` is never captured. A session already paid or processing cannot be deleted (cart changes refused). Tests: amount mismatch, failed and expired are never paid; a late webhook for a replaced session is orphaned.
- Guest access: `order_ref` is 16 and the token 32 bytes from `crypto.randomBytes`; only the SHA-256 is stored; the compare is `timingSafeEqual` on fixed-length hashes, with a dummy compare for unknown refs (`order-access/service.ts`). Unknown ref, missing and wrong token give the same 404. The response carries name, city, country and masked email only. `order_access` has no HTTP route.
- Store-API hardening (`src/api/middlewares.ts`): guest `GET /store/orders/:id` needs an authenticated customer who owns the order; `metadata` is rejected at any depth in every cart and line-item body (Medusa's `toExpressPath` turns `/*` into a nested wildcard, so `/line-items/:id` is covered); completed carts give 404; store payment-collection and session creation give 404; quantity 1 to 10. Price fields in bodies are ignored (test).
- Secrets: the live-key guard scans every env variable for `sk_live_`/`rk_live_` at config load; Medusa 2.23.0 refuses to start in production without `JWT_SECRET`/`COOKIE_SECRET` (`@medusajs/framework/dist/config/config.js:79-92`); `.env.example` holds placeholders only; the fixture Stripe endpoint is honoured only with `NODE_ENV=test` and localhost.
- Errors and logs: start route answers `{ code, message }` or a generic 500; `formatLog` drops any value that is not a short identifier and anything that looks like a key, so payloads, emails and secrets cannot be logged by mistake (test "logs carry identifiers only"). Email is not stored in the payment session data.
- CORS: `STORE_CORS`, `ADMIN_CORS`, `AUTH_CORS` come from the environment with specific origins in `.env.example` and CI; no `*`.

### Storefront PR #15

**S-01 (Medium): no security response headers (clickjacking, MIME sniffing, referrer).**
`apps/storefront/next.config.ts:3-11` sets no `headers()`. No `Content-Security-Policy`/`frame-ancestors`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` or `Strict-Transport-Security`. The checkout form and the order page can be framed by any site.
Reproduce: `pnpm --filter @autocommerce/storefront build && pnpm --filter @autocommerce/storefront start`, then `curl -sI http://localhost:8000/nl/cart`: none of those headers appear.
Fix: add `async headers()` in `next.config.ts` for `/:path*` with at least `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`. HSTS can stay in Caddy (staging design section 5). A full script CSP can follow later. Not a merge blocker; must be in place before any public deployment.

**S-02 (Low): `line_id` from the form is not validated, so `..` is resolved as a path segment.**
`apps/storefront/lib/actions.ts:84` and `:100` pass `line_id` unchecked to `lib/store.ts:134` and `:141`. `encodeURIComponent("..")` is still `..`, and `fetch` normalises dot segments. Checked locally: `new URL("http://b/store/carts/cart_1/line-items/" + encodeURIComponent("..")).pathname` is `/store/carts/cart_1/`. A crafted server-action call therefore sends `POST /store/carts/<own cart> {quantity}` or `DELETE /store/carts/<own cart>/`. The impact is limited to the caller's own cart, and Medusa's validator should reject the body. Still, the storefront should never choose a different route than the one it means.
Fix: check `line_id` with the same `^[A-Za-z0-9_-]{1,64}$` pattern already used for `variant_id` (`actions.ts:57`) before calling the store helpers.

**S-03 (Low): guest order-token cookies pile up on every request.**
`lib/actions.ts:190` sets one cookie `ac_order_<ref>` per checkout start, `path=/`, 30 days (`lib/cookies.ts:44`). A cart that is changed and restarted, or a customer who orders often, sends every token on every request. That is more exposure in logs and proxies, and after enough cookies it can exceed header limits and break the site for that browser (HTTP 431).
Fix: keep the cookie on `/` (both locales need it), but delete older `ac_order_*` cookies whose order is no longer `pending`/`paid`, or cap the count (for example keep the newest 5). Low, because these are httpOnly, SameSite=Lax, Secure in production, and a token only reveals its own order.

**S-04 (Low): `/switch-market` accepts a POST without an `Origin` header.**
`app/switch-market/route.ts:21` rejects a foreign `Origin` but allows a missing one. Browsers send `Origin` on cross-site form POSTs, and the cart cookie is SameSite=Lax (not sent on cross-site POST), so the worst a forged request can do is set `ac_locale`. Low.
Fix (optional): also require `Origin` or `Sec-Fetch-Site: same-origin` to be present.

**S-05 (Info): backend URL and publishable key use `NEXT_PUBLIC_` names.**
`lib/medusa/client.ts:26-27`. They are read only in server code today, and both values are public by design. But `NEXT_PUBLIC_*` is inlined into any client bundle that imports `client.ts`, so a later import from a `"use client"` component would ship them silently. Consider server-only names (or `import "server-only"` in `client.ts`) when the E2E workflow allows it.

**S-06 (Info): checks that passed.**
- XSS: no `dangerouslySetInnerHTML` anywhere; all backend text is rendered as React text. Images are reduced to `/demo/*.svg` paths (`lib/catalogue.ts` `toLocalImagePath`), so no backend-supplied URL reaches `src`.
- Open redirects: checkout redirect only to `https://checkout.stripe.com` (`lib/checkout-form.ts` `isStripeCheckoutUrl`); `switchLocalePath` only rewrites `/<locale>/...` paths and rejects `//` and `\`.
- CSRF on server actions: Next.js 16 compares `Origin` with `Host` for every server action by default; no `serverActions.allowedOrigins` widening.
- Trust boundary: prices and totals are only displayed, never sent (`addLineItem` sends `variant_id` and `quantity` only; checkout start sends `{}`). Cart ID comes only from the httpOnly cookie, never from a URL or form.
- Cookies: `httpOnly`, `SameSite=Lax`, `Secure` when `NODE_ENV=production` (`lib/cookies.ts:29-38`); the order ref is validated before it becomes a cookie name.
- Errors: `app/[locale]/error.tsx` shows no error details; backend 5xx become a generic "unavailable" state; no `console.*` logging of customer data.
- Order pages read the token only from this browser's cookie; without it, the backend is not even asked (`lib/order-page.ts:24-25`).

### E2E PR #13

**E-01 (Low): CI secrets are in the job environment during `pnpm install`.**
`.github/workflows/e2e.yml:199` writes `STRIPE_WEBHOOK_SECRET` (and `:175` the CI-only JWT/cookie secrets) to `$GITHUB_ENV` before `pnpm install` at `:202`, so any dependency install script would see them. The impact is small: pnpm 10 only runs install scripts for the four packages in `pnpm-workspace.yaml` `onlyBuiltDependencies`, the webhook secret belongs to one `stripe listen` session, and `STRIPE_TEST_SECRET_KEY` is correctly only set per step.
Fix: move "Install dependencies" above the two secret-generating steps.

**E-02 (Low): the full Stripe TEST secret key is used where a restricted key would do.**
D-020 stores a `sk_test_` key. CI only needs Checkout Sessions and webhook listening. A Stripe restricted key (`rk_test_`, free) limited to those permissions shrinks the blast radius if a branch workflow leaks it. Owner decision if wanted; the gate at `:67` would need to accept `rk_test_`.

**E-03 (Info): checks that passed.** Trigger is `pull_request` (not `pull_request_target`), so fork PRs get no secrets; `permissions: contents: read`; `persist-credentials: false`; actions SHA-pinned; service images digest-pinned; Stripe CLI download pinned by version and SHA-256; live keys rejected by the gate; per-run random CI secrets are masked; logs are redacted (`whsec_`, `sk_`, `rk_`, `pk_`) before the artifact upload, which keeps 7 days. Note that Playwright traces in the artifact contain synthetic test emails and order tokens of throwaway CI orders only.

### Docker/staging PR #12

**D-01 (Medium): storefront container gets every backend secret.**
`docker-compose.staging.yml:56` gives `storefront` the same `env_file: ./staging.env` as the backend (`:11`). That file holds `DATABASE_URL`, `JWT_SECRET`, `COOKIE_SECRET`, `STRIPE_TEST_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (design doc section 6). The storefront needs none of them, so a storefront RCE or SSRF would become full backend compromise. This breaks least privilege in the security baseline.
Fix: a separate `storefront.env` with only the storefront's variables (its `NEXT_PUBLIC_*` are build args anyway). Not blocking while nothing is deployed; must be fixed before the deployment prompt.

**D-02 (Low): runtime images not pinned by digest.**
`docker-compose.staging.yml:23` (`caddy:2-alpine`), `:64` (`postgres:17-alpine`), `:84` (`redis:7-alpine`) and the Dockerfile `NODE_IMAGE` default float. The design doc already plans digest pins (section 4); this entry only makes it a tracked item. Also note that staging uses Postgres 17 while CI uses 16.

**D-03 (Low): Redis has no password.**
`docker-compose.staging.yml:83-105`. It is only on the internal network, so this is defense in depth: Redis holds workflow state and locks, and any container on the network can flush it. Fix: `--requirepass` from a Compose secret and the password in the backend's `REDIS_URL`.

Passed: non-root images (`USER node`), multi-stage builds, no secrets in layers (CA passed as a BuildKit secret), `.dockerignore` excludes `.env*`, keys, `.git`, `.claude/`; only Caddy publishes ports; admin restriction and security headers are planned in Caddy; migrations are not run on start.

## 4. Dependency security
`pnpm audit` on all four PR heads (2026-11-26, pnpm 10.28.0): **1 moderate, 0 high, 0 critical.** The finding is `ajv` <8.18.0 ReDoS when the `$data` option is used (GHSA-2g4f-4pwh-qvx6), reached only through `apps/backend > @medusajs/cli > @medusajs/deps > @mikro-orm/migrations > umzug > @rushstack/... > ajv`. This is migration CLI tooling and does not handle request input, so it is **Low** in practice. Track it through Dependabot or a Medusa update; no override needed now. Storefront runtime dependencies (`next` 16.4.6, `react` 19.3.0) had no advisories.

## 5. Fix list in priority order
| # | Finding | PR | Before |
|---|---|---|---|
| 1 | B-01 shared status rate limit and 429 shown as "no access" | #16 and #15 | staging |
| 2 | S-01 security headers | #15 | staging |
| 3 | D-01 separate storefront env file | #12 | staging |
| 4 | B-03 rotate token only on success | #16 | staging |
| 5 | B-02 `removeOnFail` for webhook jobs, D-03 Redis password | #16, #12 | staging |
| 6 | B-04 start-route throttle, B-05 idempotency key, B-06 409 code | #16, #15 | staging |
| 7 | S-02 to S-04, E-01, E-02, D-02, ajv | various | when convenient |

## 6. Method and limits
- Manual code review of every changed security-relevant file at the heads in section 1.
- Tests run locally (2026-11-26): storefront `vitest run` 9 files, 63 tests passed; backend `pnpm run test:unit` 6 suites, 81 tests passed; backend `pnpm run test:integration:http` against local Postgres 16 and Redis, 1 suite, 23 tests passed. Those integration tests use a local Stripe fixture server and locally signed events, so they prove our code, not Stripe. Node 22.23.5 was used locally instead of the pinned Node 26, and installs used `--ignore-scripts`; neither affects a static review or the audit.
- B-01 reproduction is reasoned from the code (limiter, shared caller IP, storefront mapping), not executed end to end. Not run: storefront and backend together, the E2E workflow (needs the owner's Stripe key; cloud sessions cannot reach `api.stripe.com`), container builds. S-01 reproduction is written from the config, not from a captured response.
- Free tools only: `pnpm audit`, Node, manual review.

## 7. Re-review of fixes (2026-11-26)
| Finding | PR @ head | Result | Evidence |
|---|---|---|---|
| S-01 security headers | #15 @ `4777ab4` | **fixed** | `next.config.ts` `headers()` for `/:path*`; `next start` answered `/nl` with CSP `frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://checkout.stripe.com`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy` |
| B-01 storefront part | #15 @ `4777ab4` | **fixed** | `lib/store.ts` `statusResult`: only 404 is "no access"; 429 and other errors raise `BackendUnavailableError`, shown as "temporarily unavailable" with a retry button |
| B-06 `payment_pending` | #15 @ `4777ab4` | **fixed** | code in `KNOWN_CODES` and `CheckoutErrorCode`, NL/DE strings (typed dictionaries, `tsc` passes) |
| S-02 `line_id` validation | #15 @ `4777ab4` | **fixed** | `lib/ids.ts` `readId` pattern used for `variant_id` and `line_id` |
| S-03 order cookies pile up | #15 @ `4777ab4` | **fixed** | index cookie `ac_orders`, at most 5 tokens, oldest deleted (`lib/cookies.ts` `rememberOrderRef`). Trade-off: an evicted older order page then shows "no access" in this browser |
| S-04 POST without Origin | #15 @ `4777ab4` | **fixed** | `lib/same-origin.ts`: needs matching `Origin` or `Sec-Fetch-Site: same-origin`; checked locally, no headers gives 403, `Sec-Fetch-Site: same-origin` gives 303 |
| D-01 storefront env | #19 @ `dd5fb3f` | **fixed** | storefront uses `./storefront.env` (public values only) |
| D-02 digest pins | #19 @ `dd5fb3f` | **fixed** | node, caddy, postgres, redis pinned by multi-arch digest |
| D-03 Redis password | #19 @ `dd5fb3f` | **fixed, with new Low D-04** | `--requirepass` from Compose secret `redis_password`; health check authenticates |
| B-01 backend part | #16 @ `f98b7f2` | **fixed** | status route counts only failed lookups (unknown ref, missing or wrong token) per IP, 30 per minute, then 429; a valid token is never throttled. Test "limits only failed lookups per IP" |
| B-02 PII in failed jobs | #16 @ `f98b7f2` | **fixed** | `medusa-config.ts` event-bus-redis `jobOptions: { removeOnFail: true }`; unit test |
| B-03 token rotated too early | #16 @ `f98b7f2` | **fixed** | `ensureOrderRef` before reuse/create, `rotateToken` only after success, inside the cart lock; test "a failed start leaves the previous token valid" |
| B-04 start throttle | #16 @ `f98b7f2` | **fixed** | per-cart limiter, 10 per minute, 429 `rate_limited`; test "the 11th call in a minute is 429" |
| B-05 idempotency key | #16 @ `f98b7f2` | **fixed** | `updatePayment` adds a revision (`:r<n>`) to the key; unit test A → B → A gives distinct keys |

Backend checks on `f98b7f2`: unit 8 suites, 84 tests passed; HTTP integration (local Postgres 16, Redis) 26 tests passed, including the three new B-01, B-03, B-04 tests. Residual Info: the storefront does not map the start route's new 429 `rate_limited` code, so a throttled customer sees the generic error.

Storefront checks on `4777ab4`: `vitest run` 77 tests passed, `pnpm run typecheck` passed, `next build` passed (Node 22 locally).

**D-04 (Low, new in #19): Redis now runs as root inside its container.** `docker-compose.staging.yml` replaces the image entrypoint with `sh -c`, which skips the official image's `docker-entrypoint.sh`. That script is what drops privileges to the `redis` user. The password is also visible in the process arguments (`ps` on the host). Fix: keep the entrypoint and run `exec docker-entrypoint.sh redis-server --requirepass "$(cat /run/secrets/redis_password)" ...`, or write the `requirepass` line into a config file read at start. Internal network only, so not blocking.

## 8. Review of PR #21 (code-review fixes AG6-01, -02, -05, -06), head `6d1f33d`
Verdict: **no critical, high or medium security finding; no security objection to merging.** One Low must ship in the same release (N-01).

Checked:
- **AG6-02** `POST /store/carts/:id/complete` gives 404 to store clients (`src/api/middlewares.ts`); carts are completed only by the webhook's internal workflow. This closes a path where a store client could complete a cart with an async payment into an unpaid order. Test passes.
- **AG6-06 extra Stripe retrieve in start** (`assertNoPaymentInFlight`). It runs only after the publishable key, cart-ID pattern, per-cart throttle (B-04), cart lock and full cart validation, and only for the cart's own `cs_` IDs (normally one). It fails closed: if Stripe cannot be reached, start fails and no session is replaced. The 409 `payment_pending` tells only the holder of the cart ID that a payment exists, which that holder already knows. The extra Stripe load is bounded by the per-cart limit; many carts can still multiply it, as before (accepted residual of B-04).
- **AG6-01 `needs_attention`**. It is reachable only after the token check (unknown ref and wrong token still give the same 404, and failures still count toward the per-IP limit). It returns no order data, only the state. The threshold is computed from Stripe's PaymentIntent `created` time, not from client input. No new oracle or timing difference for unauthenticated callers.
- **AG6-05**: comment only.

**N-01 (Low, ship with #21): the storefront shows `needs_attention` as "no access".** `apps/storefront/lib/payment-state.ts` `paymentView` maps unknown states to `no_access`. A customer who was charged but has no order is therefore told to "open this page from the browser you ordered with", which hides the charge and invites repeat payment attempts. Fix: add `needs_attention` to `PaymentView` and the dictionaries ("we received your payment, we are checking your order; nothing to do, we will contact you"), and keep it out of the 2 s poller.

**N-02 (Info): `payment.unreconciled` is logged on every status request.** That means every 2 s while a page polls, plus manual refreshes, so one stuck order makes many identical warnings. For alerting, log once per payment session (for example a flag in the order_access record). The line also adds `cart_id` to the log fields; it is an identifier, not personal data, but contract section 6 lists the allowed log fields and should name it.

Tests on `6d1f33d` (local, Node 22, Postgres 16, Redis): backend unit 8 suites, 84 passed; HTTP integration 29 passed, including the three new AG6-01, AG6-02 and AG6-06 tests.

## Change log
- 2026-11-26 PROMPT-002 AG-002-05: round 1 (storefront #15, E2E #13, Docker/staging #12).
- 2026-11-26 PROMPT-002 AG-002-05: backend #16 reviewed (B-01 to B-07), verdict and fix list updated.
- 2026-11-26 PROMPT-002 AG-002-05: re-review of #15 `4777ab4` (6 fixed) and #19 `dd5fb3f` (3 fixed, new Low D-04); #16 fixes pending.
- 2026-11-26 PROMPT-002 AG-002-05: re-review of #16 `f98b7f2`: B-01 to B-05 fixed. All Medium findings are now closed.
- 2026-11-26 PROMPT-002 AG-002-05: review of PR #21 `6d1f33d` (no blocking finding; N-01 Low, N-02 Info).
