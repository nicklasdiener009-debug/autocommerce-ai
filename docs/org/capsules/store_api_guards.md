---
name: store_api_guards
description: Public store API guards: money lock, abuse limits, channels, hardening.
---
# Capsule: store_api_guards
Last verified: 7a2ce63c (task/B182-01-abuse). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/api/guards/{customer-accounts,order-money-lock,paid-order-cancel,public-abuse,store-channels,store-hardening,promotion-price-floor,guest-customer-lock,stripe-webhook}.ts
- src/api/middlewares.ts (wiring)
- src/lib/rate-limit

## Invariants
- order-money-lock: one order's money/stock action at a time, key ac:order-money:<order>; 20 s wait then 409 order_busy; Redis error 503 (fail closed); max hold 180 s.
- public-abuse limiters are Redis-shared, keyed by client IP (IPv6 /64) and fail closed.
- store-channels: a store may touch only its own channels and keys.
- store-hardening hideCompletedCart/hideForeignCartRef: a cart (path id, shipping-options cart_id) is 404 unless the publishable key names its channel, or when completed (B184-01). Order status and invoices resolve the order only in the key's store (store/ac/order-status.ts resolveStoreOrderAccess), else the same 404.
- paid-order-cancel: refuses cancelling a paid order with an unrefunded capture (reason refund_required, case-insensitive check).
- HSTS without includeSubDomains (decision).
- customer-accounts (B182-01, D-016): /auth/customer/* and /store/customers* answer 404 unless CUSTOMER_ACCOUNTS_ENABLED=true (no register oracle, no address squatting).
- order-access resolveAccess verifies a link token before checking the record (same HMAC work for unknown refs).

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/api/guards/__tests__` (path under apps/backend)
- Scope: src/api/guards/__tests__; HTTP: integration-tests/http/store-api-isolation.spec.ts (public API), store-isolation.spec.ts (admin)
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Public routes 38eccf11 (IR-97b); B119-02 security headers; B123-05 (IR-113).

## Gotchas
- Locking across instances needs REDIS_URL (production requirement).

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
