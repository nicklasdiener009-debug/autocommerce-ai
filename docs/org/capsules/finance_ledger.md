---
name: finance_ledger
description: Append-only finance ledger, corrections, reconciliation runs, CSV export.
---
# Capsule: finance_ledger
Last verified: ebc0161a (PR 120 head, branch claude/prompt-009-015-wave-2c; paths checked by scripts/org/check_capsules.py). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/modules/finance-ledger/service.ts (record, correct, progress, exportEntries, runReconciliation, chargebackEntriesForOrders)
- src/workflows/finance/{logic,producers,reconcile}.ts
- src/jobs/finance-ledger-backfill.ts (hourly :17)
- src/subscribers/finance-ledger-{payment-refs,supplier-cost}.ts
- src/api/admin/ac/finance/{entries,entries.csv,reconciliations}

## Invariants
- Entries are never edited: corrections are new entries (correct()).
- Money is integer minor units; no floats.
- Reconciliation reads Medusa payment data read-only via Query and passes facts in; it never writes to Medusa.
- Export range is capped; a wider range is refused.
- Producers are idempotent per source reference.

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/finance-ledger` (path under apps/backend)
- Scope: src/modules/finance-ledger src/workflows/finance
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Finance fix 26fba33 (B121-01 review), B123-02 finance lows, B114-02 finance hardening (IR-106).

## Gotchas
- Slot/period rounding was a Medium in IR-108 (B120-03 fix).

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
