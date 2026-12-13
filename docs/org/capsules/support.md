---
name: support
description: Support cases, inbound intake, internal notes, redaction, erasure, send security.
---
# Capsule: support
Last verified: ebc0161a (PR 120 head, branch claude/prompt-009-015-wave-2c; paths checked by scripts/org/check_capsules.py). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/modules/support/service.ts (createCase, addInboundMessage, addInternalNote, redactInbound, eraseRequester)
- src/api/admin/ac/support/{cases,queue,knowledge,analytics}
- src/api/store/ac/support, src/lib/support-intake
- src/jobs/support-intake-sweep.ts

## Invariants
- Sender e-mail stored as hash for matching; identity verified only via an order reference check.
- Every row carries store_id; all queries scope by store.
- Sent replies: GDPR G2 anonymises recipient and PII, keeps text (decision 19:48Z).
- Close/resolve routes record the actor via live-actor.ts.

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/support` (path under apps/backend)
- Scope: src/modules/support src/api/admin/ac/support
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Support-send c95f1e7 (IR-91); B114-05 support hardening; B106-06 send security.

## Gotchas
- Intake parsing fix B119-09 was reviewed separately; check before touching parsers.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
