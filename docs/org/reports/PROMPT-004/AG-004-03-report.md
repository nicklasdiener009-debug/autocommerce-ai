# Completion report — AG-004-03

Status: authoritative
Owner: CEO

1. **Assignment:** PROMPT-004 Parts 3 and 5.5, brief [AG-004-03](AG-004-03-brief.md): supplier registry (module `supplier`), safe HTTP client, `csv_feed`/`json_feed`/`rest_api` connectors, generic RecordMapper, example adapter, controlled test supplier server, synthetic samples, connector docs. Checklist rows S-01..S-12.

2. **Work completed:**
   - Registry: model, migration, strict zod schemas (unknown fields rejected; secrets only as `SUPPLIER_*` refs; credential-like URLs, query parameters and account refs rejected; cross-field rules), pure rules (`registry.ts`), service with `createSupplier`, `getSupplier`, `listSuppliers`, `updateSupplier`, `setStatus` (operator vs orchestrator transitions), `recordSyncAttempt` (row-locked, times never move backwards), `secretStatus` (names and booleans only). Registered in `medusa-config.ts`.
   - Safe HTTP client: https/443 and exact host allow-lists (`SUPPLIER_API_HOSTS`, `SUPPLIER_FEED_HOSTS`); every DNS answer checked against IPv4 special-purpose ranges and an IPv6 global-unicast-only rule (blocks loopback, ULA, link-local, multicast, NAT64, IPv4-mapped, 6to4, Teredo, metadata `169.254.169.254`); connection pinned to the checked address; same-host redirects (max 3); connect 5 s / total 30 s (max 120 s); streamed size cap 10 MB API / 5 MB feeds; no compression; UTF-8 only; retries for timeout/unavailable/rate_limited with full-jitter backoff and `Retry-After` up to 300 s; per-supplier token bucket and concurrency cap; JSON depth ≤ 32; logs carry codes, host, status and counts only. Node built-ins only.
   - Connectors: `connectorFor`, CSV (RFC 4180 via the catalogue parser, rows grouped into products by ID), JSON (items path), REST (pagination none/page/offset/cursor/link, opaque validated cursor with `max_pages`/`max_items`, incremental updates with run-start checkpoint), feed sources `upload`/`file` (inside `SUPPLIER_FEED_DIR`, traversal and symlink safe, `O_NOFOLLOW`)/`https`, auth none/api-key header/bearer/basic, `validateConnection`, `createConnectorContext`, secret resolver.
   - RecordMapper (RAW stage, see 5), example adapter `examples/acme-test.ts`, test server with 15 modes, synthetic samples, `docs/architecture/supplier-connectors.md` including "Writing a connector".

3. **Files created:** `apps/backend/src/modules/supplier/{index,service,registry,schema}.ts`, `models/supplier.ts`, `migrations/Migration20261128010000.ts`, `__tests__/registry.unit.spec.ts`; `apps/backend/src/lib/supplier/http/{client,ip,json,rate-limit,index}.ts`, `__tests__/http.unit.spec.ts`; `apps/backend/src/lib/supplier/connectors/{index,common,auth,paths,secrets,feed-source,csv-feed,json-feed,rest-api,mapper,context}.ts`, `examples/acme-test.ts`, `__tests__/connectors.unit.spec.ts`; `apps/backend/src/scripts/supplier-samples/{acme-products.csv,acme-products.json,acme-stock.csv,README.md}`; `apps/backend/integration-tests/fixtures/supplier-server.ts`; `apps/backend/integration-tests/http/supplier-connectors.spec.ts`; `docs/architecture/supplier-connectors.md`; this report.

4. **Files modified:** `apps/backend/medusa-config.ts` (one module entry at the end), `apps/backend/.env.example` (supplier variables, empty values).

5. **Important decisions:**
   - Reserved `mapping.fields` keys `@items`, `@stock_items`, `@price_items`, `@generated_at`, `@variants`, `@list_separator` (CEO-confirmed 2026-11-29; recorded by the CEO in supplier-pipeline.md v1.1); any other `@` key is rejected by the registry schema and by `connectorFor` (`config_invalid`).
   - RecordMapper output is RAW (amount text in `amount_minor`, GTIN/text/units unchecked) and carries warning `raw_unnormalised` until AG-004-04's functions are plugged in through `MapperHooks` (one call per product/stock/cost). Stock words are mapped through `stock_states` in the mapper (config-driven); unmapped words become `unknown` with a warning.
   - CSV connector imports the catalogue importer's pure `csv.ts` (no container, no DB), as the contract asks ("reuses the catalogue CSV parser").
   - A malformed CSV or JSON feed fails as a whole (`parse_error`), never row by row; an empty first page is `empty_feed` unless `empty_feed_valid`.
   - HTTP client allows only port 443 and exact host names (no wildcards); IPv4-mapped IPv6 answers are always refused.
   - `rest_api` suppliers must have `feed: { kind: "upload" }` (the feed is unused); `metadata` capability is rejected until a connector implements it.
   - The test-only localhost exception (`NODE_ENV=test` + `SUPPLIER_TEST_ALLOW_LOCALHOST=1`) is mirrored in the registry URL check so integration tests can register the local server.
   - Generated CRUD methods are `*SupplierRecords`, keeping the contract's method names free.

