# Completion report — Stage 015: Control centre, simulation, security and operations (DRAFT)

Status: draft, not accepted
Owner: CEO

Draft prepared 2026-12-12 for the lead's final acceptance (AG-0915-STAGE). Evidence classes used below: **agent-reported**, **independently reproduced**, **not tested**. Nothing in this draft is independently reproduced unless a line says so; reviewer verdicts are static reviews and are named as such. State as seen on `main` 8dac359 and the worker branches; wave 2 (PR 108) is not merged.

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

13. **Recommended next steps:** merge wave 2a (PR 108) and 2b under D-019 with green CI on the exact head; close the open items; re-measure support on blind set 8 after round 6; keep every live switch off until the owner approves.

14. **Git branch and commit reference:** claude/prompt-009-015-stage-reports (draft). Branches: task/AG-015-01 6df018a, 015-02 1079ad9/9b28b74, 015-03a 5f63aa2, 015-03b 30e4552, 015-03b2 1d3e777, 015-05 4769e19, 015-F01 20183a1. Reviews: IR-W2-04, 10, 15, 17, 18, SEC-W2-delta.

## Change log
- 2026-12-12 Draft created (B17); no rule changed.
