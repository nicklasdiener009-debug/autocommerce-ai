# Read-traffic load test (storefront and store API)

Status: measured, one environment
Owner: CEO (AG-015-30)

Read traffic only. Checkout and stock concurrency were tested separately (AG-015-12). Related: [performance baseline](performance-baseline.md), [observability](observability.md).

## Method and caveats
- Code: `claude/prompt-009-015-wave-2c` plus `task/AG-015-27-db-indexes` (merged) and the two-store `seed-demo.ts` from `task/AG-015-22-two-store-seed` (the branch itself conflicts with the base, so only that file was taken). The demo seed has 7 products, 2 regions, 2 stores.
- Backend: `medusa build`, then `NODE_ENV=production medusa start` (shared worker mode). Storefront: `next build`, `next start`. Postgres 16 and Redis on the same container (4 vCPU). The load tool ran on the same machine and competes for CPU, so absolute numbers are lower than on a dedicated host. Treat them as relative.
- Tool: `autocannon@8` via `npx`, outside the repo, 15 s per level, 10/50/100 connections, publishable key header. Cart flow: a small Node script (create cart, then add one line item), 200 carts per level.
- Not measured: authenticated routes, search, the second store's key, a warmed CDN. There is no separate storefront-config route in this code; the storefront reads `/store/regions`, which is measured.
- p95 is reported as autocannon's p97.5 where noted. GUESS labels mark untested explanations.

## Results before the fix (req/s average; latency ms)
| Target | c | req/s | p50 | p97.5 | p99 | errors |
|---|---|---|---|---|---|---|
| GET /store/products (list, 50) | 10 | 26 | 370 | 573 | 610 | 0 |
| | 50 | 26 | 1844 | 1982 | 1987 | 0 |
| | 100 | 20 | 4177 | 5352 | 5451 | 0 |
| GET /store/products?handle= (detail) | 10 | 37 | 254 | 368 | 390 | 0 |
| | 50 | 43 | 1092 | 1254 | 1263 | 0 |
| | 100 | 46 | 2037 | 2092 | 2097 | 0 |
| GET /store/regions | 10 | 241 | 39 | 56 | 65 | 0 |
| | 50 | 224 | 218 | 284 | 312 | 0 |
| | 100 | 238 | 411 | 561 | 610 | 0 |
| POST /store/carts | 10 | 20 | 486 | 621 | 648 | 0 |
| | 50 | 19 | 2438 | 2871 | 2901 | 0 |
| | 100 | 13 | 5259 | 6766 | 6791 | 0 |
| cart create (script) | 10 / 50 / 100 | | 528 / 2444 / 4964 | p95 1140 / 2878 / 5501 | p99 1195 / 2998 / 5623 | 0 |
| add line item (script) | 10 / 50 / 100 | | 1054 / 4893 / 9922 | p95 1395 / 5070 / 10082 | p99 1475 / 5096 / 10185 | 0 |
| Storefront /nl (home) | 10 | 20 | 458 | 1037 | 1061 | 0 |
| | 50 | 20 | 2201 | 2913 | 2914 | 0 |
| | 100 | 20 | 4128 | 4878 | 4880 | 0 |
| Storefront /nl/products/demo-tote-bag | 10 | 8 | 1124 | 2370 | 2382 | 0 |
| | 50 | 6 | 5936 | 5996 | 5998 | 0 |
| | 100 | 0 | | | | 100 timeouts |

Latency grows linearly with connections at a flat throughput, which is a single saturated process (queueing), not errors. The one hard failure was the product page at 100 connections: 100 timeouts.

## Findings
1. **Product page made up to about eight backend calls per view** (storefront, fixed). `generateMetadata` and the page body each fetched the region list and the product, and the hreflang check fetched the product again for each locale. Nothing was shared, and every call is `no-store`.
2. **The backend spends about 35 to 40 ms of CPU per `/store/products` call** (open). One Node process at 90 % CPU, Postgres at 10 %, and only one query over 15 ms in the log, so this is not a slow query or N+1 in our code: it is Medusa's query graph, price calculation and entity hydration (`@mikro-orm`, `module-data-fetcher` dominate the CPU profile; our middlewares are cheap, since `/store/regions` through the same middlewares does about 240 req/s).
3. **Cart create (about 50 ms) and add line item (about 100 ms) are also Medusa workflow cost** (open). Our hooks (`requireVariantInCartChannel` runs two `query.graph` calls) are a part of the add cost; not isolated, GUESS.
4. No errors or non-2xx at any level except the timeouts in finding 1.

