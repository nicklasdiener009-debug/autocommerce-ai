# Failure recovery and handovers

Status: authoritative
Owner: CEO

- Agent crash / incomplete report: keep its worktree and partial files; inspect git status/diff; record state in registers/tasks.md; relaunch with a brief that includes the partial-state summary, or resume with SendMessage.
- Context near limit: ask the agent for a handover (done, in progress, decisions, files, next steps) saved to reports/<prompt>/<agent>-handover.md; start a fresh agent with it.
- Failed tests: REVISION REQUIRED with failing output.
- Git conflict: CEO resolves or assigns the owning agent; never auto-resolve shared files.
- Unavailable model: route one tier up or down per 05-model-routing.md; record it.
- Budget/usage limits hit: stop new agents, report to owner.
- Container loss: all authoritative state is in the GitHub repository (docs/org, pushed branches), artifact db and memory (~~/mnt/project-files~~ superseded by D-012 for org docs; it stays the shared folder for thread hand-offs); work in local worktrees is copied out before each agent closes.

## Session start and account migration (2026-12-11, D-034)
A new CEO session, a new Claude account or another tool resumes from the repository alone, never from chat history:
1. Read `CLAUDE.md`, then the newest handover: a programme's `HANDOFF.md` or final report if newer than `docs/org/reports/RESTORATION/RESTORATION-REPORT.md` section "Continuation point"; check its date against GitHub before trusting it.
2. Read `docs/org/checklist/programme-checklist.json` (the durable checklist) and check it with `python3 scripts/org/checklist_validate.py`.
3. Verify live state on GitHub: open PRs, their heads and checks, branches named in the handover. Newer GitHub state wins over any document. Never assume an old agent or thread is still running.
4. Re-attach the interactive checklist: call `watch` on the checklist page (slug in `docs/org/README.md`) so UPDATE STATUS wakes this session. If the page is lost or belongs to an unreachable account, publish `docs/org/checklist/programme-checklist.html` again, declare `db` and `comments`, load the rows from the JSON file, and record the new link in `docs/org/README.md`. Loading is manual: build one `{"op":"set","path":"reqs/<id>","data":<row>}` per requirement (and `reconciliations/<REC-id>` per reconciliation) from the JSON file, send them with `db_write` in batches of at most 12, 2 seconds apart, then check `db_list reqs` returns every row. Done this way on 2026-12-11 (48 rows).
5. Do not restart completed work. Continue from the "next ready work packages" of the handover.

Before a session ends or its context nears the limit, the CEO writes the handover fields of owner instruction section 34 (programme, stage, repository state, active and completed assignments, pending reviews, open PRs, latest verified commits, checklist state, blockers, owner decisions, next ready work packages, required verification) into the programme's handover file and pushes it.

## Change log
- 2026-12-11 Restoration CEO: session start and account migration section (RST-C04).
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO (review fixes): authoritative store per D-012 (F-04).
