# Stripe account setup checklist

Status: proposed
Owner: CEO (B174-04)

What must exist in the owner's Stripe account before launch, and the read-only script that reports what is missing. Facts that need a primary source are marked **UNVERIFIED** with the Stripe page to confirm them against; nothing here was checked against a live account. Test mode first, live only with an owner decision (D-020). The webhook is created by `scripts/ops/stripe_webhook_setup.py` (branch task/B162-01-stripe-webhook-setup until merged); keys and secrets go into the env file per [env-reference.md](env-reference.md) and [go-live-checklist.md](go-live-checklist.md).

## Check it
```
STRIPE_CHECK_KEY=rk_test_... python3 -I scripts/ops/stripe_account_check.py --backend-url https://api.example.com
```
The key is a **restricted** key with read permission only on Account, PaymentMethodConfiguration and WebhookEndpoint (UNVERIFIED permission names: https://docs.stripe.com/keys#create-restricted-api-secret-key). A secret key (`sk_`) is refused and a live key needs `--live`. The script sends GET requests only, prints no key or secret, and exits 1 if anything is MISSING, 2 on a refused key. `MANUAL` rows cannot be read through the API and are ticked by the owner. `UNKNOWN` means the key lacks that permission. Tests: `python3 -m unittest scripts/tests/test_stripe_account_check.py` (recorded fixture shapes, a fake local Stripe).

## What must exist
| Item | Where | Checked by script |
|---|---|---|
| Account active: charges and payouts enabled, nothing currently due | Dashboard, Settings, Business | yes |
| API keys: test pair for staging, live pair later. The backend uses `STRIPE_TEST_SECRET_KEY` until the owner approves live | Developers, API keys | key mode only |
| Webhook endpoint at the backend webhook path with `refund.failed` and `charge.refund.updated` as well as the checkout and dispute events | `stripe_webhook_setup.py --apply` | yes |
| Payment methods: card, iDEAL, SEPA Direct Debit on the default configuration. Checkout sessions set no `payment_method_types` (`apps/backend/src/modules/stripe-checkout/service.ts`), so the Dashboard configuration decides what the buyer sees | Settings, Payment methods | yes (`--methods` to change) |
| Default currency EUR | account | yes |
| Branding: logo or icon and a colour, shown on the hosted Checkout page | Settings, Branding | yes |
| Statement descriptor (what appears on the card statement) | Settings, Business, Public details | yes |
| Payout schedule | Settings, Payouts | yes; the choice is the owner's (UNVERIFIED defaults: https://docs.stripe.com/payouts) |
| Radar default rules left on | Radar, Rules | no, MANUAL (https://docs.stripe.com/radar) |
| Tax and invoice settings | see [owner-launch-todo.md](owner-launch-todo.md) | no, MANUAL |

## Notes
- iDEAL and SEPA availability depends on account country and activation (UNVERIFIED: https://docs.stripe.com/payments/payment-methods/overview). A method that Stripe lists as not available shows as MISSING here.
- Refunds on delayed methods can fail later (`refund.failed`); that is why the webhook must subscribe to it.
- Setup order: finish onboarding, create restricted key, run the check, fix MISSING rows, create the webhook, store `STRIPE_WEBHOOK_SECRET`, run the check again, then the smoke test with a test card.
