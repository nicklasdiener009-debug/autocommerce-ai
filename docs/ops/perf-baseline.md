# Local load smoke baseline (B128-06)

Status: proposed
Owner: QA / performance (B128-06)

Local only, no external targets, no paid tools. Re-run: `node` script below with `autocannon` against a local backend (`medusa build`, `NODE_ENV=production medusa start`, seed-demo data). Not a production promise.

## Environment
- Cloud container, 4 vCPU shared, Node 26, Postgres and Redis on the same host, `main` at `ee3726e`, 8 seeded demo products, 2 regions.
- Load generator on the same machine, so it competes with the backend for CPU. Use the numbers as relative regression markers.
- 8 s per case, 1 connection and then 10 connections. A cart with one line was prepared first.

## Results (ms; p50 = median, p97.5 and p99 from autocannon)
| Endpoint | Conns | req/s | p50 | p97.5 | p99 | max | Non-2xx |
|---|---|---|---|---|---|---|---|
| GET /store/products?limit=12 (prices) | 1 | 23 | 43 | 55 | 64 | 69 | 0 |
| GET /store/products?limit=12 (prices) | 10 | 34 | 282 | 360 | 385 | 418 | 0 |
| GET /store/products?handle= (product page) | 1 | 29 | 33 | 40 | 44 | 54 | 0 |
| GET /store/products?handle= | 10 | 45 | 212 | 275 | 285 | 343 | 0 |
| POST /store/carts | 1 | 12 | 83 | 95 | 100 | 100 | 0 |
| POST /store/carts | 10 | 15 | 643 | 733 | 763 | 779 | 0 |
| GET /store/carts/:id (totals) | 1 | 40 | 24 | 31 | 36 | 44 | 0 |
| GET /store/carts/:id (totals) | 10 | 56 | 164 | 340 | 526 | 560 | 0 |
| GET /store/shipping-options?cart_id | 1 | 18 | 54 | 67 | 73 | 83 | 0 |
| GET /store/shipping-options?cart_id | 10 | 27 | 350 | 469 | 484 | 556 | 0 |
| POST /store/ac/checkout/:cart/start (unknown cart, rejection path only) | 10 | 421 | 22 | 38 | 47 | 180 | all (expected 4xx) |

0 socket errors and 0 timeouts in every case. Checkout amount: the cart totals read (`GET /store/carts/:id`) is the amount source; `checkout/start` needs Stripe TEST keys, which are not used locally, so only its cheap rejection path was measured.

## Findings
1. Throughput is flat from 1 to 10 connections (for example product list 23 to 34 req/s): the backend is CPU-bound on a single Node process, so latency grows about linearly with concurrency. Production needs more than one backend instance or a cache for reads.
2. `POST /store/carts` is the slowest endpoint (p50 83 ms alone, 643 ms at 10 connections). No limiter protects it: a bot creating carts is cheap for an attacker and costly for the database.
3. No caching on `GET /store/products` (an Express weak ETag only, no Cache-Control; the read cache is only on branch `task/AG-015-46-store-read-cache`, not in `main`). Product list and product page are the best cache candidates.
4. `/store/products?limit=1000` is not capped on `main`.
5. Rate limits exist only for checkout start and order status (`apps/backend/src/api/store/ac/rate-limits.ts`). Cart create, cart read, shipping options and catalogue reads have no limit.
6. No N+1 found in the measured paths (latency per call is flat and low at 1 connection), so no code was changed.

## Follow-ups (not done here)
- Add an IP limiter on `POST /store/carts`.
- Merge the store read cache, then re-run this file's table.
- Cap `limit` on `/store/products`: `?limit=1000` is accepted unchanged on `main` (200, echoed limit 1000), so a large catalogue could be pulled in one request (the cap exists only on the read-cache branch).
