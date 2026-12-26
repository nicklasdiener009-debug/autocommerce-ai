# Backup and restore

Status: proposed
Owner: CEO (AG-015-03a, PROMPT-015 section 96)

What has to be backed up, how, how often, and how to bring it back. This document holds the recovery targets, the data inventory and the restore test. The staging procedure that already exists (nightly `pg_dump` + restic to Backblaze B2, failure marker, monthly drill) stays in the [staging runbook](staging-runbook.md) sections 9 and 10; it is linked here, not copied. Incident handling for a database failure or corruption: [incident-response.md](incident-response.md). Monitoring of backups: [observability.md](observability.md).

**Current state (2026-12-11).** No production and no staging server exists (P3-01 "not now"), so **no backup runs anywhere today** and nothing here is production disaster-recovery evidence. What is proven is narrower: a `pg_dump`/`pg_restore` round trip of a database built from the current backend migrations restores identically (section 6, evidence class *independently reproduced in a sandbox*, not production).

## 1. What must survive
Everything durable lives in **one Postgres database**. Medusa core and every AutoCommerce module share it.

| Data | Where (tables, examples) | Loss impact |
|---|---|---|
| Product data | Medusa `product`, `product_variant`, `price`, `price_list`; PROMPT-004..008 modules (`product_research`, `product_validation`, `lifecycle`, `store_launch`, supplier tables) | Catalogue and research rework |
| Order data | Medusa `order`, `payment`, `payment_session`, `fulfillment`; module `order_access` (`order_access` guest access tokens, `processed_stripe_event` webhook dedupe) | Customers cannot see orders; Stripe events could be processed twice |
| Supplier orders | `supplier_order`, its submissions, authorizations, shipments and status events (module `supplier_order`) | **Duplicate supplier orders** after a restore (section 5) |
| Financial records | `financial_entry`, `reconciliation_run`, `reconciliation_discrepancy` (append-only, DB triggers block UPDATE, DELETE and TRUNCATE) | Ledger gap; reconciliation must be rebuilt from Medusa and Stripe facts |
| Audit records | `ops_exception_event`, `pause_switch_event`, `autonomy_setting`, governance `approval`, `budget_account`, `budget_reservation`, `lifecycle_event`, supplier order status events | Loss of who-decided-what evidence |
| Essential configuration | Medusa `store`, `region`, `sales_channel`, `api_key`, `tax_region`, shipping options, governance budgets and autonomy | Shop and governance must be re-created by hand |
| Workflow state | Medusa `workflow_execution` (Postgres) | In-flight workflows; see Redis below |
| Migrations ledger | `mikro_orm_migrations`, `script_migrations` | Required to start the backend on a restore |

Not in Postgres:
- **Secrets** (`JWT_SECRET`, `COOKIE_SECRET`, `STRIPE_*`, `REDIS` and database passwords, `RESTIC_PASSWORD`): never in a backup. They live in the owner's password manager and are re-typed on a new server ([staging runbook](staging-runbook.md) section 4.4). Losing `RESTIC_PASSWORD` makes every backup unreadable.
- **Code and release config**: Git (GitHub) is the backup. The release tag that matches a snapshot must be known (section 4).
- **Assets**: supplier product images are mirrored into the `mirror-data` volume (B169-01); the files are rebuildable from the import and are not in the nightly backup. Decision, size budget and restore check: [image-mirror.md](image-mirror.md). GUESS: media uploads, once they exist, need a file backup.

### Redis: what is safe to lose
Redis carries Medusa's event bus (BullMQ queue), the Redis workflow engine, distributed locks and the shared rate-limit counters ([medusa-config.ts](../../apps/backend/medusa-config.ts), [rate-limit](../../apps/backend/src/lib/rate-limit/index.ts)). It is **not backed up** (staging runbook section 9) and that is safe because:
- Carts, orders, payments, ledger, exceptions and audit records are in Postgres.
- Locks and rate-limit windows expire on their own.
- Events are at-least-once and every irreversible action is keyed by its own idempotency key ([commerce-operations.md](../architecture/commerce-operations.md) section 2.4, R-042), so an event lost with Redis is detected later by the sweep jobs (`ac-detect-unreconciled-payments` every 5 minutes, `ac-notification-retries` every minute) or by reconciliation, not silently repeated.

