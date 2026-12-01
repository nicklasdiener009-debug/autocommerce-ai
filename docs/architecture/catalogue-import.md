# Catalogue import: contract (PROMPT-003 workstream B)

Status: authoritative (CEO approved 2026-11-27 with three additions, folded in as v1.1; v1.4 supplier profile per supplier-pipeline.md 7.2, pending CEO review on the AG-004-04 PR)
Owner: CEO

The contract for the first controlled catalogue ingestion workflow (checklist P1-01, B1-01..B8-01). It builds on the catalogue contract in [first-shopping-journey.md](first-shopping-journey.md) section 3 and changes none of its rules. A workstream that finds this contract wrong stops and records why; the CEO changes this file.

## 1. Principles
1. Medusa's own product model is the only catalogue store: products, options, variants, price sets, inventory items and levels, sales channels, product categories and the Translation Module. No parallel product database. The one new table (`catalogue_import_run`) holds import reports only.
2. Writes go through standard Medusa workflows (`createProductsWorkflow`, `updateProductsWorkflow`, `createProductVariantsWorkflow`, `updateProductVariantsWorkflow`, `createProductCategoriesWorkflow`, `createInventoryLevelsWorkflow`, `updateInventoryLevelsWorkflow`) and the Translation Module service, the same calls the demo seed uses.
3. Preview (dry run) is the default. Nothing is written without an explicit apply. Imports never publish silently, never overwrite content silently and never delete anything: products, variants, images or prices absent from a feed stay as they are.
4. One feed belongs to one source. An import manages only products it created for that source; every other product is read-only to it.
5. Repeating an identical import changes nothing (no-op) and reports every product as `unchanged`.

Why not Medusa's built-in product CSV import (`importProductsWorkflow`): it has no per-locale content (Translation Module), no per-source ownership, no image host allow-list, no stock levels and no publish or overwrite guard. We reuse its building blocks (the workflows above), not its file format.

## 2. Entry points (non-public)
| Entry | Use |
|---|---|
| CLI: `pnpm --filter @autocommerce/backend catalogue:import <file> [apply] [confirm-updates] [publish] [report-out=<path>]` (a `medusa exec` script) | Operators and CI. Preview unless `apply`. Plain-word options because `medusa exec` rejects `--flags`. |
| `POST /admin/ac/catalogue-import` body `{ format, content, apply?, confirm_updates?, publish?, filename? }` | Admin users only (Medusa admin authentication, session or bearer; never under `/store`). Answers the report. |
| `GET /admin/ac/catalogue-import/runs` and `/runs/:id` | Stored reports. |

The admin routes use the shared Redis rate limiter from AG-003-04 (`rateLimit` in `src/lib/rate-limit`): limiter `catalogue_import_ip`, per client IP, `CATALOGUE_IMPORT_RATE_LIMIT` requests (default 30) per `RATE_LIMIT_WINDOW_SECONDS`, fail closed when Redis is down; over the limit the answer is `429 rate_limited` with `Retry-After`.

## 3. Canonical JSON format (`autocommerce.catalogue.v1`)
```json
{
  "format": "autocommerce.catalogue.v1",
  "source": { "id": "demo-supplier", "name": "Synthetic demo supplier" },
  "products": [
    {
      "external_id": "P-1001",
      "handle": "imp-demo-supplier-p-1001",
      "status": "draft",
      "category": "kitchen",
      "images": ["/demo/mug.svg"],
      "content": {
        "de-DE": { "title": "…", "subtitle": "…", "description": "…" },
        "nl-NL": { "title": "…", "subtitle": "…", "description": "…" }
      },
      "options": [
        { "title": { "de-DE": "Größe", "nl-NL": "Maat" },
          "values": [ { "de-DE": "S", "nl-NL": "S" }, { "de-DE": "M", "nl-NL": "M" } ] }
      ],
      "variants": [
        {
          "external_id": "P-1001-S",
          "sku": "IMP-P1001-S",
          "title": { "de-DE": "S", "nl-NL": "S" },
          "options": { "Größe": "S" },
          "prices": [ { "currency": "eur", "amount": "12.95" } ],
          "stock": 10
        }
      ]
    }
  ]
}
```

