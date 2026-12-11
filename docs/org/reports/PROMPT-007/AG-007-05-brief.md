# Agent brief: AG-007-05 (Backend: Stripe return URL per store)

Status: ready to dispatch (wave 1 merged)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 2 task E of the [implementation plan](implementation-plan.md) · Model: sonnet (`backend-worker`); the lead reads the payment diff personally · Permission level: C1

## Objective and context
`STOREFRONT_URL` is one value for every store (`src/modules/stripe-checkout/client.ts`), so every customer returns to the same storefront after paying. Contract section 7.2: the return URL comes from the cart's store profile, chosen on the server, never from the request.

## Task
Make the Checkout Session's `success_url` and `cancel_url` use `store_profile.storefront_url` of the cart's sales channel. A cart whose channel has no store profile (the existing demo store) keeps `STOREFRONT_URL`. The URL is validated as http(s) when the store is created (already) and again before use; an invalid one refuses checkout start (409, logged with IDs only). Find the smallest change: the payment provider may not reach other modules, so the checkout start route may need to resolve the URL and pass it in the payment session data; if so, the provider must accept only a URL that matches a store profile, never a client value.

## Deliverables (exact paths)
`apps/backend/src/modules/stripe-checkout/**`, `apps/backend/src/api/store/ac/checkout/**`, `apps/backend/integration-tests/http/checkout*.spec.ts`

## Acceptance criteria
1. Two stores: each Checkout Session (fixture Stripe server) carries its store's URL; the demo channel still uses `STOREFRONT_URL`.
2. No request field can change the URL (test with a forged body or metadata).
3. All 54 existing checkout tests stay green; webhook and amount checks unchanged.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2; [multi-store-pricing-spike.md](multi-store-pricing-spike.md) section 2.1
- `src/modules/stripe-checkout/service.ts`, `client.ts`; `src/api/store/ac/checkout/[cart_id]/start/route.ts`; `src/modules/store-launch/service.ts` (`findStoreByChannel`)

## Allowed changes
Only the deliverables. Lead owns `middlewares.ts`, `medusa-config.ts`, `.env.example`, `package.json`.

## Security restrictions
C1; Stripe test mode and fixtures only; secrets by name only.

## Git instructions
Start from `main` after PR 92; push branch `claude/prompt-007-w2-e`; no PR, no merge.

## Testing requirements
`backend-worker` gate plus `test:integration:http` for the checkout specs.

## Report
[completion-report.md](../../templates/completion-report.md) format; head SHA, gate results, needed lead-owned entries.

## Change log
- 2026-12-11 CEO (lead session, thread 3): created.