What is lost with Redis and must be checked after a Redis loss: queued but undelivered events and workflow steps that were waiting in the Redis engine. Follow "Redis unavailable" in [troubleshooting.md](troubleshooting.md#redis-unavailable), then the payment and supplier checks in section 5 of this document.

## 2. Recovery targets
GUESS until the owner confirms them with the activation plan (P015-10). They fit one small VM, one Postgres and a nightly job, not a high-availability setup.

| Target | Staging (designed) | First production (proposed) |
|---|---|---|
| RPO (data you may lose) | 24 h (nightly 03:00 Europe/Amsterdam) | 24 h nightly + manual dump before every migration or release; tighter (WAL archiving, `pg_basebackup`) is a later decision when order volume justifies it |
| RTO (time to be back) | 4 h with the owner at a keyboard | 4 h; the restore itself is minutes (section 6), the rest is server and secrets |
| Frequency | nightly | nightly + before each migration |
| Retention | 35 days + 8 weekly (restic `forget`), 30-day Object Lock | same; review once real customer data exists |
| Encryption | restic client-side (AES-256), key only in the owner's password manager | same |
| Access | VM key can write but not destroy (Object Lock); admin key on the owner's Mac only | same |
| Restore drill | monthly and before go-live | monthly, plus after every major Postgres or Medusa upgrade |

## 3. Backup procedure
- **Staging and the first production server:** use the existing script and timer. Steps, keys and Object Lock setup: [staging runbook section 9](staging-runbook.md#9-backup-procedure-backblaze-b2-p3-04), script [`staging/backup.sh`](staging/backup.sh). It refuses a dump that is too small or has too few tables and never writes a snapshot from a failed `pg_dump`.
- **Manual dump before a migration or release** (any environment, from the deploy directory):
  ```
  docker compose -f docker-compose.staging.yml exec -T postgres \
    pg_dump -U autocommerce -d autocommerce -Fc > pre-migration-$(date -u +%Y%m%dT%H%M%SZ).dump
  pg_restore --list pre-migration-*.dump | grep -c 'TABLE DATA'   # must be > 100
  ```
  Keep it outside the repository, `chmod 600`, and delete it after the next nightly backup succeeded.
- **Local development:** `docker compose exec postgres pg_dump -U autocommerce -d autocommerce -Fc > local.dump`. Local data is synthetic; a backup is optional.
- Always use the custom format (`-Fc`): it restores with `pg_restore --exit-on-error`, can be listed, and can restore single tables.

## 4. Restore procedure
Restoring the live database deletes newer data. Outside a sandbox it needs the owner's go-ahead (staging: CEO confirmation, staging runbook section 10).

1. **Contain first.** Activate the `global` pause ([incident-response.md](incident-response.md#pause-switches-real)) so no supplier order or market activation leaves while data is inconsistent. Stop `backend worker storefront stripe-cli`. Note: the pause lives in `pause_switch_event` in the same database, so the restore in step 4 **erases it** (a snapshot from before the incident has no such row). Step 6 sets it again.
2. **Keep evidence.** Dump the broken database first (`pg_dump -Fc` as in section 3) and keep it until the post-incident review. Never delete it automatically.
3. **Pick the snapshot** (`restic snapshots`) and note its time `T` and the release tag that was deployed at `T`.
4. **Restore into an empty database**: `dropdb` + `createdb`, then `pg_restore --no-owner --exit-on-error`. The exact staging commands are in [staging runbook section 10](staging-runbook.md#10-restore-procedure). Do **not** use `--data-only` into existing tables: the ledger triggers block `TRUNCATE`, and `--disable-triggers` would switch the append-only protection off.
5. **Verify before starting the app.** On the VM, from the deploy directory (staging Postgres publishes no port, so psql runs inside the container):
   ```
   python3 scripts/ops/restore_test.py fingerprint --db autocommerce \
     --compose-file docker-compose.staging.yml --out /dev/shm/restored.json
   ```
   Compare the printed table count and the `rows` of `order`, `product`, `financial_entry`, `supplier_order` and `ops_exception` in `restored.json` with the counts the backup run recorded for that night: the `backup-status` line (`... tables=N financial_entry=... order=... product=...`, written by [`backup.sh`](staging/backup.sh) since AG-015-03a; counted right after the dump, so writes during the dump can make them differ slightly) or `journalctl -u autocommerce-backup` for older nights. For an older snapshot without counts, use the counts `restore-drill.sh` prints for the same snapshot. Check the protection triggers exist: `select tgname from pg_trigger where tgname like '%insert_only' or tgname like '%append_only' or tgname like '%no_truncate'` returns **8 rows today** (4 `*_insert_only`/`*_append_only`, 4 `*_no_truncate`).
6. **Start only the backend and pause again.** Start the release that matches `T` (staging runbook section 7), not a newer one unless its migrations are additive, but **only the `backend` service** (`docker compose -f docker-compose.staging.yml up -d backend`), not `worker`, `storefront` or `stripe-cli`. Re-activate the `global` pause (`POST /admin/ac/governance/pauses`) and confirm it with `GET /admin/ac/governance/pauses?active_only=true` (the `global` scope must be listed). Then start `worker`, then `storefront` and `stripe-cli`. The worker runs jobs and workflows (supplier submission, market activation); it must never run without the pause after a restore.
7. **Reconcile everything that happened after `T`** (section 5) while the pause is still active.
8. **Lift the pause** (admin user only), smoke test (staging runbook section 5), record the incident.

## 5. After restoring an older snapshot
A snapshot from time `T` does not know what happened after `T`, but the outside world does.
- **Payments:** Stripe captures after `T` have no order and no `processed_stripe_event` dedupe record. Resend those Stripe events (`stripe events resend <event_id>`, troubleshooting.md "Webhook delivery failure"); the handler is idempotent, so a resend creates at most one order. The `ac-detect-unreconciled-payments` job alerts for any capture still without an order.
- **Supplier orders:** a supplier order submitted after `T` is missing locally, so it could be submitted again. Keep the `supplier_orders` pause active, compare the supplier's own order list for the period with `GET /admin/ac/supplier-orders?store_id=...`, and record matches before lifting it. The supplier idempotency key `so:<id>:v1` protects only if the supplier honours it (connector contract 4.3); simulation connectors do.
- **Pauses and governance:** a pause activated after `T` is gone (including the containment pause of section 4 step 1, which is why step 6 sets it again before the worker starts) and a pause lifted after `T` is back. Re-check `GET /admin/ac/governance/pauses?active_only=true` against the incident notes.
- **Ledger:** run `POST /admin/ac/finance/reconciliations` for the period after `T`; discrepancies open exceptions.

## 6. Controlled restore test (evidence)
Script: [`scripts/ops/restore_test.py`](../../scripts/ops/restore_test.py) (stdlib only, unit tests in [`scripts/tests/test_restore_test.py`](../../scripts/tests/test_restore_test.py)). Because `drill` drops the database it is given, it refuses: a database not named `ac_restore_<name>`; a non-local `PGHOST` (or a list of hosts); a non-loopback `PGHOSTADDR`; any `PGSERVICE` or `PGSERVICEFILE`; and, before it dumps or drops anything, a server whose `inet_server_addr()` is not a Unix socket or loopback.

What it checks, before and after: every table's row count and an order-independent MD5 over every row's text; sequences and their values; indexes, constraints and triggers by name and definition. Index and constraint definitions are compared after removing casts, parentheses and whitespace, because Postgres re-deparses them after a restore (seen in the first run: `ARRAY[('done'::character varying)::text, ...]` comes back as `(ARRAY['done'::character varying, ...])::text[]`; same meaning). Limit: two definitions that differ only in grouping (`(a OR b) AND c` versus `a OR (b AND c)`) hash the same; a restore cannot regroup an expression, so this does not hide a restore defect. After the restore it tries, inside rolled-back transactions, a `DELETE` on every table with an `*_insert_only` or `*_append_only` trigger and a `TRUNCATE` on every table with a `*_no_truncate` trigger. A probe counts as blocked only when psql fails with the trigger's own `... is not allowed` error; any other error fails the drill.

**How to reproduce** (cloud container or any machine with Postgres 16 and Node 26; synthetic data only):
```
sudo pg_ctlcluster 16 main start          # or: service postgresql start
sudo -u postgres psql -c "alter user postgres password '<local>'"
export PGHOST=localhost PGUSER=postgres PGPASSWORD=<local>
createdb ac_restore_wave1
cd apps/backend
DATABASE_URL=postgres://postgres:<local>@localhost:5432/ac_restore_wave1 JWT_SECRET=<rand> COOKIE_SECRET=<rand> pnpm db:migrate
DATABASE_URL=... pnpm seed:demo
cd ../..
python3 -I scripts/ops/restore_test.py drill --db ac_restore_wave1 \
  --seed-sql scripts/ops/restore_synthetic.sql --report /tmp/drill.json
```
[`restore_synthetic.sql`](../../scripts/ops/restore_synthetic.sql) adds simulation rows (200 ledger entries, 20 exceptions with events, 3 pause events, 1 reconciliation run with 1 discrepancy, and, since AG-015-29, one row each in `price_history`, `pricing_cost_profile`, `competitor_observation`, `marketing_consent`, `marketing_campaign_event`, `order_ops_transition`, `post_purchase_transition`, `privacy_request` + `privacy_request_event`, `support_case` + `support_case_event`) so every append-only table is non-empty and its row trigger is probed (an empty table is only reported as `skipped_empty`). When a new append-only table is added, add a row for it here; the probe finds triggers named `*_insert_only`, `*_append_only` or `*_no_change`, and `*_no_truncate`.

**Run of 2026-12-11 22:47 UTC** (cloud container, PostgreSQL 16.15, Node 26.13.1, `main` at `4076b02` merged into this branch, 209 migrations applied):
```
restore drill db=ac_restore_wave1 started=2026-12-11T22:47:56Z
  [ok] sandbox_guard (0.0s) local ac_restore_ database
  [ok] server_is_local (0.03s) server address 127.0.0.1
  [ok] seed_synthetic (0.03s) restore_synthetic.sql
  [ok] fingerprint_before (0.27s) tables=206 rows=1310
  [ok] pg_dump (0.16s) bytes=620719 toc_entries=1380
  [ok] dropdb (0.64s) dropped
  [ok] confirm_dropped (0.03s) connection refused as expected
  [ok] createdb (0.04s) created empty
  [ok] pg_restore (0.79s) exit 0
  [ok] fingerprint_after (0.32s) tables=206 rows=1310
  [ok] compare (0.0s) identical (digest 75e644cacbc74975)
  [ok] append_only_probe (0.24s) financial_entry:delete=blocked, ops_exception_event:delete=blocked, reconciliation_discrepancy:delete=blocked, reconciliation_run:delete=blocked, financial_entry:truncate=blocked, ops_exception_event:truncate=blocked, reconciliation_discrepancy:truncate=blocked, reconciliation_run:truncate=blocked
  before: tables=206 non_empty=62 rows=1310 sequences=8 indexes=820 constraints=416 triggers=8 digest=75e644cacbc74975
  after:  tables=206 non_empty=62 rows=1310 sequences=8 indexes=820 constraints=416 triggers=8 digest=75e644cacbc74975
RESTORE DRILL OK
```
Sample per-table results from the JSON report (rows, first 12 hex of the content MD5, identical before and after):

| Table | Rows | MD5 | Same on a re-run? |
|---|---|---|---|
| `financial_entry` | 200 | `08df77af19fa` | yes (synthetic, fixed ids and times) |
| `ops_exception` | 20 | `fba2a56017d5` | yes |
| `ops_exception_event` | 20 | `c597b378d4a8` | yes |
| `pause_switch_event` | 3 | `4eb0422a6d19` | yes |
| `reconciliation_run` | 1 | `7202281bf18d` | yes |
| `product` | 8 | `7e361cac2b7a` | no |
| `price` | 20 | `19c59cfe84ad` | no |
| `mikro_orm_migrations` | 209 | `c7372761dcf2` | no |
| `order` | 0 | empty (no order in the demo seed) | yes |

**Which values change between runs.** The before/after comparison is always within one run, so it is exact. Across runs, only the synthetic tables reproduce: Medusa creates random ids (ULIDs) and `seed:demo` and the migration runner write the current time, so `product`, `price`, `mikro_orm_migrations` and the overall digest differ on every fresh database (the first run of 18:25 UTC had digest `cf74a459425227ad` and product `614f8a9bca5e`; an independent review run got product `4b0b277c7d7a`). A different value there on a re-run is expected, not a mismatch; the row counts are stable.

Negative checks: changing one product title after a fingerprint made `compare` exit 1 with `tables: product rows 8 -> 8 (content checksum differs)`; `drill --db autocommerce`, `PGHOST=db.example.com drill ...` and `PGHOSTADDR=192.0.2.1 drill ...` all stopped at `sandbox_guard` without touching anything. The unit tests also cover `PGSERVICE`, a non-loopback server address (stops before `pg_dump`), a probe that fails with a connection error (not counted as blocked) and the staging `--compose-file` mode.

**What this proves and what it does not.** It proves the current schema (Medusa 2.23.1 + every AutoCommerce module on `main` at `4076b02`) survives `pg_dump -Fc` / `pg_restore` with identical data, sequences, constraints and working append-only and no-truncate triggers, and that a restore of this size takes about a second. It does **not** prove: restic and B2 (no account yet; the staging drill `restore-drill.sh` covers that once a server exists), restore of a production-sized database, the RTO with a real server, Postgres 17 (the staging image; the container here has 16), or the `--compose-file` mode and the new `backup.sh` counts against a real staging stack (no server; the count query was run against the local drill database: `financial_entry=200 ops_exception=20 order=0 product=8 supplier_order=0`). Orders were 0 because the demo seed creates none; order tables are covered by schema and row checks only.

**Re-run of 2026-12-12 09:34 UTC** (AG-015-29; branch `claude/prompt-009-015-wave-2c` at `a8febca`, PostgreSQL 16.15, 226 migrations applied, 239 tables): `RESTORE DRILL OK`, `compare` identical (digest `c8aa1f436c509b99`, 1338 rows, 73 non-empty tables, 944 indexes, 505 constraints, 24 triggers). 12 tables probed, DELETE and TRUNCATE both `blocked` on all 12; the new step `pause_state` shows the restored active pauses equal the pre-dump ones and that a `global` pause event inserted after the restore is effective (rolled back afterwards).

Findings of this run, fixed in the same change:
- The drill failed on `privacy_request_event`: its trigger is named `*_no_change` (not `*_append_only`) and raises `is append-only` instead of `is not allowed`, so the probe saw a "connection error" and did not count it as blocked. The probe now accepts both suffixes and both messages.
- 8 of the 12 append-only tables were empty in the seed and would have been skipped; the seed now fills them (see above).
- IR-W2-04 H1 (restore erases the containment pause): documented in "Restore after an older snapshot" steps 1 and 6, and now checked by the drill's `pause_state` step. The drill cannot call the admin API; it proves the table state, the API call stays a manual step.
- IR-W2-04 M3 (`PGHOSTADDR` / `PGSERVICE` bypass): already closed; re-verified, `PGHOSTADDR=192.0.2.1`, `PGSERVICE=prod` and `PGSERVICEFILE=/tmp/x` each stop at `sandbox_guard` before anything is touched.
- Definitions are compared normalised (casts, parentheses and whitespace removed before hashing); 944 index and 505 constraint definitions matched.
- Not proven: ledger tables hold only synthetic data; real Stripe/supplier rows, Redis, restic/B2 and Postgres 17 are untested (unchanged from above).

**Re-run of 2026-12-19** (B160-04; `main` with 250 tables, Postgres 16, synthetic seed, 997 rows, dump 753 KB): `RESTORE DRILL OK`, `compare` identical. New step `ledger_balance`: the entry count and the sum of `amount_minor` per currency and status of `financial_entry` must be equal before and after (EUR confirmed, 200 entries, sum 943700 minor units). Timing: dump 0.25 s, `pg_restore` 2.06 s, whole drill about 5 s. This supports the RTO proposal (the restore itself is minutes at most on a small database; the 4 h is server, secrets and checks) but not a statement about production size. RPO stays the proposed 24 h with a manual dump before each release, GUESS until the owner confirms. Local Postgres only; nothing live.

## Change log
- 2026-12-12 AG-015-29: drill re-run on the wave-2c schema; seed covers all append-only tables; probe handles `_no_change` and the privacy wording; new `pause_state` step.
- 2026-12-11 PROMPT-015 AG-015-03a: created; recovery targets, data inventory, Redis loss rules, restore after an older snapshot, controlled restore test with evidence.
- 2026-12-11 AG-015-03a review fixes (IR-W2-04): restore re-activates the pause before the worker starts (H1); trigger count and comparison source, staging fingerprint via `docker compose exec`, row counts in `backup.sh` (M1, M2); stricter sandbox guard (M3); TRUNCATE probe and error-text match (L3); grouping limit (L2); re-run on `main` 4076b02 and which values change between runs (L4, L5).
- 2026-12-19 B160-04: drill gets a `ledger_balance` step and a re-run on current `main`.

## Restore check from the latest dump (B178-03)

[`scripts/ops/restore_check.py`](../../scripts/ops/restore_check.py) restores the newest `*.dump` of a directory into a scratch database (`ac_restore_*` only, same guards as `restore_test.py`) and then checks two things: key table row counts are not below the counts the backup run recorded (`--expected counts.json`, e.g. `{"order": 12, "product": 8}`), and order numbers stay continuous (`order_display_id_seq` is at or above the highest `order.display_id`, no duplicate, no gap). Run: `python3 scripts/ops/restore_check.py --dump-dir /backups --db ac_restore_check --expected counts.json`. Exit 0 prints `RESTORE CHECK OK`. The checker is unit-tested with fixtures ([`test_restore_check.py`](../../scripts/tests/test_restore_check.py)); it has not been run against a real dump in this environment (no database here), the `order_display_id_seq` name follows from `"display_id" SERIAL` on table `order` in `@medusajs/order` 2.23.1 migration `Migration20240604100512` (checked in the npm package; Postgres names a SERIAL sequence table_column_seq), but a real dump has not confirmed it.
