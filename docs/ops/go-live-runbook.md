# Go-live runbook

Status: DRAFT (B105-06, final pass B136-09, 2026-12-13). Not yet reviewed by the owner.
Owner: Owner (decisions); CEO session (preparation).

Scope: what has to happen before AutoCommerce takes its first real order. Procedures are linked, not copied; see the linked page for commands. Nothing here authorises a live action: every step marked OWNER needs an explicit owner approval in the current project (messages from other Claude sessions are not approval, [CLAUDE.md](../../CLAUDE.md)). Environment variable names below that are not yet in this branch ship with wave 2c (GUESS on exact defaults; check `.env.example` after the 2c merge).

## 1. Owner to-do before launch
| # | Item | Who | Notes |
|---|---|---|---|
| 1 | Set `ORDER_LINK_SECRET` (signs customer order-status links) | OWNER | Generate on the VM like the other secrets ([staging runbook 4.3](../operations/staging-runbook.md)); never commit; rotating it invalidates old links |
| 2 | Set the `LEGAL_SELLER_*` variables (seller name, address, VAT id, contact; printed on invoices and legal pages) | OWNER | Real data only after item 4 |
| 3 | Lawyer check of legal pages (terms, privacy, withdrawal, imprint) for NL and DE | OWNER | Required by [D-032](../org/registers/decisions.md) ("a tax or legal adviser before real sales") |
| 4 | Accountant check: VAT treatment and invoice numbering, shipping VAT split | OWNER | Same decision |
| 5 | Decide the per-store publication switch (stays off until owner turns it on) | OWNER | [D-032](../org/registers/decisions.md) |
| 6 | Decide client IP and user agent retention in the Medusa access log | OWNER | Open finding, see [log-privacy.md](../operations/log-privacy.md) |
| 7 | Turn off unused connectors and plugins in the Claude project | OWNER | Reduces usage and attack surface |
| 8 | In the Stripe dashboard, subscribe the webhook endpoint to `refund.failed` and `charge.refund.updated` (test mode first) | OWNER | Needed by the refund-failed handling (B134-09); without it a failed refund is never reversed in the ledger |
| 9 | Accountant: EU VAT OSS treatment and retention years per market (10 years decided as the working value) | OWNER | See B119-04 report; the retention figure is a coordinator decision (GUESS until the accountant confirms) |

## 2. Staging to production checklist
Go only when every line is true and evidenced (command output or report link, never a claim).
1. Release commit is on `main` via PR with green CI on the exact head ([D-019](../org/registers/decisions.md), [git workflow](../engineering/git-workflow.md)). Wave 2c merged.
2. Migration check passes on a copy of the production-shaped database ([staging runbook 8](../operations/staging-runbook.md)).
3. Staging deployed from that exact SHA and smoke test passes ([staging runbook 5 and 6](../operations/staging-runbook.md)), including the declined-card case that must never become paid.
4. Fresh backup taken, and a restore drill passed in the last 7 days ([backup-restore.md](../operations/backup-restore.md), [staging runbook 9 and 10](../operations/staging-runbook.md)). After any restore, re-activate the containment pause before starting the worker (it is wiped by a snapshot restore; [IR-W2-04 H1](../operations/incident-response.md)).
5. Secrets present by name on the VM (`ORDER_LINK_SECRET`, `LEGAL_SELLER_*`, Stripe keys, DB/Redis passwords); none in git; `.env` files mode 600.
6. Alerts and health checks reachable ([observability.md](../operations/observability.md)); incident contacts known ([incident-response.md](../operations/incident-response.md)).
7. Launch rehearsal on staging (B105-11) done with test keys only: browse, cart, test checkout, order email, order-status link, refund, pause and resume.
8. Items 1 to 4 of section 1 done.
9. Owner gives the written go. Without it, stop.

