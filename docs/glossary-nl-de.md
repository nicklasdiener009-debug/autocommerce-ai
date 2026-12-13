# NL/DE glossary

Status: active
Owner: CEO (copy rules; the owner decides wording changes)

One word per concept in customer-facing nl and de copy: storefront dictionaries (`apps/storefront/i18n`), customer and support e-mails (`apps/backend/src/modules/notifications/templates`, `src/lib/support*`) and invoice PDFs. Built from the strings in use on 2026-12-13 (grep). Address form: nl `je`, de `du`. Forbidden synonyms live in [glossary-forbidden.json](glossary-forbidden.json) and are enforced by `apps/storefront/__tests__/glossary.test.ts` and the glossary case in `copy-consistency.unit.spec.ts`; add a term to the JSON when you add it here.

| Concept | nl | de | Not |
|---|---|---|---|
| order | bestelling | Bestellung | Order |
| shipping (process) | verzending | Versand | Shipping |
| shipping cost | verzendkosten | Versandkosten | |
| delivery | levering | Lieferung | |
| return (goods back) | retour, retourneren | Rücksendung | de: Rückgabe, Retoure |
| return request | retouraanvraag | Rücksendeanfrage | nl: Retourverzoek; de: Rücksendeantrag |
| refund | terugbetaling | Erstattung | nl: restitutie, teruggave; de: Rückerstattung, Rückzahlung |
| withdrawal (right) | herroepingsrecht, herroeping | Widerrufsrecht, Widerruf | |
| withdrawal form / notice | (not used yet) | Widerrufsformular, Widerrufsbelehrung | |
| VAT | btw (lower case) | MwSt. | nl: BTW, omzetbelasting; de: Mehrwertsteuer |
| invoice / credit note | factuur / creditnota | Rechnung / Gutschrift | |
| cart / checkout | winkelwagen / afrekenen | Warenkorb / zur Kasse | Cart, Checkout |
| cancellation | annulering | Stornierung | Cancel |

English words never appear in UI strings: Checkout, Order, Refund, Return, Tracking, Cart, Invoice, Login, Shipping, Support, Withdrawal, VAT, Cancel, Thank (list in the JSON).

**Exceptions.** The de legal page title `legal.shipping` "Versand und Rückgabe" and the legal text keep the conventional legal wording ("Umsatzsteuer-Identifikationsnummer", B120-07 L2); the storefront test skips that one key and does not scan `lib/legal-content`. Legal texts still need the lawyer's check (accountant list item 9, on branch task/B141-03).
