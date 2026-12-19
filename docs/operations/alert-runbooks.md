# Alert runbooks

Status: proposed
Owner: Ops (B179-04)

One entry per ops alert type. The test `apps/backend/src/lib/alerts/__tests__/runbook-map.unit.spec.ts` fails when an alert rule, an `ops_exception` kind or a named launch alert has no `## <name>` heading here. Destinations are in `apps/backend/src/lib/alerts/runbook-map.ts`. Stubs: first action only; deeper steps live in the linked docs ([launch-week-alerts](launch-week-alerts.md), [incident-response](incident-response.md), [troubleshooting](troubleshooting.md)).

## Alert rules

## backend_down

Rule in `apps/backend/src/lib/alerts/rules.ts`. Banner in the admin control centre; SEV1/SEV2 also e-mail the owner. First action: see [launch-week-alerts.md](launch-week-alerts.md) section 3 and [incident-response.md](incident-response.md) section 5. STUB: refine after the first rehearsal.

## job_failures

Rule in `apps/backend/src/lib/alerts/rules.ts`. Banner in the admin control centre; SEV1/SEV2 also e-mail the owner. First action: see [launch-week-alerts.md](launch-week-alerts.md) section 3 and [incident-response.md](incident-response.md) section 5. STUB: refine after the first rehearsal.

## payment_refund_exceptions

Rule in `apps/backend/src/lib/alerts/rules.ts`. Banner in the admin control centre; SEV1/SEV2 also e-mail the owner. First action: see [launch-week-alerts.md](launch-week-alerts.md) section 3 and [incident-response.md](incident-response.md) section 5. STUB: refine after the first rehearsal.

## reconciliation_mismatch

Rule in `apps/backend/src/lib/alerts/rules.ts`. Banner in the admin control centre; SEV1/SEV2 also e-mail the owner. First action: see [launch-week-alerts.md](launch-week-alerts.md) section 3 and [incident-response.md](incident-response.md) section 5. STUB: refine after the first rehearsal.

## support_backlog

Rule in `apps/backend/src/lib/alerts/rules.ts`. Banner in the admin control centre; SEV1/SEV2 also e-mail the owner. First action: see [launch-week-alerts.md](launch-week-alerts.md) section 3 and [incident-response.md](incident-response.md) section 5. STUB: refine after the first rehearsal.

## governance_pause

Rule in `apps/backend/src/lib/alerts/rules.ts`. Banner in the admin control centre; SEV1/SEV2 also e-mail the owner. First action: see [launch-week-alerts.md](launch-week-alerts.md) section 3 and [incident-response.md](incident-response.md) section 5. STUB: refine after the first rehearsal.

## Exception kinds

## payment_uncertain

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## supplier_submission_uncertain

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## supplier_rejected

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## no_eligible_supplier

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## inventory_shortage

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## price_changed

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## shipment_delayed

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## tracking_missing

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## cancellation_conflict

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## refund_failed

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## reconciliation_discrepancy

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## risk_review

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## governance_denied

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## budget_overrun

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## operating_cycle_failed

Open ops exception, admin exception queue and daily digest (see [launch-week-alerts.md](launch-week-alerts.md) rows 8-9). First action: open the exception, read `recommended_action`, follow [incident-response.md](incident-response.md) section 4. STUB.

## Named launch alerts

## payment_mismatch

Signal: `[stripe-webhook] payment.amount_mismatch` / `payment.binding_mismatch`. First action: Do not refund by hand. Compare the Stripe event id with the order; see incident-response.md 5.1. Details: [troubleshooting.md#webhook-delivery-failure](troubleshooting.md#webhook-delivery-failure).

## paid_no_order

Signal: `[notifications] payment.unreconciled` (captured, no order). First action: Open the exception, find the Stripe payment, let reconciliation create the order; never edit rows. Details: [troubleshooting.md#payment-pending-too-long](troubleshooting.md#payment-pending-too-long).

## stock_exception

Signal: `supplier_stock_mass_zero_held` and `inventory_shortage` exceptions. First action: Open GET /admin/ac/suppliers/stock-holds, compare with the supplier feed, release or reject the hold. Details: [observability.md](observability.md).

## webhook_dead_letter

Signal: `[stripe-webhook] webhook.rejected` burst, `webhook.dedupe_unavailable`, `webhook.lookup_failed`. First action: Check signing secret and the Stripe delivery log; resend failed events from Stripe. Details: [troubleshooting.md#webhook-delivery-failure](troubleshooting.md#webhook-delivery-failure).

## refund_read_fail

Signal: `refund_failed` exception, `[finance_ledger] producer.read_failed`. First action: Check Stripe refund state before retrying; books are late, customer money is not. Details: [troubleshooting.md#refunds-of-returns-b119-08-b125-07](troubleshooting.md#refunds-of-returns-b119-08-b125-07).

## supplier_cancel

Signal: `cancellation_conflict` exception on a supplier-cancelled line. First action: Confirm with the supplier, refund only the cancelled lines (shipping per the goodwill cap), note the decision on the exception. Details: [incident-response.md](incident-response.md).
