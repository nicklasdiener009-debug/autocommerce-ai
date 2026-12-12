# Stripe test-to-live switch checklist (B113-04)

Status: procedure only. The system is Stripe TEST mode only (D-020). Switching to live needs the owner's explicit approval **and a code change**: the backend refuses live keys. Nothing in this file may be run until the owner says so in their own words. Order around this file: [go-live-checklist.md](../operations/go-live-checklist.md), [activation-checklist.md](../operations/activation-checklist.md) step 1.

## 1. What the code enforces today (checked with grep)
- Live-key guard: `apps/backend/src/modules/stripe-checkout/guard.ts`. `STRIPE_TEST_SECRET_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_API_KEY` must be empty or start `sk_test_`/`rk_test_`; any value starting `sk_live_`/`rk_live_` in any variable stops startup (`LiveStripeKeyError`).
- Key read: `STRIPE_TEST_SECRET_KEY`; webhook secret: `STRIPE_WEBHOOK_SECRET` (`whsec_...`), `modules/stripe-checkout/client.ts`.
- Webhook endpoint path: `/hooks/payment/stripe-checkout_stripe-checkout` (`api/guards/stripe-webhook.ts`, constant `STRIPE_WEBHOOK_PATH`). The guard checks the `stripe-signature` over the raw body (300 s tolerance), drops duplicate event ids, orphaned sessions, amount mismatches and cart-binding mismatches, and answers 200 without creating an order.
- Events forwarded in staging (`docker-compose.staging.yml`): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`. The live endpoint must subscribe to exactly these.
- The staging Stripe CLI container refuses a non-test key by design.
- Preflight (`python3 -I scripts/ops/preflight.py <env-file>`) reports a live key as BLOCK unless approved.

## 2. Preconditions (all must be true, owner confirms each)
- [ ] Written owner decision superseding D-020, naming the date and the first live amount cap
- [ ] A full test-mode cycle passed: pay, webhook, order, refund, failed payment, expired session
- [ ] 7 clean reconciliation days (activation-checklist step 1)
- [ ] Legal seller data real (`LEGAL_SELLER_*`), terms, refund and imprint pages reviewed by the owner's lawyer; accountant confirmed VAT handling
- [ ] Stripe account activated by the owner (identity, bank account); Stripe fees accepted
- [ ] Email relay live and tested ([email-deliverability.md](email-deliverability.md))
- [ ] Backup taken and restore drill passed ([backup-restore.md](../operations/backup-restore.md))

## 3. Code change (separate reviewed PR, opus review, not part of this docs brief)
Replace the blanket TEST-only guard with an explicit allow switch, for example `AC_STRIPE_MODE=live` required together with `AC_ENVIRONMENT=production`, so a live key can never start by accident in staging or dev. Keep the guard test-first for every other environment. Add unit tests for: live key without the switch (refuses), live key in staging (refuses), test key in production (refuses).

## 4. Switch procedure (owner present, small first amount)
1. Create the live webhook endpoint in the Stripe dashboard: URL `https://[BACKEND_HOST]/hooks/payment/stripe-checkout_stripe-checkout`, the four events in section 1.
2. Copy the endpoint's signing secret to the production secret store as `STRIPE_WEBHOOK_SECRET` (new per environment; never reuse the test one). Never paste keys into chat, tickets or files in the repo.
3. Create a restricted live key with only what the code calls (Checkout Sessions create/retrieve/expire, Refunds, PaymentIntents read); store it as the secret env var named in the code change. Never use the root secret key.
4. Deploy with the new variables; startup must pass the guard; preflight exit 0.
5. Place one real order of the lowest price with the owner's own card. Verify: webhook delivery 200 in Stripe, order created once, order mail arrives, ledger entry exists.
6. Refund that order from the admin refund flow; verify the refund event and ledger reversal.
7. Raise limits only after 3 more clean days.

## 5. Rollback
- Immediate stop: activate the containment pause (all `global`), then set the Stripe key variable back to the test key and `AC_STRIPE_MODE` off, restart backend and worker.
- Disable or delete the live webhook endpoint in Stripe so no new events arrive.
- Refund any live order by hand in Stripe and record it with a reversing ledger entry (the ledger is append-only).
- Rotate the live key and webhook secret if either may have leaked.

## 6. Who approves what
| Step | Approver |
|---|---|
| Superseding D-020, going live, any real order | Owner, explicit, in writing |
| Code change PR | Independent opus review, then merge per D-019 |
| Key creation and storage | Owner only (secrets never pass through Claude sessions) |
| Rollback | Anyone on call may pause; owner decides on resuming |