| Field | Rule |
|---|---|
| `source.id` | Required, `^[a-z0-9][a-z0-9-]{1,39}$`. Identifies the feed owner. |
| `source.name` | Optional, up to 120 characters. Report only. |
| `products[].external_id` | Required, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`, unique within the feed. |
| `handle` | Optional, `^[a-z0-9]+(-[a-z0-9]+)*$`, up to 100. Default `imp-<source>-<external_id slug>`. Set on create only; never changed afterwards. |
| `status` | Optional, `draft` or `published`. Missing: `draft` on create, and the current status is kept on update (a missing status never unpublishes). `published` takes effect only with the publish flag; an explicit `draft` unpublishes a live product only with `confirm_updates` (section 6). |
| `category` | Optional category handle (same pattern as handle). Created if missing (name = handle, active, not internal). |
| `images` | 1 to 10. Either a site-relative storefront path `^/demo/[A-Za-z0-9._-]+\.svg$`, or `https://` on a host in `CATALOGUE_IMAGE_HOSTS` with extension `.jpg`, `.jpeg`, `.png`, `.webp` or `.avif`. No query strings or credentials in the URL. The first image is the thumbnail. URLs are stored only; nothing is downloaded. |
| `content` | `de-DE` required (German is the base content, as in the seed). `nl-NL` required when the product is to be published. `title` 1 to 200, `subtitle` up to 200, `description` 1 to 5,000 characters. No other locales. |
| `options` | 1 to 3 options; each with `de-DE` and `nl-NL` titles and 1 to 50 values, unique by `de-DE` label. |
| `variants` | 1 to 100. `external_id` as for products, unique within the product. `sku` `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, unique within the feed and across the catalogue. `options` names every option by its `de-DE` title with one of its `de-DE` values; option combinations are unique. |
| `prices` | Exactly one entry with `currency` `eur` (the only configured market currency); `amount` a decimal string `^\d{1,6}(\.\d{1,2})?$`, greater than 0, at most 100000. Prices include VAT, as every price in the demo store (D-021). |
| `stock` | Integer 0 to 1,000,000: stocked quantity at the configured stock location. Availability follows from it (0 shows unavailable). |

Limits: file up to 5 MB, up to 1,000 products and 5,000 variants per file, UTF-8 only. Unknown fields are errors (strict schema), so typos do not pass silently.

## 4. Canonical CSV format
One row per variant, UTF-8, comma separated, RFC 4180 quoting, header row required, exact column names below (order free, unknown columns are errors). Product columns repeat on every row of a product and must be identical; rows of one product need not be adjacent.

`source_id, external_product_id, handle, status, category, images, title_de, subtitle_de, description_de, title_nl, subtitle_nl, description_nl, external_variant_id, sku, variant_title_de, variant_title_nl, option1_name_de, option1_name_nl, option1_value_de, option1_value_nl, option2_…, option3_…, currency, price, stock`

- `images` is a `|`-separated list. Empty `subtitle_*`, `handle`, `category`, option 2 and option 3 columns mean "not set".
- `source_id` must be the same on every row.
- The parser builds the canonical JSON from the rows and then runs exactly the same validation, so both formats have one rule set.
- Any CSV the system writes (the report export) neutralises formula injection: a cell starting with `=`, `+`, `-`, `@`, tab or carriage return gets a leading `'`.

## 5. Mapping to Medusa
| Feed | Medusa |
|---|---|
| `source.id` + `external_id` | `product.external_id = "<source>:<external_id>"` (the ownership key) and `product.metadata.ac_import = { source, external_id }` |
| `handle` | `product.handle` (create only) |
| `content["de-DE"]` | `product.title`, `subtitle`, `description` (base content) |
| `content[locale]` | Translation Module rows for `product` (`title`, `subtitle`, `description`), locale codes `nl-NL` and `de-DE`, as the storefront reads them today via `x-medusa-locale` |
| `options` | `product.options` (titles and values in German), translations for `product_option` (`title`) and `product_option_value` (`value`) |
| `variants[].external_id` | `variant.metadata.ac_external_id` |
| `variants[].sku`, `title` | `variant.sku`, `variant.title` (German) + `product_variant` translation |
| `prices` | The variant price set: one `eur` price. Other prices on the variant are kept. |
| `stock` | Inventory level at the configured stock location; `manage_inventory = true`, `allow_backorder = false` |
| `images` | `product.images` and `product.thumbnail` (first image) |
| `category` | `product.categories` (one category) |
| (fixed) | Sales channel `CATALOGUE_IMPORT_SALES_CHANNEL` (default `AutoCommerce Demo`), shipping profile `CATALOGUE_IMPORT_SHIPPING_PROFILE` (default `Demo shipping profile`), stock location `CATALOGUE_IMPORT_STOCK_LOCATION` (default `Demo warehouse (virtual)`). Missing ones stop the import before any write ("run the seed first"). |

