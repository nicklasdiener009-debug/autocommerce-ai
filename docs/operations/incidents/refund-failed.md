# Alert: payment_refund_exceptions (SEV1): refund_failed, payment_uncertain

**Meaning.** An open `ops_exception` of kind `refund_failed` or `payment_uncertain`: a refund did not complete at Stripe, or money state is unknown. Customer money is involved.
**Who acts.** Owner decides; admin resolves.
**Safe first step.** `GET /admin/ac/exceptions?status=open` and open the exception. Compare the Stripe refund or payment id with the order in the Stripe dashboard. If Stripe shows the refund succeeded, resolve with `POST /admin/ac/exceptions/:id/resolve` and a note. If it failed, retry from the order screen once; if it fails again, read the failure reason in Stripe (insufficient balance, card closed) and act there. Stripe webhook must subscribe `refund.failed` and `charge.refund.updated` ([go-live-checklist.md](../go-live-checklist.md)).
**Do NOT.** Issue a second refund "to be sure" before checking Stripe (double refund). Refunds are capped at what was paid; never work around the cap. Do not delete the exception.
**Safe to ignore.** Never. A resolved exception clears the alert.
