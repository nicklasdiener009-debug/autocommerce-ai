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

## Dropship origin: safe default and switch (B178-02)
Decision (coordinator, B178-02, self-reviewed, not by an accountant): until the owner records who carries the transport, the system stays OSS-ready and fails closed.
- Invoices always charge destination-country VAT (B119-04). That is right in every dispatch case: for a distance sale by the seller (destination VAT via OSS), for a supplier-carried dropship (domestic supply in the buyer's country) and above the threshold. Only the declaration route differs, so no invoice changes.
- The home-VAT route below EUR 10,000 is never assumed: any sale dispatched from outside the seller's member state forces the alert to `over` (the alert evidence says `forced_by: dispatch`), and the 80 % warning stays as before for own stock.
- Switch `DROPSHIP_TRANSPORT_BY` (one value for all suppliers; leave it unset while suppliers differ):
  - `seller`: the seller contracts the carrier ("dispatched by or on behalf of the supplier", art. 14(4); the seller is that supplier). X to buyer in Y is a distance sale: OSS column `yes` with `LEGAL_SELLER_VAT_SCHEME=oss_union`, alert action `destination_vat_via_oss_from_first_euro`.
  - `supplier`: the supplier's own supply carries the transport (one moving supply per chain, CJEU C-245/04 EMAG, C-386/16 Toridas). The seller's sale is domestic in Y: OSS column `local_registration`, alert `foreign_vat_registration_needed` for Y, action `register_for_vat_in_buyer_country`. Into the seller's own member state it is domestic (`no`); the accountant books the seller's intra-Community acquisition.
  - unset: OSS column `review`, alert action `dispatch_outside_home_route_check_supply_chain`.
- A supplier in the seller's own member state (IR-W2-241 M1) is not own stock: with `seller` it counts toward the EUR 10,000 route as before; with `supplier` the sale to a buyer in another state is domestic there (`local_registration`, registration alert, not counted); unset gives `review`, not counted, alert `oss_dispatch_other_ms` for the seller's country. Only orders with no supplier order are own stock.
- Alerts are opened once per year and country: an alert opened while the switch was unset keeps its old recommended action after you set it. Read this section for the current route.
- Goods dispatched and delivered in the same other member state: `local_registration` whatever the switch says.
- Goods dispatched from outside the EU: an import, not an OSS Union sale. Alert `oss_dispatch_third_country`, action `check_import_ioss`; OSS column `import_review`.
- Unknown dispatch country or lines that disagree: `review`. Different routes are separate rows in `vat-by-country.csv`, never summed.
- Preflight: `LEGAL_SELLER_COUNTRY` must be an EU member state (BLOCK); `DROPSHIP_TRANSPORT_BY` warns when supplier dispatch countries are set but transport is undecided.
Code: `apps/backend/src/lib/invoicing/vat-scheme.ts` (`ossFlagForDispatch`, `dropshipTransportFromEnv`), `apps/backend/src/lib/invoicing/dispatch.ts` (shared by the job and the accountant export).

Sources (primary text UNVERIFIED in this container: eur-lex.europa.eu is outside the network allowlist; from memory, check against the text):
- Directive 2006/112/EC art. 14(4)(1) (intra-Community distance sale: dispatched by or on behalf of the supplier, including indirect intervention), art. 33(a) (place of supply where dispatch ends), art. 36a (chain transactions, intermediary who transports), Implementing Regulation 282/2011 art. 5a as amended by 2019/2026 (when goods count as dispatched "by or on behalf of" the supplier, indirect intervention), art. 59c(1) (EUR 10,000 route only for a seller established in one member state with goods dispatched from it), as amended by Directive (EU) 2017/2455 and (EU) 2019/1995. UNVERIFIED.
- CJEU C-245/04 EMAG, C-386/16 Toridas (one intra-Community supply per chain). UNVERIFIED.
- SEARCH-QUOTED (secondary, official, per IR-W2-204): Spanish tax agency VAT manual 2023 "ventas a distancia intracomunitarias" and Irish Revenue Tax and Duty Manual on intra-Community distance sales of goods: the EUR 10,000 threshold needs goods sent only from the member state of establishment.
Owner catch-up: one line per supplier saying who contracts the carrier, then set `DROPSHIP_TRANSPORT_BY`.
