# Completion report — Stage 013: Marketing operations (DRAFT)

Status: draft, not accepted
Owner: CEO

Draft prepared 2026-12-12 for the lead's final acceptance (AG-0915-STAGE). Evidence classes used below: **agent-reported**, **independently reproduced**, **not tested**. Nothing in this draft is independently reproduced unless a line says so; reviewer verdicts are static reviews and are named as such. State as seen on `main` 8dac359 and the worker branches; wave 2 (PR 108) is not merged.

1. **Assignment:** PROMPT-013: channel adapter framework and SEO, marketing plans, consent and suppression, attribution, ad budgets via governance, confirm page (AG-013-01..05).

2. **Work completed:**
   - Channels and SEO (AG-013-01; wave 1 merged in PR 98).
   - Marketing ops module (AG-013-02, 3119fa9; IR-W2-05 ACCEPT WITH FIXES) and budget alert fix (AG-013-02c, 5612676; IR-W2-19 ACCEPT WITH FIXES, the mock reported today's budget for past days).
   - Consent hardening (AG-013-03, 3bedf6b; IR-W2-28 PASS static, no Critical/High/Medium) and newsletter confirm page (AG-013-04, 2cfedc8; IR-W2-30 static, no CSRF or open-redirect exposure found).

3. **Files created:** See each task branch report/diff; paths per [programme plan](programme-plan.md) section 2.

4. **Files modified:** Shared files (`medusa-config.ts`, `src/api/middlewares.ts`) are lead-owned and wired in the wave integration branches.

5. **Important decisions:** Contract versions v1.1 to v1.5 ([commerce-operations.md](../../../architecture/commerce-operations.md)); D-040..D-059 as recorded in the decisions register.

6. **Tests performed (exact commands):** `python3 scripts/check_docs.py`; `pnpm --dir apps/backend run test:unit`; `pnpm --dir apps/backend run test:integration:modules`; `pnpm --dir apps/backend run test:integration:http` (batched); `pnpm check`.

7. **Test results:** Gates (format, lint, typecheck, unit, HTTP integration, check_docs) were run by the worker threads and the lead in cloud sessions: **agent-reported**. The independent reviewers listed under item 7 were mostly static (dependencies not installed): their gate results are **not tested** by them. No independent reproduction of the full suites was made for this draft: **not tested** here (docs-only draft). Full HTTP integration runs hit a V8 heap OOM in cloud, so suites run in batches of 6.

8. **Known defects / open items:**
   - Brief B15 (task/AG-013-05-lows): limiter order before confirmFlow, persisted sweep cursor, constant-time hash compare, 400 on a malformed cursor, PoC assertions.
   - Mac check M2: the confirm Playwright spec against the REAL backend has not run; only a stub is known: not tested.
   - Ad channels are mock adapters only; no ads spend (budget EUR 0).

9. **Remaining work:** the open items above plus the final programme report and owner acceptance.

10. **Risks:** Consent and e-mail address handling (GDPR). Confirm flow is rate limited but L-1/L-2 lows remain.

11. **Dependencies:** PROMPT-007 (store prices, store_profile) and PROMPT-008 (measurement); wave 2a/2b integration PRs.

12. **Confidence and limitations:** Medium for code quality (independent static reviews), low for runtime behaviour (no independent reproduction). This draft was compiled from review files and measurement notes, not from re-running anything.

13. **Recommended next steps:** merge wave 2a (PR 108) and 2b under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports (draft). Branches: task/AG-013-01 735c03a, 013-02 3119fa9, 013-02c 5612676, 013-03 3bedf6b, 013-04 2cfedc8. Reviews: IR-W2-05, 19, 28, 30.

## Change log
- 2026-12-12 Draft created (B17); no rule changed.
