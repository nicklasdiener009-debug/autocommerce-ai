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
| 4 | `[stripe-webhook] webhook.rejected` burst (more than 5 in 15 min), `webhook.dedupe_unavailable`, `webhook.lookup_failed` | P2 | **none** (**gap A2**) | troubleshooting "Webhook delivery failure" |
| 5 | `[checkout] start.failed`, `attention.emit_failed`, `attention.mark_failed` | P2 (customers cannot pay, or an attention flag is lost) | `start.failed` yes; attention lines **none** (**gap A3**) | observability inventory only: **gap A1** |
| 6 | `[order-status] stripe_unavailable` | P2 | yes | troubleshooting "Stripe unavailable" |
| 7 | `[supplier_order] event.emit_failed`, `exception.open_failed` | P1 (a supplier problem may stay invisible) | yes | **gap A1** |
| 8 | Open `ops_exception` of severity critical; kinds `payment_uncertain`, `supplier_submission_uncertain`, `refund_failed`, `reconciliation_discrepancy`, `budget_overrun` | P1 | yes (module specs) | incident-response sections 3-4 |
| 9 | Other exception kinds (`supplier_rejected`, `no_eligible_supplier`, `inventory_shortage`, `price_changed`, `shipment_delayed`, `tracking_missing`, `cancellation_conflict`, `risk_review`, `governance_denied`, `operating_cycle_failed`) older than 24 h | P2 daily digest | yes | contract 4.6 |
| 10 | `[supplier-sync] supplier_sync.run_abandoned`, `state_update_failed`, `supplier_http_failed`; `supplier.health` failing | P2 | `state_update_failed` yes; `run_abandoned`, `supplier_http_failed` **none** (**gap A2**) | **gap A1** |
| 11 | `[finance_ledger] producer.record_failed`, `producer.read_failed`, `backfill.failed` | P2 (revenue not booked) | record/read yes; `backfill.failed` **none** | **gap A1** |
| 12 | `[validation] validation_expiry.sweep_failed` | P3 | yes | none (low) |
| 13 | `[commerce_ceo] reports.failed`, `cycles.failed`, `[marketing_ops]`/`[measurement-stripe] sync.failed`, `[pricing] alerts.failed` | P3 daily digest | `cycles.failed` **none**, rest yes | none (low) |
| 14 | `[rate-limit] rate_limit.in_memory` (Redis missing, limits per process only) and `rate_limit.unavailable` | P2 | `unavailable` yes; `in_memory` **none** | **gap A1** |
| 15 | `[support-intake] contact.hash_key_missing`, `[privacy-request] orphan_case_unflagged` | P2 (GDPR clock) | yes | none: **gap A1** |
| 16 | Host signals: `/health` down, Postgres or Redis down, `BACKUP_FAILED`, disk over 85 % | P1/P2 | n/a (probe not written) | observability section 3, staging runbook 9, troubleshooting |

## 2. Gaps found
- **A1 (docs).** No single table maps log line to owner action. Section 3 below closes it; troubleshooting and incident-response should link here.
- **A2 (tests).** No spec asserts `webhook.rejected`, `webhook.dedupe_unavailable`, `webhook.lookup_failed`, `supplier_sync.run_abandoned`, `supplier_http_failed`, `backfill.failed`, `cycles.failed`, `rate_limit.in_memory`. Adding them is backend work (apps/backend is out of this brief's docs scope), proposed as one small follow-up brief.
- **A3 (tests).** `attention.emit_failed` and `attention.mark_failed` are untested.
- **A4 (design).** Nothing reads these log lines yet: the probe in observability section 3 is still only a design (G2) and its rules cover items 1 to 3, 4 and 8 but not items 5 to 7, 10, 11, 14, 15. Add them as probe rules when the probe is written.
- **A5 (blind spots, no signal at all).** Delivery failure of the operator notification itself (a P1 page that is never delivered is silent), and a stopped scheduler (no job ran for 15 min). The dead-man's switch covers the host but not a live host with a dead job runner; add "last run of `ac-detect-unreconciled-payments` older than 15 min" as a probe rule.

## 3. Owner action per page
| Signal | First action |
|---|---|
| Money lines (1, 2) | Do not refund by hand. Open the exception, compare the Stripe event id with the order, follow [incident-response.md](incident-response.md) section 4. |
| `detection.*`, scheduler stale (3, A5) | Treat as P1: unreconciled payments may be unseen. Check job logs, restart the worker, then run the reconciliation. |
| Webhook burst (4) | Check the signing secret and Stripe dashboard delivery log; a burst after a secret rotation is expected. |
| Checkout start failing (5, 6) | Check Stripe status and backend `/health`; consider the pause switch ([incident-response.md](incident-response.md) section 3). |
| Supplier lines (7, 10) | Open the supplier page; hold new orders to that supplier if `failing`. |
| Finance lines (11) | Orders are fine, books are late: run the backfill, no customer impact. |
| Rate limit in memory (14) | Redis is down or not configured: restore it; abuse limits are weaker meanwhile. |
| GDPR lines (15) | Handle the request within the legal period; see the privacy runbook. |

## 4. Verdict
For a first launch week the money and supplier paths are covered by tests and (for money) runbook text; the main risk is not a missing test but that **nothing watches these lines yet** (A4, A5). Recommended before launch: write the probe with the rules above (owner decision on the channel, G2), and add the A2/A3 specs.

## Change log
- 2026-12-12 B125-05: created.
