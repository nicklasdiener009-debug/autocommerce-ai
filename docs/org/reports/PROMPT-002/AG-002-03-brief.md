# Agent brief — AG-002-03 (QA / E2E and CI engineer)

Status: authoritative
Owner: CEO

Prompt: PROMPT-002 · Task: T-002-03 · Model: thread session · Permission level: C1

## Task
Make the journey provable in CI with real services and real Stripe test mode (D-020).
1. GitHub Actions workflow `.github/workflows/e2e.yml` (pinned action SHAs like the existing workflows, `permissions: contents: read`, path filters, concurrency cancel, timeout) with Postgres and Redis service containers: migrate, seed, run backend integration tests, build and start backend and storefront, install the Stripe CLI (pinned version, checksum verified), `stripe listen --forward-to localhost:9000/hooks/payment/stripe-checkout_stripe-checkout` using `STRIPE_TEST_SECRET_KEY` from secrets, export the printed `whsec_` to the backend, then run Playwright.
2. Playwright suite (in `apps/storefront/e2e/`, no new top-level directory): happy path NL and DE (browse, add, checkout, pay on checkout.stripe.com with 4242 4242 4242 4242, see verified paid confirmation, refresh stays paid, backend order has right items, quantity, EUR total); cancel path (not paid, cart kept); declined card 4000 0000 0000 0002 (never paid); returning to the success URL before the webhook shows pending; locale switch keeps cart; mobile viewport; axe scan of key pages (`@axe-core/playwright`).
3. When the secret is absent (forks, before the owner adds it), the Stripe jobs are skipped with a clear notice, never reported as passed.
4. Check that `STRIPE_TEST_SECRET_KEY` exists (name only) via the Actions secrets listing if your tools allow; otherwise report that the owner must confirm.
5. Measure the performance baseline from the E2E run: catalogue, product, cart add, checkout start response times, storefront build sizes, backend startup time; write `docs/operations/performance-baseline.md` (x86 CI numbers, labelled as such).

## Deliverables
`.github/workflows/e2e.yml`, `apps/storefront/e2e/**`, Playwright config, `docs/engineering/testing-strategy.md` and `docs/engineering/ci-cd.md` updates (how to run locally and in CI), `docs/operations/performance-baseline.md`, report `AG-002-03-report.md`.

## Dependencies
T-002-01 (backend) and T-002-02 (storefront). Start now with the workflow, service setup and test skeleton against the contract; wire selectors when the storefront lands. Use stable `data-testid` names agreed with AG-002-02 through the CEO thread.

## Acceptance criteria
1. A green E2E run on GitHub with a real Stripe test payment whose webhook created the order (link the run).
2. Failure paths assert "not paid" from the backend status route, not only from the UI.
3. Stays within the free Actions quota: report minutes per run.

## Allowed changes
The deliverable paths above, `apps/storefront/package.json` dev deps for Playwright/axe, root lockfile.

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
