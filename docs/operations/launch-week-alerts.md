# Launch-week alerts: dry run

Status: proposed
Owner: CEO (B125-05)

Dry run of the question "what must wake the owner in launch week, and does each signal have a test and a runbook entry?". It is a paper exercise on the code of `main`: nothing was run in production or staging, no alert exists yet, and no message was sent. The probe and delivery design is in [observability.md](observability.md) section 3 (not repeated here); responses are in [incident-response.md](incident-response.md) and [troubleshooting.md](troubleshooting.md).

**Method.** Every `formatLog(scope, event, ...)` call site and every `ops_exception` kind was listed from `apps/backend/src`, then checked by grep for a spec that names it and a doc that explains the response. "Test" means a spec asserts the line or the behaviour behind it, not that the alert path was exercised end to end (it cannot be: no probe exists).

## 1. Pages the owner in launch week (P1: now, P2: same day)
| # | Signal | Class | Test | Runbook |
|---|---|---|---|---|
| 1 | `[stripe-webhook] payment.amount_mismatch`, `payment.binding_mismatch`, `payment.orphaned` | P1 money | yes | troubleshooting "Webhook delivery failure", "Payment pending too long" |
| 2 | `[notifications] payment.unreconciled` (job and subscriber) | P1 money | yes (8 specs) | troubleshooting "Payment pending too long" |
| 3 | `[notifications] detection.failed`, `detection.truncated` | P1 (the P1 detector itself is blind) | yes | observability only: **gap A1** |
| 4 | `[stripe-webhook] webhook.rejected` burst (more than 5 in 15 min), `webhook.dedupe_unavailable`, `webhook.lookup_failed` | P2 | **none** (untested at B125-05, fixed in B126-04) | troubleshooting "Webhook delivery failure" |
| 5 | `[checkout] start.failed`, `attention.emit_failed`, `attention.mark_failed` | P2 (customers cannot pay, or an attention flag is lost) | `start.failed` yes; attention lines **none** (fixed in B126-04) | observability inventory only: **gap A1** |
| 6 | `[order-status] stripe_unavailable` | P2 | yes | troubleshooting "Stripe unavailable" |
| 7 | `[supplier_order] event.emit_failed`, `exception.open_failed` | P1 (a supplier problem may stay invisible) | yes | **gap A1** |
| 8 | Open `ops_exception` of severity critical; kinds `payment_uncertain`, `supplier_submission_uncertain`, `refund_failed`, `reconciliation_discrepancy`, `budget_overrun` | P1 | yes (module specs) | incident-response sections 3-4 |
| 9 | Other exception kinds (`supplier_rejected`, `no_eligible_supplier`, `inventory_shortage`, `price_changed`, `shipment_delayed`, `tracking_missing`, `cancellation_conflict`, `risk_review`, `governance_denied`, `operating_cycle_failed`) older than 24 h | P2 daily digest | yes | contract 4.6 |
| 10 | `[supplier-sync] supplier_sync.run_abandoned`, `state_update_failed`, `supplier_http_failed`; `supplier.health` failing | P2 | `state_update_failed` yes; `run_abandoned`, `supplier_http_failed` **none** (untested at B125-05, fixed in B126-04) | **gap A1** |
| 11 | `[finance_ledger] producer.record_failed`, `producer.read_failed`, `backfill.failed` | P2 (revenue not booked) | record/read yes; `backfill.failed` **none** | **gap A1** |
| 12 | `[validation] validation_expiry.sweep_failed` | P3 | yes | none (low) |
| 13 | `[commerce_ceo] reports.failed`, `cycles.failed`, `[marketing_ops]`/`[measurement-stripe] sync.failed`, `[pricing] alerts.failed` | P3 daily digest | `cycles.failed` **none**, rest yes | none (low) |
| 14 | `[rate-limit] rate_limit.in_memory` (Redis missing, limits per process only) and `rate_limit.unavailable` | P2 | `unavailable` yes; `in_memory` **none** | **gap A1** |
| 15 | `[support-intake] contact.hash_key_missing`, `[privacy-request] orphan_case_unflagged` | P2 (GDPR clock) | yes | none: **gap A1** |
| 16 | Host signals: `/health` down, Postgres or Redis down, `BACKUP_FAILED`, disk over 85 % | P1/P2 | n/a (probe not written) | observability section 3, staging runbook 9, troubleshooting |

