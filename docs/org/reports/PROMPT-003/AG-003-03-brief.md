# Agent brief — AG-003-03 (Email notifications)

Status: authoritative
Owner: CEO

Prompt: PROMPT-003 · Workstream C · Model: standard for implementation; deeper review of idempotency · Permission level: C1 in a thread

## Objective
Reliable guest order emails driven by verified backend state. Checklist rows P1-03, C1-01..C5-01.

## Task
1. **Design + provider evaluation** (P1-03, C1-01): `docs/architecture/order-notifications.md`: compare free options (self-hosted SMTP catcher such as Mailpit for dev/staging, and free-tier providers with EU data handling, e.g. Brevo, Resend, Mailjet, Scaleway TEM, Amazon SES; check current free limits from the providers' own pages and label anything unverified GUESS). Recommend one for dev/staging now (prefer no external account) and one for later real sending. Post the recommendation to the CEO thread early; the CEO sends it to the owner. Build against Medusa's Notification Module with a provider abstraction so the provider is swappable; use the built-in local/test provider or an SMTP provider for tests until the owner approves.
2. **Events**: paid order confirmation only from verified state (Medusa `order.placed` produced by the signed-webhook path, or equivalent), never from the success URL; payment failure/cancellation message where useful; operational alert for unreconciled payment (the AG6-01 `payment.unreconciled` state) to an operator address from env, with minimal customer data.
3. **Templates**: NL and DE (order ref, items, quantities, prices, currency, status, support placeholder, clear STAGING/TEST label). No invented legal or company details.
4. **Reliability**: idempotent dispatch keyed by (order id, template) with a persisted record, duplicate prevention, retries with backoff in the worker, failure logging without PII or full bodies, delivery status where the provider reports it, provider outage never affects the order.
5. **Security/privacy**: no PII in URLs or logs, no secrets in the storefront, document exactly which customer data is sent to the provider. Do not claim GDPR compliance.
6. Tests: duplicate, delayed and failed delivery; success URL alone sends nothing; order remains paid when email fails.

## Allowed changes
`apps/backend/src/subscribers/**`, `apps/backend/src/modules/notifications/**` (new) or a provider module, `apps/backend/src/jobs/**` for retries, templates folder, backend tests, `docs/architecture/order-notifications.md`, `medusa-config.ts` notification registration, env examples. Not: Stripe/checkout route logic (if you need a hook there, ask the CEO; AG-003-04 owns it), staging compose (AG-003-01 adds any mail container), catalogue.

## Common rules (all PROMPT-003 agents)
- Read first: `CLAUDE.md`, `docs/org/07-token-efficiency-policy.md` (D-023), `docs/architecture/first-shopping-journey.md` (contract v2), `docs/org/reports/PROMPT-002/FINAL-REPORT.md` sections M and O, `docs/org/reports/PROMPT-002/AG-002-06-code-review.md`.
- Base: latest `main` (1780aae at brief time). One branch `claude/p3-<workstream>-*` (your thread branch is fine), one PR per coherent slice, PR template filled with real command output. Never push to `main`, never merge; the CEO merges under D-019.
- Stack is fixed (Medusa 2.23.0, Next 16.4.6, Node 26.13.1, pnpm 10.28.0, Postgres 17, Redis 7). Any new dependency or service needs a CEO note in the PR and, if it is a new technology, an owner decision via the CEO.
- Preserve: webhook signature verification, atomic event claiming, duplicate-order prevention, backend-authoritative prices, opaque order_ref guest access, store blocks on direct cart/order completion, live-key rejection, security headers, CI and E2E.
- Free options only. No live Stripe, no production, no real customer data, no external accounts without owner approval (ask the CEO; the CEO routes it to the approvals thread).
- Gotchas: the cloud sandbox blocks api.stripe.com (real Stripe only runs in the GitHub Actions E2E job); local integration tests use DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379; Docker Hub may 429, use apt postgres/redis; Node 26 from nodejs.org.
- Tests before reporting: `python3 scripts/check_docs.py`, `python3 -m unittest discover -s scripts/tests -v`, `pnpm check`, plus your backend unit/integration tests. Check the CI run on your PR head; never claim green without it.
- Report to the CEO thread in `docs/org/reports/PROMPT-003/<AGENT-ID>-report.md` using `docs/org/templates/completion-report.md`, and include: scope, files changed, branch/PR, tests executed, actual results, outstanding issues, evidence, revisions requested, final status. Token figures only if the platform shows them, else "n/a (not reported)".
