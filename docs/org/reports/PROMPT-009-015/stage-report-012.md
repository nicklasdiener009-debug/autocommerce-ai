# Completion report — Stage 012: Pricing and profitability

Status: accepted in test mode 2026-12-19 (FINAL-08, P012-08), leftovers listed in the acceptance section
Owner: CEO

Prepared 2026-12-12 as a draft and accepted on 2026-12-19 from the evidence in the acceptance section at the end. The body below is the 2026-12-12 text with its own state updates; where it conflicts with the acceptance section, the acceptance section wins. Evidence classes: **independently reproduced**, **agent-reported** (worker gates, reviewed by an opus diff review), **not tested** (named). Everything runs in TEST MODE: nothing is live and no price was changed on a real store.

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
   - Wave 2a content is on main; later heads are not.

9. **Remaining work:** the open items above plus the final programme report and owner acceptance.

10. **Risks:** Prices are customer-facing; wrong CAS or stale cost inputs can publish a loss-making price. All apply paths are governed.

11. **Dependencies:** PROMPT-007 (store prices, store_profile) and PROMPT-008 (measurement); wave 2a/2b integration PRs.

12. **Confidence and limitations:** Medium for code quality (independent static reviews), low for runtime behaviour (no independent reproduction). This draft was compiled from review files and measurement notes, not from re-running anything.

13. **Recommended next steps:** merge wave 2b and 2c under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports. Branches: task/AG-012-01 d79fabd, 012-02 99684aa, 012-02d 3436a77. Reviews: IR-W2-03, 16, 26.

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

- Stage 012 specific: 012-02d price CAS 3436a77 (IR-W2-26) and 012-03 323b30c (IR-W2-34) are not on main.
## Change log
- 2026-12-12 Draft created (B17); no rule changed.
- 2026-12-12 Refreshed (B49): state update section added; stale 'not merged' claims corrected.

## Final acceptance 2026-12-19 (FINAL-08, P012-08)
**Verdict: ACCEPTED IN TEST MODE, with leftovers.** Rows: P012-06, P012-07, P012-08 (this report). Main at the time of writing: bb96b34a; the FINAL-03 work is on PR 212 (task/FINAL-03-pricing-hold, head c471983a), not merged. Self-review against repository evidence, not financial advice.

| Evidence | Result | Class |
|---|---|---|
| Formulas, proposals, governed apply, rollback on main | PR 98 and PR 120 (d302af52, IR-W2-103 and IR-W2-171 ACCEPT); IR-W2-03/16/26/77/86 | agent-reported + opus review |
| P012-06 / P012-07 first review (before the fix) | CHANGES: experiment design held only name, metric, arms (7 of 8 required elements missing); no refund-rate or shipping-cost alerts; missing-cost alerts only for variants with a proposal (reports-0915/FINAL-03-review-P012-06-07.md, read-only code review, `alerts.unit.spec.ts` 7/7) | independently reproduced (code read) |
| P012-06 gap closed | experiment design now requires hypothesis, fixed target population list, bounded period (max 90 days, covers min days), guardrails, minimum evidence, distinct stopping conditions, outcome analysis; start still answers 403 decision_required, no running state (c471983a; rules.unit.spec +14) | agent-reported |
| P012-07 gaps closed | refund_rate_high (>= 15% of orders with >= 20 orders in 30 days, high at >= 30%), shipping_cost_changed (mean per line moves >= 15% between two 30-day windows, >= 5 lines each), missing-cost alerts also for priced variants without a proposal; recommend only, no automatic action | agent-reported + opus review |
| Margin-floor hold (B182-04 gap) | a variant with an open margin_below_minimum or cost_data_missing alert is not purchasable: cart add and cart create 409 product_not_available, quantity raise 409, checkout start item_unavailable; fails closed; per store (two-store HTTP test); released when the alert run resolves the alert; ops exception stays open for a person | agent-reported + opus review |
| Review of the final head | IR-W2-273 (opus, c471983a): ACCEPT, H0 M0 L5; thresholds 15%/15% confirmed. Worker gates: unit 5054 pass, HTTP two-store + checkout 55 pass, pricing/floor/authz HTTP and module tests ok, tsc and lint ok. Reviewer did not re-run tests | agent-reported + opus review |

Leftovers (not closed by this acceptance):
- IR-W2-273 names no hunks of the experiment design fields (the 2 commits were read as src hunks, tests skimmed); the P012-06 closure above rests on the worker's tests and the first review's list of missing fields. A short diff review of rules.ts experiment hunks is recommended before merge.
- First run of the alert pass opens one high-severity ops exception per priced variant and region on a launched catalogue (IR-W2-273 L1): expect a burst after the first run.
- A payment already in flight when a hold appears still completes through the webhook (accepted, in the capsule docs/org/capsules/pricing_floor.md).
- Refund-rate alerts lag refunds (IR-W2-273 L3). Market-specific consumer pricing rule review and a deceptive-pricing check (first review M1, M2) are process items for the owner before any real experiment; experiments cannot start without an admin decision.
- PR 212 is not merged: acceptance applies to head c471983a. Rollback exemption from stale-data checks (IR-W2-03 L5) remains a lead decision. Wave 2 items B14 (F4, F5, F9) are as listed in the older sections above.
- No real price was changed; prices are test-mode only.

Draft markers: removed from the title and status of this report. The older state-update sections above stay as history.
- 2026-12-19 Accepted in test mode (FINAL-08, P012-08): draft markers removed, acceptance section added.
