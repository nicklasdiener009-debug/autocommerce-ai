# Alert: supplier stock feed held (`supplier_stock_mass_zero_held`, SEV2)

**Meaning.** A supplier feed would set more than 80 % of that supplier's SKUs (at least 10) to zero stock at once. Nothing was written; last known stock stays and a `supplier_stock_hold` is open. Details: [supplier-pipeline.md](../../architecture/supplier-pipeline.md).
**Who acts.** Admin reviews.
**Safe first step.** `GET /admin/ac/suppliers/stock-holds?status=open`. Check the supplier's own site or feed: is the catalogue really empty? If it is a supplier outage or bad feed, do nothing: a later complete snapshot closes the hold as `superseded`. If the zeros are real, `POST /admin/ac/suppliers/stock-holds/:id` with `{ "decision": "acknowledge" }` (signed-in admin user); the next sync applies it.
**Do NOT.** Acknowledge without checking the supplier (customers would see everything sold out), or change stock rows by hand.
**Safe to ignore.** A hold the supplier already explained and that a newer snapshot superseded.
