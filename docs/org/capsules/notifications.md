---
name: notifications
description: Customer and owner e-mail dispatch with retries and templates.
---
# Capsule: notifications
Last verified: task/B179-03-mail-audit (B179-08 on b185e57).

## Entry points and key files
- src/modules/notifications/{dispatch,service,container,customer-container,detection}.ts
- src/modules/notifications/templates/{customer,owner-digest,fulfilment/*}.ts
- src/modules/notifications/providers/
- src/jobs/notification-retries.ts (every minute)
- src/subscribers/customer-mail-*.ts, order-placed-confirmation.ts

## Invariants
- One record per (subject_id, template): a duplicate event never sends twice (ensureDispatch).
- Content and recipient read from verified Medusa state at send time, not from the event.
- A send failure retries with backoff in the job and never throws into the caller.
- Logs: identifiers and reason codes only, no addresses.
- Every customer mail ends with the seller footer (LEGAL_SELLER_*, templates/legal-footer.ts); the order confirmation also carries withdrawal info + model form (B179-08). AC_ENVIRONMENT=production refuses to render without a complete seller and medusa-config stops server start (fail closed).

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/notifications` (path under apps/backend)
- Scope: src/modules/notifications src/subscribers
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Bounce handler e24d9718 (IR-102); B106-04 lifecycle mails; B109-03 delivered mail EN; B111-08 mail snapshots.

## Gotchas
- Mail snapshot tests fail on any template wording change; update snapshots deliberately.
- Withdrawal copy mirrors apps/storefront/lib/legal-content/content-{nl,de}.ts: change both together. Register tests forbid "u"/"Sie" in copy.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
