# Completion report — AG-011-02

Status: agent-reported, awaiting lead review
Owner: CEO

1. **Assignment:** [AG-011-02 brief](briefs/AG-011-02-brief.md): the runtime commerce CEO as deterministic, bounded, auditable code (contract sections 6.7, 6.8, 10). It covers the agent catalogue, the business state read model, decisions, versioned objectives, durable bounded operating cycles, learning records and daily and weekly reports. Base `claude/prompt-009-015-wave-1` at `c39b4e8`, branch `task/AG-011-02-commerce-ceo`. This is the product's runtime CEO, not the development CEO (D-034).

2. **Work completed:**
   - **Agent catalogue** (`src/lib/governance/agents.ts`, code only, deep-frozen). There are 6 agents; 4 are enabled: `fulfilment_monitor`, `finance_monitor`, `support_triage` and `ceo_planner`. `pricing_analyst` and `marketing_planner` are defined but disabled until the PROMPT-012 and 013 flows exist. A load-time assertion rejects an agent that holds a `governance.*` action, an admin-only action or `ai.invoke`, an agent with no action, an unknown action or AI not set to "off". No function creates, edits or removes an agent. `agentActionsMap()` returns the value for the governance option `agent_actions`, as a copy each call.
   - **Business state read model** (`src/lib/commerce-ceo/state.ts` pure, `src/workflows/commerce-ceo/sources.ts` readers). It reads store-scoped counts from orders (Medusa order module, by the store's sales channel), `supplier_order`, `ops_exception`, `finance_ledger` and `support`, each through its public list methods. Every source has an `observed_at` time and a label. A source that is not installed, throws, gives a bad count or takes longer than 10 s is `unavailable` with a reason and shows no numbers, never zero. `campaigns` is always unavailable (`source_not_installed`) because no campaign module is on main.
   - **Rules** (`rules.ts`, `ceo-rules-v1`). Each enabled agent watches fixed metrics. A metric that misses its target becomes a decision draft with evidence (value, label `actual`, observed_at and target), alternatives, a recommendation, the expected impact (label `estimated`), risk, `confidence_bp` and `financial_impact_minor: null` labelled `unknown`. An unknown metric becomes a note and never a decision. The only action recommendation is `campaign.draft`, from `ceo_planner` when orders miss a min target. All others are reviews that escalate to the owner or to `ops_exception`.
   - **Objectives**: versioned per store and key, append-only (`active` / `superseded`), set by an admin user only, with a partial unique index that allows one active version per key. A store without an objective uses `DEFAULT_TARGETS`, recorded as `default-v1`.
   - **Decisions** (`business_decision`): idempotent per key. A new decision is not created while an open one exists for the same agent and trigger. An action recommendation asks governance `requestApproval` as `{type: "agent", id}`, never as a user, and is linked once. Later cycles mirror the approval answer (`approved`, `rejected`, `expired`, `cancelled`; `revision_requested` is mapped to `rejected`). If the request fails, the decision is marked `blocked`. The cycle executes no external or financial action.
   - **Operating cycles** (`operating_cycle`, `src/lib/commerce-ceo/cycle.ts`, `src/workflows/commerce-ceo/`). They run on Medusa's workflow engine (`commerce-ceo-operating-cycle`) in two steps: claim, then run.
     - A claim is idempotent per (store, key). A partial unique index plus an advisory lock allow one running cycle per store (409 `cycle_running`). A running cycle older than its max runtime plus 60 s is dead-lettered as stale.
     - The plan is the 4 agents, then approval sync, then outcome evaluation. Before every step the cycle checks max steps (default 10, at most 50), max runtime (default 60 s, at most 300 s) and the governance pause. Agent steps call `isPaused({action: agent's first action, store_id, agent_id})`; system steps use a `support.draft` read probe. With the unwired `DenyAllGovernance`, every cycle stops as paused.
     - Per-agent `max_runs_per_day` is counted from today's step logs.
     - A step error dead-letters the cycle and opens an `ops_exception`, deduped per cycle. The claim step's compensation dead-letters the cycle if the run step itself fails.
   - **Learning** (`learning_record`): one record per evaluated outcome. Outcomes are evaluated 24 h after the decision. If the source is still unavailable after 7 days, the outcome is recorded as `unknown`. After 3 unmet outcomes in a row for one rule, the record carries a rule-change proposal (`proposed`). An admin user accepts it (an owner D-number is required) or rejects it. Accepting records the decision only and applies nothing.
   - **Reports** (`business_report`): daily (UTC day) and weekly (ISO week). Every value is labelled: state `actual` or `unknown`, expected impacts `estimated`, outcomes `actual`, `pending` or `unknown`. A report is generated on request or by a job; it is a record only and nothing is sent.
   - **Jobs**: `commerce-ceo-cycles.ts` (every 30 min, idempotent per store and slot) and `commerce-ceo-reports.ts` (00:15 UTC daily, plus weekly on Mondays). Both are **off unless `COMMERCE_CEO_SCHEDULE=on`**, cover only stores with an active objective and write records only.
   - **Admin routes** `/admin/ac/commerce-ceo/`: `agents`, `state`, `objectives` (GET, POST), `decisions`, `decisions/:id`, `cycles` (GET, POST), `cycles/:id`, `learning`, `learning/:id/decide`, `reports` (GET, POST) and `reports/:id`. Store scope comes from the required `store_id` query parameter and every query filters by it. Every write needs a signed-in admin user that still exists; API keys and deleted users get 403 (tested).

3. **Files created:**
   - `apps/backend/src/lib/governance/agents.ts` and its test
   - `apps/backend/src/lib/commerce-ceo/` (`types`, `state`, `rules`, `outcome`, `cycle`, `report`, `errors`, plus tests)
   - `apps/backend/src/modules/commerce-ceo/` (5 models, service, migration `Migration20261211182933`, module test)
   - `apps/backend/src/workflows/commerce-ceo/` (`sources`, `run`, `workflow`, `reports`, `schedule`, plus tests)
   - `apps/backend/src/jobs/commerce-ceo-cycles.ts`, `commerce-ceo-reports.ts` and their test
   - `apps/backend/src/api/admin/ac/commerce-ceo/**`
   - `apps/backend/integration-tests/http/commerce-ceo.spec.ts`
   - this report

4. **Files modified:** only in the final commit `chore(AG-011-02): wiring for integration`:
   - `medusa-config.ts`: one module entry at the end, `./src/modules/commerce-ceo`.
   - `src/api/middlewares.ts`: one import, and one matcher `${COMMERCE_CEO_PATH}/*` for GET and POST with `commerceCeoAdminRateLimit`.

5. **Important decisions (interpretations, see "Contract text proposed"):**
   - Agents record and recommend; they never execute. Approvals are requested as the agent actor through the governance service (`requestApproval`, `getApproval`, both brief-allowed service calls). The port's `authorize` and `confirm` are not called because nothing is executed.
   - A fifth model, `business_report`, is in my owned module path, because reports must be stored records.
   - The store scope is the query parameter `store_id`, matching governance, not the `x-ac-store-id` header used by support.
   - The dead-letter exception kind `operating_cycle_failed` is not yet in the frozen `ExceptionKind`. See open issues.

6. **Tests performed (from `apps/backend`, Node 26.15.0 checksum-verified, Postgres 16, Redis):**
   - `npx tsc --noEmit -p .`
   - `pnpm lint`
   - `pnpm test:unit`
   - `DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> TEST_TYPE=integration:modules npx jest --runInBand --forceExit --coverage src/modules/commerce-ceo`
   - `TEST_TYPE=integration:http npx jest --runInBand --forceExit --coverage integration-tests/http/commerce-ceo.spec.ts`, with REDIS_URL set and the wiring applied
   - `python3 scripts/check_docs.py`

7. **Test results:**
   - typecheck: clean.
   - lint: 0 errors, 10 warnings repo-wide. 8 of them are in my files, all Medusa-plugin warnings: step id naming, `@InjectManager` on the `@InjectTransactionManager` methods, and one generic `Error`.
   - `pnpm test:unit`: 128 suites and 4149 tests passed, coverage thresholds met (including `src/jobs/` at 100/100). My files from the unit run:
     - `src/lib/commerce-ceo`: lines 99.03 %, branches 100 %.
     - `src/lib/governance/agents.ts`: 100 / 100.
     - jobs: 100 / 100.
     - `src/workflows/commerce-ceo`: lines 91.89 %, branches 84.14 %. `reports.ts` and the workflow wrapper are covered by the HTTP spec.
   - Module test (13 tests, passed): `service.ts` lines 97.14 %, branches 77.5 %. It includes 10 concurrent claims (exactly 1 wins, the other 9 get `cycle_running`) and 8 concurrent objective writes (versions 1 to 8, one active).
   - HTTP spec (6 tests, passed): routes 96.6 % lines (shared). Run alone, this spec covers 75 % of `workflows/commerce-ceo` lines.
   - The HTTP spec proves, against the real governance module:
     - a completed 6-step cycle;
     - an approval stored with `actor_type: agent` and `actor_id: ceo_planner`, `effect_mode: simulation`;
     - the admin's approval mirrored as `approved`, with no duplicate decision;
     - `limit_reached` at `max_steps: 2`;
     - a governance store pause stopping the cycle with 0 steps, then running again after the admin lifts it;
     - 409 for a second running cycle;
     - store isolation;
     - labelled reports.

8. **Known defects:** none known.
   - Limitation: if a crash happens between `requestApproval` and `linkApproval`, a retried cycle can create a second, unlinked pending approval, because the governance service has no idempotency key on `requestApproval`.
   - Limitation: report cycle counts cover at most the period's latest 100 cycles.

9. **Remaining work (for the lead):**
   - Add the governance module option `options: { agent_actions: agentActionsMap() }` to the governance entry in `medusa-config.ts`. Without it, `authorize` denies every agent (not used by this package, but needed by 6.2 step 3).
   - Add the exception kind `operating_cycle_failed` to `exception-port.ts` and to `EXCEPTION_KINDS` in `ops-exception/rules.ts`. Until then, a dead-lettered cycle has no exception link and logs `dead_letter_exception_failed:invalid_request`; the cycle row still shows `dead_lettered`.
   - AG-015-01 (admin UI) can use these routes.

10. **Risks:**
    - Scheduled jobs are off by default. Turning them on (`COMMERCE_CEO_SCHEDULE=on`) is an operational choice.
    - The cycle pause probe for system steps uses `support.draft`, a read action. A `read` category pause therefore also stops those steps.

11. **Dependencies:** governance (`GovernancePort.isPaused`, `requestApproval`, `getApproval`), `ops_exception` (`ExceptionPort.open`, `list`), `supplier_order.listScoped`, `finance_ledger.listEntries`, `support.listCases`, `store_launch.getStore` and the Medusa order module. All are used only through public methods, and none of them was edited.

12. **Confidence and limitations:** high for the tested paths. No AI calls, no external calls, no spending. All data is synthetic. Outcome evaluation over real time (24 h) is unit-tested with injected clocks, not observed live.

13. **Recommended next steps:** lead review (Opus plus architecture review per the brief), then freeze 6.7 and 6.8 as contract v1.3 using the text below. Then wire `agent_actions` and the exception kind.

14. **Git:** branch `task/AG-011-02-commerce-ceo`. The wiring commit is the last commit; head SHA is in the message to the lead.

## Fix round after IR-W2-02 (ACCEPT WITH FIXES)
The branch merges main `4076b02` (a merge, not a rebase). The first wiring commit was reverted before the merge and re-added as the last commit.
- **M1:** every `/admin/ac/commerce-ceo` store route, reads and writes, answers 404 `store_not_found` unless `store_id` is a `store_profile` or, during the transition, a sales channel (`storeExists` in `sources.ts`). The scheduled jobs skip stores that no longer exist. Tested in the HTTP spec and in unit tests.
- **M2:** before each approval request, the cycle checks `isPaused` for the requested action itself, with the agent's id. A paused request leaves the decision `recorded` (counted as `held_by_pause`). A later cycle asks again once the pause is lifted, because open decisions with an unrequested action are retried. The HTTP spec shows an `advertising` pause holding `campaign.draft` with no approval created, then the request made after the lift.
- **L1:** `policy_version` is set to the governance `POLICY_VERSION` (`governance-policy-v1`) on every decision.
- **L2:** a cycle checks its lease (`holdsLease`: still `running`, and within its runtime plus 60 s) before every write. A cycle that lost its lease stops writing and is not dead-lettered a second time.
- **L3:** before requesting an approval, the cycle looks for a pending approval of the same action whose evidence names the decision id, and reuses it. This makes the request idempotent per decision, and the decision is per (cycle, agent, trigger).
- **L4:** a known limitation, now stated in the report body. `by_agent` and `by_execution_status` count the decisions read (at most 100; the field `breakdown_of` gives the number), and cycle counts cover at most 100 cycles. A past-period report shows the state at generation time, and the label note says so.
- **L5:** the ledger metrics count only entries whose net, after corrections, is not zero, so superseded estimates are left out. Above 200 entries per scan, the ledger source is unavailable (`ledger_scan_limit`) rather than undercounted.
- **L6:** order counts exclude draft, cancelled and archived orders, and draft orders (`is_draft_order: false`).

Gates, run once on the final code:
- `tsc` clean.
- lint: 0 errors, 10 warnings.
- `pnpm test:unit`: 130 suites, 4212 tests passed, thresholds met. `lib/commerce-ceo` lines 99.03 %, branches 100 %; `workflows/commerce-ceo` lines 93.13 %, branches 83.33 %.
- `pnpm test:integration:modules`: all 38 suites and 976 tests passed (commerce-ceo 14).
- HTTP `commerce-ceo.spec.ts`: 8 of 8 passed.

## Contract text proposed (for v1.3)
- **6.7** `AgentDefinition = {id, purpose, allowed_actions[] (≥1, catalogue actions, never governance.* / admin-only / ai.invoke), budget_category?, max_runs_per_day (1-288), escalation: owner_review | ops_exception, enabled, ai: "off"}`. The catalogue is code only and frozen. Governance `agent_actions` = `agentActionsMap()`.
- **6.8 decisions:** `business_decision` as in 6.8, plus `store_id`, `cycle_id`, `agent_id`, `idempotency_key` (unique), `rules_version`, `financial_impact_label` and `execution_status: recorded | awaiting_approval | approved | rejected | expired | cancelled | blocked`. An agent requests approvals as `{type: "agent"}` and never executes; the owning package executes an approved action through its own governed flow.
- **6.8 cycles:** `operating_cycle {store_id, kind: manual | scheduled, idempotency_key, status: running | completed | paused | limit_reached | dead_lettered, max_steps ≤ 50, max_runtime_ms ≤ 300000, steps_done, step_log, stop_reason, error_code, exception_id}`, with one running cycle per store. The limits and pause are checked before every step. A stale running cycle (older than max runtime + 60 s) is dead-lettered at the next claim. New exception kind `operating_cycle_failed`.
- **6.8 objectives, learning and reports:** `business_objective {store_id, key, version, targets[{metric, op: max | min, value}], status}`. `learning_record {decision_id unique, rule_id, outcome_met, suggested_change?, proposal_status: none | proposed | accepted | rejected, decision_ref}`; accepting needs a D-number and changes nothing by itself. `business_report {store_id, kind: daily | weekly, period, idempotency_key, body}`.
- **2.1 and 12:** the commerce CEO routes take the store from query `store_id` and answer 404 `store_not_found` for an unknown store.
- **6.8 cycles (more):** a cycle checks its lease before each write, and checks the pause of the requested action before each approval request.

## Change log
- 2026-12-11 AG-011-02: created.
- 2026-12-11 AG-011-02: fix round after IR-W2-02 (M1, M2, L1-L6).
