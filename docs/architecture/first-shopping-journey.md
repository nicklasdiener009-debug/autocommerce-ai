# First shopping journey: contracts (PROMPT-002)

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
- Content: title, subtitle, description in German (default content) plus Dutch via Medusa's Translation Module (feature flag `translation`). If the module proves unusable, fall back to `metadata.i18n.{nl,de}` and record why.
- A product is displayable and purchasable only when: status `published`, in the demo sales channel, has title and description in the requested locale, at least one image, every variant has a SKU and an EUR price for the region, and inventory is managed. Variants with no stock show "unavailable" and cannot be added (backend rejects too).

Store API used by the storefront (standard Medusa, header `x-publishable-api-key`):
- `GET /store/regions`
- `GET /store/products?region_id=&fields=...&limit=&offset=` with locale (header or query as Medusa 2.23 defines it)
- `GET /store/products?handle=<handle>&region_id=...`

## 4. Cart contract
Standard Medusa Store API:
- `POST /store/carts` `{ region_id, sales_channel_id }` creates a cart.
- `POST /store/carts/:id/line-items` `{ variant_id, quantity }` (1 to 10 per line; backend enforces).
- `POST /store/carts/:id/line-items/:line_id` `{ quantity }`, `DELETE /store/carts/:id/line-items/:line_id`.
- `POST /store/carts/:id` `{ region_id }` when the customer switches locale/market; `{ email, shipping_address, billing_address }` for checkout details.
- `GET /store/shipping-options?cart_id=`, `POST /store/carts/:id/shipping-methods` `{ option_id }`.

Rules:
- The storefront keeps only the cart ID, in an httpOnly, SameSite=Lax, Secure (in production) cookie `ac_cart`. No prices or totals are stored client-side.
- If the cart is not found, completed or invalid, the storefront drops the cookie and starts a new empty cart, telling the customer.
- Request bodies never carry prices; Medusa ignores unit prices from store requests and the backend tests prove it.

## 5. Guest checkout contract
Fields collected: email, first name, last name, address line 1, optional line 2, postal code, city, country (fixed to the market), optional phone: none. Billing address equals shipping address in this slice (one checkbox later). Nothing else.

Custom route (the one checkout entry point, see section 9):
`POST /store/ac/checkout/:cart_id/start` (publishable key required)
- Validates on the backend (zod): cart exists and is not completed; region is a supported market; email valid; address complete; country equals region country; at least one item; every item variant exists, is published, in stock and priced; a shipping method is selected.
- Creates or reuses the cart's payment collection and a payment session for provider `pp_stripe-checkout_stripe-checkout` using Medusa's standard workflows.
- Creates a fresh order-access token (32 random bytes, base64url), stores only its SHA-256 hash in `cart.metadata.ac_access_hash`, and returns `{ checkout_url, access_token }`. A repeat call for the same cart returns the existing open Checkout Session URL if its amount still matches, otherwise expires it and creates a new one (no duplicate payable sessions).
- Errors: `400 { code, message }` with codes `invalid_cart`, `cart_completed`, `missing_field`, `invalid_email`, `invalid_address`, `unsupported_country`, `item_unavailable`, `no_shipping_method`. No stack traces.

The storefront stores `access_token` in an httpOnly cookie `ac_order_<cart_id>` (path `/`, 30 days) and redirects the browser to `checkout_url`.

## 6. Stripe-hosted Checkout contract
Provider: custom Medusa payment module provider `stripe-checkout` (identifier `stripe-checkout`, id `pp_stripe-checkout_stripe-checkout`) in `apps/backend/src/modules/stripe-checkout/`. Reason: the official `@medusajs/payment-stripe` 2.23.0 implements PaymentIntents (Stripe Elements) only, no Checkout Sessions; the owner's prompt requires Stripe-hosted Checkout. It uses the official `stripe` Node SDK, which `@medusajs/payment-stripe` already pulls in.

- `initiatePayment`: creates a Checkout Session, `mode=payment`, `currency=eur`, one line item "AutoCommerce demo order" with `unit_amount` = Medusa session amount in cents (integer), `metadata.session_id` = Medusa payment session ID, `client_reference_id` = cart ID, `customer_email` = cart email, `locale` = `nl` or `de`, `success_url` = `${STOREFRONT_URL}/<locale>/checkout/return?cart_id=<cart_id>`, `cancel_url` = `${STOREFRONT_URL}/<locale>/checkout/cancelled?cart_id=<cart_id>`, `expires_at` = now + 30 min, `payment_method_types` left to Stripe defaults (cards in test). Stripe idempotency key = Medusa payment session ID + amount.
- `authorizePayment` / `getPaymentStatus`: retrieve the Checkout Session from Stripe; `payment_status=paid` maps to captured, `open` to pending, `expired` to canceled.
- `getWebhookActionAndData`: verifies `stripe-signature` with `STRIPE_WEBHOOK_SECRET` via `stripe.webhooks.constructEvent(rawBody, ...)`. Mapping:
  - `checkout.session.completed` with `payment_status=paid`, and `checkout.session.async_payment_succeeded`: `captured` (successful) with `session_id` from metadata and `amount` from Medusa, only if `amount_total` and `currency` equal the Medusa session's amount and EUR; mismatch logs `payment.amount_mismatch` and returns `not_supported`.
  - `checkout.session.async_payment_failed`: `failed`. `checkout.session.expired`: `canceled`.
  - Anything else: `not_supported`.
