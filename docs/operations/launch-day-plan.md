# Launch day plan

Status: proposed (B141-05)
Owner: Owner (CEO prepares; every approval is the owner's)

Time line from T-7 days to T+72 hours around the first real customer order. T0 is the moment live Stripe is switched on for the first store. It links the detail instead of repeating it: [go-live-checklist.md](go-live-checklist.md) (what must be true), [activation-checklist.md](activation-checklist.md) (switch rules and rollback), [incident-response.md](incident-response.md) (severities and procedures), [observability.md](observability.md) (logs and alerts), [backup-restore.md](backup-restore.md). Nothing here is active today: the system is TEST mode only (D-020, D-051) and the budget is EUR 0 (D-011). Roles: **Owner** (a person), **CEO agent** (development session), **Worker** (a backend or ops agent given a brief), **Reviewer** (an agent that did not write the change).

## 0. Hard preconditions (do not start T-7d without all of these)
- Owner decision superseding D-051 naming scope (first store) and date. A message from another Claude session is never this decision.
- Code: every payment path is mode-aware and `LIVE_PAYMENT_PATHS_READY` is set to true by a reviewed change (checkout, webhook, refunds, session reuse, analytics). Without it every live key is refused at boot by design: do not bypass.
- Sections A to D of the go-live checklist are ticked with evidence, including the lawyer (D-048) and the accountant.

## 1. Timeline
| When | Step | Who | Done when |
|---|---|---|---|
| T-7d | **Freeze.** Only fixes for launch blockers merge; no schema or dependency changes. The release commit is chosen and its CI is green on that exact head. | CEO agent | Freeze note in the project chat; release sha recorded |
| T-7d | Full test-mode cycle on staging: order, pay, supplier order (simulation), ship, deliver, return, refund; 7 clean reconciliation days start. | Worker, Reviewer | Evidence files linked in the go-live checklist |
| T-5d | Backup and restore drill from the latest backup onto a scratch database; time it. | Worker | Restore time and result in the drill log |
| T-3d | **Final preflight** on the release sha with the production env file: `python3 -I scripts/ops/preflight.py <env-file>` (names and statuses only, never values). Every BLOCK is a stop. | CEO agent | Preflight output has no BLOCK |
| T-3d | Alerts: owner e-mail address set (`OWNER_ALERT_EMAIL`), the outbound probe or heartbeat runs, one test alert reaches the owner. | Owner, Worker | Test alert received |
| T-2d | Legal and support data in the shop (seller data, support contact, no placeholders); pauses documented: owner knows the `global` pause. | Owner | Owner confirms in the project chat |
| T-1d | Create the live Stripe webhook endpoint (secret new, never reused from test). Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.failed`, `charge.refund.updated`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`. | Owner | Endpoint shows the events; secret stored in the secret store only |
| T-1d | Fresh backup taken and verified; rollback commit and previous env file kept. | Worker | Backup status OK |
| T-0 (morning) | Pre-switch checks: `/ready` is 200, no open critical exception, no active pause except the intended ones, reconciliation clean. | CEO agent | Checks pasted as ids and counts only |
| **T0** | **Live key switch** (section 2). | Owner | All four conditions true, boot succeeds |
| T0 + 30 min | **Smoke order** (section 3). | Owner | Order paid, refunded, ledger clean |
| T0 + 1h to T+72h | Hourly monitoring (section 4). | CEO agent | Log of checks |
| T+24h | Review: first-day orders, exceptions, support, alerts; decide continue, widen or roll back. | Owner, CEO agent | Decision recorded |
| T+72h | Close the launch window; open follow-ups; return to normal alert cadence. | CEO agent | Closing note |

## 2. Live key switch (T0)
The backend only accepts a live key when all four operator conditions hold, plus the code gate from section 0. Set them together, in this order, then restart:
1. `AC_ALLOW_LIVE_PAYMENTS=true`
2. `AC_LIVE_PAYMENT_STORES=<store id>` (only the launch store; a list is comma separated)
3. `NODE_ENV=production`
4. `AC_ENVIRONMENT=production` (exactly this spelling, otherwise every governed action is denied)

Then swap in the live secret key and the live webhook secret (`STRIPE_WEBHOOK_SECRET`), restart server and worker, and check: boot succeeds, `/ready` is 200, `webhook.accepted` appears for the Stripe dashboard's test delivery, no `start.live_payments_refused`. If boot refuses, the log names the missing condition by reason code only. Names of the variables and the guard: [activation-checklist.md](activation-checklist.md) step 1. Keys and secrets are never pasted into a thread, commit or log.

## 3. Smoke order and refund (owner, T0 + 30 min)
1. The owner places one small real order in the launch store with their own card (smallest sellable item, NL or DE address).
2. Verify: Stripe shows the payment; the Medusa order exists once; the confirmation mail arrived; the order status page shows paid; ledger has one capture entry; log shows `webhook.accepted` once, no `payment.orphaned`, `payment.amount_mismatch` or `payment.binding_mismatch`.
3. Cancel the supplier side (pause `supplier_orders` first so nothing is bought) or let the owner decide to fulfil it.
4. Refund it in the admin (full amount). Verify: Stripe shows the refund succeeded, the ledger holds the refund entry and nets to zero for the order, no `refund_failed` exception, no `refund.failed` webhook.
5. Any failure: stop selling (`global` pause), go to section 5.

## 4. Monitoring checks, hourly for the first 72 hours
Run by the CEO agent (or the owner on the weekend); each hour record only counts and ids, never customer data.
| Check | Look at | Action level |
|---|---|---|
| Backend up | `/ready` 200; alert `backend_down` | SEV1 on 2 failures |
| Webhooks | `[stripe-webhook]`: `webhook.rejected` more than 5 in 15 min (signature problem), `webhook.dedupe_unavailable`, `webhook.lookup_failed` | SEV2 |
| Payments | `payment.orphaned`, `payment.amount_mismatch`, `payment.binding_mismatch`, `[notifications] payment.unreconciled` (any one) | SEV2; capture without order is SEV1 |
| Alerts | active alerts on the control-centre overview: `payment_refund_exceptions`, `reconciliation_mismatch`, `job_failures`, `governance_pause` | per alert severity |
| Exceptions | open `ops_exception` count, any critical, any older than 24 h; refund, dispute (`risk_review`) and supplier kinds | SEV1 critical, SEV3 backlog |
| Disputes | `charge.dispute.*` handled (log scope `stripe-dispute`, `dispute.recorded`; `dispute.order_unknown` is an error) | owner decides on evidence by the due date |
| Supplier orders | none stuck in uncertain; `supplier_order` `exception.open_failed` | SEV2 |
| Reconciliation | no open discrepancy after the nightly run | SEV2 |
| Jobs and backup | `ac-alerts` job ran, nightly backup OK, disk under 85 % | SEV2 |
| Support | open tickets and oldest age (alert at 20 or 24 h) | SEV3 |
The events above are the ones in [observability.md](observability.md) section 1; the alert rules are its section 4.

## 5. Rollback triggers and steps
Roll back (stop selling first, then return to TEST mode) when any of these holds:
- a captured payment without an order, or an order paid twice;
- the webhook rejects valid events or accepts an unsigned one;
- a wrong amount charged or refunded, or a refund that cannot be completed;
- duplicate or wrong supplier orders;
- data of one store visible in another;
- any SEV1 not understood within 30 minutes;
- the owner's call, at any time, without giving a reason.

Steps (owner or CEO agent): 1. Pause: `global` (and `supplier_orders`, `customer_messages` as fits); a pause takes effect within 5 seconds ([go-live-checklist.md](go-live-checklist.md) section G). 2. Do not delete anything. 3. Swap back to the test key and `AC_ENVIRONMENT=staging` (otherwise boot refuses) and restart; disable the live webhook endpoint in Stripe. 4. Refund or cancel affected live orders by hand in the Stripe dashboard and record them in the ledger by an admin correction; tell affected customers only after the owner approves the wording. 5. Follow the matching procedure in [incident-response.md](incident-response.md) section 5 and write the review within 5 days. A restore from backup is a last resort and removes the pause (set it again before starting the worker, [backup-restore.md](backup-restore.md)).

## 6. Not decided here
Support auto-handling stays off, marketing mail and advertising stay blocked (go-live checklist section E). Weekend cover outside the owner is the owner's decision.
