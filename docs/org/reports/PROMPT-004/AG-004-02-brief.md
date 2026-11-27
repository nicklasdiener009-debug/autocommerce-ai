# Agent brief: AG-004-02 (QA: carried-in quality prerequisites)

Status: authoritative
Owner: CEO

Prompt: PROMPT-004 Part 2 · Model: standard for tests, deeper reasoning for money-path test design · Permission: C1 in a thread · Rules: [AG-004-00](AG-004-00-common-rules.md)

## Objective
Close the carried-in quality items before supplier code lands on top: R-032 coverage, AG7-17 property tests for existing money code, R-023 `ajv`, coverage thresholds. Checklist rows Q-01..Q-09.

## Task
1. **Re-measure** unit and HTTP-integration coverage on current `main` (CEO baseline at 7d00fe4 is in `initial-state-audit.md`). List the remaining gaps in money and order code: `modules/stripe-checkout`, `modules/order-access`, `lib/checkout`, `api/store/ac/**` routes and helpers, `workflows/hooks/complete-cart-binding.ts` (0 % in the unit run), `modules/notifications` (unit 57.8 / 31.2: `container.ts`, `service.ts`, `dispatch.ts`, `detection.ts`), `subscribers/*`, `jobs/detect-unreconciled-payments.ts`, `jobs/notification-retries.ts`.
2. **Meaningful tests** (each asserts behaviour, no coverage-only tests) for: payment state transitions, webhook failures, duplicate events, checkout session mismatches, order creation failure (cart completion fails after capture), guest order access, notification dispatch and retries, reconciliation (unreconciled detection) failures, error and fallback branches. Target ≥95 % lines and branches per critical folder in the combined evidence (unit + HTTP integration); where a branch is unreachable or not worth a test, list it with the reason.
3. **Property tests** (`fast-check` 4.10.2, already a dev dependency): `toCents` / amount conversion in `stripe-checkout/money.ts`, cart binding cents in `lib/checkout`, catalogue import `normAmount` / amount validation: round-trip, no floats, rejects malformed and negative, monotonicity.
4. **Thresholds:** once measured, add Jest `coverageThreshold` entries per critical path (unit run) at the measured value rounded down to the integer, never above what passes and never lower than 90 lines / 85 branches without a documented reason; add the threshold table to `testing-strategy.md` (you own that section). If 95 % is not reached somewhere, write the gap and the reason; the CEO asks the owner to accept it. Do not silently lower the target.
5. **R-023 `ajv`:** find which package pulls the vulnerable `ajv`, whether it is reachable at runtime, whether a non-breaking override or Medusa update fixes it (no stack change). Fix with a pnpm override only if tests stay green; otherwise document.
6. **R-025:** check the E2E run history since PR #31 for the `checkout-cancelled` failure (GitHub Actions runs list); report whether it recurred.
7. **R-031:** no code; confirm the doc entry is current.

## Allowed paths
Test files for existing code (`apps/backend/src/**/__tests__/**`, `apps/backend/integration-tests/**` except supplier fixtures), `apps/backend/jest.config.js`, `docs/engineering/testing-strategy.md` (coverage sections), root `package.json` `pnpm.overrides` (for R-023 only), `pnpm-lock.yaml`. Production code only for a real bug your tests find (report it to the CEO first). Not: supplier paths.
