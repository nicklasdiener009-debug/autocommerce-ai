# Checkout hardening: cart binding, session reuse, delayed webhooks, shared rate limits (PROMPT-003)

Status: accepted
Owner: CEO

Design for PROMPT-003 workstream D (brief AG-003-04). The CEO accepted it on 2026-11-27 (row P1-04). It closes the deferred PROMPT-002 findings AG6-03, AG6-04 and AG6-07 from the [code review](../org/reports/PROMPT-002/AG-002-06-code-review.md) and risk R-024 (rate limits that work with more than one backend instance). It extends the [first shopping journey contract](first-shopping-journey.md) (v2.3). That contract stays authoritative for everything not changed here. Once the CEO accepts this note, the contract's sections 5, 7 and 9 get a pointer to it.

Nothing here changes the approved stack. Redis 7 is already a required service. The only new direct dependency is `ioredis`, which is already in the lockfile because Medusa's own Redis modules use it (see section 4.6).

## 1. AG6-03: bind the validated cart to the checkout session

### 1.1 Problem
The start route validates email, addresses, items and shipping once. Afterwards the store API still accepts `POST /store/carts/:id` with a new email or address. If the total stays the same, Medusa keeps the payment session, so the open Checkout Session stays payable. The webhook then completes an order with data the start route never validated.

### 1.2 Binding
At checkout start, after validation and after the payment collection matches the cart, the backend computes:

`binding_hash = SHA-256(hex) of the canonical JSON "v1" payload`

The payload is built in a fixed key order from server-side cart data only:

| Part | Fields |
|---|---|
| Header | `"v1"`, cart id, region id, sales channel id, currency |
| Items | per line: `variant_id`, `quantity`, `unit_price` in cents; sorted by variant id, then quantity, then price |
| Email | the cart email exactly as stored (any change counts) |
| Shipping and billing address | `first_name`, `last_name`, `company`, `address_1`, `address_2`, `postal_code`, `city`, `province`, `country_code`, `phone`; a missing value becomes `""`; strings are compared exactly |
| Shipping methods | per method: `shipping_option_id` and amount in cents; sorted |
| Totals | `total`, `tax_total`, `shipping_total` in cents |

Money goes through the existing `toCents` (string/BigInt arithmetic, no floating point). The hash holds no readable personal data. The payload itself is never stored or logged.

It is stored server-side in the `order_access` record of the cart (never in `cart.metadata`, which store clients can write). The migration adds three nullable columns:
- `binding_hash`: the hash above;
- `bound_session_id`: the Medusa payment session the hash belongs to;
- `attention_reason`: `binding_mismatch` once a paid session failed the check, `unreconciled` once a captured payment had no order in time (AG6-01); else null.

### 1.3 Where it is checked
0. **Start, binding itself (S3-05):** the hash is computed from the same cart read that validation checked. Medusa 2.23's store cart workflows (`updateCartWorkflow`, `addToCartWorkflow`, `updateLineItemInCartWorkflow`, `addShippingMethodToCartWorkflow` and others) lock the cart id, while the start route locks `ac-checkout:<cart id>`; it cannot take the cart-id lock itself, because the payment collection workflows it runs take that lock too. So an edit can land while start runs. Start re-reads the cart after preparing the payment collection, and again before it returns a URL. If the cart no longer matches the validated hash, start answers `400 invalid_cart` ("the cart changed, try again") and hands out nothing; a session already created stays bound to the validated data, so it can never complete an order with the edit.
1. **Start, reuse path:** an existing session is reused only if `bound_session_id` is that session and the freshly computed hash equals `binding_hash` (section 2). Otherwise start creates a new session (Medusa deletes the old one, the provider expires its Checkout Session) and stores the new hash and session id. A customer who edits details and presses "pay" again therefore always pays a session bound to the current data.
2. **Webhook pre-check (synchronous middleware):** for a `captured` event, after the existing session and amount checks, the guard loads the cart from the payment session (`data.cart_id`, written by the server). It requires `bound_session_id` = the event's session and the recomputed hash = `binding_hash`.
3. **Cart completion (`completeCartWorkflow` `validate` hook, `src/workflows/hooks/complete-cart-binding.ts`):** the same check runs again inside Medusa's cart lock, right before the order is created. It closes the window between the webhook pre-check and the worker (Medusa waits 5 s before it processes a webhook, and a total-preserving edit is still accepted then). The store cart routes take the same cart lock, so no edit can slip in between the hook and the order.

