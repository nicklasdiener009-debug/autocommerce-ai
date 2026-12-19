---
name: payments_stripe
description: Stripe payment provider (TEST mode only), webhook, refunds.
---
# Capsule: payments_stripe
Last verified: 33cb9017 (PR 120 head, branch claude/prompt-009-015-wave-2c). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/modules/stripe-checkout/{service,guard,refund,webhook,signature,money,client,return-url}.ts
- src/api/guards/stripe-webhook.ts (raw body, size limit, path)
- src/api/store/checkout, src/workflows/post-purchase/flows.ts (refund execute)
- src/jobs/{detect-unreconciled-payments,refund-reconcile-sweep}.ts

## Dead letter and replay (B167-03)
- Verified-but-unacted events (orphaned, amount/binding mismatch, 500) are stored in stripe_dead_letter (order_access module, id = event id, raw_body = payload: never log/return). Guard: keepDeadLetter + evaluateCapture in src/api/guards/stripe-webhook.ts.
- Replay: POST /admin/ac/webhook-dead-letters/:id/replay (admin user), src/lib/webhook-replay.ts; reruns evaluateCapture, re-signs the body (signReplayBody) so verifyStripeEvent is unchanged. Replayed = no-op; refund/dispute refused while an earlier capture is pending. Pure rules: modules/stripe-checkout/dead-letter.ts.
- Exactly once (B170-01): statuses pending, replaying, replayed, superseded, expired. Replay takes the letter with an atomic pending -> replaying update (stale after 10 min) and, for processing_failed letters, claims the Stripe event id first: claim taken by a delivery = superseded noop. Guard marks a pending processing_failed letter superseded after a 2xx. related_ref = payment intent id (capture, refund, dispute) so out_of_order matches. Refund events are replayable. Crash-safe retake (IR-206): the letter claim carries a replay_token, and claimStripeEventForReplay marks event_claimed_by_replay in the same transaction as the event claim, so a stale retake treats the crashed replay's claim as its own (re-processes, once) while a delivery's claim still supersedes; a woken crashed replay cannot release or finish (token mismatch). Retention: ac-data-retention redacts raw_body (closed 30 d, pending 90 d -> expired). Spec: integration-tests/http/stripe-dead-letter-replay.spec.ts.

## Invariants
- Live keys: backend refuses to start unless the secret is sk_test_ (guard.ts, D-020). Names the variable, never its value.
- Refund: only with an allow Authorization; per-attempt idempotency key; unknown outcome is reconciled by lookup, never re-sent.
- Webhook: verify signature before any parsing of effects; unknown event types ignored.
- Refund events (B167-02): `refund.failed|updated`, `charge.refund.updated` with a failed/canceled refund carrying our metadata fail the refund request (flows.ts handleProviderRefundFailed, under the order money lock); a succeeded one moves succeeded -> failed and its ledger booking is corrected to zero; `refund_failed` exception (critical after success). Ledger booking key is per attempt (attempt 1 keeps the v1 key). No refund is sent while the order has a withdrawn, unreversed chargeback (`order_disputed`).
- Never log customer data or card data. Fake keys in tests only by string concatenation.

## Test commands
- HTTP: integration-tests/http/stripe-refund-failed.spec.ts (fixture `failRefund`, refund mode `pending`).
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/stripe-checkout` (path under apps/backend)
- Scope: src/modules/stripe-checkout src/api/guards/__tests__/stripe-webhook
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Live-Stripe guard 13af225d (IR-101, B119-10 fix); B115-05 webhook body limit 80ca713e (IR-107); B123-05 webhook security (IR-113); B121-06 bounce (IR-117).

## Gotchas
- Webhook route uses a fixed raw-body path; changing middleware order breaks signature checks.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
