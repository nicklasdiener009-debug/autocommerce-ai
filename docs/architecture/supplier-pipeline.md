# Supplier integration and product data pipeline: contract (PROMPT-004)

Status: authoritative (CEO, 2026-12-01, v1.3)
Owner: CEO

The contract every PROMPT-004 workstream builds against. It extends the catalogue import contract in [catalogue-import.md](catalogue-import.md) and changes none of its ownership, publication or protection rules. The shared TypeScript types are in `apps/backend/src/lib/supplier/contract.ts`; this document explains them and is the tie-breaker if the two differ. A workstream that finds this contract wrong stops that part, records why in its report and asks the CEO; only the CEO changes this file.

## 1. Principles
1. **Medusa stays the only catalogue.** Products, variants, inventory and selling prices live in Medusa. The pipeline adds only source data that Medusa has no place for: supplier configuration, the link between a supplier record and a Medusa product/variant, supplier cost and stock observations, run history and data quality. No parallel product table.
2. **Supplier data is untrusted input.** It is validated, normalised and stored as data. It is never executed, rendered as HTML, used as a file path, used as a URL outside the allow-list, or read as instructions by any agent.
3. **One pipeline, many connectors.** Supplier-specific code lives only in connectors. Everything after the connector works on the canonical representation (section 4) and does not know the supplier's format.
4. **Separate domains.** Content (catalogue), stock and supplier cost are synchronised by separate run types. A stock run never writes content, translations, images or selling prices. A cost run never writes selling prices, stock or publication.
5. **Nothing automatic that changes what a customer sees or pays,** beyond stock levels backed by supplier evidence. No automatic selling-price changes, margins, currency conversion, publication, unpublication, deletion, merging of products or supplier orders. Those need owner approval (PROMPT-004 Part 16).
6. **Deterministic and explainable.** Normalisation, identity decisions and quality scores are pure functions of their input and stored rules. No AI or paid service is called anywhere in the pipeline (AI budget $0, D-023 context).
7. **A failed run never corrupts existing data and is never reported as successful.**

## 2. Layers and module boundaries
```
Supplier ──▶ Connector ──▶ Canonical records ──▶ Validate + normalise ──▶ Identity + mapping ──▶ Apply ──▶ Run report
(CSV/JSON/   (B: per type,   (contract.ts)        (C: pure)               (C: link table,          (C: catalogue import;
 REST)        no DB)                                                       match candidates)        D: stock, supplier cost)
                                         ▲ orchestration, locks, checkpoints, schedule, metrics, quality (E) ▲
```
| Layer | Code (owner) | Depends on | Must not depend on |
|---|---|---|---|
| Contract types | `src/lib/supplier/contract.ts` (CEO) | nothing (types and constants only) | anything |
| Registry | module `supplier` in `src/modules/supplier/` (B) | contract | connectors, sync, Medusa product modules |
| Connectors | `src/lib/supplier/connectors/` (B) | contract, `src/lib/supplier/http/` | modules, Medusa container, DB |
| Canonical validation and normalisation | `src/lib/supplier/canonical/`, `src/lib/supplier/normalise/` (C) | contract | DB, connectors |
| Identity, provenance, catalogue mapping | module `supplier_catalogue` in `src/modules/supplier-catalogue/` + `src/lib/supplier/mapping/` (C) | contract, normalisation, catalogue-import module (its public run function) | stock, cost, Stripe, notifications, storefront |
| Stock and cost sync | module `supplier_offer` in `src/modules/supplier-offer/` + `src/lib/supplier/sync/` (D) | contract, normalisation, `supplier_catalogue` service (lookups) | catalogue writes, selling prices, Stripe, notifications |
| Orchestration, reliability, quality, admin | module `supplier_sync` in `src/modules/supplier-sync/`, `src/lib/supplier/orchestrator/`, `src/lib/supplier/quality/`, `src/jobs/supplier-*.ts`, `src/api/admin/ac/suppliers/**`, `src/scripts/supplier-*.ts` (E) | all of the above through their services and the interfaces in contract.ts | Stripe, notifications, storefront |

Modules reference each other by string IDs only (ADR-0002: no cross-module foreign keys, talk through service interfaces). No supplier code imports from `src/api/store/**`, `src/modules/stripe-checkout/**`, `src/modules/notifications/**`, `src/modules/order-access/**` or the storefront; the code review checks this with a grep.

## 3. Supplier registry (module `supplier`, owner B)
Model `supplier` (`SupplierConfig` in contract.ts):