### 1.4 What a mismatch does
- **No order** is created with the altered data.
- `attention_reason` is set to `binding_mismatch`.
- The log line `payment.binding_mismatch` carries ids only: `cart_id`, `payment_session_id`, `order_ref`, `where` (`webhook` or `completion`). No email, no address, no hash input.
- **Webhook path:** the guard answers 200 and does not pass the event on, so Stripe does not retry (a retry would fail the same way).
- **Completion path:** the hook throws. Medusa's compensation then calls `refundPayment`, which logs `payment.refund_required` and refunds nothing (unchanged rule: no automatic refunds).
- The status route answers `needs_attention` immediately when `attention_reason` is `binding_mismatch` and no order exists, without waiting `PAYMENT_UNRECONCILED_MINUTES`. The storefront already shows that state ("payment received, the shop will contact you").
- A new start for that cart answers `409 payment_pending`, because Stripe shows the old session paid. So the customer cannot pay twice.

### 1.6 Event for the shop (CEO request for AG-003-03)
Wherever a captured payment is first marked as needing a person, the backend emits the Medusa event `ac.payment.unreconciled` with `{ cart_id, payment_session_id }` (ids only, no personal data). That happens on a binding mismatch (webhook or completion) and when the status route first sees a captured payment with no order after `PAYMENT_UNRECONCILED_MINUTES` (AG6-01). It is emitted once per cart: the emitting code first sets `attention_reason` with a conditional update (`binding_mismatch` or `unreconciled`), and only the call that changed it emits. The email subscriber belongs to AG-003-03; this workstream writes no email code.

Records without a binding (sessions started before this change) fail the check (fail closed). That is acceptable because no production data exists yet: staging and CI start from fresh databases.

### 1.5 Why not block the edits instead
Blocking every cart edit after start would break the normal "go back and change the address" flow. That flow is safe with the binding: the next start creates a new bound session and expires the old one. The binding catches the remaining case, where someone edits the cart through the API and then pays the old URL.

## 2. AG6-04: re-check a session with Stripe before reuse

Today the start route reuses a session from Medusa's stored data alone (amount, order_ref, `expires_at`). Before reuse it now retrieves the Checkout Session from Stripe. It reuses the retrieve that `assertNoPaymentInFlight` already makes, so this adds no extra Stripe call. Reuse requires all of these:
- Stripe `status = open`;
- `livemode = false`, `mode = payment`, `currency = eur`;
- `metadata.session_id` = the Medusa payment session id;
- `metadata.order_ref` and `client_reference_id` = the cart's `order_ref`;
- `metadata.amount_cents` = `amount_total` = the current cart total in cents;
- `expires_at` is more than 5 minutes away (unchanged margin);
- the binding of section 1.3 matches.

Otherwise:
- if Stripe shows the session paid or processing, start answers `409 payment_pending` (unchanged, AG6-06);
- otherwise (expired, an async payment that failed, a metadata or binding mismatch, or close to expiry) start creates a new session. Medusa's delete step expires the old Checkout Session if it is still open (`expireOrRefuse`).

If Stripe cannot be reached, start fails with a 500 (unchanged). Nobody can then prove that the old session is safe to hand out.

## 3. AG6-07: delayed-webhook and poller coverage

The browser redirect never establishes success: the return page shows only what the status route reports, and the status route says `paid` only when an order exists and its payment is captured. The new tests prove that through the delayed phase.

Backend integration (real Postgres and Redis; the local Stripe fixture and locally signed events are labelled FIXTURE):
1. early return while the session is open: `pending`, repeated polls stay `pending`;
2. paid at Stripe, webhook not delivered yet: polls stay `pending` (never `paid` without an order);
3. delayed webhook delivered after several polls: an order is created, polling reaches `paid`;
4. repeated delivery of the same event and of the async-succeeded event: acknowledged, still one order;
5. final state stays `paid` on later polls;
6. timeout: paid but no order after the threshold becomes `needs_attention` (existing AG6-01 test, extended with polling);
7. failure: async payment failed becomes `failed`; an expired session becomes `expired`; neither ever turns `paid`, even after a late paid-looking event for that session.

