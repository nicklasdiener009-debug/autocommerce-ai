# AG-015-02 brief: controlled business simulation and adversarial suite

Status: authoritative
Owner: CEO

Stage PROMPT-009 (section 26) and PROMPT-015 (sections 93, 120, 121). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: high. Reviewer: Opus. Checklist rows: P009-22, P009-23, P015-05, P015-11, P015-12.

## Goal
Executable proof that the integrated system behaves safely end to end: a scripted business simulation in which every simulated step is labelled, and an adversarial suite that tries to break duplicates, concurrency, money and isolation.

## Contract
Sections 1-3, 4, 5, 6, 10, 11, 12. Use only public routes, workflows and module services; never write tables directly except fixtures through existing seed helpers.

## Owned paths
`apps/backend/integration-tests/http/simulation/**` (specs and helpers), `apps/backend/src/lib/simulation/` (pure scenario definitions and labels), `docs/org/reports/PROMPT-009-015/simulation/` (run outputs as markdown).

## Deliverables
1. Phase A now (wave 1 on the base): PROMPT-009 controlled scenario steps 1-13 with the REAL governance module (no fake port): paid order (system payment provider), routing, governed simulated supplier submission, shipment with tracking, ledger entries, reconciliation, exceptions on injected failures. Adversarial set: duplicate webhooks, 20 concurrent submissions, connector timeout then late success, partial refund ceiling once AG-009-03 merges (skip with a visible TODO until then), invalid transitions, store B ids under store A.
2. Phase B as wave 2 merges: extend to the 30-step business simulation of the owner prompt section 120 (research to report), each step labelled `simulated` or `real-local`, and the AI evaluation harness with deterministic fallbacks (AI budget 0: assert no provider call happens).
3. A run writes a markdown report of steps, labels, timings and results to your docs folder.
4. Tests run within the existing HTTP runner (fixed port; one spec file per phase so the lead can run them alone).

## Out of scope
Changing product code (report bugs to the lead with a failing test), live services.
