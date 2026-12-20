---
name: payments_stripe
description: Stripe payment provider (TEST mode only), webhook, refunds.
---
# Capsule: payments_stripe
Last verified: task/PR-payments (dc361513 + B180-04) merged with main incl. B171-01 (f1bb792, PR 161). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/modules/stripe-checkout/{service,guard,refund,webhook,signature,money,client,return-url}.ts
- src/api/guards/stripe-webhook.ts (raw body, size limit, path)
- src/api/store/checkout, src/workflows/post-purchase/flows.ts (refund execute)
- src/jobs/{detect-unreconciled-payments,refund-reconcile-sweep}.ts
- scripts/ops/stripe_webhook_setup.py (repo root): webhook endpoint setup; subscribes every `export const *_EVENT_TYPES` array in src/modules/stripe-checkout, so a new handled event goes in such an array (test: scripts/tests/test_stripe_webhook_setup.py).

## Invariants
- Live keys: backend refuses to start unless the secret is sk_test_ (guard.ts, D-020). Names the variable, never its value.
- Refund: only with an allow Authorization; per-attempt idempotency key; unknown outcome is reconciled by lookup, never re-sent.
- Webhook: verify signature before any parsing of effects; unknown event types ignored.
- Refund webhooks (B183-09): `refund.failed` and `charge.refund.updated` are applied in the guard (api/guards/stripe-webhook.ts -> workflows/post-purchase/flows.ts `applyStripeRefundEvent`) through the same classifier as a reconcile lookup: only a submitted request on the same attempt changes, exact amount and currency or a critical mismatch, never re-sent; succeeded-then-failed raises a critical exception without flipping. Read errors answer 500 (claim released, Stripe retries).
- Medusa never records our refunds (`summary.refunded_total` stays 0, B185-03): readers of refunded money add `post_purchase.succeededRefundMinor` (cancel guard, supplier gate `refund_settled`). Refund governance is `effect_mode: simulation` (Stripe TEST); see docs/operations/troubleshooting.md.
- Never log customer data or card data. Fake keys in tests only by string concatenation.
- Guard log lines name env vars only in the `env_vars` field (lib/log `ENV_NAMES_FIELD`, allow-list `LOGGABLE_ENV_NAMES`); never put a value there (B180-04).

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/stripe-checkout` (path under apps/backend)
- Scope: src/modules/stripe-checkout src/api/guards/__tests__/stripe-webhook
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Live-Stripe guard 13af225d (IR-101, B119-10 fix); B115-05 webhook body limit 80ca713e (IR-107); B123-05 webhook security (IR-113); B121-06 bounce (IR-117).

## Gotchas
- Webhook route uses a fixed raw-body path; changing middleware order breaks signature checks.
- Medusa hard-deletes replaced payment sessions and delays webhook jobs 5 s (webhook_delay). A paid event for a gone session is found by order_ref and raises payment_uncertain + operator alert (B171-01); never let it end in a log line only.
- Tests: one Redis, many DBs. applyTestEnv sets AC_EVENTS_QUEUE per process; fixture markPaid refuses expired sessions (pass slipThroughExpired only for defence-in-depth tests).

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
