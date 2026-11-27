# Agent brief — AG-003-04 (Payments / backend: checkout hardening)

Status: authoritative
Owner: CEO

Prompt: PROMPT-003 · Workstream D · Model: strongest available, high effort (payments) · Permission level: C1 in a thread (thread may push its own branch and open PRs)

## Objective
Close the deferred PROMPT-002 payment findings and make rate limits safe for several backend instances. Checklist rows D1-01..D4-03, P1-04.

## Task
1. **Design note first** (row P1-04): `docs/architecture/checkout-hardening.md` (Status/Owner lines). Send its path to the CEO thread; start coding after posting, the CEO reviews in parallel.
2. **AG6-03 cart binding**: at checkout start compute SHA-256 over canonicalised server-validated data (sorted line items with variant_id and quantity, unit prices and currency, email, customer name, shipping/billing address fields, region/country, shipping method, totals). Store it server-side (the `order_access` module or a sibling model, never `cart.metadata`). Re-check it in the webhook/completion path and on reuse; a mismatch must not complete the order with altered data (define the behaviour: refuse completion, mark needs_attention, log `payment.binding_mismatch` without PII). Tests incl. a total-preserving email/address edit after start.
3. **AG6-04 session reuse**: before reuse retrieve the Stripe session, require `status=open`, matching cart/context ids and a valid binding; otherwise do not reuse (expire if safe and create a new one, or return 409). Mock Stripe in unit/integration tests; E2E covers the real path.
4. **AG6-07 delayed webhook**: tests for early return while pending, delayed webhook, repeated delivery, poller run, reconciliation, order creation, final paid state, timeout/failure. The browser redirect never establishes success.
5. **R-024 Redis rate limiting**: shared limiter (fixed or sliding window, INCR+EXPIRE or Lua) on the existing Redis; per-IP and per-resource keys; trust proxy headers only from a configured proxy hop count (Caddy in staging); env-configurable limits; TTL on counters; defined behaviour if Redis is down (fail open for checkout with a logged warning, fail closed for order lookup brute force; justify in the design); 429 with Retry-After and no customer data. Apply to guest order status, checkout start, checkout status, and export a reusable middleware the catalogue import API (AG-003-02) will use. Test across two backend processes sharing one Redis. Normal checkout must never be throttled.
6. **D5-01 support**: while in the code, list any other deferred finding you see still open in your report.

## Allowed changes
`apps/backend/src/api/**` (checkout, order status, guards, middlewares), `apps/backend/src/modules/stripe-checkout/**`, `apps/backend/src/modules/order-access/**` (incl. a new migration), `apps/backend/src/lib/rate-limit/**` (new), backend tests, `apps/backend/integration-tests/**`, E2E specs under the existing E2E folder for these flows, `docs/architecture/checkout-hardening.md`, env examples. Not: catalogue, email/notification code, staging compose.

## Common rules (all PROMPT-003 agents)
- Read first: `CLAUDE.md`, `docs/org/07-token-efficiency-policy.md` (D-023), `docs/architecture/first-shopping-journey.md` (contract v2), `docs/org/reports/PROMPT-002/FINAL-REPORT.md` sections M and O, `docs/org/reports/PROMPT-002/AG-002-06-code-review.md`.
- Base: latest `main` (1780aae at brief time). One branch `claude/p3-<workstream>-*` (your thread branch is fine), one PR per coherent slice, PR template filled with real command output. Never push to `main`, never merge; the CEO merges under D-019.
- Stack is fixed (Medusa 2.23.0, Next 16.4.6, Node 26.13.1, pnpm 10.28.0, Postgres 17, Redis 7). Any new dependency or service needs a CEO note in the PR and, if it is a new technology, an owner decision via the CEO.
- Preserve: webhook signature verification, atomic event claiming, duplicate-order prevention, backend-authoritative prices, opaque order_ref guest access, store blocks on direct cart/order completion, live-key rejection, security headers, CI and E2E.
- Free options only. No live Stripe, no production, no real customer data, no external accounts without owner approval (ask the CEO; the CEO routes it to the approvals thread).
- Gotchas: the cloud sandbox blocks api.stripe.com (real Stripe only runs in the GitHub Actions E2E job); local integration tests use DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379; Docker Hub may 429, use apt postgres/redis; Node 26 from nodejs.org.
- Tests before reporting: `python3 scripts/check_docs.py`, `python3 -m unittest discover -s scripts/tests -v`, `pnpm check`, plus your backend unit/integration tests. Check the CI run on your PR head; never claim green without it.
- Report to the CEO thread in `docs/org/reports/PROMPT-003/<AGENT-ID>-report.md` using `docs/org/templates/completion-report.md`, and include: scope, files changed, branch/PR, tests executed, actual results, outstanding issues, evidence, revisions requested, final status. Token figures only if the platform shows them, else "n/a (not reported)".