- Webhook endpoint: Medusa's standard `POST /hooks/payment/stripe-checkout_stripe-checkout`. A small middleware on that path verifies the signature synchronously and answers `400` on a bad or missing signature, so forged calls never reach the event bus. Medusa's `processPaymentWorkflow` then authorizes/captures the payment and completes the cart into an order.
- Idempotency: Stripe event IDs are recorded (Redis or a small table, backend's choice, documented); a repeated event is acknowledged with 200 and does nothing. Cart completion is idempotent (one cart, at most one order); tests prove duplicate and concurrent deliveries create one order.
- Logs carry Stripe event ID, event type, Medusa payment session ID and cart ID only. Never the payload, email, address or secrets.

Environment (names only, values never committed): `STRIPE_TEST_SECRET_KEY` (must start `sk_test_`), `STRIPE_WEBHOOK_SECRET` (`whsec_`, from `stripe listen` locally and in CI), `STOREFRONT_URL`. Templates in `apps/backend/.env.example`.

## 7. Order status and guest order access
`GET /store/ac/checkout/:cart_id/status` with header `x-ac-order-token: <access_token>` (publishable key required).
- Compares SHA-256 of the token with `cart.metadata.ac_access_hash` in constant time; mismatch or missing returns `404` (same as unknown cart, no oracle).
- Returns `{ state, order? }` where `state` is `pending` (no verified payment yet), `paid` (order exists and its payment is captured), `failed`, `expired` or `canceled`. `order` is present only when `paid`: `display_id`, created date, items (title, variant title, quantity, unit price, line total), subtotal, shipping total, tax total, total, currency, shipping address (name, city, country only), and the email masked as `a***@example.com`.
- Medusa's built-in `GET /store/orders/:id` is unauthenticated in 2.23.0 (checked in `dist/api/store/orders/middlewares.js`). Add middleware so it requires an authenticated customer, which guests never have; guests use only the token route. Order IDs never appear in URLs.

Storefront pages:
- `/<locale>/checkout/return?cart_id=` reads the cookie token, calls the status route server-side, shows "payment being confirmed" with a polite automatic refresh (every 2 s, up to 60 s, then a manual refresh button) while `pending`, the order confirmation when `paid`, and a clear failure state otherwise. A refresh or an old URL just shows the current backend state.
- `/<locale>/checkout/cancelled?cart_id=` says nothing was charged, keeps the cart, links back to the cart.
- `/<locale>/order/<cart_id>` is the bookmarkable confirmation (same token check). Without the cookie it shows "open this page from the browser you ordered with" (no data).

## 8. Localisation
- Next.js App Router with a `[locale]` segment: `nl`, `de`. `/` shows a market chooser; it may pre-select from `Accept-Language` but never redirects by IP. The choice is kept in cookie `ac_locale`. A language switcher on every page keeps the current path (product handle) and the cart (cart region updated through the backend).
- UI strings in typed dictionaries `apps/storefront/i18n/{nl,de}.ts` with one shared key type, so a missing key fails `tsc`. Translations are written by hand for this slice and marked `review: needed` in the dictionary header until a native-speaker review is recorded.
- Money: `Intl.NumberFormat(locale, { style: "currency", currency: "EUR" })` on backend amounts only.

## 9. Custom backend code (all of it)
| Piece | Path | Why |
|---|---|---|
| Stripe Checkout payment provider | `src/modules/stripe-checkout/` | No official Checkout Session provider (section 6) |
| Checkout start route | `src/api/store/ac/checkout/[cart_id]/start/route.ts` | One validated entry: business validation + access token + payment session |
| Checkout status route | `src/api/store/ac/checkout/[cart_id]/status/route.ts` | Token-guarded guest order access |
| Middlewares | `src/api/middlewares.ts` | Webhook signature pre-check; block guest `GET /store/orders/:id`; body validation |
| Seed script | `src/scripts/seed-demo.ts` | Repeatable demo data |
| Live-key guard | `medusa-config.ts` | Refuse `sk_live_` |

Anything else custom needs a CEO change to this table first.

## 10. Tests that prove the contract
- Backend unit: amount-to-cents conversion; webhook mapping per event type; signature failure; amount mismatch; token hashing and constant-time compare; validation errors.
- Backend integration (`@medusajs/test-utils`, real Postgres and Redis): catalogue visibility rules (draft, out of stock, missing price); cart price integrity (a price in the request body is ignored); checkout start validation codes; webhook with a locally signed test event (`stripe.webhooks.generateTestHeaderString`) creates exactly one order, duplicate and concurrent deliveries still one order, invalid signature 400 and no state change, failed/expired never `paid`; status route token checks; built-in order route blocked for guests. Signed fixtures exercise our code, not Stripe; they are labelled so.
- Real Stripe test mode (needs owner key, P2-01): Playwright E2E in CI with the Stripe CLI forwarding webhooks: browse NL, add item, checkout, pay with 4242 4242 4242 4242, see `paid` confirmation; cancel path; declined card 4000 0000 0000 0002 never `paid`.
- Storefront: dictionary completeness; locale routing and switching; money formatting; pages render loading/empty/error states (vitest); Playwright mobile and desktop viewports with an axe accessibility scan.

## Change log
- 2026-11-26 PROMPT-002 CEO: created (Phase 2 contracts).
