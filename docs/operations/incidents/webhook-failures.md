# Alert: Stripe webhook failures (`webhook.rejected` burst, `dedupe_unavailable`, `lookup_failed`, `payment.amount_mismatch`, `payment.orphaned`; SEV2, SEV1 if captures lack orders)

**Meaning.** Stripe events are being refused or cannot be matched; paid carts may have no order.
**Who acts.** Operator, owner for refunds.
**Safe first step.** Stripe dashboard, Developers, Webhooks, delivery log. Check the signing secret matches the backend env (a burst right after rotation is expected). Check Redis and Postgres are up. Then run the reconciliation and read open `payment_uncertain` exceptions ([incident-response.md](../incident-response.md) section 5.1). Failed deliveries can be resent from Stripe.
**Do NOT.** Refund by hand before the event id is compared with the order; disable signature checks; paste secrets into tickets or chat.
**Safe to ignore.** Fewer than 5 rejected events in 15 minutes from a bot hitting the endpoint (invalid signature, no matching Stripe event).
