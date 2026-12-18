# Completion report — Stage 014: Multi-store registry and isolation (DRAFT)

Status: draft, not accepted
Owner: CEO

Draft prepared 2026-12-12 for the lead's final acceptance (AG-0915-STAGE). Evidence classes used below: **agent-reported**, **independently reproduced**, **not tested**. Nothing in this draft is independently reproduced unless a line says so; reviewer verdicts are static reviews and are named as such. State: see the update section below (main a07c809, wave 2a merged).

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

13. **Recommended next steps:** merge wave 2b and 2c under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports (draft). Branches: task/AG-014-01-store-registry c2cc2e3, 014-01c 151a1e9, 014-02 76ff252. Reviews: IR-W2-11, 21, 29, 30.

## State update 2026-12-12 05:40Z (B49)
Evidence: branch@sha, review file in the project reviews folder (IR-/SEC-), or the lead handover 2026-12-12T0515Z. All of it is **agent-reported or static review**; nothing here is independently reproduced.
- **On main (a07c809):** wave 2a (PR 108, merge e4a5aa3; integration review IR-W2-32 PASS), PR 112 cache rules. Nothing else from the lists below is on main.
- **Wave 2b (not on main; thread B12, branch not yet merged):** 009-04 e04ebec, 009-05 1d45f23, 009-02c 0391d65, 012-02 99684aa + 3436a77, 014-01c 151a1e9, 015-05 4769e19, F01 20183a1, 005-F3b ae357a0, 010-06 8dde936, 013-03 3bedf6b, 013-05 9e081f9, 013-05b f5a0fb7, 015-02c 3cce1aea, 010-04 48f8b0f, 009-03c 51a7fb0.
- **Wave 2c (accepted heads, not integrated, not on main):** 012-03 323b30c; 010-11 f16d399 and 010-12 14a938b (010-12 unreviewed); 009-06 22a1d4d; 008-05b 371d049; 005-F4 c9b70a9; 015-05b 1a0f08e; 013-06 e2e d8a7fac; a11y-2 3c48fe7; i18n-2 67d3ce2; B27 a6539fe; 015-10 2b97ae9; coverage-2 209f3e4; 009-04d df661da; 009-02d 52d659b; 007-20 7eb08ae + 007-20b 163e939; contract v1.6 bfc3822; governance props and 015-08/08b (latest heads of their task branches). Integration is brief B47 (branch claude/prompt-009-015-wave-2c).
- **Open PRs (handover):** 110 CI speed (1178596), 111 build fix (9e1572b); env docs claude/prompt-009-015-env-docs @6825643 not yet a PR.
- **Promotions (D-043 as named in the lead brief; not yet in the decisions register):** AG-007-20 (7eb08ae, IR-W2-44 ACCEPT WITH FIXES) refuses every promotion on store carts; 409 below_store_price needs storefront text and an early refusal on POST /store/carts/:id/promotions. Not on main.
- **Support is NOT ready for live.** Seen sets h1-h10: 0 missed escalations, 0 injection misses on f16d399 (lead measurement). Blind set 10 (task/AG-010-13-holdout-10) found 1 safety miss (h10-nl-68, address disclosure without identity) and 12/30 benign over-escalation, so set 10 is now seen; blind set 11 is pending. Open: case resolve/close admin route, intake cases stay `new` until classify.
- **Env switches:** FINANCE_LEDGER_BACKFILL, ORDER_OPS_SCHEDULE, POST_PURCHASE_SCHEDULE, SUPPORT_INTAKE_SWEEP (off unless exactly `on`; the last is new in wave 2b/2c, verify name against .env.example when merged), PII_HASH_SECRET, LOG_HASH_SECRET, MARKETING_CONSENT_HASH_KEY. Governance requests need a store_id (scope store), see commerce-operations.md section 6 and IR-W2-45.
- **Adversarial suite (task/AG-015-08 @c0af947):** pinned failing tests SEC-0915-65 (email twins), -66 (consent twins), -67 (IPv6 limiter keys); fix brief B48 not yet built.

- Stage 014 specific: 014-01c 151a1e9 (IR-W2-29) and 014-02/013-04 (IR-W2-30) are accepted; 014-01c is in 2b, not on main.
## Change log
- 2026-12-12 Draft created (B17); no rule changed.
- 2026-12-12 Refreshed (B49): state update section added; stale 'not merged' claims corrected.
