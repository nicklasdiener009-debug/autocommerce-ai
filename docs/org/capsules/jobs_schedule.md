---
name: jobs_schedule
description: Scheduled jobs: list, cadence, flags, idempotency.
---
# Capsule: jobs_schedule
Last verified: ebc0161a (PR 120 head, branch claude/prompt-009-015-wave-2c; paths checked by scripts/org/check_capsules.py). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/jobs/*.ts (each exports config {name, schedule} and a default function)
- src/jobs/README.md
- src/workflows/order-ops/jobs.ts (scheduleEnabled)
- src/workflows/commerce-ceo/schedule.ts

## Invariants
- Cadences: order-ops-sweep and notification-retries every minute; ac-alerts, detect-unreconciled, publication-recovery, refund-reconcile, supplier-sync-scheduler every 5 min; hourly: finance-backfill, marketing-ops, pricing-alerts, stock-alerts; daily: data-retention 02:50, measurement-stripe-sync 03:30, ceo-reports 00:15; weekly owner-digest Mon 06:00.
- Every job must be idempotent and safe to overlap; use leases or per-row claims.
- Clock comes from an injected now, not Date.now in logic (B120-03).
- Feature flags gate: DATA_RETENTION, order-ops schedule, ceo schedule.

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/jobs/__tests__` (path under apps/backend)
- Scope: src/jobs/__tests__
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Jobs idempotency/clock fix 3c9fa6c0 (IR-108).

## Gotchas
- Reload the list with: ls src/jobs; grep -n schedule src/jobs/*.ts.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
