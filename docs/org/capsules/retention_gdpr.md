---
name: retention_gdpr
description: Data retention sweep and privacy requests (access, deletion, correction).
---
# Capsule: retention_gdpr
Last verified: ebc0161a (PR 120 head, branch claude/prompt-009-015-wave-2c; paths checked by scripts/org/check_capsules.py). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/jobs/data-retention.ts (daily 02:50, DATA_RETENTION=off|dry|on)
- src/modules/privacy-request/{service,rules}.ts
- src/api/admin/ac/privacy-requests/**, src/api/store/ac/self-service/privacy-request, src/lib/retention
- src/subscribers/customer-mail-privacy.ts

## Invariants
- Request due 30 days after receipt; identity only via guest order ref + access token; an e-mail never verifies.
- Orders, payments, invoices and finance ledger are never deleted automatically (legal retention).
- Retention: 10 years per market (decision); order e-mail kept for fiscal retention then anonymised (G5).
- Sweep skips rows tied to open cases or open requests; only counts are logged (retention_run row).
- Run dry before on.

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/privacy-request` (path under apps/backend)
- Scope: src/modules/privacy-request src/jobs/__tests__
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- B124-07 GDPR G2/G5 (IR-115); B124-03 GDPR audit; B108-03 retention review.

## Gotchas
- Accountant to-do: confirm retention years (G4).

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
