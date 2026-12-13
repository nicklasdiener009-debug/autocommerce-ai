# Second-supplier onboarding checklist

Status: proposed (B134-03; checklist only, nothing here activates a supplier)
Owner: CEO

Use this for every supplier after the first. It links to the code and docs that already define each step; it does not copy them. No supplier goes live without the owner's go-ahead (budget EUR 0, no live orders without approval). A supplier stays `configured` (not scheduled) until every box is ticked.

## 1. Commercial terms (owner or accountant, before any code)
- [ ] Supplier is a registered business with VAT id; contract or written terms on file (outside the repo).
- [ ] Shipping: dispatch time, carriers, countries served (nl, de), shipping cost model, who ships to the consumer (dropship) and from where. These feed the legal shipping page and delivery-time text; mismatches are a consumer-law risk (the B113-01 EU consumer audit report is the reference list).
- [ ] Returns: return address (EU), who pays return shipping, supplier refund time, refund path (credit note or money back). A supplier that refuses returns inside the 14 day withdrawal period is not usable for consumer sales.
- [ ] Cancellation: until when an order can be cancelled, and whether cancellation is API-driven or manual.
- [ ] Price changes: notice period, and whether the feed price is net of VAT (the pipeline expects net cost in minor units).

## 2. Adapter (code)
Read [supplier-connectors.md](../architecture/supplier-connectors.md) section 6 first.
- [ ] Choose the integration type: `csv_feed`, `json_feed`, `xml_feed` or `rest_api` (`apps/backend/src/lib/supplier/contract.ts`, `IntegrationType`). If the supplier sends ordinary JSON, CSV or XML, the adapter is configuration only (generic connector plus RecordMapper), as in `apps/backend/src/lib/supplier/connectors/examples/acme-test.ts` (REST) or `examples/generic-feed.ts` (CSV and XML).
- [ ] Generic feed (B148-02): write the mapping `fields` as canonical field to column (CSV) or path (XML). Minimum: `external_product_id`, `external_variant_id`, `sku`, `title.de-DE` (base locale; `title.nl-NL` when supplied), `rrp` (selling price), `cost` + `cost_currency`, `quantity` and/or `stock_state`, `images`, `gtin` (EAN). Set `decimal_separator`, `cost_includes_vat` and `content_locale`. XML paths start at the root element (`@items: "catalog.product"`), `@name` reads an attribute and `#text` the text of an element that also has attributes; one `<product>` is read as a list of one. A quantity without a state word gives `in_stock` (> 0) or `out_of_stock` (0).
- [ ] XML safety: the reader (`connectors/xml.ts`) refuses any DOCTYPE or ENTITY (no XXE, no entity expansion), unknown entities, bare `&`, more than 32 levels and malformed documents; the whole feed then fails with `parse_error`. Ask a supplier with DTD-based feeds for a plain export instead.
- [ ] `SupplierConfig`: id matches `SUPPLIER_ID`, secrets only as `SUPPLIER_*` references (`SECRET_REF`), never a value in the repo or logs.
- [ ] Capabilities declared honestly (`Capabilities`); a missing capability must make the feature refuse, not guess.
- [ ] Order side (only if the supplier takes API orders): implement `SupplierOrderConnector` (`apps/backend/src/lib/supplier-orders/types.ts`): `createOrder` with the idempotency key, `getOrder`, `cancelOrder`, `getFulfilments`, `getTracking`, `requestReturn`, `getRefundInfo`. Unsupported methods set the capability to false. Register it in `supplier-orders/registry.ts`. Without a live connector the simulation connector is used and nothing real is ordered.
- [ ] Reuse the connector contract tests (`supplier-orders/__tests__/connector-contract.ts`) for the new adapter.

## 3. Feed validation (before the first real sync)
- [ ] Run `validateConnection` and a dry run; read the quarantine counts. Quarantine codes are listed in `QuarantineCode` (missing required fields, duplicate external id or SKU, invalid currency or amount, invalid quantity, conflicting stock, image not allowed, too long).
- [ ] Zero accepted-by-guess: records that fail validation stay quarantined; a failed run never counts as success ([supplier-pipeline.md](../architecture/supplier-pipeline.md) principle 7).
- [ ] GTIN, currency (EUR only for nl/de), units, stock states and nl/de titles checked on a sample of at least 20 records by a person.
- [ ] Catalogue, stock and cost run as separate domains with their own schedule and checkpoint.
- [ ] Match candidates against existing products reviewed in the admin supplier screens (no automatic merge of different suppliers' products).

## 4. Price floor and margin
- [ ] Cost model complete per variant: supplier cost, supplier shipping and payment fee are mandatory; a missing mandatory component means unknown margin, never 0 ([FORMULAS.md](../../apps/backend/src/lib/pricing/FORMULAS.md)).
- [ ] Contribution margin at least 20 % of the net price (D-030, `D030_MIN_CONTRIBUTION_MARGIN_BP`); 20 to 30 % passes with a warning. Missing cost counts as a breach (coordinator decision, B122-06).
- [ ] Store price approved per product (owner rule P7, `below_store_price` at checkout start). Promotions stay refused in store carts (D-043).
- [ ] Price alert thresholds set for supplier cost rises (`price_alert_threshold_bp`, default in `sync/cost.ts`): a cost change above it is held as `pending_review` and the old cost stays until an operator accepts it, for every feed type.
- [ ] Stock hold: a stock feed that zeroes most in-stock SKUs is held as `stock_mass_zero` (B130-08, sync stage, every feed type) until an operator releases it.

## 5. Test fixtures
- [ ] Add sample feeds under `apps/backend/src/scripts/supplier-samples/` (synthetic data only, no real supplier content or personal data).
- [ ] A controlled test server like `apps/backend/integration-tests/fixtures/supplier-server.ts` for HTTP behaviour: timeouts, 429, malformed JSON, partial pages, stale feed.
- [ ] Unit tests for the mapping, HTTP specs in `integration-tests/http/supplier-*.spec.ts` for the pipeline; run noisy gates through `scripts/org/quiet.sh`.

## 6. Cancel and return flow (rehearse once on staging with the simulation)
- [ ] Customer cancels before supplier acceptance: supplier order cancelled via `cancelOrder`; outcome `cancelled`, `refused` or `unknown`. `unknown` and `refused` go to an admin to reconcile; no refund promise to the customer until the outcome is known.
- [ ] Supplier cancels or cannot ship: order line flagged, customer informed by the reviewed mail, refund per policy (supplier-cancelled lines count as returned for the shipping refund).
- [ ] Return after delivery: `requestReturn`, refund info read back with `getRefundInfo`; customer refund is never paid before the policy check, and never above what Stripe captured.
- [ ] Support macros need no change per supplier: they hold no promises and no order data (see `support/__tests__/macros.unit.spec.ts`).

## 7. Go-live gate
- [ ] Owner approval recorded in the decisions register.
- [ ] Supplier status moves from `configured` to `active` only through the admin status route (`suppliers/[id]/status`); a rollback is `paused` or `disabled` and blocking the supplier for a market through store supplier rules.
- [ ] First live order is a small test order watched end to end (order, supplier acceptance, tracking, delivery mail).
