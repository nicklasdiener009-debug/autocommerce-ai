# Organisation restoration report (2026-12-11)

Status: record
Owner: CEO

Phase F of the owner's [permanent operating instruction](../../prompts/OPERATING-INSTRUCTION-2026-12-11.md), written by the CEO session of the project thread "Restore the AutoCommerce dev organisation" (Claude Opus 5.5). **Recovered** means it existed in the previous organisation's records in this repository; **reconstructed** means rebuilt from repository evidence; **new** means created in this restoration.

## 1. Verdict
**Organisation restored: READY WITH DISCLOSED EXCEPTIONS.** UPDATE STATUS was proven end to end by the owner's own press (section 13). Repository, procedures, decisions, risks and reports were recovered intact. The checklist and its UPDATE STATUS control were rebuilt and work for the session that watches the page. A real acceptance exercise ran two concurrent agents, an independent reviewer found ten genuine defects, revisions fixed them, re-review accepted them. Exceptions: the old checklist statuses are lost, Claude Code CLI is not signed in inside the container, built-in worktree isolation is refused here, and UPDATE STATUS reaches only a session that has called `watch` (section 9).

## 2. Repository access
Available and verified: clone, branches, pull requests, check runs, pushes including `.github/workflows`, merges through the REST API. Branch protection is unavailable on the Free plan, so D-019 stays procedural. Details: [capability-audit.md](capability-audit.md).

## 3. Recovered project knowledge (recovered)
Everything in `docs/org/` survived on `main` (checked at `8838100`, 15:41 UTC): constitution, organisation and role catalogue, agent lifecycle, model routing, token policy (D-023), procedures (verification, git, security, failure recovery, UPDATE STATUS v3), registers (decisions, risks, tasks, agents, improvements, prompts, contracts, audit log), templates, prompt copies and every final report for PROMPT-000..004. CLAUDE.md, `.claude/agents/` (backend-worker, frontend-worker, test-reviewer) and the project skills survived. Nothing was replaced; additions are logged in each file's change log.

## 4. Recovered owner decisions (recovered)
D-001..D-028, D-030 and D-031 (promotion rule) on `main` since PR 85 merged; D-029 is only reserved in a change-log line (Claude–Codex rules); D-032 is on PR 86 (PROMPT-007) and D-033 on PR 88 (PROMPT-008). Key standing ones: D-010/D-013 stack, D-011 Free plan, D-014 €0 runtime AI budget, NL+DE in EUR, D-016 guest checkout, D-017 no Medusa Enterprise, D-019 merge permission, D-020 Stripe TEST only, D-023 efficiency policy, D-024 no Oracle VM. New: D-034 (permanent instruction adopted, approvals now from the owner in this project), D-035 (checklist format and UPDATE STATUS v4), D-036 (cloud concurrency). D-034..D-036 do not collide with D-032/D-033.

## 5. Current architecture (recovered, unchanged)
TypeScript monorepo (pnpm, Turborepo), Medusa v2 modular monolith in `apps/backend` (modules: catalogue-import, lifecycle, notifications, order-access, product-research, product-validation, stripe-checkout, supplier, supplier-catalogue, supplier-offer, supplier-sync), one Next.js storefront in `apps/storefront`, Postgres and Redis, Stripe in TEST mode only. No change was made.

## 6. Roadmap and programme status (reconstructed)
The owner reported PROMPT-004..008 complete. The repository shows otherwise:
| Stage | Repository evidence | Checklist status |
|---|---|---|
| PROMPT-004 supplier pipeline | FINAL-REPORT.md, READY WITH DISCLOSED EXCEPTIONS, PR 66 | VERIFIED (recovered record) |
| PROMPT-005 research | Code merged (PRs 61, 62, 65); the promised `reports/PROMPT-005/FINAL-REPORT.md` exists on no branch | Code IMPLEMENTED; stage report NOT STARTED |
| PROMPT-006 validation | PR 85 merged at 15:44 UTC as `d3b9de3` after all 8 checks passed on its head `4a4964a`; FINAL-REPORT.md with an independent review on `main`; owner items open (NL/DE message review, `supplier.recent_runs` tolerance) | VERIFIED (CEO checked CI and merge; review agent-reported) |
| PROMPT-007 launch, several stores | Plan, contract 7.2 and launch types (wave 0) in draft PR 86; wave 1 worker branches `claude/prompt-007-w1-a/b/c` being integrated; spike PR 84 (do not merge) | Plan AWAITING REVIEW; implementation IN PROGRESS |
| PROMPT-008 growth, measurement | Plan approved by the owner; plan and wave 0 (D-033, contract 8.1) in PR 88; wave 1 branches `task/AG-008-01`, `task/AG-008-02` being integrated | Plan VERIFIED (owner-confirmed); implementation IN PROGRESS |

So PROMPT-004 and PROMPT-006 are complete, PROMPT-005 is complete in code but not formally accepted, and PROMPT-007 and 008 are in implementation, not complete. Carried risks stay in [risks.md](../../registers/risks.md): R-014 and R-027 blocked (no server, D-024), R-026 guest email retention (owner), R-030 remote product images, live supplier, live Stripe, publication and spend all behind owner gates.

