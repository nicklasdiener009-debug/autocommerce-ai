---
name: storefront_checkout
description: Storefront (Next.js) checkout, order status page, order link, store API checkout routes.
---
# Capsule: storefront_checkout
Last verified: 33cb9017 (PR 120 head, branch claude/prompt-009-015-wave-2c). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- apps/storefront/ (Next.js app; checkout and order-status pages)
- apps/backend/src/api/store/{checkout,order-status,order-link.ts,self-service}
- apps/backend/src/modules/order-access/ (guest access token)
- apps/backend/src/lib/order-link (ORDER_LINK_SECRET)

## Invariants
- Guest checkout only (D-016).
- Order access only by signed order link/token; no enumeration (same answer for unknown and wrong token).
- Shipping shown before the order button (B114-15); a11y checks in B114-07/B124-04.
- Owner must set ORDER_LINK_SECRET and LEGAL_SELLER_* before launch.

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand ` (path under apps/backend)
- Scope: apps/storefront (pnpm --filter storefront test) and src/api/store/__tests__
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Order-status states fff2b28c (IR-104); B116-04 checkout errors; B116-05 order-status UX; B114-08 checkout races (IR-114).

## Gotchas
- Legal pages: LEGAL_PAYMENT_METHODS is required (terms); see docs/legal/self-review-B162-04.md for open legal items (withdrawal button, GPSR).
- Withdrawal button (B162-04a): footer + order page link "Vertrag widerrufen" -> /[locale]/service/withdraw (kind withdraw) -> POST /store/ac/self-service/withdrawal-request; always 202 once the order is proven, ack e-mail withdrawal-received.
- GPSR (B162-04b): product metadata.ac_safety -> lib/product-safety.ts readSafety -> ProductSafety block; STOREFRONT_GPSR_REQUIRED=1 hides products without it. Store product fields include +metadata: never put secrets in product metadata.
- Playwright e2e uses fixed locators (B107-01); storefront has its own lint (B105-04).
- Start 409 price_changed: repriceCart (refreshCartItemsWorkflow force_refresh) already prices in the cart's sales channel (core-flows reads `sales_channel_id` into the pricing context); proven for store price lists by store-checkout-amount case 6 (B175-06). A cart repriced while prices are still moving can get a second 409; it never loops once prices settle.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
