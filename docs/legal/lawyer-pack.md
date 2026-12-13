# Lawyer briefing pack

Status: proposed (B135-02; facts and questions only, no legal advice)
Owner: CEO

For the lawyer review required before go-live (D-048, see [go-live checklist](../operations/go-live-checklist.md)). All texts are agent drafts. The code has no "reviewed" flag; the storefront shows a placeholder note while seller data is incomplete.

## 1. Business facts
- Online shop selling to consumers in NL and DE, in nl and de, EUR, guest checkout only (D-016). Dropshipping: the supplier ships to the customer.
- Payment via Stripe hosted payment page; we never see card data. Only Stripe test mode exists so far (live keys are refused by the backend).
- Seller data (name, address, e-mail, phone, VAT id, delivery days) comes from `LEGAL_SELLER_*` environment variables, set by the owner at launch. Until set, texts show markers like `[…]`.

## 2. Customer-facing legal texts
All rendered by `apps/storefront/app/[locale]/legal/[page]/page.tsx`, served at `/<locale>/legal/<page>`. Source per language: `apps/storefront/lib/legal-content/content-nl.ts` and `content-de.ts`; seller fields: `seller.ts`; page list: `apps/storefront/lib/legal.ts`.

| Text | Page slug | Status |
|---|---|---|
| Imprint (Impressum / Colofon) | `imprint` | agent draft, seller fields pending |
| Terms and conditions | `terms` | agent draft |
| Privacy notice | `privacy` | agent draft |
| Right of withdrawal | `withdrawal` | agent draft |
| Model withdrawal form | `withdrawal-form` | agent draft |
| Shipping and returns | `shipping` | agent draft |
| Cookies | `cookies` | agent draft; only strictly necessary cookies |

Other customer-facing wording: checkout notes and order button (`i18n/nl.ts`, `i18n/de.ts`, keys under `legal.*`; button "Bestelling met betalingsverplichting" / "Zahlungspflichtig bestellen"); order and lifecycle e-mails; support reply texts (`apps/backend/src/lib/support/draft.ts`, `support-intake/templates.ts`). Register is informal (je/du) everywhere; a native-speaker review is open ([native-speaker-review.md](../i18n/native-speaker-review.md)).

## 3. Withdrawal right handling (as built)
- 14 days; model form linked at checkout and in the footer; footer link "Overeenkomst herroepen" / "Vertrag widerrufen" for the electronic withdrawal function (Directive 2023/2673).
- Self-service return/withdrawal form creates a case; refunds are decided by rules and an admin; supplier-cancelled lines count as returned for the shipping refund; return shipping refunds are capped at shipping paid.
- Source audit: `reports-0915/B113-01-eu-consumer-audit.md` (not in the repo): open items are shipping amount shown before the order button, a withdrawal kind in the backend flow, and full pre-contract information text.

## 4. Data flows and processors
| Data | Where | Processor / recipient |
|---|---|---|
| Name, e-mail, addresses, order | Medusa database (Postgres) | self-hosted; hosting provider not chosen in the repo |
| Payment | Stripe | Stripe (card data stays with Stripe) |
| Delivery data | sent to the supplier for dropshipping | each supplier (see `docs/ops/supplier-onboarding.md` once merged) |
| Transactional and support mail | SMTP sender | mail provider not chosen in the repo |
| Backups | nightly `pg_dump` via restic | Backblaze B2 (encrypted; staging design, [staging-deployment-design.md](../operations/staging-deployment-design.md) section 7) |
| Newsletter | consent record with double opt-in | no third party; no sending yet |
Cookies: `ac_cart` 30 d, `ac_locale` 1 y, `ac_orders` and `ac_order_*` 30 d, all necessary. No analytics or advertising. See [data-retention.md](../operations/data-retention.md) and [log-privacy.md](../operations/log-privacy.md).

## 5. Retention (as built)
- Orders, invoices, payments, refunds, tax data: 10 years from end of fiscal year while both NL (7) and DE (10) are served; never deleted by a job.
- Contact address 365 d, support message text 730 d after case closed, privacy request details 365 d after decision; job `ac-data-retention` is off until `DATA_RETENTION=on`.
- Privacy requests: access, erasure and export are handled by admin tooling; order data is kept for fiscal retention and then anonymised (coordinator decision).

## 6. Questions for the lawyer
1. Texts: are terms, privacy, withdrawal, shipping, imprint complete and valid for NL and DE sales by a consumer-facing shop? Placeholders such as delivery days, return costs and the seller entity form.
2. Pre-contract information and the order button: is the current checkout wording sufficient, and is shipping cost needed as an amount before the binding button?
3. Electronic withdrawal function: is the footer link plus service form enough; what must the confirmation of receipt contain?
4. Retention: the NL privacy text says 7 years, the system keeps 10. Which wording is right, and may order e-mail be kept until the fiscal period ends and then anonymised?
5. Licence D-017: Medusa is pinned below 2.19 and no licence key or Enterprise feature is used. Any licence exposure in the way we build our own audit log and admin screens?
6. EU VAT OSS: registration threshold and invoice fields (accountant input needed too); how to show VAT for cross-border sales.
7. Cookies: confirm that "strictly necessary only" holds for `ac_orders`/`ac_order_*` and the Stripe payment page, so no banner is needed (NL Telecommunicatiewet 11.7a; DE TDDDG 25).
8. Dropshipping roles: who is the seller of record, who handles returns and warranty, and what must the supplier contract say (data processing, return address in the EU).
9. Support replies: are the automatic acknowledgement texts and the rule "no refund or delivery promises in drafts" adequate?
10. Newsletter: is the double opt-in text and unsubscribe handling sufficient (UWG, GDPR)?
