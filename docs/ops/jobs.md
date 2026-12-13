# Scheduled jobs

Status: authoritative
Owner: platform
Topic: scheduled job registry, cron and time zone (B143-04)

## Time zone

Every schedule below is evaluated in **UTC**. Medusa registers each job in `apps/backend/src/jobs/` with its workflow engine (`workflow-engine-redis`, BullMQ repeat jobs). The schedule is passed as a cron `pattern` without a `tz` option, so it runs in the backend process's time zone. The backend image ([Dockerfile](../../apps/backend/Dockerfile)) does not set `TZ`, and the Node base image defaults to UTC. Do not set `TZ` on the backend in staging or production. If it is ever set, it must be `UTC` or every time below shifts (a test in `apps/backend/src/jobs/__tests__/jobs-doc.unit.spec.ts` checks the image and this table).

Times in local terms: 00:15 UTC is 01:15 CET (02:15 CEST) for the NL and DE markets.

## Registry

The test compares this table with each job's exported `config` (name and schedule). A new or changed job must update this table in the same change.

| File | Job name | Cron | TZ | Runs |
|---|---|---|---|---|
| `ac-alerts.ts` | `ac-alerts` | `*/5 * * * *` | UTC | every 5 minutes |
| `commerce-ceo-cycles.ts` | `ac-commerce-ceo-cycles` | `*/30 * * * *` | UTC | every 30 minutes |
| `commerce-ceo-reports.ts` | `ac-commerce-ceo-reports` | `15 0 * * *` | UTC | daily 00:15 |
| `data-retention.ts` | `ac-data-retention` | `50 2 * * *` | UTC | daily 02:50 |
| `detect-unreconciled-payments.ts` | `ac-detect-unreconciled-payments` | `*/5 * * * *` | UTC | every 5 minutes |
| `finance-ledger-backfill.ts` | `ac-finance-ledger-backfill` | `17 * * * *` | UTC | hourly at :17 |
| `marketing-ops-sync.ts` | `ac-marketing-ops-sync` | `17 * * * *` | UTC | hourly at :17 |
| `measurement-stripe-sync.ts` | `ac-measurement-stripe-sync` | `30 3 * * *` | UTC | daily 03:30 |
| `notification-retries.ts` | `ac-notification-retries` | `* * * * *` | UTC | every minute |
| `order-ops-sweep.ts` | `ac-order-ops-sweep` | `* * * * *` | UTC | every minute |
| `owner-digest.ts` | `ac-owner-digest` | `0 6 * * 1` | UTC | Mondays 06:00 |
| `pricing-alerts.ts` | `ac-pricing-alerts` | `17 * * * *` | UTC | hourly at :17 |
| `publication-recovery.ts` | `ac-publication-recovery` | `*/5 * * * *` | UTC | every 5 minutes |
| `refund-reconcile-sweep.ts` | `ac-refund-reconcile-sweep` | `*/5 * * * *` | UTC | every 5 minutes |
| `supplier-order-sweep.ts` | `ac-supplier-order-sweep` | `* * * * *` | UTC | every minute |
| `supplier-stock-alerts.ts` | `ac-supplier-stock-alerts` | `23 * * * *` | UTC | hourly at :23 |
| `supplier-sync-scheduler.ts` | `ac-supplier-sync-scheduler` | `*/5 * * * *` | UTC | every 5 minutes |
| `support-intake-sweep.ts` | `ac-support-intake-sweep` | `*/5 * * * *` | UTC | every 5 minutes |
| `validation-expiry.ts` | `ac-validation-expiry` | `*/10 * * * *` | UTC | every 10 minutes |

Several jobs are switched off unless an environment flag enables them; the flag is described in each job file's header comment. A disabled job still runs on its schedule and returns at once.
