# AG-015-03b brief: security hardening review of the PROMPT-009..015 code

Status: authoritative
Owner: CEO

Stage PROMPT-015 (owner prompt section 94). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: high. Reviewer: the lead reads every finding. Checklist row: P015-06.

## Goal
An adversarial security review of everything PROMPT-009..015 adds, with proof-of-concept tests for real findings, so fixes can be assigned before any activation.

## Scope
Wave 1 now (PR 98 on the base: supplier_order, finance_ledger, ops_exception, governance, support, pricing, marketing channels), then each wave 2 package as it lands on `claude/prompt-009-015-wave-1`. Threat areas: admin authz (API keys vs users, store partition, IDOR), governance bypass and approval replay, money races and integer overflow, idempotency and duplicate effects, injection (SQL in raw knex, prompt-style injection in support text, CSV injection in exports), personal data in events, logs, exports and errors, rate limits, migrations and append-only guarantees, simulation vs live confusion (`AC_ENVIRONMENT`), secrets handling, dependency audit (`pnpm audit`).

## Owned paths
`docs/security/reviews/PROMPT-009-015-security-review.md`, `apps/backend/integration-tests/http/security/**` (proof-of-concept specs only; a PoC for an unfixed issue is committed with `it.failing` and the finding id), `scripts/security/` (stdlib Python helpers, tests in `scripts/tests/`).

## Deliverables
1. Findings table: id, severity (CVSS-style rationale), file:line, exploit path, PoC test, concrete fix, owner package.
2. Confirmed-safe list: what you tried that held, with the evidence.
3. Do not fix product code yourself; the lead routes fixes to the owning package.

## Out of scope
Production systems, external scanning, any network target beyond localhost.
