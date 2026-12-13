# Market and checkout rules (NL/DE, test only)

Status: authoritative
Owner: CEO

This file separates what is technically configured for the PROMPT-002 test store from what is legally, fiscally or commercially approved. Technical contracts: [first-shopping-journey.md](first-shopping-journey.md).

**Nothing here makes the store ready for real sales.** The store runs in Stripe TEST mode only, with synthetic products, and no real order is fulfilled.

## 1. Owner decisions in force
| ID | Decision | Source |
|---|---|---|
| D-014 | First markets Netherlands and Germany, EUR, EU VAT and GDPR in scope from day one | Owner delegation, 2026-11-26 |
| D-016 | Guest checkout only | Owner delegation, 2026-11-26 |
| D-020 | Stripe TEST key only as GitHub Actions secret `STRIPE_TEST_SECRET_KEY`; no cloud environment key or network change | Owner tap, approvals card P2-01, 2026-11-26 12:50 UTC |
| D-021 | Test configuration: one "Demo shipping (test only)" option per market at EUR 0.00; prices shown including VAT; standard VAT NL 21% and DE 19% as labelled test configuration; real sales blocked until an approved policy | Owner tap, approvals card P2-02, 2026-11-26 12:50 UTC |

## 2. Technical configuration vs approval
| Topic | Technically configured (test) | Approved for real sales? | Still needed before real sales |
|---|---|---|---|
| Markets / regions | Regions `Nederland` (nl) and `Deutschland` (de), EUR | Market direction yes (D-014) | Store legal entity and seller details |
| Currency | EUR only, Medusa BigNumber amounts, cents to Stripe | Yes (D-014) | none |
| Price display | Prices include VAT: regions created with `automatic_taxes: true, is_tax_inclusive: true` (Medusa price preference on `region_id`) | Test only (D-021) | Owner confirms B2C tax-inclusive display |
| Price at checkout | The checkout page sends the total it showed; when the total differs after address and shipping are stored, the customer sees the new total and confirms it. Checkout start then compares every line price (in cents) and its VAT basis with the current price; on a difference it expires the open Checkout Session, reprices the cart and answers `409 price_changed`. Lines with a custom price are refused. Limits: section 4 | No | Owner review with the live checkout |
| VAT | Tax regions nl 21%, de 19% (standard rates, provider `tp_system`), labelled `TEST CONFIGURATION` | No | Tax adviser review: OSS registration, reduced rates per product category, thresholds, invoices |
| Shipping | Flat rates including VAT per D-045: NL EUR 4.95, DE EUR 5.95, free from an order value of EUR 50; carrier-neutral, manual fulfilment provider, no delivery promise. Replaces the EUR 0.00 "Demo shipping (test only)" option of D-021 (history kept above). The demo seed creates these rates (AG-012-06). | No | Carrier choice, delivery times, lawyer review of shipping terms (D-048) |
| Delivery estimates | None shown | No | Real carrier data |
| Customer disclosures | Storefront banner: demo store, no real orders, test payments only | n/a in test | Imprint (Impressum), terms, withdrawal right (14 days, EU), privacy notice, cookie notice, price and shipping disclosures, button wording "zahlungspflichtig bestellen" / "bestelling met betalingsverplichting" |
| Payment | Stripe-hosted Checkout, TEST mode, live keys refused at startup | Test only (D-020) | Live Stripe account, owner approval for live mode |
| Refunds | None automated: the payment provider's `refundPayment` throws and logs `payment.refund_required`; a capture whose order could not be created is handled by hand in the Stripe TEST dashboard | No | Refund policy and approval before any automated refund |
| Personal data | Email, name, shipping address in Medusa's Postgres; email also sent to Stripe (`customer_email`), Stripe is a processor; see security-baseline.md | No GDPR claim | Privacy policy, retention period, processor agreement with Stripe |

Every item in the last column is an owner or professional decision. None is decided by this configuration.

## 3. How the pieces relate in Medusa
- **Market** (business term) = one Medusa **region** plus one storefront locale in this slice.
- **Region** holds the currency (EUR), its countries (one each) and the payment providers enabled for it (`pp_stripe-checkout_stripe-checkout`).
- **Sales channel** `AutoCommerce Demo` decides which products the storefront's publishable key can see; both regions share it.
- **Tax region** per country holds the test VAT rate; Medusa computes tax lines on the cart; the storefront only displays them.
- **Shipping**: one stock location `Demo warehouse (virtual)`, one fulfilment set with service zones NL and DE, one shipping option per zone using the manual provider: flat rate NL EUR 4.95 and DE EUR 5.95 incl. VAT, free from EUR 50 order value (D-045; supersedes the EUR 0.00 demo rate of D-021).
- **Shipping per EU country (B140-02)**: `apps/backend/src/lib/markets/eu-shipping.ts` holds rate, free-from threshold and VAT rate (basis points) for all 27 member states; `quoteShipping()` refuses unknown or not enabled countries with an en/nl/de message. Only NL and DE are `enabled` (D-045 numbers); other rows are proposals (GUESS) to confirm with the accountant before a market is switched on. Postcode checks exist for NL, DE, FR, BE; PO boxes (Postfach, Postbus, Packstation) pass as plain address lines (carrier rules are an owner item).
- **One shipping quote at checkout (B141-01)**: checkout start (`apps/backend/src/lib/checkout/shipping-quote.ts`) compares the cart's one shipping method with `quoteShipping(country, item_total)` before any payment session: price to the cent, and VAT on the shipping charged (after any shipping promotion) by one rule, `vatInGrossMinor` at the country's `vat_bp`. A method that differs is repriced by Medusa (`refreshCartShippingMethodsWorkflow`, payment sessions dropped first) and start answers `409 price_changed`; if Medusa's price rows or tax rate still disagree, `409 shipping_unavailable` and the error log `start.shipping_quote_mismatch` (fail closed, never another amount than quoted). More than one shipping method is refused. Because the cart total, the payment collection, the Stripe amount, the order Medusa creates from the cart and the ledger's capture reference all derive from that method, they carry the same quote. The seed takes its region VAT rates from `EU_SHIPPING.vat_bp` (one VAT source). Unsupported countries answer `unsupported_country` with `messages` in en/nl/de. Non-NL/DE rates and VAT rates remain placeholders (GUESS) until the accountant confirms them; they are not enabled.
- **Product availability**: published status + sales channel + price in the region + inventory level at the demo location.

## 4. Known limits of the price check
- **Price rules on `item_total` or `total` are not supported.** Repricing changes the total, which can switch the rule back, so such a cart can get `price_changed` every time. Checkout start logs `start.price_unstable` when a cart it just repriced already has another price. Do not create these rules.
- **Prices below one cent:** line prices are compared after rounding to cents. A difference that disappears in the rounding is not detected, although it can change the total of a line with a higher quantity.
- **A page already open at Stripe stays payable at the old price** until it expires, up to 31 minutes after checkout start. A price change alone does not expire it; a new checkout start or a cart change that alters the total does.

## Change log
- 2026-11-26 PROMPT-002 CEO: created; records D-020 and D-021.
- 2026-12-12 AG-013-21: shipping rows updated to D-045 rates; D-021 kept as history.
- 2026-11-26 PROMPT-002 CEO: tax fields, refund handling and Stripe as processor corrected after contract review AG-002-06a.
