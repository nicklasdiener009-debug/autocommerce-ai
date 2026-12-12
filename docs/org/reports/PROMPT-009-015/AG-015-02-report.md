# Completion report — AG-015-02 (phase A)

Status: agent-reported, awaiting the lead's independent review
Owner: AG-015-02

1. Assignment: [AG-015-02 brief](briefs/AG-015-02-brief.md), phase A: the PROMPT-009 controlled scenario (owner prompt 26, steps 1-13) with the REAL governance module, plus the phase A adversarial set (26 "also verify", 121). Phase B (30-step simulation of section 120, AI evaluation harness) waits for wave 2.
2. Work completed:
   - `src/lib/simulation/` (pure): step labels `real-local | simulated | todo` derived from the stand-ins a step uses (a step cannot claim real-local while it uses one), the phase A step and adversarial definitions, a recorder with timings and evidence, and a markdown renderer that refuses e-mail addresses and phone numbers in evidence and findings.
   - `integration-tests/http/simulation/phase-a.spec.ts`: no port is faked. `resolveGovernance` finds the governance module, exceptions go to `ops_exception`, money to `finance_ledger`, order facts come from Medusa and routing offers from the PROMPT-004 supplier modules (default sources), filled with synthetic rows through their public create methods. Stand-ins: the Stripe fixture with locally signed webhooks, the default process-wide simulation supplier connector, the in-memory mail transport.
   - The scenario runs as one test that records each step (the test runner restores the database snapshot before every test, so ordered steps cannot be separate tests). Each adversarial case is its own test on a fresh snapshot.
   - The run writes [simulation/phase-a-run.md](simulation/phase-a-run.md) (steps, labels, stand-ins, timings, evidence, findings).
3. Files created: `apps/backend/src/lib/simulation/{labels,scenario,report,index}.ts`, `apps/backend/src/lib/simulation/__tests__/simulation.unit.spec.ts`, `apps/backend/integration-tests/http/simulation/phase-a.spec.ts`, `docs/org/reports/PROMPT-009-015/simulation/phase-a-run.md`, this report.
4. Files modified: none outside the owned paths. No migrations, no wiring entries, no product code.
5. Important decisions:
   - Step 11 (return or cancellation): returns are wave 2, and Medusa's admin cancel of a paid order does not behave safely (F-01), so the step cancels through Medusa's order module after recording what the admin cancel did, then proves that submit and a new create answer 409 `order_cancelled`, with nothing sent and no reservation.
   - Step 12 and X-05 (Stripe TEST refund, partial refund ceiling) are `todo` (it.todo, never counted as passed): AG-009-03 is not on the base and the Stripe fixture has no refund endpoint.
   - Step 13: no producer writes ledger references (F-03), so the spec records the capture reference (from Medusa's capture) and the simulated supplier cost itself, labelled `recorded_by: simulation_phase_a`, then runs recon-v1 over HTTP.
   - Findings are pinned rather than hidden: F-01 is an `it.failing` probe (green while the defect exists, red once it is fixed, so it must then be turned into a normal test). F-02 is asserted as current behaviour in X-04 (uncertain reservation, then an admin resolve).
6. Tests performed (from `apps/backend`, Node 26.13.1, local Postgres 16 and Redis):
   - `pnpm typecheck`; `pnpm lint`; `pnpm test:unit`
   - `pnpm test:integration:http --testMatch '<rootDir>/integration-tests/http/simulation/phase-a.spec.ts'` (no `--` before the flag; the default testMatch does not reach subfolders, F-04)
   - `python3 scripts/check_docs.py`
7. Test results (base: `origin/main` d60a524 merged into the branch):
   - typecheck exit 0; lint 0 errors (the 5 remaining warnings are in files this package does not own); unit 120 suites, 4123 tests passed.
   - Phase A spec: 12 passed, 2 todo, 0 failed, 147.7 s. Scenario A-01..A-11 and A-13 passed, A-12 todo; adversarial X-01..X-04 and X-06..X-10 passed, X-05 todo; F-01 probe reproduced.
   - Coverage of `src/lib/simulation` from the unit run: 100 % lines, 93.75 % branches (statements 97.97 %).
   - check_docs exit 0.
8. Known defects (findings for the lead, details in the run report):
   - **F-01 (high)**: `POST /admin/orders/:id/cancel` on a paid order answers 200 and cancels the order and its payment collection, while the capture stays with no refund (our provider refuses automated refunds and Medusa's cancel workflow does not fail on it). No exception is opened. The refund package (AG-009-03) or a cancel guard should own this.
   - **F-02 (medium)**: after timeout-after-accept, reconcile answers accepted but real governance refuses `confirm(succeeded)` on the uncertain reservation (`confirm_conflict`), so it stays uncertain (counted as spent) until an admin resolves it; nothing points the admin at it. The fake-port spec does not show this.
   - **F-03 (medium)**: nothing writes `customer_capture_ref` or `supplier_cost` entries; recon-v1 reports `capture_ref_mismatch` for every paid order without one (seen for the cancelled order in the run) and does not run its supplier-cost check (`supplier_orders: null` in `src/workflows/finance/logic.ts`).
   - **F-04 (low)**: `jest.config.js` HTTP testMatch is `integration-tests/http/*.spec.[jt]s`; this package's owned folder `integration-tests/http/simulation/` never runs in CI. Proposed CEO change: `**/integration-tests/http/**/*.spec.[jt]s`.
   - **F-05 (low, code reading, not measured)**: `medusaRoutingOffers` passes `{id}` to `listSuppliers`, which only filters by status, so routing reads every supplier.
   - The data-freshness denial (`stale_data` on supplier submission with real governance) seen on base 2890d4b is fixed on main d60a524; the run above is after the merge.
9. Remaining work: phase B (owner prompt 120 steps 1-30, AI evaluation harness asserting no provider call), A-12 and X-05 once AG-009-03 lands, fulfilment notifications in A-09 once 4.8 lands, and the adversarial items of 121 that need wave 2 (concurrent refunds, invalid approvals and approval replay over the supplier flow, customer-message prompt injection, malicious supplier content, database recovery, queue interruption).
10. Risks: the scenario uses the process-wide simulation connector, whose in-memory state outlives database restores (harmless: keys are new ULIDs per test). X-03 waits 31 s for the real retry backoff (`RETRY_BACKOFF_BASE_S = 30`). The report file is regenerated on every run (timestamps and ids change).
11. Dependencies: wave 1 on main (PR 98); AG-009-03 for the refund steps; CEO for F-04.
12. Confidence and limitations: high that the asserted behaviour is what the stack does locally; nothing was run against a live service, and the Stripe side is a fixture, so steps 1, 2 and 11 are `simulated`. Self-reported; not verified until the lead's review.
13. Recommended next steps: lead review; decide F-01 owner (refund package or a cancel guard plus an exception); F-04 testMatch change so CI runs this spec; then phase B as wave 2 merges.
14. Git branch and commit reference: `task/AG-015-02-business-simulation` (head in the lead message).

## Contract text proposed
- Section 10: "The controlled business simulation labels each step from the stand-ins it uses (`simulated` when any external party is a stand-in, `real-local` otherwise, `todo` when blocked); a todo step is never counted as passed."
- Section 4.4 / 6.1 (F-02): reconciliation that proves an uncertain submission accepted should either be allowed to confirm the uncertain reservation or open an exception asking an admin to resolve it.
