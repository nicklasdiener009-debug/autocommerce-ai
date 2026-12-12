# Completion report — Stage 009: Order operations and finance (DRAFT)

Status: draft, not accepted
Owner: CEO

Draft prepared 2026-12-12 for the lead's final acceptance (AG-0915-STAGE). Evidence classes used below: **agent-reported**, **independently reproduced**, **not tested**. Nothing in this draft is independently reproduced unless a line says so; reviewer verdicts are static reviews and are named as such. State as seen on `main` 8dac359 and the worker branches; wave 2 (PR 108) is not merged.

1. **Assignment:** PROMPT-009: supplier order routing and submission, order operations orchestration, finance ledger and exceptions, risk, returns and governed test-mode refunds, post-purchase wiring (AG-009-01, -01b, -02, -02b, -02c, -03, -03c, -04, -04c, -05).

2. **Work completed:**
   - Order, supplier-order, shipment, return and refund state machines; deterministic routing; supplier connector framework with simulation connector (AG-009-01, 01b). Wave 1 merged in PR 98 (d60a524). Evidence: agent-reported; review IR-W2 accepted with fixes.
   - Append-only finance ledger with DB triggers blocking UPDATE/DELETE, reconciliation, exception queue (AG-009-02, 02b; review IR-W2-14 ACCEPT WITH FIXES, LOW only). Ledger producers and backfill job (AG-009-02c, 0391d65; IR-W2-24 PASS WITH FINDINGS, static, F1 needed a lead decision, since accepted by the lead).
   - Risk screening, returns, governed Stripe TEST refunds (AG-009-03; IR-W2-07 ACCEPT WITH FIXES) and refund lows (AG-009-03c, 51a7fb0; IR-W2-31 static review; migration timestamp rename and four-eyes asked in round 2).
   - Order operations orchestration (AG-009-04, e04ebec; IR-W2-06 and IR-W2-25 ACCEPT WITH FIXES; one MEDIUM must be fixed before any live SMTP transport) and post-purchase wiring (AG-009-05, 1d45f23; IR-W2-20 ACCEPT WITH FIXES, no High).
   - Paid-order cancel guard AG-015-F01 (20183a1; IR-W2-17 ACCEPT WITH FIXES, non-blocking).

3. **Files created:** See each task branch report/diff; paths per [programme plan](programme-plan.md) section 2.

4. **Files modified:** Shared files (`medusa-config.ts`, `src/api/middlewares.ts`) are lead-owned and wired in the wave integration branches.

5. **Important decisions:** Contract versions v1.1 to v1.5 ([commerce-operations.md](../../../architecture/commerce-operations.md)); D-040..D-059 as recorded in the decisions register.

6. **Tests performed (exact commands):** `python3 scripts/check_docs.py`; `pnpm --dir apps/backend run test:unit`; `pnpm --dir apps/backend run test:integration:modules`; `pnpm --dir apps/backend run test:integration:http` (batched); `pnpm check`.

7. **Test results:** Gates (format, lint, typecheck, unit, HTTP integration, check_docs) were run by the worker threads and the lead in cloud sessions: **agent-reported**. The independent reviewers listed under item 7 were mostly static (dependencies not installed): their gate results are **not tested** by them. No independent reproduction of the full suites was made for this draft: **not tested** here (docs-only draft). Full HTTP integration runs hit a V8 heap OOM in cloud, so suites run in batches of 6.

8. **Known defects / open items:**
   - Wave 2a (PR 108, branch claude/prompt-009-015-wave-2 @1a2e7af) is not merged; wave 2b integration is queued (INT-W2-B). So most 009 work after wave 1 is NOT on main.
   - IR-W2-24 F1 decision and IR-W2-25 MEDIUM (live SMTP) must be confirmed closed.
   - No real supplier, no live Stripe, no real email: simulation and Stripe TEST only.

9. **Remaining work:** the open items above plus the final programme report and owner acceptance.

10. **Risks:** Money path (refunds, ledger). Legacy admin idempotency keys (IR-W2-14 LOW) after deploy. Heap OOM in a full HTTP run.

11. **Dependencies:** PROMPT-007 (store prices, store_profile) and PROMPT-008 (measurement); wave 2a/2b integration PRs.

12. **Confidence and limitations:** Medium for code quality (independent static reviews), low for runtime behaviour (no independent reproduction). This draft was compiled from review files and measurement notes, not from re-running anything.

13. **Recommended next steps:** merge wave 2a (PR 108) and 2b under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports (draft). Branches: task/AG-009-01..05 (heads 3e2b739/0448ac4, 1683900/2f61a5c/0391d65, 237fb94/51a7fb0, e04ebec, 1d45f23), task/AG-015-F01-paid-cancel-refund 20183a1. Reviews: IR-W2-06, 07, 14, 17, 20, 24, 25, 31, SEC-W2-delta.

## Change log
- 2026-12-12 Draft created (B17); no rule changed.
