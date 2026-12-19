# EU VAT: OSS and the EUR 10,000 threshold alert

Status: Active (B165-10, self-reviewed against official sources, not by an accountant)
Owner: CEO (finance)

## The rule
VAT Directive art. 59c(1)(c), inserted by Directive (EU) 2017/2455: a seller established in one member state may charge its own country's VAT on intra-EU B2C distance sales of goods (and telecom, broadcasting and electronic services) only while their total value excluding VAT is at most EUR 10,000 in the current calendar year and was at most EUR 10,000 in the preceding calendar year. The total is one EU-wide figure, not per country. Once it is exceeded, destination-country VAT applies from the sale that crosses it, normally declared through the OSS Union scheme.

Sources (SEARCH-QUOTED 2026-12-19; both hosts are blocked for direct fetch in the cloud container, so the wording was checked through search results, not read in full):
- Directive (EU) 2017/2455: https://eur-lex.europa.eu/eli/dir/2017/2455/oj
- European Commission, OSS explanatory notes (revised, 1 Jan 2027): https://vat-one-stop-shop.ec.europa.eu/document/download/774b31ca-03c6-4fb1-8209-9e447aeeb1e9_en?filename=Explanatory+Notes_revised_1Jan2027_0.pdf

## What the alert counts
Code: `apps/backend/src/lib/invoicing/oss-threshold.ts` (pure) and the daily job `apps/backend/src/jobs/oss-threshold-alert.ts` (05:41 UTC, read-only on invoices).
- Every issued invoice minus every credit note, net (excl. VAT), across all stores (one seller for all stores at launch).
- Only documents whose buyer country is an EU country other than `LEGAL_SELLER_COUNTRY`. Domestic and non-EU sales are left out.
- Calendar year by the document's issue date in UTC (1 Jan 00:00 UTC starts a new year). The previous year is read too.
- EUR minor units, summed exactly (bigint). Documents in another currency are not converted and not counted; their number is in the alert evidence and the job log (`non_eur_documents`).

Levels: `warn80` at a current-year total of EUR 8,000 or more; `over` above EUR 10,000 this year, or when last year was above EUR 10,000. Each level opens one ops exception per year (kind `risk_review`, store `global`, key `oss_threshold:<year>:<level>`). A resolved or dismissed alert is not reopened in the same year.

With `LEGAL_SELLER_VAT_SCHEME=oss_union` the alert is informational (severity low): destination VAT already applies. A missing or non-EU `LEGAL_SELLER_COUNTRY` makes the job fail with `seller_country_not_eu` (logged, job failure recorded), never a silent "ok".

## What the owner does
- `warn80` (medium): prepare the OSS Union registration in your own member state's tax portal, so it can start the moment the threshold is passed. Nothing changes on invoices yet.
- `over` (high): register for OSS Union now (or confirm it is done), set `LEGAL_SELLER_VAT_SCHEME=oss_union`, and declare destination VAT from the crossing sale on. Invoices already charge destination VAT (B119-04), so the declaration route is what changes.
- Informational (low, OSS Union already set): nothing to do; dismiss it.

## Known limits (GUESS, check before relying on them)
- Dispatch country (B170-05): see "Dispatch country" below. Unknown supplier dispatch countries are reported as `unknown`, never assumed to be the seller's.
- Issue date stands in for the date of supply; a credit note in January for a December sale lowers the new year, not the old one.
- Services other than telecom, broadcasting and electronic services are not sold, so they are not counted.

## Dispatch country (B170-05, IR-W2-201 M1)
The EUR 10,000 route of art. 59c(1)(b) only covers goods dispatched FROM the seller's own member state (UNVERIFIED against the article text in this container; the opus tax review B170-06 cites art. 14(4), 33 and 59c(1)(b) with source). Dropshipping makes the supplier's country the dispatch country:
- Dispatch country = seller country (own stock): counted in the threshold as before.
- A document with any item line dispatched from another country is NOT counted. The job reports level `over` and opens a high exception `oss_dispatch_other_ms` per year and country (`unknown` when the supplier's country is not configured; action: set it).
- Dispatch country = buyer country, different from the seller: a domestic supply there. The job also opens `foreign_vat_registration_needed:<year>:<country>` (high): VAT registration in that country is needed from the first euro; OSS does not cover it.
- Dispatch X to buyer in Y: no threshold. If the seller arranges the transport (distance sale by the seller), destination VAT via OSS from the first euro; if the supplier's own supply carries the transport (usual dropship), the sale to the buyer is domestic in Y and needs VAT registration in Y. Decide per supplier contract before go-live (UNVERIFIED, art. 14(4), 33(a), 36a; EMAG C-245/04). Owner catch-up: one line per supplier on who arranges transport.
Configuration: `SUPPLIER_DISPATCH_COUNTRIES="supplier_id=DE,supplier_id2=NL"` (ISO alpha-2). A supplier not listed is `unknown`. An order without a supplier order is own stock. Credit notes follow their order's dispatch countries. Cancelled supplier orders are ignored.
Other changes: documents not in EUR make the level at least `warn80` (their total is unknown); the calendar year is cut in the seller's timezone (`OSS_YEAR_TIMEZONE`, default `Europe/Amsterdam`), not UTC.
