# PROMPT-008 final acceptance report (P008-IMPL)

Status: accepted for test mode, with the limits below
Owner: CEO (FINAL-07)

Scope per [HANDOVER.md](../PROMPT-008/HANDOVER.md): `commerce_analytics` module and measurement rules (PR 94, `d256e23`), order reads, report builder and `/admin/ac/measurement` routes (PR 99, `b5127cc`), Stripe refund and fee reads (AG-008-04) and cart counts (AG-008-05).

## Evidence (2026-12-19, main `dd5df5a`, local Postgres 16)
- Unit: `lib/analytics` and `commerce-analytics` unit specs: 20 suites, 355 tests passed.
- HTTP: `measurement.spec.ts`, `measurement-stripe.spec.ts`, `measurement-carts.spec.ts`: 3 suites, 11 tests passed.
- Present in the tree: `src/lib/analytics/read/{carts,carts-medusa,refunds,report,...}.ts`, `src/lib/analytics/stripe`, the script `measurement:stripe-sync` in `apps/backend/package.json`, and `store_profile.measurement_cart_counts_enabled` (store-launch migration `Migration20261211180000`). So the two items the handover listed as in flight are on main.

## Still not done (honest list)
- Wave 3 (product view counter, consent banner, `POST /store/ac/events`) and wave 2 cart deletion after 30 days: blocked on a privacy decision and D-033; not implemented, not claimed.
- Contract 8.2 (campaigns): still draft.
- "Nobody wants this" verdict needs view counting: unavailable.
- Every figure is test data while only Stripe TEST keys are allowed.

## Verdict
P008-IMPL accepted as complete for the scope above (measurement foundations, reports, Stripe reads, cart counts) in test mode. The checklist row should read "accepted, test mode, waves 3 and campaigns out of scope" rather than "in progress".
