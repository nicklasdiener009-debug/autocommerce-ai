# First shopping journey: contracts (PROMPT-002, extended in PROMPT-003)

Status: authoritative
Owner: CEO

This document is the contract every PROMPT-002 workstream builds against: catalogue, markets, cart, guest checkout, Stripe-hosted Checkout, webhook handling, guest order access and NL/DE localisation. It is written before implementation (PROMPT-002 Phase 2). A workstream that finds a contract wrong stops, records why in its report, and the CEO changes this file; workstreams do not drift silently.

Business rules (shipping, VAT, disclosures) live in [market-and-checkout-rules.md](market-and-checkout-rules.md). Stack: [ADR-0001](adr/ADR-0001-technology-stack.md), [ADR-0002](adr/ADR-0002-architecture-style.md).

## 1. Principles
1. Standard Medusa v2 (2.23.0, as installed) first: products, variants, prices, regions, sales channels, carts, payment collections, orders, Translation Module. Custom code only where Medusa has no fit, each piece named in section 9.
2. The backend owns prices, totals and order state. The storefront displays backend values and never computes a payable amount. Money stays in Medusa's BigNumber values; conversion to Stripe minor units uses string/integer arithmetic, never floating point.
3. Payment truth comes only from a signature-verified Stripe webhook. The Stripe success URL proves nothing.
4. TEST mode only. A live Stripe key (`sk_live_`) makes the backend refuse to start.
5. No customer accounts (D-016). No Medusa licence key or Enterprise feature (D-017).

## 2. Markets and regions
| Market | Storefront locale | URL prefix | Medusa region | Country | Currency | Sales channel |
|---|---|---|---|---|---|---|
| Netherlands | `nl-NL` | `/nl` | `Nederland` | `nl` | `eur` | `AutoCommerce Demo` |
| Germany | `de-DE` | `/de` | `Deutschland` | `de` | `eur` | `AutoCommerce Demo` |

- One sales channel and one publishable API key for the demo store (seeded). Both regions use EUR.
- Locale and market are 1:1 in this slice. Shipping and billing country must equal the cart region's country (backend-validated).
- Tax and shipping configuration: as approved in market-and-checkout-rules.md; until then clearly labelled test configuration only.

## 3. Catalogue contract
- Seeded by an idempotent script (`apps/backend/src/scripts/seed-demo.ts`, run with `pnpm --filter @autocommerce/backend seed:demo`). Re-running creates no duplicates (match on product `handle`, region `name`, sales channel `name`, API key `title`). A reset is `db:reset` (drop schema, migrate, seed), documented in local-development.md.
- 6 to 8 synthetic products, all handles prefixed `demo-`, product metadata `{ "demo": true }`, at least two products with option variants (e.g. size, colour), one variant with zero inventory (shown unavailable), one product in `draft` status (must never appear).
- Images: local SVG placeholders served by the storefront (`/demo/*.svg`), no copied or scraped images.
- Content: title, subtitle, description stored in German as base content, with `nl-NL` and `de-DE` translations in Medusa's Translation Module (a default module in 2.23.0, no feature flag). Store `supported_locales` set to `nl-NL`, `de-DE`. The storefront sends the locale as header `x-medusa-locale` (or `?locale=`); translations match on the exact `locale_code`. Carts also carry `locale`.
- A product is displayable and purchasable only when: status `published`, in the demo sales channel, has title and description in the requested locale, at least one image, every variant has a SKU and an EUR price for the region, and inventory is managed. Variants with no stock show "unavailable" and cannot be added (backend rejects too).

Store API used by the storefront (standard Medusa, header `x-publishable-api-key`):
- `GET /store/regions`
- `GET /store/products?region_id=&fields=...&limit=&offset=` with header `x-medusa-locale: nl-NL|de-DE`
- `GET /store/products?handle=<handle>&region_id=...`

