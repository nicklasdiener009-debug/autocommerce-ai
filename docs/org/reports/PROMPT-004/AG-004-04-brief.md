# Agent brief: AG-004-04 (Catalogue: canonical model, normalisation, identity, provenance, mapping)

Status: authoritative
Owner: CEO

Prompt: PROMPT-004 Parts 4, 5.1-5.4, 7.2 of the contract · Model: deeper reasoning for identity and money normalisation · Permission: C1 in a thread · Rules: [AG-004-00](AG-004-00-common-rules.md)

## Objective
Everything between a canonical candidate and the Medusa catalogue: strict validation, deterministic normalisation (text, attributes, money, stock), identity and match candidates, provenance, and mapping into the existing catalogue importer. Checklist rows C-01..C-12.

## Task
1. `src/lib/supplier/canonical/`: zod schema for `CanonicalProduct`, `StockObservation`, `CostObservation` (strict), returning `MapResult` with `QuarantinedRecord` codes from `contract.ts`.
2. `src/lib/supplier/normalise/` (pure, exported for AG-004-03 and AG-004-05): `normaliseText`, `stripHtml`, `normaliseAttributes`, `parseMoney(text, currency, {decimal_separator, thousands_separator}) → Money` (bigint/integer strings only, ISO 4217 list), `validateGtin`, `normaliseStock(state, quantity, map)`. Contract section 6, exactly.
3. Module `supplier_catalogue` (`src/modules/supplier-catalogue/`): `supplier_product_link` and `supplier_match_candidate` (contract 7.1), service with lookups used by AG-004-05 (`findVariantLinks(supplierId, externalVariantIds) → {external_variant_id, variant_id, product_id}[]`) and by AG-004-06. Migration; register in `medusa-config.ts`.
4. Identity rules 1-6 of contract 7.1, including duplicates in one feed, SKU collisions, GTIN and brand+MPN match candidates across suppliers (never merged), operator decision recording.
5. Mapping (`src/lib/supplier/mapping/`): canonical → `autocommerce.catalogue.v1`, run through `runImport` (extend, do not copy, the importer), and implement `CatalogueSync` from `contract.ts`. Catalogue-import extensions of contract 7.2 (prices optional for supplier sources with `publish_requires_price`, stock optional, `missing_base_locale`, run linkage), documented as catalogue-import.md v1.4 (you own that change). Existing import behaviour and tests stay as they are.
6. Provenance per field group on the link row (contract section 4), with run IDs and source timestamps; never "AI generated".
7. Tests: PROMPT-004 11.2 cases; property tests (contract 16) for money parsing, text idempotency and limits, GTIN, identity; integration test: canonical batch → catalogue → repeated batch is a no-op → updated batch needs confirmation → seed products untouched.

## Allowed paths
`apps/backend/src/lib/supplier/canonical/**`, `normalise/**`, `mapping/**`, `apps/backend/src/modules/supplier-catalogue/**`, `apps/backend/src/modules/catalogue-import/**` (extensions only, with tests), `apps/backend/integration-tests/http/supplier-catalogue.spec.ts`, `docs/architecture/catalogue-import.md`, one entry in `medusa-config.ts`.
