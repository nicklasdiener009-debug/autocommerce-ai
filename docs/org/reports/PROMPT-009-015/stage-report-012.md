# Completion report — Stage 012: Pricing and profitability (DRAFT)

Status: draft, not accepted
Owner: CEO

Draft prepared 2026-12-12 for the lead's final acceptance (AG-0915-STAGE). Evidence classes used below: **agent-reported**, **independently reproduced**, **not tested**. Nothing in this draft is independently reproduced unless a line says so; reviewer verdicts are static reviews and are named as such. State as seen on `main` 8dac359 and the worker branches; wave 2 (PR 108) is not merged.

1. **Assignment:** PROMPT-012: pure pricing and profitability formulas, currency and markets, price proposals, governed apply, rollback (AG-012-01, 02, 02d, 03).

2. **Work completed:**
   - Formulas, cost model, currency and markets with property tests (AG-012-01; wave 1 merged in PR 98).
   - Price proposals, governed apply through PROMPT-007 store prices, history, rollback (AG-012-02, 99684aa). IR-W2-03 found a HIGH (a stored governance allow outlived a failed attempt); IR-W2-16 (r2) found it fixed with a narrow residual F1, verdict ACCEPT WITH FIXES.
   - Price compare-and-set (AG-012-02d, 3436a77; IR-W2-26 static, lows on the race test).

3. **Files created:** See each task branch report/diff; paths per [programme plan](programme-plan.md) section 2.

4. **Files modified:** Shared files (`medusa-config.ts`, `src/api/middlewares.ts`) are lead-owned and wired in the wave integration branches.

5. **Important decisions:** Contract versions v1.1 to v1.5 ([commerce-operations.md](../../../architecture/commerce-operations.md)); D-040..D-059 as recorded in the decisions register.

6. **Tests performed (exact commands):** `python3 scripts/check_docs.py`; `pnpm --dir apps/backend run test:unit`; `pnpm --dir apps/backend run test:integration:modules`; `pnpm --dir apps/backend run test:integration:http` (batched); `pnpm check`.

7. **Test results:** Gates (format, lint, typecheck, unit, HTTP integration, check_docs) were run by the worker threads and the lead in cloud sessions: **agent-reported**. The independent reviewers listed under item 7 were mostly static (dependencies not installed): their gate results are **not tested** by them. No independent reproduction of the full suites was made for this draft: **not tested** here (docs-only draft). Full HTTP integration runs hit a V8 heap OOM in cloud, so suites run in batches of 6.

8. **Known defects / open items:**
   - Brief B14 (task/AG-012-03-pricing-lows) pending: cost-profile bounds (F4), re-derive inputs at apply with 409 cost_changed_since_proposal (F5), offer paging and inactive suppliers (F9), race-test hardening.
   - Rollback exemption from stale-data checks is a lead decision (IR-W2-03 L5).
   - Not on main until wave 2 merges.

9. **Remaining work:** the open items above plus the final programme report and owner acceptance.

10. **Risks:** Prices are customer-facing; wrong CAS or stale cost inputs can publish a loss-making price. All apply paths are governed.

11. **Dependencies:** PROMPT-007 (store prices, store_profile) and PROMPT-008 (measurement); wave 2a/2b integration PRs.

12. **Confidence and limitations:** Medium for code quality (independent static reviews), low for runtime behaviour (no independent reproduction). This draft was compiled from review files and measurement notes, not from re-running anything.

13. **Recommended next steps:** merge wave 2a (PR 108) and 2b under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports (draft). Branches: task/AG-012-01 d79fabd, 012-02 99684aa, 012-02d 3436a77. Reviews: IR-W2-03, 16, 26.

## Change log
- 2026-12-12 Draft created (B17); no rule changed.
