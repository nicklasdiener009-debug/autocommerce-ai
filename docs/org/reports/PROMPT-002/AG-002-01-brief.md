# Agent brief — AG-002-01 (Backend + Payments engineer)

Status: authoritative
Owner: CEO

Prompt: PROMPT-002 · Task: T-002-01 · Model: thread session (strong model; payment risk) · Permission level: C1

## Task
Implement the Medusa side of the contract: sections 2 to 7 and 9 of first-shopping-journey.md. Seed script (regions, sales channel, publishable key, stock location, fulfilment, D-021 test shipping and VAT, 6 to 8 demo products with NL/DE content via the Translation Module), the `stripe-checkout` payment provider, checkout start and status routes, middlewares (webhook signature pre-check, block guest `GET /store/orders/:id`), webhook idempotency, live-key guard, structured logs without personal data, and `/health` documentation.

## Deliverables
- `apps/backend/**` (code, `.env.example` names only, unit and integration tests per contract section 10)
- `docs/engineering/local-development.md` backend part: seed, reset, local webhook testing with a signed fixture
- `docs/architecture/system-overview.md`: short "first shopping journey" section linking the contract
- Report `docs/org/reports/PROMPT-002/AG-002-01-report.md`

## Acceptance criteria
1. Seed runs twice on a clean DB with no duplicates (test proves it).
2. Integration tests (real Postgres + Redis) prove: draft/out-of-stock/unpriced items not purchasable; price in request body ignored; every checkout-start error code; signed `checkout.session.completed` creates exactly one order; duplicate and concurrent deliveries still one order; bad signature 400 and no state change; amount mismatch, failed and expired never paid; status route token rules; guest `GET /store/orders/:id` blocked.
3. Backend refuses to start with an `sk_live_` key. No secret or personal data in logs (test or reviewed grep).
4. Provider code exercised against real Stripe test mode is left to T-002-03 (CI); label signed-fixture tests as fixtures.
5. `pnpm check` and the new integration command pass; document the command for CI.

## Allowed changes
`apps/backend/**`, `docs/engineering/local-development.md`, `docs/architecture/system-overview.md`, your report. Root `package.json`/lockfile only for backend deps.

## Common rules (all PROMPT-002 workstreams)
- Read first: `CLAUDE.md`, [first-shopping-journey.md](../../../architecture/first-shopping-journey.md) (the contract), [market-and-checkout-rules.md](../../../architecture/market-and-checkout-rules.md), [security-baseline.md](../../../security/security-baseline.md), [testing-strategy.md](../../../engineering/testing-strategy.md).
- Start from `origin/claude/project-thread-nashm5` (contracts commit a0238ab or later); work on your own branch; open one PR to `main`; never push to `main`; never merge (the CEO merges under D-019).
- Node 26.13.1 (cloud has Node 22: install from nodejs.org into /opt/node26, verified working), pnpm 10.28.0 via corepack. Docker Hub pulls fail in the cloud (429); use apt `postgresql` 16 and `redis-server` (both preinstalled) for local runs. api.stripe.com is blocked in the cloud by owner choice (D-020): real Stripe runs happen in GitHub Actions only.
- If the contract is wrong or missing something, do not drift: write the proposed change in your report and tell the CEO thread.
- Stay within the allowed paths. No secrets, no live keys, no new technologies beyond the approved stack (adding npm packages from the Medusa/Next/Stripe/Playwright ecosystem that the task needs is allowed; list each one and why). No product scope beyond the contract.
- Run before reporting: `python3 scripts/check_docs.py`, `python3 -m unittest discover -s scripts/tests`, `pnpm check`, plus your own test commands. Paste exact output tails.
- Finish with the 14-item report ([completion-report.md](../../templates/completion-report.md)) committed as `docs/org/reports/PROMPT-002/<agent-id>-report.md` on your branch, and reply in your thread with the PR link.

## Change log
- 2026-11-26 PROMPT-002 CEO: created.
