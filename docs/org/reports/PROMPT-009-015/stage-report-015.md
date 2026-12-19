# Completion report — Stage 015: Control centre, simulation, security and operations

Status: accepted in test mode 2026-12-19 (FINAL-08), leftovers listed in the acceptance section
Owner: CEO

Prepared 2026-12-12 as a draft and accepted on 2026-12-19 from the evidence in the acceptance section at the end. The body below is the 2026-12-12 text with its own state updates; where it conflicts with the acceptance section, the acceptance section wins. Evidence classes: **independently reproduced** (re-run on current main by FINAL-06 or a reviewer in this closing set), **agent-reported** (worker gates, reviewed by an opus diff review), **not tested** (named). Everything runs in TEST MODE: simulation connectors, Stripe test keys, mock ad adapters, AI off. Nothing is live and nothing was sent.

1. **Assignment:** PROMPT-015: owner control centre, 30-step business simulation, backup/restore, incident and observability docs, security review, log privacy (AG-015-01, 01b, 02, 02b, 03a, 03b, 03b2, 05, F01).

2. **Work completed:**
   - Owner control centre (AG-015-01, 6df018a; IR-W2-10 ACCEPT WITH FIXES, LOW only; unit tests 126 suites/4169 pass and build exit 0 as reported by the reviewer, DB tests not run).
   - Business simulation phases A and B (AG-015-02, 1079ad9, 9b28b74; IR-W2-15 ACCEPT). It exposed F-01 (paid order cancel without refund), fixed in 20183a1 (IR-W2-17 ACCEPT WITH FIXES, tests BLOCKED for the reviewer).
   - Backup, incident and observability docs (AG-015-03a, 5f63aa2; IR-W2-04 ACCEPT WITH FIXES, 1 High, 3 Medium; restore drill step 5 compares row counts that backup.sh does not record).
   - Security reviews: wave 1 (AG-015-03b) and wave 2 delta (AG-015-03b2, 1d3e777): 0 High in the 6 new modules, static, SEC-W2-delta.
   - Log privacy (AG-015-05, 4769e19; IR-W2-18 ACCEPT WITH FIXES).

3. **Files created:** See each task branch report/diff; paths per [programme plan](programme-plan.md) section 2.

4. **Files modified:** Shared files (`medusa-config.ts`, `src/api/middlewares.ts`) are lead-owned and wired in the wave integration branches.

5. **Important decisions:** Contract versions v1.1 to v1.5 ([commerce-operations.md](../../../architecture/commerce-operations.md)); D-040..D-059 as recorded in the decisions register.

6. **Tests performed (exact commands):** `python3 scripts/check_docs.py`; `pnpm --dir apps/backend run test:unit`; `pnpm --dir apps/backend run test:integration:modules`; `pnpm --dir apps/backend run test:integration:http` (batched); `pnpm check`.

7. **Test results:** Gates (format, lint, typecheck, unit, HTTP integration, check_docs) were run by the worker threads and the lead in cloud sessions: **agent-reported**. The independent reviewers listed under item 7 were mostly static (dependencies not installed): their gate results are **not tested** by them. No independent reproduction of the full suites was made for this draft: **not tested** here (docs-only draft). Full HTTP integration runs hit a V8 heap OOM in cloud, so suites run in batches of 6.

8. **Known defects / open items:**
   - Mac check M3: caddy validate of Caddyfile.staging not run: not tested.
   - IR-W2-04 High and mediums to confirm closed; sandbox guard ignores PGHOSTADDR/PGSERVICE.
   - PROMPT-007 review AG-007-11 left 1 High open (Medusa admin routes publish a product to a store without approval); outside this stage but affects activation readiness.
   - Activation checklist and owner guide: confirm in docs/operations before final acceptance.
   - Nothing is live: no deploy, no live Stripe, no ads, no customer messages.

9. **Remaining work:** the open items above plus the final programme report and owner acceptance.

10. **Risks:** Restore procedure untested on a real backup (drill is a document, not an executed result unless stated by the worker). Production hardening is unverified.

11. **Dependencies:** PROMPT-007 (store prices, store_profile) and PROMPT-008 (measurement); wave 2a/2b integration PRs.

12. **Confidence and limitations:** Medium for code quality (independent static reviews), low for runtime behaviour (no independent reproduction). This draft was compiled from review files and measurement notes, not from re-running anything.

13. **Recommended next steps:** merge wave 2b and 2c under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports. Branches: task/AG-015-01 6df018a, 015-02 1079ad9/9b28b74, 015-03a 5f63aa2, 015-03b 30e4552, 015-03b2 1d3e777, 015-05 4769e19, 015-F01 20183a1. Reviews: IR-W2-04, 10, 15, 17, 18, SEC-W2-delta.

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

- Stage 015 specific: 015-05 route authz (IR-W2-18, IR-W2-43), 015-07 (IR-W2-42), 015-08 adversarial (IR-W2-45); SEC-W2-delta found 0 High (static).
## Change log
- 2026-12-12 Draft created (B17); no rule changed.
- 2026-12-12 Refreshed (B49): state update section added; stale 'not merged' claims corrected.

## Final acceptance 2026-12-19 (FINAL-08)
**Verdict: ACCEPTED IN TEST MODE, with leftovers; the consolidated programme report and go/no-go are written by FINAL-09 and FINAL-10.** Rows: P015-03..P015-15 (this report), P015-14 stage part. Main at the time of writing: bb96b34a. Test mode only; self-review against the repository evidence, not legal or financial advice.

| Evidence | Result | Class |
|---|---|---|
| Operating cycles and learning | IR-W2-255 (FINAL-01): P015-03 and P015-04 ACCEPT | independently reviewed (opus) |
| Simulation, adversarial and concurrency suites on main dd5df5a | P015-11, P015-12: phase-a 12 passed + 2 todo, phase-b 15/15, security-2c-adversarial 57/57, checkout-races 9/9, concurrency-load 16/16 (FINAL-06) | independently reproduced |
| Restoration rows | RST-A01..A06, D02, E08 VERIFIED; RST-A07 failed then fixed (six classes, PR 201 8d843f7a); RST-C01 and P0915-Z09 stay IMPLEMENTED (not re-verifiable from the repo) | independently reproduced |
| Playbooks, owner guide, security review, P008 (FINAL-07, PR 196) | incident-response and rollback playbooks checked statically plus local migration check (Docker stack not testable there: not tested); owner guide link read-through; wave-2 security review marked final with the accepted IR list; P008 355 unit + 11 HTTP pass | agent-reported |
| Store registry rows (FINAL-05, PR 199) | P014-04..10 routes, isolation and load/performance baseline numbers in docs/operations/performance-baseline.md | agent-reported |

Leftovers (not closed by this acceptance):
- Staging launch rehearsal, go-live-check and the test-mode go/no-go verdict are FINAL-09; the final handover, owner one-pager and reconciliation are FINAL-10.
- Open PRs are not merged: 196, 198 (+B185-06 fix), 199, 200, 201, 202, 204-209. Merge order is the lead's, under D-019.
- Caddyfile.staging `caddy validate` and the Docker-based playbook drill: not tested in cloud.
- AG-007-11 High (admin product publish without approval) is outside this stage; confirm it is closed before activation.
- Nothing is live: no deploy, no live Stripe, no ads, no customer messages.

Draft markers: removed from the title and status of this report. The older state-update sections above stay as history.
- 2026-12-19 Accepted in test mode (FINAL-08): draft markers removed, acceptance section added.
