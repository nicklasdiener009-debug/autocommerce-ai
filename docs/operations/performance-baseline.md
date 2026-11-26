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
State on 2026-11-26: **not measured yet.** The suite and workflow exist, but the backend (T-002-01) and storefront (T-002-02) they exercise have not landed on `main`, so no E2E run has produced numbers. Values below are filled from the first green E2E run on `main` and linked to that run; until then every cell is pending. A locally observed number (cloud container, x86, not CI): the PROMPT-001 skeleton backend became healthy about 4.1 s after `medusa start` (Medusa reported ready in 2.3 s), with no custom modules; on the CI runner the same skeleton took 5,225 ms (run 45826218398). Neither is a baseline.

| Metric | p50 ms | p95 ms | Run |
|---|---|---|---|
| Catalogue list | pending | pending | pending |
| Product by handle | pending | pending | pending |
| Cart create | pending | pending | pending |
| Cart add line | pending | pending | pending |
| Checkout start (incl. Stripe API) | pending | pending | pending |
| Checkout submit to Stripe page | pending | pending | pending |
| Storefront TTFB `/nl` | pending | pending | pending |
| Backend startup to healthy | pending | n/a | pending |
| Storefront `.next/static` size | pending (KB) | n/a | pending |

## Actions minutes
The private repo on GitHub Free has about 2,000 Linux minutes a month ([ci-cd](../engineering/ci-cd.md)). **GUESS** until the first run: the `e2e` job takes 10 to 15 minutes (install, Playwright Chromium, two builds, 17 tests with real Stripe pages), `backend-integration` 3 to 5, `stripe-gate` under 1. The job summary prints the measured `e2e` wall time; this section is updated with it. At about 20 minutes per triggering push, 40 to 60 pushes touching `apps/**` per month fit in the quota next to the other workflows.

## When to re-measure
After the first green E2E run on `main`, then whenever a PR changes Medusa, Next.js, the seed or the checkout path. A p95 regression above 50 % against this table gets a task (not a CI failure: shared runners vary too much for hard thresholds).

## Change log
- 2026-11-26 T-002-03 (AG-002-03): created; method and pending table.
