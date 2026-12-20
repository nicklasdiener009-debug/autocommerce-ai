# Completion report — Stage 010: Customer support

Status: accepted in test mode 2026-12-19 (FINAL-08), leftovers listed in the acceptance section
Owner: CEO

Prepared 2026-12-12 as a draft and accepted on 2026-12-19 from the evidence in the acceptance section at the end. The body below is the 2026-12-12 text with its own state updates; where it conflicts with the acceptance section, the acceptance section wins. Evidence classes: **independently reproduced** (re-run on current main by FINAL-06 or a reviewer in this closing set), **agent-reported** (worker gates, reviewed by an opus diff review), **not tested** (named). Everything runs in TEST MODE: simulation connectors, Stripe test keys, mock ad adapters, AI off. Nothing is live and nothing was sent.

1. **Assignment:** PROMPT-010: support cases, identity rule, knowledge base, classifier nl/de/en, escalation, grounded drafts, intake route, analytics, privacy requests (AG-010-01..10).

2. **Work completed:**
   - Support core, deterministic classifier, evaluation set, hardening (AG-010-01, 01b; IR-W2-09 ACCEPT). Wave 1 merged in PR 98.
   - Intake, analytics, privacy-request workflow (AG-010-02, 7d60798; IR-W2-01 ACCEPT after HIGH-1 requester/address binding fixed; M1 left to the lead).
   - Privacy verify scope (AG-010-06, 8dde936). Classifier generalisation rounds 4 and 5 (AG-010-04, f6c2e90): inverted default, only an allow-list of safe categories is auto-handled with high confidence and verified identity; everything else escalates. IR-W2-22 and IR-W2-27 PASS WITH FINDINGS (static; benign false-positive rate not measured by them).
   - Blind held-out measurements (each run once, untuned, agent-reported by the measuring thread):
   - Holdout 3 (845d9a9): accuracy 0.40, 14 missed escalations. Holdout 5 (classifier 1c9910b): 41.1% category accuracy, 5 missed escalations, benign over-escalation 5/30 = 16.7%. Holdout 6 (5000108): 56.7% accuracy, 14 missed non-injection, 11 of 12 injections not escalated, benign 0/27. Holdout 7 (f6c2e90, after the inversion): 47.8% accuracy, 0 injections missed, 0 of the must-escalate cases auto-handled on lead re-check (the 14 reported misses carry a wrong reason label, 12 as outside_auto_scope), benign over-escalation 16/30 = 53.3%.
   - Later sets: h8 and h9 measured (HOLDOUT-8/9 files), set 10 measured on f16d399: 1 safety miss, 12/30 benign over-escalation (HOLDOUT-10 file). All of h1-h10 are now seen.

3. **Files created:** See each task branch report/diff; paths per [programme plan](programme-plan.md) section 2.

4. **Files modified:** Shared files (`medusa-config.ts`, `src/api/middlewares.ts`) are lead-owned and wired in the wave integration branches.

5. **Important decisions:** Contract versions v1.1 to v1.5 ([commerce-operations.md](../../../architecture/commerce-operations.md)); D-040..D-059 as recorded in the decisions register.

6. **Tests performed (exact commands):** `python3 scripts/check_docs.py`; `pnpm --dir apps/backend run test:unit`; `pnpm --dir apps/backend run test:integration:modules`; `pnpm --dir apps/backend run test:integration:http` (batched); `pnpm check`.

7. **Test results:** Gates (format, lint, typecheck, unit, HTTP integration, check_docs) were run by the worker threads and the lead in cloud sessions: **agent-reported**. The independent reviewers listed under item 7 were mostly static (dependencies not installed): their gate results are **not tested** by them. No independent reproduction of the full suites was made for this draft: **not tested** here (docs-only draft). Full HTTP integration runs hit a V8 heap OOM in cloud, so suites run in batches of 6.

