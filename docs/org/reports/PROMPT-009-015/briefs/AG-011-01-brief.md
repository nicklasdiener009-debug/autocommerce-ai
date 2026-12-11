# AG-011-01 brief: runtime governance (policy, autonomy, approvals, budgets, pauses)

Status: authoritative
Owner: CEO

Stage PROMPT-011 (owner prompt sections 35, 45-49, 105). Common rules: [AG-0915-00-common-rules.md](AG-0915-00-common-rules.md). Risk: high (every external and financial action depends on it). Reviewer: independent Opus review plus a security review. Checklist rows: P011-01..P011-06.

## Goal
One enforceable gate for every restricted runtime action: deny by default, autonomy levels per scope, approvals bound to the exact parameters and usable once, budgets that hold under concurrency (AI budget 0), and emergency pauses that stop new actions at once. It implements `GovernancePort` from `src/lib/ops/governance-port.ts`.

## Contract
[commerce-operations.md](../../../../architecture/commerce-operations.md) sections 1-3, 6.1-6.6, 11; decision D-040. The port type is frozen; your module implements it.

## Owned paths
`apps/backend/src/lib/governance/` (`catalogue.ts`, `policy.ts` pure evaluation, `canonical.ts` canonical JSON and params hash, tests), `apps/backend/src/modules/governance/` (models `action_approval`, `budget`, `budget_reservation`, `autonomy_setting`, `pause_switch_event`, one migration set, service implementing `GovernancePort` plus admin operations), `apps/backend/src/api/admin/ac/governance/`, `apps/backend/integration-tests/http/governance.spec.ts`, plus your wiring commit. In the wiring commit also register your service under the container key `GOVERNANCE_PORT_KEY` the way Medusa allows (module service resolution or a loader inside your module); describe it in the report.

## Deliverables
1. Action catalogue exactly as 6.6 and pure `evaluate()` following the order in 6.2. Property tests: unknown action always denies; an active matching pause always denies; level 0-2 never allows; an agent never passes `governance.*`; allow at level 4 never exceeds the limit.
2. Canonical JSON (sorted keys, no whitespace, numbers as integers only, rejects floats, NaN and undefined) and `params_hash` (SHA-256 hex) over the fields in 6.3.
3. Approvals as 6.3: request (system, agent or admin), decide (admin user only, API keys 403), expiry, revision request, cancel; `authorize` with `approval_id` checks hash, expiry and decision; consumption by conditional update. Tests: replay of a consumed approval fails; a changed amount or store fails; 20 concurrent consumers, exactly one wins.
4. Budgets as 6.4 with `SELECT ... FOR UPDATE` (or an equivalent single conditional update) and a test of 50 parallel reservations against one budget that proves the limit holds; reservation state changes through `confirm`; uncertain counts as spent; seed migration or loader that creates the `ai` budget with limit 0 EUR; limit changes only by admin user as new versions.
5. Autonomy settings and pause switches as 6.5 (append-only, latest per scope wins, level ≥ 3 for external or financial actions requires `decision_ref`); pause cache at most 5 s; a test proves a pause blocks the next `authorize`.
6. Admin routes under `/admin/ac/governance`: catalogue read, evaluate (dry run, admin), approvals list/read/decide, budgets list/read/set-limit, reservations list, autonomy list/set, pauses list/set/lift. Every decision route admin user only.
7. Tests: unit, module integration, HTTP spec. A short threat note in your report: replay, race, privilege escalation by agents, stale data, cache bypass.

## Out of scope
Runtime agent catalogue, decision records, business state (AG-011-02); wiring governance into other modules (lead, at integration).

## Base
Branch `task/AG-011-01-governance` from `claude/prompt-009-015-phase-zero` (head named in the lead's message).
