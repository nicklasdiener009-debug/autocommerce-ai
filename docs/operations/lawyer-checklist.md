# Lawyer and placeholder checklist

Status: draft
Owner: owner (with the lawyer and the accountant)

Every marker a customer can still see until the owner sets real data. Wording of the texts: [lawyer pack](../legal/lawyer-pack.md). Launch gate: [go-live checklist](go-live-checklist.md).

## Placeholder markers in code

| Marker | Where it shows | Source file |
|---|---|---|
| `[…]` | legal pages (imprint, terms, shipping, returns), plus a draft note while a required field is missing | `apps/storefront/lib/legal-content/seller.ts` |
| `[not configured]` | draft invoice PDF, seller block | `apps/backend/src/lib/invoicing/seller.ts` |
| `[Store name]` | footer line of customer e-mails when the store profile has no name | `apps/backend/src/modules/notifications/templates/customer.ts` |
| `CONCEPT` / `ENTWURF` | draft invoice banner until the accountant has approved the layout | `apps/backend/src/lib/invoicing/pdf.ts` |

## Storefront environment (legal pages)

Required (page stays marked as draft while any is unset): `LEGAL_SELLER_NAME`, `LEGAL_SELLER_ADDRESS`, `LEGAL_SELLER_EMAIL`, `LEGAL_DELIVERY_DAYS`.
Optional but needed for a complete imprint: `LEGAL_SELLER_PHONE`, `LEGAL_SELLER_KVK`, `LEGAL_SELLER_REGISTER`, `LEGAL_SELLER_VAT_ID`, `LEGAL_SELLER_REPRESENTATIVE`, `LEGAL_RETURN_ADDRESS` (defaults to the seller address).

## Backend environment (invoices)

`LEGAL_SELLER_NAME`, `LEGAL_SELLER_STREET`, `LEGAL_SELLER_POSTAL_CODE`, `LEGAL_SELLER_CITY`, `LEGAL_SELLER_COUNTRY`, `LEGAL_SELLER_VAT_ID`, `LEGAL_SELLER_REGISTRATION`, `LEGAL_SELLER_EMAIL`, `LEGAL_SELLER_KEY`. Set the same real values as in the storefront; the names differ (street, city and country are separate fields here). Since B175-02 the storefront pages also read these backend names when `LEGAL_SELLER_ADDRESS` or `LEGAL_SELLER_REGISTER` is unset (address built from street, postal code, city, country; register from `LEGAL_SELLER_REGISTRATION`), so setting only this list completes both pages and invoices; a unit test checks it.

## Lawyer to check

- Imprint, terms, withdrawal, shipping, returns and privacy texts in Dutch and German (`content-nl.ts`, `content-de.ts`).
- Order button wording and checkout notes (`i18n/nl.ts`, `i18n/de.ts`, keys under `legal.*`).
- Transactional e-mails: order confirmation, shipped, delayed, delivered, cancelled, refund, return received/approved/rejected, privacy completed (`templates/*.ts`).
- Support reply drafts (`apps/backend/src/lib/support/draft.ts`).

## Accountant to check

Invoice layout and the CONCEPT/ENTWURF banner, VAT wording, retention years.

## Copy pass B160-07 (this change)

Reworded in the e-mails: DE "Gute Nachrichten" to "Gute Neuigkeiten", DE "Du meinst, das stimmt nicht?" to "Siehst du das anders?", NL "apart bericht" to "een apart bericht", NL return-approved line. Storefront error, not-found and checkout error texts were read and left unchanged. Open: native-speaker review ([native-speaker-review.md](../i18n/native-speaker-review.md)); the 404 page title still says "AutoCommerce Demo" (`apps/storefront/app/global-not-found.tsx`), to be set per store at launch.
