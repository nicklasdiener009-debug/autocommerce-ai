# Migration safety drill (B119-01)

Status: evidence, 2026-12-12. Sandbox Postgres (local cluster from `scripts/org/cloud_setup.py`, no Docker in the cloud container), not production.

Command: `python3 scripts/ops/migration_check.py --db --base-ref 7df3675a` on 2c head `cec58e7d`. Result: `RESULT: OK`.

| Check | Result |
| --- | --- |
| Static: unique timestamps across modules, class names, `up()` and `down()`, snapshots | ok, 50 migration files, no duplicate names |
| Fresh: all migrations on an empty database | ok, 50 migrations, 95 custom tables |
| Snapshot drift (`db:generate`) | none |
| Down then up: schema equals the fresh schema | ok |
| Upgrade: base 7df3675a migrations, one seeded row in 89 tables, then the 13 new migrations | ok, all seeded rows survive |
| Idempotent re-run | all 13 new migrations use `IF NOT EXISTS` / `IF EXISTS`; Medusa also records applied names |

## Lock review of the 13 new migrations (main to 2c)
- Plain `CREATE INDEX` (not `CONCURRENTLY`) on existing tables: `financial_entry`, `budget_reservation`, `shipment`, `support_case`, `ops_exception`, `order_ops`, `intake_contact`. Each blocks writes to that table while the index builds. Fine at launch volume (small tables); for a large table, create the index by hand with `CONCURRENTLY` before the release and let the migration skip it.
- `finance-ledger` 20261212091500 adds CHECK constraints as `NOT VALID` (no full scan under the lock); they are not validated, so old rows are not checked. Run `VALIDATE CONSTRAINT` later if wanted.
- `ADD COLUMN IF NOT EXISTS ... null` on `measurement_order_refund` and the research tables: metadata-only, no rewrite.
- New tables only elsewhere. No `NOT NULL` on existing columns, no table rewrites, no data updates.

## Rollback
- Every migration has a `down()` (checked statically and by the down/up drill): drops the new tables, columns, indexes and constraints. It destroys the data in them.
- Production rule stays as in [go-live-checklist.md](go-live-checklist.md): take a dump before the release; with migrations, restore the dump and start the previous image tags rather than running `down()`.
