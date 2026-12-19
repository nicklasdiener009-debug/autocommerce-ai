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
| P014-09 cross-store report | no dedicated route spec found; `commerce-analytics` storage spec exists but was not run | NOT VERIFIED (no spec named) |
| P014-10 load test | numbers below | VERIFIED (read traffic only, one host) |
| P014-11 acceptance and stage report | two-store regression passes; no stage report written here | NOT VERIFIED until 09 and the stage report exist |

HTTP run: 8 suites, 67 passed, 1 todo, 0 failed (`store-registry, store-launch, store-isolation, store-two-store-regression, store-response-leaks, store-channel-guard, seed-two-stores, store-monitoring`).

## Load test (read traffic, production build, seed:demo, autocannon@8, 15 s, same machine)
| Target | c | req/s | p50 ms | p97.5 ms | p99 ms | errors |
|---|---|---|---|---|---|---|
| GET /store/products?limit=50 | 10 | 326 | 29 | 43 | 50 | 0 |
| | 50 | 356 | 138 | 170 | 202 | 0 |
| GET /store/regions | 10 | 281 | 35 | 44 | 46 | 0 |
| | 50 | 286 | 172 | 198 | 207 | 0 |

Compared with [load-test-reads.md](../../../operations/load-test-reads.md) (products 26 req/s at c=10, regions 241): the store read cache lifts products about 12x; regions unchanged. Not measured: c=100, cart create, storefront pages, second store key, Playwright `perf.spec.ts` baseline (needs storefront, Stripe test mode). The load tool shares CPU with the server, so numbers are relative.