Protected fields (a feed cannot set or change them): product and variant IDs, `handle` after create, sales channels, shipping profile, `is_giftcard`, `discountable`, metadata outside `ac_import` / `ac_external_id`, `manage_inventory`, `allow_backorder`, prices in other currencies or with price rules, and every product without `external_id` `<source>:…` (seed products, admin-made products, other sources).

Known limit (for the CEO): the storefront renders only `/demo/*.svg` images (`apps/storefront/lib/catalogue.ts`, contract section 3), so a product with only remote images is stored but not displayed until a storefront change allows the configured image hosts. That change is outside this workstream's allowed paths.

## 6. Workflow and confirmation rules
1. **Parse** CSV or JSON (format from the request or file extension). Malformed input gives one `parse_error` with a line number, never a stack trace or file path.
2. **Validate** each product independently: per-record errors `{ external_id, path, code, message }`. Feed-wide checks: duplicate product `external_id`, duplicate SKU, mixed `source_id`. An invalid product is skipped; valid ones continue.
3. **Lock and load state**: an apply takes the per-source lock `catalogue-import:<source>` (Medusa Locking Module: Redis provider when `REDIS_URL` is set, so it holds across backend instances; lease 300 s, renewed by the same owner before every product, so a crashed run cannot block forever and a long run keeps it). A second apply of the same source while the lock is held is refused with `import_in_progress` (API 409) and writes nothing; a locking-service failure gives `lock_unavailable` and writes nothing. If a renewal fails mid-run, the remaining products are not applied (`failed`, `lock_lost`) and the run is `partial`. Preview takes no lock. State is always loaded fresh, also on apply: the client never sends a plan, and a preview result is never applied. Loaded: products with `external_id` `<source>:…`, products with the feed's handles, variants with the feed's SKUs, translations, inventory levels.
4. **Plan** each valid product as one of:

| Action | When | Needs |
|---|---|---|
| `create` | No product with this external id | apply. Created as `draft` unless the feed says `published` and the publish flag is set. |
| `unchanged` | Every managed field equals the feed | nothing (no write) |
| `update_minor` | Only minor changes: stock levels, a missing translation row (repair after a partial run), a variant's external id stored for a SKU-matched variant | apply |
| `update` | Content, existing translations, images, category, prices, variant titles, SKUs, new variants or status differ | apply + `confirm_updates` |
| (status) | Publishing an existing draft is part of an `update` | `confirm_updates` + publish flag; without the publish flag the product stays draft (`publish_skipped`) and the rest follows the rules above. Finishing a publish that an earlier run of this import started and could not finish (marker `ac_import.pending_publish`) is a minor repair (publish flag only). Unpublishing needs an explicit `status: draft` and `confirm_updates`. |
| `conflict` | Handle or SKU belongs to a product this source does not own; option structure or a variant's option values changed (v1 does not change options); the variant has prices the import does not manage (other currencies or price rules) | never applied |
| `invalid` | Validation failed | never applied |

   A product whose `update` lacks `confirm_updates` is reported `needs_confirmation` and nothing of it is written. Each record has a `result`: preview `would_apply`, `needs_confirmation`, `blocked` or `no_change`; apply `applied`, `failed`, `needs_confirmation`, `blocked` or `no_change`. Existing variants absent from the feed are reported `not_in_feed` and kept.
   Potential duplicates: a new product whose German title equals an existing product's title is flagged `possible_duplicate` (warning, not a block).
5. **Preview** returns the plan with per-product field changes (old and new values for prices, status, titles; "changed" for long texts).
6. **Apply** each product separately, in feed order: product workflow (always as draft for a product not yet live), then variant prices and stock, then translations, and only then, if publishing, the status change to `published` as the last step. A product that fails before that step stays draft and is never shown half-written. A failure in one product is recorded (`failed`, sanitised message) and the import continues with the next product.
7. **Report** (section 7) is stored and returned.

