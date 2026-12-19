# Alert: shipment after cancel (planned signal, SEV1)

**Meaning.** The supplier shipped or confirmed an order that we cancelled or refunded. Money was returned but goods are on their way.
**Who acts.** Owner.
**Safe first step.** `GET /admin/ac/supplier-orders/orders/:order_id/trace?store_id=` for the submission and cancel history. Ask the supplier to stop or recall the parcel; if it arrives at the customer, ask the customer in writing to refuse or return it. Cancellation at the supplier is an external action.
**Do NOT.** Resubmit, refund again, or delete the supplier order.
**Safe to ignore.** Never.
Status: rule `shipment_after_cancel` fires on open `cancellation_conflict` exceptions.
