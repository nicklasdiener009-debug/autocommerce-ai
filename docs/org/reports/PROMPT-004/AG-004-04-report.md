# Completion report — AG-004-04

Status: authoritative
Owner: CEO

1. **Assignment:** PROMPT-004 supplier product normalisation and mapping ([brief](AG-004-04-brief.md), [common rules](AG-004-00-common-rules.md)): canonical validation, pure normalisation, the `supplier_catalogue` module with links and match candidates, identity rules 1–6, mapping canonical → `autocommerce.catalogue.v1` through `runImport` (`CatalogueSync`), provenance per field group, catalogue-import.md v1.4, tests. Delivered in two PRs at the CEO's request: PR 1 (#46, pure layers, merged as 0e6ad25) and PR 2 (this report's PR: database, importer extension, mapping).
2. **Work completed:**
   - PR 1 (#46): `normalise/` (`normaliseText`, `stripHtml`, `parseMoney` with bigint minor units, `validateGtin` with GS1 check digit and GTIN-14, `normaliseStock`, `normaliseAttributes` with unit conversion) and `canonical/` (strict zod schemas, `validateProduct`, `validateStockObservation`, `validateCostObservation`, `validateProductBatch` returning a `MapResult` with `QuarantinedRecord` codes). Review AG-004-08 findings AG8-01, -02, -03, -05, -06, -07 fixed with regression tests; AG8-04 left to the CEO; AG8-08 decided below. Exports kept stable for AG-004-03.
   - Catalogue import v1.4 (supplier profile, [catalogue-import.md section 10](../../../architecture/catalogue-import.md#10-supplier-profile-v14)): optional prices (0 or 1 EUR), stock, images, description and Dutch labels; `status` refused and publish forced off; absent fields not managed on update; `publish_requires_price` for every profile; run linkage (`profile`, `sync_run_id` in the report). The feed profile and its tests are unchanged.
   - Module `supplier_catalogue`: tables `supplier_product_link`, `supplier_variant_link`, `supplier_match_candidate`, generated migration, one entry in `medusa-config.ts`. Service: `findVariantLinks`, `listVariantLinksForSupplier`, `findProductLinks`, `findVariantOwners`, `saveLinks`, `proposeMatchCandidates`, `decideMatchCandidate`, `getLinkProvenance`.
   - Identity (contract 7.1): key = (supplier, external product ID) and (supplier, external variant ID); a variant ID already linked to another product of the same supplier is quarantined `duplicate_external_id`; a GTIN change on a linked variant needs `confirm_updates`; the same GTIN or folded brand + MPN across suppliers proposes a match candidate only (never merges, never re-proposes a decided pair); SKU collisions quarantine every product involved.
   - Mapping (`src/lib/supplier/mapping/`): `toFeedProduct`, `derivedSku`, `contentHash` (ignores run, time, cost and stock), `catalogueProvenance`, `linkData`, `SupplierCatalogueSync.applyProducts` (validate → identity checks → map → chunked `runImport` with the supplier profile → save links and provenance on apply → propose match candidates). Supplier cost never reaches `prices`.
3. **Files created:** PR 1: `apps/backend/src/lib/supplier/normalise/{errors,text,money,gtin,stock,attributes,index}.ts`, `apps/backend/src/lib/supplier/canonical/{schema,validate,index}.ts` and their `__tests__`. PR 2: `apps/backend/src/modules/supplier-catalogue/{index,service,identity}.ts`, `models/{supplier-product-link,supplier-variant-link,supplier-match-candidate}.ts`, `migrations/Migration20261201003941.ts` and snapshot; `apps/backend/src/lib/supplier/mapping/{to-feed,sync,index}.ts`; tests `src/lib/supplier/mapping/__tests__/mapping.unit.spec.ts`, `src/modules/catalogue-import/__tests__/supplier-profile.unit.spec.ts`, `integration-tests/http/supplier-catalogue.spec.ts`; this report.
4. **Files modified:** `apps/backend/src/modules/catalogue-import/lib/{schema,validate,plan,apply,run,report}.ts` (extensions only), `apps/backend/medusa-config.ts` (one module entry), `docs/architecture/catalogue-import.md` (v1.4).
5. **Important decisions:**
   - The supplier profile is reachable only through the mapping layer; no admin route or CLI option selects it.
   - Variant without a supplier SKU: derived SKU `<supplier_id>-<external_variant_id>` (`:` → `_`, hashed form above 64 characters), warning `sku_derived`. Variants naming no options get one technical option `Variante` / `Variant`.
   - `category_ref` maps only when it equals one of the supplier's configured catalogue category handles; otherwise warning `category_unmapped`. No category is created.
   - GTIN-change confirmation is enforced in the mapping layer (the importer has no GTIN field).
   - Links are written only on apply, and link provenance only for `applied` or `no_change` records, so a preview or a refused update never records data the catalogue does not hold.
   - AG8-08: supplier attributes are stored on the link row as a list (duplicates kept with their originals); they are not written into Medusa products in this milestone.
   - Large batches run in chunks (500 products, 4,000 variants or 4 MB), one catalogue import run each, all IDs returned.
6. **Tests performed (exact commands):** `python3 scripts/check_docs.py`; `python3 -m unittest discover -s scripts/tests -v`; `pnpm check` (format, lint, typecheck, unit tests with coverage, build); `pnpm --filter @autocommerce/backend test:integration:http` with local Postgres 16 and Redis 7 (`DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379`).
7. **Test results:** check_docs exit 0; scripts tests "Ran 58 tests … OK"; `pnpm check` exit 0 (unit: 34 suites, 636 tests passed, existing thresholds met; lint 0 errors, 4 existing warnings in files outside this brief); HTTP integration exit 0, 5 suites, 69 tests passed (new `supplier-catalogue.spec.ts`: 8 of 8; `catalogue-import.spec.ts` unchanged and passing).
   Coverage, lines / branches %, from those runs:
   | Folder | Unit run | HTTP integration run |
   |---|---|---|
   | `lib/supplier/normalise` | 94.7 / 95.2 | 58.8 / 33.7 |
   | `lib/supplier/canonical` | 96.7 / 88.0 | 69.9 / 45.8 |
   | `lib/supplier/mapping` | 38.0 / 34.5 | 81.7 / 73.3 |
   | `modules/supplier-catalogue` | 27.2 / 45.1 | 95.2 / 78.4 |
   | `modules/catalogue-import/lib` | 60.8 / 51.6 | 74.0 / 58.6 |
   `mapping/sync.ts` and the module service need a database, so they are covered by the integration run; the pure parts are covered by the unit run. Property tests (fast-check 4.10.2, fixed seeds): text fixed point and no markup or controls, money round trip, GTIN, stock, attributes; `derivedSku` injective (1,000 runs); `proposeMatches` never pairs a supplier with itself and is stable (300 runs).
8. **Known defects:** none known. Known limit (documented): publishing by hand in the Medusa admin is not checked by `publish_requires_price`.
9. **Remaining work:** AG8-04 (CEO decision). No coverage thresholds added for the new folders yet, because the unit run alone under-counts the database-bound files; the CEO may set them on the combined numbers.
10. **Risks:** a new migration (three tables, additive, no change to existing tables); rollback = revert the PR and drop the three tables. Postgres 16 locally vs 17 in CI.
11. **Dependencies:** contract v1.2 (#51) changes only `StockSync`/`CostSync` options, not `CatalogueSync`; no change needed here. AG-004-03 (connectors) uses the normalise and canonical exports unchanged. Stock and cost sync (other workstreams) read `findVariantLinks`.
12. **Confidence and limitations:** high for the tested paths. CI on the PR head is the authority; read it before merging. Synthetic suppliers only; no real supplier, credential or paid API used. Token figures: n/a (not reported).
13. **Recommended next steps:** review section 10 of catalogue-import.md; decide AG8-04; decide whether supplier attributes should reach Medusa products in a later milestone; consider an admin-side publish guard for products without an EUR price.
14. **Git branch and commit reference:** `claude/project-thread-fqnfzw` (rebuilt from `main` after #46 merged), PR 2 to `main` (link in the CEO thread). PR 1: #46, merge commit 0e6ad25.

## Review AG-004-08 round 3 (#54) and revisions
- AG8-34 (Medium): fixed. In the supplier profile an omitted subtitle or description is neither compared nor written, and product translation rows carry only the fields present (no `""`). Unit tests: an existing product with an operator subtitle, description and nl-NL translation stays `unchanged` on a supplier record without them; the feed profile still manages them. Integration test: a confirmed supplier update keeps the operator subtitle, description and Dutch description, and a repeat is a no-op. Both new tests fail without the fix.
- AG8-35 (Low): fixed. `decideMatchCandidate(id, decision, actor)` takes `{ actor_id, note? }` or a plain actor ID string and refuses a missing actor, so `decided_by` is never null. Integration test covers both forms and the refusal.
- AG8-36 (Low): fixed. A unique-index violation while creating match candidates falls back to row-by-row creation and counts an existing pair as already proposed. Integration test: three concurrent proposals of the same pairs create each pair once without an error; it fails without the fix.
- Security review M4 (Medium): fixed per contract v1.3 (#56). Supplier runs use the catalogue source ID `sup-<supplier id>`, derived in code (`supplierSourceId`). `validateFeed` returns the fatal `config_invalid` for a `sup-` source in the operator feed profile, which covers the admin route and the CLI, and for any non-`sup-` source in the supplier profile. Unit tests cover both directions. Integration test: an operator feed with `sup-<supplier>` is refused, and an operator feed named like the supplier creates its own products and leaves the supplier's untouched.
- AG8-08: documented in catalogue-import.md section 10: attributes must be merged or deduplicated before any future mapping into Medusa.
- Evidence after these fixes (main with #50 and #56 merged in): `pnpm check` exit 0 with 38 suites and 809 unit tests; HTTP integration 6 suites and 77 tests passed (`supplier-catalogue.spec.ts` 11 of 11); check_docs exit 0; scripts tests 58 OK. Integration coverage, lines / branches %: mapping 81.5 / 73.9, supplier-catalogue 95.0 / 79.4, catalogue-import/lib 74.3 / 59.6. Each new AG8-34 and AG8-36 test was run without its fix and failed.
- The CEO merged `main` (#50) into the branch to resolve a `medusa-config.ts` conflict (8310f91, both module entries kept).

## Change log
- 2026-12-01 AG-004-04: first version (PR 1 #46 and PR 2).
- 2026-12-01 AG-004-04: review round 3 fixes (AG8-34, -35, -36, -08) and security review M4.
