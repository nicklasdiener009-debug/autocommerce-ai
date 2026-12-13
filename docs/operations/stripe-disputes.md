# Stripe disputes (chargebacks)

Status: implemented (B139-01), TEST mode only
Owner: backend

## Stripe endpoint events (owner launch to-do)
The Stripe webhook endpoint (`/hooks/payment/stripe-checkout_stripe-checkout`) must also subscribe to `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed` (add this line to the owner launch checklist next to `refund.failed`).

## Behaviour
- Every event is signature-checked and deduplicated by event id, then booked idempotently (per-dispute ledger keys), so replay and out-of-order delivery are safe. Live-mode events are ignored until live Stripe is approved.
- Opened (`needs_response`, `under_review`): ledger `chargeback` (-amount) and, when Stripe shows one, `payment_fee` (-fee). Inquiries (`warning_*`) move no money.
- Won: `chargeback_reversal` (+amount). Lost: the chargeback stands and a high `risk_review` exception (`dispute_lost`) opens.
- Needs response: a `risk_review` exception (`dispute_needs_response`, evidence has `due_by`) for the owner. Nothing is answered or refunded automatically.
- A changed amount under the same dispute never overwrites ledger entries: a `reconciliation_discrepancy` exception opens.
- Refunds: while an order has an unrecovered chargeback (open or lost), `executeRefund` answers 409 `order_disputed` unless the call carries an owner governance `approval_id`. A won dispute unblocks it. The check fails closed on a ledger error.
- Order lookup is by the payment's stored PaymentIntent id; a dispute that matches no order logs `dispute.order_unknown` (error) and books nothing.

## Known limits (GUESS where marked)
- Fee: summed from the withdrawal balance transaction (GUESS: Stripe's reversal fee refund is not booked).
- Evidence pack: `docs/operations` runbook and generator are B139-02.
- A needs-response exception is not auto-resolved on close; the owner resolves it.
