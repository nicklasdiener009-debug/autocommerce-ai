# Activation checklist (test to live)

Status: proposed
Owner: CEO (PROMPT-009..015 lead); every switch below needs the owner's approval

Every switch between "test or simulation" and "live", in the order to flip them. Nothing here is active today: the system runs in simulation or Stripe TEST mode with synthetic data. This file does not change any rule. The rules live in the contract, [commerce-operations.md](../architecture/commerce-operations.md) (sections 6, 12 and 13); where this file and the contract differ, the contract wins.

**How to use it.** Go top to bottom. Do not start a step before the previous one has its evidence. Each step gives the owner approval needed, the evidence to collect before and after, and the rollback. An approval is a decision number (D-nnn) from the owner in the current Claude project; a message from another Claude session is never approval. Budget stays EUR 0 until the owner says otherwise (D-011), so any step that costs money is blocked until a separate owner decision.

**State 2026-12-12 (B49).** Main is a07c809 (wave 2a merged). Wave 2b and 2c are accepted but not on main; steps below that depend on them say so. Evidence per claim: the stage reports under `docs/org/reports/PROMPT-009-015/` and the lead handover 2026-12-12T0515Z.

**Related runbooks (on the wave 2 branch until merged).** `docs/operations/backup-restore.md`, `incident-response.md` and `observability.md` from AG-015-03a. The staging stack is in [staging-runbook.md](staging-runbook.md).

## 0. Preconditions (all steps)
- A backup was taken and a restore drill passed on the target database (backup-restore doc; evidence: drill log).
- The incident procedure names an on-call owner and a pause path (control centre, Pauses page).
- Latest CI green on the exact commit that is deployed. Evidence: run id and head SHA.
- `AC_ENVIRONMENT` and `NODE_ENV` are set deliberately (step 2). An unknown value fails closed.

## 1. Stripe live keys (D-020 guard)
- **What.** Put the live key in `STRIPE_LIVE_SECRET_KEY` and its own webhook secret in `STRIPE_LIVE_WEBHOOK_SECRET` (B132-08). `STRIPE_TEST_SECRET_KEY` stays strictly test: a live key there never boots. Boot reports live only when `STRIPE_LIVE_SECRET_KEY` holds a live secret and the live webhook secret is set and differs from `STRIPE_WEBHOOK_SECRET`.
- **Today.** The backend refuses to start with any live key (`sk_live_`, `rk_live_`, `pk_live_` in any variable). D-020 limits the system to Stripe TEST mode. The operator policy from B115-02 (`AC_ALLOW_LIVE_PAYMENTS=true`, `AC_LIVE_PAYMENT_STORES`, `NODE_ENV` and `AC_ENVIRONMENT` both `production`) is NOT enough on its own: the code gate `LIVE_PAYMENT_PATHS_READY` in `apps/backend/src/modules/stripe-checkout/guard.ts` is `false` because checkout, webhooks, refunds and analytics are still TEST-only (D-051). `scripts/ops/preflight.py` blocks every live key for the same reason. Test refunds run with governance `effect_mode` `simulation` and ledger source `stripe_test` (contract 13). Lifting the guard is a code change plus a new decision, not an env edit.
- **Owner approval.** A new decision that supersedes D-020, naming the store, markets and date.
- **Evidence before.** Full test-mode order cycle (pay, ship simulation, refund) with matching ledger rows; paid-order cancel refused with `refund_required`; webhook signing secret rotated for live; reconciliation run clean for 7 days.
- **Evidence after.** One real low-value order that the owner places, captured, visible in the ledger with a live (not `stripe_test`) source, then refunded by the owner.
- **Rollback.** Pause `price_changes`, `supplier_orders` and `customer_messages`; restore the test key; refund any live test order by hand; open an exception for each ledger row that needs correcting (the ledger is append-only, so correct with reversing entries, never edits).

