# Incident runbooks per alert

Status: draft (B166-02, 2026-12-19)
Owner: operations

One page per alert. Each page has the same five parts: meaning, who or what acts, safe first step, what NOT to do, when it is safe to ignore. General frame, severities and pause switches: [incident-response.md](../incident-response.md). Signal inventory: [launch-week-alerts.md](../launch-week-alerts.md) and [observability.md](../observability.md).

A unit test (`apps/backend/src/lib/alerts/__tests__/runbooks.unit.spec.ts`) fails when an alert rule id in `apps/backend/src/lib/alerts/types.ts` has no runbook file below, or when a listed file is missing.

| Alert | Code id | Runbook |
|---|---|---|
| Backend not ready | `backend_down` | [backend-down.md](backend-down.md) |
| Scheduled job keeps failing | `job_failures` | [job-failures.md](job-failures.md) |
| Refund or payment exception | `payment_refund_exceptions` | [refund-failed.md](refund-failed.md) |
| Ledger or reconciliation drift | `reconciliation_mismatch` | [ledger-drift.md](ledger-drift.md) |
| Support backlog | `support_backlog` | [support-backlog.md](support-backlog.md) |
| Governance pause active | `governance_pause` | [governance-pause.md](governance-pause.md) |
| Supplier stock feed held (mass zero) | log `supplier_stock_mass_zero_held` | [stock-mass-zero.md](stock-mass-zero.md) |
| Supplier sync or HTTP errors | log `supplier_sync.*` | [supplier-errors.md](supplier-errors.md) |
| Stripe webhook failures | log `webhook.*`, `payment.*` | [webhook-failures.md](webhook-failures.md) |
| Dispute opened | exception / webhook `dispute` | [dispute.md](dispute.md) |
| Supplier shipped after cancel | planned | [shipment-after-cancel.md](shipment-after-cancel.md) |
| Oversell | planned | [oversell.md](oversell.md) |
| Backup stale or failed | probe rule | [backup-stale.md](backup-stale.md) |
| OSS threshold near | planned | [oss-threshold.md](oss-threshold.md) |

"planned" means the alert signal is not a rule in `main` yet; the page says what to do when the signal appears or when you notice the condition by hand.
