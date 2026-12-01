# Supplier connectors: registry, safe HTTP client and writing a connector

Status: draft (AG-004-03, 2026-11-29), for CEO review
Owner: AG-004-03 (Backend: supplier registry and connectors)

How the connector layer of the [supplier pipeline contract](supplier-pipeline.md) (sections 3 and 5) is implemented, and how to add a supplier. The contract is the tie-breaker; shared types are in `apps/backend/src/lib/supplier/contract.ts`.

## 1. Where the code is

| Path                                                             | What                                                                                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `apps/backend/src/modules/supplier/`                             | Module `supplier`: model, strict zod schemas (`schema.ts`), pure rules (`registry.ts`), service, migration                   |
| `apps/backend/src/lib/supplier/http/`                            | Safe HTTP client, IP classification, JSON limits, per-supplier rate limiter                                                  |
| `apps/backend/src/lib/supplier/connectors/`                      | `connectorFor`, `csv_feed`, `json_feed`, `rest_api`, feed sources, `RecordMapper`, secret resolver, `createConnectorContext` |
| `apps/backend/src/lib/supplier/connectors/examples/acme-test.ts` | Example adapter for the synthetic supplier `acme-test`                                                                       |
| `apps/backend/integration-tests/fixtures/supplier-server.ts`     | Controlled local supplier server with failure modes                                                                          |
| `apps/backend/src/scripts/supplier-samples/`                     | Synthetic CSV and JSON feeds                                                                                                 |

Connectors never touch the database or the Medusa container, and supplier code imports nothing from Stripe, notifications, order access, store routes or the storefront.

## 2. Registry (module `supplier`)

Service methods: `createSupplier`, `getSupplier`, `listSuppliers({ status? })`, `updateSupplier`, `setStatus(id, status, actor)`, `recordSyncAttempt(id, domain, { attempted_at, succeeded, health })`, `secretStatus(config)`. Generated CRUD methods are named `*SupplierRecords` so these names stay free.

- Every write is validated by a strict schema: unknown fields are rejected at every level; `id`, `status`, `health` and sync times cannot be set through create or update.
- Secrets appear only as `*_ref` names bound to the supplier: `SUPPLIER_<ID>__<NAME>`, where `<ID>` is the supplier ID upper-cased with hyphens as underscores and `<NAME>` is upper-case letters and digits in words joined by single underscores, `^[A-Z0-9]+(_[A-Z0-9]+)*$` (contract v1.2, reviews AG8-31/AG8-32/AG8-33). Supplier IDs (`SUPPLIER_ID` in contract.ts) are 2 to 36 characters, so the catalogue source id `sup-<id>` fits in 40 (contract v1.3), and may not contain `--` or end with `-`, so no ID's prefix can capture another's refs. The binding is checked on every registry create and update and again when a secret is resolved. The pipeline's own variables (`SUPPLIER_FEED_DIR`, `SUPPLIER_FEED_HOSTS`, `SUPPLIER_API_HOSTS`, `SUPPLIER_TEST_ALLOW_LOCALHOST`, `SUPPLIER_ADMIN_RATE_LIMIT`) are never secrets. The registry rejects other names and the connector's secret resolver refuses them (`config_invalid`). URLs must be https without credentials, fragments or credential-like query parameters (`api_key`, `token`, `signature` and similar); `external_account_ref` that looks like a key is rejected.
- Cross-field rules: `mapping.rest` exactly for `rest_api` (whose `feed` is `{ kind: "upload" }`); `auth` only for `https` feeds and REST; `product_updates` only for REST; snapshot flags need their base capability; `metadata` is rejected until a connector implements it.
- Status changes: operators move `configured → active|disabled`, `active → paused|disabled`, `paused → active|disabled`, `failing → active|paused|disabled`, `disabled → active`; the orchestrator moves only `active ↔ failing`. Nothing returns to `configured`.
- `updateSupplier`, `setStatus` and `recordSyncAttempt` lock the row (`select … for update`), so concurrent writers for different domains never lose each other's changes. Sync times never move backwards.
- Rows read back are re-validated; a corrupt row is an error, not a guess.

