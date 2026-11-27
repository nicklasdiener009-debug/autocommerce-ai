# Completion report — AG-003-03

Status: authoritative
Owner: CEO

1. Assignment: PROMPT-003 workstream C, guest order emails (brief AG-003-03, checklist rows P1-03, C1-01..C5-01). Design and provider evaluation, paid-order confirmation from verified state only, operator alert for unreconciled payments, NL/DE templates, idempotent dispatch with retries, privacy rules, tests.
2. Work completed:
   - Design and provider evaluation: [order-notifications.md](../../../architecture/order-notifications.md). Recommendation (sent to the CEO at 04:05 UTC, forwarded to the owner as P3-05): Mailpit for dev/staging now, Brevo later for real sending.
   - Medusa Notification Module provider `ac-email` for the `email` channel, with `noop` (default), `smtp` (nodemailer, Mailpit) and `memory` (tests only) transports. Medusa's local provider stays on `feed`.
   - Module `ac_notifications` with table `ac_notification_dispatch`: unique (subject_id, template), atomic claim with a 120 s lease, backoff 30 s / 2 min / 10 min / 30 min / 2 h, 6 attempts, SMTP 5xx permanent, provider message ID recorded. No recipient or content stored.
   - Subscriber on `order.placed`: sends only when the order's payment was captured through `pp_stripe-checkout_stripe-checkout`. Otherwise retried, then skipped `not_paid`.
   - Subscriber on `ac.payment.unreconciled` `{ cart_id, payment_session_id }`, which AG-003-04 emits, and job `ac-detect-unreconciled-payments` (every 5 min, detection only, read-only Stripe lookups capped at 50 per run). Both send one operator alert per payment session to `NOTIFY_OPERATOR_EMAIL`.
   - Job `ac-notification-retries` (every minute, worker).
   - NL/DE order confirmation with order number, items, quantities, prices, totals, status, support placeholder, and a TEST/STAGING label and banner. Operator alert with identifiers only.
3. Files created: `apps/backend/src/modules/notifications/` (index, service, dispatch, container, models, migrations, templates, providers/email, `__tests__` with 3 unit specs), `apps/backend/src/subscribers/order-placed-confirmation.ts`, `apps/backend/src/subscribers/payment-unreconciled-alert.ts`, `apps/backend/src/jobs/notification-retries.ts`, `apps/backend/src/jobs/detect-unreconciled-payments.ts`, `apps/backend/integration-tests/http/notifications.spec.ts`, `docs/architecture/order-notifications.md`, this report.
4. Files modified: `apps/backend/medusa-config.ts` (notification registration), `apps/backend/.env.example`, `apps/backend/package.json` and `pnpm-lock.yaml` (nodemailer 10.4.0, exact pin).
5. Important decisions:
   - nodemailer 10.4.0 (MIT-0, no dependencies) as the SMTP library. The CEO approved it as a library, not a service (2026-11-27 04:05 UTC). The version was released 2026-11-07, more than 14 days ago.
   - Detection needs Stripe lookups. In the stock-race case Medusa rolls the payment back to `pending` with no payment record, so Medusa state alone cannot show the capture. The lookups are read-only.
   - No payment failure or cancellation email. The customer already sees the result on the Stripe page and the status page, and mail to an abandoned checkout needs consent and legal review first (section 2 of the design).
   - Customer data sent to the provider: email address, order number, item titles, quantities, prices and totals. No name, address, order_ref or token (section 6). GDPR compliance is not claimed.
6. Tests performed (exact commands, apps/backend, local Postgres 16 from apt and Redis 7; DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379):
   - `pnpm test:unit -- src/modules/notifications`
   - `pnpm test:integration:http -- notifications`
   - `pnpm test:integration:http -- checkout` (regression)
   - repo root: `python3 scripts/check_docs.py`, `python3 -m unittest discover -s scripts/tests -v`, `pnpm check`
7. Test results: see the PR description for the output tails. Notifications unit tests 23/23 passed; notifications integration 6/6 passed; existing checkout integration 29/29 passed; check_docs OK; scripts unittest OK; `pnpm check` result in the PR. CI on the PR head: see the PR.
8. Known defects: none known.
9. Remaining work:
   - Owner P3-05: real provider and sender domain (SPF/DKIM) before any real sending.
   - Native-speaker review of the NL/DE wording (owner task).
   - Staging env names are with the staging thread for `staging.env.example` (outside my paths).
   - CEO: add the notifications code to the custom-code list in first-shopping-journey.md section 9 if wanted (outside my paths).
10. Risks: the scheduled jobs rely on Medusa's job scheduler running in the worker (`MEDUSA_WORKER_MODE=worker` or `shared`). If the worker is down, emails wait in `retry` and are not lost. With many pending carts, detection only checks 50 Stripe sessions per run.
11. Dependencies: Medusa 2.23.0 Notification Module; nodemailer 10.4.0; Mailpit in staging (AG-003-01, compose profile `mail`); AG-003-04 emitting `ac.payment.unreconciled`.
12. Confidence and limitations: high for idempotency and never affecting orders (unit and integration tests). Not tested against a real SMTP server: the sandbox has no Mailpit. The SMTP path was tested only against a closed port (error mapping). Real Stripe was not used (the sandbox blocks api.stripe.com); CI E2E covers the payment path. Token use: n/a (not reported).
13. Recommended next steps: once staging is up, send one test order through Mailpit and check the rendered NL and DE emails in its UI.
14. Git branch and commit reference: `claude/project-thread-bvzctp`; see the PR.

## Change log
- 2026-11-27 First version (AG-003-03).