## 2. Gaps found and status (B126-04)
- **A1 (docs). Closed.** Section 3 maps each line to an owner action; troubleshooting and incident-response should link here.
- **A2/A3 (tests). Closed.** Specs now assert event name and field names, and that no e-mail address leaks, for `webhook.rejected`, `webhook.dedupe_unavailable`, `webhook.lookup_failed`, `attention.mark_failed`, `attention.emit_failed`, `cycles.failed`, `backfill.failed`, `rate_limit.in_memory` (`apps/backend/src/lib/ops/__tests__/launch-alert-events.unit.spec.ts`), `supplier_sync.run_abandoned` (`schedule-metrics.unit.spec.ts`) and `supplier_http_failed` (`http.unit.spec.ts`).
- **A4 (probe). Rules written, not deployed.** [scripts/ops/launch_probe.py](../../scripts/ops/launch_probe.py) is a pure, offline rule evaluator (health result, recent log lines, job ages in, fired rules out; test: `scripts/tests/test_launch_probe.py`). It sends nothing. Collecting the inputs on the VM and delivery stay open (G2, owner decision on the channel).
- **A5 (blind spots). Narrowed.** An undelivered operator notification is already logged as `[notifications] notification.failed` and tested (`dispatch.unit.spec.ts`, gives up after MAX_ATTEMPTS); the probe now pages P1 on it. A stopped job runner is caught by the `stale_job:` rule (last run older than 15 min for `ac-detect-unreconciled-payments` and `ac-supplier-sync-scheduler`, 5 min for `ac-notification-retries`; a missing last-run value also fires). Still open: the VM must expose job last-run times (for example from `workflow_execution` or the scheduler log) to feed it.

## 3. Owner action per page
| Signal | First action |
|---|---|
| Money lines (1, 2) | Do not refund by hand. Open the exception, compare the Stripe event id with the order, follow [incident-response.md](incident-response.md) section 4. |
| `detection.*`, scheduler stale (3, A5) | Treat as P1: unreconciled payments may be unseen. Check job logs, restart the worker, then run the reconciliation. |
| Webhook burst (4) | Check the signing secret and Stripe dashboard delivery log; a burst after a secret rotation is expected. |
| Checkout start failing (5, 6) | Check Stripe status and backend `/health`; consider the pause switch ([incident-response.md](incident-response.md) section 3). |
| Held stock feed (`supplier_stock_mass_zero_held`) | Open `GET /admin/ac/suppliers/stock-holds`, compare with the supplier's own feed, release or reject the hold; stock stays unchanged until then ([observability.md](observability.md) section 3). |
| Supplier lines (7, 10) | Open the supplier page; hold new orders to that supplier if `failing`. |
| Finance lines (11) | Orders are fine, books are late: run the backfill, no customer impact. |
| Rate limit in memory (14) | Redis is down or not configured: restore it; abuse limits are weaker meanwhile. |
| GDPR lines (15) | Handle the request within the legal period; see the privacy runbook. |

## 4. Verdict
For a first launch week the money and supplier paths are covered by tests and (for money) runbook text; the main risk is not a missing test but that **nothing watches these lines yet** (A4). Recommended before launch: collect the probe inputs on the VM and choose the delivery channel (owner decision, G2).

## Change log
- 2026-12-19 B160-08: probe rules `supplier_http_failed` and `stock_mass_zero_held` (P2) added with a test and a runbook row. Still open: no `dispute` log line exists on `main` (the dispute webhook is on PR 129; add a probe rule when it merges), and ledger drift is covered only by the in-app `reconciliation_mismatch` alert and the `reconciliation_discrepancy` exception, not by a probe log rule.
- 2026-12-12 B125-05: created.
- 2026-12-12 B126-04: specs for the untested events, offline probe rules, stale-job and undelivered-notification rules.
