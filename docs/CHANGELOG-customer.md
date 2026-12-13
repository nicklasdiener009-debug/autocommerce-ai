# Customer-visible changes (for legal review)

Status: draft for the lawyer; compiled from agent reports, not from a diff of main
Owner: development CEO (B150-04)

Purpose: one place where a lawyer or native speaker can see every change a customer can read, in order to check wording. Sources are the reports in `reports-0915/` (names in brackets) on the wave-2c line (PR 120, not yet merged) and the task branches named there. Anything marked DRAFT still carries placeholder text. This is not legal advice and nothing here was reviewed by counsel. Storefront languages are Dutch and German only; mails also exist in English as a fallback for the fulfilment notices.

## 1. New pages
| Page | What | Status |
|---|---|---|
| FAQ and returns, `/{nl,de}/legal/faq` and `/returns` | Help pages with shipping fee and free-shipping threshold taken from code; linked in the footer and sitemap (B119-05) | DRAFT, counsel review |
| Withdrawal model form page, shipping costs page | Present on the 2c legal pages, linked at checkout and in the footer (B112-02, B113-01) | placeholders for seller data |
| Electronic withdrawal function | Added in the consumer-law audit (B113-01); see the report for the exact function | check against current EU rules |
| Order status page (guest link) | Parcel timeline (paid, preparing, in transit, delivered), carrier name, tracking link, delivered notice, delivery-problem notice (B139-05, B116-05) | |
| Cancelled / return / refund states on the order page | The page no longer shows the thank-you text after a cancellation; an after-sales panel shows return and refund notices (B118-01) | |
| Error pages | Localised error and 404 pages without technical detail (B131-06) | |

## 2. Wording changes (nl/de)
- Copy review (B106-01): Dutch reset-notice grammar; withdrawal note at checkout; cancel reason "changed my mind"; payment cancelled now "afgebroken" (nl) and "abgebrochen" (de); German imperatives got "Bitte"; "Rückgabe" unified to "Rücksendung" in order status; "Gute Neuigkeiten"; rejection mail phrasing; fulfilment wording.
- Copy lows (B122-03): the German order request page says "Rücksendung" like the service pages (Dutch already "retour"); a test forbids "Rückgabe" elsewhere in German. The legal page title "Versand und Rückgabe" was left as is.
- Order status: an unknown carrier status now reads "status is updating" in nl/de instead of a raw code (B116-05).
- Checkout errors: retry button and a hint that details are kept and nothing was charged, for temporary errors; double submit is blocked (B116-04).
- Order button wording (checked, unchanged): nl "Bestelling met betalingsverplichting", de "Zahlungspflichtig bestellen" (B113-01).

## 3. E-mails sent to customers
| Mail | Change |
|---|---|
| Order confirmation | Existing; accessibility shell added (language, title, light-only colours) (B114-09) |
| Partially shipped / shipped / delivered notices | Carry carrier, tracking number and carrier link; tracking links shown only for known carriers (allow-list, B148-03b); delivered mail exists in nl, de and en (B109-03) |
| Refund | Skipped when the amount is zero or invalid (was "refunded 0,00") (B106-04) |
| Return received | Now says the goods arrived and are being checked, and that a refund for the returned items follows in a separate message; no amount and no shipping-refund promise (B128-05) |
| Return approved / rejected | Checked, unchanged |
| Language | Mails follow the shipping country (nl/de); unknown falls back to Dutch (B106-04); the fulfilment notices fall back to English |
| Fallback text | "[Store name]" appears in mails until the store name is set (test-asserted; native speaker to decide) (B106-01) |

## 4. Behaviour customers can notice
- Free shipping threshold and shipping fee come from code and are shown consistently on the FAQ, cart and checkout (B119-05).
- Shipping refund on a return follows the cap decided by the coordinator: refunds of goodwill and return shipping never exceed the shipping paid; supplier-cancelled lines count as returned (decisions in `docs/org/handover/2026-12-13-state.md` on branch task/B142-01).
- Privacy requests: free-text message is cleaned of control characters; an invisible-only message is refused (B125-09). Erasure removes contact and support text but keeps orders, payments and ledger (B112-03); retention periods are in `docs/operations/data-retention.md`.
- No maintenance page exists (B131-06): a product decision is open.

## 5. Open for the lawyer / native speaker
1. All pages and mails carrying `[PLACEHOLDER]` seller values (set `LEGAL_SELLER_*`).
2. Withdrawal information, model form and the electronic withdrawal function.
3. FAQ and returns copy (DRAFT).
4. German "Rücksendung" vs the legal page title "Versand und Rückgabe".
5. Whether the "[Store name]" fallback is acceptable.
6. VAT invoice and credit-note texts (invoicing module on the 2c line, not covered here).