## 3. Safe HTTP client (`createSafeHttpClient`)

The only outbound HTTP of the pipeline. Node built-ins only.

| Guarantee        | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Allow-list       | https on port 443; host exactly in `SUPPLIER_API_HOSTS` (REST) or `SUPPLIER_FEED_HOSTS` (feeds); no credentials in URLs                                                                                                                                                                                                                                                                                                                        |
| SSRF guard       | every DNS answer is checked; one private or reserved address fails the request (`host_not_allowed`). IPv4 special-purpose ranges (private, loopback, CGNAT, link-local and metadata `169.254.169.254`, test nets, multicast, reserved) are blocked; IPv6 allows only global unicast `2000::/3` minus Teredo, 6to4, documentation and IETF ranges, so `::1`, ULA `fc00::/7`, link-local, multicast, NAT64 and IPv4-mapped addresses are blocked |
| No DNS rebinding | the connection is pinned to the checked address through a fixed `lookup`; each request (and retry) resolves again and re-checks                                                                                                                                                                                                                                                                                                                |
| Redirects        | same scheme, host and port only, at most 3, otherwise `redirect_blocked`                                                                                                                                                                                                                                                                                                                                                                       |
| Timeouts         | connect 5 s, total 30 s (a request may lower it; at most 120 s)                                                                                                                                                                                                                                                                                                                                                                                |
| Size             | streamed and cut off at 10 MB (API) / 5 MB (feeds) with `too_large`; compressed responses are refused; body must be valid UTF-8                                                                                                                                                                                                                                                                                                                |
| Retries          | only `timeout`, `unavailable`, `rate_limited`; full-jitter exponential backoff (base 1 s, cap 30 s), max 3 retries; `Retry-After` honoured up to 300 s, above that the request fails at once with `retry_after_s` set                                                                                                                                                                                                                          |
| Rate limit       | per-supplier token bucket (`requests_per_minute`, burst up to 5) plus `max_concurrent` slots, per process (accepted for now, security review L6: a server and a worker process each get a full bucket, so the effective rate can reach twice the configured one; a Redis bucket is a later option)                                                                                                                                             |
| Status mapping   | 401/403 `auth_failed`, 429 `rate_limited`, 408 `timeout`, 5xx `unavailable`, other non-2xx `invalid_response`                                                                                                                                                                                                                                                                                                                                  |
| Logging          | codes, host, status, attempt and byte counts only; never paths, queries, headers, bodies or secrets, and error messages never contain them                                                                                                                                                                                                                                                                                                     |
| JSON             | `parseJsonSafe` checks nesting depth (≤ 32) on the raw text before parsing; `expectContentType` checks the media type                                                                                                                                                                                                                                                                                                                          |

**Per-supplier host scope** (security review L1): `createConnectorContext` binds the client to the hosts the supplier's own config names (`mapping.rest.base_url` for `api`, the `https` feed URL for `feed`). A request must be in the env allow-list **and** on that host, so one supplier's config cannot reach another supplier's allow-listed host.

Test-only exception: `http://127.0.0.1:<port>` only when `NODE_ENV=test` **and** `SUPPLIER_TEST_ALLOW_LOCALHOST=1` (also accepted by the registry schema under the same condition); with any other `NODE_ENV` the flag is ignored (tested, security review L4). Never set that variable elsewhere.

## 4. Connectors

`connectorFor(config)` returns a connector whose capability methods exist only when the supplier declared the capability and the type can serve it (check with `hasProductSource`, `hasStockSource` etc.). `validateConnection` reports declared capabilities the connector cannot serve as `capability_missing`, then probes the source; it writes nothing.

