# AG-015-27: database index audit

Status: informational (worker report, 2026-12-12)
Owner: backend worker

Method: local Postgres 16, `medusa db:migrate` on a scratch database, 50,000 rows per table (100,000 support messages), three stores, a realistic mix (about 1% of cases, notices and supplier orders open). `EXPLAIN (ANALYZE)` on the SQL the services issue. No code or behaviour change; only model `indexes()` and six module migrations (timestamps 20261212092720..092822, unique).

| Query (source) | Before | After |
|---|---|---|
| support case sweep: `status='new'` and `created_at < ?` (support service, sweep) | 8.6 ms, seq scan | 0.18 ms, index `status, created_at` |
| privacy erase: store + `id in` or `sender_email_hash in` (support service) | 9.9 ms, seq scan | 0.18 ms, bitmap-or with `store_id, sender_email_hash` |
| ledger by `store_id` + `supplier_order_id` (finance-ledger `entryWhere`) | 10.4 ms, seq scan | 0.09 ms |
| ops exception list, newest first | 9.8 ms (16.7k rows sorted) | 0.14 ms |
| ops exception filtered by `order_id` | 6.0 ms | 0.20 ms |
| order ops admin list, newest first | 7.2 ms (16.7k rows sorted) | 0.11 ms |
| budget reservations by `state` (no account) | 12.7 ms, seq scan | 0.07 ms |
| budget reservations by `store_id` | 10.0 ms, seq scan | 0.09 ms |
| supplier order shipments (`supplier_order_id`) | seq scan | new index `shipment(supplier_order_id)` (open-count and per-order reads) |

Already fine, no change: notice pending and expired-sending sweeps (0.07-0.14 ms), supplier order due sweep (0.3 ms), `order_ops` by order, store registry lookups by channel (unique `sales_channel_id`), reservation by idempotency key, approvals.

Not changed (measured, small or not issued by code): the support retention redaction join stays a hash join (69 ms at 50k cases; the new `status, updated_at` index helps once few cases are old), ledger `kind`+`status` filter (4.6 ms, filtered from the store index), `refund_request_id` and shipment `tracking_number` lookups (no code issues them), open-shipment sweeps (none in code).

Notes:
- The `sender_email_hash` index is not limited to live rows because the erasure query has no `deleted_at` filter; a partial index with `deleted_at IS NULL` is not used (measured).
- `migration_check.py --db`: fresh migrate ok, upgrade over seeded rows ok. It reports snapshot drift in `privacy-request` that exists on the base commit a8febca as well (`db:generate privacy_request` there creates a migration); not touched here.