## 4. Cart contract
Standard Medusa Store API:
- `POST /store/carts` `{ region_id, locale }` creates a cart; Medusa takes the sales channel from the publishable key.
- `POST /store/carts/:id/line-items` `{ variant_id, quantity }` (1 to 10 per line; backend enforces).
- `POST /store/carts/:id/line-items/:line_id` `{ quantity }`, `DELETE /store/carts/:id/line-items/:line_id`.
- `POST /store/carts/:id` `{ region_id }` when the customer switches locale/market; `{ email, shipping_address, billing_address }` for checkout details.
- `GET /store/shipping-options?cart_id=`, `POST /store/carts/:id/shipping-methods` `{ option_id }`.

Rules:
- The storefront keeps only the cart ID, in an httpOnly, SameSite=Lax, Secure (in production) cookie `ac_cart`, and calls Medusa server-side. The cart ID never appears in a URL. No prices or totals are stored client-side.
- Store-API hardening middleware (section 9): `metadata` is rejected in every store cart and line-item request body; `GET`/`POST /store/carts/:id*` answer 404 for a completed cart; `POST /store/payment-collections` and `POST /store/payment-collections/:id/payment-sessions` are blocked for store clients (only the start route creates payment sessions, server-side).
- If the cart is not found, completed or invalid, the storefront drops the cookie and starts a new empty cart, telling the customer.
- Request bodies never carry prices; Medusa ignores unit prices from store requests and the backend tests prove it.

## 5. Guest checkout contract
Fields collected: email, first name, last name, address line 1, optional line 2, postal code, city, country (fixed to the market), optional phone: none. Billing address equals shipping address in this slice (one checkbox later). Nothing else.

Custom route (the one checkout entry point, see section 9):
`POST /store/ac/checkout/:cart_id/start` (publishable key required)
- Validates on the backend (zod): cart exists and is not completed; region is a supported market; email valid; address complete; country equals region country; at least one item; every item variant exists, is published, in stock and priced; a shipping method is selected.
- Before any workflow runs, retrieves the cart's existing Checkout Sessions from Stripe and answers `409 payment_pending` if one is paid or processing (code review AG6-06; Medusa's delete step would otherwise turn the provider's refusal into a 500).
- Creates or reuses the cart's payment collection and a payment session for provider `pp_stripe-checkout_stripe-checkout` using Medusa's standard workflows.
- Creates or reuses an order-access record in the custom `order_access` module (section 9; not reachable through any store API): `cart_id`, `order_ref` (opaque, 16 random bytes base64url, used in URLs), `token_hash` (SHA-256 of a fresh 32-byte base64url token). Returns `{ checkout_url, order_ref, access_token }`. A repeat call for the same cart returns the existing open Checkout Session URL if its amount still matches, otherwise expires it and creates a new one (no duplicate payable sessions).
- Errors: `400 { code, message }` with codes `invalid_cart`, `cart_completed`, `missing_field`, `invalid_email`, `invalid_address`, `unsupported_country`, `item_unavailable`, `no_shipping_method`; `409 { code: "payment_pending" }` when Stripe already shows the current session paid or processing (the session is never replaced then); `429 { code: "rate_limited" }` from the per-cart start throttle (default 10 per minute, `START_RATE_LIMIT`; security review B-04). No stack traces.

Since PROMPT-003 start also binds the validated cart and rejects a cart that changed during start (`400 invalid_cart`), and the per-cart and per-IP limits are shared through Redis; see [checkout-hardening.md](checkout-hardening.md).

Cart edits after checkout start (B114-08, B126-05): every store `POST`/`DELETE` on `/store/carts/:id` and `/store/carts/:id/*` (except `/complete`, always 404) first checks the cart's Stripe Checkout Sessions. A session that is still open is expired at Stripe before the edit runs, so the next start opens a new session even when the amount is unchanged. A session that is paid or processing (also when the shopper pays during the expire) refuses the edit with `409 { code: "payment_pending" }`; the storefront must show the same "payment is being confirmed" message as on start (storefront handling: open follow-up, IR-W2-114 L3). Without a Stripe key outside development and test the edit answers `503 { code: "payment_unavailable" }`.

