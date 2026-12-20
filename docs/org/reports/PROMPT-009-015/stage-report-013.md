# Completion report — Stage 013: Marketing operations

Status: accepted in test mode 2026-12-19 (FINAL-08), leftovers listed in the acceptance section
Owner: CEO

Prepared 2026-12-12 as a draft and accepted on 2026-12-19 from the evidence in the acceptance section at the end. The body below is the 2026-12-12 text with its own state updates; where it conflicts with the acceptance section, the acceptance section wins. Evidence classes: **independently reproduced** (re-run on current main by FINAL-06 or a reviewer in this closing set), **agent-reported** (worker gates, reviewed by an opus diff review), **not tested** (named). Everything runs in TEST MODE: simulation connectors, Stripe test keys, mock ad adapters, AI off. Nothing is live and nothing was sent.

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

13. **Recommended next steps:** merge wave 2b and 2c under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports. Branches: task/AG-013-01 735c03a, 013-02 3119fa9, 013-02c 5612676, 013-03 3bedf6b, 013-04 2cfedc8. Reviews: IR-W2-05, 19, 28, 30.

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

- Stage 013 specific: 013-03 3bedf6b (IR-W2-28), 013-05 (IR-W2-40) and 013-06 e2e d8a7fac are not on main.
## Change log
- 2026-12-12 Draft created (B17); no rule changed.
- 2026-12-12 Refreshed (B49): state update section added; stale 'not merged' claims corrected.

## Final acceptance 2026-12-19 (FINAL-08)
**Verdict: ACCEPTED IN TEST MODE, with leftovers (mock ad adapters only, budget EUR 0).** Rows: P013-05, P013-08, P013-09, P013-10 (this report). Main at the time of writing: bb96b34a. Test mode only; self-review against the repository evidence, not legal or financial advice.

| Evidence | Result | Class |
|---|---|---|
| Creatives, attribution, optimisation row review | IR-W2-255 (FINAL-01, opus): P013-05 ACCEPT after fix (certification, safety and performance claim blockers in EN/DE/NL), P013-08 ACCEPT after fix (refunded orders never credited, property test), P013-09 ACCEPT; PR 198 bc4d1c1 | independently reviewed (opus) |
| Marketing HTTP coverage | marketing-ops.spec.ts 39 tests with commerce-ceo.spec.ts, green on the review branch; marketing-ops lib and workflows 300/300 (IR-W2-255 gates) | agent-reported |
| Controls | approval gates, budget controls, reconciliation, dedupe, consent and pause covered; campaigns are `simulated` (mock adapters only) | agent-reported |
| Marketing area in business state | B185-06 adds campaign counts (active, awaiting approval, needing attention) to the read model, IR-W2-261 ACCEPT | agent-reported + sonnet diff review |

Leftovers (not closed by this acceptance):
- P013-08: no attribution window on order claims (claim time vs order time); consent is enforced on the mail side, not in the attribution summary.
- P013-05: text creatives only: no image assets, usage rights or generation cost yet.
- P013-09: inventory and supplier reliability are not optimisation inputs.
- Confirm-page Playwright spec against the REAL backend: not tested (only a stub is known).
- No ad provider is live; the ad spend budget is EUR 0 and nothing was spent or published.

Draft markers: removed from the title and status of this report. The older state-update sections above stay as history.
- 2026-12-19 Accepted in test mode (FINAL-08): draft markers removed, acceptance section added.
