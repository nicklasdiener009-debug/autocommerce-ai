# Agent brief — AG-002-02 (Frontend engineer, NL/DE storefront)

Status: authoritative
Owner: CEO

Prompt: PROMPT-002 · Task: T-002-02 · Model: thread session · Permission level: C1

## Task
Build the storefront in `apps/storefront` per contract sections 4, 5, 7 and 8: `/` market chooser (no IP redirect), `/[locale]` home/catalogue, product listing, product detail with variant selection and unavailable states, cart (quantity change, remove, backend subtotal and totals), checkout details form (contract section 5 fields only, client-side hints, backend errors shown per code), handoff to the start route and redirect to Stripe, return page (pending with bounded auto-refresh, paid confirmation, failed), cancelled page, bookmarkable order page, not-found and error pages, a "demo store, test payments only" banner. Typed NL and DE dictionaries for every customer-facing string, including validation errors, payment states and accessibility labels. Responsive (mobile first) and accessible (semantic HTML, labels, focus states, contrast, keyboard). Clean modern look with plain CSS modules; no UI framework.

Data comes only from the Medusa Store API and the two custom routes (use `@medusajs/js-sdk` 2.23.0 or fetch). Cart and order-token cookies are httpOnly and set server-side (route handlers / server actions); the publishable key is the only backend value in the browser bundle.

Until T-002-01 lands you can run against its branch or a local Medusa seeded by its seed script; keep components testable with fixtures.

## Deliverables
- `apps/storefront/**` incl. vitest tests: dictionary key parity, locale routing and switching, money formatting, cart/checkout state rendering (loading, empty, error, unavailable), return-page state machine
- `apps/storefront/public/demo/*.svg` placeholder images (original, simple)
- `docs/engineering/local-development.md` storefront part (coordinate wording with AG-002-01 via the CEO if both edit)
- Report `docs/org/reports/PROMPT-002/AG-002-02-report.md`

## Acceptance criteria
1. No catalogue data hardcoded in components; no price arithmetic for payable amounts (display formatting only).
2. Locale switch keeps product page and cart.
3. NL and DE dictionaries have identical keys (type-enforced) and no English in customer-facing UI.
4. `pnpm check` passes; Lighthouse-style basics: `next build` route sizes recorded in the report.

## Allowed changes
`apps/storefront/**`, storefront part of `docs/engineering/local-development.md`, your report. Root lockfile for storefront deps only.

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
