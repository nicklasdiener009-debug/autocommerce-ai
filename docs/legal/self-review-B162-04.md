# Legal self-review of storefront, checkout and e-mails (B162-04)

Status: self-reviewed against official sources, not by a lawyer. Not legal advice.
Owner: development CEO (ledger DEC id=legal-tax, 2026-12-19)

Scope: legal pages (`apps/storefront/lib/legal-content/`), checkout (`apps/storefront/components/CheckoutForm.tsx`), order confirmation e-mail (`apps/backend/src/modules/notifications/templates/`). Branch `task/B162-04-legal-self-review`.

Evidence method: sources checked 2026-12-19 by web search restricted to the official domain (EUR-Lex) or by search of the statute text. Direct page fetch of eur-lex.europa.eu and gesetze-im-internet.de was blocked by the sandbox network, so each item says `search-verified` (text seen in search results from the named source) or `UNVERIFIED` (from knowledge only, not re-checked today). Where unclear, the stricter, customer-protective option was taken.

## Fixed in this branch

| # | Gap | Fix | Source |
|---|---|---|---|
| F1 | Order confirmation had no seller identity, no withdrawal instructions, no model form on a durable medium | Order e-mail now carries seller identity (LEGAL_* env), full withdrawal instructions, model withdrawal form, legal-guarantee reminder; tests in `templates.unit.spec.ts` | Art. 8(7) and 2(10) Dir. 2011/83/EU; CJEU C-536/20 (website terms cannot replace the confirmation), search-verified: https://eur-lex.europa.eu/eli/dir/2011/83/oj/eng , https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=celex:62020CJ0536 . § 312f(2) BGB, art. 6:230t BW: UNVERIFIED |
| F2 | Withdrawal instructions missed model sentences: sending the notice in time is enough; no fees for the refund; return deadline met by sending; cheapest-standard-delivery exception | Added in DE + NL pages and e-mail; tests | Annex I(A) Dir. 2011/83/EU (https://eur-lex.europa.eu/eli/dir/2011/83/2026-09-27); Anlage 1 zu Art. 246a § 1 Abs. 2 EGBGB: UNVERIFIED wording, matched to the EU model |
| F3 | Terms lacked e-commerce information: technical steps, correcting input errors, storage of contract text, contract language, codes of conduct | New paragraphs in DE + NL terms; tests | Art. 246c EGBGB, § 312i BGB, search-verified (https://lxgesetze.de/egbgb/246c , https://www.gesetze-im-internet.de/bgb/__312i.html); Art. 10 Dir. 2000/31/EC, art. 6:227b BW: UNVERIFIED |
| F4 | Accepted payment methods not stated | New `LEGAL_PAYMENT_METHODS` (required, placeholder until set) shown in terms; go-live checklist row | § 312j(1) BGB: UNVERIFIED (well-known text, re-check) |
| F5 | Privacy notice missed Art. 13 items: server logs (lit. f), support/withdrawal/privacy requests, whether data is required, no automated decisions, consent withdrawal effect, Art. 21 objection right, transfer mechanism, drop-ship suppliers as recipients | Added DE + NL; tests | Art. 13, 21, 22, 45, 46 GDPR: UNVERIFIED (re-check on EUR-Lex 32016R0679) |
| F6 | Shipping page asked to pre-announce returns, could read as a condition | Now says it is not a condition of withdrawal | Art. 11(1) Dir. 2011/83/EU (any unequivocal statement suffices): search-verified with F2 |
| F7 | Visible "[PLATZHALTER: juristisch prüfen]" text in checkout | Removed (DE + NL); test | n/a (copy) |
| F8 | Legal guarantee reminder thin in DE terms | States the statutory 2-year liability | Art. 6(1)(l) Dir. 2011/83/EU; Art. 10 Dir. (EU) 2019/771: UNVERIFIED |

## Checked and fine

- Order button "Zahlungspflichtig bestellen" / "Bestelling met betalingsverplichting" directly before submit, with total and shipping shown: § 312j(3) BGB, art. 6:230v lid 3 BW, Art. 8(2) CRD (UNVERIFIED re-check).
- Only strictly necessary cookies (`ac_cart`, `ac_locale`, `ac_orders`, `ac_order_*`), no banner needed; list matches `lib/cookies.ts` (existing tests): § 25(2) Nr. 2 TDDDG, art. 11.7a lid 3 Tw, Art. 5(3) Dir. 2002/58/EC (UNVERIFIED).
- No ODR link (platform closed 20 July 2025, Reg. (EU) 2024/3228): existing test.
- No reduced or strike-through prices are shown, so the 30-day prior-price rule (Art. 6a Dir. 98/6/EC as amended by Dir. 2019/2161, § 11 PAngV) does not trigger today (UNVERIFIED re-check). Supplier feeds carry an RRP field; do not show it as a comparison price without that rule.
- Imprint fields cover § 5 DDG (name, address, e-mail, phone, register, VAT ID, representative) once env is set.
- Newsletter uses double opt-in.

## Residual risks (seller decisions or follow-up work)

High (launch blockers):
1. **Withdrawal button not built.** Since 19 June 2026, shops must offer an online "Vertrag widerrufen" function for the whole withdrawal period, a second step "Widerruf bestätigen" (name, order, e-mail), and an immediate acknowledgement on a durable medium with content, date and time. Source: Art. 11a Dir. 2011/83/EU as inserted by Dir. (EU) 2023/2673, search-verified (https://eur-lex.europa.eu/eli/dir/2023/2673/oj/eng); § 356a BGB, BGBl. 2026 I Nr. 28 (search-verified via https://dejure.org/gesetze/BGB/356a.html). NL transposition status UNVERIFIED; build it for both stores. Follow-up brief B162-04a below.
2. **Product safety information missing on product pages.** Online offers must show manufacturer name and postal + electronic address, the EU responsible person if the manufacturer is outside the EU, product identifiers and picture, and warnings or safety information. Source: Art. 19 Reg. (EU) 2023/988 (GPSR), search-verified (https://eur-lex.europa.eu/eli/reg/2023/988/oj). Seller decides who is the EU responsible person for non-EU suppliers. Follow-up brief B162-04b.

Medium (seller must decide or supply):
3. Seller identity values (legal form, address, register, VAT ID, phone, representative) and `LEGAL_PAYMENT_METHODS`. Storefront reads `LEGAL_SELLER_ADDRESS`, backend reads `LEGAL_SELLER_STREET/POSTAL_CODE/CITY/COUNTRY`: set both identically.
4. Governing law: DE terms choose German law, NL terms Dutch law. If one Dutch seller runs both stores, choosing Dutch law for DE is also allowed; the consumer keeps mandatory home-country protection either way (Art. 6 Reg. (EC) 593/2008, UNVERIFIED).
5. The legal pages still show the draft banner "nicht anwaltlich geprüft / gilt nicht für echte Verkäufe". It must be removed or reworded at go-live (add to the B162-06 go-live check).
6. German "du" deviates from the statutory model wording, so the model-text safe harbour (Art. 246a § 1 Abs. 2 S. 2 EGBGB) may not apply. Stricter option: use the model text verbatim with "Sie" on the withdrawal page and e-mail.
7. Exclusions from withdrawal are listed generically; confirm against the real catalogue (custom, hygiene-sealed, perishable goods).
8. If any product cannot be returned by normal post, the withdrawal text must state the estimated return cost (Annex I(A) CRD note).
9. Privacy: name the actual hosting and e-mail providers, sign Art. 28 GDPR processor agreements, set a concrete log retention period; competent supervisory authority follows the seller's seat.

Low:
10. Consumer dispute resolution statement (§ 36 VSBG) is only required above 10 employees (UNVERIFIED); decide whether to add "not willing/not obliged".
11. Packaging registration before the first sale: DE VerpackG/LUCID, NL Afvalfonds (UNVERIFIED, not checked today).
12. Unit price (Grundpreis, § 4 PAngV) for goods sold by weight, volume or length; check the catalogue (UNVERIFIED).
13. European Accessibility Act: microenterprise exemption for services must be confirmed by headcount and turnover (Dir. (EU) 2019/882, UNVERIFIED).

## Follow-up briefs (for the lead)

- B162-04a model=sonnet, withdrawal button (§ 356a BGB / Art. 11a CRD). Files: `apps/storefront/app/[locale]/order/[ref]/request/[kind]/page.tsx`, `components/SelfServiceForm.tsx`, `lib/self-service*.ts`, footer in `components/Shell.tsx`, `apps/backend/src/api/store/ac/self-service/` (new `withdrawal-request` reusing return-request lock and planReturn), `modules/notifications/templates/customer.ts` (ack with content + date/time). Labels DE "Vertrag widerrufen" / "Widerruf bestätigen", NL "Overeenkomst herroepen" / "Herroeping bevestigen". Link visible on every page footer and the order status page. Done when unit + e2e cover both steps and the ack e-mail.
- B162-04b model=sonnet, GPSR product info. Carry `manufacturer`, EU responsible person, identifiers and warnings from `lib/supplier/canonical/schema.ts` to product metadata and render them on `app/[locale]/products/[handle]/page.tsx`; block publishing a product without them (catalogue gate). Done when tests prove a product without manufacturer data is not sellable.
