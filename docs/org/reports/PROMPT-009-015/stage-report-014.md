# Completion report — Stage 014: Multi-store registry and isolation (DRAFT)

Status: draft, not accepted
Owner: CEO

Draft prepared 2026-12-12 for the lead's final acceptance (AG-0915-STAGE). Evidence classes used below: **agent-reported**, **independently reproduced**, **not tested**. Nothing in this draft is independently reproduced unless a line says so; reviewer verdicts are static reviews and are named as such. State as seen on `main` 8dac359 and the worker branches; wave 2 (PR 108) is not merged.

1. **Assignment:** PROMPT-014: store registry extension of store_profile, provisioning, market activation controls, pause and recovery, cross-store isolation, paused checkout guard (AG-014-01, 01c, 02).

2. **Work completed:**
   - Store registry (AG-014-01, c2cc2e3). IR-W2-11 ACCEPT WITH FIXES (format gate on 33 files); IR-W2-21 r2: reflow seen in e7d8226 but closure not verified by a run. Activation only via an allow decision with policy_version; status changes cannot set active directly.
   - Store lows (AG-014-01c, 151a1e9; IR-W2-29 PASS WITH FINDINGS, static) and paused-checkout guard (AG-014-02, 76ff252; IR-W2-30 static).

3. **Files created:** See each task branch report/diff; paths per [programme plan](programme-plan.md) section 2.

4. **Files modified:** Shared files (`medusa-config.ts`, `src/api/middlewares.ts`) are lead-owned and wired in the wave integration branches.

5. **Important decisions:** Contract versions v1.1 to v1.5 ([commerce-operations.md](../../../architecture/commerce-operations.md)); D-040..D-059 as recorded in the decisions register.

6. **Tests performed (exact commands):** `python3 scripts/check_docs.py`; `pnpm --dir apps/backend run test:unit`; `pnpm --dir apps/backend run test:integration:modules`; `pnpm --dir apps/backend run test:integration:http` (batched); `pnpm check`.

7. **Test results:** Gates (format, lint, typecheck, unit, HTTP integration, check_docs) were run by the worker threads and the lead in cloud sessions: **agent-reported**. The independent reviewers listed under item 7 were mostly static (dependencies not installed): their gate results are **not tested** by them. No independent reproduction of the full suites was made for this draft: **not tested** here (docs-only draft). Full HTTP integration runs hit a V8 heap OOM in cloud, so suites run in batches of 6.

8. **Known defects / open items:**
   - IR-W2-29: the compensation fix (round on 76ff252) was required; confirm it landed in 151a1e9.
   - pnpm format:check on c2cc2e3 must be run by the lead: not tested.
   - Contract 4.1 failed->succeeded transition goes into wave 2b.
   - No store is activated live.

9. **Remaining work:** the open items above plus the final programme report and owner acceptance.

10. **Risks:** Cross-store data leaks and activating a store without governance. Isolation tests exist (agent-reported).

11. **Dependencies:** PROMPT-007 (store prices, store_profile) and PROMPT-008 (measurement); wave 2a/2b integration PRs.

12. **Confidence and limitations:** Medium for code quality (independent static reviews), low for runtime behaviour (no independent reproduction). This draft was compiled from review files and measurement notes, not from re-running anything.

13. **Recommended next steps:** merge wave 2a (PR 108) and 2b under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports (draft). Branches: task/AG-014-01-store-registry c2cc2e3, 014-01c 151a1e9, 014-02 76ff252. Reviews: IR-W2-11, 21, 29, 30.

## Change log
- 2026-12-12 Draft created (B17); no rule changed.