Real Stripe E2E (CI only, because the sandbox blocks api.stripe.com): a return page opened before payment keeps polling and switches to `paid` by itself after the real webhook arrives, without a reload.

## 4. R-024: shared rate limits in Redis

### 4.1 Limiter
`apps/backend/src/lib/rate-limit/` holds one fixed-window limiter. A Lua script runs `INCR` and, on the first hit of a window, `PEXPIRE`; it returns the count and the remaining TTL atomically. Every counter has a TTL, so Redis never keeps stale keys. All backend instances share the counters through the existing Redis (`REDIS_URL`).
- Keys: `<RATE_LIMIT_PREFIX>:<limiter name>:<SHA-256 of the identifier, 32 hex>`. IP addresses, cart ids and order refs are never stored in clear in Redis. The default prefix is `ac:rl`.
- Over the limit: `429 { code: "rate_limited", message: "Too many requests" }` with `Retry-After` set to the seconds left in the window. No customer data in the response.
- Without `REDIS_URL` (local quick start, unit tests) an in-process limiter with the same interface is used, and one warning is logged. Staging and CI always set `REDIS_URL`.
- Redis commands time out after 500 ms. The client does not queue commands while disconnected, so a Redis outage gives a fast error, not a hanging request.

### 4.2 Limits
| Limiter | Key | Counts | Default per window | Env | If Redis is down |
|---|---|---|---|---|---|
| `status_fail_ip` | client IP | failed status lookups only | 30 | `STATUS_RATE_LIMIT` | fail closed: the failed lookup gets 429 |
| `status_fail_ref` | order_ref | failed status lookups only | 10 | `STATUS_REF_RATE_LIMIT` | fail closed |
| `start_cart` | cart id | every start call | 10 | `START_RATE_LIMIT` | fail open, warning `rate_limit.unavailable` |
| `start_ip` | client IP | every start call | 300 | `START_IP_RATE_LIMIT` | fail open, warning |
| `start_email` | SHA-256 of the buyer e-mail (lower case, never the address) | every start call | 20 per hour (`START_EMAIL_RATE_WINDOW_SECONDS`, max 3600) | `START_EMAIL_RATE_LIMIT` | fail open, warning; post-payment risk screening still applies (B135-03) |

The window is `RATE_LIMIT_WINDOW_SECONDS` (default 60).

Why these choices:
- **Valid order tokens are never throttled** (security review B-01). Every customer reaches the backend through the storefront server's IP, and the return page polls every 2 s. The status limiters therefore count only failed lookups. `status_fail_ref` stops a distributed guess at one order's token, which a per-IP limit alone does not.
- **Fail closed for lookups:** when Redis is down, a failed lookup cannot be counted, so it gets 429. Valid tokens still get their answer, so customers lose nothing, and brute force gets nowhere.
- **Fail open for checkout start:** a Redis outage must not stop customers paying. Start is still bounded by the cart lock (which also needs Redis, so in practice start fails anyway during an outage) and by Stripe's own limits. The warning makes the outage visible.
- **Normal checkout is never throttled:** a customer starts one checkout at a time, a handful of times at most. `start_ip` is a high ceiling against a single abusive client, because all storefront traffic may share one IP. The number is a GUESS for staging traffic and is set by env. Because storefront server-side traffic shares one IP, `start_ip` is in practice a global ceiling on all checkout starts in staging (300 per minute), not a per-customer limit (CEO review note).
- "Checkout status" in the brief is the same status route (the return page polls it). There is no separate checkout status route.

