# Alert: supplier errors (`supplier_sync.run_abandoned`, `state_update_failed`, `supplier_http_failed`, supplier health failing; SEV2)

**Meaning.** Supplier sync cannot fetch or store data, or supplier orders are failing.
**Who acts.** Operator.
**Safe first step.** Open the supplier page in the admin; check `health` and the last sync run. If `failing`, hold new orders to that supplier (supplier `paused`, or the `supplier_orders` pause if submissions fail). Check the supplier's status page and credentials. Open exceptions `supplier_rejected` or `supplier_submission_uncertain`: resolve uncertain ones with `POST /admin/ac/supplier-orders/:id/reconcile` only after checking the supplier's records.
**Do NOT.** Resubmit an order whose submission is uncertain (duplicate real orders, SEV1); see [incident-response.md](../incident-response.md) section 5.2.
**Safe to ignore.** One failed run followed by a successful one.
