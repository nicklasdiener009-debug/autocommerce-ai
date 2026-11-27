# Agent brief — AG-003-02 (Backend: catalogue ingestion)

Status: authoritative
Owner: CEO

Prompt: PROMPT-003 · Workstream B · Model: standard model for implementation, deeper reasoning for the mapping/idempotency design · Permission level: C1 in a thread

## Objective
First practical catalogue import workflow on Medusa's own product model, the base for later supplier feeds. Checklist rows P1-01, B1-01..B8-01.

## Task
1. **Contract first** (P1-01): `docs/architecture/catalogue-import.md`: canonical CSV and JSON schema (external product id, title, description, category, status, images, variant ids, options/attributes, SKU, currency, price, availability, per-locale NL/DE content, source), mapping to Medusa products/variants/prices/sales channel, how NL/DE content is stored given how the storefront reads it today, stable external-id strategy (e.g. `source + external_id` stored as product/variant metadata or external_id field, unique per source), protected fields, confirmation rules. Post the path to the CEO thread; continue building while the CEO reviews.
2. **Implementation**: a controlled, non-public entry: a CLI script (`medusa exec`) and, if it fits, an admin-authenticated API under `/admin/ac/catalogue-import` (never `/store`). Steps: parse, validate (explicit validator with per-record errors), preview/dry-run with proposed creates/updates/skips/duplicates, confirmation flag required for significant updates, apply through standard Medusa workflows, report. Imports never publish silently (new products default to draft unless an explicit confirmed flag), never overwrite content silently, never delete products absent from the file.
3. **Idempotency and failure**: repeated identical import is a no-op; tests for first, repeated, updated, duplicate external id, invalid price, invalid currency (only EUR configured markets), missing fields, invalid variants, partial failure, recovery after failure. Report honestly if a run partially failed.
4. **Safety**: file size and format limits, no path or stack leaks, no sensitive logging, admin-only permissions, malformed CSV/JSON handled, CSV formula injection neutralised in any CSV output. Rate limit the admin API with the shared limiter from AG-003-04 once merged (coordinate via the CEO; do not write your own limiter).
5. **Images**: accept https URLs only from a configured allow-list of hosts, validate extension/type; no arbitrary remote downloads.
6. **Report**: JSON (and readable summary) with source id, start/finish times, counts and per-record reasons; store it (file under a configured reports dir or a small model) without customer data.
7. Use synthetic data only (`apps/backend/src/scripts/` sample feeds). Storefront catalogue and existing seed must keep working.

## Allowed changes
New `apps/backend/src/modules/catalogue-import/**` or `apps/backend/src/workflows/catalogue-import/**`, `apps/backend/src/api/admin/ac/**`, `apps/backend/src/scripts/**` (import script and sample feeds; do not break seed-demo), backend tests, `docs/architecture/catalogue-import.md`, `medusa-config.ts` only to register your module. Not: store checkout routes, Stripe code, email code, staging compose.

## Common rules (all PROMPT-003 agents)
- Read first: `CLAUDE.md`, `docs/org/07-token-efficiency-policy.md` (D-023), `docs/architecture/first-shopping-journey.md` (contract v2), `docs/org/reports/PROMPT-002/FINAL-REPORT.md` sections M and O, `docs/org/reports/PROMPT-002/AG-002-06-code-review.md`.
- Base: latest `main` (1780aae at brief time). One branch `claude/p3-<workstream>-*` (your thread branch is fine), one PR per coherent slice, PR template filled with real command output. Never push to `main`, never merge; the CEO merges under D-019.
- Stack is fixed (Medusa 2.23.0, Next 16.4.6, Node 26.13.1, pnpm 10.28.0, Postgres 17, Redis 7). Any new dependency or service needs a CEO note in the PR and, if it is a new technology, an owner decision via the CEO.
- Preserve: webhook signature verification, atomic event claiming, duplicate-order prevention, backend-authoritative prices, opaque order_ref guest access, store blocks on direct cart/order completion, live-key rejection, security headers, CI and E2E.
- Free options only. No live Stripe, no production, no real customer data, no external accounts without owner approval (ask the CEO; the CEO routes it to the approvals thread).
- Gotchas: the cloud sandbox blocks api.stripe.com (real Stripe only runs in the GitHub Actions E2E job); local integration tests use DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379; Docker Hub may 429, use apt postgres/redis; Node 26 from nodejs.org.
- Tests before reporting: `python3 scripts/check_docs.py`, `python3 -m unittest discover -s scripts/tests -v`, `pnpm check`, plus your backend unit/integration tests. Check the CI run on your PR head; never claim green without it.
- Report to the CEO thread in `docs/org/reports/PROMPT-003/<AGENT-ID>-report.md` using `docs/org/templates/completion-report.md`, and include: scope, files changed, branch/PR, tests executed, actual results, outstanding issues, evidence, revisions requested, final status. Token figures only if the platform shows them, else "n/a (not reported)".