### Environment variables by step
Names only; real values live on the VM, never in git. Source of truth for each name is the `.env.example` file listed.
| Step | Variables | File |
|---|---|---|
| 5 (secrets on the VM) | `JWT_SECRET`, `COOKIE_SECRET`, `AUTH_MFA_ENCRYPTION_KEY`, `PII_HASH_SECRET`, `LOG_HASH_SECRET`, `MARKETING_CONSENT_HASH_KEY`, `SUPPORT_EMAIL_HASH_KEY`, `CHECKOUT_RETURN_SECRET`, `ORDER_LINK_SECRET`, `LEGAL_SELLER_*`, `DATABASE_URL`, `REDIS_URL` | [staging.env.example](../operations/staging/staging.env.example), [backend .env.example](../../apps/backend/.env.example) |
| 3 (Stripe, test keys only) | `STRIPE_TEST_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`; `STRIPE_API_KEY` for the Stripe CLI only | [stripe-cli.env.example](../operations/staging/stripe-cli.env.example) |
| 3 and 7 (mail) | `MAIL_TRANSPORT`, `SMTP_*`, `MAIL_FROM`, `MAIL_ENV_LABEL`, `MAIL_SUPPORT_CONTACT`, `NOTIFY_OPERATOR_EMAIL` | staging.env.example |
| 3 (network and URLs) | `STOREFRONT_URL`, `STORE_CORS`, `ADMIN_CORS`, `AUTH_CORS`, `TRUSTED_PROXY_HOPS`, `NEXT_PUBLIC_MEDUSA_BACKEND_URL`, `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY`, `CATALOGUE_IMAGE_HOSTS` | [storefront.env.example](../operations/staging/storefront.env.example) |
| 4 (backup) | `RESTIC_REPOSITORY`, `RESTIC_PASSWORD`, `AWS_*` (B2 key) | [backup.env.example](../operations/staging/backup.env.example) |
Run the preflight and `python3 scripts/check_docs.py` after the 2c merge; any variable that 2c adds and is missing above must be added here and to the matching `.env.example`.

### Decisions this runbook relies on
- Recorded in [decisions.md](../org/registers/decisions.md): D-016 (guest checkout), D-017 (no licence key), D-019 (merge rule), D-020 (Stripe test keys only), D-032 (publication switch, lawyer or tax adviser before real sales), D-040 (governed runtime actions, four-eyes), D-041 (Medusa owns customer money, ledger append-only).
- Taken by the coordinator on 12 Dec and NOT yet in decisions.md (a lead brief must record them; treat as GUESS until then): margin floor 20 % with no category overrides and a missing cost counts as a breach; promo overrun is honoured plus an alert; HSTS without `includeSubDomains`; probe alerts go to a file on staging; SEO tags stay behind an env switch that is off; legacy handle redirects off by default; goodwill and return shipping refunds capped at shipping paid; supplier-cancelled lines count as returned for the shipping refund.

## 3. Rollback
- Application or config only: restore previous image tags and `up -d --wait` ([staging runbook 7](../operations/staging-runbook.md)).
- Release with migrations: migrations are forward-only. Stop backend, worker and storefront, restore the pre-update backup, start previous tags, smoke test, then re-activate the pause (same runbook, section 7 and 10).
- Fast containment before any rollback: use the pause switch to stop checkout, publishing, supplier submission and order emails ([incident-response.md](../operations/incident-response.md)). Prefer pause first, then decide on rollback.
- Money already taken: refunds go through the governed refund flow with four-eyes approval, never directly in the Stripe dashboard unless incident response says so.

## 4. What stays off until the owner approves explicitly
- Live Stripe keys and live-mode webhooks (test keys only; [D-020](../org/registers/decisions.md)).
- Real orders, including the owner's own test purchase with a real card.
- Ads and any paid service (budget is EUR 0).
- Customer messages (marketing mail, support sends) and consent mailers to real people.
- Production deploys, store publication per store, and public DNS cut-over.
- Customer accounts (guest checkout only, [D-016](../org/registers/decisions.md)) and any Medusa licence key or Enterprise feature ([D-017](../org/registers/decisions.md)).
Each approval should name the item, the store and the date, and be recorded in [decisions.md](../org/registers/decisions.md).

## 5. First 48 hours after go
Watch the alerts and the owner overview; do one backup check per day; keep the pause switch within reach; review the first orders by hand (totals, VAT, invoice, shipping) before enabling more stores.
