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
| Price at checkout | Checkout start compares every line price with the current price in cents; on a difference it expires the open Checkout Session, reprices the cart and answers `409 price_changed`, and the customer starts again | No | Owner review with the live checkout |
| VAT | Tax regions nl 21%, de 19% (standard rates, provider `tp_system`), labelled `TEST CONFIGURATION` | No | Tax adviser review: OSS registration, reduced rates per product category, thresholds, invoices |
| Shipping | One option per region "Demo shipping (test only)", EUR 0.00, manual fulfilment provider, no delivery promise | No | Carrier, prices, delivery times, free-shipping rules |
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
- **Shipping**: one stock location `Demo warehouse (virtual)`, one fulfilment set with service zones NL and DE, one shipping option per zone at EUR 0.00 using the manual provider.
- **Product availability**: published status + sales channel + price in the region + inventory level at the demo location.

## Change log
- 2026-11-26 PROMPT-002 CEO: created; records D-020 and D-021.
- 2026-11-26 PROMPT-002 CEO: tax fields, refund handling and Stripe as processor corrected after contract review AG-002-06a.