| Type        | Source                    | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `csv_feed`  | `upload`, `file`, `https` | RFC 4180 via the catalogue importer's parser, UTF-8 with optional BOM, header required, unique non-empty column names, every mapped column must exist, at most 50,000 rows and 5 MB. A malformed file fails as a whole (`parse_error`). Product pages group rows by the mapped `external_product_id` column (rows under `@rows`), so one row per variant gives one product. Stock and price pages are one record per row.                                                                               |
| `json_feed` | `upload`, `file`, `https` | One document, 5 MB, depth ≤ 32, records at `@items` (or the document if it is an array)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `rest_api`  | `mapping.rest`            | Endpoints `products_path`, `updates_path`, `stock_path`, `prices_path` on `base_url`'s origin; records at `items_path`; pagination `none`, `page`, `offset`, `cursor`, `link` (next link must stay on the same origin and must not carry credential-like query parameters, which would otherwise end up in checkpoints and run reports: security review L5); `max_pages` (default 1,000) and `max_items` (default 50,000) give `pagination_limit`; a cursor that does not advance is `invalid_response` |

Feeds and REST first pages with no records fail with `empty_feed` unless `mapping.empty_feed_valid` is true (incremental update pages may be empty). `file` feeds must stay inside `SUPPLIER_FEED_DIR`: no absolute paths or `..`, symlinks are resolved and re-checked, the final component is opened with `O_NOFOLLOW`.

**Cursors and checkpoints.** The REST cursor is opaque (base64url JSON with position, pages and items so far) and validated when decoded. Each page's `checkpoint` is `{ cursor?, run_id }`. `fetchProductUpdates(ctx, since)` sends `updated_since_param=<since.since>`; intermediate checkpoints keep the old `since` plus the cursor, and the last page's checkpoint moves `since` to the time the run started, so changes made during the run are fetched next time.

**Auth.** `none`, `api_key_header` (header from config, value from the secret), `bearer`, `basic` (username and password both from secrets). Secrets are resolved by `ctx.resolveSecret` at request time, only for the supplier's own `SUPPLIER_<ID>__<NAME>` refs; a missing one fails with `auth_secret_missing` before any request.

## 5. Mapping (`MappingConfig.fields`) and the RecordMapper

Keys are canonical fields; values are dot paths (JSON/REST, optional `$.`, numeric segments index lists) or column names (CSV). Prototype segments never resolve. Reserved feed-structure keys (CEO decision, supplier-pipeline.md v1.1 section 5.2); any other `@` key is rejected (`config_invalid` in `connectorFor`, schema error in the registry):

| Key                            | Meaning                                                                   |
| ------------------------------ | ------------------------------------------------------------------------- |
| `@items`                       | Path to the record list (JSON feeds)                                      |
| `@stock_items`, `@price_items` | Paths to stock and price records (default `@items`)                       |
| `@generated_at`                | Path to the supplier's feed generation time (`feed_generated_at`)         |
| `@variants`                    | Path to a product's variant list (records without one are single-variant) |
| `@list_separator`              | Separator for image lists given as one string (default `\|`)              |

Canonical keys: `external_product_id`, `brand`, `manufacturer`, `category_ref`, `title`/`subtitle`/`description` (optionally `.de-DE`/`.nl-NL`; the plain key uses `content_locale`, default `de-DE`), `images`, `attributes` (object or `[{ name, value }]`), `attr.<name>`, `source_updated_at`, `source_sequence`, `weight_g`, `lead_time_days`, `origin_country`; per variant `external_variant_id` (defaults to the product ID for single-variant records), `sku`, `gtin`, `mpn`, `variant_title[.locale]`, `option.<Name>`, `cost`, `cost_currency`, `rrp`, `rrp_currency`, `stock_state`, `quantity`. A missing currency falls back to the supplier's only currency.

`createRecordMapper(hooks)` builds `CanonicalProduct`, `StockObservation` and `CostObservation` candidates with provenance per field group. The candidate it builds is **RAW** (an amount like `11,50` sits in `amount_minor` unconverted; attribute names, GTINs and text are unchecked), and a RAW candidate never leaves the mapper (contract v1.2, review AG8-30):

