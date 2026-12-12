# Agent brief: AG-007-09 (Backend tests: second process and Stripe amount per store)

Status: ready to dispatch (wave 2 merged)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 4 task I, first part, of the [implementation plan](implementation-plan.md) · Model: sonnet (`backend-worker`) · Permission level: C1

## Objective and context
Two cases of the spike's test ([multi-store-pricing-spike.md](multi-store-pricing-spike.md) section 3.1) are still unproven: case 4 (Medusa caches price-rule names per process, so a store price written by a second process can be ignored by the API server until it restarts) and case 5 (the amount sent to Stripe and the order total per store). Contract section 7.2 relies on the restart rule for case 4. These tests need no publication code.

## Task
1. `integration-tests/http/store-pricing-processes.spec.ts`: start the API server, then write the **first** `sales_channel_id` price rule from a separate process (follow the pattern of `rate-limit-processes.spec.ts`), then check a full cart (email, address, shipping: more than 10 context values) in the running server. Record what Medusa 2.23.1 actually does: if the cart falls back to the base price, assert that, then restart the server and assert the store price; if it does not fall back, assert the store price and say so. Either way the test pins today's behaviour so an upgrade that changes it fails loudly.
2. `integration-tests/http/store-checkout-amount.spec.ts`: two stores with prices 25.00 and 30.00 for the same variant; checkout start with each store's key sends the store price plus shipping to the Stripe fixture server; the signed webhook fixture completes the order and the order total equals the Stripe amount; the return URL is the store's (wave 2).

## Deliverables (exact paths)
`apps/backend/integration-tests/http/store-pricing-processes.spec.ts`, `apps/backend/integration-tests/http/store-checkout-amount.spec.ts`, helper files under `apps/backend/integration-tests/fixtures/store-*.ts` if needed.

## Acceptance criteria
1. Both specs pass on real Medusa and Postgres in the cloud container and are deterministic (run each three times).
2. Case 4's finding is written in the report as one sentence for the contract.
3. No production code changes. If a test exposes a bug, stop and report it with the failing assertion.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2; spike sections 1 and 3.1
- `integration-tests/http/store-pricing.spec.ts`, `checkout-store-return.spec.ts`, `rate-limit-processes.spec.ts`, `integration-tests/helpers.ts`

## Allowed changes
Only the deliverables.

## Security restrictions
C1; Stripe fixtures only; no production access, spending or external messages.

## Git instructions
Start from `main` after the wave 2 PR (97), or from `claude/prompt-007-wave-3` if 97 is not merged yet; push `claude/prompt-007-w4-i1`; no PR, no merge.

## Testing requirements
`backend-worker` gate plus the two new specs and `store-pricing.spec.ts`.

## Report
[completion-report.md](../../templates/completion-report.md) format; head SHA, gate results, the case 4 finding.

## Change log
- 2026-12-11 CEO (lead session, thread 3): created.