## 7. Tools and models
Available and verified: GitHub (REST), bash, Python 3.11–3.13, Node, project files, subagents with model choice (`sonnet`, `opus`, `haiku` aliases used and observed), concurrent project threads, Claude Artifacts with `db` and `comments`, project memory. The exact model versions behind the aliases are not reported back and are not claimed. Full table: [capability-audit.md](capability-audit.md).

## 8. Claude Code CLI
Installed in the container (2.1.345) but **not signed in** (`loggedIn: false`); not needed, because this session and its subagents are Claude Code. On the owner's Mac the CLI, Orca and Herdr are reachable only through a Remote Control session the owner approves; their sign-in from the old account is not assumed.

## 9. Agent execution and concurrency
- Subagents inside a thread: verified, including two running at the same time (acceptance exercise). Built-in `isolation: worktree` is refused in this permission mode; lead-created `git worktree add` worktrees work.
- Threads: the coordinator starts one cloud session per workstream; five ran in parallel today.
- The practical ceiling is task independence, file ownership, CI capacity and usage limits; the previous organisation was stopped twice by usage limits (programme baseline), so concurrency is raised step by step and recorded.

## 10. Checklist restoration
- Old pages: unreachable (the old master checklist returns "not found"); their statuses are lost. Page sources survive as history.
- New page: https://claude.ai/artifact/8hR9RE1vDdtdTZxukpxzt8, one page for all programmes, views for blocked, awaiting review, awaiting verification, verified and owner decisions, filters by programme, stage, status, agent and text, row detail with evidence and history.
- Durable copy: `docs/org/checklist/programme-checklist.json` in format [ac-checklist/2](../../checklist/SCHEMA.md), validated in CI. 48 rows: 40 for this restoration (new), 8 for PROMPT-004..008 (reconstructed at stage level, because the atomic historical rows died with the old databases).

## 11. UPDATE STATUS
Mechanism (new, same platform feature as the old page v3): the button saves a request document, then `comments.sendToClaude` delivers a comment to the CEO session watching the page; the CEO reconciles against the repository, PRs and CI, writes the database and the JSON file, records a reconciliation and answers in the comment thread. No scheduled task exists. Manual fallback, labelled on the page: write "update status" in the CEO thread. End-to-end result: see section 13 and checklist row RST-D05.

## 12. Acceptance exercise
See [acceptance-exercise.md](acceptance-exercise.md): briefs, concurrent agents in separate worktrees, 130 tests passing on Python 3.11 and 3.13, independent review with ten genuine findings (one High, four Medium), revisions, re-review, CEO acceptance. PR, CI and merge are recorded in section 13.

## 13. Integration and live evidence
- PR 89 merged as `0a1e6cb` (merge commit) at head `6bb7b0f`, with CI run 48822287764 green on that exact head, after code review AG-RST-03 and docs review AG-RST-06 (ACCEPT WITH FIXES, fixes applied). Reported to the owner.
- **UPDATE STATUS end to end (owner-confirmed):** the owner pressed the button at 16:15:38 UTC. The page saved `reconcile_requests/REQ-20261211T161538Z` (state `sent`, no wake error) and posted comment thread `cefb456b…` through `sendToClaude`; this CEO session was woken at 16:15:41 UTC, checked PRs, check runs and branches live, and recorded reconciliation REC-0001 (32 of 48 rows verified; the environment-audit rows stay IMPLEMENTED because only the CEO reproduced them, per review AG-RST-07) in the page database and in `programme-checklist.json`, marked the request processed and answered in the comment thread.

## 14. Outstanding limitations and missing account-specific capabilities
1. Old checklist databases lost; PROMPT-000..008 atomic statuses cannot be recovered.
2. UPDATE STATUS wakes only a watching session; after this thread ends a new CEO session must `watch` the page (procedure written).
3. Claude Code CLI not signed in inside the container; Mac tools need Remote Control.
4. Built-in worktree isolation refused in this permission mode.
5. Branch protection unavailable; D-019 is procedural.
6. The copy of the instruction was re-typed by a subagent and spot-checked, not byte-compared; the owner's original governs if they differ.
7. Rebuilding the page database from the JSON file is a manual procedure (failure-recovery.md step 4), exercised once on 2026-12-11 by a subagent writing 48 rows in four `db_write` calls; no one-click import exists yet (C-003).

## 15. Owner setup actions
None are required to continue. Optional: compare the copy of your instruction in `docs/org/prompts/` with your original; allow Remote Control when a task needs the Mac (CLI, Orca, Herdr, Arm checks); press UPDATE STATUS once to confirm it from your side.

## 16. Continuation point
1. Owner: supply the PROMPT-009..015 master development prompt (the only missing instruction).
2. Already running elsewhere: PROMPT-007 (PR 86 and wave 1), PROMPT-008 (PR 88 and wave 1), dependency updates.
3. Ready now: PROMPT-005 stage report and acceptance (P005-REPORT); improvements A-009, A-010.
4. Phase Zero for PROMPT-009..015 starts with: reading the master prompt, splitting it into atomic rows in the checklist file, interface contracts per stage, a dependency graph, and one thread per independent workstream.

## Change log
- 2026-12-11 Created (organisation restoration, RST-F01).
- 2026-12-11 Section 13 completed after the merge of PR 89 and the first owner UPDATE STATUS (REC-0001).
