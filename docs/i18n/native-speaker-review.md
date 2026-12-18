# i18n native-speaker review list (NL, DE)

Status: draft
Owner: AG-006 (i18n audit); review by a native speaker, owner to assign

Audit of `apps/storefront/i18n/nl.ts` and `de.ts` on `main` (2026-12-12). There is no EN file: the key source is the `Dictionary` type in `apps/storefront/i18n/types.ts`.

## Mechanical results (no fixes were needed)
- Keys: nl and de each have 148 keys, identical to each other and to `Dictionary`; none missing or extra.
- Placeholders (`{price}`, `{max}`, `{title}` ...): identical in both locales for every key.
- Untranslated English: none. Only `meta.siteName` ("AutoCommerce Demo") and `product.optionLegend` ("{option}") are identical in both files, which is intended.
- Address: both files use the informal form consistently (nl: je/jouw; de: du/dein). No u/uw or Sie/Ihr found.
- Not run: `vitest` and `tsc` (dependencies are not installed and the offline pnpm store lacks them). The key, placeholder and English checks in `apps/storefront/__tests__/i18n.test.ts` were reproduced with an ad-hoc script instead.

## Needs a native speaker
Both files are marked `review: needed` in their headers; no review is recorded.

1. Register decision (nl and de): informal je/du across checkout and payment errors. Confirm this is wanted for a shop selling to the public; switching to u/Sie would touch every sentence.
2. nl `nav.home`: "Winkel" (shop) as a menu label; check whether "Home" or "Winkel" reads better.
3. nl `cart.tax`: "Waarvan btw" as a row label; check it reads naturally.
4. nl `cart.resetNotice`: "We zijn een nieuwe, lege winkelwagen voor je gestart" is slightly awkward; consider "We hebben een nieuwe, lege winkelwagen voor je gestart".
5. de `checkout.title`/`nav` "Kasse" vs "Checkout"; de `cart.lineTotal` "Summe" vs `cart.total` "Gesamtsumme".
6. de imperative forms in errors ("Gehe zurück ...", "Starte ... erneut"): "Gehe" is correct but stiffer than the common "Geh"; check tone against the "Bitte ..." sentences next to it.
7. de `payment.pendingStalled`: starts with an imperative without "Bitte" ("Prüfe es später erneut"), unlike the nl counterpart's neutral tone; check consistency.
8. Legal and consumer wording (VAT "MwSt."/"btw", "Testkonfiguration", "Zahlung storniert" vs "abgebrochen"): confirm before any live launch.

## Extension (AG-006-2, 2026-12-12): emails, support drafts, legal, checkout errors
- Order-confirmation email (nl/de): keys identical by type, informal je/du, no gaps. The operator alert is English by design (internal).
- Support drafts (`lib/support/draft.ts`): the German templates used formal "Sie" while the storefront and emails use "du". Changed to "du" (wording only; template id stays `v1`, nothing is stored or live). Dutch was already "je". Decision 1 above still applies: if the owner picks formal, all surfaces must switch together.
- Checkout and payment errors: covered by the storefront dictionary; no gaps.
- Legal pages: none exist yet. Added `legal.*` keys with `[PLACEHOLDER]` / `[PLATZHALTER]` bodies and the mandatory button wording ("Zahlungspflichtig bestellen" / "Bestelling met betalingsverplichting"). Not wired into any page; real texts (imprint, privacy, terms, 14-day withdrawal) must come from counsel before a live launch. The checkout button still says "Weiter zur Zahlung"/test wording until then.
- New tests: missing-key check, legal placeholder check, informal-address check (storefront); register checks for support drafts and emails (backend).