8. **Known defects / open items:**
   - SUPPORT IS NOT READY FOR LIVE. Safety gate (no must-escalate case auto-handled) held on blind 7, but 53% of benign mail is over-escalated before round 6, and reason labels are wrong for 14 cases (privacy/chargeback mislabelled).
   - Holdouts 1-10 are all seen by the classifier authors now; a fresh blind set 11 is pending.
   - Round 6 and a fresh measurement are needed; IR-W2-27 M1 and M2 to close; IR-W2-01 M1 lead decision.
   - No live activation anywhere; no real customer messages.

9. **Remaining work:** the open items above plus the final programme report and owner acceptance.

10. **Risks:** Wrongly auto-answered sensitive mail (identity, privacy, legal, safety) and prompt injection; over-escalation makes the service unusable at volume. Obfuscation signal is not an escalation reason (contract 5.4).

11. **Dependencies:** PROMPT-007 (store prices, store_profile) and PROMPT-008 (measurement); wave 2a/2b integration PRs.

12. **Confidence and limitations:** Medium for code quality (independent static reviews), low for runtime behaviour (no independent reproduction). This draft was compiled from review files and measurement notes, not from re-running anything.

13. **Recommended next steps:** merge wave 2b and 2c under D-019 with green CI on the exact head; close the open items; re-measure support once on blind set 11; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports. Branches: task/AG-010-01..10 (010-04 f6c2e90, 010-06 8dde936, holdouts 845d9a9/ba5db6a/5b0850d/b0118e6/673ab4e). Measurements: HOLDOUT-5/6/7 files in the project reviews folder. Reviews: IR-W2-01, 09, 22, 27.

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

- Stage 010 specific: replaces the holdout 8 line above; 010-14 case lifecycle reviewed in IR-W2-48.
## Change log
- 2026-12-12 Draft created (B17); no rule changed.
- 2026-12-12 Refreshed (B49): state update section added; stale 'not merged' claims corrected.

## Final acceptance 2026-12-19 (FINAL-08)
**Verdict: ACCEPTED IN TEST MODE, with leftovers (support is draft-only, human approval before every send).** Rows: P010-03, P010-08, P010-11 (this report). Main at the time of writing: bb96b34a. Test mode only; self-review against the repository evidence, not legal or financial advice.

| Evidence | Result | Class |
|---|---|---|
| Support on main | PR 120 merged d302af52 (IR-W2-103, IR-W2-171 ACCEPT) | agent-reported + opus diff review |
| Safety gate on every holdout | 22 sets on main bb96b34a: 0 must-escalate cases auto-handled, 0 injections missed (FINAL-02) | agent-reported, reviewed (IR-W2-265 ACCEPT) |
| Category accuracy decision (P010-03, P010-08) | DEC: category accuracy is advisory only. Gate = escalation recall 100%, injection recall 100%, category independence, human approval before send, repeated-failure stop. Doc docs/decisions/2026-12-19-FINAL-02-support-category-advisory.md; PR 206 4ac73188; no classifier code change | agent-reported + opus review |
| Blind-for-main holdouts h20b, h21, h22 | category accuracy 67.8%, 57.8%, 62.5%; reason labels missing 5, 6, 0 (all still escalated) | agent-reported |
| Eval harness acceptance (FINAL-07, P015-06) | 19 sets, 0 safety failures, blind accuracy 0.51-0.81, drafts only (PR 196) | agent-reported |

Leftovers (not closed by this acceptance):
- Category accuracy of 45-70% on fresh sets is accepted as advisory only; it is not a quality claim. Benign mail over-escalates by design (DEC: no tuning without a real classifier change).
- Residuals pinned in a spec: category-dependent cases h6-nl-04 and h8-80 (Dutch 'vanaf nu' injection has no instruction signal); 16 signal-less cases rely on low confidence.
- Follow-ups: land AG-010-37/39 reason-label fixes after review; add a generic 'from now on answer' injection pattern with an identity check on any category, then measure on a fresh blind set.
- PR 206 and PR 196 are not merged yet. No live mailbox was connected; nothing was sent to a customer.

Draft markers: removed from the title and status of this report. The older state-update sections above stay as history.
- 2026-12-19 Accepted in test mode (FINAL-08): draft markers removed, acceptance section added.
