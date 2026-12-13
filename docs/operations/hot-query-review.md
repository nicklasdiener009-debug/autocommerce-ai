# Hot query and index review (B131-07)

Status: proposed
Owner: backend performance (B131-07)

Static review of the indexes in the migrated local schema, plus EXPLAIN ANALYZE on synthetic data. No index migration is added: nothing was proven slow.

## Hot queries and their indexes
| Query | Index used | Verdict |
|---|---|---|
| Order lookup by order_ref or cart | `order_access` unique (order_ref), unique (cart_id) | ok |
| Order ops job pick-up | `order_ops` (status, next_attempt_at), unique (order_id) | ok |
| Notification dispatch queue | `ac_notification_dispatch` (status, next_attempt_at), unique (subject_id, template) | ok |
| Support inbox | `support_case` (store_id, status, created_at); `support_message` and `support_case_event` (case_id, created_at) | ok |
| Ledger reports, per-order view | `financial_entry` (store_id, occurred_at), (store_id, order_id), unique idempotency_key | ok |
| Ops exceptions list | `ops_exception` (store_id, status, kind), partial unique dedupe_key | ok |
| Supplier orders | `supplier_order` (store_id, status), (order_id), uniques; `supplier_order_item` unique (supplier_order_id, order_line_id) | ok |
| Marketing consent check | `marketing_consent` (store_id, subject_key, purpose, recorded_at) | ok |
| Price history | `price_history` (store_id, variant_id, region_id, applied_at) | ok |
| Stripe event de-duplication | `processed_stripe_event` primary key (event id) | ok |
| Product list and cart (Medusa core) | Medusa's own indexes | not reviewed |
| Payment-check detection (`notifications/detection.ts`) | `payment_session` filtered by provider_id and created_at: only the payment_collection_id index exists | seq scan, see below |

## EXPLAIN on synthetic data
`payment_session` with 300,000 rows (rolled back), detection query, 2-day window, `limit 500`: parallel sequential scan, 29 ms. It runs from a periodic job, not per request, so it is not hot today. Re-check it if the table grows past a few million rows. No index is added on a Medusa core table without a proven need.

## Read-path protections added with this review (from B128-06)
- `POST /store/carts`: per-IP limit, env `CART_CREATE_RATE_LIMIT` (default 60 per window).
- Store product and variant reads: `limit` clamped to env `STORE_MAX_PAGE_SIZE` (default 100). Verified locally: `?limit=1000` returns 100.
- Same routes: `Cache-Control: public, max-age=15, stale-while-revalidate=30` with `Vary: x-publishable-api-key, accept-language`; env `STORE_CATALOGUE_CACHE_SECONDS` (0 turns it off). Not sent with an Authorization header. Carts, orders and checkout never get it.
