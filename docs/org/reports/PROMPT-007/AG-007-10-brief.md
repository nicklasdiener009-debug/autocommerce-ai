# Agent brief: AG-007-10 (Storefront E2E: two stores, two prices)

Status: ready once AG-007-07 is integrated (needs the `/admin/ac/stores` and `/admin/ac/launch` routes)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 4 task I, second part, of the [implementation plan](implementation-plan.md) · Model: sonnet (`frontend-worker`) · Permission level: C1

## Objective and context
The backend tests prove store prices on real Medusa. The last proof is the real shopper journey: the same storefront app, deployed twice with two publishable keys, shows each store's price, and checkout reaches Stripe with that price. The storefront needs no code change for pricing (plan section 5). `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` is inlined at build time, so the second store needs its own build.

## Task
1. `apps/storefront/e2e/stores.spec.ts`, skipped unless `E2E_STOREFRONT_B_URL` is set. Setup through the admin API with the existing `e2e/support/admin.ts` session: create store B through `POST /admin/ac/stores`, set its prices, build a launch package, request and decide both approvals with the admin session, turn on the switch, publish one demo product in store B at a price different from the demo store.
2. Journey: the product page on store A (`E2E_STOREFRONT_URL`) shows the base price and on store B (`E2E_STOREFRONT_B_URL`) the store price; the cart and checkout page show the same; checkout start on store B reaches the Stripe fixture or test page with the store price plus shipping (use the existing Stripe helpers and their skip rules).
3. `apps/storefront/e2e/ci/store-b-key.mjs`: prints store B's publishable key for the CI step, in the style of `e2e/ci/publishable-key.mjs`.
4. In your report, give the exact CI steps the lead must add to `.github/workflows/e2e.yml`: create store B before the build, a second build with store B's key into a separate `distDir` or copy, start it on port 8001, set `E2E_STOREFRONT_B_URL` and add `http://localhost:8001` to `STORE_CORS`.

## Deliverables (exact paths)
`apps/storefront/e2e/stores.spec.ts`, `apps/storefront/e2e/ci/store-b-key.mjs`, small additions in `apps/storefront/e2e/support/admin.ts`

## Acceptance criteria
1. Locally with two storefront builds the spec passes; without `E2E_STOREFRONT_B_URL` it is skipped and the existing suite is unchanged.
2. No application code changes in `apps/storefront/app`, `components` or `lib`.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2
- `apps/storefront/playwright.config.ts`, `e2e/support/*.ts`, `e2e/ci/publishable-key.mjs`, `.github/workflows/e2e.yml` (read only)

## Allowed changes
Only the deliverables. The workflow file is the lead's.

## Security restrictions
C1; Stripe test mode and fixtures only; no production access, spending or external messages.

## Git instructions
Start from the wave 3 integration branch the lead names; push `claude/prompt-007-w4-i2`; no PR, no merge.

## Testing requirements
`frontend-worker` gate (`pnpm --filter ./apps/storefront lint typecheck test`) plus the new spec against two local builds.

## Report
[completion-report.md](../../templates/completion-report.md) format; head SHA, gate results, the CI steps.

## Change log
- 2026-12-11 CEO (lead session, thread 3): created.