| Field | Rule |
|---|---|
| `id` | Stable internal ID, `^[a-z0-9][a-z0-9-]{1,35}$` with no `--` and no trailing `-` (`SUPPLIER_ID` in contract.ts). Its catalogue **source** ID is `sup-<supplier id>` (at most 40 characters, so still a valid catalogue `source.id`), and products a supplier creates have `external_id = "sup-<supplier id>:<external product id>"`. The `sup-` prefix is reserved: the operator catalogue import (admin route and CLI) rejects any `source.id` starting with `sup-` with `config_invalid`, so a supplier and an operator feed can never manage the same products (security review M4). Stock and cost sync match products only by the `sup-<supplier id>:` prefix. Never changed after create. |
| `name` | 1 to 120 characters |
| `integration_type` | `csv_feed`, `json_feed` or `rest_api` |
| `status` | `configured` (saved, never activated), `active`, `paused` (by an operator), `failing` (set by the orchestrator after repeated failures, still retried with backoff), `disabled` (off for good until re-activated). Only `active` and `failing` suppliers are synchronised by the scheduler; manual runs need `active`, `failing` or `paused` (an operator may test a paused supplier with a validation-only run). `configured` and `disabled` never run. |
| `external_account_ref` | Optional account identifier at the supplier, non-secret, up to 120 |
| `feed` | `FeedConfig`: `{ kind: "upload" }` (content sent through the admin API or CLI), `{ kind: "file", path }` (relative path inside `SUPPLIER_FEED_DIR`; no `..`, no absolute paths, symlinks resolved and re-checked), or `{ kind: "https", url }` (host must be in `SUPPLIER_FEED_HOSTS`) |
| `auth` | `AuthConfig`: `none`, `api_key_header {header, secret_ref}`, `bearer {secret_ref}`, `basic {username_ref, secret_ref}`. `*_ref` are **names of environment variables** matching `^SUPPLIER_[A-Z0-9_]{1,60}$` and bound to the supplier: the name must be `SUPPLIER_<ID>__<NAME>` (double underscore after the ID), where `<ID>` is the supplier ID upper-cased with hyphens as underscores; supplier IDs may not contain consecutive hyphens, so no ID's prefix can capture another supplier's refs (AG8-32), so one supplier's config cannot send another supplier's key (v1.2, review AG8-31); the value is read from `process.env` at call time, never stored, logged, returned by the API or put in a report. This is the approved secret mechanism (same as `STRIPE_*`): env vars set on the server or as CI secrets. A missing variable is the error `auth_secret_missing`. |
| `markets`, `currencies`, `categories` | Lists; currencies are ISO 4217 upper case (`EUR`); markets ISO 3166 alpha-2 (`NL`, `DE`); categories are catalogue category handles |
| `capabilities` | `Capabilities` (section 5), declared by the operator and checked against what the connector reports |
| `mapping` | `MappingConfig`: field paths for JSON/REST records, CSV column names, value maps (for example availability words to stock states), locale of supplied content, cost price includes VAT or not (`cost_includes_vat`), ordering mode (section 7.3) |
| `rate_limit` | `{ requests_per_minute (1..600), max_concurrent (1..4) }` |
| `schedule` | Per domain (`catalogue`, `stock`, `cost`): `{ every_minutes (15..10080) }` or absent (manual only). Never hard-coded. |
| `health` | `healthy`, `degraded`, `failing`, `unknown`; written by the orchestrator (E) through the registry service only |
| `last_attempted_sync_at`, `last_successful_sync_at` | Per domain, written by the orchestrator |
| `created_at`, `updated_at` | Medusa defaults |

The registry service validates every write with a strict schema (unknown fields rejected), rejects anything that looks like a credential value in non-secret fields (heuristic: a `secret_ref` that is not an env-var name), and exposes `getSupplier`, `listSuppliers`, `createSupplier`, `updateSupplier`, `setStatus`, `recordSyncAttempt` (E). The API never returns resolved secret values; it returns `secret_ref` names and whether each is set (`true/false`).

## 4. Canonical representation (`CanonicalProduct`, owner C for validation)
A connector yields `CanonicalProduct` records (and, for stock or cost runs, `StockObservation` and `CostObservation` records). Field list: see contract.ts. Key rules:

- **Identity fields:** `supplier_id`, `external_product_id` (required, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`); each variant has `external_variant_id` (required, same pattern), optional `sku` (catalogue SKU pattern), optional `gtin` (8, 12, 13 or 14 digits with a valid GS1 check digit; invalid ones are dropped with a warning and kept in `raw_identifiers`, never used for matching), optional `mpn` and `brand`.
- **Content:** per locale (`de-DE`, `nl-NL`; other locales are kept in provenance but not mapped), `title`, `subtitle`, `description`, plus `category_ref` (supplier's own category string) and `attributes`.
- **Attributes:** a list of `{ key, value, unit?, original }` where `key` is from a fixed vocabulary (`size`, `colour`, `material`, `weight`, `length`, `width`, `height`, `model`, `manufacturer`, `spec:<slug>`), units normalised (`g`, `mm`, `ml`), and `original` always keeps the supplier's text.
- **Money:** `Money = { currency: ISO 4217 upper case, amount_minor: integer string (no floats) }`. Supplier cost and recommended retail price are separate fields. The source amount text is kept in provenance.
- **Stock:** `StockState` is one of `in_stock`, `out_of_stock`, `backordered`, `preorder`, `discontinued`, `unknown`; `quantity` is an integer ≥ 0 or absent. Missing stock is `unknown`, never "unlimited".
- **Images:** URLs only, validated against the existing image allow-list rules of catalogue-import.md section 3 (https, `CATALOGUE_IMAGE_HOSTS`, extension). Nothing is downloaded (section 10).
- **Timing and provenance:** `source_updated_at` (the supplier's own record timestamp, if any), `source_sequence` (a supplier-provided monotonic sequence or version, if any), `observed_at` (when the connector read it), `run_id`, and `provenance` per field group (`FieldProvenance`: supplier, external record ID, source path or column, run ID, observed time, source timestamp, validation status `valid | normalised | rejected`).
- **Strict validation:** unknown or malformed fields make the record **quarantined** (`QuarantinedRecord` with codes and paths, stored in the run report), never silently accepted or "repaired" by guessing. Text normalisation (section 6.1) is not repair.

## 5. Connector contract (owner B)
`SupplierConnector` = a required core plus optional capability interfaces (contract.ts):

| Interface | Methods | Who implements |
|---|---|---|
| core | `type`, `capabilities()`, `validateConnection(ctx)` | all |
| `ProductSource` | `fetchProducts(ctx, cursor?) → Page<RawRecord>` | CSV, JSON, REST |
| `ProductUpdateSource` | `fetchProductUpdates(ctx, since: Checkpoint) → Page<RawRecord>` | REST (if the supplier supports `updated_since`) |
| `StockSource` | `fetchStock(ctx, cursor?) → Page<RawStock>` | any connector whose supplier has a stock feed |
| `PriceSource` | `fetchPrices(ctx, cursor?) → Page<RawCost>` | any connector whose supplier has a price feed |
| `MetadataSource` | `fetchProductMetadata(ctx, ids)` | optional |

- A connector translates the supplier's format into canonical candidates through a **mapper** (`RecordMapper`, generic and driven by `MappingConfig`; a supplier-specific adapter may provide its own mapper). The core pipeline sees only canonical candidates and never the raw format.
- Capabilities are checked before a run: a stock-only run on a supplier without `StockSource` fails with `capability_missing` before any request. A CSV connector does not implement REST methods, and a REST connector has no file assumptions.
- `Page<T> = { items, next_cursor?, checkpoint? }`. Pagination types for REST: `page` (page number), `offset`, `cursor` (opaque token from a response field), `link` (next URL from the response, same host only). Max pages per run (`max_pages`, default 1,000) and max items (`max_items`, default 50,000) stop runaway pagination with `pagination_limit`.
- **Errors** are `ConnectorError { code, retryable, status?, retry_after_s? }` with codes `auth_failed`, `auth_secret_missing`, `rate_limited`, `timeout`, `unavailable` (5xx, connection refused, DNS), `invalid_response` (not parseable or wrong shape), `too_large`, `host_not_allowed`, `redirect_blocked`, `pagination_limit`, `capability_missing`, `parse_error`, `config_invalid`. Messages are short and never include secrets, full URLs with query strings, response bodies or stack traces.
- **Context** (`ConnectorContext`): supplier config, a secrets resolver (`resolveSecret(ref)`), an HTTP client (section 5.1), a logger that accepts codes and counts only, an `AbortSignal`, and `now()` for tests.

### 5.1 Safe HTTP client (`src/lib/supplier/http/`, owner B)
Used by REST and `https` feeds; no other outbound HTTP in the pipeline.
- https only; host must be in `SUPPLIER_API_HOSTS` (REST) or `SUPPLIER_FEED_HOSTS` (feeds). The resolved IP must not be private, loopback, link-local, CGNAT, multicast or metadata (169.254.169.254, fd00::/8 etc.), checked after DNS resolution and pinned for the request (no DNS rebinding). Exception for tests only: `http://127.0.0.1:<port>` when `NODE_ENV=test` and `SUPPLIER_TEST_ALLOW_LOCALHOST=1`.
- Redirects are not followed except to the same host and scheme, at most 3; otherwise `redirect_blocked`.
- Timeouts: connect 5 s, total 30 s per request (configurable down, not up beyond 120 s). Response size limit 10 MB per request (feeds: 5 MB, the catalogue file limit), streamed and cut off with `too_large`.
- Retries: only for `timeout`, `unavailable` and `rate_limited`; exponential backoff with full jitter, base 1 s, max 3 retries per request, honours `Retry-After` up to 300 s; never retries `auth_failed`, `invalid_response` or 4xx other than 429.
- Client-side rate limit per supplier from `rate_limit` (token bucket in process; one run per supplier and domain at a time, section 8.3, so in-process is enough).
- Response validation: JSON parsed with size and depth limits (depth ≤ 32); content type checked.
- Never logs headers, query strings or bodies.

### 5.2 First connectors
1. `csv_feed`: RFC 4180, UTF-8 (BOM allowed), header row required, column mapping from `MappingConfig`; reuses the catalogue CSV parser where it fits. File up to 5 MB, 50,000 rows.
2. `json_feed`: a JSON document with a configured items path (for example `$.products`); 5 MB.
3. `rest_api`: generic, configured by `MappingConfig` plus `rest: { base_url, products_path, stock_path?, prices_path?, updates_path?, pagination, items_path, updated_since_param? }`. Example adapter: `src/lib/supplier/connectors/examples/` with a synthetic supplier and its controlled test server (`integration-tests/fixtures/supplier-server.ts`).

Reserved `MappingConfig.fields` keys (v1.1, CEO decision for AG-004-03): `@items`, `@stock_items`, `@price_items` (JSON path of the record list in a JSON or REST document), `@generated_at` (feed generation time, used by `ordering: "feed_timestamp"`), `@variants` (path of the variant list inside a record) and `@list_separator` (CSV multi-value separator). Any other key starting with `@` is `config_invalid`. A mapper never hands raw supplier values to a domain service: without normalisation hooks it returns `pipeline_not_wired`, and the orchestrator rejects any record still marked `raw_unnormalised` (review AG8-30).

No real supplier is connected without owner approval (Part 16).

## 6. Normalisation (owner C, pure functions)
### 6.1 Text
Unicode NFC; invalid UTF-8 or lone surrogates → record quarantined with `invalid_encoding` (no guessing of encodings); control characters removed except newlines in descriptions; whitespace collapsed (single spaces, at most one blank line); HTML: tags stripped to plain text with block tags turned into newlines, entities decoded, `<script>`/`<style>` content removed entirely (no HTML is ever stored as HTML); length limits from catalogue-import.md section 3 (title 200, subtitle 200, description 5,000): longer text is cut at a word boundary with warning `truncated` and the original length recorded; empty after normalisation = absent. Nothing is invented, translated or summarised.

### 6.2 Attributes
Fixed key vocabulary (section 4); synonyms map (configurable per supplier in `MappingConfig.attribute_keys`) to keys; units converted to `g`, `mm`, `ml` with integer or 3-decimal string values (no floats in stored values); unknown keys become `spec:<slug>`; the original string is always kept.

### 6.3 Money
- Currency: ISO 4217 code from a fixed list (start: `EUR`, plus any code in the supplier's `currencies`); unknown → `invalid_currency`.
- Amount parsing: decimal strings with `.` or `,` decimal separator as configured per supplier (`MappingConfig.decimal_separator`), thousands separators only when configured; no exponent notation; at most the currency's minor digits (EUR 2); result is an integer count of minor units as a string or `bigint`. JS `number` is never used for amounts.
- Zero or negative cost → `invalid_amount`; upper bound 10,000,000.00 per unit → `invalid_amount`.
- Supplier cost, recommended retail price and storefront selling price are three different things. RRP is stored for information only and is never used as a selling price. No currency conversion and no exchange rates (if ever needed: approved source plus auditable rate timestamp, new owner decision).
- Whether a supplier cost includes VAT is a supplier setting (`cost_includes_vat`), recorded with each observation; no VAT is computed.

### 6.4 Stock
Supplier values map to `StockState` through `MappingConfig.stock_states` (for example `"auf Lager" → in_stock`); a quantity must be an integer 0..1,000,000 (otherwise `invalid_quantity`, the observation is rejected, the previous stock is kept); `quantity > 0` with state `out_of_stock` → `conflicting_stock` (rejected); missing state and missing quantity → `unknown`.

## 7. Identity, provenance and mapping (owner C)
### 7.1 Identity
Module `supplier_catalogue`, model `supplier_product_link`: one row per (`supplier_id`, `external_product_id`), unique; fields `product_id` (Medusa, once created), `variants` (list of `{ external_variant_id, variant_id?, sku?, gtin? }`), `content_hash` (hash of the normalised canonical record, for no-op detection), `provenance` (per field group, section 4), `last_run_id`, `last_seen_at`, `source_updated_at`, `quarantine` (latest quarantine codes or null).

Rules, in order:
1. **Same supplier, same external product ID** = the same product (the link row). This is the only identity that leads to an update.
2. The Medusa product is the one with `external_id = "sup-<supplier>:<external_product_id>"` (existing catalogue rule, with the reserved supplier source namespace from section 2). The importer never touches products owned by another source, seed or admin products.
3. **Variants** within a product are identified by `external_variant_id`; a SKU or GTIN change on the same external variant is an update (needs `confirm_updates` as in catalogue-import.md); the same SKU on two different external variants in one feed is `duplicate_sku` (both quarantined); a SKU that already belongs to a product of another source is a `conflict` (existing catalogue rule).
4. **Duplicates in one feed:** two records with the same external product ID → the later is quarantined `duplicate_external_id` (deterministic: first wins, by feed order).
5. **Across suppliers:** records from different suppliers with the same valid GTIN, or same brand + MPN, create a `supplier_match_candidate` row (`kind: same_gtin | same_brand_mpn`, both link IDs, `status: proposed`). Similar titles alone create nothing. Candidates are never merged automatically; an operator can mark one `confirmed_same`, `different` or `ignored`, which only records the decision (merging catalogues is a later, owner-approved feature).
6. Different variants of one product (same supplier product, different external variant IDs) stay variants; similar-but-different products stay separate products; duplicate supplier records are quarantined.

### 7.2 Mapping into the catalogue
C maps a batch of normalised `CanonicalProduct` records to the existing `autocommerce.catalogue.v1` feed and runs it through the existing catalogue import (`runImport`), so parse, validation, ownership, locks, planning, confirmation, publish-last and reports stay one implementation. Required extensions of catalogue-import (C owns them, documented as catalogue-import.md v1.4):
- **Prices optional for supplier sources:** a supplier-mapped variant may come without a selling price. It is created **without** an EUR price, the product stays draft, and publishing requires an EUR selling price set by an operator (planner rule `publish_requires_price`). Supplier cost never becomes a selling price.
- **Stock optional:** catalogue runs from suppliers leave stock to the stock domain (section 8). A new variant without stock data gets inventory level 0 (never unlimited); `manage_inventory` stays true, `allow_backorder` false.
- **Content locale:** if a supplier delivers only one locale, the German base content is required for create (as today); a record without `de-DE` content is quarantined `missing_base_locale`. Dutch content is required only for publishing (as today). No machine translation.
- **Run linkage:** the catalogue import report ID is stored on the sync run and on the link rows (provenance `run_id`).
- **Publishing stays manual:** supplier catalogue runs never pass the publish flag automatically.

## 8. Stock synchronisation (owner D)
Module `supplier_offer`, model `supplier_offer`: one row per (`supplier_id`, `external_variant_id`), with `variant_id` (from the link), stock state, quantity, `stock_source_updated_at`, `stock_source_sequence`, `stock_observed_at`, `stock_run_id`, plus the cost fields of section 9.

- **Stock-only update:** touches only Medusa inventory levels of variants owned by the supplier's source (found through `supplier_product_link`), at the configured import stock location, through `updateInventoryLevelsWorkflow` / `createInventoryLevelsWorkflow`. Never titles, descriptions, translations, images, selling prices, publication or protected fields.
- **Medusa level from state:** `in_stock` with quantity → that quantity; `in_stock` without quantity → treated as `unknown` (no invented number); `out_of_stock`, `discontinued` → 0; `backordered`, `preorder` → 0 (backorders stay off; state kept on the offer); `unknown` → **no change** to an existing level, 0 for a variant that never had one.
- **Ordering (7.3):** an observation is applied only if it is newer than the stored one: by `source_sequence` when the supplier provides one; else by `source_updated_at`; else (`ordering: "feed_timestamp"`) by the feed's own generation time; else (`ordering: "arrival"`, documented as the weakest mode) by run start time, and then a run older than the newest applied run for that supplier and domain is rejected as `stale_run`. Equal = idempotent no-op. Older = `stale_update`, recorded and not applied.
- **Staleness with `unknown` (v1.2, D1):** each offer stores the newest *state* evidence and the newest *level* evidence separately (an `unknown` observation can advance the state without carrying level evidence). An observation is stale, and not applied, only if it is older than **both**; this keeps the final level independent of arrival order (property-tested). For `feed_timestamp` and `arrival` ordering the orchestrator passes `feed_generated_at` and `run_started_at` in the `StockSync`/`CostSync` options (contract.ts, D2).
- **Modes:** `incremental` (apply what is in the feed, keep the rest), `full_reconciliation` (only for suppliers whose `capabilities.stock_full_snapshot` is true: offers absent from a **complete** snapshot become `unknown`, not 0; a variant goes to 0 only on explicit `out_of_stock`/`discontinued`).
- **Safety table:** supplier outage, missing feed, auth failure → run `failed`, no stock change; partial feed (run stopped mid-way) → applied items stay applied (each is independently correct), run `partial`, checkpoint allows resume; empty feed → run `failed` with `empty_feed` unless the supplier declares that empty is valid (never sets everything to 0); stale feed (no new data for longer than `stock_max_age_minutes`, default 1,440) → offers flagged `stale`, alert in the run report and quality score, **level unchanged**; invalid quantity → observation rejected; discontinued → 0; conflicting suppliers → cannot happen on one variant (one owner source per product); for products from different suppliers that are match candidates, each keeps its own stock.
- **Derived results (v1.2, D3):** full reconciliation (`absent_from_snapshot`) and cost snapshots (`cost_missing`) return `ApplyResult`s that have no input observation. The run report counts them as derived results, separate from fetched, accepted, rejected and skipped records. An offer is marked absent (`unknown` stock or `cost_missing`) only if its stored ordering key (sequence, source timestamp, feed time or run start, per section 7.3) is older than the snapshot's; a snapshot processed after a newer incremental update never overrides that update (review AG8-20).
- **Mass-zero guard (B130-08, `stock_mass_zero`):** one apply call that would set more than `stock_mass_zero_threshold_bp` (per supplier, default 8,000 bp = 80 %, strictly more) of the supplier's SKUs stored as in stock (`in_stock`, quantity > 0) to a zero level, and at least `stock_mass_zero_min_skus` of them (default 10; smaller catalogues are never held), writes nothing: every observation returns `pending_review` / `stock_mass_zero`, the last known stock stays, and a hold (`supplier_stock_hold`, alert, counts and a SHA-256 fingerprint of the zeroed SKU set only, no feed and no personal data) is opened with the warn log `supplier_stock_mass_zero_held`. The same zeroing set applies only after an admin acknowledges the hold (`POST /admin/ac/suppliers/stock-holds/:id`, then the next sync), which closes it `applied_after_ack`; a later run repeating the same set stays held (decision 13 Dec, IR-W2-130 M1: a supplier outage often repeats its zeros). A different zeroing set supersedes the hold; a later complete snapshot that is not a mass zero closes it `superseded`. One active hold per supplier (partial unique index). The orchestrator collects every page of a stock run and applies it once, so the guard sees the whole run (IR-W2-130 H1). `applied_repeat_feed` remains a stored value for rows written before that decision.
- **Never** sets stock to 0 because a feed failed, never increases stock without a valid supplier observation.

## 9. Supplier cost synchronisation (owner D)
Fields on `supplier_offer`: `cost_currency`, `cost_amount_minor`, `cost_includes_vat`, `cost_source_updated_at`, `cost_observed_at`, `cost_run_id`, `previous_cost_amount_minor`, `previous_cost_currency`, `cost_status` (`valid`, `invalid`, `missing`, `stale`), `rrp_currency`, `rrp_amount_minor`.

- **Selling prices are never written** by the pipeline. The Medusa price set is untouched by cost runs; a test proves it.
- **History** (`supplier_cost_history`): a row only when the cost or currency **changes** (not per observation), with old and new value, change in basis points (integer), source timestamp, run ID. Repeated identical observations update only `cost_observed_at`. Retention: keep every change row (they explain pricing decisions); a later prompt may aggregate rows older than 24 months into monthly min/max/last. Nothing is deleted in PROMPT-004.
- **Alerts** (`supplier_price_alert`, status `open | acknowledged`): `cost_increase`, `cost_decrease`, `cost_change_over_threshold` (threshold per supplier `price_alert_threshold_bp`, default 1,000 bp = 10 %), `currency_changed`, `cost_missing` (a full price snapshot no longer contains the item), `cost_invalid`, `cost_stale` (older than `cost_max_age_minutes`, default 10,080). A suspicious change (over the threshold or currency change) is stored as the **pending** cost on the alert and does not replace the current cost until an operator acknowledges it (`accept` or `reject`) through the admin API.
- Proposed selling prices: not in PROMPT-004 (no margin rules exist; any future rule needs owner approval).

## 10. Images
No downloads in PROMPT-004. Supplier image URLs pass the existing allow-list (https, `CATALOGUE_IMAGE_HOSTS`, extension, no credentials or query) and are stored as references, as today (R-030 stays open). A safe ingestion path (fetch through the safe HTTP client, MIME sniffing, size and pixel limits, re-encode, isolated storage, no public rendering before a security review) is a documented future requirement in the final report.

## 11. Orchestration (owner E)
Module `supplier_sync`: `supplier_sync_run`, `supplier_sync_checkpoint`, `supplier_sync_event`, `product_quality_score`.

- **Run types** (`RunType`): `manual`, `scheduled` are triggers; the run **kind** is one of `full_import`, `incremental`, `stock_only`, `price_only`, `validation_only`, `recovery`. Each run belongs to one domain: `catalogue` (full_import, incremental), `stock` (stock_only), `cost` (price_only); `validation_only` fetches and validates without any write (no lock needed beyond its own domain lock, so it cannot run beside a writer of the same domain); `recovery` resumes the last `partial`/`failed` run of a domain from its checkpoint.
- **Run record:** `id` (`ssrun_…`), `supplier_id`, `domain`, `kind`, `trigger`, `status` (`queued`, `running`, `succeeded`, `partial`, `failed`, `cancelled`), `started_at`, `finished_at`, `checkpoint_in`, `checkpoint_out`, `attempt` (retry count), `error_summary` (codes and counts only), `counts` (fetched, valid, quarantined, applied, unchanged, stale, failed), `source_meta` (feed hash, page count, supplier-declared generation time), `catalogue_import_run_id` (catalogue domain).
- **Status rule:** `succeeded` only if every fetched record was either applied, unchanged or deliberately rejected by validation **and** the fetch completed. Any fetch error or apply failure → `partial` (some applied) or `failed` (none). A run with quarantined records is `succeeded` with `counts.quarantined > 0` only if the quarantine share is under `quarantine_fail_ratio` (default 0.2); otherwise `partial`.
- **Locks:** Medusa Locking Module (Redis provider when `REDIS_URL` is set), key `supplier-sync:<supplier>:<domain>`, lease 300 s renewed per page; the catalogue domain also takes the existing `catalogue-import:<source>` lock through `runImport`. Different suppliers and different domains run in parallel. A crashed process loses the lease after at most 300 s; a run left `running` with no lock is marked `failed` (`abandoned`) by the next scheduler tick.
- **Checkpoints:** stored per (supplier, domain) after each fully applied page: `{ cursor?, since?, sequence?, run_id }`. Recovery resumes from the last stored checkpoint; incremental runs start from the last successful checkpoint.
- **Scheduler:** one Medusa scheduled job (`src/jobs/supplier-sync-scheduler.ts`, every 5 minutes) that starts due runs: supplier `active` or `failing`, domain has a `schedule`, last attempt older than `every_minutes` × backoff factor. Backoff after consecutive failures: ×2 per failure, capped at ×16 and at 7 days; `failing` status after 3 consecutive failed runs, back to `active` after one success. Paused, configured and disabled suppliers are skipped. At most 2 scheduled runs start per tick.
- **Execution:** in the backend process (the job or the admin route calls the orchestrator), no new queue system. Admin and CLI manual runs answer with the run ID and the final report when they finish (runs are bounded by the limits in section 5).

## 12. Reliability metrics and data quality (owner E)
- **Events:** `supplier_sync_event` rows written by the orchestrator only from what happened: `run_succeeded`, `run_partial`, `run_failed`, `auth_failed`, `rate_limited`, `timeout`, `unavailable`, `invalid_response`, `stale_feed`, with run ID and time. Metrics are computed from runs and events over a window (default 30 days): success rate, failure rate, mean duration, last success, feed freshness, invalid (quarantine) rate, missing-field rate (from validation counts), stock and cost update success rates, auth failures, rate-limit failures, timeouts. No invented scores: with no runs, metrics are `null` ("no data"), not 0 or 100.
- **Product data quality score** (`src/lib/supplier/quality/`, pure): 0..100 integer from fixed, versioned rules (`QUALITY_RULES_VERSION`), each rule with a weight and a pass/partial/fail result and reason: identifiers valid (SKU, GTIN check digit), variants valid, cost valid and fresh, currency valid, stock known and fresh, at least one image, description length, attribute completeness, DE and NL content present, supplier success rate (from metrics; `null` metrics give "no data", weight redistributed and shown). Stored per product link with components and rules version. The score says nothing about profitability or demand, never publishes, unpublishes or reorders anything, and is read-only.
- **AI preparation:** a read-only admin endpoint and CLI export (`GET /admin/ac/suppliers/research-export`) gives per linked product: supplier, identifiers, category, brand, attributes, current cost and history summary, stock state and freshness, quality score and components, supplier reliability, provenance. JSON only, no customer data. Nothing calls an AI model.

## 13. Administration (owner E)
All under `/admin/ac/suppliers` (Medusa admin auth, session or bearer; never `/store`), rate-limited with the shared limiter (`rateLimit`, limiter `supplier_admin_ip`, default 60 per window, fail closed):

| Route | Use |
|---|---|
| `GET/POST /admin/ac/suppliers`, `GET/POST /admin/ac/suppliers/:id` | list, register, read, edit (strict schema; secrets only as `*_ref` names) |
| `POST /admin/ac/suppliers/:id/status` | `{ status: active | paused | disabled }` |
| `POST /admin/ac/suppliers/:id/validate` | connection check (no data written) |
| `POST /admin/ac/suppliers/:id/sync` | `{ kind, content? (upload feeds), confirm_updates? }`; 409 `sync_in_progress` when the lock is held |
| `GET /admin/ac/suppliers/:id/runs`, `GET /admin/ac/suppliers/runs/:run_id` | history and run report, failures included |
| `GET /admin/ac/suppliers/:id/metrics` | reliability metrics |
| `GET /admin/ac/suppliers/quality`, `GET /admin/ac/suppliers/products/:link_id` | quality report; provenance of one linked product |
| `GET /admin/ac/suppliers/price-alerts`, `POST /admin/ac/suppliers/price-alerts/:id` | review cost changes (`accept` / `reject`) |
| `GET /admin/ac/suppliers/stock-holds[?status&supplier_id]`, `POST /admin/ac/suppliers/stock-holds/:id` | review held stock feeds (`{ decision: "acknowledge" }`, signed-in admin user only; writes no stock) |
| `GET/POST /admin/ac/suppliers/match-candidates[/:id]` | review possible same-product matches (record a decision only) |

CLI: `pnpm --filter @autocommerce/backend supplier:sync <supplier> <kind> [file=<path>] [confirm-updates]` (`medusa exec`, plain-word options). No admin UI is required in PROMPT-004.

## 14. Configuration (all optional, in `apps/backend/.env.example`, values empty)
`SUPPLIER_FEED_DIR`, `SUPPLIER_FEED_HOSTS`, `SUPPLIER_API_HOSTS`, `SUPPLIER_TEST_ALLOW_LOCALHOST` (tests only), `SUPPLIER_ADMIN_RATE_LIMIT`, plus each supplier's `SUPPLIER_*` secret variables named in its `auth`.

## 15. Tests (each owner tests its layer; E owns the end-to-end path)
Unit: connectors (valid/malformed CSV and JSON, REST success, auth failure, pagination of every type, 429 with Retry-After, timeout, invalid and empty response, outage, partial feed, SSRF host and IP checks, redirects, size limits), normalisation and identity (property-based, section 16), stock ordering and safety table, cost history and alerts, orchestrator status rules, lock contention, backoff, quality rules. Integration (real Postgres and Redis, the controlled supplier server): supplier input → connector → canonical → validation → normalisation → mapping → Medusa catalogue → stock/cost update → run report; repeated identical run is a no-op; stock-only run leaves content, translations, images and selling prices byte-identical; cost run leaves the Medusa price set unchanged; out-of-order updates; concurrent runs (one gets `sync_in_progress`); process interruption and recovery from checkpoint; paused supplier not scheduled; reactivation; admin routes 401 without auth and with a publishable key; no route under `/store`. All existing suites stay green.

## 16. Property-based tests
Library: `fast-check` (MIT, maintained, no runtime dependency; dev dependency only). Invariants: amount parsing round-trips and never yields floats or negatives; equal inputs normalise to equal outputs and normalisation is idempotent (`n(n(x)) = n(x)`); text normalisation never grows text beyond limits and never keeps control characters or tags; GTIN validation agrees with an independent check-digit implementation; identity: two records are linked only if supplier and external ID match; applying the same observation set in any order yields the same final stock and cost (order-independence given sequences or timestamps); applying a batch twice equals applying it once (idempotency); a stale observation never changes state.

## Change log
- 2026-11-27 CEO: v1.0 for PROMPT-004 workstreams.
- 2026-11-29 programme CEO: v1.1, reserved `@` mapping keys (section 5.2); PROMPT-004 is now stage 1 of the PROMPT-004..008 programme ([product-lifecycle.md](product-lifecycle.md)).
- 2026-12-01 programme CEO: v1.2, D1 staleness with unknown (section 8), D2 `feed_generated_at`/`run_started_at` options (contract.ts), D3 derived results (section 8); AG8-20 snapshot ordering, AG8-30 no raw values past the mapper, AG8-31/AG8-32 secret refs bound to the supplier (`SUPPLIER_<ID>__<NAME>`).
- 2026-12-01 programme CEO: v1.3, security review M4: supplier catalogue source ID is `sup-<supplier id>` (reserved prefix rejected for operator imports), supplier IDs at most 36 characters.
- 2026-12-12 B130-08: stock mass-zero guard (section 8), stock-hold admin routes (section 13).
