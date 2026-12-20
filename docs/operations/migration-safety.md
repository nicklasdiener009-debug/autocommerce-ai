# Migration safety and rollback

Status: active (B182-03)
Owner: backend lead

Check: `python3 scripts/ops/migration_safety.py [--db]` (CI: `migrations.yml`; unit test `scripts/tests/test_migration_safety.py`). It complements [migration_check.py](../../scripts/ops/migration_check.py) (fresh, snapshot, down/up and upgrade checks).

## What is checked
- Static: every statement in every `up()` is guarded (`IF NOT EXISTS`, `IF EXISTS`, `OR REPLACE`, drop-before-create trigger). A new unguarded statement fails CI.
- `--db`: migrate a fresh database, seed one row in every custom table, forget that the custom migrations ran, run `medusa db:migrate` again so every `up()` executes a second time. Schema, row counts and ids must be unchanged. Run 2026-12-19: 52 migrations over 98 seeded tables, OK.
- Lock-risk notes (reported, never failing): ADD COLUMN NOT NULL without default, ALTER COLUMN TYPE/SET NOT NULL, UPDATE/DELETE/TRUNCATE, DROP in `up()`, LOCK TABLE, CREATE INDEX on a table made by an earlier migration. A reviewed exception carries a `-- safety: <reason>` comment above the `addSql`.

## Findings (2026-12-19, main dd5df5a)
- No LOCK TABLE, no column type change, no data rewrite and no DROP in any `up()`. Added NOT NULL columns all carry a default.
- 4 migrations (lifecycle 20261201135912, post-purchase 20261211182954 and 20261212040500, invoicing 20261212141500) add CHECK constraints without a preceding `drop constraint if exists`: a second run fails with "already exists". Medusa runs each migration in one transaction and records it, so this only matters if the migrations table is edited by hand. They are already applied; do not edit them. New migrations should drop the constraint first.
- 14 CREATE INDEX statements in 8 later migrations target tables created earlier. Each takes a write lock for the build. All tables are pre-launch and small; before any store has real order volume, create such indexes in a separate maintenance step with `CREATE INDEX CONCURRENTLY` (cannot run inside Medusa's migration transaction).

## Rollback notes
- `medusa db:rollback <module>` reverts ONE migration per call, newest first, per module. Roll back every module to return to the core schema; `migration_check.py --db` step 3 proves the schema equals core after all rollbacks.
- Before any production migration: take a database backup (see [backup runbook](backup-restore.md)) and note the module's last applied migration name from `select name from mikro_orm_migrations order by 1 desc limit 5`.
- Rolling back drops the module's tables and their data. If data must survive, restore from backup instead of `db:rollback`.
- Insert-only triggers (finance-ledger, pricing, admin-audit) make `delete`/`truncate` fail by design; their `down()` drops the trigger before the table.
- A failed migration leaves no partial change (one transaction) and is not recorded; fix forward with a new migration and re-run `db:migrate`.
