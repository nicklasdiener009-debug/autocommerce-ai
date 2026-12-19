---
name: store_api_guards
description: Public store API guards: money lock, abuse limits, channels, hardening.
---
# Capsule: store_api_guards
Last verified: 33cb9017 (PR 120 head, branch claude/prompt-009-015-wave-2c). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/api/guards/{order-money-lock,paid-order-cancel,public-abuse,store-channels,store-hardening,promotion-price-floor,guest-customer-lock,stripe-webhook}.ts
- src/api/middlewares.ts (wiring)
- src/lib/rate-limit

## Invariants
- order-money-lock: one order's money/stock action at a time, key ac:order-money:<order>; 20 s wait then 409 order_busy; Redis error 503 (fail closed); max hold 180 s.
- public-abuse limiters are Redis-shared, keyed by client IP (IPv6 /64) and fail closed. GET /store/ac/feed has its own (storeFeedRateLimit, STORE_FEED_RATE_LIMIT=30, B156-02).
- Every public and /store/ac route method has a limiter (middleware or in-route checkLimit); src/api/__tests__/route-inventory.unit.spec.ts (B156-02, re-added once PR 128 brings the store response filter; B163-04) enforces it with Express's own matcher (exception: product-redirect, storefront SSR, reason in the spec).
- store-channels: a store may touch only its own channels and keys.
- paid-order-cancel: refuses cancelling a paid order with an unrefunded capture (reason refund_required, case-insensitive check).
- HSTS without includeSubDomains (decision).

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/api/guards/__tests__` (path under apps/backend)
- Scope: src/api/guards/__tests__
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Public routes 38eccf11 (IR-97b); B119-02 security headers; B123-05 (IR-113).

## Gotchas
- Locking across instances needs REDIS_URL (production requirement).

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
