# Agent brief: AG-007-11 (Independent security and code review of PROMPT-007)

Status: ready once waves 3 and 4 are integrated
Owner: CEO

Prompt: PROMPT-007 · Task: wave 5 of the [implementation plan](implementation-plan.md) · Model: strongest available, read-only · Permission level: R1

## Objective and context
Stage gate (programme baseline, "Gate per stage"): an independent security and code review with no open Critical or High before the stage report. The reviewer must not have written any PROMPT-007 code. Waves 1 and 2 had a `test-reviewer` pass each (PRs 92, 97); this review covers the whole stage end to end.

## Task
Review `git diff 22d2bca..<integration head>` restricted to PROMPT-007 paths: `src/lib/store-pricing/**`, `src/workflows/hooks/create-cart-pricing.ts`, `src/modules/store-launch/**`, `src/lib/launch/**`, `src/lib/monitoring/**`, `src/api/admin/ac/{stores,launch,monitoring}/**`, `src/jobs/publication-recovery.ts`, the PROMPT-007 parts of `src/lib/validation/**`, `src/modules/stripe-checkout/**`, `src/api/store/ac/checkout/**`, `src/modules/catalogue-import/lib/apply.ts`, `src/api/middlewares.ts`, `medusa-config.ts`, and their tests. Check against [product-lifecycle.md](../../../architecture/product-lifecycle.md) sections 4, 5.1, 7.1, 7.2 and D-032:
1. Can anything publish, change a store price or turn on a store without a signed-in admin and a valid, unused, store-bound approval whose hash matches?
2. Can a customer pay a price that is not the current price of the store they are in, or be sent to another store's return URL?
3. Can a product appear in a store it was not approved for (import links, other stores' publications, rollback)?
4. Crash and concurrency: duplicate publication, half-applied events, recovery job races, lock coverage.
5. Personal data or secrets in logs, errors or stored events.
6. Tests: do they prove the claims, any skipped, weakened or tautological tests?
Run the gates yourself (typecheck, lint, unit, modules, HTTP) and record counts.

## Deliverables (exact paths)
`docs/org/reports/PROMPT-007/security-review.md` and `docs/org/reports/PROMPT-007/code-review.md` (the lead commits them; you return their text).

## Acceptance criteria
Each finding has severity, file:line, evidence and a suggested fix; every claim of a pass names the test or command that shows it.

## Allowed changes
None. Read-only.

## Report
Return both review texts and a one-line verdict.

## Change log
- 2026-12-11 CEO (lead session, thread 3): created.
