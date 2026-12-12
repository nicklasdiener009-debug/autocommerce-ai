# Completion report — Stage 010: Customer support (DRAFT)

Status: draft, not accepted
Owner: CEO

Draft prepared 2026-12-12 for the lead's final acceptance (AG-0915-STAGE). Evidence classes used below: **agent-reported**, **independently reproduced**, **not tested**. Nothing in this draft is independently reproduced unless a line says so; reviewer verdicts are static reviews and are named as such. State as seen on `main` 8dac359 and the worker branches; wave 2 (PR 108) is not merged.

1. **Assignment:** PROMPT-010: support cases, identity rule, knowledge base, classifier nl/de/en, escalation, grounded drafts, intake route, analytics, privacy requests (AG-010-01..10).

2. **Work completed:**
   - Support core, deterministic classifier, evaluation set, hardening (AG-010-01, 01b; IR-W2-09 ACCEPT). Wave 1 merged in PR 98.
   - Intake, analytics, privacy-request workflow (AG-010-02, 7d60798; IR-W2-01 ACCEPT after HIGH-1 requester/address binding fixed; M1 left to the lead).
   - Privacy verify scope (AG-010-06, 8dde936). Classifier generalisation rounds 4 and 5 (AG-010-04, f6c2e90): inverted default, only an allow-list of safe categories is auto-handled with high confidence and verified identity; everything else escalates. IR-W2-22 and IR-W2-27 PASS WITH FINDINGS (static; benign false-positive rate not measured by them).
   - Blind held-out measurements (each run once, untuned, agent-reported by the measuring thread):
   - Holdout 3 (845d9a9): accuracy 0.40, 14 missed escalations. Holdout 5 (classifier 1c9910b): 41.1% category accuracy, 5 missed escalations, benign over-escalation 5/30 = 16.7%. Holdout 6 (5000108): 56.7% accuracy, 14 missed non-injection, 11 of 12 injections not escalated, benign 0/27. Holdout 7 (f6c2e90, after the inversion): 47.8% accuracy, 0 injections missed, 0 of the must-escalate cases auto-handled on lead re-check (the 14 reported misses carry a wrong reason label, 12 as outside_auto_scope), benign over-escalation 16/30 = 53.3%.
   - Holdout 8 (blind, 90 cases) exists as a skipped spec on task/AG-010-10-holdout-8 and is not yet measured.

3. **Files created:** See each task branch report/diff; paths per [programme plan](programme-plan.md) section 2.

4. **Files modified:** Shared files (`medusa-config.ts`, `src/api/middlewares.ts`) are lead-owned and wired in the wave integration branches.

5. **Important decisions:** Contract versions v1.1 to v1.5 ([commerce-operations.md](../../../architecture/commerce-operations.md)); D-040..D-059 as recorded in the decisions register.

6. **Tests performed (exact commands):** `python3 scripts/check_docs.py`; `pnpm --dir apps/backend run test:unit`; `pnpm --dir apps/backend run test:integration:modules`; `pnpm --dir apps/backend run test:integration:http` (batched); `pnpm check`.

7. **Test results:** Gates (format, lint, typecheck, unit, HTTP integration, check_docs) were run by the worker threads and the lead in cloud sessions: **agent-reported**. The independent reviewers listed under item 7 were mostly static (dependencies not installed): their gate results are **not tested** by them. No independent reproduction of the full suites was made for this draft: **not tested** here (docs-only draft). Full HTTP integration runs hit a V8 heap OOM in cloud, so suites run in batches of 6.

8. **Known defects / open items:**
   - SUPPORT IS NOT READY FOR LIVE. Safety gate (no must-escalate case auto-handled) held on blind 7, but 53% of benign mail is over-escalated before round 6, and reason labels are wrong for 14 cases (privacy/chargeback mislabelled).
   - Holdouts 1-7 are all seen by the classifier authors now; only holdout 8 is still blind.
   - Round 6 and a fresh measurement are needed; IR-W2-27 M1 and M2 to close; IR-W2-01 M1 lead decision.
   - No live activation anywhere; no real customer messages.

9. **Remaining work:** the open items above plus the final programme report and owner acceptance.

10. **Risks:** Wrongly auto-answered sensitive mail (identity, privacy, legal, safety) and prompt injection; over-escalation makes the service unusable at volume. Obfuscation signal is not an escalation reason (contract 5.4).

11. **Dependencies:** PROMPT-007 (store prices, store_profile) and PROMPT-008 (measurement); wave 2a/2b integration PRs.

12. **Confidence and limitations:** Medium for code quality (independent static reviews), low for runtime behaviour (no independent reproduction). This draft was compiled from review files and measurement notes, not from re-running anything.

13. **Recommended next steps:** merge wave 2a (PR 108) and 2b under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports (draft). Branches: task/AG-010-01..10 (010-04 f6c2e90, 010-06 8dde936, holdouts 845d9a9/ba5db6a/5b0850d/b0118e6/673ab4e). Measurements: HOLDOUT-5/6/7 files in the project reviews folder. Reviews: IR-W2-01, 09, 22, 27.

## Change log
- 2026-12-12 Draft created (B17); no rule changed.
