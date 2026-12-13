# Before enabling promotions

Status: current (B152-01, 2026-12-13)
Owner: CEO session

Store carts refuse every promotion today (D-043, 409 `below_store_price`; see [known-limitations.md](known-limitations.md) L2). `PROMOTIONS_ENABLED` is the name of the switch that lifts the block. It is not read by the code yet: the brief that implements the lift must add it, default off, and must not turn it on before every gate below is closed with evidence. Turning it on is an owner decision.

## Gates
| # | Gate | Why it blocks | Where it stands | Done when |
|---|---|---|---|---|
| G1 | IR-W2-163 M1: shipping requote skips promotions | `requoteShipping` runs `refreshCartShippingMethodsWorkflow` only, so a shipping promotion keeps its old fixed adjustment after a price-row change and the customer pays the wrong shipping, which reaches Stripe, the order and the ledger | Review IR-W2-163 (project files reviews/IR-W2-163-B141-01.md); fix named there: requote through `refreshCartItemsWorkflow` with a forced refresh so promotions and tax lines re-run | Fix merged, test: free-shipping promotion with a method that goes 0.00 to 4.95 and back charges and waives correctly, binding hash re-checked |
| G2 | IR-124 M1: promotion usage reservation at checkout start | The usage pre-check (B126-02) is a point in time: every cart that starts while one use is left pays, and F1 honours each overrun, so a popular code overruns its limit by N | Design in reports-0915/B133-02-promo-reservation-design.md (table `ac_promo_reservation`, advisory lock per promotion in sorted id order, hold, consume, release on expiry); no code yet | Reservation implemented and reviewed (opus, money and concurrency); parallel-start test shows exactly `limit` carts reserve; expiry and cancel release the hold; the `promotion_overrun` alert stays as the backstop |
| G3 | Per-line whole-cent discount rounding | A percentage or fixed discount split over lines must round to whole cents so that the line sum equals the order discount; the margin floor is checked on the rounded result | Open decision: allocation rule (largest remainder, or last line takes the remainder) and who absorbs the cent | Owner or CEO decision recorded in the decisions register; property test: for any cart and discount, line discounts are integer cents, sum to the order discount, and never push a line below the floor |
| G4 | D-043 lift decision | D-043 says the block stays until a margin-floor rule is designed; it is a recorded owner decision | Margin floor 20 % decided (B122-06, B130-06); the lift itself is not decided | New decision that supersedes D-043 in [decisions.md](../org/registers/decisions.md), naming the stores and promotion types allowed |
| G5 | Margin floor interaction (B130-06) | The floor must hold on the discounted price at checkout start and on every order-creation path; missing cost counts as a breach | B130-06 enforces the floor at publish and checkout total; B140-07 and B140-08 cover the other creation paths | Floor check runs after promotion adjustments; an order below the floor never completes by race or stale cart; owner exception message is clear |

## Tests to add before the switch
1. Shipping requote with a free-shipping promotion (G1), both directions of the amount change.
2. N parallel checkout starts against a promotion with one use left: one reserves, the others get `promotion_limit_reached` (G2).
3. Reservation lifecycle: hold on start, consume on capture, release on session expiry and on cart edit (G2).
4. Rounding property test over random carts and discounts (G3).
5. Promotion that would take a line below the 20 % floor is refused at the cart and again at checkout start (G5).
6. Switch off (default): every promotion is still refused with `below_store_price` (G4).
7. Preflight lists `PROMOTIONS_ENABLED` and WARNs when it is on.

## Order of work
G1 and G2 are independent code changes; G3 and G4 are decisions the owner or CEO records first; G5 must be re-verified after G1 to G3 land. Do the switch last, on staging, with test keys.

## Change log
- 2026-12-13 B152-01: created.
