# VAT rate table per enabled market

Status: current (B183-03, self-checked; not tax advice, no accountant review)
Owner: CEO (finance)

The table is machine-checked by `apps/backend/src/lib/invoicing/__tests__/vat-rate-table.unit.spec.ts`: a market row here must match the seed tax regions, the market definitions, the checkout allow-list and the invoice copy. Add a market only by changing all of them and this table together.

<!-- vat-table:start -->
| Market | Standard rate | Reduced-rate rules | Invoice VAT wording | Rate source | Status |
|---|---|---|---|---|---|
| nl | 21 % | none configured: every line takes the tax line's rate; a reduced rate needs its own tax rate in Medusa first | `btw`, `btw-nummer`, "prijzen inclusief btw" | https://business.gov.nl/regulation/vat-rates-and-exemptions/ (UNVERIFIED: not fetched, host not allowed in this container) | D-021 test value, TEST CONFIGURATION |
| de | 19 % | none configured, same rule as nl | `MwSt.`, `USt-IdNr.`, "Preise inklusive MwSt." | https://www.bundesfinanzministerium.de/ (UNVERIFIED: not fetched) | D-021 test value, TEST CONFIGURATION |
<!-- vat-table:end -->

## Markets without an enabled rate
Any other country is unpurchasable: checkout start refuses a cart whose region is not exactly one country in `MARKET_LOCALE` with `unsupported_country` (`start-route.unit.spec.ts`), and an invoice line without a tax line is refused, never printed at 0 % (`eu-vat-markets.unit.spec.ts`).

## Residual risks
- Rates are D-021 test values, UNVERIFIED against official sources; verify before the first live order.
- No reduced-rate goods rules (books, food, etc.): selling such goods at the standard rate over-charges VAT.
- Shipping is taxed at its own tax line's rate; mixed-rate orders do not split shipping by value (report G3 of B119-04).
- Seller-country and OSS handling (EUR 10,000 threshold) is documented in `vat-oss.md` on branch `task/B165-10-oss-threshold-alert`, not yet on main.
- Rate changes by a government need a manual update of seed, definitions and this table.
