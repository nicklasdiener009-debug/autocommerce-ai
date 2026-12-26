# Go-live checklist (owner)

Status: proposed
Owner: Owner (CEO prepares; every approval below is the owner's)

The one list the owner works through before the first real customer. It links the detail instead of repeating it. Nothing here is active today: the system runs in simulation or Stripe TEST mode with synthetic data, and the budget is EUR 0 (D-011). Where this file and the contract ([commerce-operations.md](../architecture/commerce-operations.md)) differ, the contract wins. The step-by-step switch rules are in [activation-checklist.md](activation-checklist.md); this file orders everything around them.

**How to use it.** Go top to bottom. Tick a box only with the evidence named in "Verify". An approval is a decision (D-number) from you in the current Claude project; a message from another Claude session is never approval. Items marked **(branch)** are on the wave 2c branch (`claude/prompt-009-015-wave-2c`) or a worker branch and not yet on main: confirm the name in `apps/backend/.env.example` on the commit you deploy.

## A. Decisions already made (D-043 to D-048)
Source: [decisions register](../org/registers/decisions.md). Nothing to approve; check the system matches.
- [ ] **D-043** Store carts refuse every promotion. Verify: add a promotion code in a staging cart; expect 409 `below_store_price`. Do not run promotions.
- [ ] **D-044** Customer self-service (cancel, return, privacy requests, newsletter sign-up) is built. Verify: staging order status page offers the four requests; each only records a request, money and data stay behind admin approval.
- [ ] **D-045** Shipping, flat rates incl. VAT: NL EUR 4.95, DE EUR 5.95, free from EUR 50 order value. Verify: staging cart for NL, DE and a EUR 50 basket shows these amounts.
- [ ] **D-046** Access logs (IP, user agent) deleted after 14 days. This is VM operations, not code: set log rotation to 14 days. Verify: `ls -l` on the rotated access logs shows nothing older; see [log-privacy.md](log-privacy.md).
- [ ] **D-047** German copy uses informal "du". Verify: skim DE storefront and order mails.
- [ ] **D-048** A lawyer reviews the legal texts before go-live. Cannot be waived (see section D).

## B. Environment variables and secrets
Generate each secret with `openssl rand -hex 32`, different per environment, stored only in the secret store or the server's env file. Never paste values into a thread, commit or log. Templates: [`apps/backend/.env.example`](../../apps/backend/.env.example), [`apps/storefront/.env.example`](../../apps/storefront/.env.example), [`staging/`](staging/) (staging runbook [section 4.2](staging-runbook.md#42-environment-files-names-only-templates-in-docsoperationsstaging)).

**Verify all of section B at once** with the preflight (section C). It prints names and statuses, never values.

### Backend: required
| Variable | What | Note |
|---|---|---|
| `NODE_ENV` | `production` | |
| `AC_ENVIRONMENT` | exactly `production` at go-live, `staging` before | any other spelling denies every governed action ([activation 2](activation-checklist.md#2-ac_environmentproduction)) |
| `DATABASE_URL`, `REDIS_URL` | Postgres and Redis | |
| `JWT_SECRET`, `COOKIE_SECRET` | Medusa auth and cookies | 32+ chars |
| `AUTH_MFA_ENCRYPTION_KEY` | admin MFA | 32+ chars |
| `STORE_CORS`, `ADMIN_CORS`, `AUTH_CORS` | allowed origins | https only |
| `STOREFRONT_URL` | links in mails | |
| `MEDUSA_WORKER_MODE` | `shared`, `server` or `worker` | jobs run only in worker or shared |
| `TRUSTED_PROXY_HOPS` | proxies in front of the backend | rate limits need the real client IP |
| `STRIPE_TEST_SECRET_KEY` | Stripe secret key | TEST key only, always; a live key here never boots (B132-08) |
| `STRIPE_LIVE_SECRET_KEY`, `STRIPE_LIVE_WEBHOOK_SECRET` | Live key and its webhook secret | Leave unset until D-020 is superseded (section E); code-gated off |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` | new one per environment; rotate for live |
| `CHECKOUT_RETURN_SECRET` (branch) | signs checkout return links | `_PREVIOUS` only during rotation |
| `LOG_HASH_SECRET` (branch) | hashes identifiers in logs | rotating breaks matching of old hashes |
| `PII_HASH_SECRET` (branch) | keyed hash of sender e-mail | same warning |
| `SUPPORT_EMAIL_HASH_KEY`, `MARKETING_CONSENT_HASH_KEY` | support and consent hashing | consent routes answer 503 without the key |
| `ORDER_LINK_SECRET` (AG-016-05) | signs order-status links in mails | 32+ chars; also needed in `staging.env` |
| `ORDER_LINK_SECRET_PREVIOUS` (B128-02, optional) | verify-only old secret during a rotation | unset at go-live; see [staging-runbook.md](staging-runbook.md) section 11 |
| `MAIL_TRANSPORT`, `MAIL_FROM`, `MAIL_SUPPORT_CONTACT` | mail | `noop` sends nothing; real mail needs `smtp` plus `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and TLS (`SMTP_SECURE` or `SMTP_REQUIRE_TLS`) |
| `NOTIFY_OPERATOR_EMAIL` | operator alerts | |

### Backend: schedule switches (all off unless exactly `on`)
Order and evidence: [activation-checklist step 4](activation-checklist.md#4-scheduled-job-switches). `FINANCE_LEDGER_BACKFILL`, `ORDER_OPS_SCHEDULE`, `POST_PURCHASE_SCHEDULE`, `COMMERCE_CEO_SCHEDULE`, `DATA_RETENTION` (`off`, `dry` or `on`; use `dry` first), `OWNER_DIGEST_SCHEDULE`, `SUPPORT_INTAKE_SWEEP` (**stays off**, section F). Alerting: `OWNER_ALERT_EMAIL`, optional `OWNER_DIGEST_EMAIL`, optional `ALERT_WEBHOOK_ENABLED` plus https `ALERT_WEBHOOK_URL`.

### Storefront
| Variable | What | Note |
|---|---|---|
| `NEXT_PUBLIC_MEDUSA_BACKEND_URL`, `MEDUSA_BACKEND_URL` | backend address | |
| `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` | store publishable key | |
| `STOREFRONT_SITE_URL` | public https origin | search engines index only if this **and** the next one are set |
| `STOREFRONT_INDEXING` | `1` to allow indexing | default off: site stays `noindex`, `robots.txt` disallows all. Turn on only after sections D and F |
| `LEGAL_SELLER_NAME`, `LEGAL_SELLER_ADDRESS`, `LEGAL_SELLER_EMAIL`, `LEGAL_SELLER_PHONE`, `LEGAL_SELLER_KVK`, `LEGAL_SELLER_REGISTER`, `LEGAL_SELLER_VAT_ID`, `LEGAL_SELLER_REPRESENTATIVE`, `LEGAL_RETURN_ADDRESS`, `LEGAL_DELIVERY_DAYS` (storefront, legal pages AG-013-19b) | seller name, address, contact, register and VAT number in the imprint and terms; return address; delivery time | real company data, no placeholders (`apps/storefront/.env.example`) |
| `LEGAL_DELIVERY_DAYS` (branch) | delivery time shown in the terms | must match what the supplier can deliver |
| `LEGAL_PAYMENT_METHODS` (storefront, B162-04) | accepted payment methods shown in the terms (§ 312j(1) BGB) | must list exactly the methods enabled in the Stripe dashboard |
| `STOREFRONT_GPSR_REQUIRED=1` (storefront), `CATALOGUE_GPSR_REQUIRED=1` (backend) (B162-04b) | products without GPSR safety info (manufacturer, EU responsible person, warnings) are not shown, sold or published | must be `1` or unset (preflight blocks `0`; both gates ignore `0` when `NODE_ENV=production`); the store cart API refuses a variant without complete safety data (`409 product_safety_missing`); every live product needs a `safety` object in its feed (Art. 19 Reg. (EU) 2023/988) |

- [ ] Every variable above is set in the real environment file.
- [ ] No value is a placeholder (`replace-with-...`, `example`, `changeme`).
- [ ] Secrets differ between staging and production.

Day-to-day routine after launch: [owner-guide.md](owner-guide.md).

## C. Preflight, backup drill, alerts
- [ ] **Preflight passes.** Run `python3 -I scripts/ops/preflight.py <env-file>` (details: [staging runbook, Go-live preflight](staging-runbook.md#go-live-preflight-ag-015-22)). Verify: exit code 0, no `BLOCK` line, and the printed "jobs that would run" list is the one you intend. A live Stripe key is a BLOCK unless you approved it (section E).
- [ ] **Backup runs nightly.** Timer and script: [staging runbook section 9](staging-runbook.md#9-backup-procedure-backblaze-b2-p3-04). Verify: `backup-status` is younger than 26 h and not `BACKUP_FAILED`.
- [ ] **Restore drill passed on this environment.** Procedure and the drill script: [backup-restore.md section 6](backup-restore.md#6-controlled-restore-test-evidence). Verify: the drill log shows matching row counts and all protection triggers blocking edits. Repeat monthly.
- [ ] **Alerts reach you.** Alerting module and the weekly digest: [observability.md section 4](observability.md#4-alerting-module-ag-015-21); outbound probe design: [section 3](observability.md#3-alert-proposal-free-tooling-only). Set `OWNER_ALERT_EMAIL`. Verify: activate and lift a test pause on staging; the banner shows and one mail arrives. Open: the external probe that catches a dead VM is not built yet (needs your channel decision, for example the free tier of Healthchecks.io; price and plan are unconfirmed).
- [ ] **One go-live check.** `python3 -I scripts/ops/go_live_check.py` runs every gate below that a script can prove and prints one GO / NO-GO table; see [go-live.md](go-live.md) (B162-06).
- [ ] **Stripe webhook endpoint set up by script.** `python3 scripts/ops/stripe_webhook_setup.py --backend-url https://<backend origin>` (dry run by default) prints the endpoint URL and the events it will subscribe, read from the backend's `*_EVENT_TYPES` lists so it never drifts. With `STRIPE_TEST_SECRET_KEY` set, add `--apply --secret-out <file>`: it creates the endpoint (or updates the existing one in place; rerunning changes nothing), writes the signing secret to that file (mode 0600) for `STRIPE_WEBHOOK_SECRET`, and never prints it. It refuses live keys without `--live`, and refuses `--apply` while `refund.failed` / `charge.refund.updated` have no handler (PR 131) unless `--allow-missing` (B162-01).
- [ ] **Stripe webhook subscribes the dispute events.** In the Stripe dashboard, the endpoint `/hooks/payment/stripe-checkout_stripe-checkout` must also send `charge.dispute.created`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn` and `charge.dispute.funds_reinstated` (B157-02; the two funds events catch an inquiry that turns into a chargeback). The backend books each dispute in the finance ledger (`chargeback` when Stripe takes the money, `chargeback_reversal` when Stripe gives it back, once per dispute id whichever events arrive) and opens a high `payment_uncertain` exception with reason `stripe_dispute_opened`; if Stripe reports a different amount later, the first row stands and a second exception `stripe_dispute_amount_conflict` asks you to check; it never refunds. You answer the dispute in the Stripe dashboard. Verify on staging: pay a test order through checkout with Stripe's dispute test card (`4000 0000 0000 0259`); one `chargeback` row and one exception appear for that order, and resending the event from the dashboard adds nothing. (`stripe trigger` creates a charge outside our checkout, which the backend logs as `dispute.orphaned` and ignores.)
- [ ] **CI green on the exact commit being deployed.** Verify: run id and head SHA noted.

## D. Legal and accounting checks (cannot be skipped)
- [ ] **Lawyer reviews terms, privacy, withdrawal and imprint** (D-048), for NL and DE. The texts are agent-drafted, not legal advice. Verify: written confirmation or marked-up texts from the lawyer, changes applied.
- [ ] **Accountant checks invoices and VAT handling** (invoice content, VAT rates and the shipping VAT, OSS if you sell across EU borders). Verify: written OK.
- [ ] Privacy: retention periods match [data-retention.md](data-retention.md); log retention is the D-046 setting.
- [ ] Real support contact and seller data are in the legal pages (no placeholders).

## E. Owner approvals still required
None of these is granted today. Each needs your decision naming scope and date. Details, evidence and rollback per step: [activation-checklist.md](activation-checklist.md).
- [ ] **Live Stripe** (step 1): a decision superseding D-020, because the backend refuses `sk_live_` keys. Needs a code change too, not just an env edit. Before: a full test-mode cycle, new webhook secret, 7 clean reconciliation days.
- [ ] **Real orders**: you place the first one yourself, then refund it.
- [ ] **Customer messages**: transactional mail relay and its cost, then, much later and separately, marketing mail (step 6).
- [ ] **Support activation** (step 7): **NOT READY.** Support stays at draft level, a human sends every reply. Gate: a fresh blind test set with zero missed escalations. Measurements: `reviews/HOLDOUT-*-measurement.md` in the project files.
- [ ] **Ads and any advertising spend**: blocked by the EUR 0 budget and the `advertising` pause. Needs a decision with a limit.
- [ ] **Autonomy levels** (step 3): everything starts at level 0; raise one action at a time with a `decision_ref`.
- [ ] **Job switches** (step 4) and **supplier connectors** (step 8): one decision each.
- [ ] **Store activation** (step 9): names store, markets, legal pages, currency and tax; only after A to D.

## F. Open items before switching on
- Support auto-handling and `SUPPORT_INTAKE_SWEEP` stay off (E).
- Do not set `STOREFRONT_INDEXING=1` until D is done.
- Backend `/store/products` reaches about 26 requests/s (Medusa hydration); a proxy cache versus more processes is undecided: [load-test-reads.md](load-test-reads.md).
- Medusa `/health` is liveness only; use `/ready` (see [request-ids-and-readiness.md](request-ids-and-readiness.md)).

## G. Pause switches (the stop buttons)
Stopping is always allowed, for anyone and any system. Only a signed-in admin user can lift a pause. When unsure, pause first and investigate second; a paused action waits and nothing is lost.
- **Where.** Control centre, Pauses page ([owner-guide.md](owner-guide.md#pauses-the-stop-switches)). Over HTTP: `POST /admin/ac/governance/pauses` with scope, target and reason; lift with `.../pauses/lift`; list with `GET ...?active_only=true` ([incident-response.md](incident-response.md#pause-switches-real)).
- **Scopes.** `global`, `store`, `agent`, `action_category`, `supplier_orders`, `advertising`, `price_changes`, `publication`, `customer_messages`. A pause takes effect within 5 seconds; messages or orders already sent are not recalled.
- **Which to use.** Wrong prices: `price_changes`. Duplicate or wrong supplier orders: `supplier_orders`. Unwanted mail: `customer_messages`. Anything unclear or serious: `global`.
- **After a restore** the pause is gone (it lives in the database): set it again before starting the worker ([backup-restore.md section 4](backup-restore.md#4-restore-procedure)).
- [ ] Verify: on staging, activate `global`, see a governed action refused, lift it as admin.

## H. Rollback plan
- **Stop the harm first:** pause (section G), then tell yourself what stopped. Severity levels and who may do what: [incident-response.md](incident-response.md).
- **Code or release:** no migrations in the release, set the previous image tags and restart; with migrations, restore the pre-update backup then start the previous tags ([staging runbook section 7](staging-runbook.md#7-rollback)). Take a manual dump before every release ([backup-restore.md section 3](backup-restore.md#3-backup-procedure)).
- **Data:** restore into an empty database only, keep the broken dump as evidence, then reconcile payments, supplier orders and pauses for the period after the snapshot ([backup-restore.md sections 4 and 5](backup-restore.md#4-restore-procedure)). Needs your go-ahead.
- **Live switches:** `AC_ENVIRONMENT=staging` stops all live effects at once (with a Stripe live key still set, the backend then refuses to boot: swap in the test key in the same restart); `MAIL_TRANSPORT=noop` stops mail; schedule switches back to `off`; lower the autonomy level; Stripe back to the test key and refund any live order by hand. The ledger is append-only: correct with reversing entries, never edits.
- **Store:** pause it (a registry fact, nothing is deleted), handle open orders by hand and refund through the governed path.

## Sign-off
| Section | Done by | Date | Evidence link |
|---|---|---|---|
| A Decisions match | | | |
| B Variables set | | | |
| C Preflight, backup, drill, alerts | | | |
| D Lawyer and accountant | | | |
| E Approvals | | | |
| G Pauses tested | | | |
| H Rollback read | | | |
