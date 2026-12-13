# Capsule: pricing_floor

Status: working note
Owner: backend

Entry points: `apps/backend/src/lib/store-pricing/price-floor.ts` (`evaluatePriceFloor`, `BELOW_STORE_PRICE_CODE`), `apps/backend/src/api/guards/promotion-price-floor.ts` (store carts refuse promotions), `apps/backend/src/api/guards/promotions-flag.ts` (global promotions switch), checkout start `apps/backend/src/api/store/ac/checkout/[cart_id]/start/route.ts` (floor check before payment).

Invariants:
- No line sells below its approved store price (owner rule P7); checked at checkout start, net of promotion adjustments.
- D-043: promotions are OFF at launch. Store carts refuse `POST /store/carts/:id/promotions` with 409 `below_store_price`, whatever the flag says.
- B146-01: `PROMOTIONS_ENABLED=true` (exact value) is the only way to create/change an admin promotion or campaign or to put `promo_codes` in a cart create/update body; otherwise 409 (`promotions_disabled` for admin, `below_store_price` for carts).
- If promotions are ever enabled: round the discount per line to whole cents, then re-check the floor.

Tests: `pnpm --filter ./apps/backend exec jest src/api/guards src/lib/store-pricing` with `TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules`.

Gotchas: the wiring test reads `middlewares.ts` as text, keep the route strings. Margin floor 20% (B130-06) is a separate, later rule on task/B130-06.

Last verified: B146-01 on task/B146-01.
