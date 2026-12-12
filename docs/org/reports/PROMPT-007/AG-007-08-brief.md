# Agent brief: AG-007-08 (Backend: store monitoring report)

Status: ready to dispatch (wave 2 merged)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 3 task H of the [implementation plan](implementation-plan.md) · Model: sonnet (`backend-worker`) · Permission level: C1

## Objective and context
After publication, a product can drift: its validation expires, a store price is deleted (Medusa then silently shows the base price), or stock and cost go stale. Contract section 7.2 "Monitoring": a report per published product and store that never unpublishes or changes a price; an admin decides.

## Task
1. Pure rules in `src/lib/monitoring/` (no I/O): given, per product and store, whether the product is linked and published, the store's price rows per variant, validation eligibility for that link and store, stock and cost freshness, return findings `validation_expired`, `store_price_missing`, `stock_stale`, `cost_stale`, `store_misconfigured`, each with severity (`high` for a missing store price or misconfigured store, `medium` otherwise) and IDs only.
2. A loader that reads live stores (`store_launch`), product links per sales channel, the store price list rows, `readEligibility(link, store)` and supplier freshness, and feeds the rules.
3. Route `GET /admin/ac/monitoring` (admin auth, strict query: optional `store_id`, `severity`) returning the findings and a generated-at time. No writes anywhere.

## Deliverables (exact paths)
`apps/backend/src/lib/monitoring/**`, `apps/backend/src/api/admin/ac/monitoring/**`, `apps/backend/integration-tests/http/store-monitoring.spec.ts`

## Acceptance criteria
1. Unit tests: every finding has a positive and a negative case; a product published in no store gives no finding; property test: input order does not change the findings.
2. HTTP test: a product linked to store A with its price row deleted reports `store_price_missing` (high) for A only; an API key can read (read-only route) but the route never writes (row counts unchanged).
3. Runs without wave 3 task G: build the published state in the test with Medusa workflows directly.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2
- `src/lib/launch/types.ts`, `src/modules/store-launch/service.ts`, `src/lib/validation/run/run.ts` (`readEligibility`)

## Allowed changes
Only the deliverables. The lead adds the route's rate-limit entry in `middlewares.ts`.

## Security restrictions
C1; no production access, spending or external messages.

## Git instructions
Start from `main` after the wave 2 PR (97), or from `claude/prompt-007-wave-3` if 97 is not merged yet; push `claude/prompt-007-w3-h`; no PR, no merge.

## Testing requirements
`backend-worker` gate plus `test:integration:http` for `store-monitoring.spec.ts`.

## Report
[completion-report.md](../../templates/completion-report.md) format; head SHA, gate results, needed lead-owned entries.

## Change log
- 2026-12-11 CEO (lead session, thread 3): created.
