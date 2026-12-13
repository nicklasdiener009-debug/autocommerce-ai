# Dispute (chargeback) runbook

Status: proposed
Owner: CEO (B139-02)

What to do when a customer disputes a card payment through their bank. The dispute webhooks, the order flag and the ledger entries are B139-01; this page covers the reply. Every reply to Stripe is an owner action: no agent submits evidence, accepts a dispute or refunds a disputed charge (security baseline: no messages to third parties without owner approval).

## 1. When a dispute arrives

1. Open the dispute in the Stripe Dashboard (Payments, Disputes). Note the dispute id, the reason code and the **respond-by date** Stripe shows. That date is the only deadline that counts; missing it loses the dispute. Card networks give different windows (GUESS: often 7 to 21 days), so never assume one.
2. Do not refund the charge. A refund on a disputed charge can pay the customer twice (refund plus chargeback). Refunds stay blocked until the owner decides (B139-01).
3. Pause anything still in flight for that order (supplier order not yet sent: cancel through order-ops; already shipped: let it run and keep the tracking).

## 2. Build the evidence pack

`GET /admin/ac/order-ops/<order_id>/dispute-evidence?store_id=<store>` (signed-in admin user; add `&format=text` for a plain-text version to paste). Read-only; it sends nothing anywhere.

| Section | Source | If missing |
|---|---|---|
| Order | Medusa order: items, total, order e-mail, shipping name and address | never missing |
| Payment | Medusa payments: amount, capture time, refunds | check Stripe directly |
| Invoice | invoicing module: first invoice of the order (number, issue date, gross) | issue it first if the order has none; attach the invoice PDF by hand either way |
| Shipping | supplier-order shipments and applied status events: carrier, tracking number, ship date | ask the supplier for proof of dispatch |
| Delivery proof | shipment `delivered` with time and reporter (carrier, supplier or admin) | get the carrier's proof of delivery (signature or photo) |
| Customer communication | notification dispatch records: template, status, sent time (never mail bodies) | export the support thread and attach it |
| Terms acceptance | not recorded on this branch (`not_available`) | screenshot the checkout terms text and the published terms page |

The `gaps` list in the pack names every section to fill by hand. The pack holds only data that is on the order; do not add other personal data (phone, IP, unrelated orders) to the reply.

## 3. Submit

1. In the Stripe dispute form, copy the `stripe_evidence` fields of the pack into the fields of the same name (product description, customer name and e-mail, shipping address, carrier, tracking number, shipping date, refund policy, customer communication, additional information).
2. Attach files for the gaps: invoice PDF, carrier proof of delivery, terms screenshot, support thread export.
3. Match the evidence to the reason code: `product_not_received` needs tracking and delivery proof; `product_unacceptable` or `not_as_described` needs the product page text, photos and the returns policy; `fraudulent` needs delivery to the card holder's address and any prior orders by the same e-mail; `duplicate` needs both charges and proof that they are different orders; `subscription_canceled` does not apply (no subscriptions).
4. Submit once: Stripe accepts one submission per dispute. Save the text pack in the order's admin notes.

## 4. After the decision

- Won: the money and usually the fee return; B139-01 books a `chargeback_reversal` ledger entry.
- Lost: the chargeback and the fee stay; the ledger keeps the `chargeback` entry. Decide whether to block the customer for future orders (owner).
- Either way: clear the order's dispute flag through order-ops, and close the owner exception.

## 5. Accepting instead of fighting

If the evidence is weak (no tracking, no delivery proof), accepting the dispute in Stripe can be cheaper than fighting it. That is an owner decision; record it as a DEC line in the ledger with the dispute id.
