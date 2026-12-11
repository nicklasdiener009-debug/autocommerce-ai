# Agent brief: AG-008-04 (Backend: read refunds and payment fees from Stripe, read-only)

Status: authoritative (ready to dispatch; D-033 (8); does not need the privacy adviser)
Owner: CEO

Prompt: PROMPT-008 · Task: wave 4 task G of the [implementation plan](implementation-plan.md) · Model: opus (`backend-worker`; payment data) · Permission level: C1

## Objective and context
Contribution stays `incomplete` until refunds are checked. Today an admin has to enter refunds, fees and "refunds checked until" by hand (D-033 (5)). The owner decided that these values are read from Stripe automatically, read-only, before real sales start (D-033 (8)). Our provider refuses every refund, and a refund made in the Stripe dashboard never reaches us ([spike](measurement-spike.md) section 1.2). This task closes that gap. It reads only. It never creates, captures, refunds or cancels anything.

## Task
A scheduled job, plus a pure mapping, that reads our captured payments from Stripe and writes `measurement_entry` rows through the `commerce_analytics` service (`addEntry`).
1. **Find payments.** For orders of each store captured since that store's last sync, read the PaymentIntent IDs that our provider stored in the payment session data (`src/modules/stripe-checkout/service.ts`). Use only the existing client (`createStripeClient`, `stripeOptionsFromEnv`). Add no new Stripe package.
2. **Fees.** Read the charge's balance transaction `fee` in EUR cents. Split it over the order's lines by value, with leftover cents going to the largest remainders, using `splitOrderFee` from `src/lib/analytics/rules` with `fee_bp = 0` and `fee_fixed = fee`. Write one `payment_fee_minor` entry per line with `source_note_code` `stripe_dashboard`. That gives every line an entry, which is the "all lines entered" case in the report.
3. **Refunds.** For each succeeded refund on the charge: on a single-line order, write `refund_minor` without VAT, computed from the line's charged tax rate with the `contribution-v1` rounding. On an order with several lines, write nothing for that refund and record the reason `refund_needs_split`.
4. **Refunds checked until.** After a store's sync, write `refunds_checked_until` = the latest Amsterdam calendar day for which every refund of that store was written. A day with a `refund_needs_split` refund stops the date before that day.
5. **Idempotent.** A rerun writes no duplicate entries. Skip a line whose newest entry of that kind already has the same value. A changed value writes a new row (append-only correction).
6. **Fails closed.** Stripe errors, a missing key, a non-EUR currency or a live-mode object (`livemode: true`) write nothing for that order, log a code without IDs or amounts, and never advance `refunds_checked_until` past the failed order.

## Deliverables (exact paths)
- `apps/backend/src/lib/analytics/stripe/**`: pure mapping from Stripe objects to entries, plus the sync service with ports for Stripe and storage, and unit tests using fakes
- `apps/backend/src/jobs/measurement-stripe-sync.ts`: daily schedule, with no-op logging when `STRIPE_API_KEY` is absent
- `apps/backend/src/scripts/measurement-stripe-sync.ts`: manual run through `medusa exec`. The lead adds the `package.json` script; put the line in your report.

## Acceptance criteria
1. A fee of 7 cents on 3 lines gives entries that add up to exactly 7. The report then shows every line's fee as `actual`.
2. A refund on a single-line order lowers that order's contribution by the refund without VAT. A refund on a multi-line order writes nothing and holds `refunds_checked_until` before that day.
3. A rerun with unchanged Stripe data writes 0 rows. A changed fee writes one correction per line.
4. Each of these writes nothing and does not advance the date: Stripe error, live-mode object, non-EUR currency, missing key. Each has its own test.
5. No call creates, updates, captures, refunds or cancels a Stripe object. A test asserts the fake client recorded only read calls (`retrieve` and `list`).
6. Logs contain no customer, order or payment IDs and no amounts.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 8.1
- [measurement-spike.md](measurement-spike.md) sections 1.2 and 3
- `apps/backend/src/modules/stripe-checkout/client.ts`, `guard.ts`, `service.ts` (session data shape), `money.ts`
- `apps/backend/src/modules/commerce-analytics/service.ts` (`addEntry`, `entriesAsOf`), `src/lib/analytics/rules/index.ts`, `src/lib/analytics/types.ts`
- `apps/backend/src/jobs/detect-unreconciled-payments.ts` (job pattern), `src/modules/notifications/container.ts` (`isCapturedOrder`)

## Interfaces / contracts to respect
Contract 8.1 and D-033 (8). The `commerce_analytics` service API as merged. If you need a new read on it, report the exact signature; do not edit the module.

## Allowed changes
Only the deliverables above.

## Must not modify
`src/modules/**` (including `stripe-checkout` and `commerce-analytics`), `src/lib/analytics/rules/**`, `src/lib/analytics/read/**` (AG-008-03 owns it), `types.ts`, `middlewares.ts`, `medusa-config.ts`, `package.json`, anything outside `apps/backend/`.

## Security restrictions
C1. TEST-mode Stripe only (`assertNoLiveStripeKeys`). Never call a Stripe write endpoint. Secrets by name only. No customer data in entries or logs.

## Git instructions
Branch `task/AG-008-04-stripe-read` from `main`. Conventional Commits with `PROMPT-008`. Push only the task branch; never merge, never open a PR (the lead integrates).

## Dependencies
PR 94 merged (module and rules). Independent of AG-008-03, apart from reading the same entries; do not touch its files.

## Testing requirements
`typecheck`, `lint`, `test:unit` (95 % line and branch coverage of `src/lib/analytics/stripe/**`), prettier check. No test may call the real Stripe API.

## Report
[completion-report.md](../../templates/completion-report.md) format, plus the `package.json` script line.

## Change log
- 2026-12-11 CEO (PROMPT-008 thread): created.
