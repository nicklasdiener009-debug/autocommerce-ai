# FINAL-05 store rows P014-04..11

Status: report
Owner: lead

Main dd5df5a, Postgres 16, 4 vCPU shared container. All data synthetic. Checklist statuses are not edited here (reconciliation only, update-status.md); the column "proposed" is the evidence-based recommendation.

| Row | Evidence run now | Proposed |
|---|---|---|
| P014-04 registry preview, provision, activate | http `store-registry` (preview without writing, idempotent provision, activation on allow, fail-closed), `store-launch`; module `store-registry/storage` 8, unit `store-registry` 33 | VERIFIED |
| P014-05 storefront config per store | http `store-registry` "serves only the store's own allow-listed settings", "each publishable key only its own store's config"; `store-response-leaks` 3 | VERIFIED |
| P014-06 store isolation | http `store-isolation` (orders, supplier orders, exceptions, finance, support, governance, registry), `store-two-store-regression`, `store-channel-guard`, `seed-two-stores`, `store-monitoring` | VERIFIED |
| P014-07 localisation gate | http `store-registry` (localisation/config/rules) and `store-isolation` "localisation, config, rules and history stay per store" | VERIFIED for the gate; translation-status workflow UI not exercised |
| P014-08 supplier rules | same registry specs ("supplier rules"), `store-response-leaks` (no supplier data in store answers) | VERIFIED for per-store rules; regional routing at runtime not exercised |
| P014-09 cross-store report | http `store-registry` "store-scoped orders and cross-store report" (same-currency total, bad currency 400, unknown store 404) and new "scopes the report to the requested stores and reports an empty store as zero"; both pass | VERIFIED |
| P014-10 load test | numbers below, c=10/50/100 | VERIFIED (read traffic only, one host) |
| P014-11 acceptance and stage report | two-store regression passes; 09 now verified; no stage report written here | NOT VERIFIED until the stage report exists |

HTTP run: 8 suites, 67 passed, 1 todo, 0 failed (`store-registry, store-launch, store-isolation, store-two-store-regression, store-response-leaks, store-channel-guard, seed-two-stores, store-monitoring`).

## Load test (read traffic, production build, seed:demo, autocannon@8, 15 s, same machine)
| Target | c | req/s | p50 ms | p97.5 ms | p99 ms | errors |
|---|---|---|---|---|---|---|
| GET /store/products?limit=50 | 10 | 326 | 29 | 43 | 50 | 0 |
| | 50 | 356 | 138 | 170 | 202 | 0 |
| GET /store/regions | 10 | 281 | 35 | 44 | 46 | 0 |
| | 50 | 286 | 172 | 198 | 207 | 0 |

Compared with [load-test-reads.md](../../../operations/load-test-reads.md) (products 26 req/s at c=10, regions 241): the store read cache lifts products about 12x; regions unchanged. Not measured: cart create under load, storefront pages, second store key, Playwright page TTFB (no browser here). The load tool shares CPU with the server, so numbers are relative.

## Update 2026-12-19 (B185-07): c=100 and perf baseline
Same method, new run (all errors 0). c=100: products 319 req/s, p50 306, p97.5 397, p99 418 ms; regions 242 req/s, p50 403, p97.5 494, p99 498 ms. `perf.spec.ts` API test passed (catalogue p50 10.4 ms, cart create 87.6, cart add 187.8); page TTFB tests not run (no storefront/browser). Full table in [performance-baseline.md](../../../operations/performance-baseline.md).
