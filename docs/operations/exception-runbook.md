# Exception runbook

Status: draft, written for the exceptions screen links (B142-06); steps describe the product's behaviour as built, not a tested drill
Owner: operations (development CEO until a human operator exists)

Each heading below is a value of `EXCEPTION_KINDS` (`apps/backend/src/modules/ops-exception/rules.ts`) and is the target of the "Runbook" link on the Control Centre exceptions screen. A unit test fails if a kind has no heading. General rules: work from the exception's `recommended_action` and `reason_code`; resolve or dismiss with a note code only after the cause is fixed; never refund, cancel or message a customer outside the governed admin actions; for incidents see [incident-response.md](incident-response.md), for customer contact see [support-handoff.md](support-handoff.md).

Owner exports: `GET /admin/ac/exports/{orders|refunds|exceptions}?store_id=...&from=...&to=...` returns CSV (max 5000 rows; only the orders export holds e-mail and shipping name).

### payment_uncertain
A Stripe result is unknown (webhook missing or late). Check the order's payment in the admin and in the Stripe dashboard; do not ship until the payment shows captured. The reconcile job re-checks; resolve once captured or the session expired.

### supplier_submission_uncertain
A supplier order may or may not exist at the supplier (timeout after send). Do not resubmit by hand: use the supplier order's reconcile action, which looks it up by idempotency key. Resolve when found or confirmed absent.

### supplier_rejected
The supplier refused the order. Read the reason on the supplier order; fix the data (address, SKU) and reset it, or route to another supplier. If none fits, cancel through the governed cancel decision.

### no_eligible_supplier
Routing found no active, in-stock supplier that ships to the destination at an approved cost. Check supplier status, stock and cost approval; otherwise cancel and refund through the governed actions.

### inventory_shortage
Stock fell below what paid orders need. Check the supplier stock alert; reroute, wait for restock with the customer informed by support, or cancel and refund.

### price_changed
The supplier cost moved beyond the alert threshold. Review the new cost against the store's margin floor; approve the new cost or pause the product.

### shipment_delayed
A shipment passed its expected date. Check tracking at the carrier; contact the supplier; tell the customer through support. Resolve when delivered or replaced.

### tracking_missing
The supplier shipped without tracking data. Ask the supplier for it and record the shipment; resolve when tracking is attached.

### cancellation_conflict
A cancel request met an order that already progressed (accepted or shipped by the supplier). Decide in the cancel-decision screen: stop, return or refund. Do not cancel in Medusa directly.

### refund_failed
Stripe refused or the refund could not be confirmed. Open the refund: if the attempt state is uncertain, use reconcile (it lists refunds at Stripe) before any retry; retry only when no earlier attempt can exist at Stripe.

### reconciliation_discrepancy
The ledger and payments, or two ledger sources, disagree. Open the reconciliation in the finance screen, find the entry that differs, and book a correction entry (never edit entries). Escalate to the accountant for amounts you cannot explain.

### risk_review
Fraud screening held the order. Review the screening reasons; release or reject through the governed decision. A release can need a second admin.

### governance_denied
An action was refused by a policy or a store pause. Check the pause and approval screens; either lift the pause, obtain the approval, or accept the denial and close.

### budget_overrun
A spending budget was exceeded. Review the budget screen; raise the limit with approval or stop the spending source.

### operating_cycle_failed
A scheduled job run failed. Read the job's last error in the logs (see [observability.md](observability.md)); fix and re-run; resolve after a clean run.
