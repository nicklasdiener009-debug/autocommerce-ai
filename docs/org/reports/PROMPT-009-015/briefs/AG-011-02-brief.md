# AG-011-02 brief: runtime agents, business state, decisions, durable workflows, reports

Status: authoritative
Owner: CEO

Stage PROMPT-011 (owner prompt sections 40-44, 50) and PROMPT-015 (91, 92). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: high. Reviewer: Opus plus architecture review. Checklist rows: P011-07..P011-12, P015-03, P015-04.

## Goal
The runtime commerce CEO as deterministic, bounded, auditable code: a catalogue of narrow agents, a business state read model, decision records with evidence and outcomes, versioned objectives, durable bounded workflows and reports. It never grants itself permissions.

## Contract
Sections 1-3, 2.4, 2.5, 6.1-6.6 (you call the governance service and port; you do not change them), 6.7, 6.8, 10, 11. Trust boundary note from AG-011-01: the governance service trusts the actor it is given; your workflows must pass the real actor (`agent:<id>`), never `user`.

## Owned paths
`apps/backend/src/lib/governance/agents.ts` (new file only), `apps/backend/src/lib/commerce-ceo/`, `apps/backend/src/modules/commerce-ceo/` (models `business_objective`, `business_decision`, `operating_cycle`, `learning_record`), `apps/backend/src/workflows/commerce-ceo/`, `apps/backend/src/jobs/commerce-ceo-*.ts`, `apps/backend/src/api/admin/ac/commerce-ceo/`, `integration-tests/http/commerce-ceo.spec.ts`.

## Deliverables
1. Agent catalogue per 6.7 with tests that no agent can call `governance.*`, edit the catalogue or create agents; AI is off (budget 0): every agent has a deterministic path.
2. Business state read model over existing modules (orders, supplier orders, exceptions, ledger, support, campaigns when present) with freshness timestamps and labels; missing sources are shown as unavailable, not zero.
3. `business_decision` records per 6.8 with evidence, alternatives, recommendation, approval link, execution status and outcome evaluation; versioned objectives.
4. Operating cycles: bounded Medusa workflows with max steps, max runtime, concurrency limit 1 per store, idempotency, pause respected (governance pause), dead-letter as `ops_exception`.
5. Learning records: outcomes stored for review; any rule change they suggest is a proposal needing an owner decision, never applied automatically.
6. Daily and weekly reports (actual vs estimated, labelled), generated on request and by a job that only writes records (no messages).
7. Tests: unit, module, HTTP spec; a test that a cycle stops at its limits and under pause.

## Out of scope
AI model calls, Medusa admin UI (AG-015-01).
