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

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO (review fixes): authoritative store per D-012 (F-04).
