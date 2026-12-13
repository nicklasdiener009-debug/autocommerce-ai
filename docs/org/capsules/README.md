# Code capsules

Status: active
Owner: lead

Short per-module briefs (max 60 lines): entry points, key files, invariants, test commands, unmerged branches, gotchas, last-verified sha. Read the capsule before opening source; briefs say `capsule: <name>` instead of describing code.

| Capsule | Scope |
|---|---|
| [order_ops](order_ops.md) | Order operations: fulfilment progress, side states, sweep, admin cancel decisions. |
| [supplier_orders](supplier_orders.md) | Supplier order creation, trace, connector calls, manual intervention. |
| [finance_ledger](finance_ledger.md) | Append-only finance ledger, corrections, reconciliation runs, CSV export. |
| [payments_stripe](payments_stripe.md) | Stripe payment provider (TEST mode only), webhook, refunds. |
| [notifications](notifications.md) | Customer and owner e-mail dispatch with retries and templates. |
| [support](support.md) | Support cases, inbound intake, internal notes, redaction, erasure, send security. |
| [pricing_floor](pricing_floor.md) | Price recommendation, margin floor, proposals/apply, promotion floor guard. |
| [retention_gdpr](retention_gdpr.md) | Data retention sweep and privacy requests (access, deletion, correction). |
| [storefront_checkout](storefront_checkout.md) | Storefront (Next.js) checkout, order status page, order link, store API checkout routes. |
| [jobs_schedule](jobs_schedule.md) | Scheduled jobs: list, cadence, flags, idempotency. |
| [admin_authz_audit](admin_authz_audit.md) | Admin route auth, actor recording, audit trail, governance. |
| [store_api_guards](store_api_guards.md) | Public store API guards: money lock, abuse limits, channels, hardening. |
| [fraud_risk](fraud_risk.md) | Post-payment risk screening, buyer velocity limit, owner-approved risk release (B135-03). |
| [admin_audit_table](admin_audit_table.md) | Durable insert-only admin_audit table for /admin/ac mutations (B130-01). |
| [stock_mass_zero](stock_mass_zero.md) | Supplier stock-feed hold when a sync would zero most in-stock SKUs (B130-08). |
| [refund_failures](refund_failures.md) | Refund amount re-check and Stripe refund.failed reversal with ledger correction (B132-02, B134-09). |
| [promo_overrun](promo_overrun.md) | Promotion usage-limit pre-check and honoured paid overrun alert (B126-02). |

## Update rule
The worker that changes a module updates its capsule and bumps `Last verified` to its head sha in the same PR. Keep each file at 60 lines or fewer. Code refs only as `path:line@sha`, never pasted code.

## Ledger
`scripts/org/ledger.py` mirrors `/mnt/project-files/state/ledger.sh`: `python3 scripts/org/ledger.py append EV ID k=v ...`, `tail [N]`, `grep PATTERN`. Default file `/mnt/project-files/state/ledger.jsonl`, override with `AC_LEDGER`.