### 4.3 Client IP and proxies
Medusa 2.23 sets Express `trust proxy` to 1 for every app (`framework/dist/http/express-loader.js`). So `req.ip` is taken from `X-Forwarded-For` even when no proxy is in front, and a client can then pick its own IP and dodge per-IP limits. The limiter therefore does not use `req.ip`. It derives the client IP itself:
- `TRUSTED_PROXY_HOPS=0` (default): the TCP peer address; `X-Forwarded-For` is ignored.
- `TRUSTED_PROXY_HOPS=N`: the N-th address from the right of `X-Forwarded-For`; that is the address the outermost trusted proxy saw. Staging behind Caddy uses 1. If the header has fewer entries, the TCP peer is used.
- **IPv6 counts per /64 (risk R-028).** The per-IP limiters (`start_ip`, `status_fail_ip`) count `clientIpKey(req)`: an IPv4 address as is, an IPv6 address by its /64 prefix (for example `2001:db8:1:2::/64`). A customer line or VM usually gets a whole /64 and could otherwise rotate addresses inside it to reset the limit. The catalogue import API still keys by the full address (`clientIp`); its owner can switch to `clientIpKey`.

**Storefront hop (security review S3-03).** The storefront server calls the backend directly, so without help every customer would share the storefront's IP in `start_ip` and `status_fail_ip`, and one client could throttle everyone. The storefront's backend fetch helper therefore derives the customer's IP from its own incoming `X-Forwarded-For` with the same rule (`TRUSTED_PROXY_HOPS`, 1 behind Caddy). For the rate-limited `/store/ac/*` routes it sends exactly one `X-Forwarded-For` entry with that IP. It always drops any caller-supplied value, never appends. The backend, also at 1 hop, then reads the same customer IP whether a request comes through Caddy or through the storefront. Both services must only be reachable through Caddy or the internal network; a backend port reachable by clients directly would let them choose their IP.

The staging compose (workstream A) must set `TRUSTED_PROXY_HOPS=1` for the backend and the storefront and make sure Caddy sets `X-Forwarded-For`. This is a handover note for AG-003-01.

### 4.4 Reusable middleware
`rateLimit({ name, limit, windowSeconds, key, failMode })` returns a Medusa middleware. `key(req)` returns the identifier, or null to skip. The catalogue import API (AG-003-02) uses it, for example per client IP with `failMode: "closed"`, because an import is an admin action that can wait.

### 4.5 Tests
- Unit: the window logic, `Retry-After`, client IP derivation for 0, 1 and 2 hops (including a spoofed header with 0 hops), key hashing, both fail modes with a broken Redis client. IPv6 /64 keys (R-028). The start and status routes with a Redis that refuses connections: start fails open, failed status lookups fail closed (R-032).
- Two processes: two separate Node processes, each with its own Redis connection, hit the same limiter concurrently. In total exactly `limit` hits are allowed, and both processes then see 429.
- HTTP integration: the existing B-01 and B-04 tests run against the Redis limiter. A new test checks `Retry-After` and the per-ref limit.

### 4.6 Dependency note (for the CEO)
`ioredis` 6.1.0 becomes a direct dependency of `@autocommerce/backend`, at the version the lockfile already resolves for Medusa's `event-bus-redis`, `locking-redis` and `workflow-engine-redis`. It is not a new technology: it is the client Medusa itself uses for the approved Redis 7.

## 5. Delivery
Two pull requests, at the CEO's request, so the catalogue import (AG-003-02) can use the limiter early:
1. this note plus R-024 (section 4): the limiter library, the start and status routes moved onto it, and its tests;
2. AG6-03, AG6-04, AG6-07 and the `ac.payment.unreconciled` event (sections 1 to 3), with the `order_access` migration.

## 6. Out of scope
- Catalogue, email and notification code, the staging compose (other workstreams).
- Automated refunds (unchanged: manual handling in the Stripe test dashboard).

## Change log
- 2026-11-27 AG-003-04: created (proposed), for CEO review in parallel with implementation.
- 2026-11-27 AG-003-04: accepted by the CEO; `start_ip` global-ceiling note; hook path named. PR 1 (R-024) merged as PR #28.
- 2026-11-27 AG-003-04: security review follow-ups. S3-03: the storefront forwards the customer IP (section 4.3). S3-05: start binds the snapshot that validation read and refuses if the cart changed while start ran (section 1.3).
- 2026-11-27 AG-003-04: R-028, per-IP limits key IPv6 by /64 (section 4.3).
- 2026-12-13 B135-03: `start_email` buyer velocity limiter (section 4.2).