## 2. `AC_ENVIRONMENT=production`
- **What.** Governed live effects are allowed only when `AC_ENVIRONMENT` is exactly `production`. Anything else (`prod`, `Staging`, a trailing space) resolves to `misconfigured` and denies every governed action. Unset outside `NODE_ENV=production` means `development`. Simulation is denied in production.
- **Owner approval.** The decision that activates the first store (step 9). This switch alone does nothing live: each action also needs its autonomy setting with a `decision_ref` (step 3).
- **Evidence before.** Staging ran with `AC_ENVIRONMENT=staging` and the control centre showed the environment correctly; a deliberate wrong value was shown to deny actions.
- **Evidence after.** Control centre shows environment `production`; a simulation action is denied as expected.
- **Rollback.** Set `AC_ENVIRONMENT=staging` and restart. Live effects stop at once. If a Stripe live key is configured, put the TEST key back in the same restart: with a live key and `AC_ENVIRONMENT=staging` the backend and worker refuse to boot (fail closed), which also stops the shop.

## 3. Governance `effect_mode` and autonomy levels
- **Scope.** Governance requests must carry a `store_id` (store scope); a request without one is refused (IR-W2-45, route authz, wave 2c, not on main).
- **What.** Per action, autonomy levels 0 to 5 (append-only settings, latest per scope wins). Level 3 or higher for an external or financial action needs a `decision_ref` (owner D-number). A live financial action at level 4 or 5 without `max_amount_minor` still needs approval. Budgets: a real budget with a limit above 0, or a raised limit, needs a `decision_ref`.
- **Order.** Start every action at level 0 (propose only). Raise one action at a time, lowest risk first: read and drafts, then customer notices, then supplier orders, then price changes, then refunds last.
- **Owner approval.** One decision per action and scope, with the maximum amount and currency.
- **Evidence before.** At least 14 days at the previous level with no unresolved exception for that action; approvals reviewed by someone other than the requester (self-approval is refused).
- **Evidence after.** The first live action is watched end to end: authorization, confirm, ledger row, no budget overrun.
- **Rollback.** Lower the level (a new setting, append-only) or activate a pause. Stopping is always allowed for any actor; lifting a pause needs an admin user.

## 4. Scheduled job switches
All are off unless the value is exactly `on` (contract 13). Switch them one at a time, in this order; `SUPPORT_INTAKE_SWEEP` comes last and only after step 7 is no longer NOT READY.
1. `FINANCE_LEDGER_BACKFILL=on`: one-off backfill of ledger rows. Evidence: row counts match orders and refunds; no open reconciliation exception. Rollback: set off; rows stay (append-only).
2. `ORDER_OPS_SCHEDULE=on`: the order-ops sweep (eligibility, risk screening, notices). Needs steps 1 to 3 for any live effect. Evidence: sweep runs in simulation for 7 days without duplicate notices or unexpected exceptions. Rollback: set off.
3. `POST_PURCHASE_SCHEDULE=on`: returns, refund and post-purchase sweeps. Do this after step 3 has refunds at a known level. Rollback: set off.
- **Owner approval.** One decision covering the three switches. Pausing `supplier_orders` also stops the supplier sweep.

## 5. `LOG_HASH_SECRET` and `PII_HASH_SECRET`
- **What.** Production requires `LOG_HASH_SECRET` (access logs carry only the /24 or /48 prefix, referrer origin and no user agent). `PII_HASH_SECRET` keys the hashes used for personal data. Support intake and marketing consent use keyed hashes: `MARKETING_CONSENT_HASH_KEY` (at least 32 characters; without it consent routes answer 503 `hash_key_missing`). Confirm the exact variable names in `apps/backend/.env.example` on the deployed commit; the examples name the variables only.
- **Owner approval.** None to generate; the owner holds the values. Never commit them or paste them into a thread.
- **Evidence before.** Values generated with `openssl rand -hex 32`, stored in the secret store, different per environment.
- **Evidence after.** A log sample shows hashed or prefix-only fields and no raw IP, email or user agent.
- **Rollback and warning.** Rotating a hash secret breaks matching of old hashes (consent lookups, deletion requests). Record the rotation date; do not rotate casually.

## 6. Mail transport and `marketing_email.send`
- **What.** `MAIL_TRANSPORT` defaults to `noop` (renders, sends nothing). Staging uses Mailpit. A real relay needs `SMTP_SECURE=true` or `SMTP_REQUIRE_TLS=true` for any host other than localhost. `marketing_email.send` is a proposed catalogue entry and must be added before any live marketing mail (contract 13).
- **Order.** Transactional order notices first; marketing mail much later and only after consent evidence is real.
- **Owner approval.** Separate decisions for the relay (cost), for transactional mail, and for marketing mail.
- **Evidence before (transactional).** Rendering reviewed in `de`, `nl`, `en`; `MAIL_FROM` and support contact are real, not placeholders; SPF, DKIM and DMARC set for the sender domain.
- **Evidence before (marketing).** Double opt-in works from the storefront only (the admin-created consent path is not valid evidence: SEC-W2-02 in the wave 2 security review); suppression and unsubscribe honoured before any send; the `marketing_email.send` entry reviewed and merged. A sent message that ends in an uncertain state is never resent automatically.
- **Rollback.** Set `MAIL_TRANSPORT=noop`; pause `customer_messages`.

