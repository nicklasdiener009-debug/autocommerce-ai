# Alert: dispute (chargeback) opened (SEV1/SEV2)

**Meaning.** Stripe reports `charge.dispute.*` for an order; the ledger books a chargeback and the order is flagged. Evidence has a deadline set by Stripe.
**Who acts.** Owner (evidence and the decision to fight or accept).
**Safe first step.** Open the dispute in the Stripe dashboard and note the due date. Collect proof: order, invoice, tracking, support thread. Check the order in the admin and `GET /admin/ac/finance/entries` for the `chargeback_*` entries. Submit evidence in Stripe before the deadline.
**Do NOT.** Refund the same charge while a dispute is open (customer is paid twice), contact the customer in a way that admits fault, or edit ledger entries.
**Safe to ignore.** Never; a won dispute reverses on its own (`chargeback_reversal`).
Status: rule `dispute_opened` counts orders with a `chargeback` ledger entry in the last 21 days and no `chargeback_reversal` yet (the dispute webhook books both).
