---
name: disputes_accountant_export
description: Stripe disputes booked in the finance ledger and the monthly accountant export.
---
# Capsule: disputes_accountant_export
Last verified: 7e2419c0 (main after PR 136; PRs 129 and 134). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/workflows/finance/disputes.ts (Stripe dispute events to ledger entries, finance exception on amount change)
- src/lib/finance/chargebacks.ts (pure chargeback and reversal totals from ledger entries)
- src/lib/finance/accountant-export.ts (pure: monthly CSV set and totals)
- src/scripts/accountant-export.ts (CLI: `accountant:export <store_id> <YYYY-MM> <out_dir>`)
- src/api/admin/ac/finance/accountant-export.zip/route.ts (admin download of the same set)
- src/modules/stripe-checkout/webhook.ts (maps dispute events to MappedDispute)

## Invariants
- Medusa holds no chargeback data: the ledger is the record. Per dispute id at most one `chargeback` and one `chargeback_reversal`, idempotent on `<store>:<kind>:<dispute id>:v1`.
- Replayed or re-ordered events never book twice; the first amount stands and a changed amount opens a finance exception.
- A new dispute opens a high exception; nothing here refunds or contacts anyone.
- Only confirmed entries count in totals, at their net after corrections; other currency and pending entries are reported apart.

## Test commands
- `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/workflows/finance src/lib/finance`
- Wrap noisy runs with `scripts/org/quiet.sh`.

## Gotchas
- Stripe webhook must subscribe to the dispute events and `refund.failed` / `charge.refund.updated` (owner launch to-do, see docs/operations/owner-launch-todo.md).
- Keep money in minor units (bigint); never float.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