Partial failure and recovery: a failed product's Medusa workflow rolls back its own steps; steps after it (translations, stock) are idempotent. Re-running the same file after a failure applies what is still missing and reports the rest `unchanged`. The run status is `completed`, `partial` (some products failed) or `failed` (nothing could start, for example missing stock location).

## 7. Report
Stored in `catalogue_import_run` (module `catalogue_import`) and returned by CLI and API:

```json
{ "id": "cimp_…", "source_id": "demo-supplier", "mode": "preview|apply",
  "status": "completed|partial|failed", "started_at": "…", "finished_at": "…",
  "file_sha256": "…", "flags": { "confirm_updates": false, "publish": false },
  "counts": { "products": 3, "create": 1, "unchanged": 1, "update": 0, "update_minor": 0,
              "needs_confirmation": 1, "conflict": 0, "invalid": 0, "failed": 0, "applied": 1 },
  "records": [ { "external_id": "P-1001", "action": "create", "result": "applied",
                 "product_id": "prod_…", "changes": [], "errors": [], "warnings": [] } ] }
```

The report holds catalogue data and operator flags only: no customer data, no secrets, no admin user details, no file contents beyond identifiers. Logs carry counts and run IDs only. The CLI prints a readable summary and can write the JSON with `report-out=<path>`; `GET …/runs/:id?format=csv` gives the per-record CSV (formula-neutralised).

## 8. Safety
- Admin authentication only; body limit 6 MB on the admin route; file limit 5 MB; strict schema; limits in section 3.
- Errors are codes and short messages; no stack traces, file system paths or database errors leave the API.
- No remote fetches: image URLs are validated against the allow-list and stored, never downloaded.
- Synthetic data only. Sample feeds: `apps/backend/src/scripts/catalogue-samples/`.
- Configuration (environment, all optional): `CATALOGUE_IMAGE_HOSTS` (comma-separated https image hosts; empty means only `/demo/*.svg`), `CATALOGUE_IMPORT_SALES_CHANNEL`, `CATALOGUE_IMPORT_SHIPPING_PROFILE`, `CATALOGUE_IMPORT_STOCK_LOCATION` (names; defaults in section 5), `CATALOGUE_IMPORT_RATE_LIMIT` (section 2). Listed in `apps/backend/.env.example`.

## 9. Tests
Unit (pure): CSV parser (quotes, newlines in quotes, BOM, malformed), CSV to canonical mapping, validation codes (missing fields, invalid price, invalid currency, invalid variants, duplicate external ids and SKUs, image allow-list), planner actions and confirmation rules, report CSV neutralisation.
Integration (real Postgres and Redis): concurrent applies of one source (one runs, the other gets `import_in_progress`, no duplicates), apply re-plans from fresh state, first import, repeated import is a no-op, updated import (stock only, then significant with and without confirmation), publish flag, conflict with a seed product, partial failure and recovery by re-running, admin routes answer 401 without authentication and with a publishable store key, no import route exists under `/store`, seed and storefront catalogue unaffected.

## 10. Supplier profile (v1.4)
Supplier catalogue runs (PROMPT-004, [supplier-pipeline.md](supplier-pipeline.md) section 7.2) reuse this importer through `runImport` with `profile: "supplier"`. The default profile `feed` (operator feeds, CLI and admin routes) is unchanged; no route or CLI option selects the supplier profile. Supplier records reach it only through the mapping layer (`src/lib/supplier/mapping/`, `SupplierCatalogueSync`), which turns validated canonical records into `autocommerce.catalogue.v1` products. Supplier runs use the reserved source ID `sup-<supplier id>` ([supplier-pipeline.md](supplier-pipeline.md) section 2, v1.3), derived in code and never taken from feed input, so supplier products have `external_id = "sup-<supplier id>:<external product id>"`. `validateFeed` refuses a `sup-` source ID in the feed profile (admin route and CLI) and any other source ID in the supplier profile, with the fatal code `config_invalid`; a supplier and an operator feed can never manage the same products.

