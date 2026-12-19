# Launch self-review summary (owner one-pager)

Status: DRAFT, 2026-12-19, refreshed 10:05Z on main a60a32f8 (B178-01; first version B172-03). Self-reviewed by AI against quoted sources. Not legal or tax advice.
Owner: CEO

Plain-words summary for the owner. It adds no new legal claim: every line points to the document it comes from. Documents marked "on branch" are not on `main` yet (their paths are code, not links, until they merge).

## Since 09:30Z (merged to main, evidence: ledger)
- PR 153 (docs and queue tooling, `a9eb5f8b`), PR 149 (main e2e fix, `d6ace9f2`), PR 146 (`7a8061c2`), PR 157 (the first version of this summary, `3ffbde2f`), PR 160 (B166-03, `a60a32f8`, review IR-239 ACCEPT).
- Still open and waiting on green CI or the merge train: PR 128 (security, review IR-240 ACCEPT), PR 131 (payments), PR 132 (stock, review accepted), PR 143 (legal chain, B168-10), PR 145 (admin dependencies, IR-238 ACCEPT), PR 148 (return, close, refund). Until PR 131 merges, the payment and invoice items below are on branches, not on main.

## What was checked, and against what
- **Consumer law, checkout and e-mails** against EU Directive 2011/83 (consumer rights), 2000/31 (e-commerce), GDPR, GPSR 2023/988. Source doc: `docs/legal/self-review-B162-04.md` (on branch task/B168-10-legal-chain).
- **Tax and invoices** against VAT Directive 2006/112 (invoice fields, date of supply) and 2017/2455 (OSS, EUR 10,000 limit). Source doc: `reports-0915/B162-05-tax-self-review.md` (project files, branch task/B162-05-tax-self-review).
- **OSS threshold rule and alert**: `docs/operations/vat-oss.md` (on branch task/B165-10-oss-threshold-alert).
- **Go-live gates** (one command, one typed approval): `docs/operations/go-live.md` (on branch task/B162-06-go-live), manual list in [go-live-checklist.md](go-live-checklist.md).

Honest limit: the official sites (EUR-Lex, gesetze-im-internet.de, Belastingdienst) could not be opened in full from our environment. Findings are marked SEARCH-QUOTED or UNVERIFIED in the source docs. Nobody qualified has checked any of it.

## What we fixed
- Order e-mail now carries seller identity, withdrawal instructions and the model form; model withdrawal sentences added; terms and privacy gaps filled; draft placeholder text removed from checkout (B162-04, F1 to F8).
- Withdrawal button (online "withdraw contract", two steps, acknowledgement) and product safety (GPSR) information: built as B162-04a and B162-04b, products without safety data cannot be sold (`docs/operations/env-reference.md` on branch task/B168-10-legal-chain; [go-live-checklist.md](go-live-checklist.md)).
- Invoices show the price excluding VAT, German credit notes read "Rechnungskorrektur", the OSS flag follows `LEGAL_SELLER_VAT_SCHEME`, and the supply date is the ship date or a labelled prepayment date (B162-05 F1, F2, F4, F7).
- A daily alert at EUR 8,000 and EUR 10,000 of EU cross-border sales (B165-10, `docs/operations/vat-oss.md`).
- Invoices were checked to contain every mandatory field, with gapless numbers (B162-05 F9).

## Residual risks, most serious first
1. **VAT rule for dropshipping is not solved (High for tax).** The "home VAT below EUR 10,000" route only covers goods shipped from your own country. Supplier-shipped goods can need foreign VAT registration or OSS from the first euro; the alert does not see this. Source: IR-W2-201 in project files `reviews/`, and "Known limits" in `docs/operations/vat-oss.md`. Safest route: register for OSS before the first cross-border sale.
2. **No OSS decision yet.** Code charges destination VAT, correct only with OSS registration (B162-05 F5).
3. **Legal pages still carry the "not checked by a lawyer" banner**; invoices carry the "draft" banner. Removing them is a launch decision (B162-04 item 5, B162-05 residual 6).
4. **Seller identity and payment methods are placeholders** until you set `LEGAL_SELLER_*` and `LEGAL_PAYMENT_METHODS` (B162-04 item 3; [owner-launch-todo.md](owner-launch-todo.md)).
5. **VAT rates 21 % and 19 % are test settings**, not confirmed against an official table (B162-05 F11). NL invoice deadline rules not checked (F12).
6. **Shipping rates are guesses and only NL and DE are priced.** Other countries must stay closed (B172-06 makes that automatic; [owner-launch-todo.md](owner-launch-todo.md) section 4).
7. **Privacy:** hosting and mail providers must be named and processor agreements signed; log retention period set (B162-04 item 9).
8. **Smaller points:** packaging registration (DE, NL), unit prices for weight goods, dispute-resolution statement, accessibility exemption, "du" versus "Sie" in withdrawal text, B2B buyers treated as consumers (B162-04 items 6 to 13; B162-05 residual 5).
9. **Supplier connector is unverified.** A BigBuy adapter exists, disabled by default; its API facts come from search snippets only (`reports-0915/B174-08.md`).

## What only you can do
1. **Decide OSS:** register for the EU OSS Union scheme in your own member state's tax portal, then set `LEGAL_SELLER_VAT_SCHEME=oss_union` (recommended; [owner-launch-todo.md](owner-launch-todo.md) section 2). Registration is in your name.
2. **Dropship VAT note:** goods shipped from another EU country may not qualify for the EUR 10,000 home-VAT route. Accept OSS from the first sale, or have the numbers checked by a tax adviser if you want the other route.
3. **Supplier account:** open an account with a supplier (BigBuy recommended, best documented, `reports-0915/B174-08.md`) and put the credentials in the env file under the names that preflight lists. The adapter stays off by default until then.
4. **Seller identity:** legal name, address, KvK, VAT ID, support contact, payment methods in `LEGAL_SELLER_*` and `LEGAL_PAYMENT_METHODS`.
5. **Sign-ins and purchases:** Stripe account sign-in and keys, domain and hosting purchase (any paid choice is yours; budget stays EUR 0 until you approve).
6. **Optional:** one Stripe TEST key for a single check run (test mode only, no money moves).
7. **Live Stripe yes or no:** a new decision replacing D-020, after the test cycle and clean reconciliation days ([owner-launch-todo.md](owner-launch-todo.md) section 1).
8. **Final go-live approval:** run the go-live check; when every gate is GO, you type the one approval phrase (`docs/operations/go-live.md` section 4). Then place the first real order yourself and refund it.
9. **Optional second opinion:** a lawyer or tax adviser on the points above is your choice; the self-review does not replace one if you want certainty ([lawyer-pack.md](../legal/lawyer-pack.md)).