The storefront stores `access_token` in an httpOnly cookie `ac_order_<order_ref>` (path `/`, 30 days) and redirects the browser to `checkout_url`.

## 6. Stripe-hosted Checkout contract
Provider: custom Medusa payment module provider `stripe-checkout` (identifier `stripe-checkout`, id `pp_stripe-checkout_stripe-checkout`) in `apps/backend/src/modules/stripe-checkout/`. Reason: the official `@medusajs/payment-stripe` 2.23.0 implements PaymentIntents (Stripe Elements) only, no Checkout Sessions; the owner's prompt requires Stripe-hosted Checkout. It uses the official `stripe` Node SDK, which `@medusajs/payment-stripe` already pulls in.

- Data flow: Medusa passes the provider only `{ amount, currency_code, data, context: { idempotency_key, ... } }` (no cart, email or locale). The start route therefore puts `cart_id`, `order_ref`, `email`, `locale` into the payment session `data`; the provider adds `amount_cents` (integer, string arithmetic from the BigNumber) and the Medusa session ID.
- `initiatePayment`: creates a Checkout Session, `mode=payment`, `currency=eur`, one line item "AutoCommerce demo order" with `unit_amount` = `amount_cents`, `metadata` = `{ session_id, amount_cents, order_ref }`, `client_reference_id` = `order_ref`, `customer_email`, `locale` = `nl` or `de`, `success_url` = `${STOREFRONT_URL}/<locale>/checkout/return?ref=<order_ref>`, `cancel_url` = `${STOREFRONT_URL}/<locale>/checkout/cancelled?ref=<order_ref>`, `expires_at` = now + 31 min (Stripe minimum is 30), default payment methods. Stripe idempotency key = Medusa session ID + amount for creation; updates use `ac-checkout:<session>:<cents>:r<revision>`, where the revision is kept in the session data and rises on every update, so an A to B to A amount change never reuses a key (security review B-05).
- `authorizePayment` / `getPaymentStatus`: retrieve the Checkout Session and require `metadata.session_id` = this Medusa session, `amount_total` = `metadata.amount_cents` = the Medusa amount, `currency=eur`, `livemode=false`; any mismatch is an error, never a capture. Mapping: `status=complete` + `payment_status=paid` is captured; `complete` + `unpaid` is `pending_authorization` (async methods); `open` is pending; `expired` is canceled; `no_payment_required` is never captured.
- `deletePayment` / `cancelPayment`: refuse when Stripe shows the session paid or processing (so a cart change cannot orphan a real payment); otherwise expire the Checkout Session (`stripe.checkout.sessions.expire`), so a cart change that recreates sessions leaves no payable orphan. A paid webhook for a session Medusa no longer has logs `payment.orphaned` (manual handling) and changes nothing.
- `refundPayment`: throws and logs `payment.refund_required`. No refunds are automated (owner prompt section 5.2). If Medusa's compensation after capture (e.g. stock ran out before completion) needs a refund, the order stays unpaid in our status route and the case is handled manually in the Stripe test dashboard. See market-and-checkout-rules.md.
- `getWebhookActionAndData` (receives only the raw payload and headers): verifies `stripe-signature` with `STRIPE_WEBHOOK_SECRET` via `stripe.webhooks.constructEvent(rawBody, ...)`. Because the ingress middleware already enforced Stripe's default 300 s tolerance, this second check (in the worker, after Medusa's 5 s delay and up to 3 retries) uses a 3,600 s tolerance; a test covers a delayed retry. Mapping:
  - `checkout.session.completed` with `payment_status=paid`, and `checkout.session.async_payment_succeeded`: `captured`, with `session_id` from metadata and `amount` = `amount_total` converted back to major units, only if `amount_total` = `metadata.amount_cents`, `currency=eur`, `livemode=false`; otherwise log `payment.amount_mismatch` and return `not_supported`.
  - `checkout.session.async_payment_failed`: `failed`. `checkout.session.expired`: `canceled`. Medusa's core subscriber ignores these two, so the status route derives `failed`/`expired` by retrieving the Checkout Session from Stripe when no order exists.
  - Anything else: `not_supported`.