## Fix in this branch (storefront only)
`apps/storefront/lib/store.ts`:
- Region list kept for 10 s (`REGIONS_TTL_MS`), concurrent calls share one request, failures never cached.
- Product list and product by handle: `React.cache` per request plus a 5 s process memo (`PRODUCTS_TTL_MS`) with shared in-flight requests. A missing product or a failed read is not cached, so a newly published product shows at once. Prices and stock shown on a page can be up to 5 s old; cart and checkout still ask the backend.
- Tests: `apps/storefront/__tests__/store-regions-cache.test.ts` (5 tests). Full storefront unit suite 230 passed, `tsc`, ESLint and Prettier clean.

### Results after the fix (storefront pages; same backend)
| Target | c | req/s | p50 | p97.5 | p99 | errors |
|---|---|---|---|---|---|---|
| /nl | 10 | 137 | 71 | 115 | 182 | 0 |
| | 50 | 164 | 294 | 395 | 418 | 0 |
| | 100 | 144 | 681 | 799 | 856 | 0 |
| /nl/products/demo-tote-bag | 10 | 140 | 68 | 95 | 146 | 0 |
| | 50 | 159 | 298 | 409 | 413 | 0 |
| | 100 | 151 | 614 | 760 | 1023 | 0 |

Storefront pages: about 7 times the throughput on the home page and about 17 times on the product page, with no timeouts. Now the storefront's own rendering limits it.

## Open items (recommend, not done)
- **Backend `/store/products` and cart routes (findings 2 and 3).** Real capacity is about 25 product reads/s and 20 cart creates/s per backend process on this hardware. Options: run more than one backend process (the server can scale horizontally behind the proxy; worker mode split), a short public cache (`Cache-Control: s-maxage`) on anonymous `/store/products` at the reverse proxy, which needs a decision because it must vary by publishable key and region, and fewer fields in the storefront's `fields=` list (not measured). Each needs its own measurement.
- Re-run after any change to `PRODUCT_FIELDS`, the pricing hooks or the product count (this seed has 7 products; list cost will grow with catalogue size).
- Load against a production-like host (dedicated CPU, tool on a separate machine).

## Reproduce
`python3 scripts/org/cloud_setup.py`, build both apps, `seed:demo`, start with `NODE_ENV=production`, then `npx autocannon@8 -c 50 -d 15 -H "x-publishable-api-key: <demo key>" <url>`. The demo publishable key is printed by the seed (public by design).

## Store read cache and the proxy (AG-015-46)
- The cache lives in the backend process (`apps/backend/src/lib/store-read-cache`, middleware `src/api/guards/store-read-cache.ts`). Env: `STORE_READ_CACHE_TTL_MS` (default 10000, max 30000, 0 = off). Reply header `x-ac-cache`: hit, miss, shared, bypass.
- If Redis (the shared invalidation counter) cannot be read or bumped, the cache turns itself off and answers uncached until Redis is back. Followers of a failed leader compute their own answer.
- `Caddyfile.staging` `:9000` imports `(uncached-except-catalogue)`: everything is `no-store` except GET/HEAD `/store/products` and `/store/products/*`, which keep the backend's `Cache-Control` (`public, max-age=0, s-maxage=<ttl>` plus `Vary`, or `private, no-store` when not stored). Caddy itself does not cache; `s-maxage` only helps a CDN. Never add a proxy cache that ignores `Vary` (publishable key, locale).
- Check: `curl -si localhost:9000/store/products -H "x-publishable-api-key: <key>" | grep -i 'cache-control\\|x-ac-cache\\|vary'`.
