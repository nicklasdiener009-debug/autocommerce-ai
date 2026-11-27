# PROMPT-003 starting-state audit

Status: record
Owner: CEO

Audited 2026-11-27 00:18 to 04:05 UTC by the PROMPT-003 CEO (CEO-verified unless labelled otherwise).

## Repository at start
- `main` = `1780aae` (Merge PR #27, D-023). No open PRs.
- Latest CI on `main`: CI run 96 green on `1780aae` ([run](https://github.com/nicklasdiener009-debug/autocommerce-ai/actions/runs/45915512448)). Last Stack CI and E2E on `main`: green on `134ceaf` (PR #22; Stack CI run 55, E2E run 21). PRs #23 to #27 changed docs only, so Stack CI/E2E did not trigger.
- PROMPT-002 code present: `stripe-checkout` provider module (signature, webhook, guard, money), `order-access` module (token hash, processed Stripe events), store routes `/store/ac/checkout/[cart_id]/start` and `/store/ac/orders/[order_ref]/status`, guards in `api/guards/`, seed `scripts/seed-demo.ts`.
- Staging artefacts (design only, not deployed): `docker-compose.staging.yml`, `apps/*/Dockerfile`, `docs/operations/staging-deployment-design.md`, `arm-compatibility.md`.
- Rate limits are process-local (R-024) in the start route, status route and `order-status.ts`.

## Open items carried in (reconciled)
| Item | Still relevant | PROMPT-003 row |
|---|---|---|
| AG6-03 cart binding | yes, no binding in code | D1-01, D1-02 |
| AG6-04 session reuse state check | yes | D2-01 |
| AG6-07 delayed webhook / poller test, price test accepting both outcomes | yes | D3-01 |
| R-024 Redis rate limits | yes | D4-01..03 |
| R-014 Oracle A1 run | yes; Mac arm64 run (PR #25) passed but is not a substitute | A4-01..04 |
| R-023 `ajv` moderate advisory | yes, unreachable from requests | security review S-01 |
| Image size trimming | yes, low | A3 (DevOps) |
| Whether async methods (SEPA) are enabled in the Stripe test account (AG-002-06 "not checked") | unknown | D2-01 must handle async-failed sessions regardless |
| NL/DE native review, tax, shipping, legal, privacy, retention | owner/professional | R (final report) |
| Live Stripe | prohibited | S-05 |

## Infrastructure and access
- OCI tenancy, A1 VM, domain, R2 bucket, email provider: **none visible to this session**. Nothing is assumed; asked as P3-01..P3-05 in the approvals thread (00:22 UTC).
- GitHub: repo access via MCP works; Actions secret `STRIPE_TEST_SECRET_KEY` proven by PROMPT-002 E2E runs.
- Cloud sandbox blocks `api.stripe.com`; real Stripe runs only in GitHub Actions E2E.
- Claude Code CLI 2.1.332 is installed in the CEO container; authentication not tested. Workstreams run as project threads (D-015), so CLI use is not claimed.

## Execution notes
- The four workstream threads were started 00:22 UTC and stopped at once on a platform usage limit; re-woken 04:03 UTC.
