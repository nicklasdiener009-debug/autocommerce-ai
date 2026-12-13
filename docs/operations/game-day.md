# Game day: 12 incident scenarios

Status: draft (B140-06)
Owner: CEO (operations)

Rehearsal sheet for the first launch weeks. Each row names the detection signal that exists in the code (checked by `python3 scripts/org/check_game_day.py`, which fails if a backticked signal is not found in `apps/backend/src` or `docs/operations/staging`), the first action, who acts, and the runbook. A `GAP:` signal means the code emits nothing today: detect it by the manual check written there and fix the gap before live sales. Roles: owner (human), CEO agent, backend worker, finance agent. Nothing here authorises live Stripe, real orders or customer messages; those need the owner.

| # | Scenario | Detection signal | First action | Role | Runbook |
|---|---|---|---|---|---|
| 1 | Stripe webhook outage or signature failures | `webhook.rejected`, `webhook.dedupe_unavailable`, `webhook.lookup_failed` | Check Stripe dashboard delivery log, confirm `STRIPE_WEBHOOK_SECRET` name matches, replay failed events from Stripe, pause new checkouts if captures lack orders | CEO agent, owner for Stripe | [incident 5.1](incident-response.md) |
| 2 | Supplier mass-zero (stock or price feed suddenly empty) | `supplier_sync.run_abandoned`, `no_eligible_supplier` | Pause the supplier (`/admin/ac/suppliers/:id/status`), keep the last good catalogue, open exception, do not auto-delist | backend worker, CEO agent | [troubleshooting](troubleshooting.md) |
| 3 | Refund failure (provider refused or refund not confirmed) | `late_provider_refund`, `reconciliation_discrepancy` | Look up refund in Stripe dashboard, do not retry blindly (idempotent key), record outcome on the order exception | finance agent, owner | [incident 5.6](incident-response.md) |
| 4 | Dispute or chargeback | `dispute.opened`, `dispute.recorded` ([alert rows](observability.md#3-alert-proposal-free-tooling-only)) | Gather order, delivery and support evidence within the Stripe deadline, hold supplier payment for that order | owner, finance agent | [incident 5.6](incident-response.md) |
| 5 | Payment key mismatch (test key vs live key, wrong account, capture not matching order) | `payment.binding_mismatch`, `capture_ref_mismatch` | Stop checkout (governance pause), compare key mode and account by name only, never paste keys, reconcile affected orders | owner, CEO agent | [incident 5.1](incident-response.md) |
| 6 | Database restore | `autocommerce-backup-failed` | Stop writes, restore the newest verified dump per runbook, then re-run reconciliation and replay events after the snapshot | owner, CEO agent | [backup-restore](backup-restore.md) |
| 7 | Mail provider down | `send_failed` | Switch transport only through env by name, queue stays, resend after recovery without duplicates, tell the owner which customers waited | backend worker | [troubleshooting](troubleshooting.md) |
| 8 | Runaway promotion (discount too deep or stacking) | `alerts.run`, `alerts.failed`, `ac.governance.budget_overrun` | Deactivate the promotion in admin, list orders below margin, decide goodwill per owner rule | owner, finance agent | [incident 5.3](incident-response.md) |
| 9 | Stock oversell (more orders than supplier stock) | `out_of_stock`, `supplier_submission_uncertain` | Pause the product, contact supplier, offer customer a choice of wait or refund per withdrawal rules | CEO agent, owner | [incident 5.2](incident-response.md) |
| 10 | SSRF or abusive outbound request alert | `ssrf.blocked` ([alert rows](observability.md#3-alert-proposal-free-tooling-only)) | Block the URL host in config, rotate any credential the target could see, review logs for the request id | backend worker, owner | [incident 5.6](incident-response.md) |
| 11 | Admin lockout (owner cannot log in) | `admin.lockout`, or the owner reports it ([alert rows](observability.md#3-alert-proposal-free-tooling-only)) | Recover via the documented break-glass admin creation on the VM (SSH tunnel), then rotate the password and review the access log | owner | [staging runbook](staging-runbook.md) |
| 12 | Secret rotation (planned or after a leak) | `webhook.rejected` | Rotate in the secret store by name, redeploy, watch for rejected signatures for 15 minutes, revoke the old secret | owner, CEO agent | [staging runbook](staging-runbook.md) |

## How to rehearse
1. Pick a row, run it on staging only, with test keys and the demo store.
2. Time detection (signal seen) and containment (first action done); write both into the review.
3. Record every GAP you hit as an issue before launch.

## Change log
- 2026-12-13 B140-06: created.
