# Owner alerts and digest (late shipments, weekly digest)

Status: proposed (B135-04; pure functions only, not wired to a job or to sending)
Owner: CEO

## Late-shipment detector
`apps/backend/src/lib/order-ops/late-shipment.ts`. Input: supplier orders with status, acceptance time, shipment count and customer language. A supplier order that is `accepted` or `processing`, has no shipment and is older than the SLA is late. SLA = `LATE_SHIPMENT_SLA_DAYS` (1 to 30, default 5). Output per late order: an owner exception `supplier_late_shipment` (medium) and a dedupe key `late_shipment:<supplier_order_id>`, so repeats are harmless. The customer delay mail (nl, de, en; template `late-shipment-delay-v1`) promises no refund and no date, shows only the order reference, and uses the informal register. Nothing is sent: the later job must open the exception through the exception port and queue the mail through the notice path (governance gate, idempotency key). Wiring and the mail template registration are the open step.

## Weekly owner digest
`apps/backend/src/lib/ops/owner-digest.ts`: `buildWeeklyDigest` (orders, revenue, refunds, open exceptions, suppliers with failed runs; period is half-open UTC; money exact per currency) returns JSON; `renderDigest(d, "nl" | "en")` renders text. No customer data. The caller reads the rows (Medusa orders and refunds, exception count, supplier run failures) and decides when and where to send; sending is not implemented.