- Refund events (B134-09): `refund.failed`, `refund.updated` and `charge.refund.updated` are handled by the webhook guard itself and never reach Medusa. A refund with status `failed` or `canceled` is matched to its refund request by provider refund id, or by the `ac_refund_request_id`/`ac_refund_attempt` metadata when the create answer was not recorded yet. If it was still `submitted`, it is recorded failed (as reconcile would). If it was `succeeded`, it moves to `failed` (outcome `provider_refund_failed`), a critical `refund_failed` exception opens, and the booked ledger entry gets a reversing correction (append-only, key `<refund ledger key>:reversal:<entry>`). A later booking of a retry uses the key `...:r<n>`. Replays and sibling events change nothing. A ledger error answers 5xx, so Stripe redelivers and the unfinished step completes. Other refund events are acknowledged with 200. The Stripe webhook endpoint must subscribe to `refund.failed` and `charge.refund.updated` (owner setup at go-live).
- Webhook endpoint: Medusa's standard `POST /hooks/payment/stripe-checkout_stripe-checkout` (`req.rawBody` is preserved there). A middleware on that path verifies the signature synchronously and answers `400` on a bad or missing signature, so forged calls never reach the event bus. Medusa's `processPaymentWorkflow` then authorizes/captures the payment and completes the cart into an order.
- Idempotency: Stripe event IDs are recorded (in the `order_access` module's table or Redis, documented); a repeated event is acknowledged with 200 and does nothing. Medusa's cart completion holds a cart lock (Redis locking) and checks the cart-order link, and authorize/capture short-circuit when done; tests prove duplicate and concurrent deliveries create one order.
- Logs carry Stripe event ID, event type, Medusa payment session ID and `order_ref` only. Never the payload, email, address or secrets.

Environment (names only, values never committed): `STRIPE_TEST_SECRET_KEY` (must start `sk_test_`), `STRIPE_WEBHOOK_SECRET` (`whsec_`, from `stripe listen` locally and in CI), `STOREFRONT_URL`. Templates in `apps/backend/.env.example`.

## 7. Order status and guest order access
`GET /store/ac/orders/:order_ref/status` with header `x-ac-order-token: <access_token>` (publishable key required).
- Looks up the `order_access` record by `order_ref` and compares SHA-256 of the token with `token_hash` in constant time; unknown ref, missing or wrong token all return the same `404` (no oracle). Only failed lookups are rate-limited per IP (default 30 per minute, `STATUS_RATE_LIMIT`, answer `429 { code: "rate_limited" }`; all customers reach the backend through the storefront server's IP, so a per-IP limit on every request would let one abuser block everyone; security review B-01). Status `canceled` means the cart changed after checkout start and no session remains.
- Returns `{ state, order? }` where `state` is `pending` (no verified payment yet), `paid` (order exists and its payment is captured), `failed`, `expired`, `canceled` or `needs_attention` (Stripe shows the payment captured but no order exists `PAYMENT_UNRECONCILED_MINUTES` after the PaymentIntent was created, default 10; the route logs `payment.unreconciled` with ids only; the customer is told the payment was received and the shop will contact them; no automatic refund; code review AG6-01). `order` is present only when `paid`: `display_id`, created date, items (title, variant title, quantity, unit price, line total), subtotal, shipping total, tax total, total, currency, shipping address (name, city, country only), and the email masked as `a***@example.com`.
- Medusa's built-in `GET /store/orders/:id` is unauthenticated in 2.23.0 (checked in `dist/api/store/orders/middlewares.js`). Add middleware so it requires an authenticated customer, which guests never have; guests use only the token route. Order IDs never appear in URLs.

Since PROMPT-003 the failed-lookup limit is per real client IP (the storefront forwards it, `TRUSTED_PROXY_HOPS`), and a paid order also triggers the confirmation email ([order-notifications.md](order-notifications.md)).

Storefront pages:
- `/<locale>/checkout/return?ref=` reads the cookie token, calls the status route server-side, shows "payment being confirmed" with a polite automatic refresh (every 2 s, up to 60 s, then a manual refresh button) while `pending`, the order confirmation when `paid`, and a clear failure state otherwise. A refresh or an old URL just shows the current backend state.
- `/<locale>/checkout/cancelled?ref=` says nothing was charged, keeps the cart, links back to the cart.
- `/<locale>/order/<order_ref>` is the bookmarkable confirmation (same token check). Without the cookie it shows "open this page from the browser you ordered with" (no data).

## 8. Localisation
- Next.js App Router with a `[locale]` segment: `nl`, `de`. `/` shows a market chooser; it may pre-select from `Accept-Language` but never redirects by IP. The choice is kept in cookie `ac_locale`. A language switcher on every page keeps the current path (product handle) and the cart (cart region updated through the backend); it is a form POST to `/switch-market` answered with 303 (full page load).
- UI strings in typed dictionaries `apps/storefront/i18n/{nl,de}.ts` with one shared key type, so a missing key fails `tsc`. Translations are written by hand for this slice and marked `review: needed` in the dictionary header until a native-speaker review is recorded.
- Money: `Intl.NumberFormat(locale, { style: "currency", currency: "EUR" })` on backend amounts only.

## 9. Custom backend code (all of it)
| Piece | Path | Why |
|---|---|---|
| Stripe Checkout payment provider | `src/modules/stripe-checkout/` (other modules use only its read-only `public.ts`) | No official Checkout Session provider (section 6) |
| Checkout start route | `src/api/store/ac/checkout/[cart_id]/start/route.ts`, `src/api/store/ac/session-reuse.ts` (PROMPT-003 reuse checks) | One validated entry: business validation + access token + payment session |
| Order status route | `src/api/store/ac/orders/[order_ref]/status/route.ts` | Token-guarded guest order access |
| `order_access` module | `src/modules/order-access/` | Small tables (cart_id, order_ref, token_hash; since PROMPT-003 also binding_hash, bound_session_id, attention_reason; processed Stripe event IDs) the store API cannot read or write; `cart.metadata` is client-readable and client-writable, so it cannot hold the token hash |
| Middlewares | `src/api/middlewares.ts`, `src/api/guards/` (`stripe-webhook.ts`, `store-hardening.ts`) | Webhook signature pre-check; block guest `GET /store/orders/:id`; reject `metadata` in store cart bodies; 404 for completed carts; block store payment-collection/session creation; block store `POST /store/carts/:id/complete` so only the webhook completes carts (code review AG6-02); body validation |
| Seed script | `src/scripts/seed-demo.ts`, `src/scripts/demo-catalogue.ts` | Repeatable demo data |
| Live-key guard and module registration | `medusa-config.ts` | Refuse `sk_live_`; registers the custom modules, the Notification Module provider and the Locking Module (Redis) |
| Cart binding | `src/lib/checkout/cart-binding.ts` (constants in `src/lib/checkout/constants.ts`; `src/api/store/ac/` keeps re-exports), `src/workflows/hooks/complete-cart-binding.ts` | PROMPT-003: SHA-256 binding of the validated cart to the Checkout Session, checked in the webhook guard and the `completeCartWorkflow` validate hook ([checkout-hardening.md](checkout-hardening.md)) |
| Shared rate limiter | `src/lib/rate-limit/`, `src/api/store/ac/rate-limits.ts`; identifier-only logs via `src/lib/log/` | PROMPT-003: Redis fixed-window limits shared by all instances, `TRUSTED_PROXY_HOPS` client IP; the storefront forwards the customer IP from `apps/storefront/lib/medusa/client.ts` ([checkout-hardening.md](checkout-hardening.md)) |
| Order notifications | `src/modules/notifications/` (wiring `container.ts`, detection `detection.ts`), `src/subscribers/`, `src/jobs/` | PROMPT-003: guest order confirmation email NL/DE through the Notification Module, dispatch rows with retry, unreconciled-payment alert and detection job with its `ac_payment_check` table ([order-notifications.md](order-notifications.md)) |
| Catalogue import | `src/modules/catalogue-import/`, `src/api/admin/ac/catalogue-import/`, `src/scripts/catalogue-import.ts` | PROMPT-003: admin-only CSV/JSON import with preview, ownership key and run reports; no store route ([catalogue-import.md](catalogue-import.md)) |

Anything else custom needs a CEO change to this table first.

## 10. Tests that prove the contract
- Backend unit: amount-to-cents conversion; webhook mapping per event type and per status/payment_status pair; signature failure; delayed retry within 3,600 s; amount/currency/livemode mismatch; session-ID binding in authorize; token hashing and constant-time compare; validation errors.
- Backend integration (`@medusajs/test-utils`, real Postgres and Redis): catalogue visibility rules (draft, out of stock, missing price); cart price integrity (a price in the request body is ignored); checkout start validation codes; webhook with a locally signed test event (`stripe.webhooks.generateTestHeaderString`) creates exactly one order, duplicate and concurrent deliveries still one order, invalid signature 400 and no state change, failed/expired never `paid`; status route token checks; built-in order route blocked for guests; cart `metadata` writes rejected; completed cart 404; store payment-session creation blocked; cart change after checkout start expires the old Checkout Session (provider call asserted) and a webhook for it logs `payment.orphaned` without an order. Signed fixtures exercise our code, not Stripe; they are labelled so.
- Real Stripe test mode (needs owner key, P2-01): Playwright E2E in CI with the Stripe CLI forwarding webhooks: browse NL, add item, checkout, pay with 4242 4242 4242 4242, see `paid` confirmation; cancel path; declined card 4000 0000 0000 0002 never `paid`.
- Storefront: dictionary completeness; locale routing and switching; money formatting; pages render loading/empty/error states (vitest); Playwright mobile and desktop viewports with an axe accessibility scan.

## Change log
- 2026-11-26 PROMPT-002 CEO: created (Phase 2 contracts).
- 2026-11-26 PROMPT-002 CEO: v2 after independent contract review AG-002-06a (13 findings): order_access module replaces cart.metadata (critical F1), opaque order_ref in URLs, store-API hardening, session binding in authorize, expire on delete, refund throws, amount via metadata, failed/expired via Stripe retrieve, status mapping, tolerance, Translation Module facts, 31-minute expiry.
- 2026-11-26 PROMPT-002 CEO: v2.1: payment_pending 409, delete refuses paid sessions, cart creation without sales_channel_id, failed-lookup rate limit (security review B-01), locale switch POST.
- 2026-11-26 PROMPT-002 CEO: v2.2: `429 rate_limited` on start and status, update idempotency key with revision (security review B-01, B-04, B-05).
- 2026-11-26 PROMPT-002 CEO: v2.3 after code review AG-002-06: `needs_attention` state, Stripe check before session replacement, store cart completion blocked.
- 2026-11-27 PROMPT-003 CEO: section 9 lists cart binding, shared rate limiter, order notifications and catalogue import; pointers in sections 5 and 7; gaps AG7-19..21 from the architecture review closed.
- 2026-11-27 AG-003-03: section 9 paths after the AG7-13..15 refactor (cart binding and constants in `src/lib/checkout/`, `formatLog` in `src/lib/log/`, stripe-checkout `public.ts`, notifications `detection.ts`).
