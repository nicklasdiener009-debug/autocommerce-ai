# Migration safety

Status: authoritative
Owner: platform
Topic: migration safety check (B143-04)

`python3 scripts/ops/migration_check.py` runs static checks on every module migration in `apps/backend/src/modules/*/migrations` (CI runs it via `scripts/tests/test_migration_check.py`; `--db` adds the database checks described in the script).

## Rules

- Every migration has `up()` and `down()`, a class name matching its timestamp, a unique timestamp and a module snapshot.
- **Destructive SQL in `up()` fails** unless a guard comment `// migration-safety: <reason>` stands within the five lines above it: `DROP TABLE`, `DROP COLUMN`, `DROP SCHEMA`, `TRUNCATE` statements, `DELETE FROM`, `ALTER COLUMN ... TYPE`, `RENAME`. Triggers that block truncation (`before truncate`) are not destructive. `down()` is not checked: rolling back drops what `up()` created.
- **Lock-heavy SQL in `up()` is listed as `WARN`** (exit code unchanged): `CREATE INDEX` without `CONCURRENTLY` on a table the migration did not create, `ADD COLUMN ... NOT NULL` without `DEFAULT`, `SET NOT NULL`, and `ADD CONSTRAINT` (foreign key or check) without `NOT VALID` on an existing table.

## Why warnings and not failures

Medusa runs each migration inside a transaction, where `CREATE INDEX CONCURRENTLY` is impossible. Before launch every table is small, so these locks last milliseconds. Once a table holds production volume, a change that would lock it for long should be split: create the index concurrently in a manual runbook step, or add the constraint `NOT VALID` and validate it separately.

## Justified lock-heavy statements (B147-04)

A `// migration-safety: <reason>` comment within five lines above a lock-heavy statement records the decision and silences its warning, like it does for destructive SQL. The 14 statements found on PR 120 head 30e923ff (10 `CREATE INDEX` on financial_entry, budget_reservation, ops_exception, order_ops, intake_contact, shipment and support_case; 3 `ADD CONSTRAINT` without `NOT VALID` on financial_entry, ops_exception and refund_request, plus one more index on ops_exception) all touch tables created by earlier migrations of the same unreleased series: nothing is deployed live, staging holds demo rows only. Each now carries a guard comment; no SQL changed, so applied semantics are identical. A statement added after the first live deploy must not be guarded this way: use a manual `CREATE INDEX CONCURRENTLY` runbook step or `NOT VALID` plus a separate `VALIDATE CONSTRAINT`.

State on this branch: 0 unguarded destructive statements, 0 warnings. `--db` run (fresh migrate, snapshot drift, down/up, upgrade from origin/main with 89 seeded tables): RESULT OK.
