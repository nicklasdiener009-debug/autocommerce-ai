# Rollback and incident playbooks

Status: proposed
Owner: CEO (B124-06)

Step-by-step commands for the four incidents that most need them under pressure: a failed deploy, a bad migration, a Stripe webhook outage and a supplier feed outage. Every command here is copied from the runbook that owns it, which stays the source of truth; if a command here and its source differ, the source wins and this page is fixed. Severities, roles, pause switches and the incident frame (detect, contain, tell the owner, keep evidence, recover, verify) are in [incident-response.md](incident-response.md); read section 4 there first.

**Current state.** Written for the private staging stack ([staging-runbook.md](staging-runbook.md)). No production server exists and none of these playbooks has been run in a live incident. All commands run on the VM in the repository folder. `C` below is short for `docker compose -f docker-compose.staging.yml`; type the full command if your shell has no alias:
```
alias C='docker compose -f docker-compose.staging.yml'
```

## 1. Failed deploy (no migrations in the release)
Symptom: smoke test fails after an update ([staging-runbook.md section 5](staging-runbook.md#5-smoke-test-after-every-deploy-or-update)), backend or storefront unhealthy, new errors in logs.
1. Contain: nothing has changed in the database, so roll back at once; diagnose afterwards.
2. Check the release had no migrations: `git diff --stat <old>..<new> -- apps/backend/src/**/migrations` (empty output = none). If it had, go to section 2.
3. Write the previous image tags to `.env` (`BACKEND_IMAGE`, `STOREFRONT_IMAGE`; keep the `COMPOSE_FILE` line), then:
   ```
   C --profile stripe --profile mail up -d --wait
   C --profile stripe --profile mail ps
   ```
4. Verify with the smoke test:
   ```
   curl -s localhost:9000/health
   curl -s -H "x-publishable-api-key: $PK" localhost:9000/store/regions
   curl -s -o /dev/null -w '%{http_code}\n' localhost:8000/nl
   C logs --tail 20 stripe-cli
   ```
   Then one TEST checkout (card `4242 4242 4242 4242`) and one declined card (`4000 0000 0000 0002`).
5. Keep evidence: `C logs --tail 200 backend worker storefront > /tmp/INC-<id>-logs.txt` (ids only when quoting them anywhere). Old images are kept (the last three tags), so the failed release can be inspected later.

Source: [staging-runbook.md sections 6 and 7](staging-runbook.md#7-rollback).

## 2. Bad migration (failed, or applied but wrong)
Medusa migrations are forward-only. Choose: **fix forward** (a new release with a corrective migration; preferred when data written since the migration must be kept) or **restore** the pre-update backup (loses everything written after it). Restoring live data outside staging is the owner's decision.
1. Contain: stop writers, keep Postgres running:
   ```
   C stop backend worker storefront stripe-cli
   ```
2. Keep evidence: dump the current database before anything else and keep it until the review:
   ```
   C exec -T postgres pg_dump -U autocommerce -d autocommerce -Fc > pre-repair-$(date -u +%Y%m%dT%H%M%SZ).dump
   ```
3. Restore (if chosen). The update procedure took an on-demand backup (`sh docs/operations/staging/backup.sh`) right before migrating. Pick it with `restic snapshots`, then:
   ```
   C exec -T postgres dropdb -U autocommerce autocommerce
   C exec -T postgres createdb -U autocommerce autocommerce
   docker run --rm -i --env-file ./backup.env restic/restic:0.18.1@sha256:... dump <snapshot> autocommerce.dump \
     | C exec -T postgres pg_restore -U autocommerce -d autocommerce --no-owner --exit-on-error
   ```
   Use the exact pinned restic image from `docs/operations/staging/restore-drill.sh`. Deleting the live database needs CEO confirmation (owner outside staging).
4. Start the previous release (section 1 step 3). A restore erases pauses set after the snapshot: start only `backend` first, re-activate the `global` pause and confirm it ([incident-response.md section 3](incident-response.md#3-controls-that-exist)), then start `worker` and the rest.
5. Verify: smoke test (section 1 step 4); compare table, product and order counts with the drill output; follow [backup-restore.md section 5](backup-restore.md#5-after-restoring-an-older-snapshot) for payments and supplier orders made after the snapshot.
6. Before the fixed release: `python3 scripts/ops/migration_check.py --db --base-ref <old sha>` on a throwaway database (fresh, snapshot drift, down, upgrade with seeded rows).

Sources: [staging-runbook.md sections 8 and 10](staging-runbook.md#10-restore-procedure), [backup-restore.md sections 3 to 5](backup-restore.md#4-restore-procedure), [scripts/ops/migration_check.py](../../scripts/ops/migration_check.py).

## 3. Stripe webhook outage
Symptom: customers paid on Stripe but the order page stays `pending`; Stripe shows failed deliveries; `[stripe-webhook] webhook.rejected`, `[notifications] payment.unreconciled` or the operator e-mail; exceptions of kind `payment_uncertain`. Severity SEV2, SEV1 if captures without orders pile up.
1. Contain: nothing to pause (the webhook only records payments). Never mark a payment paid by hand.
2. Find which side fails:
   ```
   C --profile stripe --profile mail ps
   C logs --tail 50 stripe-cli          # staging forwarder; expect "Ready!"
   C logs --tail 200 backend | grep -E 'stripe-webhook|payment\.'
   ```
   - `400` / `invalid_signature` for every event: `STRIPE_WEBHOOK_SECRET` does not match; re-create it (staging-runbook section 4.8) and restart backend and worker.
   - connection refused or timeout: backend down, Caddy not routing `/hooks/*`, or firewall; on staging restart the forwarder with `C --profile stripe up -d --wait stripe-cli`.
   - `200` but no order: the worker is not running (`MEDUSA_WORKER_MODE=worker`), or `payment.amount_mismatch` (not paid on purpose).
3. Recover: resend each missed event (Dashboard "Resend", or `stripe events resend <event_id>`). Processing is idempotent (`processed_stripe_event`), so a resend never makes a second order.
4. Verify: every affected cart has an order or a recorded refund decision; `ac-detect-unreconciled-payments` raises no new alert for an hour; a reconciliation run (`POST /admin/ac/finance/reconciliations`) shows no `capture_ref_mismatch`. Refunds only by the owner.

Sources: [troubleshooting.md, Webhook delivery failure](troubleshooting.md#webhook-delivery-failure), [incident-response.md section 5.1](incident-response.md#51-payment-webhook-failures-sev2-sev1-if-captures-without-orders-pile-up).

## 4. Supplier feed outage
Symptom: supplier `health` `failing`, sync runs with `run_failed`, `unavailable`, `timeout`, `auth_failed`, `rate_limited` or `stale_feed` events, `supplier_rejected` exceptions. Severity SEV2 with a real supplier (customer delays), SEV3 in simulation.
1. Get an admin token (admin user, never an API key; type the password, do not paste it into chat):
   ```
   TOKEN=$(curl -s -X POST localhost:9000/auth/user/emailpass -H 'content-type: application/json' \
     -d '{"email":"<admin email>","password":"<typed>"}' | jq -r .token)
   ```
2. Inspect recent runs: `curl -s -H "authorization: Bearer $TOKEN" localhost:9000/admin/ac/suppliers/<id>/runs`, one run: `GET /admin/ac/suppliers/runs/<run_id>`.
3. Contain: pause the supplier so the scheduler stops retrying it, and pause supplier order submission if submissions fail:
   ```
   curl -s -X POST localhost:9000/admin/ac/suppliers/<id>/status -H "authorization: Bearer $TOKEN" \
     -H 'content-type: application/json' -d '{"status":"paused"}'
   curl -s -X POST localhost:9000/admin/ac/governance/pauses -H "authorization: Bearer $TOKEN" \
     -H 'content-type: application/json' -d '{"scope":"supplier_orders","reason":"incident INC-<date>-<n>"}'
   ```
4. Recover: wait for the supplier, or route orders to another eligible supplier ([commerce-operations.md section 4.2](../architecture/commerce-operations.md)). Reconcile uncertain submissions (`GET /admin/ac/supplier-orders?store_id=&order_id=`, `POST /admin/ac/supplier-orders/<id>/reconcile`). When the feed is back: `{"status":"active"}` on the same status route, then one manual sync `POST /admin/ac/suppliers/<id>/sync` (202 with a run id; 409 `sync_in_progress` means one is already running), and lift the pause with `POST /admin/ac/governance/pauses/lift` and the same body.
5. Verify: the next run reports `run_succeeded`; stock and cost match the feed; no open `supplier_rejected` exceptions. Customer delay messages only through the owner.

Sources: [incident-response.md sections 3 and 5.6](incident-response.md#56-other-types-short), routes in [`src/api/admin/ac/suppliers/`](../../apps/backend/src/api/admin/ac/suppliers/route.ts).

## Change log
- 2026-12-12 B124-06: created from the staging runbook, troubleshooting, backup-restore and incident-response commands.
