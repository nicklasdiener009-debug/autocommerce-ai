# Go-live runbook: one check, one approval

Status: proposed
Owner: CEO (B162-06); the approval in section 4 is the owner's

One command runs every go-live gate and prints a GO / NO-GO table. Each NO-GO row has a one-line fix, with the exact command where the fix is a script we ship. When every row is GO, the only human step is a typed approval. The script never switches live payments on by itself: it writes the live switches to a new file and prints the commands that apply them. The full manual list stays in [go-live-checklist.md](go-live-checklist.md); this runbook automates its checkable parts.

## 1. Run the check

```
export SMOKE_ADMIN_EMAIL=... SMOKE_ADMIN_PASSWORD=...   # admin login for the backend gates
python3 -I scripts/ops/go_live_check.py --env-file apps/backend/.env.production \
  --backend-url https://<backend origin> --drill-report drill.json \
  --backend-log backend.log \
  --probe-job ac-detect-unreconciled-payments=<min> --probe-job ac-notification-retries=<min> \
  --probe-job ac-supplier-sync-scheduler=<min> \
  --json go-live.json
```

`--backend-url` must be https (http only for localhost), because the admin login goes over it. `<min>` is each job's last-run age in minutes (the job list is `JOB_MAX_AGE` in [launch_probe.py](../../scripts/ops/launch_probe.py)). Exit 0 means every gate is GO, 1 means at least one NO-GO. The output of each gate script goes to a log folder (printed as `logs:`); the table holds only names, counts and statuses, never a secret value. `--json` writes the same rows for the launch status page.

## 2. Gates

| Gate | What it proves | Fix when NO-GO |
|---|---|---|
| `preflight` | [preflight.py](../../scripts/ops/preflight.py) on the env file has no BLOCK | fix the BLOCK lines, re-run preflight |
| `secrets` | every required secret variable is set (names only) | `python3 -I scripts/ops/gen_secrets.py --out <new file>` (B162-02); the webhook secret comes from the webhook script |
| `legal_seller` | `legal_seller_check.py` (B162-03) passes on the env file | fill the fields of `legal-seller.template.env` |
| `live_guard` | the backend has the per-store live-payment policy (`AC_ALLOW_LIVE_PAYMENTS`, `AC_LIVE_PAYMENT_STORES`) | owner decision superseding D-020, then merge the live guard branch (B115-02, IR-101) |
| `webhook_events` | the Stripe TEST endpoint for this backend subscribes exactly the handled events (read only, via `stripe_webhook_setup.py`, B162-01) | `python3 -I scripts/ops/stripe_webhook_setup.py --backend-url <url> --apply --secret-out <file>` |
| `smoke` | `smoke.py` (B161-05) passes against the backend | fix the failing step, re-run smoke |
| `ledger_recon` | no unresolved (open, in progress or waiting for approval) `reconciliation_discrepancy`, `refund_failed` or `payment_uncertain` exception in any store; an unreadable answer or zero stores is NO-GO | resolve them in the admin exceptions queue |
| `backup_drill` | the last [restore drill](backup-restore.md) report passed and is at most 30 days old (`--max-drill-age-days`) | `python3 -I scripts/ops/restore_test.py drill --db ac_restore_golive --report drill.json` on a sandbox copy |
| `alerts` | `/health` answers, no active admin alert, and [launch_probe.py](../../scripts/ops/launch_probe.py) is quiet on the backend log with every job's last-run age; without `--backend-log` (or with `--no-backend-log`) it is NO-GO | follow [launch-week-alerts.md](launch-week-alerts.md) per rule |

A gate that could not run (no URL, no login, script not merged yet) is NO-GO, never GO. A script that is not on the current branch is named with the branch that brings it.

## 3. Money exceptions before launch

`ledger_recon` reads the same exception counts as the alerts banner. Resolve each exception in the admin queue (or dismiss it with a note), then re-run the check. Running a fresh reconciliation (`POST /admin/ac/finance/reconciliations`) is a separate admin action; the check itself only reads.

## 4. The one approval step

When every gate is GO the script prints the prepared command. The owner types the approval with the store ids that may take live payments:

```
python3 -I scripts/ops/go_live_check.py <same flags> --approve "GO LIVE acstore_<id>[,acstore_<id>]"
```

It re-runs every gate, refuses unless all are GO, the phrase matches exactly and every store id exists in `GET /admin/ac/stores`, and writes `go-live.switches.env` (mode 0600, never overwritten) with `AC_ALLOW_LIVE_PAYMENTS=true`, `AC_LIVE_PAYMENT_STORES`, `NODE_ENV=production` and `AC_ENVIRONMENT=production`. It prints the remaining commands, which it does not run: create the live webhook (`stripe_webhook_setup.py --live ...`), add the switches, live key and live webhook secret to the env file, run preflight with `--owner-approved-live`, restart, smoke. After creating the live webhook, run `stripe_webhook_setup.py --live --key-env STRIPE_LIVE_SECRET_KEY --backend-url <url>` once more without `--apply`: it must print `plan=noop`. Signing in to Stripe live mode and copying the live key stay with the owner.

## 5. Rollback

Remove the four switch lines and put the test key back (see [go-live-checklist.md](go-live-checklist.md), "Live switches"); `AC_ENVIRONMENT=staging` stops every live effect at once.