6. **Tests performed (exact commands):** from repo root unless noted
   - `python3 scripts/check_docs.py`
   - `python3 -m unittest discover -s scripts/tests -v`
   - `pnpm check`
   - `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest src/lib/supplier src/modules/supplier`
   - `cd apps/backend && DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379 pnpm test:integration:http`
   - `gitleaks detect --source . --no-git --redact` (v8.18.4 binary)

7. **Test results:** see the PR body for the output tails. Summary: check_docs exit 0; scripts 58 OK; `pnpm check` exit 0 with 22 suites / 540 unit tests (155 of them new: HTTP 69, connectors 60, registry 26); `pnpm test:integration:http` 5 suites / 66 tests passed (exit 0), including supplier-connectors.spec.ts 5/5; supplier `service.ts` reaches 94.2/60/100/94.0 in that run; gitleaks working tree: no leaks. Unit coverage (statements/branches/functions/lines) from the `pnpm check` run: `lib/supplier/http` 93.8/88.5/91.1/95.0, `lib/supplier/connectors` 90.9/84.5/95.0/92.6, `modules/supplier` 74.5/76.6/66.7/73.2 (the service is exercised by the integration spec; `registry.ts` and `schema.ts` by unit tests).

7a. **Review fixes (2026-12-01):** after merging main (#46, #51, #52): AG8-30 (hooks required, `pipeline_not_wired` otherwise; default normalising hooks on AG-004-04's exports), AG8-31/32 (secret refs bound as `SUPPLIER_<ID>__<NAME>`; ids without `--` or a trailing `-`), security L1 (supplier host scope), L4 (localhost flag ignored outside tests), L5 (credential-like next links refused), L6 (per-process limiter documented), and the CEO-authorised one-line `QuarantineCode` addition in `contract.ts`. `pnpm check` exit 0 with 36 suites / 778 unit tests; `jest src/lib/supplier` 205 passed; supplier-connectors.spec.ts 5/5; check_docs exit 0.

7b. **Follow-up PR #55 (AG8-33, merged 2026-12-01):** secret-ref `<NAME>` must match `^[A-Z0-9]+(_[A-Z0-9]+)*$`; `SUPPLIER_ID` in `contract.ts` (CEO-authorised) forbids `--` and a trailing `-` and allows at most 36 characters so the catalogue source id `sup-<id>` fits in 40 (contract v1.3, security M4); registry create and update run the same `isSupplierSecretRef` check as the resolver. Boundary tests (36 accepted, 37 rejected; `acme` vs `acme--x`; binding on update). `pnpm check` exit 0 with 778 unit tests; supplier suites 232/232; check_docs exit 0; PR CI green before merge.

8. **Known defects:** none known. The DB-resolve path of the real `https.request` with a public host is covered only through an injected transport (no outbound network in tests).

9. **Remaining work:** AG-004-04's normaliser is wired into the default `MapperHooks` (review fix, 2026-12-01); AG-004-06 must pass `defaultNormalisingHooks()` to `createRecordMapper` and await `secretStatus`; property-based tests for the mapper and paths (fast-check) are a candidate follow-up; raise branch coverage of `modules/supplier/service.ts` (60 % in the integration run: duplicate-key race and corrupt-row paths).

10. **Risks:** a supplier host that legitimately serves IPv4-mapped or non-443 endpoints is refused (deliberate, documented); in-process rate limiting assumes one run per supplier and domain (the orchestrator's lock); Postgres 16 locally vs 17 in CI.

11. **Dependencies:** contract v1.0/v1.1 (CEO); consumers: AG-004-04 (hooks), AG-004-05 (registry lookups), AG-004-06 (`connectorFor`, `createConnectorContext`, `recordSyncAttempt`, test server).

12. **Confidence and limitations:** high for the HTTP guard and connectors (every case in contract section 15 for connectors has a test); token figures n/a (not reported).

13. **Recommended next steps:** security review of `src/lib/supplier/http/` (SSRF guard) by the review thread; merge after CI; then wire hooks and ports.

14. **Git branch and commit reference:** branch `claude/project-thread-8f3e2f`; PR #50 (https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/50) merged as 7486fc8 (head d460209); PR #55 (https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/55, AG8-33 and the 36-character id cap) merged as 8714252 (head bc607c3). This final report update follows in its own docs PR.

## Change log
- 2026-12-01 AG-004-03: first report.
- 2026-12-01: review fixes AG8-30/31/32 and L1/L4/L5/L6 added (item 7a); remaining work updated.
- 2026-12-01: final. Follow-up PR #55 (AG8-33, 36-character id cap) added as item 7b; merge references in item 14.
