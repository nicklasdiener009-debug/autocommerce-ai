# Proposal: shipping rates beyond NL and DE (B159-03)

Status: proposal (not a decision; every number below is a proposal for the owner)
Owner: CEO

No code is changed. Today only NL (EUR 4.95) and DE (EUR 5.95) exist, both VAT included, free from EUR 50.00 order value after discounts, carrier-neutral (D-045, `apps/backend/src/lib/markets/shipping.ts`). Markets are `nl` and `de` only (`lib/markets/definitions.ts`, validation `market` column check). All other numbers here are GUESS until the supplier quotes real costs.

## 1. Supplier shipping cost source (per market)

- No supplier shipping table exists in the repo. The cost per destination comes from the supplier quote or carrier invoice and is entered per product link and market as `shipping_cost_minor` (validation cost input; later measured as `measurement_entry` with source `carrier_invoice`). A missing value is "unknown margin", never 0 (D-030, `cost-v1`).
- Therefore the customer rate below is derived from a zone cost the owner confirms with each supplier before a market is activated. Until then the zone costs are placeholders marked GUESS.
- The cost model already contains `supplier_shipping` per variant, so the 20 percent contribution floor (D-030, margin-floor proposal) is evaluated on product price plus that cost. The customer shipping fee is extra revenue and is NOT counted toward the floor (conservative; same as today).

## 2. Proposed zones, rates and thresholds (gross, VAT included, EUR)

Rule: customer rate = rounded-up (supplier zone cost incl. VAT) to the next .45 or .95, so a single parcel is cost neutral. Free-shipping threshold = about 10 times the rate, rounded to a clean amount (NL/DE use roughly 10x: 4.95/50, 5.95/50). Rates are not margin-floor relevant because the floor is on the product price.

| Zone | Markets (country) | Destination VAT (verify, OSS) | Supplier cost source (GUESS EUR, ex VAT) | Proposed customer rate | Proposed free from |
|---|---|---|---|---|---|
| A, neighbours | BE, LU, AT | 21, 17, 20 percent | 4.50 to 6.00 | 5.95 (BE, LU), 6.95 (AT) | 60.00 |
| B, near west and south | FR, IT, ES, PT, IE | 20, 22, 21, 23, 23 percent | 6.00 to 9.00 | 7.95 (FR), 8.95 (IT, ES, PT, IE) | 75.00 |
| C, Nordic and east (euro) | FI, SK, GR, HR | 25.5, 23, 24, 25 percent | 8.00 to 12.00 | 9.95 | 90.00 |
| D, non-euro | PL, CZ, DK, SE | 23, 21, 25, 25 percent | 6.00 to 10.00 | 7.95 to 9.95 (EUR equivalent) | 75.00 to 90.00 |

Notes:
- Threshold is on order value after discounts (as now, rule on the cart `item_total`). With the 20 percent floor already enforced per product, a free-shipping order at the threshold still keeps its product margin; the shipping cost is then borne from that margin because `supplier_shipping` is already inside the cost model. Owner decision needed only on the threshold level (see section 5).
- Recommended first expansion: zone A plus FR (same euro, same language family for the AT/BE storefront text, lowest supplier cost uncertainty). Zones C and D later.
- Zone D needs non-euro currency pricing (PLN, CZK, DKK, SEK). The currency module supports exponents, but the store setup, Stripe test payments, prices and the margin floor currency conversion are not configured; propose to keep zone D out of the first expansion.

## 3. Config the store needs per new market

1. Market definition in `lib/markets/definitions.ts` (`MarketDefinition`: country, language, `shipping.profile_ref`, `supplier_eligibility.ships_to`, `tax_config_ref`, consumer policy ref). Today only a `nl | de` constructor exists; the type and the `market` check in the validation migration (`'nl','de'`) must be widened (new migration).
2. `SHIPPING_RATES` entry per country (`amount_minor`, `free_from_minor`) in `lib/markets/shipping.ts`. The seed, product feed and storefront hint read it. Note the EUR fallback price takes the dearest rate, so adding a dear zone raises the fallback for all; keep the fallback per region instead, or accept it.
3. Medusa region (tax inclusive), tax region with the destination VAT rate, shipping option with price rows `shippingOptionPrices` (rate plus free-from rule).
4. Supplier eligibility: `ships_to` must include the country and the supplier must have a cost for it (`require_known_cost_currency`).
5. Consumer policy and legal pages in the destination language (B113-01 EU consumer audit) and the delivery time text; carrier-neutral stays.
6. OSS registration before any cross-border sale (B119-04 finding G1) and the owner approval via `market.activate` (governance, level 0 until decided).

## 4. Risks

- Rates are guesses until supplier quotes exist; quote each zone before activation.
- A wrong VAT rate prints on invoices (G4 in B119-04); verify rates on the activation date.
- A rate below real cost loses money on every small order; a threshold too low gives away shipping on single cheap items.

## 5. Decisions needed from the owner

1. Which markets in the first expansion (recommended: BE, LU, AT, FR).
2. Confirm the 10x-rate threshold rule or set the thresholds directly.
3. Whether to ask suppliers for per-zone quotes first (recommended) before any number here is used.
