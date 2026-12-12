# Alert rules and failure logs

Status: proposed
Owner: CEO (B106-08)

The alert list with thresholds, and the structured log lines behind it. No paid services. Code rules live in [apps/backend/src/lib/alerts](../../apps/backend/src/lib/alerts/rules.ts); probe rules run outbound from the VM ([observability.md](observability.md) section 3). Health: `GET /health` (liveness) and `GET /ready` (Postgres, Redis, queue backlog), see [request-ids-and-readiness.md](request-ids-and-readiness.md). Responses: [incident-response.md](incident-response.md).

## Failure log lines
One line per event through `formatLog` (identifiers and short codes only, `request_id` appended when inside a request).

| Area | Line | Meaning |
|---|---|---|
| Payment | `[stripe-webhook] webhook.rejected` | bad signature or payload |
| Payment | `[stripe-webhook] payment.amount_mismatch` | paid amount differs from the order |
| Payment | `[stripe-webhook] payment.orphaned` | payment without a matching cart |
| Payment | `[notifications] payment.unreconciled` | paid but no order after the grace time |
| Refund | `[post_purchase] governance.confirm_failed` | refund sent, spend confirm lost |
| Refund | `[post_purchase] ledger.record_failed` | refund sent, ledger entry lost |
| Refund | `[post_purchase] refund_reconcile_sweep.failed` | sweep run failed |
| Supplier | `[supplier_order] submit.outcome` | supplier answer was not `accepted` (fields: `outcome` rejected, not_sent, uncertain; `code`) |
| Supplier | `[supplier_order] submit.failed` | submission raised before or during send |
| Supplier | `[supplier_order] governance_confirm_failed` | spend confirm after a send was lost (reconcile later) |
| Supplier | `[supplier_order] event.emit_failed` | business event not published |

## Alert list and thresholds
| Alert | Source | Threshold | Severity | First action |
|---|---|---|---|---|
| backend down | `/ready` (code rule `backend_down`) and the external probe on `/health` | 2 failures in a row | SEV1 | incident-response section 2 |
| payment or refund exception | code rule `payment_refund_exceptions` | any open high or critical | SEV1 | open the exception in the control centre |
| unreconciled payment | `[notifications] payment.unreconciled` | any | SEV2 | check Stripe, then the order |
| webhook rejections | `[stripe-webhook] webhook.rejected` | more than 5 in 15 min | SEV2 | check the signing secret |
| supplier uncertain | `[supplier_order] submit.outcome` with `outcome=uncertain` | any | SEV2 | run reconcile, do not resend |
| supplier rejected or not sent | `[supplier_order] submit.outcome` | more than 3 in 1 h | SEV3 | check supplier health |
| job failures | code rule `job_failures` | 3 or more in the window | SEV2 | read the job log lines |
| reconciliation mismatch | code rule `reconciliation_mismatch` | any open | SEV2 | finance reconcile report |
| support backlog | code rule `support_backlog` | 20 tickets or oldest 24 h | SEV3 | support queue |
| backup failed | `BACKUP_FAILED` marker | marker or older than 26 h | SEV2 | backup-restore.md |
| disk | probe | over 85 % | SEV2 | free space |

Anti-flood: one alert per rule and key on change, a repeat at most every 6 h, SEV3 in the daily summary. The lines for webhook and supplier rules are counted by the probe from the container log; they are not code rules yet (follow-up).

## Log-noise check
`python3 -I scripts/ops/log_noise_check.py` fails when an event named in the table above is gone from the code, or one scope has more than 40 distinct events. Run it after changing log lines.