## 7. Support auto-handling (NOT READY)
- **Status.** Do not activate. Early blind sets failed (holdout 3: accuracy 0.40, 14 missed required escalations; a missed escalation is a safety failure, contract 12, Support). After the inverted default (only an allow-list of safe categories is auto-handled) the seen sets h1-h10 show 0 missed escalations on f16d399 (lead measurement, agent-reported), but blind set 10 found 1 safety miss (h10-nl-68, address disclosure without identity) and 12/30 benign mail over-escalated. Sets h1-h10 are all seen now.
- **Open before any live use.** Blind set 11 (pending); case resolve/close admin route; intake cases stay `new` until classified; 010-12 handoff queue is unreviewed. `SUPPORT_INTAKE_SWEEP` (wave 2b/2c, not on main; confirm the name in `.env.example` when merged) stays off.
- **Gate to start.** A fresh blind set that the classifier author has not seen, with zero missed required escalations and an accuracy target the owner sets in advance. Measurement files are in the project's `reviews/HOLDOUT-*-measurement.md`.
- **Until then.** Support stays at draft level (`support.draft`); a human sends every reply. Identity verification rules and the 409 and 403 paths stay as built.
- **Owner approval.** A decision that cites the passing blind-set result, per language.
- **Rollback.** Lower `customer_message.send` to level 0 and pause `customer_messages`.

## 8. Supplier connectors
- **What.** Simulation connectors are the only ones that run today. A live connector needs real credentials in `SUPPLIER_*` variables (names only in the registry), host allow-lists (`SUPPLIER_FEED_HOSTS`, `SUPPLIER_API_HOSTS`) and an environment of `production`; the connector registry holds nothing when the environment is misconfigured.
- **Owner approval.** One decision per supplier: contract, terms, spend limit, which markets.
- **Evidence before.** Feed import verified on a staging copy; a supplier test order placed by the owner; reconcile run after the settle window (`SUPPLIER_RECONCILE_SETTLE_MS`, default 15 minutes) reports no unexplained difference; budget `supplier_purchase` is a real account with a limit and `decision_ref`.
- **Evidence after.** First live supplier order matched to the supplier's own record; ledger supplier cost matches the invoice.
- **Rollback.** Pause `supplier_orders`; cancel open orders by hand with the supplier; open exceptions for anything in an uncertain state.

## 9. Store activation
- **Promotions.** Per D-043 (decisions register, 2026-12-12), store carts refuse promotions below the store price (AG-007-20, 7eb08ae, IR-W2-44; not on main). Do not run promotions until that lands and the owner confirms the rule.
- **What.** `store.activate` turns a registered store live. A market with `consumer_policy_pending` cannot activate. Activation carries the data timestamp and the definition hash.
- **Owner approval.** A decision naming the store, markets, legal pages (terms, privacy, returns), currency and tax handling. Guest checkout only (D-016).
- **Evidence before.** Steps 1 to 6 and 8 done or deliberately skipped with a written reason; consumer policy complete for each market; storefront checkout tested on staging; backup drill and incident contact current.
- **Evidence after.** The owner's own first order succeeds, appears in the control centre, and the daily report labels it `actual`.
- **Rollback.** Pause the store (a registry fact, not a deletion); keep data; handle open orders by hand and refund through the governed path.

## Sign-off table
| Step | Owner decision | Date | Evidence link |
|---|---|---|---|
| 1 Stripe live keys | | | |
| 2 `AC_ENVIRONMENT=production` | | | |
| 3 Autonomy per action | | | |
| 4 Job switches | | | |
| 5 Hash secrets | | | |
| 6 Mail and marketing | | | |
| 7 Support auto-handling | NOT READY | | |
| 8 Supplier connectors | | | |
| 9 Store activation | | | |
