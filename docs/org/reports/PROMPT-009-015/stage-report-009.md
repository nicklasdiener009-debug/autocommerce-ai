# Completion report — Stage 009: Order operations and finance

Status: accepted in test mode 2026-12-19 (FINAL-08), leftovers listed in the acceptance section
Owner: CEO

Prepared 2026-12-12 as a draft and accepted on 2026-12-19 from the evidence in the acceptance section at the end. The body below is the 2026-12-12 text with its own state updates; where it conflicts with the acceptance section, the acceptance section wins. Evidence classes: **independently reproduced** (re-run on current main by FINAL-06 or a reviewer in this closing set), **agent-reported** (worker gates, reviewed by an opus diff review), **not tested** (named). Everything runs in TEST MODE: simulation connectors, Stripe test keys, mock ad adapters, AI off. Nothing is live and nothing was sent.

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
   - Wave 2a is on main (PR 108, e4a5aa3); wave 2b (INT-W2-B) and 2c are not, so most 009 work after wave 2a is NOT on main.
   - IR-W2-24 F1 decision and IR-W2-25 MEDIUM (live SMTP) must be confirmed closed.
   - No real supplier, no live Stripe, no real email: simulation and Stripe TEST only.

9. **Remaining work:** the open items above plus the final programme report and owner acceptance.

10. **Risks:** Money path (refunds, ledger). Legacy admin idempotency keys (IR-W2-14 LOW) after deploy. Heap OOM in a full HTTP run.

11. **Dependencies:** PROMPT-007 (store prices, store_profile) and PROMPT-008 (measurement); wave 2a/2b integration PRs.

12. **Confidence and limitations:** Medium for code quality (independent static reviews), low for runtime behaviour (no independent reproduction). This draft was compiled from review files and measurement notes, not from re-running anything.

13. **Recommended next steps:** merge wave 2b and 2c under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports. Branches: task/AG-009-01..05 (heads 3e2b739/0448ac4, 1683900/2f61a5c/0391d65, 237fb94/51a7fb0, e04ebec, 1d45f23), task/AG-015-F01-paid-cancel-refund 20183a1. Reviews: IR-W2-06, 07, 14, 17, 20, 24, 25, 31, SEC-W2-delta.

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

- Stage 009 specific: 009-06 22a1d4d and 009-03c 51a7fb0 (money-safe, IR-W2-31, IR-W2-36) are wave 2b/2c, not main.
## Change log
- 2026-12-12 Draft created (B17); no rule changed.
- 2026-12-12 Refreshed (B49): state update section added; stale 'not merged' claims corrected.

## Final acceptance 2026-12-19 (FINAL-08)
**Verdict: ACCEPTED IN TEST MODE, with leftovers.** Rows: P009-22, P009-23, P009-24 (this report). Main at the time of writing: bb96b34a. Test mode only; self-review against the repository evidence, not legal or financial advice.

| Evidence | Result | Class |
|---|---|---|
| Integration of waves 2a, 2b, 2c on main | PR 120 merged d302af52; IR-W2-103 and IR-W2-171 ACCEPT, CI 20/20 on 91e8d45 | agent-reported + opus diff review |
| Simulation phases A and B, adversarial 2c, checkout races, concurrency load on main dd5df5a | phase-a 12 passed + 2 todo, phase-b 15/15, security-2c-adversarial 57/57, checkout-races 9/9, concurrency-load 16/16 (reports-0915/FINAL-06-verify.md, P009-22, P009-23) | independently reproduced |
| IR-W2-25 Medium: duplicate e-mail after a transport error | already closed on main by ae84a191; unit notices.unit.spec.ts:274 green (FINAL-04, IR-W2-264 ACCEPT) | agent-reported + opus review |
| Goodwill and return shipping refunds capped at shipping paid (D-065) | no bug found; 2000-case property test pins that shipping-attributed refunds never exceed shipping paid; plain goodwill is capped by captured money only (owner guide says so) | agent-reported + opus review |
| Refund and dispute webhooks (refund.failed, charge.refund.updated) | staging stripe-cli forwarded only 4 checkout events: found failing-first and fixed in PR 207 (6b9f7589, IR-W2-264 ACCEPT) | agent-reported + opus review |

Leftovers (not closed by this acceptance):
- phase-a has 2 todo tests: P009-22 step coverage is complete only if they are not steps 1-13 (B185-12 decides; if they map to steps they must be implemented, never skipped).
- PR 207 (FINAL-04) and PR 205, 208, 209 are open and not merged: acceptance of their parts applies to the reviewed head only.
- A per-refund 'goodwill shipping' cap needs a new label field: owner/DEC item, not built.
- No real supplier, no live Stripe, no real e-mail (SMTP) transport was exercised: simulation and Stripe TEST only.

Draft markers: removed from the title and status of this report. The older state-update sections above stay as history.
- 2026-12-19 Accepted in test mode (FINAL-08): draft markers removed, acceptance section added.
