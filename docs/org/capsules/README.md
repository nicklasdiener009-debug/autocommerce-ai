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
| [disputes_accountant_export](disputes_accountant_export.md) | Stripe disputes in the finance ledger; monthly accountant export. |

## Capsules still to write (not on main yet)
A capsule describes merged code only. Write each one in the PR that lands the feature (or the first docs PR after it) and move the row into the table above. Source: `bash /mnt/project-files/state/ledger.sh grep <ID>` and `scripts/org/pr-board.sh` (once B172-02 exists).

| Feature | Brief or PR | Capsule to write |
|---|---|---|
| Dead-letter queue for failed jobs/mails | not on main | `dead_letter` |
| Withdrawal (14-day right) flow | not on main | `withdrawal` |
| GPSR product-safety data | not on main | `gpsr` |
| Image mirror pipeline | PR 144 (B169-11 follow-ups) | `image_mirror` |
| Supplier outage mode | PR 146 (B171-10) | extend `supplier_orders` |
| Markets gate (no shipping rate = unpurchasable) | B172-06 f3ce97f5 | extend `store_api_guards` |
| EU OSS threshold alert | not on main | extend `jobs_schedule` |
| Admin approvals self-confirm | not on main | extend `admin_authz_audit` |

## Checks
`bash scripts/org/docs_check.sh` runs check_docs.py, the 60-line capsule limit and the capsule and operations index coverage.

## Update rule
The worker that changes a module updates its capsule and bumps `Last verified` to its head sha in the same PR. Keep each file at 60 lines or fewer. Code refs only as `path:line@sha`, never pasted code.

## Ledger
`scripts/org/ledger.py` mirrors `/mnt/project-files/state/ledger.sh`: `python3 scripts/org/ledger.py append EV ID k=v ...`, `tail [N]`, `grep PATTERN`. Default file `/mnt/project-files/state/ledger.jsonl`, override with `AC_LEDGER`.
