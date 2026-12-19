# Performance baseline (first shopping journey)

Status: proposed
Owner: QA / E2E and CI engineer (AG-002-03)

The first measured numbers for the PROMPT-002 shopping journey. **All numbers are x86 CI numbers** from a GitHub-hosted `ubuntu-latest` runner (2 vCPU, shared), with Postgres and Redis as service containers on the same machine and no CDN, cache or production build tuning. They are a regression baseline, not a production promise. Arm (owner's Apple Silicon Mac, D-022) numbers belong to the AG-002-04 report.

## How the numbers are measured
| Metric | Source | Method |
|---|---|---|
| Catalogue list | `apps/storefront/e2e/perf.spec.ts` | `GET /store/products?region_id&limit=12`, 10 samples, plain `fetch` from the Playwright process |
| Product by handle | same | `GET /store/products?handle=`, 10 samples |
| Cart create / cart add | same | `POST /store/carts`, `POST /store/carts/:id/line-items`, 10 samples each |
| Checkout start | same | `POST /store/ac/checkout/:cart_id/start` on a fully prepared cart (creates a real Stripe TEST Checkout Session, so it includes the Stripe API round trip), 5 samples |
| Checkout submit to Stripe page | `checkout.stripe.spec.ts` | browser time from clicking submit to `checkout.stripe.com` loaded, per locale |
| Storefront pages | `perf.spec.ts` | Navigation Timing `responseStart - requestStart` (TTFB) and load, 5 samples per page (`/`, `/nl`, product, `/de`) |
| Backend startup | `.github/workflows/e2e.yml` | `medusa start` launch to first `200` on `/health` |
| Storefront build size | `.github/workflows/e2e.yml` | `next build` route table and `du -sk .next/static` |

Each sample is one JSON line in `apps/storefront/e2e/results/perf.jsonl`; the workflow prints min/p50/p95/max per metric (`e2e/ci/perf-summary.mjs`) in the job summary and uploads the raw file in the `e2e-results` artifact (7 days).

## Baseline values
Measured in E2E run [45880990616](https://github.com/nicklasdiener009-debug/autocommerce-ai/actions/runs/45880990616) on 2026-11-26 (PR #13 head `d616d18`: `main` with the backend and storefront merged, plus this suite). 17 of 17 tests passed, with real Stripe TEST mode. The run before it ([45879860157](https://github.com/nicklasdiener009-debug/autocommerce-ai/actions/runs/45879860157), head `59600ec`) passed 17 of 17 too, with a backend startup of 3,754 ms. Samples are few (n = 5 or 10), so p95 is close to the maximum.

| Metric | n | p50 ms | p95 ms |
|---|---|---|---|
| Catalogue list | 10 | 33.0 | 56.6 |
| Product by handle | 10 | 26.8 | 76.1 |
| Cart create | 10 | 56.4 | 91.7 |
| Cart add line | 10 | 107.6 | 122.9 |
| Checkout start (incl. Stripe API) | 5 | 314.9 | 341.1 |
| Checkout submit to Stripe page, NL | 1 | 5,016 | n/a |
| Checkout submit to Stripe page, DE | 1 | 4,289 | n/a |
| Storefront TTFB `/nl` | 5 | 2.4 | 3.3 |
| Storefront TTFB `/de` | 5 | 2.7 | 12.5 |
| Storefront TTFB product page | 5 | 2.6 | 3.3 |
| Storefront load `/nl` | 5 | 151.2 | 179.8 |
| Storefront load product page | 5 | 136.9 | 174.1 |
| Backend startup to healthy | 1 | 3,108 | n/a |
| Storefront `.next/static` size | 1 | 744 KB | n/a |

Reading the numbers:
- TTFB is tiny because the pages are partially prerendered (Next.js `cacheComponents`). The static shell is served at once and the catalogue data streams in afterwards, so "load" is the better user-facing number.
- Checkout submit to Stripe page is a browser measurement. It includes the backend start call (about 315 ms), the redirect and loading Stripe's hosted page from the internet, so most of it is Stripe's page weight, not ours.
- `/` (2.7 ms TTFB, 36 ms load) is the market chooser, not a shop page.

## Actions minutes
The private repo on GitHub Free has about 2,000 Linux minutes a month ([ci-cd](../engineering/ci-cd.md)). Measured from the job timestamps of run [45880990616](https://github.com/nicklasdiener009-debug/autocommerce-ai/actions/runs/45880990616). GitHub bills each job rounded up to the whole minute.

| Job | Wall time | Billed minutes |
|---|---|---|
| `e2e` | 5 min 40 s (Playwright 3.5 min of it) | 6 |
| `backend-integration` (runs in parallel) | 2 min 20 s | 3 |
| `stripe-gate` | 2 s | 1 |
| **E2E workflow total** | about 6 min elapsed | **10** |

Run 45879860157 used 7 + 3 + 1 = 11 billed minutes. A push that touches `apps/**` also starts CI and Stack CI (together about 3 to 4 billed minutes), so it costs about 14 minutes in all. That allows about 140 such pushes a month inside the quota, before the minutes other workflows use.

## Core Web Vitals (B172-04)
Measured with real Chrome (Playwright, `/usr/bin/google-chrome`) on a cloud container (2026-12-19), production build (`next build` + `next start`), against a mock backend with a synthetic catalogue (`perf/cwv-mock-backend.mjs`), no network throttling. Medians of 5 runs; `perf/measure-cwv.mjs` reproduces them. TBT is long tasks over 50 ms after first contentful paint. Transfer size is the response bytes of the page load. **Not production numbers:** the mock answers in under 1 ms and the catalogue images are the local `/demo` SVGs, not mirrored photos (B169-01 was not merged when measured). There is no category page; "home" is the catalogue list (`/nl`).

| Page (mobile 412x915) | LCP ms | CLS before | CLS after | TBT ms | Transfer KB |
|---|---|---|---|---|---|
| Home `/nl` | 140 | 0 to 0.47 (cold start) | 0 | 0 | 290 |
| Product | 84 | 0.389 | 0 | 0 | 247 |
| Cart | 84 | 0 | 0 | 0 | 278 |

Desktop (1350x940), after: CLS 0 on all three pages (median), cart up to 0.068 in single runs (good is under 0.1); LCP 104 to 112 ms; TBT 0.

Finding and fix: the Suspense fallback (`LoadingState`) was a one-line spinner, so the tall footer was visible under it and was pushed out of view when the catalogue, product or cart streamed in (CLS 0.39). The fallback now reserves `min-height: 70svh` (`components/StatusMessage.module.css`, test `__tests__/loading-reserve.test.ts`). Image dimensions and font loading were not changed: LCP is already low and no image or font shift showed up in the shift sources. Still to measure with real mirrored photos once B169-01 is merged, and on a throttled mobile profile.

## When to re-measure
Whenever a PR changes Medusa, Next.js, the seed or the checkout path. A p95 regression above 50 % against this table gets a task (not a CI failure: shared runners vary too much for hard thresholds).

## Change log
- 2026-11-26 T-002-03 (AG-002-03): created; method and pending table.
- 2026-11-26 T-002-03 (AG-002-03): first measured values and Actions minutes from E2E run 45880990616.
- 2026-12-19 B172-04: Core Web Vitals section (LCP, CLS, TBT, transfer) and the CLS fix.
