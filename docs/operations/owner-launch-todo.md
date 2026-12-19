# Owner launch to-do (refreshed 2026-12-19)

Status: working list (B158-09)
Owner: CEO

Everything the owner must do or decide before the first real customer, drawn from the decision ledger and the audit reports. Detail lives in [go-live-checklist.md](go-live-checklist.md) and [activation-checklist.md](activation-checklist.md); this page only lists items and links. Nothing here is active today (simulation and Stripe TEST mode, budget EUR 0).

## 1. Stripe and secrets (before any real order)
- [ ] **Stripe webhook events.** Subscribe the endpoint to: `refund.failed`, `charge.refund.updated`, `charge.dispute.created`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated` (plus the checkout events already listed in the go-live checklist).
- [ ] **`ORDER_LINK_SECRET`** set to a long random value (signs order-status links). Never reuse another secret.
- [ ] **`LEGAL_SELLER_*`** (name, address, country, KvK, VAT ID, support contact) set to real values. One seller and one mail sender serve all stores at launch (coordinator decision 13 Dec). Placeholder imprint data without a banner needs the lawyer's OK.
- [ ] **`REDIS_URL`** is required in production (rate limits, locks); preflight blocks without it.
- [ ] **`POST_PURCHASE_SCHEDULE=on`** (refund and return jobs); all schedule switches stay off unless exactly `on`.
- [ ] Live Stripe only by a new owner decision superseding D-020 and after the TEST cycle and 7 clean reconciliation days.

## 2. Accountant
- [ ] **EU VAT OSS (High, before real sales).** The code always charges destination VAT. Either register for OSS from the first sale (recommended) or use seller-country VAT below the EUR 10,000 cross-border threshold (needs code that does not exist). Source: `reports-0915/B119-04-eu-vat-oss.md`.
- [ ] Check invoice wording (OSS note, date of supply, numbering across years), VAT on shipping, and that `LEGAL_SELLER_COUNTRY` matches the VAT ID.
- [ ] **Retention years per market.** Code uses 10 years for NL and DE (longest wins) until you confirm; NL legally needs 7. Order e-mail is anonymised after that period, other order data is kept ([data-retention.md](data-retention.md)). `RETENTION_ORDER_EMAIL_YEARS` can only lengthen it.
- [ ] Confirm the monthly Finance CSV export is what you need.

## 3. Lawyer
- [ ] Terms, privacy, withdrawal and imprint for NL and DE (D-048); pack: [lawyer-pack.md](../legal/lawyer-pack.md).
- [ ] Imprint placeholders for KvK and VAT ID without a banner.
- [ ] Open consumer-law items: shipping amount shown before the order button, withdrawal flow, full pre-contract information.
- [ ] GDPR points decided by the coordinator, to confirm: sent support replies are kept with recipient and personal data removed; order e-mail kept for the fiscal period then anonymised.
- [ ] Medusa licence (D-017): see 4.

## 4. Decisions and settings
- [ ] **EE licence.** None. Medusa stays pinned below 2.19 and no licence key or Enterprise feature is used; do not buy or set one. Ask the lawyer only about the pack question on licence exposure.
- [ ] **Shipping outside NL and DE.** D-045 sets only NL EUR 4.95, DE EUR 5.95, free from EUR 50. Other countries have no rate: keep them off the store or decide rates.
- [ ] Promotions stay off at launch (D-043); margin floor 20 percent, no category overrides, missing cost counts as a breach.
- [ ] Goodwill and return shipping refunds are capped at shipping paid.
- [ ] Support auto-handling, `SUPPORT_INTAKE_SWEEP` and `STOREFRONT_INDEXING` stay off until sections 2 and 3 are done.
- [ ] Turn off connectors and plugins you do not use.

## 5. Before switching on
- [ ] Preflight exits 0; backup restore drill done; alerts reach you ([go-live-checklist.md](go-live-checklist.md) sections B and C).
- [ ] You place the first real order yourself, then refund it.