- **Without the hook for a domain** the mapper returns a quarantine with code `pipeline_not_wired` (a `QuarantineCode` since contract v1.2), and a hook result that still carries the warning `raw_unnormalised` is refused the same way. The orchestrator also rejects any record carrying that warning.
- **Default hooks** `defaultNormalisingHooks(env)` (image hosts from `CATALOGUE_IMAGE_HOSTS`) or `createNormalisingHooks({ imageHosts })` call AG-004-04's exports in this order: `parseMoney` with the supplier's `decimal_separator`/`thousands_separator` and currencies (so `"12"` with a `,` decimal separator is 1200 minor units, and `"1.234,50"` needs `thousands_separator: "."`); `normaliseAttributes` with the supplier's number format and `attribute_keys` (the canonical validator re-checks attributes with `.` decimals only); then `validateProduct`, `validateStockObservation` or `validateCostObservation`, which normalise text, GTINs (invalid ones go to `raw_identifiers`) and stock. Any failure is a quarantine with the contract's code and the record's feed position.
- Stock words map through `stock_states` (exact, then case-insensitive, then the literal state names; anything else is `unknown` with warning `unmapped_stock_state`).
- The mapper itself quarantines what it cannot map structurally: missing or malformed IDs, non-scalars where a scalar is expected, non-integer quantity, over-long text, more than 100 variants, 200 attributes or 20 images, content without a title.

```ts
const mapper = createRecordMapper(defaultNormalisingHooks())
```

## 6. Writing a connector (adapter authors)

1. **Prefer configuration.** If the supplier offers CSV, a JSON document or a JSON REST API, a new supplier is a registry entry: choose `integration_type`, write `mapping.fields` (and `mapping.rest`), declare `capabilities`, put the secret into a `SUPPLIER_<ID>__<NAME>` variable and name it in `auth`. The example is `examples/acme-test.ts`:
   ```ts
   const supplier = acmeTestSupplier("https://api.acme.example.test") // SYNTHETIC
   const connector = connectorFor(supplier)
   const ctx = createConnectorContext({ supplier, run_id, logger })
   const page = await connector.fetchProducts!(ctx)
   const result = createRecordMapper(defaultNormalisingHooks()).product(
     page.items[0],
     {
       supplier,
       run_id,
       observed_at,
     }
   )
   ```
2. **Add the host** to `SUPPLIER_API_HOSTS` or `SUPPLIER_FEED_HOSTS`; nothing else can be reached.
3. **Run `validateConnection`** (admin `POST /admin/ac/suppliers/:id/validate`, AG-004-06) before activating.
4. **Only if the format is truly different**, add a connector type: implement `SupplierConnector` plus the capability interfaces from `contract.ts`, read only through `ctx.http` and `ctx.resolveSecret`, throw `ConnectorError` codes from the contract, keep messages free of URLs, bodies and secrets, return `RawRecord`s, and add the type to `connectorFor` and the registry schema. A new integration type needs a CEO note in its PR. Supplier-specific parsing stays inside the connector; everything after it sees only canonical candidates.
5. **Tests**: run the connector against `SupplierTestServer` (modes `ok`, `unauthorized`, `rate_limited`, `slow`, `server_error`, `partial`, `malformed_json`, `wrong_shape`, `wrong_content_type`, `empty`, `redirect_same_host`, `redirect_other_host`, `redirect_loop`, `oversized`, `deep_json`; `failTimes` limits how many requests fail). No real supplier is connected without owner approval (PROMPT-004 Part 16).

## 7. Configuration

`SUPPLIER_FEED_DIR`, `SUPPLIER_FEED_HOSTS`, `SUPPLIER_API_HOSTS`, `SUPPLIER_TEST_ALLOW_LOCALHOST` (tests only) and each supplier's `SUPPLIER_<ID>__<NAME>` secrets, all listed in `apps/backend/.env.example` with empty values.

## Change log

- 2026-12-01 AG-004-03: review fixes for PR #50: no RAW values past the mapper and default hooks on AG-004-04's exports (AG8-30), secret refs bound to the supplier (AG8-31/AG8-32), per-supplier host scope (L1), localhost flag ignored outside tests (L4), credential-like next links refused (L5), per-process limiter documented (L6).
- 2026-11-29 AG-004-03: first version with the registry, safe HTTP client, CSV/JSON/REST connectors, RecordMapper (RAW stage) and test server.