| Rule | Feed profile | Supplier profile |
|---|---|---|
| Variant prices | exactly one EUR price | 0 or 1 EUR price; none means the variant is created without a price set entry |
| Variant stock | required | optional; a new variant gets a level of 0 at the import location, later stock comes only from stock sync (supplier-pipeline.md section 8) |
| Images, description, `nl-NL` labels | required as in section 3 | optional |
| `status` | `draft` or `published` | refused (`unknown_field`); the run is forced to `publish: false` |
| Absent prices, stock, images, category, subtitle, description, Dutch labels on update | proposed as changes (section 6) | not managed: whatever an operator set stays; translation rows carry only the fields the supplier sent, never `""` |
| SKU, content, option changes | confirmation rules of section 6 | the same rules |

Further rules:
- **`publish_requires_price`** (planner, every profile): a product is published only when every variant has an EUR selling price, either in the feed or already in Medusa. Otherwise it stays (or is created) `draft` with the warning `publish_requires_price`. Supplier cost never becomes a selling price: the mapping layer never writes `prices`. Known limit: publishing by hand in the Medusa admin is not checked by this rule.
- **`missing_base_locale`**: canonical validation quarantines a supplier record without `de-DE` content before the importer sees it. The importer itself still requires `de-DE` content in both profiles. No machine translation.
- **Run linkage**: `ImportRequest.sync_run_id` stores the supplier sync run ID (`ssrun_…`) in the report (`profile`, `sync_run_id`); the supplier link row stores the catalogue import run ID (`last_catalogue_import_run_id`). Large batches run in chunks (500 products, 4,000 variants or 4 MB), each its own catalogue import run, all listed in the sync result.
- **Mapping decisions** (`toFeedProduct`): external IDs and options map one to one; a variant without a supplier SKU gets the derived SKU `<supplier_id>-<external_variant_id>` (`:` becomes `_`; a hashed form when longer than 64 characters) and the warning `sku_derived`; variants that name no options get the one technical option `Variante` / `Variant`; `category_ref` maps only when it equals one of the supplier's configured category handles, otherwise warning `category_unmapped`; more than 50 variants is refused.
- **Identity and links** (module `supplier_catalogue`): links are written only on apply and only for `applied` or `no_change` records; a variant ID already linked to another product of the same supplier is quarantined `duplicate_external_id`; a GTIN change on a linked variant needs `confirm_updates`; the same GTIN or brand + MPN across suppliers only proposes a match candidate, nothing is merged. Supplier attributes are kept on the link row (duplicates kept with their originals), not written to Medusa products; any later mapping of attributes into Medusa must first merge or deduplicate repeated keys (for example `spec:*`, AG8-08). A match decision always records who decided (`decided_by` is required), and a pair proposed by two runs at once counts as already proposed.

Tests: `src/modules/catalogue-import/__tests__/supplier-profile.unit.spec.ts`, `src/lib/supplier/mapping/__tests__/mapping.unit.spec.ts`, `integration-tests/http/supplier-catalogue.spec.ts`.

## Change log
- 2026-11-27 AG-003-02: draft for CEO review.
- 2026-11-27 AG-003-02: v1.1 after CEO review: per-source apply lock, fresh re-plan on apply, auth tests; `update_minor` replaces `update_stock`; protected-price conflict; plain-word CLI options.
- 2026-11-27 AG-003-02: v1.2: admin routes wired to the shared rate limiter (AG-003-04), 429 test, `.env.example` variables.
- 2026-11-27 AG-003-02: v1.3 after code review AG-003-06: publish as the last step (AG7-02), missing status keeps the current one (AG7-04), lock renewal per product and `lock_unavailable` / `lock_lost` (AG7-06).
- 2026-12-01 AG-004-04: v1.4 supplier profile (section 10): optional prices, stock, images, description and Dutch labels for supplier runs; `publish_requires_price` for every profile; `missing_base_locale` at canonical validation; run linkage (`profile`, `sync_run_id`); feed profile unchanged.
- 2026-12-01 AG-004-04: v1.4 after review AG-004-08 round 3: omitted subtitle and description are not managed in the supplier profile (AG8-34); decider required on match decisions (AG8-35); concurrent proposals are idempotent (AG8-36); attribute deduplication before any Medusa mapping (AG8-08).
- 2026-12-01 AG-004-04: v1.4 security review M4: reserved supplier source namespace `sup-<supplier id>`, `config_invalid` for a `sup-` operator feed.
